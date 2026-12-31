import { withDbTransaction } from './dbTransaction'
import type { ResultSet } from '@libsql/client'
import { getClient, todayISO } from './db'
import { getCurrentUser } from './currentUser'
import { deleteJournalByRef, postJournal, postSaleJournal, repostJournal } from './journal'
import { getActiveCompanyId } from './company'
import { getSetting } from './repos'
import { productStockAvailable, stockMap } from './stock'
import { deleteSaleProductions } from './production'
import { visibleFromFor, currentScope } from './access-gate'
import { gstLines, asGstType } from './gstLedgers'
import { assertSalesInvoiceNoFree } from './invoiceno'
import { recordChanges, SALES_BARGAIN_FIELDS, type FieldSpec } from './history'
import { raisePairedPurchase, removePairedPurchase, syncPairedPurchase } from './intercompany'
import { dropSaleTdsForInvoice } from './saleTds'
import { ensureRejections, REJ_JOIN } from './transporterBilling'

// Guard: a dispatched (done) sale physically draws finished-goods stock, so the
// available stock (excluding this sale's own effect) must cover the quantity.
// Pending sales are commitments and don't deduct, so they aren't blocked here.
async function assertFinishedStock(
  productId: number,
  qty: number,
  productName: string,
  excludeSaleId?: number
): Promise<void> {
  const avail = await productStockAvailable(productId, { excludeSaleId })
  if (qty > avail + 1e-6) {
    throw new Error(
      `Not enough ${productName || 'finished'} stock to dispatch: need ${qty.toFixed(3)}, only ${Math.max(avail, 0).toFixed(3)} available. Produce more first, or keep the sale as pending.`
    )
  }
}

async function productLabel(productId: number): Promise<string> {
  const r = await getClient().execute({ sql: 'SELECT name FROM products WHERE id = ?', args: [productId] })
  return r.rows.length ? String(r.rows[0].name || '') : ''
}

// Guard for dispatching a made-to-order finished good: the formulation's inputs
// must be in stock to make the dispatched qty. When editing an already-linked
// sale, that sale's existing auto-production consumption is added back first so
export type DispatchStage = 'pending' | 'loaded' | 'transit' | 'unloaded'

// A dispatch moves through loaded → transit → unloaded; any of those three
// means the goods have left the factory (accounting/stock status 'done').
// 'pending' = committed but not yet dispatched (no stock drawn).
function stageOf(v: Row): DispatchStage {
  const s = String(v.dispatch_stage || '').toLowerCase()
  if (s === 'loaded' || s === 'transit' || s === 'unloaded' || s === 'pending') return s
  // Legacy fallback: a sale carrying only status 'done' is treated as delivered.
  return String(v.status) === 'done' ? 'unloaded' : 'pending'
}
const isDispatched = (stage: DispatchStage): boolean => stage !== 'pending'
const statusForStage = (stage: DispatchStage): 'pending' | 'done' => (isDispatched(stage) ? 'done' : 'pending')

const STAGE_ORDER: DispatchStage[] = ['pending', 'loaded', 'transit', 'unloaded']

// Resolve the three stage dates for a target stage: keep/carry any dates for
// stages up to the target (stamping `today` where missing), clear dates for
// stages beyond it. `src` supplies any explicitly-provided dates (edit form).
function resolveStageDates(
  stage: DispatchStage,
  src: Record<string, unknown>,
  today: string
): { loaded_date: string | null; transit_date: string | null; unloaded_date: string | null } {
  const t = STAGE_ORDER.indexOf(stage)
  const val = (x: unknown): string | null => (x ? String(x) : null)
  let loaded = t >= 1 ? val(src.loaded_date) : null
  let transit = t >= 2 ? val(src.transit_date) : null
  let unloaded = t >= 3 ? val(src.unloaded_date) : null
  if (t >= 1 && !loaded) loaded = today
  if (t >= 2 && !transit) transit = today
  if (t >= 3 && !unloaded) unloaded = today
  assertStageDateOrder(loaded, transit, unloaded)
  return { loaded_date: loaded, transit_date: transit, unloaded_date: unloaded }
}

// A tanker is loaded, then it travels, then it is emptied — so the three dates
// can only run forwards. Same day is fine and common (a short haul is loaded
// and unloaded before evening); going backwards is not, and it quietly
// corrupts every report that dates a sale by the stage it reached.
//
// Checked here rather than at each caller: create, edit and advance-a-stage
// all resolve their dates through this one function, so this is the only place
// the three can be seen together.
function assertStageDateOrder(
  loaded: string | null,
  transit: string | null,
  unloaded: string | null
): void {
  const pairs: [string, string | null, string, string | null][] = [
    ['Loaded', loaded, 'In transit', transit],
    ['In transit', transit, 'Unloaded', unloaded],
    ['Loaded', loaded, 'Unloaded', unloaded]
  ]
  for (const [aName, a, bName, b] of pairs) {
    if (!a || !b) continue
    if (a.slice(0, 10) > b.slice(0, 10)) {
      throw new Error(
        `${bName} date (${b.slice(0, 10)}) cannot be before the ${aName.toLowerCase()} date ` +
          `(${a.slice(0, 10)}) — a sale is loaded, then in transit, then unloaded.`
      )
    }
  }
}

// Today in local time (YYYY-MM-DD). Fine in the main process (not a workflow).
function todayLocal(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

function toPlain(res: ResultSet): Row[] {
  return res.rows.map((r) => {
    const o: Row = {}
    for (const col of res.columns) o[col] = (r as unknown as Row)[col]
    return o
  })
}

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

const round2 = (v: number): number => Math.round(v * 100) / 100

// SALES CARRY NO TDS (from 2026-09-30).
//
// A customer's TDS used to be struck on every sale line off the customer
// master's rate and slab, and posted with the invoice as Dr TDS RECEIVABLE. It
// is not any more: the customer is debited the whole invoice, and TDS they
// withhold is posted separately, by hand, when they deduct it. So a sale line
// stores a TDS rate and amount of 0 and its voucher has no TDS leg. Sales
// saved before this are cleared of it from Settings → Accounting checks.
const SALE_TDS_PCT = 0
const SALE_TDS_AMOUNT = 0

// Indian FY (Apr–Mar) range for a date.
function fyRange(dateStr: string): { start: string; end: string } {
  const d = new Date(dateStr)
  const y = d.getFullYear()
  const startY = d.getMonth() + 1 >= 4 ? y : y - 1
  return { start: `${startY}-04-01`, end: `${startY + 1}-03-31` }
}

// A Trading customer can be the same real-world party (PAN) as an existing
// Manufacturing customer, kept as its own row so a trading deal never mixes
// with the manufacturing relationship's bargains. When one is linked to the
// other (customers.linked_party_id), the law's TDS slab is per-PAN, not per
// row — so every id sharing that link resolves together here.
async function relatedCustomerIds(customerId: number): Promise<number[]> {
  const c = getClient()
  const row = await c.execute({ sql: 'SELECT linked_party_id FROM customers WHERE id = ?', args: [customerId] })
  const root = Number(row.rows[0]?.linked_party_id) || customerId
  const linked = await c.execute({ sql: 'SELECT id FROM customers WHERE linked_party_id = ?', args: [root] })
  return Array.from(new Set([root, customerId, ...linked.rows.map((r) => Number(r.id))]))
}

// What has already been billed to this customer this financial year, which is
// where the slab picks up from.
export async function customerFyTaxable(
  customerId: number,
  dateStr: string,
  excludeId: number
): Promise<number> {
  const { start } = fyRange(dateStr)
  const ids = await relatedCustomerIds(customerId)
  const res = await getClient().execute({
    sql: `SELECT COALESCE(SUM(amount), 0) AS t FROM sales
          WHERE customer_id IN (${ids.map(() => '?').join(',')}) AND sale_date BETWEEN ? AND ? AND id != ? AND company_id = ?`,
    args: [...ids, start, String(dateStr).slice(0, 10), excludeId || 0, getActiveCompanyId()]
  })
  return Number(res.rows[0].t) || 0
}

// Maintain the receivable entry in the customer ledger for a sale.
// Convention (shared with supplier/transporter ledger): amount positive = credit
// (we owe the party), negative = debit. A sale debits the customer (they owe us).
async function postCustomerReceivable(
  saleId: number,
  customerId: number | null,
  amount: number,
  date: string
): Promise<void> {
  const c = getClient()
  await c.execute({
    sql: "DELETE FROM customer_ledger WHERE sale_id = ? AND entry_type = 'sale'",
    args: [saleId]
  })
  if (customerId && amount > 0) {
    await c.execute({
      sql: `INSERT INTO customer_ledger (customer_id, sale_id, entry_date, entry_type, amount, note, company_id)
            VALUES (?, ?, ?, 'sale', ?, 'Sale invoice', (SELECT company_id FROM sales WHERE id = ?))`,
      args: [customerId, saleId, date, -Math.abs(amount), saleId]
    })
  }
}

// Tally journal for a sale: Dr Customer (incl. GST), Cr {FG} SALE A/C (taxable),
// Cr OUTPUT CGST/SGST (output gst, by head and rate), and — for a FOR delivery — Dr Freight
// Outward / Cr Transporter, so freight actually lands in the books instead of
// only the informal transporter/customer ledgers postSaleFreight maintains.
// ONE VOUCHER PER INVOICE.
//
// An invoice is one or more `sales` rows sharing an invoice_group — different
// products, or the same product in different rate bands. Each row used to post
// a SALE voucher of its own, so a two-line invoice appeared twice in the
// customer's ledger under one Bill Ref and read as a double posting. The money
// was never doubled (each voucher carried its own line's share) but no reader
// could tell that from the ledger.
//
// This posts the invoice: the customer debited once for the whole bill, and one
// credit line per SALE account involved — which is what a sales voucher looks
// like in Tally, and what makes the ledger legible.
//
// The voucher is rewritten in place wherever one already exists, because
// voucher numbers here are positional (see voucherCodeMap): a fresh entry lands
// at the end of the sequence and shifts every voucher after the old one. Where
// several entries exist for one invoice — every multi-line invoice, before this
// — the EARLIEST keeps the number and the rest are dropped.
export async function postSaleInvoiceJournal(saleId: number, reuseEntryId?: number): Promise<void> {
  const c = getClient()
  const seed = await c.execute({
    sql: 'SELECT id, invoice_group, company_id FROM sales WHERE id = ?',
    args: [n(saleId)]
  })
  if (!seed.rows.length) return
  const seedRow = seed.rows[0] as unknown as Row
  const group = seedRow.invoice_group ? String(seedRow.invoice_group) : null

  // Every line of the invoice, with what it sells and what it withheld.
  const rowsRes = group
    ? await c.execute({
        sql: `SELECT s.*, p.code AS product_code, p.name AS product_name, cu.name AS customer_master, rs.name AS return_supplier
              FROM sales s LEFT JOIN products p ON p.id = s.product_id
              LEFT JOIN customers cu ON cu.id = s.customer_id
              LEFT JOIN suppliers rs ON rs.id = s.return_supplier_id
              WHERE s.invoice_group = ? ORDER BY s.id`,
        args: [group]
      })
    : await c.execute({
        sql: `SELECT s.*, p.code AS product_code, p.name AS product_name, cu.name AS customer_master, rs.name AS return_supplier
              FROM sales s LEFT JOIN products p ON p.id = s.product_id
              LEFT JOIN customers cu ON cu.id = s.customer_id
              LEFT JOIN suppliers rs ON rs.id = s.return_supplier_id
              WHERE s.id = ?`,
        args: [n(saleId)]
      })
  const rows = toPlain(rowsRes)
  if (!rows.length) return
  const first = rows[0]

  // Which vouchers exist for this invoice today. The earliest is the one whose
  // number the invoice has always had, so that is the one kept.
  const ids = rows.map((r) => n(r.id))
  const priorRes = await c.execute(
    `SELECT id FROM journal_entries WHERE sale_id IN (${ids.join(',')}) ORDER BY id`
  )
  const priorIds = priorRes.rows.map((r) => n((r as unknown as Row).id)).filter(Boolean)
  const target = n(reuseEntryId) || priorIds[0] || 0

  const taxable = round2(rows.reduce((t, r) => t + n(r.amount), 0))
  const gst = round2(rows.reduce((t, r) => t + n(r.gst_amount), 0))
  const ro = round2(rows.reduce((t, r) => t + n(r.round_off), 0))
  const freight = round2(rows.reduce((t, r) => t + n(r.transport_amount), 0))

  if (taxable <= 0 && gst <= 0) {
    for (const id of priorIds) await deleteJournalEntryById(id)
    return
  }

  let customerName = String(first.customer_master || first.customer || '').trim()
  if (!customerName) customerName = 'CASH CUSTOMER A/C'
  let transporterName = ''
  if (freight > 0 && first.transporter_id) {
    const t = await c.execute({ sql: 'SELECT name FROM transporters WHERE id = ?', args: [n(first.transporter_id)] })
    transporterName = t.rows.length ? String(t.rows[0].name).trim() : ''
  }
  const hasFreight = freight > 0 && !!transporterName
  const deducted = !!first.deduct_freight && hasFreight

  // One credit line per SALE account. Two lines of the same product collapse
  // into one line, as they would on the invoice itself; two products keep
  // their own accounts, which is the whole reason to post per invoice.
  const bySaleAcc = new Map<string, number>()
  for (const r of rows) {
    const code = String(r.product_code || r.product_name || 'FG').toUpperCase()
    const acc = `${code} SALE A/C`
    bySaleAcc.set(acc, round2((bySaleAcc.get(acc) || 0) + n(r.amount)))
  }

  // The DEBTOR is the residual of the other lines, and it has to be, because a
  // sale row's `amount` is qty x rate and can carry more than two decimals.
  // Rounding the grand total is then not the same number as adding up the
  // per-account rounded totals — they differ by a paisa on seven real invoices
  // here. Deriving the debtor from lines that are ALL already at two decimals
  // makes the voucher balance exactly, instead of relying on repostJournal's
  // 0.01 tolerance to wave a broken one through and drag the trial balance
  // with it.
  //
  //   custDr = (sale accounts + GST + round off cr)
  //          - (round off dr + freight deducted from the customer)
  //
  // No TDS: a sale posts none, even for a line still carrying an old TDS
  // figure — see SALE_TDS_PCT.
  //
  // DELIVERY FREIGHT IS NOT POSTED WITH THE SALE (from 2026-10-01). It used to
  // be — Dr FREIGHT OUTWARD / Cr FREIGHT PAYABLE on this voucher — so every
  // tanker's freight reached the ledgers the day it was invoiced, on a rate and
  // a quantity that could still move, before any transporter had billed it.
  // Now it stays on the Fr. Outward Working register, provisional, and reaches
  // the books when the transporter's bill is booked there (Dr FREIGHT OUTWARD,
  // Cr the transporter) — the same way inward freight always has.
  //
  // The one exception is freight DEDUCTED from the customer: they paid the
  // truck and their bill is net of it, so the deduction belongs on this voucher
  // or it would not balance. No transporter is owed anything for it.
  const saleLines = Array.from(bySaleAcc, ([account, cr]) => ({ account, group: 'Sales Accounts', cr }))
  const saleAccounts = round2(saleLines.reduce((t, l) => t + l.cr, 0))
  const freightOutward = deducted ? freight : 0
  const freightPayable = 0
  const roCr = ro > 0 ? ro : 0
  const roDr = ro < 0 ? -ro : 0
  const custDr = round2(
    saleAccounts + gst + roCr + freightPayable - roDr - freightOutward
  )

  // THE ROUND OFF TAKES THE PAISA THE GST SPLIT ROUNDS AWAY. CGST and SGST
  // are each exactly half and each stored to the paisa, so on GST that ends
  // in a half paisa (66,486.995) the two heads come to 66,487.00 and the
  // voucher stood a paisa out — 25 sales here. The customer's total stays the
  // invoice's own; the round off line is what is left over, so the voucher
  // always balances.
  const gstL = gstLines({ side: 'OUTPUT', pct: n(first.gst_pct), type: asGstType(first.gst_type), cr: gst })
  const gstStored = round2(gstL.reduce((t, l) => t + round2(n(l.cr)), 0))
  const roNet = round2(custDr + freightOutward - freightPayable - saleAccounts - gstStored)
  // A PURCHASE RETURN billed as a sale: the debit is the SUPPLIER's own ledger
  // (the one its purchases are credited to), so it comes off what we owe them.
  const returnTo = String(first.return_supplier || '').trim()
  const lines = [
    returnTo ? { account: returnTo, group: 'Sundry Creditors', dr: custDr } : { account: customerName, group: 'Sundry Debtors', dr: custDr },
    ...saleLines,
    ...gstL,
    { account: 'ROUND OFF A/C', group: 'Indirect Expenses', cr: roNet > 0 ? roNet : 0, dr: roNet < 0 ? -roNet : 0 }
  ]
  if (deducted) lines.push({ account: 'FREIGHT OUTWARD A/C', group: 'Direct Expenses', dr: freightOutward })

  const args = {
    date: String(first.sale_date),
    vchType: 'SALE',
    vchNo: first.invoice_no ? String(first.invoice_no) : null,
    // The voucher is filed under the invoice's FIRST line, so deleting that
    // line has to hand the voucher on rather than take it down — see deleteSale.
    saleId: n(first.id),
    companyId: n(first.company_id) || undefined,
    lines
  }

  if (target) {
    await repostJournal(target, args)
    for (const id of priorIds) if (id !== target) await deleteJournalEntryById(id)
    return
  }
  await postJournal(args)
}

// One entry and its lines, by id. deleteJournalByRef works off the source
// document; the strays this collapses are found by id instead.
async function deleteJournalEntryById(entryId: number): Promise<void> {
  const c = getClient()
  await c.execute({
    sql: 'DELETE FROM journal_bill_allocs WHERE line_id IN (SELECT id FROM journal_lines WHERE entry_id = ?)',
    args: [n(entryId)]
  })
  await c.execute({ sql: 'DELETE FROM journal_lines WHERE entry_id = ?', args: [n(entryId)] })
  await c.execute({ sql: 'DELETE FROM journal_entries WHERE id = ?', args: [n(entryId)] })
}

async function postSaleEntry(
  saleId: number,
  v: Row,
  taxable: number,
  gst: number,
  roundOff = 0,
  freightAmount = 0,
  tds = 0
): Promise<void> {
  const prod = await getClient().execute({
    sql: 'SELECT code, name FROM products WHERE id = ?',
    args: [n(v.product_id)]
  })
  const code = String(prod.rows[0]?.code || prod.rows[0]?.name || 'FG').toUpperCase()
  // The MASTER's name first, then the free text.
  //
  // The voucher used to read v.customer alone — the free-text column — and a
  // sale booked from the Trading page sets customer_id and leaves that text
  // NULL. The name came out empty and the whole invoice was debited to CASH
  // CUSTOMER A/C, while every screen showed the real party (they read the
  // master through the join). So the customer's own ledger was missing invoices
  // that the register said were theirs.
  let customerName = String(v.customer || '').trim()
  if (v.customer_id) {
    const cu = await getClient().execute({ sql: 'SELECT name FROM customers WHERE id = ?', args: [n(v.customer_id)] })
    if (cu.rows.length) customerName = String(cu.rows[0].name || '').trim() || customerName
  }
  let transporterName: string | null = null
  if (freightAmount > 0 && v.transporter_id) {
    const t = await getClient().execute({ sql: 'SELECT name FROM transporters WHERE id = ?', args: [n(v.transporter_id)] })
    transporterName = t.rows.length ? String(t.rows[0].name) : null
  }
  // The voucher belongs to the INVOICE, not to this line. Saving any line
  // re-posts the whole invoice from what is in the database, so a three-line
  // invoice ends up with one voucher no matter which order its lines were
  // written in. Every figure is read back off the rows, so the arguments
  // gathered above are only still used for the free-text fallbacks.
  void code
  void customerName
  void transporterName
  void taxable
  void gst
  void roundOff
  void freightAmount
  void tds
  await postSaleInvoiceJournal(saleId).catch((e) =>
    console.error('[journal] sale post failed:', (e as Error).message)
  )
}

// Re-post one sale's voucher from what is already stored on it.
//
// Nothing about the sale changes — the figures are read back off the row and
// handed to the same posting function a save uses, so the only thing that can
// come out different is what the posting rules now do with them. Written for
// the CASH CUSTOMER repair (a trading sale's party name was resolved from a
// column the Trading page leaves empty), and useful for any future rule change
// that should reach vouchers already written.
export async function repostSaleJournal(saleId: number): Promise<{ id: number; party: string }> {
  return withDbTransaction(async () => {
  const r = await getClient().execute({
    sql: `SELECT s.*, cu.name AS customer_master FROM sales s
            LEFT JOIN customers cu ON cu.id = s.customer_id WHERE s.id = ?`,
    args: [n(saleId)]
  })
  if (!r.rows.length) throw new Error('Sale not found')
  const row = r.rows[0] as unknown as Row
  await postSaleEntry(
    n(saleId),
    row,
    n(row.amount),
    n(row.gst_amount),
    n(row.round_off),
    n(row.transport_amount),
    n(row.tds_amount)
  )
  return { id: n(saleId), party: String(row.customer_master || row.customer || 'CASH CUSTOMER A/C') }
  })
}

export async function listCustomerLedger(): Promise<Row[]> {
  const res = await getClient().execute({
    args: [getActiveCompanyId()],
    sql: `
    SELECT l.*, c.name AS customer_name, s.invoice_no
    FROM customer_ledger l
    LEFT JOIN customers c ON c.id = l.customer_id
    LEFT JOIN sales s ON s.id = l.sale_id
    WHERE l.company_id = ?
    ORDER BY l.id DESC
  `
  })
  return toPlain(res)
}

// The unloading desk's own read. A user granted the 'unload' scope on Sales
// gets a deliberately thin row: enough to identify the delivery and record what
// arrived, and NOT ONE MONEY FIELD — no rate, no invoice value, no GST, no
// freight. The restriction is in the SQL rather than in the page, so the
// confidential columns never cross the IPC boundary in the first place.
//
// Rows: FOR deliveries only (an Ex sale is lifted by the customer, so there is
// nothing for this desk to receive) that have not been unloaded yet, and no
// cancelled or trading invoices.
export async function listSalesForUnloadDesk(companyIds?: number[]): Promise<Row[]> {
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
  // The desk also maps credit notes to short deliveries (Link CN), so it sees
  // the unloaded ones that came in short and have no note linked yet.
  await (await import('./saleShortageNotes')).ensure()
  const res = await getClient().execute({
    args: cos.length ? [] : [getActiveCompanyId()],
    sql: `
    WITH gate_out AS (
      -- Which gate entry carried each invoice group out. A gate entry names its
      -- group directly, or reaches it through gate_entry_sales when one vehicle
      -- carried several invoices; both are the same question, so they are one
      -- UNION rather than an OR nobody can index.
      SELECT grp, MAX(id) AS ge_id FROM (
        SELECT ge.invoice_group AS grp, ge.id AS id
          FROM gate_entries ge
         WHERE ge.direction = 'out' AND ge.invoice_group IS NOT NULL
        UNION ALL
        SELECT gs.invoice_group AS grp, ge.id AS id
          FROM gate_entry_sales gs
          JOIN gate_entries ge ON ge.id = gs.gate_entry_id AND ge.direction = 'out'
      ) GROUP BY grp
    )
    SELECT s.id, s.invoice_no, s.invoice_group, s.sale_date, s.customer, s.customer_id,
           s.product_id, s.packaging_id, s.qty, s.uom, s.received_qty,
           s.dispatch_stage, s.status, s.freight_term, s.track_stock, s.is_trading,
           s.allowed_shortage_pct, sb.allowed_shortage_pct AS bargain_allowed_shortage_pct,
           s.loaded_date, s.transit_date, s.unloaded_date, s.rejected_at, s.company_id,
           pr.name AS product_name, pr.material_type AS product_category,
           pr.category AS product_sub_category, pk.name AS packaging_name,
           cu.name AS customer_master, co.name AS company_name,
           gv.tanker_no AS gate_vehicle_no,
           CASE WHEN COALESCE(s.dispatch_stage, CASE WHEN s.status = 'done' THEN 'unloaded' ELSE 'pending' END) = 'unloaded' THEN 1 ELSE 0 END AS cn_pending
    FROM sales s
    LEFT JOIN products pr ON pr.id = s.product_id
    LEFT JOIN packagings pk ON pk.id = s.packaging_id
    LEFT JOIN customers cu ON cu.id = s.customer_id
    LEFT JOIN companies co ON co.id = s.company_id
    LEFT JOIN sales_bargains sb ON sb.id = s.sales_bargain_id
    LEFT JOIN gate_out go2 ON go2.grp = s.invoice_group
    LEFT JOIN gate_entries gv ON gv.id = go2.ge_id
    WHERE ${cos.length ? `s.company_id IN (${cos.join(',')})` : 's.company_id = ?'}
      AND COALESCE(s.freight_term, 'FREIGHT_ON_GOODS') = 'DLD'
      AND (
        COALESCE(s.dispatch_stage, CASE WHEN s.status = 'done' THEN 'unloaded' ELSE 'pending' END) <> 'unloaded'
        OR (s.received_qty IS NOT NULL AND s.received_qty < s.qty - 0.0005
            AND COALESCE(s.sale_type, 'LOOSE') <> 'PACKED'
            AND NOT EXISTS (SELECT 1 FROM sale_shortage_notes t
                             WHERE t.company_id = s.company_id
                               AND t.invoice_key = COALESCE(s.invoice_group, s.invoice_no, 'sale-' || s.id)))
      )
      AND s.rejected_at IS NULL
      AND COALESCE(s.is_trading, 0) = 0
    ORDER BY s.sale_date DESC, s.id DESC
  `
  })
  return toPlain(res).map((r) => ({ ...r, customer: r.customer_master || r.customer }))
}

// companyIds is for the readers that have to span companies — the sales-bargain
// register counts every company's dispatch in its balance, so its drilldown has
// to be able to list them all. Left empty (the default) it stays on the active
// company, which is what the invoice screens want.
export async function listSales(companyIds?: number[], forModule?: string): Promise<Row[]> {
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
  // Bounded to what this user may see. The bound goes in the SQL so the older
  // rows are never fetched; `forModule` lets a page that only borrows this
  // register (Accounts, Treasury) keep its own window instead of this one.
  const vis = await visibleFromFor('sales', forModule)
  // THE INTER-COMPANY DESK SEES THE TRANSFERS AND NOTHING ELSE.
  //
  // In the SQL rather than in the page: what this desk must not see is what
  // the mill sells at to an outside customer, and a row filtered in the
  // renderer has already crossed the wire. A transfer is a sale to a customer
  // that stands for one of our own companies — the same test
  // raisePairedPurchase() makes before it raises the other half, so the two
  // cannot drift apart.
  const intercoOnly = (await currentScope('sales')) === 'intercompany'
  await ensureRejections()
  const res = await getClient().execute({
    args: vis
      ? cos.length
        ? [vis]
        : [getActiveCompanyId(), vis]
      : cos.length
        ? []
        : [getActiveCompanyId()],
    sql: `
    WITH gate_out AS (
      -- Which gate entry carried each invoice group out. A gate entry names its
      -- group directly, or reaches it through gate_entry_sales when one vehicle
      -- carried several invoices; both are the same question, so they are one
      -- UNION rather than an OR nobody can index.
      SELECT grp, MAX(id) AS ge_id FROM (
        SELECT ge.invoice_group AS grp, ge.id AS id
          FROM gate_entries ge
         WHERE ge.direction = 'out' AND ge.invoice_group IS NOT NULL
        UNION ALL
        SELECT gs.invoice_group AS grp, ge.id AS id
          FROM gate_entry_sales gs
          JOIN gate_entries ge ON ge.id = gs.gate_entry_id AND ge.direction = 'out'
      ) GROUP BY grp
    )
    SELECT s.*, pr.name AS product_name, pr.material_type AS product_category, LOWER(COALESCE(pr.category, 'raw')) AS product_stage,
           pr.category AS product_sub_category, sb.bargain_no AS sales_bargain_no,
           -- The allowance falls back invoice -> bargain -> mill default, so
           -- the bargain's figure has to travel with the line.
           sb.allowed_shortage_pct AS bargain_allowed_shortage_pct,
           pk.name AS packaging_name, tr.name AS transporter_name, cu.name AS customer_master,
           co.name AS company_name,
           COALESCE((SELECT SUM(cl.amount) FROM customer_ledger cl
                      WHERE cl.sale_id = s.id AND cl.entry_type = 'payment'), 0) AS received_amount,
           -- Rejected on Fr. outward working: the reason, which is never blank.
           (SELECT GROUP_CONCAT(DISTINCT fr.reason) FROM transporter_ledger l ${REJ_JOIN}
             WHERE l.sale_id = s.id AND l.entry_type = 'freight' AND l.bill_id IS NULL AND fr.id IS NOT NULL) AS freight_rejected,
           -- The number the other company books THIS line under, for an
           -- inter-company transfer. It lives on the purchase this sale
           -- raised, and the form needs it back when the invoice is reopened —
           -- without it every line would reopen blank and the save would be
           -- refused for a number that already exists.
           (SELECT o2.invoice_no FROM orders o2 WHERE o2.intercompany_sale_id = s.id LIMIT 1) AS paired_invoice_no,
           -- Sold to one of our own companies (the dashboard's inter-company line).
           CASE WHEN cu.company_link_id IS NOT NULL AND cu.company_link_id <> s.company_id THEN 1 ELSE 0 END AS is_interco,
           -- The vehicle that actually carried this invoice out, from the
           -- gate register — Gate Out already links to a sale by invoice
           -- group; this is that link read back onto the invoice itself.
           gv.tanker_no AS gate_vehicle_no,
           gv.gate_entry_no AS gate_entry_no,
           gv.status AS gate_status,
           -- RAISED FROM A TANKER: a trading company's tanker sold on as it was
           -- emptied (onwardSale.ts) — the tanker, its purchase and its supplier.
           (SELECT pt.tanker_no || '|' || COALESCE(po.invoice_no, '') || '|' || COALESCE(ps.name, '') || '|' ||
                   COALESCE(substr(pt.empty_date, 1, 10), '') || '|' || COALESCE(pt.received_qty, '') || '|' ||
                   COALESCE(pt.order_id, '') || '|' || COALESCE(pt.company_id, '')
              FROM purchase_tankers pt
              LEFT JOIN orders po ON po.id = pt.order_id
              LEFT JOIN suppliers ps ON ps.id = pt.supplier_id
             WHERE pt.onward_sale_group = s.invoice_group LIMIT 1) AS onward_from
    FROM sales s
    LEFT JOIN products pr ON pr.id = s.product_id
    LEFT JOIN sales_bargains sb ON sb.id = s.sales_bargain_id
    LEFT JOIN packagings pk ON pk.id = s.packaging_id
    LEFT JOIN transporters tr ON tr.id = s.transporter_id
    LEFT JOIN customers cu ON cu.id = s.customer_id
    LEFT JOIN companies co ON co.id = s.company_id
    LEFT JOIN gate_out go2 ON go2.grp = s.invoice_group
    LEFT JOIN gate_entries gv ON gv.id = go2.ge_id
    WHERE ${cos.length ? `s.company_id IN (${cos.join(',')})` : 's.company_id = ?'}${vis ? ' AND s.sale_date >= ?' : ''}${
      intercoOnly
        ? ` AND EXISTS (SELECT 1 FROM customers ic
                         WHERE ic.id = s.customer_id
                           AND ic.company_link_id IS NOT NULL
                           AND ic.company_link_id <> s.company_id)`
        : ''
    }
    ORDER BY s.sale_date DESC, s.id DESC
  `
  })
  // Show the customer master's current name when the sale is linked to it.
  return toPlain(res).map((r) => ({ ...r, customer: r.customer_master || r.customer }))
}

// --- sales bargains (rate contracts for finished goods) ---

// "DD-MM" from an ISO date string. e.g. 2025-06-13 -> "13-06".
function dayMonth(dateStr: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr || '')
  if (m) return `${m[3]}-${m[2]}`
  const d = new Date(dateStr)
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

// Which bargain a customer credit note gives its quantity back to. A sales
// return is not guessed from the customer and product — a customer can hold
// several bargains for the same oil and there would be no way to know which one
// the goods left on. It is resolved from what the note already states:
//
//   1. the bargain named on the note itself (the picker on the note form), or
//   2. the ORIGINAL INVOICE the note was raised against — that invoice's own
//      lines say which bargain they drew on, and for which product.
//
// A note that names neither is left unattributed rather than allocated to a
// guess; listUnattributedReturns reports those so they can be pointed at a
// bargain instead of quietly going missing.
const RETURN_MATCH = `(
  nt.bargain_id = b.id
  OR (nt.bargain_id IS NULL
      AND COALESCE(nt.against_ref, '') <> ''
      AND EXISTS (SELECT 1 FROM sales s2
                   WHERE s2.sales_bargain_id = b.id
                     AND s2.product_id = ni.product_id
                     AND TRIM(UPPER(s2.invoice_no)) = TRIM(UPPER(nt.against_ref))))
)`

// SUM of returned quantity for bargain b, over whatever date window is passed.
function returnSum(dateWhere: string, coWhere: string): string {
  return `COALESCE((SELECT SUM(ni.qty)
      FROM notes nt JOIN note_items ni ON ni.note_id = nt.id
     WHERE nt.note_type = 'credit' AND nt.party_type = 'customer'
       AND ${RETURN_MATCH}${coWhere}${dateWhere}), 0)`
}

// The prefix this company's sales invoices carry, and the next free number.
//
// Typed by hand, a prefix goes wrong in ways a gap report then reports as lost
// bills: "KRFL." with a stray stop, a bare "KRFL", a party name in the field.
// Handing the prefix to the form fixes the class of mistake rather than the
// instances.
//
// Not configured anywhere: it is read from the series the company already
// uses, taking whichever prefix the most invoices carry. A book with a history
// has already decided what its invoices are called, and asking again would only
// invite a second answer.
export async function salesInvoiceSeries(companyId?: number): Promise<Row> {
  const cid = companyId || getActiveCompanyId()
  const res = await getClient().execute({
    sql: `SELECT invoice_no FROM sales
           WHERE company_id = ? AND invoice_no IS NOT NULL AND TRIM(invoice_no) <> ''`,
    args: [cid]
  })
  const count = new Map<string, number>()
  const highest = new Map<string, number>()
  for (const r of toPlain(res)) {
    const m = String(r.invoice_no || '').trim().match(/^(.*?)[/\-]?(\d+)$/)
    if (!m || !m[1]) continue
    // Punctuation and case are noise here: KRFL, KRFL. and krfl are one series,
    // and the tidiest spelling should win rather than the first seen.
    const prefix = m[1].replace(/[/\-]+$/, '').replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    count.set(prefix, (count.get(prefix) || 0) + 1)
    const num = Number(m[2])
    if (num > (highest.get(prefix) || 0)) highest.set(prefix, num)
  }
  let prefix = ''
  let best = 0
  for (const [p, c] of count) {
    if (c > best) {
      best = c
      prefix = p
    }
  }
  return {
    company_id: cid,
    prefix,
    highest: prefix ? highest.get(prefix) || 0 : 0,
    // The obvious next one. A suggestion only — a gap being filled in is a
    // perfectly good reason to type something else.
    next: prefix ? (highest.get(prefix) || 0) + 1 : 1,
    invoices: best
  }
}

// Which invoice numbers are missing from the series.
//
// Invoices run KRFL/1 … KRFL/n and KRFIN/1 … KRFIN/n, and a number that was
// never used is a number somebody has to account for — a cancelled bill, a
// spoiled form, or one issued and never keyed. The only way to find them is to
// walk the range and see what is not there.
//
// Bounded by the lowest and highest number actually present, not by 1: a book
// that starts mid-year at 367 has not "missed" 366 invoices, and reporting it
// that way would bury the twenty-five that matter.
//
// A near-miss prefix is called out rather than silently counted as a gap.
// "KRFL." holding 490 while "KRFL" appears to be missing 490 is a typo in one
// invoice, not a lost bill, and the two facts belong together.
export async function salesInvoiceGaps(
  companyId?: number,
  range?: { from?: string; to?: string }
): Promise<Row> {
  const cid = companyId || getActiveCompanyId()
  const conds = ['s.company_id = ?', "s.invoice_no IS NOT NULL", "TRIM(s.invoice_no) <> ''"]
  const args: (string | number)[] = [cid]
  if (range?.from) {
    conds.push('s.sale_date >= ?')
    args.push(range.from)
  }
  if (range?.to) {
    conds.push('s.sale_date <= ?')
    args.push(range.to)
  }
  const res = await getClient().execute({
    sql: `SELECT DISTINCT s.invoice_no, MIN(s.sale_date) AS first_date
            FROM sales s WHERE ${conds.join(' AND ')}
           GROUP BY s.invoice_no ORDER BY s.invoice_no`,
    args
  })

  // Numbers deliberately voided — a spoiled form, a cancelled bill. They are
  // accounted for, so they are not missing; but they are still shown, because
  // "24 missing" and "18 missing, 6 cancelled" are different answers and only
  // the second one can be signed off.
  const voidRes = await getClient().execute({
    sql: `SELECT prefix, number, reason, cancelled_on, kind FROM cancelled_invoice_nos
           WHERE company_id = ? ORDER BY prefix, number`,
    args: [cid]
  })
  const voided = new Map<string, Map<number, Row>>()
  for (const r of toPlain(voidRes)) {
    const pfx = String(r.prefix || '')
    if (!voided.has(pfx)) voided.set(pfx, new Map())
    voided.get(pfx)!.set(n(r.number), r)
  }

  // NUMBERS THAT ARE IN THE BOOKS AS A VOUCHER ONLY. A sale with no sales
  // entry behind it — KRFL/426, Bunge's production commitment charges, booked
  // from Tally's sales register as a voucher — is not a lost bill: the number
  // was used, and the money is in the books. Counted as held and listed apart.
  const vchConds = ['je.company_id = ?', "UPPER(je.vch_type) LIKE '%SALE%'", 'je.sale_id IS NULL', "TRIM(COALESCE(je.vch_no, '')) <> ''"]
  const vchArgs: (string | number)[] = [cid]
  if (range?.from) {
    vchConds.push('je.entry_date >= ?')
    vchArgs.push(range.from)
  }
  if (range?.to) {
    vchConds.push('je.entry_date <= ?')
    vchArgs.push(range.to)
  }
  const vchRes = await getClient().execute({
    sql: `SELECT je.id, je.vch_no, je.entry_date, je.narration,
                 (SELECT nn.prefix || '/' || nn.serial FROM voucher_numbers nn WHERE nn.entry_id = je.id) AS code,
                 (SELECT a.name FROM journal_lines jl JOIN ledger_accounts a ON a.id = jl.account_id
                   WHERE jl.entry_id = je.id AND jl.dr > 0 ORDER BY jl.dr DESC LIMIT 1) AS party,
                 (SELECT MAX(jl.dr) FROM journal_lines jl WHERE jl.entry_id = je.id) AS amount
            FROM journal_entries je WHERE ${vchConds.join(' AND ')}`,
    args: vchArgs
  }).catch(() => null)
  const vouchered = new Map<string, Map<number, Row>>()
  for (const r of vchRes ? toPlain(vchRes) : []) {
    const m = String(r.vch_no || '').trim().match(/^(.*?)[/\\-]?(\d+)$/)
    if (!m || !m[1]) continue
    const pfx = m[1].replace(/[/\\-]+$/, '')
    if (!vouchered.has(pfx)) vouchered.set(pfx, new Map())
    vouchered.get(pfx)!.set(Number(m[2]), r)
  }

  // The random-invoice placeholder (randomSalesInvoiceNo / randomPurchaseInvoiceNo)
  // is a 7-digit number from 1,000,000 up. It is a stand-in for a bill whose
  // real number was never printed, NOT the next number in a book — so a series
  // like KRFL/367…KRFL/512 that has picked up one placeholder reads as running
  // to 9,039,193, and everything between is reported "missing" (or the range is
  // simply too wide to walk). A real invoice book does not reach seven figures,
  // so a number this large is treated as a placeholder and left out of the
  // series entirely: only genuine KRFL/… and KRFIN/… numbers are checked.
  const RANDOM_FLOOR = 1_000_000
  // prefix -> the numbers seen under it, and the date each was first used
  const series = new Map<string, Map<number, string>>()
  const unparsed: string[] = []
  for (const r of toPlain(res)) {
    const inv = String(r.invoice_no || '').trim()
    const m = inv.match(/^(.*?)[/\\-]?(\d+)$/)
    if (!m || !m[1]) {
      // A bare placeholder number (no prefix) is a generated stand-in, not a
      // party name mis-keyed into the field — leave it out of the report
      // rather than listing it as an unparsed invoice.
      const bare = m ? Number(m[2]) : NaN
      if (Number.isFinite(bare) && bare >= RANDOM_FLOOR) continue
      unparsed.push(inv)
      continue
    }
    const num = Number(m[2])
    // A placeholder keyed under a real prefix must not stretch the series.
    if (num >= RANDOM_FLOOR) continue
    const prefix = m[1].replace(/[/\\-]+$/, '')
    if (!series.has(prefix)) series.set(prefix, new Map())
    series.get(prefix)!.set(num, String(r.first_date || '').slice(0, 10))
  }

  // A prefix differing from another only by punctuation or case is the same
  // series mistyped, so what it holds is NOT missing from the real one.
  const bare = (v: string): string => v.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  const rows: Row[] = []
  for (const [prefix, nums] of series) {
    const keys = [...nums.keys()].sort((a, b) => a - b)
    if (!keys.length) continue
    const lo = keys[0]
    const hi = keys[keys.length - 1]

    // Everything the same series holds, however it was spelled.
    const held = new Set<number>()
    const strays: Row[] = []
    for (const [other, otherNums] of series) {
      if (bare(other) !== bare(prefix)) continue
      for (const k of otherNums.keys()) held.add(k)
      if (other !== prefix) {
        for (const k of otherNums.keys()) strays.push({ number: k, as: `${other}/${k}` })
      }
    }
    // Voided numbers under this series, however the prefix was punctuated.
    const voidHere = new Map<number, Row>()
    for (const [vp, vnums] of voided) {
      if (bare(vp) !== bare(prefix)) continue
      for (const [num, row] of vnums) voidHere.set(num, row)
    }

    // Numbers held as a voucher only, however the prefix was punctuated.
    const vchHere = new Map<number, Row>()
    for (const [vp, vnums] of vouchered) {
      if (bare(vp) !== bare(prefix)) continue
      for (const [num, row] of vnums) vchHere.set(num, row)
    }
    const missing = []
    const cancelled: Row[] = []
    // Missing numbers the desk marked as gone on a trading sale.
    const trading: Row[] = []
    const voucherOnly: Row[] = []
    // A real invoice book is contiguous — a few hundred numbers, not millions.
    // The random-invoice placeholder (a bare 7-digit number, see
    // randomPurchaseInvoiceNo / randomSalesInvoiceNo) is meant to sit OUTSIDE
    // any series, but if one is keyed under a prefix — or a number is simply
    // mistyped with extra digits — it drags `hi` up to seven or eight figures.
    // Walking lo…hi then means millions of iterations, which locks the request
    // up (the "gap check crashes" report). A genuine book never spans that far,
    // so past a sane width we stop enumerating and report the range as too wide
    // to list rather than hanging on it.
    const TOO_WIDE = 20000
    const rangeTooWide = hi - lo + 1 > TOO_WIDE
    if (!rangeTooWide) {
      for (let i = lo; i <= hi; i++) {
        if (held.has(i)) continue
        const vv = vchHere.get(i)
        if (vv) {
          voucherOnly.push({
            number: i,
            entry_id: n(vv.id),
            code: String(vv.code || ''),
            date: String(vv.entry_date || '').slice(0, 10),
            party: String(vv.party || ''),
            amount: n(vv.amount),
            from_tally: /imported from tally/i.test(String(vv.narration || ''))
          })
          continue
        }
        const v = voidHere.get(i)
        if (v) {
          ;(v.kind === 'trading' ? trading : cancelled).push({ number: i, reason: v.reason ?? null, cancelled_on: v.cancelled_on ?? null })
          continue
        }
        missing.push(i)
      }
    }

    rows.push({
      prefix,
      used: keys.length,
      cancelled,
      cancelled_count: cancelled.length,
      trading,
      trading_count: trading.length,
      voucher_only: voucherOnly,
      voucher_only_count: voucherOnly.length,
      from: lo,
      to: hi,
      expected: hi - lo + 1,
      // A range so wide it is not a real book (a random-placeholder or a
      // mistyped number pushed the top up); we did not enumerate it.
      range_too_wide: rangeTooWide,
      missing,
      missing_count: missing.length,
      // Numbers that exist, but keyed under a misspelt prefix — a typo to fix,
      // not a bill to hunt for.
      strays
    })
  }
  // The real series first: a mistyped prefix holding one invoice is not the one
  // anybody came here to read.
  rows.sort((a, b) => n(b.used) - n(a.used))
  return {
    company_id: cid,
    series: rows.filter((r) => n(r.used) > 1 || !rows.some((o) => o !== r && bare(String(o.prefix)) === bare(String(r.prefix)))),
    // Invoice numbers with no number in them at all — a party name typed into
    // the invoice field, most often.
    unparsed
  }
}

export async function listSalesBargains(
  from?: string,
  to?: string,
  companyIds?: number[],
  forModule?: string
): Promise<Row[]> {
  // Sales bargains are GENERAL — shared across every company, like purchase
  // bargains (no company filter; sold sums sales from all companies).
  // Period register fields (relative to [from,to]): disp_before = dispatched
  // before the period, disp_period = dispatched within it, last_dispatch_date =
  // the date the last dispatch happened (used for the "finished this period" rule).
  const f = from || '0000-01-01'
  const t = to || '9999-12-31'
  // Whose dispatches count. Empty = every company, which is the register's
  // default reading; a picked company narrows the figures so they agree with
  // the invoice list shown underneath them.
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
  const sCo = cos.length ? ` AND company_id IN (${cos.join(',')})` : ''
  const nCo = cos.length ? ` AND nt.company_id IN (${cos.join(',')})` : ''
  // Bounded to what this user may see. The bound goes in the SQL so the older
  // rows are never fetched; `forModule` lets a page that only borrows this
  // register (Accounts, Treasury) keep its own window instead of this one.
  const vis = await visibleFromFor('salesBargains', forModule)
  const res = await getClient().execute({
    sql: `
    SELECT b.*, pr.name AS product_name, pk.name AS packaging_name, cu.name AS customer_master,
      co.name AS company_name,
      COALESCE((SELECT SUM(qty) FROM sales WHERE sales_bargain_id = b.id${sCo}), 0) AS sold_qty,
      b.qty - COALESCE((SELECT SUM(qty) FROM sales WHERE sales_bargain_id = b.id${sCo}), 0)
            + ${returnSum('', nCo)} AS balance_qty,
      COALESCE((SELECT SUM(qty) FROM sales WHERE sales_bargain_id = b.id AND substr(sale_date, 1, 10) < ?${sCo}), 0) AS disp_before,
      COALESCE((SELECT SUM(qty) FROM sales WHERE sales_bargain_id = b.id AND substr(sale_date, 1, 10) >= ? AND substr(sale_date, 1, 10) <= ?${sCo}), 0) AS disp_period,
      (SELECT MAX(substr(sale_date, 1, 10)) FROM sales WHERE sales_bargain_id = b.id${sCo}) AS last_dispatch_date,
      COALESCE((SELECT SUM(delta) FROM bargain_adjustments WHERE kind = 'sales' AND bargain_id = b.id AND substr(adj_date, 1, 10) < ?), 0) AS adj_before,
      COALESCE((SELECT SUM(delta) FROM bargain_adjustments WHERE kind = 'sales' AND bargain_id = b.id AND substr(adj_date, 1, 10) >= ? AND substr(adj_date, 1, 10) <= ?), 0) AS adj_in,
      COALESCE((SELECT SUM(delta) FROM bargain_adjustments WHERE kind = 'sales' AND bargain_id = b.id AND substr(adj_date, 1, 10) > ?), 0) AS adj_after,
      ${returnSum('', nCo)} AS returned_qty,
      ${returnSum(" AND substr(nt.note_date, 1, 10) < ?", nCo)} AS ret_before,
      ${returnSum(" AND substr(nt.note_date, 1, 10) >= ? AND substr(nt.note_date, 1, 10) <= ?", nCo)} AS ret_in,
      ${returnSum(" AND substr(nt.note_date, 1, 10) > ?", nCo)} AS ret_after
    FROM sales_bargains b
    LEFT JOIN products pr ON pr.id = b.product_id
    LEFT JOIN packagings pk ON pk.id = b.packaging_id
    LEFT JOIN customers cu ON cu.id = b.customer_id
    LEFT JOIN companies co ON co.id = b.company_id
    ${vis ? 'WHERE b.bargain_date >= ?' : ''}
    ORDER BY b.id DESC
  `,
    args: vis ? [f, f, t, f, f, t, t, f, f, t, t, vis] : [f, f, t, f, f, t, t, f, f, t, t]
  })
  // When linked to the master, always show the master's current name (renames
  // propagate); otherwise fall back to the free-text name stored on the bargain.
  return toPlain(res).map((r) => ({ ...r, customer: r.customer_master || r.customer }))
}

// The return lines behind the register's Return figure, so a balance that went
// up can be traced to the note that put it back.
export async function listSalesBargainReturns(companyIds?: number[]): Promise<Row[]> {
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
  const res = await getClient().execute(`
    SELECT b.id AS bargain_id, nt.id AS note_id, nt.note_no, nt.note_date, nt.against_ref, nt.journal_entry_id AS entry_id,
           nt.company_id, co.name AS company_name, ni.qty, ni.rate, ni.amount,
           nt.gst_pct,
           -- The registers show a dispatch INCLUDING GST (amount + gst_amount),
           -- so a return has to be stated on the same basis or netting the two
           -- silently drops the tax. note_items.amount is taxable only.
           ROUND(ni.amount * (1 + COALESCE(nt.gst_pct, 0) / 100.0), 2) AS amount_incl,
           p.name AS product_name, nt.bargain_id AS explicit_bargain_id
      FROM notes nt
      JOIN note_items ni ON ni.note_id = nt.id
      JOIN sales_bargains b ON ${RETURN_MATCH}
      LEFT JOIN products p ON p.id = ni.product_id
      LEFT JOIN companies co ON co.id = nt.company_id
     WHERE nt.note_type = 'credit' AND nt.party_type = 'customer'
       ${cos.length ? `AND nt.company_id IN (${cos.join(',')})` : ''}
     ORDER BY nt.note_date, nt.id`)
  return toPlain(res)
}

// Customer credit notes carrying goods that no bargain could be matched to:
// no bargain named on the note, and no original invoice (or one that never drew
// on a bargain). Their quantity is NOT added to any balance, so they are
// reported rather than silently dropped.
export async function listUnattributedReturns(companyIds?: number[]): Promise<Row[]> {
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
  const res = await getClient().execute(`
    SELECT nt.id AS note_id, nt.note_no, nt.note_date, nt.against_ref, nt.company_id,
           cu.name AS customer, ni.qty, p.name AS product_name
      FROM notes nt
      JOIN note_items ni ON ni.note_id = nt.id
      LEFT JOIN customers cu ON cu.id = nt.party_id
      LEFT JOIN products p ON p.id = ni.product_id
     WHERE nt.note_type = 'credit' AND nt.party_type = 'customer'
       ${cos.length ? `AND nt.company_id IN (${cos.join(',')})` : ''}
       AND NOT EXISTS (SELECT 1 FROM sales_bargains b WHERE ${RETURN_MATCH})
     ORDER BY nt.note_date, nt.id`)
  return toPlain(res)
}

// Format: FGCODE/DD-MM/PARTY/SERIAL (mirrors the purchase bargain number).
// FGCODE = finished-good product code; PARTY = customer; SERIAL = continuous.
async function nextSalesBargainNo(
  productId: number,
  customer: string,
  dateStr: string
): Promise<string> {
  const c = getClient()
  const prodRes = await c.execute({
    sql: 'SELECT code, name FROM products WHERE id = ?',
    args: [productId]
  })
  const fg = (
    prodRes.rows.length ? String(prodRes.rows[0].code || prodRes.rows[0].name || 'FG') : 'FG'
  )
    .replace(/\s+/g, '')
    .toUpperCase()
  const party = String(customer || 'PARTY').replace(/\s+/g, '').toUpperCase() || 'PARTY'

  // Serial resets every calendar month, GLOBAL across companies (bargains are
  // general), mirroring purchase bargains.
  const monthKey = String(dateStr).slice(0, 7) // yyyy-mm
  const res = await c.execute({
    sql: 'SELECT bargain_no FROM sales_bargains WHERE substr(bargain_date, 1, 7) = ?',
    args: [monthKey]
  })
  let maxSeq = 0
  for (const r of res.rows) {
    const parts = String(r.bargain_no).split('/')
    const seq = parseInt(parts[parts.length - 1] ?? '0', 10)
    if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq
  }
  const serial = String(maxSeq + 1).padStart(2, '0')
  return `${fg}/${dayMonth(dateStr)}/${party}/${serial}`
}

// Quantity already sold against a sales bargain.
async function salesBargainSold(id: number): Promise<number> {
  const r = await getClient().execute({
    sql: 'SELECT COALESCE(SUM(qty), 0) AS q FROM sales WHERE sales_bargain_id = ?',
    args: [id]
  })
  return n(r.rows[0]?.q)
}

// Sale-bargain classification (mirrors the purchase-bargain type tabs).
const SALE_CATEGORIES = ['FINISHED_OIL', 'FATTY', 'SCRAP', 'SPENT_EARTH', 'MISC']
function saleCategory(v: unknown): string {
  const s = String(v || '').toUpperCase()
  return SALE_CATEGORIES.includes(s) ? s : 'FINISHED_OIL'
}

// Shared field checks (mirrors the purchase bargain validation).
function validateSalesBargainInput(v: Row): void {
  if (!v.customer || !String(v.customer).trim()) throw new Error('Customer is required')
  if (!v.product_id) throw new Error('Product is required')
  if (n(v.qty) <= 0) throw new Error('Quantity must be greater than zero')
  if (n(v.rate) <= 0) throw new Error('Rate must be greater than zero')
  // A contract cannot expire on or before the day it was struck — a rate that
  // expires the same day was never valid for anything, and one expiring earlier
  // is a typo. Same rule the purchase bargain enforces.
  const struck = String(v.bargain_date || '').slice(0, 10)
  const expires = String(v.rate_expiry_date || '').slice(0, 10)
  if (struck && expires && expires <= struck) {
    throw new Error(
      expires === struck
        ? 'Rate expiry cannot be the same day as the bargain — it has to be after it'
        : 'Rate expiry cannot be before the bargain date'
    )
  }
}

// `opts.companyId`: see createBargain — a balance moved off a bargain lands in
// that bargain's book.
export async function createSalesBargain(v: Row, opts?: { companyId?: number }): Promise<{ id: number; bargain_no: string }> {
  validateSalesBargainInput(v)
  const bargain_no = await nextSalesBargainNo(
    n(v.product_id),
    String(v.customer || ''),
    String(v.bargain_date)
  )
  const res = await getClient().execute({
    sql: `INSERT INTO sales_bargains (company_id, bargain_no, manual_bargain_no, bargain_date, customer, customer_id, product_id, qty, uom, rate, rate_expiry_date, status, note, sale_type, sale_category, packaging_id, freight_term, gst_pct, gst_type, allowed_shortage_pct)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      opts?.companyId || getActiveCompanyId(),
      bargain_no,
      v.manual_bargain_no ? String(v.manual_bargain_no).trim() : null,
      v.bargain_date,
      v.customer || null,
      v.customer_id ? n(v.customer_id) : null,
      n(v.product_id),
      n(v.qty),
      v.uom || 'MT',
      n(v.rate),
      v.rate_expiry_date || null,
      v.note || null,
      v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      saleCategory(v.sale_category),
      v.packaging_id ? n(v.packaging_id) : null,
      v.freight_term === 'DLD' ? 'DLD' : 'FREIGHT_ON_GOODS',
      n(v.gst_pct),
      v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
      shortagePct(v)
    ]
  })
  const newId = Number(res.lastInsertRowid)
  // WHAT THIS BARGAIN HAS BEEN THROUGH.
  //
  // A rate corrected from 1,30,000 to 1,27,000 and one corrected the other way
  // look identical in an activity log, and the invoices raised in between get
  // argued about on memory. The purchase side has kept this trail for a while;
  // the selling side kept nothing at all, which is why its history panel would
  // have opened empty.
  await recordChanges(
    'sales_bargains',
    newId,
    bargain_no,
    null,
    { ...v, bargain_no, qty: n(v.qty), rate: n(v.rate) },
    SALES_BARGAIN_FIELDS,
    'created'
  )
  return { id: newId, bargain_no }
}

export async function updateSalesBargain(
  id: number,
  v: Row
): Promise<{ id: number; bargain_no: string; rate_changed_from: number | null; rate: number }> {
  validateSalesBargainInput(v)
  // Once anything is sold against it, the customer and product are locked and
  // the quantity can't drop below what's already been sold.
  // The WHOLE row, not the five columns the locks need: it is also the
  // "before" the history is diffed against, and a column left out of it would
  // silently never appear as a change.
  const cur = await getClient().execute({
    sql: 'SELECT * FROM sales_bargains WHERE id = ?',
    args: [id]
  })
  if (!cur.rows.length) throw new Error('Sales bargain not found')
  const beforeRow = toPlain(cur)[0]
  // What the rate WAS, so the save can say that it moved. Nothing is re-priced
  // here: every invoice keeps the rate it was billed at, and the caller offers
  // the correction for a person to accept — see rerateSalesForBargain.
  const oldRate = n((cur.rows[0] as unknown as Row).rate)
  const sold = await salesBargainSold(id)
  if (sold > 1e-6) {
    // Compare by master id when linked (so a rename isn't seen as a change);
    // fall back to the free-text name for un-linked legacy bargains.
    const curId = n(cur.rows[0].customer_id)
    const newId = n(v.customer_id)
    const changed =
      curId > 0 || newId > 0
        ? curId !== newId
        : String(v.customer || '').trim() !== String(cur.rows[0].customer || '').trim()
    if (changed) {
      throw new Error('Cannot change the customer — this bargain already has sales')
    }
    if (n(v.product_id) !== n(cur.rows[0].product_id)) {
      throw new Error('Cannot change the product — this bargain already has sales')
    }
    if (n(v.qty) < sold - 1e-6) {
      throw new Error(`Quantity cannot be below the ${sold.toFixed(3)} already sold on this bargain`)
    }
  }
  await getClient().execute({
    sql: `UPDATE sales_bargains SET bargain_date = ?, customer = ?, customer_id = ?, product_id = ?, qty = ?, uom = ?,
          rate = ?, rate_expiry_date = ?, note = ?, sale_type = ?, sale_category = ?, packaging_id = ?, freight_term = ?, gst_pct = ?, gst_type = ?, manual_bargain_no = ?, allowed_shortage_pct = ? WHERE id = ?`,
    args: [
      v.bargain_date,
      v.customer || null,
      v.customer_id ? n(v.customer_id) : null,
      n(v.product_id),
      n(v.qty),
      v.uom || 'MT',
      n(v.rate),
      v.rate_expiry_date || null,
      v.note || null,
      v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      saleCategory(v.sale_category),
      v.packaging_id ? n(v.packaging_id) : null,
      v.freight_term === 'DLD' ? 'DLD' : 'FREIGHT_ON_GOODS',
      n(v.gst_pct),
      v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
      v.manual_bargain_no ? String(v.manual_bargain_no).trim() : null,
      shortagePct(v),
      id
    ]
  })
  await recordChanges(
    'sales_bargains',
    n(id),
    String(beforeRow.bargain_no || ''),
    beforeRow,
    { ...v, qty: n(v.qty), rate: n(v.rate) },
    SALES_BARGAIN_FIELDS
  )
  const newRate = n(v.rate)
  return {
    id,
    bargain_no: String((cur.rows[0] as unknown as Row).bargain_no || ''),
    rate_changed_from: Math.abs(oldRate - newRate) > 0.005 ? oldRate : null,
    rate: newRate
  }
}

/**
 * Every sales invoice raised on this bargain, with the rate each was billed at.
 *
 * A rate correction has to be able to say what it affects. The same question
 * the purchase side answers (see bargainLinkedInvoices): which invoices are
 * sitting on the old rate, and which already carry the new one — so the person
 * correcting it picks rather than remembers.
 */
export async function salesBargainLinkedInvoices(id: number): Promise<Row[]> {
  const res = await getClient().execute({
    sql: `SELECT s.id, s.invoice_no, s.sale_date, s.company_id, s.uom, s.qty,
                 s.rate AS billed_rate, s.amount, s.status,
                 co.name AS company_name,
                 COALESCE(cu.name, s.customer) AS customer_name
            FROM sales s
            LEFT JOIN companies co ON co.id = s.company_id
            LEFT JOIN customers cu ON cu.id = s.customer_id
           WHERE s.sales_bargain_id = ?
           ORDER BY s.sale_date, s.id`,
    args: [n(id)]
  })
  return toPlain(res)
}

/**
 * Bring chosen sales invoices onto a bargain's new rate, and re-post them.
 *
 * Correcting a bargain rate leaves every invoice already raised on it holding
 * the rate it was billed at — deliberately, because a rate is money and an
 * invoice must not re-price itself because a master changed. But often the
 * correction IS meant to reach them: a rate typed wrong on the day, found a
 * week later. Doing that one invoice at a time, through the form, is how a page
 * gets missed.
 *
 * Re-rating is not a field update. The rate decides the taxable amount, which
 * decides GST, which decides the TDS the customer withholds and the net — and
 * the customer ledger and the journal are posted from those. All of it is
 * recomputed from the invoice's OWN stored terms, so nothing changes except
 * what the rate implies.
 *
 * Each invoice is done in full or not at all, and one that fails is reported
 * rather than aborting the rest: a bulk action that stops halfway leaves the
 * book in a state nobody chose.
 */
export async function rerateSalesForBargain(
  bargainId: number,
  rate: number,
  saleIds: number[]
): Promise<{ updated: Row[]; failed: Row[] }> {
  const bid = n(bargainId)
  const newRate = Number(rate)
  if (!bid) throw new Error('Which bargain?')
  if (!Number.isFinite(newRate) || newRate <= 0) throw new Error('Enter a rate greater than zero')
  const ids = (Array.isArray(saleIds) ? saleIds : []).map((x) => n(x)).filter((x) => x > 0)
  if (!ids.length) throw new Error('Pick at least one invoice to bring onto the new rate')

  const c = getClient()
  const updated: Row[] = []
  const failed: Row[] = []

  for (const id of ids) {
    try {
      const cur = await c.execute({ sql: 'SELECT * FROM sales WHERE id = ? LIMIT 1', args: [id] })
      if (!cur.rows.length) {
        failed.push({ id, invoice_no: '', reason: 'That invoice no longer exists' })
        continue
      }
      const s = toPlain(cur)[0]
      if (n(s.sales_bargain_id) !== bid) {
        failed.push({ id, invoice_no: String(s.invoice_no || ''), reason: 'No longer on this bargain' })
        continue
      }
      const before = { amount: n(s.amount), rate: n(s.rate) }

      // The money, from the invoice's own terms and its new rate. A packed sale
      // is priced per case rather than per tonne, and re-pricing it off a
      // bargain rate would silently change what a carton costs — so it is
      // reported rather than quietly re-rated.
      if (String(s.sale_type || 'LOOSE') === 'PACKED' && n(s.rate_per_case) > 0) {
        failed.push({
          id,
          invoice_no: String(s.invoice_no || ''),
          reason: 'Priced per case — open it and set the case rate yourself'
        })
        continue
      }
      const qty = n(s.qty)
      const amount = round2(qty * newRate)
      const gstPct = n(s.gst_pct)
      const gstAmount = round2(amount * (gstPct / 100))
      const roundOff = round2(n(s.round_off))
      // No TDS — see SALE_TDS_PCT. A re-rated line drops any it carried.
      const tdsAmount = SALE_TDS_AMOUNT
      const net = round2(amount + gstAmount + roundOff - tdsAmount)

      await c.execute({
        sql: 'UPDATE sales SET rate = ?, amount = ?, gst_amount = ?, tds_pct = ?, tds_amount = ? WHERE id = ?',
        args: [newRate, amount, gstAmount, SALE_TDS_PCT, tdsAmount, id]
      })

      // The ledger and the journal, from the figures just written.
      await postCustomerReceivable(id, s.customer_id ? n(s.customer_id) : null, net, String(s.sale_date))
      await repostSaleJournal(id)

      updated.push({
        id,
        invoice_no: String(s.invoice_no || ''),
        rate: newRate,
        rate_before: before.rate,
        amount_before: before.amount,
        amount_after: amount
      })
    } catch (e) {
      failed.push({ id, invoice_no: '', reason: (e as Error).message })
    }
  }
  return { updated, failed }
}

export async function deleteSalesBargain(id: number): Promise<{ id: number }> {
  if ((await salesBargainSold(id)) > 1e-6) {
    throw new Error('This sales bargain has sales linked to it. Delete those sales first.')
  }
  // Read before it is gone. A deletion with no record of WHAT was deleted is
  // the one history entry people actually come looking for.
  const cur = await getClient().execute({ sql: 'SELECT * FROM sales_bargains WHERE id = ?', args: [id] })
  const gone = cur.rows.length ? toPlain(cur)[0] : null
  await getClient().execute({ sql: 'DELETE FROM sales_bargains WHERE id = ?', args: [id] })
  if (gone) {
    await recordChanges(
      'sales_bargains',
      n(id),
      String(gone.bargain_no || ''),
      gone,
      null,
      SALES_BARGAIN_FIELDS,
      'deleted'
    )
  }
  return { id }
}

// Add to (delta > 0) or remove from (delta < 0) a sales bargain's quantity,
// moving its open balance by the same amount. Can't drop below what's sold.
export async function adjustSalesBargainQty(
  id: number,
  delta: number,
  note?: string,
  date?: string
): Promise<{ id: number; qty: number }> {
  const c = getClient()
  const res = await c.execute({ sql: 'SELECT * FROM sales_bargains WHERE id = ?', args: [id] })
  if (!res.rows.length) throw new Error('Sales bargain not found')
  const b = toPlain(res)[0]
  const d = Number(delta) || 0
  if (d === 0) throw new Error('Enter a quantity to add or remove')
  // Rounded to the same 3 decimals qty is stored at — sold is a SUM() over
  // many dispatch rows and can carry residue past that (6.7034999...), which
  // a 1e-6 tolerance is too tight to absorb and refuses a square-off to
  // exactly what the screen already shows as fully sold.
  const sold = Math.round((await salesBargainSold(id)) * 1000) / 1000
  const newQty = Math.round((n(b.qty) + d) * 1000) / 1000
  // Zeroing out a bargain that is otherwise fully drawn is a legitimate
  // square-off, not an error — only a genuinely negative result is refused.
  if (newQty < -1e-9) throw new Error('The resulting quantity cannot go below zero')
  // Only a REDUCTION is held to the sold floor. A top-up can never leave a
  // bargain worse off — and one already sold past its contract (RPO/07-07/
  // SURYAFOODS/07: 350 contracted, 402.24 invoiced, 67.535 back on credit
  // notes) was refused every top-up below the gap, with a "remove" message.
  if (d < 0 && newQty < sold - 1e-6) {
    throw new Error(`Cannot remove below the ${sold.toFixed(3)} already sold on this bargain`)
  }
  const newNote = note ? `${b.note ? String(b.note) + '\n' : ''}${String(note).trim()}` : b.note
  await c.execute({
    sql: 'UPDATE sales_bargains SET qty = ?, note = ? WHERE id = ?',
    args: [newQty, newNote || null, id]
  })
  // Dated log so the top-up shows under "Addition" for its month in the register.
  const adjDate = (date && String(date).slice(0, 10)) || todayISO()
  await c.execute({
    sql: "INSERT INTO bargain_adjustments (kind, bargain_id, delta, adj_date, note) VALUES ('sales', ?, ?, ?, ?)",
    args: [id, d, adjDate, note ? String(note).trim() : null]
  })
  return { id, qty: newQty }
}

// MOVING A SALES BARGAIN'S OPEN BALANCE TO ANOTHER PRODUCT — the purchase
// side's moveBargainBalance, for what we sell. A new bargain for the chosen
// product is struck for the quantity and the same quantity comes off this one,
// in one transaction, each naming the other. Customer, company, freight, GST
// and shortage terms carry over; what is already dispatched stays where it is.
//
// Only a LOOSE bargain can move. A packed one is priced pack by pack on its own
// rate card, which belongs to its product's packs — there is nothing to carry.
export async function moveSalesBargainBalance(
  id: number,
  v: { product_id: number; qty: number; rate?: number; date?: string; note?: string }
): Promise<{ id: number; bargain_no: string; moved: number }> {
  return withDbTransaction(async () => {
    const c = getClient()
    const res = await c.execute({ sql: 'SELECT * FROM sales_bargains WHERE id = ?', args: [Number(id)] })
    if (!res.rows.length) throw new Error('Sales bargain not found')
    const b = toPlain(res)[0]
    if (String(b.sale_type || 'LOOSE') === 'PACKED') {
      throw new Error('A packed bargain is priced on its own SKU rate card, so its balance cannot move to another product — reduce it and strike a new bargain instead')
    }
    const toProd = n(v.product_id)
    if (!toProd) throw new Error('Pick the product to move the balance to')
    if (toProd === n(b.product_id)) throw new Error("That is this bargain's own product — pick another")
    const qty = Math.round(n(v.qty) * 1000) / 1000
    if (qty <= 0) throw new Error('Enter a quantity greater than zero')
    const uom = String(b.uom || 'MT')
    // The most that can go: what is open, and never below what is sold — the
    // same floor a plain reduction keeps. Returned goods count as open, but
    // the contracted quantity still cannot drop under the sold figure.
    const sold = Math.round((await salesBargainSold(Number(id))) * 1000) / 1000
    const open = Math.round((await salesBargainBalanceFor(Number(id), 0)) * 1000) / 1000
    const movable = Math.max(0, Math.min(open, Math.round((n(b.qty) - sold) * 1000) / 1000))
    if (qty > movable + 1e-6) {
      throw new Error(`Only ${movable} ${uom} can move off ${String(b.bargain_no)} — that is the most that can be moved`)
    }
    const date = (v.date && String(v.date).slice(0, 10)) || todayISO()
    const prods = await c.execute({ sql: 'SELECT id, name, material_type FROM products WHERE id IN (?, ?)', args: [n(b.product_id), toProd] })
    const prodOf = (pid: number): Row | undefined => toPlain(prods).find((r) => n(r.id) === pid)
    // The new product's own category, spelled the way the register files it
    // (a product's OIL is the sales side's FINISHED_OIL).
    const cat = String(prodOf(toProd)?.material_type || 'OIL')
      .trim()
      .toUpperCase()
      .replace(/\s+/g, '_')
      .replace(/^MISCELLANEOUS$/, 'MISC')
    const note = String(v.note || '').trim()
    const expiry = String(b.rate_expiry_date || '').slice(0, 10)
    const made = await createSalesBargain(
      {
        customer: b.customer,
        customer_id: b.customer_id,
        product_id: toProd,
        qty,
        uom,
        rate: n(v.rate) > 0 ? n(v.rate) : n(b.rate),
        bargain_date: date,
        rate_expiry_date: expiry && expiry > date ? expiry : null,
        note: `Moved from ${String(b.bargain_no)}${note ? ` — ${note}` : ''}`,
        sale_type: 'LOOSE',
        sale_category: cat === 'OIL' ? 'FINISHED_OIL' : cat,
        freight_term: b.freight_term,
        gst_pct: b.gst_pct,
        gst_type: b.gst_type,
        allowed_shortage_pct: b.allowed_shortage_pct
      },
      { companyId: n(b.company_id) || undefined }
    )
    const toName = String(prodOf(toProd)?.name || 'product')
    await adjustSalesBargainQty(Number(id), -qty, `Moved ${qty} ${uom} to ${made.bargain_no} (${toName})${note ? ` — ${note}` : ''}`, date)
    const spec = (label: string): FieldSpec[] => [{ key: 'moved', label, kind: 'text' }]
    await recordChanges('sales_bargains', Number(id), String(b.bargain_no), { moved: '' }, { moved: `${qty} ${uom} to ${made.bargain_no} · ${toName}` }, spec('Balance moved out'))
    await recordChanges('sales_bargains', made.id, made.bargain_no, { moved: '' }, { moved: `${qty} ${uom} from ${String(b.bargain_no)} · ${String(prodOf(n(b.product_id))?.name || 'product')}` }, spec('Balance moved in'))
    return { id: made.id, bargain_no: made.bargain_no, moved: qty }
  })
}

// Balance available on a sales bargain for a (possibly editing) sale.
async function salesBargainBalanceFor(bargainId: number, excludeSaleId: number): Promise<number> {
  const c = getClient()
  const b = await c.execute({ sql: 'SELECT qty FROM sales_bargains WHERE id = ?', args: [bargainId] })
  if (!b.rows.length) return Infinity
  const sold = await c.execute({
    sql: 'SELECT COALESCE(SUM(qty), 0) AS q FROM sales WHERE sales_bargain_id = ? AND id != ?',
    args: [bargainId, excludeSaleId || 0]
  })
  // Returned goods are back in our hands, so the bargain has room for them
  // again — the register says so, and this check has to agree or a quantity
  // shown as available would be refused on the invoice.
  const ret = await c.execute({
    sql: `SELECT COALESCE(SUM(ni.qty), 0) AS q
            FROM notes nt JOIN note_items ni ON ni.note_id = nt.id
            JOIN sales_bargains b ON b.id = ?
           WHERE nt.note_type = 'credit' AND nt.party_type = 'customer' AND ${RETURN_MATCH}`,
    args: [bargainId]
  })
  return n(b.rows[0].qty) - n(sold.rows[0]?.q) + n(ret.rows[0]?.q)
}

// Convert a quantity between units of the SAME dimension (mass or volume).
// Mismatched dimensions (e.g. L → MT, which needs density) are left as-is.
const UNIT_FACTOR: Record<string, { dim: 'mass' | 'vol'; f: number }> = {
  KG: { dim: 'mass', f: 1 },
  QUINTAL: { dim: 'mass', f: 100 },
  MT: { dim: 'mass', f: 1000 },
  TON: { dim: 'mass', f: 1000 },
  ML: { dim: 'vol', f: 0.001 },
  L: { dim: 'vol', f: 1 },
  KL: { dim: 'vol', f: 1000 }
}
export function convertQty(qty: number, from: string, to: string): number {
  const a = UNIT_FACTOR[String(from || '').toUpperCase()]
  const b = UNIT_FACTOR[String(to || '').toUpperCase()]
  if (!a || !b || a.dim !== b.dim) return qty
  return (qty * a.f) / b.f
}

// Base quantity a sale actually draws from stock, IN THE SALE/BARGAIN UNIT. For
// PACKED sales the packaging nesting (boxes × pouches_per_box × base_per_pouch
// + loose pouches × base_per_pouch) is computed in the packaging's base unit,
// then converted to the sale unit (e.g. 1000 cases × 15 KG = 15,000 KG = 15 MT).
// The value of one sale line. A PACKED line is priced on the cases it carries
// (rate_per_case x cases-equivalent, so a part box counts as its fraction) —
// never on the MT figure, because converting a case weight to MT is not always
// exact and the error lands straight on the money. Everything else is
// rate x quantity as before.
//
// Falls back to qty x rate when no per-case rate came in, so a line saved
// before this existed keeps valuing exactly as it did.
async function resolveSaleAmount(v: Row, qty: number, rate: number): Promise<number> {
  const perCase = n(v.rate_per_case)
  if (String(v.sale_type) !== 'PACKED' || !v.packaging_id || perCase <= 0) return qty * rate
  const p = await getClient().execute({
    sql: 'SELECT pouches_per_box, base_per_pouch FROM packagings WHERE id = ?',
    args: [n(v.packaging_id)]
  })
  if (!p.rows.length) return qty * rate
  const ppb = n(p.rows[0].pouches_per_box)
  const bpp = n(p.rows[0].base_per_pouch)
  if (ppb <= 0 || bpp <= 0) return qty * rate
  // Cases, plus any loose pouches as their fraction of a case.
  const cases = n(v.boxes) + n(v.pouches) / ppb
  return round2(cases * perCase)
}

async function resolveSaleQty(v: Row): Promise<{ qty: number; uom: string }> {
  // The sale's unit follows its bargain, then what was entered, then THE
  // PRODUCT'S OWN unit, and only then MT.
  //
  // The product step was missing, and MT was the fallback for everything —
  // so a loose sale of a PCS item with no bargain behind it was stamped MT.
  // That is how 162 cartons came to be booked as 162 tonnes on KRFL/529: the
  // money was right (162 x Rs 29.48) and the unit was not, which is worse
  // than a wrong figure because nothing about it looks wrong.
  let target = String(v.uom || '').trim()
  if (v.sales_bargain_id) {
    const b = await getClient().execute({
      sql: 'SELECT uom FROM sales_bargains WHERE id = ?',
      args: [n(v.sales_bargain_id)]
    })
    if (b.rows.length && b.rows[0].uom) target = String(b.rows[0].uom)
  }
  if (!target && n(v.product_id)) {
    const p = await getClient()
      .execute({ sql: 'SELECT uom FROM products WHERE id = ?', args: [n(v.product_id)] })
      .catch(() => null)
    if (p?.rows.length && p.rows[0].uom) target = String(p.rows[0].uom)
  }
  if (!target) target = 'MT'

  if (String(v.sale_type) === 'PACKED' && v.packaging_id) {
    const p = await getClient().execute({
      sql: 'SELECT pouches_per_box, base_per_pouch, base_uom FROM packagings WHERE id = ?',
      args: [n(v.packaging_id)]
    })
    if (p.rows.length) {
      const ppb = n(p.rows[0].pouches_per_box)
      const bpp = n(p.rows[0].base_per_pouch)
      const baseUom = String(p.rows[0].base_uom || 'KG')
      const baseQty = n(v.boxes) * ppb * bpp + n(v.pouches) * bpp
      const qty = Math.round(convertQty(baseQty, baseUom, target) * 1e6) / 1e6
      return { qty, uom: target }
    }
  }
  return { qty: n(v.qty), uom: target }
}

// Freight is billed per the unit the transporter actually charges against —
// per CASE for a packed dispatch, per TONNE (the resolved sale qty) for a
// loose one — not the tonnage-equivalent quantity resolveSaleQty resolves
// for stock-drawing purposes (1000 cases of 15kg reads as 15 MT there, but
// the transporter's rate is quoted per case, not per those 15 MT).
// The quantity the transporter is paid on. Loose oil is billed on what the
// customer actually took in (received_qty, captured when the invoice is marked
// Unloaded) rather than what left the gate — the client's rule, and the same
// basis the purchase side uses. Until it is weighed in, the dispatched qty
// stands in, so freight is never understated while a tanker is in transit.
async function resolveFreightQty(v: Row, qty: number): Promise<number> {
  if (String(v.sale_type) === 'PACKED' && v.packaging_id) {
    const p = await getClient().execute({
      sql: 'SELECT pouches_per_box FROM packagings WHERE id = ?',
      args: [n(v.packaging_id)]
    })
    const ppb = p.rows.length ? n(p.rows[0].pouches_per_box) : 0
    const boxes = n(v.boxes)
    const pouches = n(v.pouches)
    return ppb > 0 ? boxes + pouches / ppb : boxes
  }
  return v.received_qty != null && n(v.received_qty) > 0 ? n(v.received_qty) : qty
}

// Blank means "no override" and must stay NULL, so the invoice keeps falling
// back to its bargain and then to the mill-wide default. A typed 0 is a real
// answer -- no tolerance at all -- and is not the same thing.
function shortagePct(v: Row): number | null {
  return v.allowed_shortage_pct != null && v.allowed_shortage_pct !== ''
    ? Number(v.allowed_shortage_pct)
    : null
}

// A shortage beyond the agreed tolerance on a delivered load, as a debit note
// against the transporter.
//
// Mirrors advancePurchaseTanker on the buying side down to the entry type, so
// one rule produces one kind of row whichever direction the tanker was
// travelling — and the Freight Working register, which already reads
// 'shortage_penalty' rows, picks it up on the outward side with no change.
//
// Negative, because it is money coming BACK off what the transporter is owed:
// their freight line and this debit note sit under the same bill, and the bill
// nets to what is actually payable.
// THE ALLOWANCE IS THE WHOLE INVOICE'S (one lorry, one tolerance): every line
// of the invoice is judged together and the shortage beyond goes on as ONE line,
// on the invoice's first line that carries the transporter. A line over-received
// nets a line under. renderer lib/saleShortage.ts invoiceShortages is the same rule.
// WHAT A TRANSPORTER LINE HAS ALREADY BEEN SETTLED BY - a transporter bill, a
// debit note, a write-off. Read before a sale's lines are re-written and put back
// on the new ones after, so a re-save never makes a booked line look unbilled.
async function holdSaleClaims(saleIds: number[]): Promise<Row[]> {
  if (!saleIds.length) return []
  return toPlain(
    await getClient().execute({
      sql: `SELECT id, sale_id, entry_type, bill_id, note_id, waived_at, waived_by, waived_reason, waived_entry_id
              FROM transporter_ledger
             WHERE sale_id IN (${saleIds.map(() => '?').join(',')})
               AND (bill_id IS NOT NULL OR note_id IS NOT NULL OR waived_at IS NOT NULL)
             ORDER BY id`,
      args: saleIds
    })
  )
}

// Put held claims on the re-written lines: same entry type, the line's new sale
// id (old -> new), else any line of that type left on the invoice.
async function restoreSaleClaims(held: Row[], toNew: Map<number, number>): Promise<void> {
  if (!held.length) return
  const c = getClient()
  const newIds = [...new Set(toNew.values())]
  const fresh = toPlain(
    await c.execute({
      sql: `SELECT id, sale_id, entry_type FROM transporter_ledger WHERE sale_id IN (${newIds.map(() => '?').join(',')}) ORDER BY id`,
      args: newIds
    })
  )
  const used = new Set<number>()
  for (const h of held) {
    const want = toNew.get(n(h.sale_id))
    const pick =
      fresh.find((f) => !used.has(n(f.id)) && String(f.entry_type) === String(h.entry_type) && n(f.sale_id) === want) ||
      fresh.find((f) => !used.has(n(f.id)) && String(f.entry_type) === String(h.entry_type))
    // shortage: none left (received qty corrected to within tolerance) - the note stays, unlinked.
    if (!pick) continue
    used.add(n(pick.id))
    await c.execute({
      sql: `UPDATE transporter_ledger SET bill_id = ?, note_id = ?, waived_at = ?, waived_by = ?, waived_reason = ?, waived_entry_id = ? WHERE id = ?`,
      args: [h.bill_id ?? null, h.note_id ?? null, h.waived_at ?? null, h.waived_by ?? null, h.waived_reason ?? null, h.waived_entry_id ?? null, n(pick.id)]
    })
    if (h.note_id != null) await c.execute({ sql: "UPDATE notes SET ledger_id = ? WHERE id = ? AND ledger_table = 'transporter_ledger'", args: [n(pick.id), n(h.note_id)] })
    // An insurance claim's linked receipts follow the line (table made on first use).
    await c.execute({ sql: 'UPDATE shortage_recoveries SET line_id = ? WHERE line_id = ?', args: [n(pick.id), n(h.id)] }).catch(() => {})
  }
}

export async function postSaleShortageDebit(saleId: number, dry = false): Promise<number> {
  const c = getClient()
  const me = (await c.execute({ sql: 'SELECT invoice_group, company_id FROM sales WHERE id = ?', args: [saleId] })).rows[0] as unknown as Row | undefined
  if (!me) return 0
  const lines = me.invoice_group
    ? ((await c.execute({
        sql: `SELECT s.*, sb.allowed_shortage_pct AS bargain_allowed_shortage_pct
                FROM sales s LEFT JOIN sales_bargains sb ON sb.id = s.sales_bargain_id
               WHERE s.invoice_group = ? AND s.company_id = ? ORDER BY s.id`,
        args: [String(me.invoice_group), n(me.company_id)]
      })).rows as unknown as Row[])
    : []
  if (lines.length < 2) return postLineShortageDebit(saleId, dry)
  const ids = lines.map((l) => n(l.id))
  const ph = ids.map(() => '?').join(',')
  // A shortage already claimed (debit note, bill, write-off) stays as it is.
  const claimed = (await c.execute({
    sql: `SELECT 1 FROM transporter_ledger WHERE sale_id IN (${ph}) AND entry_type = 'shortage_penalty'
            AND (note_id IS NOT NULL OR bill_id IS NOT NULL OR waived_at IS NOT NULL) LIMIT 1`,
    args: ids
  })).rows.length
  if (claimed) return 0
  if (!dry) await c.execute({ sql: `DELETE FROM transporter_ledger WHERE sale_id IN (${ph}) AND entry_type = 'shortage_penalty'`, args: ids })
  const judged = lines.filter(
    (l) => String(l.freight_term) === 'DLD' && l.received_qty != null && n(l.is_trading) !== 1 && n(l.qty) > 0 && l.transporter_id && n(l.deduct_freight) !== 1
  )
  if (!judged.length) return 0
  let pool = 0
  for (const l of judged) pool += (n(l.qty) * (await allowedShortagePct(l))) / 100
  const shortage = Math.max(0, judged.reduce((t, l) => t + n(l.qty) - n(l.received_qty), 0))
  const excess = Math.max(0, shortage - pool)
  const pos = judged.reduce((t, l) => t + Math.max(0, n(l.qty) - n(l.received_qty)), 0)
  // Each short line's share of the excess at its own rate.
  const charge = round2(pos > 0 ? judged.reduce((t, l) => t + (excess * Math.max(0, n(l.qty) - n(l.received_qty))) / pos * n(l.rate), 0) : 0)
  if (charge <= 0.004 || dry) return charge > 0.004 ? charge : 0
  const anchor = judged[0]
  const pct = await allowedShortagePct(anchor)
  await c.execute({
    sql: `INSERT INTO transporter_ledger (transporter_id, sale_id, entry_date, entry_type, amount, note, company_id)
          VALUES (?, ?, ?, 'shortage_penalty', ?, ?, ?)`,
    args: [
      n(anchor.transporter_id),
      n(anchor.id),
      anchor.unloaded_date || anchor.sale_date || null,
      -charge,
      `Oil shortage ${excess.toFixed(3)} ${String(anchor.uom || '')} beyond ${pct}% tolerance (whole invoice)`,
      n(anchor.company_id) || getActiveCompanyId()
    ]
  })
  return charge
}

// A one-line invoice: judged on its own.
async function postLineShortageDebit(saleId: number, dry = false): Promise<number> {
  const c = getClient()
  // A shortage already claimed (debit note, bill, write-off) stays as it is.
  const claimed = (await c.execute({
    sql: `SELECT 1 FROM transporter_ledger WHERE sale_id = ? AND entry_type = 'shortage_penalty'
            AND (note_id IS NOT NULL OR bill_id IS NOT NULL OR waived_at IS NOT NULL) LIMIT 1`,
    args: [saleId]
  })).rows.length
  if (claimed) return 0
  if (!dry)
    await c.execute({
      sql: "DELETE FROM transporter_ledger WHERE sale_id = ? AND entry_type = 'shortage_penalty'",
      args: [saleId]
    })
  const r = await c.execute({
    sql: `SELECT s.*, sb.allowed_shortage_pct AS bargain_allowed_shortage_pct
            FROM sales s LEFT JOIN sales_bargains sb ON sb.id = s.sales_bargain_id
           WHERE s.id = ?`,
    args: [saleId]
  })
  if (!r.rows.length) return 0
  const row = r.rows[0] as unknown as Row

  // Only a delivered load that we carried and have actually weighed in.
  if (String(row.freight_term) !== 'DLD') return 0
  if (row.received_qty == null) return 0
  if (n(row.is_trading) === 1) return 0
  const transporterId = row.transporter_id ? n(row.transporter_id) : null
  if (!transporterId) return 0
  // The customer settling the truck directly means we hold no transporter
  // ledger for this delivery, so there is nothing to debit — the same reason
  // the freight itself is not posted.
  if (n(row.deduct_freight) === 1) return 0

  const dispatched = n(row.qty)
  if (dispatched <= 0) return 0
  const pct = await allowedShortagePct(row)
  const shortage = Math.max(0, dispatched - n(row.received_qty))
  const excess = Math.max(0, shortage - (dispatched * pct) / 100)
  const charge = round2(excess * n(row.rate))
  if (charge <= 0.004) return 0
  if (dry) return charge

  await c.execute({
    sql: `INSERT INTO transporter_ledger (transporter_id, sale_id, entry_date, entry_type, amount, note, company_id)
          VALUES (?, ?, ?, 'shortage_penalty', ?, ?, ?)`,
    args: [
      transporterId,
      saleId,
      row.unloaded_date || row.sale_date || null,
      -charge,
      `Oil shortage ${excess.toFixed(3)} ${String(row.uom || '')} beyond ${pct}% tolerance`,
      n(row.company_id) || getActiveCompanyId()
    ]
  })
  return charge
}

// Invoice first, then its rate contract, then the mill-wide default. A blank
// is "not answered here" and passes the question up; a stored 0 is an answer.
async function allowedShortagePct(row: Row): Promise<number> {
  if (row.allowed_shortage_pct != null && row.allowed_shortage_pct !== '') return n(row.allowed_shortage_pct)
  if (row.bargain_allowed_shortage_pct != null && row.bargain_allowed_shortage_pct !== '') {
    return n(row.bargain_allowed_shortage_pct)
  }
  return n((await getSetting('allowed_shortage_pct')) ?? '0')
}

// DLD deliveries: we manage the transporter, so post the freight to the
// transporter ledger (we owe them) and recover it from the customer (they owe
// us). Freight-on-goods deliveries post nothing. Replaces any prior entries.
async function postSaleFreight(saleId: number, v: Row, qty: number): Promise<number> {
  const c = getClient()
  // Only the freight is re-written here. The shortage line is postSaleShortageDebit's,
  // and a claimed one (debit note, bill, write-off) must survive a re-save - wiping it
  // left DN/3 on KRFL/678 orphaned and the ₹774 asked for again.
  const held = await holdSaleClaims([saleId])
  await c.execute({ sql: "DELETE FROM transporter_ledger WHERE sale_id = ? AND entry_type <> 'shortage_penalty'", args: [saleId] })
  await c.execute({ sql: "DELETE FROM customer_ledger WHERE sale_id = ? AND entry_type = 'freight'", args: [saleId] })
  if (String(v.freight_term) !== 'DLD') return 0
  const transporterId = v.transporter_id ? n(v.transporter_id) : null
  // Same basis as the invoice's own figure: rate x the qty resolved by
  // resolveFreightQty (received once unloaded, dispatched until then).
  const amount = n(v.transport_rate) > 0 ? round2(qty * n(v.transport_rate)) : n(v.transport_amount)
  if (!transporterId || amount <= 0) return amount > 0 ? amount : 0
  const companyId = getActiveCompanyId()
  // Deducted from the invoice = the customer settles the truck, so this freight
  // is NOT ours to pay: no transporter-ledger row, and nothing for it to reach
  // the Freight Outward Working register with. The sale voucher still carries
  // the cost (Dr FREIGHT OUTWARD) and the customer's bill is already net of it.
  if (v.deduct_freight) return amount
  await c.execute({
    // accrued = 0: the sale voucher no longer carries this freight (see
    // postSaleInvoiceJournal), so it is in no ledger yet — the transporter's
    // bill books it as the expense when it is entered.
    sql: `INSERT INTO transporter_ledger (transporter_id, sale_id, entry_date, entry_type, amount, note, company_id, accrued)
          VALUES (?, ?, ?, 'freight', ?, 'Delivery freight', ?, 0)`,
    args: [transporterId, saleId, v.sale_date, amount, companyId]
  })
  await restoreSaleClaims(held.filter((h) => String(h.entry_type) !== 'shortage_penalty'), new Map([[saleId, saleId]]))
  // Freight recovered from the customer, on top of the goods value.
  const customerId = v.customer_id ? n(v.customer_id) : null
  if (customerId) {
    await c.execute({
      sql: `INSERT INTO customer_ledger (customer_id, sale_id, entry_date, entry_type, amount, note, company_id)
            VALUES (?, ?, ?, 'freight', ?, 'Delivery freight recovered', ?)`,
      args: [customerId, saleId, v.sale_date, -Math.abs(amount), companyId]
    })
  }
  return amount
}

/**
 * MONEY WITHOUT GOODS.
 *
 * A rate adjustment is a line of the bill whose whole content is a figure: a
 * rate settled after the oil went out, an allowance, a discount struck at the
 * end of a month. It names the product — or the packed SKU — it concerns, so
 * the bill still reads a year later, and it carries NO quantity. That is the
 * point of it, and the reason it must never reach the stock register: any
 * quantity at all would be a lie there, either goods that never moved or a
 * figure divided into a tonnage nobody agreed.
 *
 * Everything that could move stock is forced flat here rather than trusted
 * from the form — qty, boxes and pouches to zero, affects_stock and
 * track_stock to 0 — and it is forced on every save, so a later edit that
 * types a quantity into one of them cannot bring it back.
 *
 * The figure IS the amount; nothing multiplies it. A negative one credits the
 * customer, which is what an allowance usually is.
 */
function rateAdjAmount(v: Row): number {
  // `rate` is the box the screen fills. `amount` is accepted too, so a caller
  // that thinks in amounts rather than rates is not punished for it.
  const raw = v.rate !== '' && v.rate != null ? n(v.rate) : n(v.amount)
  return round2(raw)
}

/** The stock-affecting half of a sale, flattened. Used by create and update. */
function rateAdjColumns(v: Row): Row {
  return {
    qty: 0,
    uom: String(v.uom || 'MT'),
    boxes: 0,
    pouches: 0,
    rate_per_case: null,
    affects_stock: 0,
    track_stock: 0,
    // No journey: nothing is being delivered, so the line is done the moment
    // it is raised and lands in the ledger with the rest of the invoice.
    stage: 'unloaded' as DispatchStage,
    status: 'done' as const,
    // A bill line cannot also be a freight contract.
    freight_term: 'FREIGHT_ON_GOODS',
    transporter_id: null,
    transport_rate: 0,
    transport_amount: 0
  }
}

/** Raise one. Nothing here can touch stock — see rateAdjColumns. */
async function createRateAdjustment(v: Row, productId: number): Promise<{ id: number }> {
  const amount = rateAdjAmount(v)
  if (!amount) throw new Error('Give the amount of the adjustment — a rate adjustment of nothing is not a line')
  const k = rateAdjColumns(v)
  const gstPct = n(v.gst_pct)
  // On the adjustment itself, not on any goods: an allowance on a taxed sale
  // carries the same tax, in the opposite direction when it is a credit.
  const gstAmount = round2(amount * (gstPct / 100))
  const roundOff = round2(n(v.round_off) || 0)
  const customerId = v.customer_id ? n(v.customer_id) : null
  // No TDS — see SALE_TDS_PCT.
  const tdsPct = SALE_TDS_PCT
  const tdsAmount = SALE_TDS_AMOUNT
  const net = amount + gstAmount + roundOff - tdsAmount
  const dates = resolveStageDates(k.stage, v, String(v.sale_date || '') || todayLocal())

  const res = await getClient().execute({
    sql: `INSERT INTO sales (company_id, sale_date, invoice_no, invoice_group, customer, customer_id, product_id, sales_bargain_id,
            qty, uom, rate, amount, gst_pct, gst_amount, gst_type, round_off, round_off_manual, tds_pct, tds_amount, status,
            dispatch_stage, track_stock, loaded_date, transit_date, unloaded_date, note, sale_type, packaging_id, boxes, pouches,
            freight_term, transporter_id, transport_rate, transport_amount, is_trading, affects_stock, deduct_freight,
            rate_per_case, allowed_shortage_pct, is_rate_adj)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    args: [
      getActiveCompanyId(),
      v.sale_date,
      v.invoice_no || null,
      v.invoice_group || null,
      v.customer || null,
      customerId,
      productId,
      // No bargain balance is consumed: nothing was delivered against it.
      null,
      k.qty,
      k.uom,
      amount,
      amount,
      gstPct,
      gstAmount,
      v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
      roundOff,
      v.round_off_manual ? 1 : 0,
      tdsPct,
      tdsAmount,
      k.status,
      k.stage,
      k.track_stock,
      dates.loaded_date,
      dates.transit_date,
      dates.unloaded_date,
      v.note || null,
      v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      v.packaging_id ? n(v.packaging_id) : null,
      k.boxes,
      k.pouches,
      k.freight_term,
      k.transporter_id,
      k.transport_rate,
      k.transport_amount,
      v.is_trading ? 1 : 0,
      k.affects_stock,
      0,
      k.rate_per_case,
      0
    ] as never[]
  })
  const id = Number(res.lastInsertRowid)
  // The money still posts exactly as a sale line's does — it is the same
  // receivable and the same voucher. Only the goods half is absent.
  await stampReturnSupplier(id, v)
  await postCustomerReceivable(id, v.return_supplier_id ? null : customerId, net, String(v.sale_date))
  await postSaleEntry(id, v, amount, gstAmount, roundOff, k.transport_amount, tdsAmount)
  // No freight, no shortage, and no paired purchase in the other company: a
  // rate settled between our own two companies is a decision on both sides,
  // and raising one half automatically would put a figure in books nobody
  // looked at. It is entered there in its own right.
  return { id }
}

/** Change one. The same flattening runs again, so an edit cannot revive a qty. */
async function updateRateAdjustment(id: number, v: Row, productId: number): Promise<{ id: number }> {
  const amount = rateAdjAmount(v)
  if (!amount) throw new Error('Give the amount of the adjustment — a rate adjustment of nothing is not a line')
  const k = rateAdjColumns(v)
  const gstPct = n(v.gst_pct)
  const gstAmount = round2(amount * (gstPct / 100))
  const roundOff = round2(n(v.round_off) || 0)
  const customerId = v.customer_id ? n(v.customer_id) : null
  // No TDS — see SALE_TDS_PCT.
  const tdsPct = SALE_TDS_PCT
  const tdsAmount = SALE_TDS_AMOUNT
  const net = amount + gstAmount + roundOff - tdsAmount
  const dates = resolveStageDates(k.stage, v, String(v.sale_date || '') || todayLocal())

  await getClient().execute({
    sql: `UPDATE sales SET sale_date = ?, invoice_no = ?, customer = ?, customer_id = ?, product_id = ?, sales_bargain_id = NULL,
            qty = ?, uom = ?, rate = ?, amount = ?, gst_pct = ?, gst_amount = ?, gst_type = ?, round_off = ?, round_off_manual = ?,
            tds_pct = ?, tds_amount = ?, status = ?, dispatch_stage = ?, track_stock = ?, loaded_date = ?, transit_date = ?,
            unloaded_date = ?, note = ?, sale_type = ?, packaging_id = ?, boxes = ?, pouches = ?, freight_term = ?,
            transporter_id = ?, transport_rate = ?, transport_amount = ?, affects_stock = ?, deduct_freight = 0,
            rate_per_case = ?, allowed_shortage_pct = 0, is_rate_adj = 1
          WHERE id = ?`,
    args: [
      v.sale_date,
      v.invoice_no || null,
      v.customer || null,
      customerId,
      productId,
      k.qty,
      k.uom,
      amount,
      amount,
      gstPct,
      gstAmount,
      v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
      roundOff,
      v.round_off_manual ? 1 : 0,
      tdsPct,
      tdsAmount,
      k.status,
      k.stage,
      k.track_stock,
      dates.loaded_date,
      dates.transit_date,
      dates.unloaded_date,
      v.note || null,
      v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      v.packaging_id ? n(v.packaging_id) : null,
      k.boxes,
      k.pouches,
      k.freight_term,
      k.transporter_id,
      k.transport_rate,
      k.transport_amount,
      k.affects_stock,
      k.rate_per_case,
      id
    ] as never[]
  })
  await stampReturnSupplier(id, v)
  await postCustomerReceivable(id, v.return_supplier_id ? null : customerId, net, String(v.sale_date))
  await postSaleEntry(id, v, amount, gstAmount, roundOff, k.transport_amount, tdsAmount)
  // Anything the line used to carry as a delivery is cleared, in case it was
  // an ordinary sale before this edit.
  await getClient().execute({ sql: 'DELETE FROM transporter_ledger WHERE sale_id = ?', args: [id] })
  await getClient().execute({
    sql: "DELETE FROM customer_ledger WHERE sale_id = ? AND entry_type = 'freight'",
    args: [id]
  })
  return { id }
}

// PURCHASE RETURN — a sale billed to a supplier (the Sale type on the form).
// The line keeps no customer; it names the supplier, whose ledger the voucher
// debits (postSaleInvoiceJournal). A save that does not mention it leaves what
// is stored alone.
async function stampReturnSupplier(id: number, v: Row): Promise<void> {
  if (!('return_supplier_id' in v)) return
  const sid = n(v.return_supplier_id) || null
  let name: string | null = null
  if (sid) {
    const r = await getClient().execute({ sql: 'SELECT name FROM suppliers WHERE id = ?', args: [sid] })
    if (!r.rows.length) throw new Error('That supplier no longer exists')
    name = String((r.rows[0] as unknown as Row).name || '').trim()
  }
  await getClient().execute({
    sql: `UPDATE sales SET return_supplier_id = ?, customer_id = CASE WHEN ? IS NULL THEN customer_id ELSE NULL END,
                 customer = COALESCE(?, customer) WHERE id = ?`,
    args: [sid, sid, name, id]
  })
  // The bargain it goes back against — only with a supplier, and only one of
  // that supplier's.
  if ('return_bargain_id' in v || !sid) {
    let bid = sid ? n(v.return_bargain_id) || null : null
    if (bid) {
      const b = await getClient().execute({ sql: 'SELECT supplier_id FROM bargains WHERE id = ?', args: [bid] })
      if (!b.rows.length) throw new Error('That purchase bargain no longer exists')
      if (n((b.rows[0] as unknown as Row).supplier_id) !== sid) bid = null
    }
    await getClient().execute({ sql: 'UPDATE sales SET return_bargain_id = ? WHERE id = ?', args: [bid, id] })
  }
}

export async function createSale(v: Row): Promise<{ id: number }> {
  return withDbTransaction(async () => {
  const productId = n(v.product_id)
  if (!productId) throw new Error('Select a product')
  // One invoice number, one invoice — though an invoice may of course run to
  // several products, and each of those is a row of its own sharing this
  // group, so lines of the same invoice are not rivals. Trading sales come
  // through here as well, line by line and with no group, each counting as an
  // invoice in its own right.
  await assertSalesInvoiceNoFree(v, getActiveCompanyId(), undefined, !!v.invoice_no_grandfathered)
  // A rate adjustment has no quantity, so the guard below would refuse it and
  // nothing about a delivery applies. It takes its own road.
  if (v.is_rate_adj) return createRateAdjustment(v, productId)
  const { qty, uom } = await resolveSaleQty(v)
  if (qty <= 0) throw new Error('Quantity must be greater than zero')
  const rate = n(v.rate)
  if (rate < 0) throw new Error('Rate cannot be negative')
  const amount = await resolveSaleAmount(v, qty, rate)
  const gstPct = n(v.gst_pct)
  const gstAmount = Math.round(amount * (gstPct / 100) * 100) / 100
  // Invoice-level round off (carried on the first line of the group only).
  const roundOff = Math.round((n(v.round_off) || 0) * 100) / 100
  const customerId = v.customer_id ? n(v.customer_id) : null
  // No TDS — see SALE_TDS_PCT. Whatever rate a caller sends is not applied.
  const tdsPct = SALE_TDS_PCT
  const tdsAmount = SALE_TDS_AMOUNT
  const net = amount + gstAmount + roundOff - tdsAmount
  // Can't dispatch more than the chosen sales bargain still has open.
  if (v.sales_bargain_id) {
    const bal = await salesBargainBalanceFor(n(v.sales_bargain_id), 0)
    if (qty > bal + 1e-6) {
      throw new Error(`Sale qty exceeds the sales bargain balance (${bal.toFixed(3)})`)
    }
  }
  // Ex (customer lifts): there is no delivery journey to track — the goods
  // leave with the customer at invoicing, so the sale books straight to Done,
  // stamped with the sale date.
  const exTerm = v.freight_term !== 'DLD'
  const stage: DispatchStage = exTerm ? 'unloaded' : stageOf(v)
  const status = statusForStage(stage)
  const dates = resolveStageDates(stage, v, (exTerm && String(v.sale_date || '')) || todayLocal())
  // A finished good WITH a formulation is made-to-order: dispatching it consumes
  // the recipe's raw/intermediate inputs (via a linked auto-production), not
  // finished stock. Without a formulation it draws finished stock as before.
  // Trading: bought from one party and resold straight to another — no
  // formulation draw, no stock guard, and (affects_stock, below) never counted
  // in stock at all, on either the purchase or the sale side.
  const isTrading = !!v.is_trading
  // Off-stock: dispatch is allowed without booking stock only when explicitly
  // forced (confirmed in the UI) or the sale is a Trading pass-through. Such a
  // sale is not stock-tracked.
  const trackStock = isTrading || (isDispatched(stage) && v.force_no_stock) ? 0 : 1
  // A dispatch draws FINISHED stock, whatever the product's recipe says.
  //
  // It used to check the recipe's raw inputs instead and then post a production
  // run of its own to cover the sale. That run consumed the inputs and produced
  // the dispatched quantity, so the finished side always netted to nothing and
  // the shortage moved onto the raw materials — where it had no receipt behind
  // it and simply went negative. IVF reached -532.7 MT that way, and RPO raw
  // -291.5, without a single real batch being entered.
  //
  // Production is a thing that happens on the floor and gets recorded. A sale
  // cannot manufacture it. So the guard is now the same one every other product
  // gets: is there any of this to send? If not, say so — and let the user
  // dispatch off-stock deliberately if that is really what they mean.
  if (isDispatched(stage) && !isTrading && trackStock === 1) {
    await assertFinishedStock(productId, qty, await productLabel(productId))
  }
  const freightQty = await resolveFreightQty(v, qty)
  // FOR freight is received qty x rate, always recomputed from the rate rather
  // than trusting a stored total — the total has to move when the invoice is
  // unloaded and the real received qty replaces the dispatched one. A lump-sum
  // freight (no rate) still stands on its stored amount.
  const transportAmount = String(v.freight_term) === 'DLD'
    ? (n(v.transport_rate) > 0 ? round2(freightQty * n(v.transport_rate)) : n(v.transport_amount))
    : 0
  const res = await getClient().execute({
    sql: `INSERT INTO sales (company_id, sale_date, invoice_no, invoice_group, customer, customer_id, product_id, sales_bargain_id,
            qty, uom, rate, amount, gst_pct, gst_amount, gst_type, round_off, round_off_manual, tds_pct, tds_amount, status, dispatch_stage, track_stock, loaded_date, transit_date, unloaded_date, note, sale_type, packaging_id, boxes, pouches, freight_term,
            transporter_id, transport_rate, transport_amount, is_trading, affects_stock, deduct_freight, rate_per_case,
            allowed_shortage_pct)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      getActiveCompanyId(),
      v.sale_date,
      v.invoice_no || null,
      v.invoice_group || null,
      v.customer || null,
      customerId,
      n(v.product_id),
      v.sales_bargain_id ? n(v.sales_bargain_id) : null,
      qty,
      uom,
      rate,
      amount,
      gstPct,
      gstAmount,
      v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
      roundOff,
      v.round_off_manual ? 1 : 0,
      tdsPct,
      tdsAmount,
      status,
      stage,
      trackStock,
      dates.loaded_date,
      dates.transit_date,
      dates.unloaded_date,
      v.note || null,
      v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      v.packaging_id ? n(v.packaging_id) : null,
      n(v.boxes),
      n(v.pouches),
      v.freight_term === 'DLD' ? 'DLD' : 'FREIGHT_ON_GOODS',
      v.transporter_id ? n(v.transporter_id) : null,
      n(v.transport_rate),
      transportAmount,
      isTrading ? 1 : 0,
      isTrading ? 0 : 1,
      v.deduct_freight ? 1 : 0,
      n(v.rate_per_case) > 0 ? round2(n(v.rate_per_case)) : null,
      shortagePct(v)
    ]
  })
  const id = Number(res.lastInsertRowid)
  await stampReturnSupplier(id, v)
  await postCustomerReceivable(id, v.return_supplier_id ? null : customerId, net, String(v.sale_date))
  await postSaleEntry(id, v, amount, gstAmount, roundOff, transportAmount, tdsAmount)
  await postSaleFreight(id, v, freightQty)
  await postSaleShortageDebit(id)
  // SOLD TO ONE OF OUR OWN COMPANIES.
  //
  // The same goods are a purchase in the other company's books, and it is
  // raised here rather than typed again there — with its own invoice number
  // and its own rate, both asked for on this form. An ordinary customer
  // returns 0 and nothing else happens.
  // rate/amount/sale_type travel with it: the purchase is booked at this
  // sale's own rate, and a packed line's per-MT rate is worked back from the
  // money. See pairedRate.
  await raisePairedPurchase(
    {
      id,
      customer_id: customerId,
      company_id: getActiveCompanyId(),
      product_id: productId,
      qty,
      uom,
      rate,
      amount,
      sale_type: v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      invoice_group: v.invoice_group,
      invoice_no: v.invoice_no,
      sale_date: v.sale_date,
      gst_pct: gstPct,
      gst_type: v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST'
    },
    v
  )
  return { id }
  })
}

export async function updateSale(id: number, v: Row): Promise<{ id: number }> {
  return withDbTransaction(async () => {
  const productId = n(v.product_id)
  if (!productId) throw new Error('Select a product')
  {
    // Against the company and the invoice this row is actually filed under —
    // updateSale is handed the header's fields, which do not carry either.
    const own = await getClient().execute({
      sql: 'SELECT company_id, invoice_group FROM sales WHERE id = ? LIMIT 1',
      args: [id]
    })
    const cid = n(own.rows[0]?.company_id) || getActiveCompanyId()
    const grp = v.invoice_group || own.rows[0]?.invoice_group || null
    await assertSalesInvoiceNoFree({ ...v, invoice_group: grp }, cid, id, !!v.invoice_no_grandfathered)
  }
  if (v.is_rate_adj) return updateRateAdjustment(id, v, productId)
  const { qty, uom } = await resolveSaleQty(v)
  if (qty <= 0) throw new Error('Quantity must be greater than zero')
  const rate = n(v.rate)
  if (rate < 0) throw new Error('Rate cannot be negative')
  const amount = await resolveSaleAmount(v, qty, rate)
  const gstPct = n(v.gst_pct)
  const gstAmount = Math.round(amount * (gstPct / 100) * 100) / 100
  // Invoice-level round off (carried on the first line of the group only).
  const roundOff = Math.round((n(v.round_off) || 0) * 100) / 100
  const customerId = v.customer_id ? n(v.customer_id) : null
  // No TDS — see SALE_TDS_PCT. Re-saving an old line drops any it carried.
  const tdsPct = SALE_TDS_PCT
  const tdsAmount = SALE_TDS_AMOUNT
  const net = amount + gstAmount + roundOff - tdsAmount
  if (v.sales_bargain_id) {
    const bal = await salesBargainBalanceFor(n(v.sales_bargain_id), id)
    if (qty > bal + 1e-6) {
      throw new Error(`Sale qty exceeds the sales bargain balance (${bal.toFixed(3)})`)
    }
  }
  // Ex (customer lifts): there is no delivery journey to track — the goods
  // leave with the customer at invoicing, so the sale books straight to Done,
  // stamped with the sale date.
  const exTerm = v.freight_term !== 'DLD'
  const stage: DispatchStage = exTerm ? 'unloaded' : stageOf(v)
  const status = statusForStage(stage)
  const dates = resolveStageDates(stage, v, (exTerm && String(v.sale_date || '')) || todayLocal())
  const isTrading = !!v.is_trading
  // Keeping or putting this sale in a dispatched stage must be backed by
  // FINISHED stock — see the note in createSale on why a recipe no longer
  // stands in for it — unless explicitly forced off-stock, or it is a Trading
  // pass-through.
  const trackStock = isTrading || (isDispatched(stage) && v.force_no_stock) ? 0 : 1
  if (isDispatched(stage) && !isTrading && trackStock === 1) {
    await assertFinishedStock(productId, qty, await productLabel(productId), id)
  }
  const freightQty = await resolveFreightQty(v, qty)
  // FOR freight is received qty x rate, always recomputed from the rate rather
  // than trusting a stored total — the total has to move when the invoice is
  // unloaded and the real received qty replaces the dispatched one. A lump-sum
  // freight (no rate) still stands on its stored amount.
  const transportAmount = String(v.freight_term) === 'DLD'
    ? (n(v.transport_rate) > 0 ? round2(freightQty * n(v.transport_rate)) : n(v.transport_amount))
    : 0
  await getClient().execute({
    sql: `UPDATE sales SET sale_date = ?, invoice_no = ?, customer = ?, customer_id = ?, product_id = ?, sales_bargain_id = ?,
          qty = ?, uom = ?, rate = ?, amount = ?, gst_pct = ?, gst_amount = ?, gst_type = ?, round_off = ?, round_off_manual = ?, tds_pct = ?, tds_amount = ?, status = ?, dispatch_stage = ?, track_stock = ?, loaded_date = ?, transit_date = ?, unloaded_date = ?, note = ?, sale_type = ?, packaging_id = ?, boxes = ?,
          pouches = ?, freight_term = ?, transporter_id = ?, transport_rate = ?, transport_amount = ?, deduct_freight = ?,
          rate_per_case = ?, allowed_shortage_pct = ? WHERE id = ?`,
    args: [
      v.sale_date,
      v.invoice_no || null,
      v.customer || null,
      customerId,
      n(v.product_id),
      v.sales_bargain_id ? n(v.sales_bargain_id) : null,
      qty,
      uom,
      rate,
      amount,
      gstPct,
      gstAmount,
      v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
      roundOff,
      v.round_off_manual ? 1 : 0,
      tdsPct,
      tdsAmount,
      status,
      stage,
      trackStock,
      dates.loaded_date,
      dates.transit_date,
      dates.unloaded_date,
      v.note || null,
      v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      v.packaging_id ? n(v.packaging_id) : null,
      n(v.boxes),
      n(v.pouches),
      v.freight_term === 'DLD' ? 'DLD' : 'FREIGHT_ON_GOODS',
      v.transporter_id ? n(v.transporter_id) : null,
      n(v.transport_rate),
      transportAmount,
      v.deduct_freight ? 1 : 0,
      n(v.rate_per_case) > 0 ? round2(n(v.rate_per_case)) : null,
      shortagePct(v),
      id
    ]
  })
  // Sales no longer post production of their own. Any auto-production an
  // earlier version left against this sale is removed as it is re-saved, so
  // editing an old invoice cleans up after that behaviour rather than
  // preserving it.
  await deleteSaleProductions(id)
  await stampReturnSupplier(id, v)
  await postCustomerReceivable(id, v.return_supplier_id ? null : customerId, net, String(v.sale_date))
  await postSaleEntry(id, v, amount, gstAmount, roundOff, transportAmount, tdsAmount)
  await postSaleFreight(id, v, freightQty)
  await postSaleShortageDebit(id)
  // The other company's purchase follows this sale — raised if the customer
  // has just become one of our companies, removed if it has stopped being
  // one, and otherwise brought into step with what was changed here.
  await syncPairedPurchase(
    {
      id,
      customer_id: customerId,
      company_id: getActiveCompanyId(),
      product_id: productId,
      qty,
      uom,
      rate,
      amount,
      sale_type: v.sale_type === 'PACKED' ? 'PACKED' : 'LOOSE',
      invoice_group: v.invoice_group,
      invoice_no: v.invoice_no,
      sale_date: v.sale_date,
      gst_pct: gstPct,
      gst_type: v.gst_type === 'IGST' ? 'IGST' : 'CGST_SGST'
    },
    v
  )
  return { id }
  })
}

// Move a dispatch through its stages (pending → loaded → transit → unloaded).
// Advancing from pending into any dispatched stage draws finished stock (guarded);
// dropping back to pending releases it. Moving between dispatched stages is free.
// Re-strike a FOR sale's freight from its own row, after something other than
// an invoice edit changed the quantity it is priced on.
async function recomputeSaleFreight(id: number): Promise<void> {
  const c = getClient()
  const r = await c.execute({ sql: 'SELECT * FROM sales WHERE id = ?', args: [id] })
  if (!r.rows.length) return
  const row = r.rows[0] as unknown as Row
  // First, and unconditionally: this runs when the weighed-in quantity has just
  // changed, which moves the shortage whether or not it moves the freight —
  // and on a delivery with no freight rate at all it moves ONLY the shortage,
  // which the early return below would otherwise skip entirely.
  await postSaleShortageDebit(id)
  if (String(row.freight_term) !== 'DLD' || n(row.transport_rate) <= 0) return
  const qty = await resolveFreightQty(row, n(row.qty))
  const amount = round2(qty * n(row.transport_rate))
  if (Math.abs(amount - n(row.transport_amount)) < 0.005) return
  await c.execute({ sql: 'UPDATE sales SET transport_amount = ? WHERE id = ?', args: [amount, id] })
  await postSaleFreight(id, { ...row, transport_amount: amount }, qty)
  // postSaleFreight clears every transporter line of the sale — the shortage
  // line written above with it — so it goes back on after.
  await postSaleShortageDebit(id)
  // Re-posted too: freight deducted from the customer is on the sale voucher,
  // and would otherwise keep the old figure.
  await postSaleEntry(
    id,
    { ...row, transport_amount: amount },
    n(row.amount),
    n(row.gst_amount),
    n(row.round_off),
    amount,
    // Carried through, or re-striking the freight would silently drop the
    // TDS leg and put the whole invoice back on the customer.
    n(row.tds_amount)
  )
}

// One-time repair: sale lines stamped MT for a product counted in pieces.
//
// resolveSaleQty used to fall back to MT when neither a bargain nor the form
// named a unit, without ever asking the product — so packaging and scrap sold
// by the piece were booked as tonnes. The money was always right (qty x rate);
// only the unit was wrong, which is worse, because nothing about it looks
// wrong: a stock register adds those pieces into a tonnage and a hover labels
// them MT.
//
// Only PCS-mastered lines stamped MT are touched, and only the label — no
// quantity, no rate, no amount, no ledger. A line whose master says MT is left
// exactly as it is.
export async function repairSaleUnitsFromProduct(): Promise<void> {
  const c = getClient()
  const res = await c.execute(`
    SELECT s.id, s.invoice_no, s.qty, s.rate, s.uom AS line_uom, p.name, p.uom AS master_uom
      FROM sales s JOIN products p ON p.id = s.product_id
     WHERE UPPER(COALESCE(p.uom, 'MT')) = 'PCS'
       AND UPPER(COALESCE(s.uom, '')) <> 'PCS'
     ORDER BY s.id`)
  let fixed = 0
  for (const r of toPlain(res)) {
    console.log(
      `[sales] unit repair #${r.id} ${r.invoice_no}: ${r.name} — ${r.qty} ${r.line_uom} -> PCS ` +
        `(rate ${r.rate}, unchanged)`
    )
    await c.execute({ sql: 'UPDATE sales SET uom = ? WHERE id = ?', args: [String(r.master_uom), n(r.id)] })
    fixed++
  }
  if (fixed > 0) console.log(`[sales] unit repair: ${fixed} lines relabelled to the product's own unit`)
}

export async function setSaleStage(
  id: number,
  stageIn: string,
  force = false,
  dateIn?: string,
  // Weighed in at the customer's end. Only meaningful on Unloaded; anything
  // earlier clears it, so stepping a stage back never leaves a stale figure.
  receivedQty?: number | null
): Promise<{ id: number }> {
  const stage = stageOf({ dispatch_stage: stageIn })
  const status = statusForStage(stage)
  const r = await getClient().execute({
    sql: 'SELECT product_id, qty, uom, status, track_stock, loaded_date, transit_date, unloaded_date, received_qty, rejected_at, invoice_no FROM sales WHERE id = ?',
    args: [id]
  })
  if (!r.rows.length) throw new Error('Sale not found')
  const row = r.rows[0]
  // A refused consignment does not carry on down the road.
  //
  // The register no longer offers the stepper on one, but the screen hiding a
  // button is not the rule — the drawer, the edit form and a stale tab can
  // all still ask. An invoice that is both Rejected and Unloaded is a
  // contradiction the books would have to be untangled from later, so it is
  // refused here, where every path goes through.
  //
  // Restore is the way back: it clears the rejection, and then the stage can
  // move again.
  if (row.rejected_at) {
    throw new Error(
      `${String(row.invoice_no || 'This invoice')} was rejected by the customer — restore it before moving its delivery on`
    )
  }
  const pid = n(row.product_id)
  const saleQty = n(row.qty)
  const wasDispatched = String(row.status) === 'done'
  let trackStock = n(row.track_stock)
  if (!isDispatched(stage)) {
    // Back to pending → release stock and re-enable tracking for next time.
    trackStock = 1
  } else if (!wasDispatched) {
    // Dispatching now: force → off-stock; otherwise there has to be finished
    // stock to send, recipe or no recipe.
    trackStock = force ? 0 : 1
    if (trackStock === 1) {
      await assertFinishedStock(pid, saleQty, await productLabel(pid), id)
    }
  }
  // Stamp the reached stage's date (carrying earlier ones, clearing later ones).
  const dates = resolveStageDates(stage, row as unknown as Record<string, unknown>, dateIn || todayLocal())
  // Keep whatever was already recorded when the caller says nothing, so an
  // unrelated re-save of the same stage does not wipe it.
  const recQty =
    stage !== 'unloaded' ? null : receivedQty === undefined ? (row.received_qty == null ? null : n(row.received_qty)) : receivedQty
  await getClient().execute({
    sql: `UPDATE sales SET status = ?, dispatch_stage = ?, track_stock = ?,
            loaded_date = ?, transit_date = ?, unloaded_date = ?, received_qty = ? WHERE id = ?`,
    args: [status, stage, trackStock, dates.loaded_date, dates.transit_date, dates.unloaded_date, recQty, id]
  })
  // The freight is priced on what arrived, so the moment a received qty is
  // recorded the FOR freight has to be re-struck and re-posted — otherwise the
  // transporter would stay billed on the dispatched quantity. Nothing to do for
  // a lump-sum freight (no rate) or an Ex sale.
  await recomputeSaleFreight(id)
  // As in updateSale: no production is posted from here any more, and a legacy
  // auto row against this sale is cleared as the sale moves.
  await deleteSaleProductions(id)
  return { id }
}

// Backwards-compatible status toggle (pending/done) — maps done → unloaded.
export async function setSaleStatus(id: number, status: string): Promise<{ id: number }> {
  return setSaleStage(id, status === 'done' ? 'unloaded' : 'pending')
}

export async function deleteSale(id: number): Promise<{ id: number }> {
  return withDbTransaction(async () => {
  const c = getClient()
  // Reverse the linked auto-production first (releases the raw it consumed).
  await deleteSaleProductions(id)
  // The invoice's voucher is filed under its first line. Removing that line
  // from a multi-line invoice must HAND THE VOUCHER ON to a surviving line,
  // not take it down — dropping it and posting a fresh one would give the
  // invoice a new number and shift every voucher after it. Only when the last
  // line goes does the voucher go with it.
  const own = await c.execute({ sql: 'SELECT invoice_group, invoice_no, company_id FROM sales WHERE id = ?', args: [id] })
  const grp = own.rows[0] ? (own.rows[0] as unknown as Row).invoice_group : null
  let survivor = 0
  if (grp) {
    const rest = await c.execute({
      sql: 'SELECT id FROM sales WHERE invoice_group = ? AND id != ? ORDER BY id LIMIT 1',
      args: [String(grp), id]
    })
    survivor = rest.rows.length ? n((rest.rows[0] as unknown as Row).id) : 0
  }
  if (survivor) {
    await c.execute({ sql: 'UPDATE journal_entries SET sale_id = ? WHERE sale_id = ?', args: [survivor, id] })
  } else {
    await deleteJournalByRef('sale_id', id)
    // The customer's TDS on it was Agst Ref this invoice; with no invoice
    // left it would settle nothing.
    const o = own.rows[0] as unknown as Row | undefined
    if (o) await dropSaleTdsForInvoice(n(o.company_id), String(grp || o.invoice_no || `sale-${id}`))
  }
  await c.execute({ sql: 'DELETE FROM payment_allocations WHERE sale_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM customer_ledger WHERE sale_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM transporter_ledger WHERE sale_id = ?', args: [id] })
  // Before the sale goes: a purchase raised by it has nothing left to belong
  // to, and a purchase nobody can trace back is worse than no purchase.
  await removePairedPurchase(id)
  await c.execute({ sql: 'DELETE FROM sales WHERE id = ?', args: [id] })
  // What is left of the invoice is re-posted, so the voucher it kept now
  // states the reduced bill rather than the one that included this line.
  if (survivor) {
    await postSaleInvoiceJournal(survivor).catch((e) =>
      console.error('[journal] invoice re-post after line delete failed:', (e as Error).message)
    )
  }
  return { id }
  })
}

// --- multi-item sale invoices ---
// An invoice is one or more line items (each a sales row) sharing an
// invoice_group plus a common header (date, invoice no, customer, freight,
// dispatch stage). Each item is created through createSale so all the per-line
// guards (stock, bargain balance, packaging conversion, GST, journal, ledger)
// still apply.

let invoiceSeq = 0
function newInvoiceGroup(): string {
  invoiceSeq += 1
  return `INV-${Date.now().toString(36)}-${invoiceSeq}`
}

// Merge the shared invoice header onto each line item.
function mergeInvoiceItem(header: Row, item: Row, group: string): Row {
  return {
    ...item,
    invoice_group: group,
    sale_date: header.sale_date,
    invoice_no: header.invoice_no,
    customer: header.customer,
    customer_id: header.customer_id,
    freight_term: header.freight_term,
    transporter_id: header.transporter_id,
    transport_rate: header.transport_rate,
    dispatch_stage: header.dispatch_stage,
    loaded_date: header.loaded_date,
    transit_date: header.transit_date,
    unloaded_date: header.unloaded_date,
    force_no_stock: header.force_no_stock,
    is_trading: header.is_trading,
    deduct_freight: header.deduct_freight,
    // Agreed for the whole delivery, not per line — one tanker, one tolerance.
    allowed_shortage_pct: header.allowed_shortage_pct,
    // The other half of an inter-company invoice. This function names every
    // header field a line inherits, so a field missing from the list simply
    // never arrives — which is what happened: the form asked for the purchase
    // invoice number, the desk typed it, and the line that reached createSale
    // had never heard of it.
    // One invoice, one number — the header's. A line may still carry its own
    // where a desk really does book them separately, but nothing asks for one.
    purchase_invoice_no: item.purchase_invoice_no || header.purchase_invoice_no,
    // A purchase return's supplier — only when the header says, so a save that
    // does not carry it leaves the stored one (stampReturnSupplier).
    ...('return_supplier_id' in header ? { return_supplier_id: header.return_supplier_id } : {}),
    ...('return_bargain_id' in header ? { return_bargain_id: header.return_bargain_id } : {})
  }
}

export async function createSaleInvoice(v: Row): Promise<{ group: string; ids: number[] }> {
  return withDbTransaction(async () => {
  const items: Row[] = Array.isArray(v.items) ? v.items : []
  if (!items.length) throw new Error('Add at least one item to the invoice')
  const group = newInvoiceGroup()
  const ids: number[] = []
  // AN INVOICE IS SAVED WHOLE OR NOT AT ALL.
  //
  // The lines are written one at a time, so a refusal on line 2 used to leave
  // line 1 standing — a sale, its receivable, its journal entry and (on a
  // transfer) a purchase in the other company's books, all for an invoice the
  // desk was told had not saved. They then correct the line and save again,
  // and the half that IS there refuses the half that is not, on its own
  // number. Every way out of that needs somebody who knows the books.
  //
  // So a failure unwinds what it made. deleteSale is the same path the desk's
  // own Delete takes, and it already carries the receivable, the journal and
  // the paired purchase with it. The ORIGINAL error is what gets thrown: it is
  // the one that says what to fix, and a tidy-up that itself fails must not
  // replace it with a message about the tidy-up.
  try {
    for (let i = 0; i < items.length; i++) {
      // Invoice-level round off rides on the FIRST line only (others 0).
      const res = await createSale({ ...mergeInvoiceItem(v, items[i], group), round_off: i === 0 ? v.round_off : 0, round_off_manual: i === 0 ? v.round_off_manual : 0 })
      ids.push(res.id)
    }
  } catch (e) {
    for (const id of ids.reverse()) {
      await deleteSale(id).catch((x) =>
        console.error('[sales] could not unwind line', id, 'of a refused invoice:', (x as Error).message)
      )
    }
    throw e
  }
  // The customer's GST No. this invoice was made under, when it has several.
  // Only a form that carries it changes it (the phone does not).
  if ('party_gstin' in v) {
    await getClient().execute({ sql: 'UPDATE sales SET party_gstin = ? WHERE invoice_group = ?', args: [v.party_gstin ? String(v.party_gstin).trim().toUpperCase() : null, group] })
  }
  // Sold to one of our own companies: its TDS is booked with it.
  if (ids.length) await (await import('./saleTds')).autoIntercompanyTds(ids[0])
  return { group, ids }
  })
}

// Edit an invoice: reverse its existing lines and recreate from the new set
// (keeps the same group). Simpler and always consistent versus diffing.
export async function updateSaleInvoice(group: string, v: Row): Promise<{ group: string; ids: number[] }> {
  return withDbTransaction(async () => {
  const items: Row[] = Array.isArray(v.items) ? v.items : []
  if (!items.length) throw new Error('Add at least one item to the invoice')
  const existing = await getClient().execute({
    sql: 'SELECT id, product_id, packaging_id, qty, received_qty, invoice_no, party_gstin FROM sales WHERE invoice_group = ? ORDER BY id',
    args: [group]
  })
  // This edit works by deleting every line and building them again, so by the
  // time they are re-created the originals are gone. A number the invoice has
  // held all along would then read as a stranger's — unless we look first and
  // say so. Only an UNCHANGED number is waved through; changing it to one
  // another invoice holds is still refused.
  const heldBefore = String(existing.rows[0]?.invoice_no || '').trim().toUpperCase()
  const keepsItsNumber = !!heldBefore && heldBefore === String(v.invoice_no || '').trim().toUpperCase()
  // What the customer's weighbridge said is a MEASUREMENT, not something the
  // invoice form holds — and this function works by deleting every line and
  // building it again, so without carrying it across, editing a delivered
  // invoice threw it away. The freight then silently went back to being priced
  // on the dispatched quantity and any shortage with it.
  //
  // Matched back by product (and packaging, since one product can go out in two
  // pack sizes), first-come, so re-ordering the lines cannot cross the figures
  // over. A line that has been removed simply takes its measurement with it.
  const weighed = toPlain(existing)
    .filter((r) => r.received_qty != null)
    .map((r) => ({ id: n(r.id), product_id: n(r.product_id), packaging_id: n(r.packaging_id), billed: n(r.qty), qty: n(r.received_qty), used: false }))

  // NOTE on voucher numbers: this edit deletes every line and builds them
  // again, so the invoice's voucher goes with its last line and the rebuilt
  // invoice is posted a fresh one at the end of the numbering. That is what
  // editing an invoice has always done here. Holding the old id across the
  // rebuild would mean detaching the entry first and leaving an orphan
  // voucher behind on any failure mid-way, which is worse than a changed
  // number — so it is left as it is, deliberately. Saving a single line, and
  // deleting one line of several, both keep the number (see deleteSale).
  // A sale booked from the Trading page is also listed on its deal
  // (trading_deals.sale_id / trading_deal_sales.sale_id). Deleting its lines to
  // rebuild them tripped those foreign keys, so editing such an invoice here —
  // even just to add the GST it was missing — failed with a FOREIGN KEY error.
  // The check is deferred to the commit instead, and the deal is pointed at the
  // rebuilt lines below, line for line, before the transaction ends.
  const oldIds = existing.rows.map((r) => Number(r.id))
  const dealRefs = oldIds.length
    ? await getClient().execute(
        `SELECT (SELECT COUNT(*) FROM trading_deals WHERE sale_id IN (${oldIds.join(',')}))
              + (SELECT COUNT(*) FROM trading_deal_sales WHERE sale_id IN (${oldIds.join(',')})) AS n`
      )
    : null
  const onDeal = n(dealRefs?.rows[0]?.n) > 0
  if (onDeal) await getClient().execute('PRAGMA defer_foreign_keys = ON')
  // Bills, debit notes and write-offs on its transporter lines - put back below.
  const heldClaims = await holdSaleClaims(oldIds)
  for (const r of existing.rows) await deleteSale(Number(r.id))
  const ids: number[] = []
  for (let i = 0; i < items.length; i++) {
    const res = await createSale({
      ...mergeInvoiceItem(v, items[i], group),
      round_off: i === 0 ? v.round_off : 0,
      round_off_manual: i === 0 ? v.round_off_manual : 0,
      invoice_no_grandfathered: keepsItsNumber
    })
    ids.push(res.id)
    // Its own old line first (the form sends line_id). Else the same product
    // and pack whose billed qty is nearest — first-come swapped the received
    // qty of two same-product lines (KRFL/575, two rates) on every save.
    const it = items[i]
    const match =
      weighed.find((w) => !w.used && n(it.line_id) > 0 && w.id === n(it.line_id)) ||
      weighed
        .filter((w) => !w.used && w.product_id === n(it.product_id) && w.packaging_id === n(it.packaging_id))
        .sort((a, b) => Math.abs(a.billed - n(it.qty)) - Math.abs(b.billed - n(it.qty)))[0]
    if (match) {
      match.used = true
      await getClient().execute({
        sql: 'UPDATE sales SET received_qty = ? WHERE id = ?',
        args: [match.qty, res.id]
      })
      // The freight and the shortage are both priced off it, so both are
      // re-struck now that it is back.
      await recomputeSaleFreight(res.id)
    }
  }
  // Old line i becomes new line i (a removed line's claims go to the last line).
  if (ids.length) {
    const toNew = new Map(oldIds.map((o, i) => [o, ids[Math.min(i, ids.length - 1)]] as [number, number]))
    await restoreSaleClaims(heldClaims, toNew)
    // A rejected freight line is keyed by its sale (freight_rejections, made on first use).
    for (const [o, to] of toNew) {
      await getClient().execute({ sql: 'UPDATE freight_rejections SET sale_id = ? WHERE sale_id = ?', args: [to, o] }).catch(() => {})
    }
  }
  if (onDeal) {
    // Old line i becomes new line i; a line that was removed hands its place on
    // the deal to the invoice's last line, so the deal still reaches the invoice.
    for (let i = 0; i < oldIds.length; i++) {
      const to = ids[Math.min(i, ids.length - 1)]
      await getClient().execute({ sql: 'UPDATE trading_deals SET sale_id = ? WHERE sale_id = ?', args: [to, oldIds[i]] })
      await getClient().execute({ sql: 'UPDATE trading_deal_sales SET sale_id = ? WHERE sale_id = ?', args: [to, oldIds[i]] })
    }
  }
  // The customer's GST No. this invoice was made under, when it has several.
  // The lines were rebuilt, so the old value goes back unless the form sent one
  // (the phone does not).
  const priorGstin = (existing.rows[0] as unknown as Row | undefined)?.party_gstin ?? null
  const gstinNow = 'party_gstin' in v ? (v.party_gstin ? String(v.party_gstin).trim().toUpperCase() : null) : priorGstin
  await getClient().execute({ sql: 'UPDATE sales SET party_gstin = ? WHERE invoice_group = ?', args: [gstinNow, group] })
  // Sold to one of our own companies: its TDS is booked again with the rebuilt lines.
  if (ids.length) await (await import('./saleTds')).autoIntercompanyTds(ids[0])
  return { group, ids }
  })
}

// RE-DATE AN INVOICE — the one fix the Tally Sales Register check offers in
// place ("Use Tally's date"), for a sale keyed in here days after the invoice
// was raised and dated the day it was entered.
//
// Only the date moves, and it moves everywhere the date lives: every line of
// the invoice, the stage dates that were simply the invoice date, the
// customer's receivable, the freight lines, and the voucher — re-posted in
// place, so it keeps its number. No figure is touched.
//
// Refused where a date alone cannot be moved honestly: an inter-company
// transfer (the other company's purchase is dated with it — edit it from Sales
// so both sides move), and a delivery whose own loaded / unloaded dates would
// then run backwards.
export async function setSaleInvoiceDate(id: number, date: string): Promise<{ id: number; from: string; to: string }> {
  return withDbTransaction(async () => {
    const c = getClient()
    const to = String(date || '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new Error('Pick a valid date')
    if (to > todayISO()) throw new Error('An invoice date cannot be in the future')
    {
      const { getBooksFrom } = await import('./openings')
      const start = await getBooksFrom()
      if (start && to < start) throw new Error(`These books begin on ${start}; an invoice cannot be moved to ${to}, before them.`)
    }
    const own = await c.execute({ sql: 'SELECT id, invoice_group, sale_date FROM sales WHERE id = ?', args: [n(id)] })
    if (!own.rows.length) throw new Error('That sale no longer exists — check the file again')
    const head = own.rows[0] as unknown as Row
    const from = String(head.sale_date || '').slice(0, 10)
    const lines = toPlain(
      head.invoice_group
        ? await c.execute({ sql: 'SELECT * FROM sales WHERE invoice_group = ? ORDER BY id', args: [String(head.invoice_group)] })
        : await c.execute({ sql: 'SELECT * FROM sales WHERE id = ?', args: [n(id)] })
    )
    if (from === to) return { id: n(lines[0]?.id) || n(id), from, to }
    for (const l of lines) {
      const { pairedPurchaseOf } = await import('./intercompany')
      if (await pairedPurchaseOf(n(l.id))) {
        throw new Error(
          'This invoice is a transfer to another of our companies, and their purchase carries the same date. Change it from Sales → Edit so both sides move together.'
        )
      }
    }
    for (const l of lines) {
      // A stage date that was just the invoice date follows it; one recorded
      // on its own day (a real loading or unloading) stays where it is.
      const move = (d: unknown): string | null => (d == null || d === '' ? null : String(d).slice(0, 10) === from ? to : String(d))
      const ex = String(l.freight_term) !== 'DLD'
      const loaded = ex && l.loaded_date ? to : move(l.loaded_date)
      const transit = ex && l.transit_date ? to : move(l.transit_date)
      const unloaded = ex && l.unloaded_date ? to : move(l.unloaded_date)
      try {
        assertStageDateOrder(loaded, transit, unloaded)
      } catch (e) {
        throw new Error(`${(e as Error).message} Open the invoice from Sales and set its dates there.`)
      }
      await c.execute({
        sql: 'UPDATE sales SET sale_date = ?, loaded_date = ?, transit_date = ?, unloaded_date = ? WHERE id = ?',
        args: [to, loaded, transit, unloaded, n(l.id)]
      })
      await c.execute({
        sql: "UPDATE customer_ledger SET entry_date = ? WHERE sale_id = ? AND entry_type = 'sale'",
        args: [to, n(l.id)]
      })
      const row = { ...l, sale_date: to, loaded_date: loaded, transit_date: transit, unloaded_date: unloaded }
      await postSaleFreight(n(l.id), row, await resolveFreightQty(row, n(l.qty)))
      await postSaleShortageDebit(n(l.id))
    }
    // Re-posted in place: the voucher keeps its number and takes the new date.
    await postSaleInvoiceJournal(n(lines[0].id))
    return { id: n(lines[0].id), from, to }
  })
}

// Move a whole invoice through a dispatch stage (all its line items together).
export async function setInvoiceStage(
  group: string,
  stage: string,
  force = false,
  date?: string,
  // Received qty per LINE id — an invoice can carry several products and the
  // transporter weighs each one, so a single number would not do.
  received?: Record<string, number | null>
): Promise<{ group: string }> {
  const rows = await getClient().execute({
    sql: 'SELECT id FROM sales WHERE invoice_group = ? ORDER BY id',
    args: [group]
  })
  for (const r of rows.rows) {
    const id = Number(r.id)
    const q = received ? received[String(id)] : undefined
    await setSaleStage(id, stage, force, date, q === undefined ? undefined : q)
  }
  return { group }
}

export async function deleteSaleInvoice(group: string): Promise<{ group: string }> {
  return withDbTransaction(async () => {
  const rows = await getClient().execute({
    sql: 'SELECT id FROM sales WHERE invoice_group = ?',
    args: [group]
  })
  for (const r of rows.rows) await deleteSale(Number(r.id))
  return { group }
  })
}

// An invoice the customer refused to accept — kept on record (a Credit Note
// against it is the real correction, done separately) but pulled out of every
// "still needs to happen" view: the Gate Out picker, and the "Produce more"
// demand calc. Applies to every line row sharing the group, same as
// setInvoiceStage/deleteSaleInvoice above.
export async function rejectSaleInvoice(group: string, reason: string): Promise<{ group: string }> {
  const trimmed = String(reason || '').trim()
  if (!trimmed) throw new Error('Enter a reason for rejecting this invoice')
  await getClient().execute({
    sql: "UPDATE sales SET rejected_at = datetime('now'), rejected_reason = ? WHERE invoice_group = ?",
    args: [trimmed, group]
  })
  return { group }
}

// The delivery is called off mid-journey: the customer says on the road that
// they no longer want the load, so nothing is ever unloaded and there is no
// weighed-in quantity to record.
//
// The transporter still carried it, though, and still has to be paid. So the
// freight is struck on an ASSUMED received quantity — the dispatched figure by
// default, which the caller can override per line (a part-delivery that was
// turned away at the gate, say). That is the only reason a received qty is
// written here; the invoice is marked cancelled, not unloaded, so nothing
// downstream reads it as delivered.
//
// Everything else is left exactly as the existing Reject does it: the invoice
// stays on record, its credit note remains a separate manual step, and stock and
// the journal are untouched.
export async function cancelSaleDelivery(
  group: string,
  reason: string,
  freightQty?: Record<string, number | null>
): Promise<{ group: string; lines: number }> {
  const c = getClient()
  const trimmed = String(reason || '').trim()
  if (!trimmed) throw new Error('Enter why the delivery was cancelled')
  const rows = await c.execute({
    sql: 'SELECT id, qty, received_qty FROM sales WHERE invoice_group = ?',
    args: [group]
  })
  if (!rows.rows.length) throw new Error('That invoice no longer exists')
  for (const r of rows.rows) {
    const id = n(r.id)
    const supplied = freightQty ? freightQty[String(id)] : undefined
    // No figure given -> assume the whole dispatched quantity travelled.
    const assumed = supplied == null ? n(r.qty) : n(supplied)
    if (assumed < 0) throw new Error('The freight quantity cannot be negative')
    await c.execute({ sql: 'UPDATE sales SET received_qty = ? WHERE id = ?', args: [round2(assumed), id] })
    // Re-price the FOR freight on what we have just agreed the transporter
    // carried, so the transporter register and its accrual line agree with it.
    await recomputeSaleFreight(id)
  }
  await c.execute({
    sql: "UPDATE sales SET rejected_at = datetime('now'), rejected_reason = ? WHERE invoice_group = ?",
    args: [trimmed, group]
  })
  return { group, lines: rows.rows.length }
}

export async function unrejectSaleInvoice(group: string): Promise<{ group: string }> {
  await getClient().execute({
    sql: 'UPDATE sales SET rejected_at = NULL, rejected_reason = NULL WHERE invoice_group = ?',
    args: [group]
  })
  return { group }
}

// One-time backfill: apply output GST to sales booked before GST existed. The
// rate is taken from the sale's bargain, else the customer master; sales with
// no derivable rate are left untouched. Each affected sale is re-posted
// (journal GST OUTPUT leg + customer receivable at net incl. GST). Guarded by
// a settings flag so it runs only once.
export async function backfillSalesGst(): Promise<void> {
  const c = getClient()
  const done = await c.execute("SELECT value FROM app_settings WHERE key = 'sales_gst_backfilled'")
  if (done.rows.length && String(done.rows[0].value) === '1') return

  const sales = await c.execute(`
    SELECT s.id, s.company_id, s.sale_date, s.invoice_no, s.customer, s.customer_id, s.amount,
           pr.code AS product_code, pr.name AS product_name,
           sb.gst_pct AS bargain_gst, cu.gst_pct AS customer_gst
    FROM sales s
    LEFT JOIN products pr ON pr.id = s.product_id
    LEFT JOIN sales_bargains sb ON sb.id = s.sales_bargain_id
    LEFT JOIN customers cu ON cu.id = s.customer_id
    WHERE COALESCE(s.gst_pct, 0) = 0 AND COALESCE(s.gst_amount, 0) = 0
  `)
  let applied = 0
  for (const r of toPlain(sales)) {
    const gstPct = n(r.bargain_gst) > 0 ? n(r.bargain_gst) : n(r.customer_gst)
    if (gstPct <= 0) continue
    const amount = n(r.amount)
    const gstAmount = Math.round(amount * (gstPct / 100) * 100) / 100
    if (gstAmount <= 0) continue
    await c.execute({
      sql: 'UPDATE sales SET gst_pct = ?, gst_amount = ? WHERE id = ?',
      args: [gstPct, gstAmount, n(r.id)]
    })
    const code = String(r.product_code || r.product_name || 'FG').toUpperCase()
    await postSaleJournal({
      saleId: n(r.id),
      date: String(r.sale_date),
      invoiceNo: r.invoice_no ? String(r.invoice_no) : null,
      productCode: code,
      customerName: String(r.customer || '').trim(),
      amount,
      gst: gstAmount,
      gstPct,
      gstType: r.gst_type,
      companyId: n(r.company_id) || 1
    }).catch(() => {})
    if (r.customer_id) {
      await postCustomerReceivable(n(r.id), n(r.customer_id), amount + gstAmount, String(r.sale_date)).catch(() => {})
    }
    applied++
  }
  await c.execute(
    "INSERT INTO app_settings (key, value) VALUES ('sales_gst_backfilled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
  if (applied > 0) console.log(`[sales] backfilled output GST on ${applied} sales`)
}

// One-time sweep for the "Ex sales are simply Done" rule: any customer-lifts
// sale still parked in a tracking stage is moved to Done through the normal
// stage mover, so the stock draw and any linked auto-production run. Forced,
// because the goods physically left with the customer regardless of the books.
export async function backfillExSalesDone(): Promise<void> {
  const c = getClient()
  const done = await c.execute("SELECT value FROM app_settings WHERE key = 'ex_sales_done_backfilled'")
  if (done.rows.length && String(done.rows[0].value) === '1') return
  const rows = await c.execute(
    "SELECT id, invoice_no, sale_date FROM sales WHERE COALESCE(freight_term, 'FREIGHT_ON_GOODS') != 'DLD' AND status != 'done' ORDER BY id"
  )
  for (const r of rows.rows) {
    // Normal dispatch first (stock-guarded); only when that refuses does the
    // sale go through off-stock — the goods left with the customer either way.
    await setSaleStage(n(r.id), 'unloaded', false, String(r.sale_date))
      .catch(() => setSaleStage(n(r.id), 'unloaded', true, String(r.sale_date)))
      .catch((e) => console.error(`[sales] ex-done sweep failed for #${r.id}:`, (e as Error).message))
    console.log(`[sales] ex sale #${r.id} ${r.invoice_no || ''} marked done as of ${r.sale_date}`)
  }
  await c.execute(
    "INSERT INTO app_settings (key, value) VALUES ('ex_sales_done_backfilled', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
  if (rows.rows.length) console.log(`[sales] ex-done sweep completed ${rows.rows.length} sales`)
}

// One-time backfill: auto round-off on existing sale invoices (created before
// the round_off column). For every invoice group whose lines all have 0 round
// off and whose total isn't already a whole rupee, the "Auto" rounding is
// applied: ro = round(total) − total, stored on the group's FIRST line, with
// that line's journal voucher and customer receivable re-posted at the rounded
// net. Guarded by a settings flag so it runs once.
export async function backfillSalesRoundOff(): Promise<void> {
  const c = getClient()
  const done = await c.execute("SELECT value FROM app_settings WHERE key = 'sales_round_off_backfilled_2'")
  if (done.rows.length && String(done.rows[0].value) === '1') return

  const sales = await c.execute(`
    SELECT s.id, s.company_id, s.invoice_group, s.sale_date, s.invoice_no, s.customer, s.customer_id,
           s.amount, s.gst_amount, s.round_off, pr.code AS product_code, pr.name AS product_name
    FROM sales s
    LEFT JOIN products pr ON pr.id = s.product_id
    ORDER BY s.id ASC
  `)
  // Group into invoices the same way the UI does (legacy rows stand alone).
  const groups = new Map<string, Row[]>()
  for (const r of toPlain(sales)) {
    const g = String(r.invoice_group || `LEGACY-${r.id}`)
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(r)
  }
  let applied = 0
  for (const lines of groups.values()) {
    // Don't touch invoices that already carry a round off.
    if (lines.some((l) => Math.abs(n(l.round_off)) > 0.004)) continue
    const raw = Math.round(lines.reduce((s, l) => s + n(l.amount) + n(l.gst_amount), 0) * 100) / 100
    const ro = Math.round((Math.round(raw) - raw) * 100) / 100
    if (Math.abs(ro) < 0.005) continue
    const first = lines[0]
    await c.execute({ sql: 'UPDATE sales SET round_off = ? WHERE id = ?', args: [ro, n(first.id)] })
    const code = String(first.product_code || first.product_name || 'FG').toUpperCase()
    await postSaleJournal({
      saleId: n(first.id),
      date: String(first.sale_date),
      invoiceNo: first.invoice_no ? String(first.invoice_no) : null,
      productCode: code,
      customerName: String(first.customer || '').trim(),
      amount: n(first.amount),
      gst: n(first.gst_amount),
      gstPct: n(first.gst_pct),
      gstType: first.gst_type,
      roundOff: ro,
      companyId: n(first.company_id) || 1
    }).catch(() => {})
    if (first.customer_id) {
      await postCustomerReceivable(
        n(first.id),
        n(first.customer_id),
        n(first.amount) + n(first.gst_amount) + ro,
        String(first.sale_date)
      ).catch(() => {})
    }
    applied++
  }
  await c.execute(
    "INSERT INTO app_settings (key, value) VALUES ('sales_round_off_backfilled_2', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
  if (applied > 0) console.log(`[sales] backfilled round off on ${applied} invoices`)
}

// One-time restatement: invoices whose round off is STALE — it exists, so the
// backfill above skipped it, but it no longer makes the total a whole rupee
// because the invoice was edited afterwards (a qty or rate changed) while the
// form treated the stored figure as a manual override and never recomputed it.
// Restates it to the correct auto value and re-posts that line's voucher and
// customer receivable at the corrected net, same as the backfill does.
export async function restateStaleSalesRoundOff(): Promise<void> {
  const c = getClient()
  const done = await c.execute("SELECT value FROM app_settings WHERE key = 'sales_round_off_restated_3'")
  if (done.rows.length && String(done.rows[0].value) === '1') return

  const sales = await c.execute(`
    SELECT s.id, s.company_id, s.invoice_group, s.sale_date, s.invoice_no, s.customer, s.customer_id,
           s.amount, s.gst_amount, s.round_off, s.round_off_manual, pr.code AS product_code, pr.name AS product_name
    FROM sales s
    LEFT JOIN products pr ON pr.id = s.product_id
    ORDER BY s.id ASC
  `)
  const groups = new Map<string, Row[]>()
  for (const r of toPlain(sales)) {
    const g = String(r.invoice_group || `LEGACY-${r.id}`)
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(r)
  }
  let applied = 0
  for (const lines of groups.values()) {
    // A round off the user typed by hand is theirs — never restate it.
    if (lines.some((l) => n(l.round_off_manual) === 1)) continue
    const raw = Math.round(lines.reduce((s, l) => s + n(l.amount) + n(l.gst_amount), 0) * 100) / 100
    if (raw <= 0) continue
    const should = Math.round((Math.round(raw) - raw) * 100) / 100
    const stored = Math.round(lines.reduce((s, l) => s + n(l.round_off), 0) * 100) / 100
    if (Math.abs(stored - should) < 0.005) continue

    // The round off belongs on the group's first line; clear any that drifted
    // onto the others so the group's total is exactly `should`.
    const first = lines[0]
    await c.execute({ sql: 'UPDATE sales SET round_off = ? WHERE id = ?', args: [should, n(first.id)] })
    for (const l of lines.slice(1)) {
      if (Math.abs(n(l.round_off)) > 0.004) {
        await c.execute({ sql: 'UPDATE sales SET round_off = 0 WHERE id = ?', args: [n(l.id)] })
      }
    }
    const code = String(first.product_code || first.product_name || 'FG').toUpperCase()
    await postSaleJournal({
      saleId: n(first.id),
      date: String(first.sale_date),
      invoiceNo: first.invoice_no ? String(first.invoice_no) : null,
      productCode: code,
      customerName: String(first.customer || '').trim(),
      amount: n(first.amount),
      gst: n(first.gst_amount),
      gstPct: n(first.gst_pct),
      gstType: first.gst_type,
      roundOff: should,
      companyId: n(first.company_id) || 1
    }).catch(() => {})
    if (first.customer_id) {
      await postCustomerReceivable(
        n(first.id),
        n(first.customer_id),
        n(first.amount) + n(first.gst_amount) + should,
        String(first.sale_date)
      ).catch(() => {})
    }
    applied++
  }
  await c.execute(
    "INSERT INTO app_settings (key, value) VALUES ('sales_round_off_restated_3', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
  if (applied > 0) console.log(`[sales] restated stale round off on ${applied} invoices`)
}

// One-time backfill: link existing sales bargains to the customer master by
// name (trimmed, case-insensitive), so a customer rename thereafter propagates
// everywhere. Bargains whose name has no exact master match (typos, or
// customers not in the master) are left unlinked and keep their stored name —
// re-picking the customer on the bargain links them. Runs once (per new links).
export async function backfillSalesBargainCustomers(): Promise<void> {
  const c = getClient()
  const rows = await c.execute(
    'SELECT id, customer FROM sales_bargains WHERE customer_id IS NULL AND customer IS NOT NULL'
  )
  if (!rows.rows.length) return
  const custs = await c.execute('SELECT id, name FROM customers')
  const byName = new Map<string, number>()
  for (const cu of custs.rows) {
    byName.set(String(cu.name || '').trim().toLowerCase(), Number(cu.id))
  }
  let linked = 0
  for (const r of rows.rows) {
    const id = byName.get(String(r.customer || '').trim().toLowerCase())
    if (!id) continue
    await c.execute({ sql: 'UPDATE sales_bargains SET customer_id = ? WHERE id = ?', args: [id, Number(r.id)] })
    linked++
  }
  if (linked > 0) console.log(`[sales] linked ${linked} sales bargains to the customer master`)
}

// Void one unused invoice number, so the gap report can tell a spoiled form
// from a bill nobody can account for.
//
// Refuses a number that IS in use: cancelling a real invoice is a different act
// with real consequences (stock, ledger, a credit note), and it already has its
// own path on the register. This is only for a number that was never issued.
export async function cancelInvoiceNo(v: Row): Promise<{ prefix: string; number: number }> {
  const cid = n(v?.company_id) || getActiveCompanyId()
  const prefix = String(v?.prefix || '').trim()
  const num = n(v?.number)
  const reason = String(v?.reason || '').trim()
  // 'trading': the number went on a trading sale — accounted for, a note optional.
  const kind = v?.kind === 'trading' ? 'trading' : null
  if (!prefix || !num) throw new Error('Pick the invoice number to cancel')
  if (!reason && !kind) {
    throw new Error('Say why it was cancelled — a voided number with no reason cannot be checked later')
  }
  const c = getClient()

  // Same tolerant match the gap report uses, so a number keyed as KRFL-380
  // still counts as in use against a KRFL/380 cancellation.
  const inUse = await c.execute({
    sql: `SELECT invoice_no FROM sales
           WHERE company_id = ?
             AND UPPER(REPLACE(REPLACE(REPLACE(TRIM(COALESCE(invoice_no,'')), '/', ''), '-', ''), ' ', ''))
                 = UPPER(REPLACE(REPLACE(REPLACE(? , '/', ''), '-', ''), ' ', ''))
           LIMIT 1`,
    args: [cid, `${prefix}${num}`]
  })
  if (inUse.rows.length) {
    throw new Error(
      `${String(inUse.rows[0].invoice_no)} is a real invoice — cancel it from the register instead, so its stock and ledger are reversed too.`
    )
  }

  await c.execute({
    sql: `INSERT INTO cancelled_invoice_nos (company_id, prefix, number, reason, cancelled_on, created_by, kind)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(company_id, prefix, number) DO UPDATE SET
            reason = excluded.reason, cancelled_on = excluded.cancelled_on, created_by = excluded.created_by, kind = excluded.kind`,
    args: [cid, prefix, num, reason || null, todayISO(), getCurrentUser().username || null, kind]
  })
  return { prefix, number: num }
}

// THE VOIDED NUMBERS, FOR THE SALES REGISTER. Listed among the invoices so
// the series reads without a hole: KRFL/379, KRFL/380 cancelled, KRFL/381.
// Each is dated with the invoice just before it in its series (the one just
// after when it opens the series), so it sorts into its place; the day it was
// voided is carried as well. Spelt the way the series' own invoices are.
export async function listCancelledInvoiceNos(companyId?: number): Promise<Row[]> {
  const cid = n(companyId) || getActiveCompanyId()
  const c = getClient()
  const voids = toPlain(
    await c.execute({
      sql: 'SELECT id, prefix, number, reason, cancelled_on, created_by, kind FROM cancelled_invoice_nos WHERE company_id = ? ORDER BY prefix, number',
      args: [cid]
    })
  )
  if (!voids.length) return []
  const inv = toPlain(
    await c.execute({ sql: 'SELECT invoice_no, sale_date FROM sales WHERE company_id = ? AND invoice_no IS NOT NULL', args: [cid] })
  )
  const key = (x: string): string => x.toUpperCase().replace(/[^A-Z0-9]/g, '')
  // prefix key -> [number, date, separator] of the real invoices
  const series = new Map<string, { num: number; date: string; sep: string }[]>()
  for (const r of inv) {
    const m = /^(.*?)([\/\- ]?)(\d+)\s*$/.exec(String(r.invoice_no).trim())
    if (!m) continue
    const k = key(m[1])
    if (!series.has(k)) series.set(k, [])
    series.get(k)!.push({ num: Number(m[3]), date: String(r.sale_date).slice(0, 10), sep: m[2] })
  }
  return voids.map((v) => {
    const list = series.get(key(String(v.prefix))) || []
    const num = n(v.number)
    let before: { num: number; date: string; sep: string } | null = null
    let after: { num: number; date: string; sep: string } | null = null
    for (const x of list) {
      if (x.num < num && (!before || x.num > before.num)) before = x
      if (x.num > num && (!after || x.num < after.num)) after = x
    }
    const near = before || after
    return {
      id: `void-${v.id}`,
      cancelled_no: 1,
      invoice_no: `${v.prefix}${near ? near.sep : '/'}${num}`,
      sale_date: near ? near.date : String(v.cancelled_on || '').slice(0, 10),
      cancelled_on: v.cancelled_on,
      cancel_reason: v.reason,
      cancelled_by: v.created_by,
      trading_no: v.kind === 'trading' ? 1 : 0,
      company_id: cid
    }
  })
}

// Put a voided number back into the missing list — for when it was voided by
// mistake, or the bill turns out to exist after all.
export async function uncancelInvoiceNo(v: Row): Promise<{ prefix: string; number: number }> {
  const cid = n(v?.company_id) || getActiveCompanyId()
  const prefix = String(v?.prefix || '').trim()
  const num = n(v?.number)
  if (!prefix || !num) throw new Error('Pick the invoice number')
  await getClient().execute({
    sql: 'DELETE FROM cancelled_invoice_nos WHERE company_id = ? AND prefix = ? AND number = ?',
    args: [cid, prefix, num]
  })
  return { prefix, number: num }
}
