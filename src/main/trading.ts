import type { ResultSet } from '@libsql/client'
import { getClient } from './db'
import { assertNoRepeatsWithin, assertPurchaseInvoiceNoFree, assertSalesInvoiceNoFree } from './invoiceno'
import { getActiveCompanyId } from './company'
import { createOrder, updateOrder, deleteOrder } from './orders'
import { createSale, updateSale, deleteSale } from './sales'
import { visibleFromFor } from './access-gate'
import { groupsUnder } from './ledgerGroups'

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

function todayISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Purchase & Sales Trading: a raw-product pass-through — buy from a supplier,
// sell the same quantity straight to a customer, no tanker movement, no stock
// entries. One deal here creates BOTH an `orders` row and a `sales` row (both
// flagged is_trading, which already skips bargains/tankers/stock in that
// existing logic), linked by a `trading_deals` row for a single combined list.
// ---------------------------------------------------------------------------

// Which orders/sales make up each deal. A deal booked before multi-invoice
// existed has no link rows, so it falls back to its own order_id / sale_id —
// nothing about those older deals is rewritten to make them fit.
async function dealLineIds(
  dealIds: number[],
  deals: Row[]
): Promise<{ orders: Map<number, number[]>; sales: Map<number, number[]> }> {
  const orders = new Map<number, number[]>()
  const sales = new Map<number, number[]>()
  if (!dealIds.length) return { orders, sales }
  const c = getClient()
  const list = dealIds.join(',')
  const [oRes, sRes] = await Promise.all([
    c.execute(`SELECT deal_id, order_id FROM trading_deal_orders WHERE deal_id IN (${list}) ORDER BY line_no, id`),
    c.execute(`SELECT deal_id, sale_id FROM trading_deal_sales WHERE deal_id IN (${list}) ORDER BY line_no, id`)
  ])
  for (const r of toPlain(oRes)) {
    const k = n(r.deal_id)
    orders.set(k, [...(orders.get(k) ?? []), n(r.order_id)])
  }
  for (const r of toPlain(sRes)) {
    const k = n(r.deal_id)
    sales.set(k, [...(sales.get(k) ?? []), n(r.sale_id)])
  }
  for (const d of deals) {
    const id = n(d.id)
    if (!orders.has(id) && n(d.order_id)) orders.set(id, [n(d.order_id)])
    if (!sales.has(id) && n(d.sale_id)) sales.set(id, [n(d.sale_id)])
  }
  return { orders, sales }
}

// The buyer's GST No. on each sale row (createSale / updateSale do not take
// it — the sale invoice form sets it the same way, after the rows are made).
async function stampSaleGstins(ids: number[], payloads: Row[]): Promise<void> {
  for (let i = 0; i < ids.length; i++) {
    await getClient().execute({ sql: 'UPDATE sales SET party_gstin = ? WHERE id = ?', args: [payloads[i]?.party_gstin ?? null, ids[i]] })
  }
}

async function fetchOrderLines(ids: number[]): Promise<Map<number, Row>> {
  const m = new Map<number, Row>()
  if (!ids.length) return m
  const res = await getClient().execute(
    `SELECT o.id, o.invoice_no, o.order_date, o.invoice_rate, o.ordered_qty, o.uom,
            o.taxable_value, o.gst_amount, o.gst_pct, o.gst_type, o.tds_pct, o.tds_amount, o.tds_manual,
            o.round_off, o.net_amount, o.supplier_id, s.name AS supplier_name, o.party_gstin
     FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
     WHERE o.id IN (${ids.join(',')})`
  )
  for (const r of toPlain(res)) m.set(n(r.id), r)
  return m
}

async function fetchSaleLines(ids: number[]): Promise<Map<number, Row>> {
  const m = new Map<number, Row>()
  if (!ids.length) return m
  const res = await getClient().execute(
    `SELECT sl.id, sl.invoice_no, sl.invoice_group, sl.sale_date, sl.rate, sl.qty, sl.uom, sl.amount,
            sl.gst_pct, sl.gst_type, sl.gst_amount, sl.round_off, sl.tds_pct, sl.tds_amount,
            sl.customer_id, cu.name AS customer_name, sl.party_gstin
     FROM sales sl LEFT JOIN customers cu ON cu.id = sl.customer_id
     WHERE sl.id IN (${ids.join(',')})`
  )
  for (const r of toPlain(res)) m.set(n(r.id), r)
  return m
}

// What a Trading sale invoice is actually keyed by for a bank Receipt's
// "Agst Ref" allocation — same rule listPendingRefs() uses for every other
// sale: the invoice_group when the invoice spans several `sales` rows, its
// own invoice_no otherwise.
function saleRefKey(l: Row): string {
  return String(l.invoice_group || l.invoice_no || '').trim()
}

// AN ADVANCE SET AGAINST A BILL ON THE BILL'S OWN VOUCHER. Money taken as
// Advance (ADV-3) before the invoice existed is set off when the invoice is
// raised: the sale / purchase voucher's party line reads "Agst Ref ADV-3".
// Nothing then names the invoice, so looking for allocations against its number
// finds none; the ledger's bill-wise counts these (elsewhereOf in accounting.ts)
// and so must anything here that says what a trading bill still owes.
// Each comes back as the voucher that took the advance, on the settling side.
async function advancesSetOnBills(companyId: number): Promise<Row[]> {
  const c = getClient()
  const [own, made] = await Promise.all([
    c.execute({
      sql: `SELECT ba.id, ba.amount, ba.ref_name, ba.account_id, je.order_id, je.sale_id, s.invoice_group, s.invoice_no,
                   je.id AS eid, je.vch_type, je.vch_no, je.entry_date, jl.dr + jl.cr AS line_amount
              FROM journal_bill_allocs ba
              JOIN journal_lines jl ON jl.id = ba.line_id
              JOIN journal_entries je ON je.id = jl.entry_id
              LEFT JOIN orders o ON o.id = je.order_id
              LEFT JOIN sales s ON s.id = je.sale_id
             WHERE ba.method = 'agst_ref' AND je.company_id = ? AND ba.amount > 0
               AND ((je.order_id IS NOT NULL AND UPPER(je.vch_type) LIKE 'PURCHASE%' AND jl.cr > 0
                     AND COALESCE(ba.order_id, 0) <> je.order_id)
                 OR (je.sale_id IS NOT NULL AND UPPER(je.vch_type) LIKE 'SALE%' AND jl.dr > 0
                     AND COALESCE(ba.sale_invoice_group, '') <> COALESCE(s.invoice_group, s.invoice_no, '')))
               AND TRIM(COALESCE(ba.ref_name, '')) <> ''
               AND UPPER(TRIM(ba.ref_name)) <> UPPER(TRIM(COALESCE(o.invoice_no, s.invoice_no, '')))`,
      args: [companyId]
    }),
    c.execute({
      sql: `SELECT ba.ref_name, ba.account_id, ba.amount AS made_amount, je.id AS eid, je.vch_type, je.vch_no, je.entry_date, jl.dr + jl.cr AS line_amount
              FROM journal_bill_allocs ba
              JOIN journal_lines jl ON jl.id = ba.line_id
              JOIN journal_entries je ON je.id = jl.entry_id
             WHERE ba.method IN ('advance', 'new_ref') AND je.company_id = ?
             ORDER BY je.id DESC`,
      args: [companyId]
    })
  ])
  const key = (r: Row): string => `${n(r.account_id)}|${String(r.ref_name || '').trim().toUpperCase()}`
  const maker = new Map(toPlain(made).map((r) => [key(r), r]))
  return toPlain(own).map((r) => {
    const m = maker.get(key(r))
    return {
      ...r,
      ...(m ? { eid: m.eid, vch_type: m.vch_type, vch_no: m.vch_no, entry_date: m.entry_date, line_amount: m.line_amount, adv_amount: m.made_amount } : {}),
      side: n(r.order_id) ? 'dr' : 'cr',
      sale_key: n(r.sale_id) ? saleRefKey(r) : null,
      advance_ref: String(r.ref_name).trim()
    }
  })
}

// Every rupee a Receipt voucher has actually allocated against a sale ref,
// summed once for the whole company rather than per-deal — a deal's sale
// side can then just look its own keys up in this map.
async function saleReceiptsByKey(companyId: number): Promise<Map<string, number>> {
  const res = await getClient().execute({
    // A credit on the customer settles the bill; a debit against the same
    // ref (a journal raising it) adds to it — the rule bill-wise follows.
    // A receipt naming only the invoice number belongs to that invoice's group.
    sql: `SELECT COALESCE(ba.sale_invoice_group,
                          (SELECT s.invoice_group FROM sales s
                            WHERE s.company_id = je.company_id AND s.is_trading = 1 AND s.invoice_no = ba.ref_name LIMIT 1),
                          ba.ref_name) AS key,
                 SUM(CASE WHEN jl.dr > 0 THEN -ba.amount ELSE ba.amount END) AS amount
          FROM journal_bill_allocs ba
          JOIN journal_lines jl ON jl.id = ba.line_id
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE ba.method = 'agst_ref' AND je.company_id = ? AND COALESCE(ba.sale_invoice_group, ba.ref_name) IS NOT NULL
          GROUP BY key`,
    args: [companyId]
  })
  const m = new Map<string, number>()
  for (const r of toPlain(res)) m.set(String(r.key), n(r.amount))
  for (const r of await advancesSetOnBills(companyId)) {
    if (r.sale_key) m.set(r.sale_key, round2((m.get(r.sale_key) ?? 0) + n(r.amount)))
  }
  return m
}

// The sale side of a deal, grouped by who it was sold to. A deal sells to one
// buyer or to several; either way this is a list, so the caller never has to
// hold two shapes in mind. Buyers come out in the order their first invoice
// was entered, which is the order the form shows them in.
function groupSaleParties(sLines: Row[], receiptsByKey: Map<string, number>): Row[] {
  const order: number[] = []
  const byParty = new Map<number, Row[]>()
  for (const l of sLines) {
    const cid = n(l.customer_id)
    if (!byParty.has(cid)) {
      byParty.set(cid, [])
      order.push(cid)
    }
    ;(byParty.get(cid) as Row[]).push(l)
  }
  return order.map((cid) => {
    const ls = byParty.get(cid) as Row[]
    const first = ls[0] ?? {}
    const qty = ls.reduce((a, l) => a + n(l.qty), 0)
    const taxable = ls.reduce((a, l) => a + n(l.amount), 0)
    const gstAmount = ls.reduce((a, l) => a + n(l.gst_amount), 0)
    const roundOff = ls.reduce((a, l) => a + n(l.round_off), 0)
    const tdsAmount = ls.reduce((a, l) => a + n(l.tds_amount), 0)
    const total = round2(taxable + gstAmount + roundOff)
    // What this buyer owes and what has actually come back through the bank —
    // per buyer, so one party paying up does not read as the deal being settled.
    const keys = Array.from(new Set(ls.map((l) => saleRefKey(l)).filter(Boolean)))
    const netReceivable = round2(total - tdsAmount)
    const paid = round2(keys.reduce((a, k) => a + (receiptsByKey.get(k) || 0), 0))
    return {
      customer_id: cid || null,
      customer_name: first.customer_name ?? null,
      party_gstin: first.party_gstin ?? null,
      invoice_count: ls.length,
      qty,
      rate: qty > 0 ? ls.reduce((a, l) => a + n(l.qty) * n(l.rate), 0) / qty : 0,
      taxable: round2(taxable),
      gst_pct: n(first.gst_pct),
      gst_type: first.gst_type ?? 'CGST_SGST',
      gst_amount: round2(gstAmount),
      round_off: round2(roundOff),
      total,
      tds_pct: n(first.tds_pct),
      tds_amount: round2(tdsAmount),
      net_receivable: netReceivable,
      paid,
      fully_paid: netReceivable > 0.005 && paid >= netReceivable - 0.005,
      lines: ls.map((l) => ({
        sale_id: n(l.id),
        invoice_no: l.invoice_no ?? '',
        qty: n(l.qty),
        rate: n(l.rate)
      }))
    }
  })
}

export async function listTradingDeals(forModule?: string, companyIds?: number[]): Promise<Row[]> {
  // "All companies" on the page: every company named, ids checked as numbers.
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0)
  // Bounded to what this user may see. The bound goes in the SQL so the older
  // rows are never fetched; `forModule` lets a page that only borrows this
  // register (Accounts, Treasury) keep its own window instead of this one.
  const from = await visibleFromFor('trading', forModule)
  const cid = getActiveCompanyId()
  const res = await getClient().execute({
    sql: `SELECT td.*, p.code AS product_code, p.name AS product_name,
                 (SELECT name FROM companies WHERE id = td.company_id) AS company_name,
                 l.lc_no AS lc_no, l.stage AS lc_stage, l.preclosed_date AS lc_preclosed_date,
                 l.expiry_date AS lc_expiry_date, l.amount AS lc_amount
          FROM trading_deals td
          LEFT JOIN products p ON p.id = td.product_id
          LEFT JOIN letters_of_credit l ON l.id = td.lc_id
          WHERE ${cos.length ? `td.company_id IN (${cos.join(',')})` : 'td.company_id = ?'}${from ? ' AND td.deal_date >= ?' : ''}
          ORDER BY td.deal_date DESC, td.id DESC`,
    args: [...(cos.length ? [] : [cid]), ...(from ? [from] : [])]
  })
  const deals = toPlain(res)
  const dealIds = deals.map((d) => n(d.id)).filter(Boolean)
  const { orders, sales } = await dealLineIds(dealIds, deals)
  const [orderRows, saleRows, receipts] = await Promise.all([
    fetchOrderLines(Array.from(new Set(Array.from(orders.values()).flat()))),
    fetchSaleLines(Array.from(new Set(Array.from(sales.values()).flat()))),
    // Each deal's receipts from its own company's books.
    Promise.all((cos.length ? cos : [cid]).map(async (x) => [x, await saleReceiptsByKey(x)] as const)).then((l) => new Map(l))
  ])

  return deals.map((d) => {
    const id = n(d.id)
    const receiptsByKey = receipts.get(n(d.company_id)) ?? new Map<string, number>()
    const pLines = (orders.get(id) ?? []).map((oid) => orderRows.get(oid)).filter(Boolean) as Row[]
    const sLines = (sales.get(id) ?? []).map((sid) => saleRows.get(sid)).filter(Boolean) as Row[]

    const purchaseQty = pLines.reduce((s, l) => s + n(l.ordered_qty), 0)
    const saleQty = sLines.reduce((s, l) => s + n(l.qty), 0)
    const purchaseTotal = pLines.reduce(
      (s, l) => s + n(l.taxable_value) + n(l.gst_amount) + n(l.round_off),
      0
    )
    const saleNet = sLines.reduce((s, l) => s + n(l.amount) + n(l.gst_amount) + n(l.round_off), 0)
    // Margin is the profit on the trade itself — struck on taxable value on
    // both sides, not the tax-inclusive totals. GST is a pass-through (input
    // credit vs. output liability) and round-off is a rupee-rounding artifact;
    // neither is part of what was actually earned buying and reselling the goods.
    const purchaseTaxable = pLines.reduce((s, l) => s + n(l.taxable_value), 0)
    const saleTaxable = sLines.reduce((s, l) => s + n(l.amount), 0)
    const marginOnTaxable = round2(saleTaxable - purchaseTaxable)
    const marginPct = purchaseTaxable > 0 ? round2((marginOnTaxable / purchaseTaxable) * 100) : 0
    const first = pLines[0] ?? {}
    const firstSale = sLines[0] ?? {}
    // Several invoices at different rates have no single rate, so the list
    // shows what the deal actually averaged.
    const avg = (total: number, qty: number): number => (qty > 0 ? total / qty : 0)
    // What the customer actually pays after withholding TDS, and how much of
    // that has actually come back through the bank — a Receipt voucher
    // allocated (Agst Ref) against this deal's own sale invoice(s).
    const saleNetReceivable = round2(saleNet - sLines.reduce((s, l) => s + n(l.tds_amount), 0))
    const saleKeys = Array.from(new Set(sLines.map((l) => saleRefKey(l)).filter(Boolean)))
    const salePaid = round2(saleKeys.reduce((s, k) => s + (receiptsByKey.get(k) || 0), 0))
    const saleFullyPaid = saleNetReceivable > 0.005 && salePaid >= saleNetReceivable - 0.005
    // Who the goods went to. One entry when the deal has a single buyer, one
    // per buyer when it was split — every figure below that reads "the
    // customer" is the whole sale side, whether that is one party or five.
    const saleParties = groupSaleParties(sLines, receiptsByKey)
    // The bank side of a Trading LC closes the same way any LC does — repaid
    // at maturity or preclosed early — both of which stamp preclosed_date.
    const lcBankRepaid = !!d.lc_preclosed_date

    return {
      ...d,
      purchase_lines: pLines.map((l) => ({
        order_id: n(l.id),
        invoice_no: l.invoice_no ?? '',
        qty: n(l.ordered_qty),
        rate: n(l.invoice_rate)
      })),
      sale_lines: sLines.map((l) => ({
        sale_id: n(l.id),
        invoice_no: l.invoice_no ?? '',
        qty: n(l.qty),
        rate: n(l.rate),
        // Which buyer this invoice went to, so a flat list of the deal's sale
        // invoices can still say who each one was raised on.
        customer_id: l.customer_id ?? null,
        customer_name: l.customer_name ?? null
      })),
      sale_parties: saleParties,
      customer_count: saleParties.length,
      // Every buyer's name, for a list column and for search. The singular
      // `customer_name` below stays the FIRST buyer, because that is what the
      // LC and Bill Discounting pickers already read off a deal.
      customer_names: saleParties.map((sp) => sp.customer_name).filter(Boolean),
      purchase_count: pLines.length,
      sale_count: sLines.length,
      purchase_invoice_no: first.invoice_no ?? '',
      sale_invoice_no: firstSale.invoice_no ?? '',
      purchase_qty: purchaseQty,
      sale_qty: saleQty,
      purchase_uom: first.uom || 'MT',
      purchase_rate: avg(pLines.reduce((s, l) => s + n(l.ordered_qty) * n(l.invoice_rate), 0), purchaseQty),
      sale_rate: avg(sLines.reduce((s, l) => s + n(l.qty) * n(l.rate), 0), saleQty),
      supplier_id: first.supplier_id ?? null,
      supplier_name: first.supplier_name ?? null,
      customer_id: firstSale.customer_id ?? null,
      customer_name: firstSale.customer_name ?? null,
      purchase_gst_pct: n(first.gst_pct),
      purchase_gst_type: first.gst_type ?? 'CGST_SGST',
      purchase_gstin: first.party_gstin ?? null,
      purchase_tds_pct: n(first.tds_pct),
      // The deal's TDS was rounded to the rupee (every invoice carries a typed TDS).
      purchase_tds_round: pLines.length > 0 && pLines.every((l) => l.tds_manual != null),
      // What those typed TDS figures add up to (the form tells rounded from typed).
      purchase_tds_manual_sum: pLines.length > 0 && pLines.every((l) => l.tds_manual != null) ? round2(pLines.reduce((s, l) => s + n(l.tds_manual), 0)) : null,
      purchase_round_off: pLines.reduce((s, l) => s + n(l.round_off), 0),
      sale_gst_pct: n(firstSale.gst_pct),
      sale_gst_type: firstSale.gst_type ?? 'CGST_SGST',
      sale_tds_pct: n(firstSale.tds_pct),
      sale_tds_amount: sLines.reduce((s, l) => s + n(l.tds_amount), 0),
      sale_net_receivable: saleNetReceivable,
      sale_paid: salePaid,
      sale_fully_paid: saleFullyPaid,
      lc_bank_repaid: lcBankRepaid,
      // Both sides of the round trip are done: the bank has been repaid on
      // the LC, and the customer's money for the resale has actually come in.
      trading_lc_closed: !!d.lc_id && lcBankRepaid && saleFullyPaid,
      sale_round_off: sLines.reduce((s, l) => s + n(l.round_off), 0),
      purchase_taxable: pLines.reduce((s, l) => s + n(l.taxable_value), 0),
      purchase_gst_amount: pLines.reduce((s, l) => s + n(l.gst_amount), 0),
      purchase_tds_amount: pLines.reduce((s, l) => s + n(l.tds_amount), 0),
      // What is actually paid to the supplier across every invoice on the deal.
      purchase_net: pLines.reduce((s, l) => s + n(l.net_amount), 0),
      sale_amount: sLines.reduce((s, l) => s + n(l.amount), 0),
      sale_gst_amount: sLines.reduce((s, l) => s + n(l.gst_amount), 0),
      purchase_total: purchaseTotal,
      sale_net: saleNet,
      margin: marginOnTaxable,
      margin_pct: marginPct,
      // Both sides should move the same quantity; the form warns rather than
      // refuses, so a deal can sit part-sold until the rest is invoiced.
      qty_matched: Math.abs(purchaseQty - saleQty) < 1e-6
    }
  })
}

type DealLine = { invoiceNo: string; qty: number; rate: number }

// One typed invoice line: just a number, a quantity and a rate. Product and
// UOM are set once for the whole deal; the party and its GST/TDS are set once
// per SIDE on the purchase side, and once per BUYER on the sale side.
//
// Repeats are NOT checked here. The sale side is several grids now — one per
// buyer — all drawing on the same sale-invoice numbering, so a number used by
// two different buyers is still one number on two documents. The caller checks
// each side as a whole.
function toLines(raw: unknown, at: (i: number) => string, emptyMsg: string): DealLine[] {
  const arr = Array.isArray(raw) ? raw : []
  const lines = arr
    .map((l) => {
      const r = (l ?? {}) as Row
      return {
        invoiceNo: r.invoice_no ? String(r.invoice_no).trim() : '',
        qty: n(r.qty),
        rate: n(r.rate)
      }
    })
    // A blank trailing row is how the grid always looks mid-entry; drop it
    // rather than failing the save on it.
    .filter((l) => l.invoiceNo !== '' || l.qty !== 0 || l.rate !== 0)
  if (!lines.length) throw new Error(emptyMsg)
  lines.forEach((l, i) => {
    if (l.qty <= 0) throw new Error(`${at(i)}: enter the quantity`)
    if (l.rate <= 0) throw new Error(`${at(i)}: enter the rate`)
  })
  return lines
}

// One buyer on the sale side: the party, the tax treatment that party's own
// invoices carry, and that party's invoices.
//
// GST and TDS sit HERE and not on the deal because they are properties of the
// party, not of the trade: an out-of-state buyer is IGST while an in-state one
// is CGST+SGST, and each buyer withholds TDS on its own slab. One deal-wide
// rate would tax somebody wrongly the moment a second buyer is added.
type SaleParty = {
  customerId: number
  gstPct: number
  gstType: 'IGST' | 'CGST_SGST'
  partyGstin: string | null
  tdsPct: number
  roundOff: number
  lines: DealLine[]
}

// The sale side, whichever shape it arrives in.
//
// `sale_parties` is the current shape. A caller that still sends the old
// single-customer shape (`customer_id` + `sale_lines` + `sale_gst_pct`…) is
// read as one buyer holding every line, so nothing that used to save stops
// saving — and a deal booked before this reads back through exactly that path.
function toSaleParties(v: Row): SaleParty[] {
  const raw = Array.isArray(v.sale_parties) ? (v.sale_parties as Row[]) : []
  const groups: Row[] = raw.length
    ? raw
    : [
        {
          customer_id: v.customer_id,
          gst_pct: v.sale_gst_pct,
          gst_type: v.sale_gst_type,
          tds_pct: v.sale_tds_pct,
          round_off: v.sale_round_off,
          lines: v.sale_lines
        }
      ]
  // A buyer card with nothing typed into it at all is the blank one the form
  // leaves waiting; drop it rather than refusing the save on it.
  const live = groups.filter((g) => {
    const ls = Array.isArray(g?.lines) ? (g.lines as Row[]) : []
    const anyLine = ls.some(
      (l) => String(l?.invoice_no ?? '').trim() !== '' || n(l?.qty) !== 0 || n(l?.rate) !== 0
    )
    return n(g?.customer_id) > 0 || anyLine
  })
  if (!live.length) throw new Error('Pick the customer')

  const multi = live.length > 1
  const parties = live.map((g, gi) => {
    const label = multi ? `Buyer ${gi + 1}` : 'Sale'
    if (!n(g?.customer_id)) {
      throw new Error(multi ? `${label}: pick the customer` : 'Pick the customer')
    }
    return {
      customerId: n(g.customer_id),
      gstPct: n(g.gst_pct),
      gstType: g.gst_type === 'IGST' ? ('IGST' as const) : ('CGST_SGST' as const),
      // The buyer's GST No. these invoices are under, when it has several.
      partyGstin: String(g.party_gstin || '').trim().toUpperCase() || null,
      tdsPct: n(g.tds_pct),
      roundOff: n(g.round_off),
      lines: toLines(g.lines, (i) => `${label} invoice ${i + 1}`, `${label}: add at least one sale invoice`)
    }
  })

  // The same buyer entered twice is two half-lists of one party's invoices —
  // its TDS slab and its running total would be split across them. Refused
  // with the fix named, rather than quietly merged behind the user's back.
  const seen = new Set<number>()
  for (const p of parties) {
    if (seen.has(p.customerId)) {
      throw new Error("The same customer is listed twice — put all of that buyer's invoices under one entry")
    }
    seen.add(p.customerId)
  }
  return parties
}

// Shared shape for both create and update — updateOrder/updateSale fully
// recompute from whatever's passed (no merge with the existing row), so the
// complete field set has to be rebuilt every time, not just the changed bits.
function dealFields(v: Row): {
  productId: number
  uom: string
  dealDate: string
  orderPayloads: Row[]
  salePayloads: Row[]
} {
  const productId = n(v.product_id)
  if (!productId) throw new Error('Select the raw product')
  if (!v.supplier_id) throw new Error('Pick the supplier')
  const uom = String(v.uom || 'MT')
  const dealDate = v.deal_date ? String(v.deal_date).slice(0, 10) : todayISO()

  const purchaseLines = toLines(
    v.purchase_lines,
    (i) => `Purchase invoice ${i + 1}`,
    'Add at least one purchase invoice'
  )
  const saleParties = toSaleParties(v)
  // The two sides not matching is allowed on purpose (a deal can sit
  // part-sold, or be sold on to buyers found one at a time) — the form shows
  // the difference, and nothing is refused here.

  // Each line becomes an invoice of its own, so no two lines on a side can
  // share a number. Checked per side rather than per grid, because the sale
  // side is now one grid per buyer and all of them draw on the same sale
  // numbering. The per-row guards inside createOrder/createSale deliberately
  // overlook the deal's own rows (see invoice_dup_exclude_ids), which leaves
  // this the one repeat they cannot see.
  assertNoRepeatsWithin(purchaseLines.map((l) => l.invoiceNo), 'Purchase invoice')
  assertNoRepeatsWithin(saleParties.flatMap((sp) => sp.lines.map((l) => l.invoiceNo)), 'Invoice')

  // TDS rounded to the rupee (the form's round button): each invoice's figure,
  // saved as its TDS (orders.tds_manual, shown Edited). Null = worked out.
  const tdsRounded = Array.isArray(v.purchase_tds_manuals) ? (v.purchase_tds_manuals as unknown[]) : []
  const orderPayloads = purchaseLines.map((l, li) => ({
    tds_manual: tdsRounded[li] != null && String(tdsRounded[li]) !== '' ? n(tdsRounded[li]) : null,
    is_trading: true,
    invoice_no: l.invoiceNo,
    order_date: dealDate,
    supplier_id: n(v.supplier_id),
    oil_type_id: productId,
    ordered_qty: l.qty,
    uom,
    invoice_rate: l.rate,
    bargain_rate: l.rate,
    gst_pct: n(v.purchase_gst_pct),
    gst_type: v.purchase_gst_type === 'IGST' ? 'IGST' : 'CGST_SGST',
    // The supplier's GST No. this bill is under, when it has several.
    party_gstin: String(v.purchase_gstin || '').trim().toUpperCase() || null,
    tds_pct: n(v.purchase_tds_pct),
    // Round-off is entered once for the deal and belongs to it as a whole, so
    // it rides on the first invoice rather than being repeated on each.
    round_off: 0,
    // A trading deal is a clean pass-through — no interest block here, even
    // if the supplier's master carries a default.
    charge_interest: false
  }))
  if (orderPayloads.length) orderPayloads[0].round_off = n(v.purchase_round_off)

  // Flattened in buyer order, and that order is load-bearing: an update
  // reuses the existing sale rows position by position, so the same flattening
  // on the way back in keeps each invoice on the row it was already on.
  const salePayloads = saleParties.flatMap((sp) =>
    sp.lines.map((l, i) => ({
      is_trading: true,
      invoice_no: l.invoiceNo || null,
      sale_date: dealDate,
      customer_id: sp.customerId,
      product_id: productId,
      qty: l.qty,
      uom,
      rate: l.rate,
      gst_pct: sp.gstPct,
      gst_type: sp.gstType,
      party_gstin: sp.partyGstin,
      tds_pct: sp.tdsPct,
      // Round off belongs to a buyer's own invoice total, so it rides that
      // buyer's first invoice — not the deal's, which would round one party's
      // bill by another party's paisa.
      round_off: i === 0 ? sp.roundOff : 0,
      sale_type: 'LOOSE',
      freight_term: 'EX'
    }))
  )

  return { productId, uom, dealDate, orderPayloads, salePayloads }
}

// Every invoice number on the deal, checked BEFORE a single row is written.
//
// The per-row guards inside createOrder/createSale are the authority, but they
// fire mid-flight: by the time the third line is refused the first two are
// already posted, and unwinding them is a rollback that has to be perfect. It
// is cheaper and steadier to refuse the deal before it starts.
async function assertDealNumbersFree(
  orderPayloads: Row[],
  salePayloads: Row[],
  ownOrders: number[] = [],
  ownSales: number[] = []
): Promise<void> {
  const cid = getActiveCompanyId()
  for (const p of orderPayloads) {
    await assertPurchaseInvoiceNoFree({ ...p, invoice_dup_exclude_ids: ownOrders }, cid)
  }
  for (const p of salePayloads) {
    await assertSalesInvoiceNoFree({ ...p, invoice_dup_exclude_ids: ownSales }, cid)
  }
}

export async function createTradingDeal(v: Row): Promise<{ id: number }> {
  const { productId, dealDate, orderPayloads, salePayloads } = dealFields(v)
  await assertDealNumbersFree(orderPayloads, salePayloads)

  // Every invoice on both sides is posted before the deal row exists, so a
  // failure anywhere rolls the whole lot back rather than leaving half a deal
  // behind with no link row to find it by.
  const orderIds: number[] = []
  const saleIds: number[] = []
  const rollback = async (): Promise<void> => {
    for (const sid of saleIds) await deleteSale(sid).catch(() => {})
    for (const oid of orderIds) await deleteOrder(oid).catch(() => {})
  }
  try {
    // Within a side the invoices must post IN ORDER — each one moves the
    // party's year-to-date total, which decides where the next sits on the TDS
    // slab. The two sides are independent of each other though, so they run
    // side by side and the wall-clock is the longer chain, not the sum.
    // allSettled, not all. Promise.all rejects the INSTANT one side throws,
    // while the other side is still posting — so the rollback ran against a
    // half-filled id list and the invoices created after it survived. A
    // refused deal left real orders and sales in the books, which is how
    // ZZTEST-T-1 came to exist twice.
    //
    // Both sides are allowed to finish; then, if either failed, everything
    // both of them made is unwound.
    const settled = await Promise.allSettled([
      (async () => {
        for (const p of orderPayloads) orderIds.push((await createOrder(p)).id)
      })(),
      (async () => {
        for (const p of salePayloads) saleIds.push((await createSale(p)).id)
      })()
    ])
    const failed = settled.find((r) => r.status === 'rejected')
    if (failed) throw (failed as PromiseRejectedResult).reason
    await stampSaleGstins(saleIds, salePayloads)
  } catch (e) {
    await rollback()
    throw e
  }

  const c = getClient()
  let dealId: number
  try {
    const ins = await c.execute({
      sql: `INSERT INTO trading_deals (company_id, deal_date, product_id, order_id, sale_id, note)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [
        getActiveCompanyId(),
        dealDate,
        productId,
        orderIds[0],
        saleIds[0],
        v.note ? String(v.note).trim() : null
      ]
    })
    dealId = Number(ins.lastInsertRowid)
    await linkDealLines(dealId, orderIds, saleIds)
  } catch (e) {
    await rollback()
    throw e
  }
  return { id: dealId }
}

// Rewrites which orders/sales belong to a deal. Called after the rows exist.
async function linkDealLines(dealId: number, orderIds: number[], saleIds: number[]): Promise<void> {
  const c = getClient()
  await c.execute({ sql: 'DELETE FROM trading_deal_orders WHERE deal_id = ?', args: [dealId] })
  await c.execute({ sql: 'DELETE FROM trading_deal_sales WHERE deal_id = ?', args: [dealId] })
  for (let i = 0; i < orderIds.length; i++) {
    await c.execute({
      sql: 'INSERT INTO trading_deal_orders (deal_id, order_id, line_no) VALUES (?, ?, ?)',
      args: [dealId, orderIds[i], i]
    })
  }
  for (let i = 0; i < saleIds.length; i++) {
    await c.execute({
      sql: 'INSERT INTO trading_deal_sales (deal_id, sale_id, line_no) VALUES (?, ?, ?)',
      args: [dealId, saleIds[i], i]
    })
  }
}

export async function updateTradingDeal(id: number, v: Row): Promise<{ id: number }> {
  const c = getClient()
  const cur = await c.execute({
    sql: 'SELECT id, order_id, sale_id FROM trading_deals WHERE id = ?',
    args: [id]
  })
  if (!cur.rows.length) throw new Error('Trading deal not found')
  const deal = toPlain(cur)[0]
  const { orders, sales } = await dealLineIds([id], [deal])
  const existingOrders = orders.get(id) ?? []
  const existingSales = sales.get(id) ?? []

  const { productId, dealDate, orderPayloads, salePayloads } = dealFields(v)

  // Existing invoices are reused position by position, so editing a rate or a
  // number keeps the same underlying order/sale (and everything already
  // pointing at it). Only the surplus is created or removed.
  // The deal's own rows are left out of the duplicate search, because these
  // updates run one line at a time: swapping two lines' invoice numbers would
  // otherwise have the first update collide with the second row's number as it
  // stood a moment earlier — a refusal for a rearrangement that ends up
  // perfectly valid. The lines are checked against each other in toLines
  // instead, so a genuine repeat inside the deal is still refused.
  const ownOrders = [...existingOrders]
  const ownSales = [...existingSales]
  await assertDealNumbersFree(orderPayloads, salePayloads, ownOrders, ownSales)
  const orderIds: number[] = []
  for (let i = 0; i < orderPayloads.length; i++) {
    const p = { ...orderPayloads[i], invoice_dup_exclude_ids: ownOrders }
    if (i < existingOrders.length) {
      await updateOrder(existingOrders[i], p)
      orderIds.push(existingOrders[i])
    } else {
      orderIds.push((await createOrder(p)).id)
    }
  }
  const saleIds: number[] = []
  for (let i = 0; i < salePayloads.length; i++) {
    const p = { ...salePayloads[i], invoice_dup_exclude_ids: ownSales }
    if (i < existingSales.length) {
      await updateSale(existingSales[i], p)
      saleIds.push(existingSales[i])
    } else {
      saleIds.push((await createSale(p)).id)
    }
  }

  await stampSaleGstins(saleIds, salePayloads)
  await c.execute({
    sql: 'UPDATE trading_deals SET deal_date = ?, product_id = ?, order_id = ?, sale_id = ?, note = ? WHERE id = ?',
    args: [dealDate, productId, orderIds[0], saleIds[0], v.note ? String(v.note).trim() : null, id]
  })
  await linkDealLines(id, orderIds, saleIds)

  // Rows dropped from the grid are removed only after the deal no longer
  // references them, so the foreign key never trips.
  for (const sid of existingSales.slice(salePayloads.length)) await deleteSale(sid)
  for (const oid of existingOrders.slice(orderPayloads.length)) await deleteOrder(oid)
  return { id }
}

// Called from lc.ts on create/update with whichever deal ids own at least one
// invoice the user ticked on this LC. trading_deals.lc_id is now only a soft,
// last-LC-to-touch-an-invoice pointer for legacy display (e.g. Trading.tsx's
// "LC ..." badge) — it is NOT the exclusivity boundary any more, since a
// deal's several invoices can each go to a different LC. The real boundary is
// per-invoice, enforced in lc.ts's syncLinkedOrders against lc_linked_orders.
export async function linkTradingDealsToLc(lcId: number, dealIds: unknown): Promise<void> {
  const c = getClient()
  const ids = Array.isArray(dealIds) ? dealIds.map((x) => n(x)).filter((x) => x > 0) : []
  await c.execute({
    sql: `UPDATE trading_deals SET lc_id = NULL WHERE lc_id = ? AND id NOT IN (${ids.length ? ids.join(',') : '0'})`,
    args: [lcId]
  })
  for (const id of ids) {
    await c.execute({ sql: 'UPDATE trading_deals SET lc_id = ? WHERE id = ?', args: [lcId, id] })
  }
}

export async function deleteTradingDeal(id: number): Promise<{ id: number }> {
  const c = getClient()
  const res = await c.execute({
    sql: 'SELECT id, order_id, sale_id FROM trading_deals WHERE id = ?',
    args: [id]
  })
  if (!res.rows.length) throw new Error('Trading deal not found')
  const deal = toPlain(res)[0]
  const { orders, sales } = await dealLineIds([id], [deal])
  // The link rows reference both — drop them first, or deleting the sale/order
  // they still point to trips the foreign key.
  await c.execute({ sql: 'DELETE FROM trading_deal_orders WHERE deal_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM trading_deal_sales WHERE deal_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM trading_deals WHERE id = ?', args: [id] })
  for (const sid of sales.get(id) ?? []) await deleteSale(sid)
  for (const oid of orders.get(id) ?? []) await deleteOrder(oid)
  return { id }
}

// ---------------------------------------------------------------------------
// PAYMENT TRACKING ON TRADING.
//
// A trading deal is two debts: what we owe the supplier on the purchase
// invoices, and what the buyer owes us on the sale invoices. This answers, per
// invoice, how much of each is still open — and, for what has been settled,
// WHAT settled it: the LC, the bill discounting, the bank, or an adjustment.
//
// Nothing here is a new record. Every settlement is already on the books as a
// bill-wise Agst Ref allocation against the invoice, written by whichever
// voucher did the settling; the voucher's owner says which instrument it was.
//
//   LC   the bank's settlement of an LC bill (lc_issuances), an LC payment-in,
//        an LC repayment — any voucher an LC recorded as its own
//   BD   a BD payment-in, a BD repaid through the party, any voucher a bill
//        discounting recorded as its own
//   Bank a Payment / Receipt / Contra entered against the invoice
//   Adj  a debit or credit note, a journal
//
// A BD disbursement pays US, not the supplier — the NBFC's money lands in our
// bank and we pay the supplier out of it — so on the purchase side a BD is
// reported as what FINANCES the invoice, alongside the voucher that paid it.
// ---------------------------------------------------------------------------

type PayChannel = 'lc' | 'bd' | 'bank' | 'adjustment'
type Instrument = { kind: 'lc' | 'bd'; id: number; ref: string }

// Which instrument, if any, wrote each journal entry. Each source is read on
// its own and allowed to be missing: an older database without one of these
// tables should lose that attribution, not the whole report.
async function entryOwners(cid: number): Promise<Map<number, Instrument>> {
  const c = getClient()
  const m = new Map<number, Instrument>()
  const add = async (kind: 'lc' | 'bd', sql: string): Promise<void> => {
    const res = await c.execute({ sql, args: [cid] }).catch(() => null)
    if (!res) return
    for (const r of toPlain(res)) {
      const eid = n(r.eid)
      if (eid && !m.has(eid)) m.set(eid, { kind, id: n(r.iid), ref: String(r.ref || '') })
    }
  }
  const LC = 'letters_of_credit'
  for (const col of [
    'journal_entry_id',
    'interest_journal_entry_id',
    'preclose_journal_entry_id',
    'preclose_interest_journal_entry_id',
    'preclose_payout_journal_entry_id',
    'charges_journal_entry_id',
    'fee_adjust_journal_entry_id',
    'payment_in_journal_entry_id'
  ]) {
    await add('lc', `SELECT ${col} AS eid, id AS iid, lc_no AS ref FROM ${LC} WHERE company_id = ? AND ${col} IS NOT NULL`)
  }
  await add('lc', `SELECT i.journal_entry_id AS eid, l.id AS iid, l.lc_no AS ref FROM lc_issuances i JOIN ${LC} l ON l.id = i.lc_id WHERE l.company_id = ? AND i.journal_entry_id IS NOT NULL`)
  await add('lc', `SELECT x.entry_id AS eid, l.id AS iid, l.lc_no AS ref FROM lc_interest_entries x JOIN ${LC} l ON l.id = x.lc_id WHERE l.company_id = ? AND x.made = 1`)
  await add('lc', `SELECT p.journal_entry_id AS eid, l.id AS iid, l.lc_no AS ref FROM lc_payment_ins p JOIN ${LC} l ON l.id = p.lc_id WHERE l.company_id = ? AND p.journal_entry_id IS NOT NULL`)
  await add('lc', `SELECT r.journal_entry_id AS eid, l.id AS iid, l.lc_no AS ref FROM lc_repayments r JOIN ${LC} l ON l.id = r.lc_id WHERE l.company_id = ? AND r.journal_entry_id IS NOT NULL`)

  const BD = 'bill_discountings'
  for (const col of ['journal_entry_id', 'repay_journal_entry_id', 'margin_release_journal_entry_id']) {
    await add('bd', `SELECT ${col} AS eid, id AS iid, bd_no AS ref FROM ${BD} WHERE company_id = ? AND ${col} IS NOT NULL`)
  }
  await add('bd', `SELECT r.journal_entry_id AS eid, b.id AS iid, b.bd_no AS ref FROM bd_repayments r JOIN ${BD} b ON b.id = r.bd_id WHERE b.company_id = ? AND r.journal_entry_id IS NOT NULL`)
  await add('bd', `SELECT r.interest_entry_id AS eid, b.id AS iid, b.bd_no AS ref FROM bd_repayments r JOIN ${BD} b ON b.id = r.bd_id WHERE b.company_id = ? AND r.interest_entry_id IS NOT NULL`)
  await add('bd', `SELECT r.charges_entry_id AS eid, b.id AS iid, b.bd_no AS ref FROM bd_repayments r JOIN ${BD} b ON b.id = r.bd_id WHERE b.company_id = ? AND r.charges_entry_id IS NOT NULL`)
  await add('bd', `SELECT x.journal_entry_id AS eid, b.id AS iid, b.bd_no AS ref FROM bd_interest_payments x JOIN ${BD} b ON b.id = x.bd_id WHERE b.company_id = ? AND x.journal_entry_id IS NOT NULL`)
  await add('bd', `SELECT p.journal_entry_id AS eid, b.id AS iid, b.bd_no AS ref FROM bd_payment_ins p JOIN ${BD} b ON b.id = p.bd_id WHERE b.company_id = ? AND p.journal_entry_id IS NOT NULL`)
  return m
}

const up = (v: unknown): string => String(v ?? '').trim().toUpperCase()

// Days after an ISO date, as an ISO date.
function addDays(iso: string, days: number): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function daysFromToday(iso: string): number {
  const a = new Date(`${todayISO()}T00:00:00`).getTime()
  const b = new Date(`${iso.slice(0, 10)}T00:00:00`).getTime()
  return Math.round((b - a) / 86400000)
}

// THE PENDING MONEY, IN TONNES. An invoice's quantity at its own price — the
// bill amount over its quantity — so ₹X still owed on a 33.5 MT bill reads as
// the share of that 33.5 MT not yet paid for: qty × pending ÷ amount. Worked
// per invoice, never from a deal-wide rate, because each bill carries its own
// rate, GST and round-off.
function pendingQty(qty: number, uom: string, amount: number, settled: number): { qty: number; uom: string; pending_qty: number } {
  const pending = Math.max(0, amount - settled)
  const r3 = (x: number): number => Math.round(x * 1000) / 1000
  return { qty: r3(qty), uom, pending_qty: amount > 0.005 && qty > 0 ? r3((qty * pending) / amount) : 0 }
}

export async function listTradingPayments(companyIds?: number[]): Promise<Row[]> {
  // "All companies" on the page: every company named, each read from its own books.
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0)
  if (!cos.length) return tradingPaymentsOf(getActiveCompanyId())
  const names = new Map(toPlain(await getClient().execute('SELECT id, name FROM companies')).map((r) => [n(r.id), r.name]))
  const out: Row[] = []
  for (const cid of cos) {
    for (const r of await tradingPaymentsOf(cid)) out.push({ ...r, key: `${cid}|${r.key}`, company_id: cid, company_name: names.get(cid) ?? null })
  }
  // Newest deal first across the companies; each deal's own order holds.
  return out.sort((a, b) => String(b.deal_date || '').localeCompare(String(a.deal_date || '')))
}

async function tradingPaymentsOf(cid: number): Promise<Row[]> {
  const from = await visibleFromFor('trading')
  const c = getClient()

  const dealRes = await c.execute({
    sql: `SELECT td.*, p.code AS product_code, p.name AS product_name, l.lc_no AS lc_no
          FROM trading_deals td
          LEFT JOIN products p ON p.id = td.product_id
          LEFT JOIN letters_of_credit l ON l.id = td.lc_id
          WHERE td.company_id = ?${from ? ' AND td.deal_date >= ?' : ''}
          ORDER BY td.deal_date DESC, td.id DESC`,
    args: from ? [cid, from] : [cid]
  })
  const deals = toPlain(dealRes)
  const dealIds = deals.map((d) => n(d.id)).filter(Boolean)
  const { orders, sales } = await dealLineIds(dealIds, deals)
  // CHAINS (tradingChains.ts) are paid and received like deals: each chain's
  // steps booked in this company — its purchases (what we owe) and its sales
  // (what is owed to us) — come in under the chain, keyed by a negative id so
  // they never meet a deal's.
  const chainRes = await c
    .execute({
      sql: `SELECT ch.id, ch.chain_date, ch.tags AS chain_tags, p.code AS product_code, p.name AS product_name,
                   l.order_id, l.order_company_id, l.sale_group, l.sale_company_id
              FROM trading_chains ch
              JOIN trading_chain_legs l ON l.chain_id = ch.id
              LEFT JOIN products p ON p.id = ch.product_id
             WHERE (l.order_company_id = ? OR l.sale_company_id = ?)${from ? ' AND ch.chain_date >= ?' : ''}
             ORDER BY ch.chain_date DESC, ch.id DESC, l.step`,
      args: from ? [cid, cid, from] : [cid, cid]
    })
    .catch(() => null)
  const chainSaleGroups = new Map<number, string[]>()
  for (const r of chainRes ? toPlain(chainRes) : []) {
    const key = -n(r.id)
    if (!deals.some((d) => n(d.id) === key)) {
      let tags: string[] = []
      try {
        tags = (JSON.parse(String(r.chain_tags || '[]')) as unknown[]).map(String)
      } catch {
        tags = []
      }
      deals.push({ id: key, chain_id: n(r.id), chain_tags: tags, deal_date: r.chain_date, product_code: r.product_code, product_name: r.product_name })
    }
    if (n(r.order_company_id) === cid && n(r.order_id)) orders.set(key, [...(orders.get(key) ?? []), n(r.order_id)])
    if (n(r.sale_company_id) === cid && r.sale_group) chainSaleGroups.set(key, [...(chainSaleGroups.get(key) ?? []), String(r.sale_group)])
  }
  for (const [key, groups] of chainSaleGroups) {
    const ids = toPlain(
      await c.execute({ sql: `SELECT id FROM sales WHERE invoice_group IN (${groups.map(() => '?').join(',')}) ORDER BY id`, args: groups })
    ).map((r) => n(r.id))
    if (ids.length) sales.set(key, [...(sales.get(key) ?? []), ...ids])
  }
  if (!deals.length) return []
  const orderIds = Array.from(new Set(Array.from(orders.values()).flat()))
  const saleIds = Array.from(new Set(Array.from(sales.values()).flat()))

  const [orderRows, saleRows, owners] = await Promise.all([
    fetchOrderLines(orderIds),
    fetchSaleLines(saleIds),
    entryOwners(cid)
  ])

  // Only bill-wise (Agst Ref) money settles a trading bill — no FIFO (asked
  // 2026-11-23: the team sets every payment against its bill).

  // Every Agst Ref allocation in this company's books. The account it sits on
  // travels with it: a purchase invoice number is the SUPPLIER's own number, and
  // two suppliers can both have issued a bill "1".
  const allocRes = await c.execute({
    sql: `SELECT ba.id, ba.amount, ba.order_id, ba.ref_name, ba.sale_invoice_group, ba.line_id, ba.account_id,
                 COALESCE(bo.invoice_no,
                   CASE WHEN ba.ref_name = ba.sale_invoice_group THEN (SELECT s.invoice_no FROM sales s WHERE s.invoice_group = ba.sale_invoice_group LIMIT 1) END,
                   ba.ref_name) AS bill, COALESCE(vo.invoice_no, vs.invoice_no, je.vch_no) AS own_bill,
                 CASE WHEN jl.dr > 0 THEN 'dr' ELSE 'cr' END AS side,
                 jl.dr + jl.cr AS line_amount,
                 UPPER(TRIM(a.name)) AS acct, je.id AS eid, je.vch_type, je.vch_no, je.entry_date
          FROM journal_bill_allocs ba
          JOIN journal_lines jl ON jl.id = ba.line_id
          JOIN journal_entries je ON je.id = jl.entry_id
          LEFT JOIN ledger_accounts a ON a.id = COALESCE(ba.account_id, jl.account_id)
          LEFT JOIN orders bo ON bo.id = ba.order_id
          LEFT JOIN orders vo ON vo.id = je.order_id
          LEFT JOIN sales vs ON vs.id = je.sale_id
          WHERE ba.method = 'agst_ref' AND je.company_id = ?
          ORDER BY ba.id`,
    args: [cid]
  })
  const allocs = toPlain(allocRes)
  const byOrder = new Map<number, Row[]>()
  const byAcctRef = new Map<string, Row[]>()
  const byKey = new Map<string, Row[]>()
  const push = (m: Map<string | number, Row[]>, k: string | number, r: Row): void => {
    m.set(k, [...(m.get(k) ?? []), r])
  }
  for (const a of allocs) {
    if (n(a.order_id)) push(byOrder as Map<string | number, Row[]>, n(a.order_id), a)
    if (a.ref_name) push(byAcctRef as Map<string | number, Row[]>, `${a.acct}|${up(a.ref_name)}`, a)
    const key = up(a.sale_invoice_group || a.ref_name)
    if (key) push(byKey as Map<string | number, Row[]>, key, a)
  }

  // ONE PAYMENT OVER SEVERAL BILLS. Every bill a voucher's money was set
  // against, and what is left of it — so a bill's hover can say where the rest
  // of the payment went. An advance is followed the same way through its ADV no.
  const byLine = new Map<number, Row[]>()
  const byAdv = new Map<string, Row[]>()
  for (const a of allocs) {
    push(byLine as Map<string | number, Row[]>, n(a.line_id), a)
    if (a.ref_name) push(byAdv as Map<string | number, Row[]>, `${n(a.account_id)}|${up(a.ref_name)}`, a)
  }
  const splitsOf = (a: Row): { total: number; rest: number; bills: Row[] } | null => {
    const adv = !!a.advance_ref
    // An advance whose own voucher was not found has no whole to split.
    if (adv && !n(a.adv_amount)) return null
    const list = adv
      ? (byAdv.get(`${n(a.account_id)}|${up(a.advance_ref)}`) ?? []).filter((x) => x.side !== a.side)
      : byLine.get(n(a.line_id)) ?? []
    const total = round2(n(adv ? a.adv_amount : a.line_amount))
    const bills = list.map((x) => ({ bill: String((adv ? x.own_bill : x.bill) || '—'), amount: round2(n(x.amount)), here: n(x.id) === n(a.id) }))
    const rest = round2(total - bills.reduce((t, x) => t + x.amount, 0))
    return bills.length > 1 || rest > 0.5 ? { total, rest, bills } : null
  }

  // Advances set off on a bill's own voucher, by the bill.
  const advByOrder = new Map<number, Row[]>()
  const advBySale = new Map<string, Row[]>()
  for (const a of await advancesSetOnBills(cid)) {
    if (n(a.order_id)) push(advByOrder as Map<string | number, Row[]>, n(a.order_id), a)
    else if (a.sale_key) push(advBySale as Map<string | number, Row[]>, up(a.sale_key), a)
  }

  // The party's ledger as the bill's own voucher posted it — what clicking the
  // party opens. The largest line on the bill's side is the party's.
  const ledgerOf = new Map<string, number>()
  if (orderIds.length || saleIds.length) {
    const lr = await c.execute({
      sql: `SELECT je.order_id, je.sale_id, jl.account_id
              FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id
             WHERE je.company_id = ?
               AND ((je.order_id IN (${orderIds.join(',') || '0'}) AND UPPER(je.vch_type) LIKE 'PURCHASE%' AND jl.cr > 0)
                 OR (je.sale_id IN (${saleIds.join(',') || '0'}) AND UPPER(je.vch_type) LIKE 'SALE%' AND jl.dr > 0))
             ORDER BY jl.dr + jl.cr`,
      args: [cid]
    })
    for (const r of toPlain(lr)) ledgerOf.set(n(r.order_id) ? `o${n(r.order_id)}` : `s${n(r.sale_id)}`, n(r.account_id))
  }

  // A ledger renamed after the party was created posts under its new name, so
  // the party is reached by that name too (see ledgerMap.ts).
  const redirects = new Map<string, string[]>()
  const mapRes = await c
    .execute({ sql: 'SELECT posts_as, use_name FROM ledger_map WHERE company_id = ? OR company_id IS NULL', args: [cid] })
    .catch(() => null)
  for (const r of mapRes ? toPlain(mapRes) : []) {
    const k = up(r.posts_as)
    redirects.set(k, [...(redirects.get(k) ?? []), up(r.use_name)])
  }
  const ledgerNames = (party: unknown): string[] => {
    const p = up(party)
    return p ? [p, ...(redirects.get(p) ?? [])] : []
  }

  // What each purchase invoice is financed by.
  const lcByOrder = new Map<number, Instrument[]>()
  const bdByOrder = new Map<number, Instrument[]>()
  if (orderIds.length) {
    const list = orderIds.join(',')
    const addFin = (m: Map<number, Instrument[]>, oid: number, x: Instrument): void => {
      const cur = m.get(oid) ?? []
      if (!cur.some((y) => y.kind === x.kind && y.id === x.id)) m.set(oid, [...cur, x])
    }
    const lcRows = await c
      .execute(
        `SELECT lo.order_id AS oid, l.id AS iid, l.lc_no AS ref FROM lc_linked_orders lo JOIN letters_of_credit l ON l.id = lo.lc_id WHERE lo.order_id IN (${list})
         UNION ALL
         SELECT i.order_id AS oid, l.id AS iid, l.lc_no AS ref FROM lc_issuances i JOIN letters_of_credit l ON l.id = i.lc_id WHERE i.order_id IN (${list})`
      )
      .catch(() => null)
    for (const r of lcRows ? toPlain(lcRows) : []) addFin(lcByOrder, n(r.oid), { kind: 'lc', id: n(r.iid), ref: String(r.ref || '') })
    const bdRows = await c
      .execute(`SELECT bo.order_id AS oid, b.id AS iid, b.bd_no AS ref FROM bd_linked_orders bo JOIN bill_discountings b ON b.id = bo.bd_id WHERE bo.order_id IN (${list})`)
      .catch(() => null)
    for (const r of bdRows ? toPlain(bdRows) : []) addFin(bdByOrder, n(r.oid), { kind: 'bd', id: n(r.iid), ref: String(r.ref || '') })
  }

  // Credit terms, for the due date.
  const [supTerms, cusTerms] = await Promise.all([
    c.execute('SELECT id, credit_period_days FROM suppliers').then(toPlain).catch(() => [] as Row[]),
    c.execute('SELECT id, credit_period_days FROM customers').then(toPlain).catch(() => [] as Row[])
  ])
  const supDays = new Map(supTerms.map((r) => [n(r.id), n(r.credit_period_days)]))
  const cusDays = new Map(cusTerms.map((r) => [n(r.id), n(r.credit_period_days)]))

  // WHICH BANK each payment / receipt went through: the bank ledger on the
  // voucher, and the last 4 digits of its account number (the longest digit
  // run in the ledger's name — HDFC50200022765385 → 5385).
  const bankOf = new Map<number, { name: string; last4: string }>()
  {
    const groups = [
      ...(await groupsUnder('Bank Accounts').catch(() => ['Bank Accounts'])),
      ...(await groupsUnder('Bank OD A/c').catch(() => ['Bank OD A/c']))
    ]
    const rows = await c
      .execute({
        sql: `SELECT jl.entry_id AS eid, a.name FROM journal_lines jl
                JOIN ledger_accounts a ON a.id = jl.account_id
                JOIN journal_entries je ON je.id = jl.entry_id
               WHERE je.company_id = ? AND UPPER(je.vch_type) IN ('PAYMENT', 'RECEIPT', 'CONTRA')
                 AND a.acc_group IN (${groups.map(() => '?').join(',')})
               ORDER BY jl.id`,
        args: [cid, ...groups]
      })
      .catch(() => null)
    for (const r of rows ? toPlain(rows) : []) {
      if (bankOf.has(n(r.eid))) continue
      const name = String(r.name || '')
      const run = (name.match(/\d{4,}/g) || []).sort((x, y) => y.length - x.length)[0] || ''
      bankOf.set(n(r.eid), { name, last4: run.slice(-4) })
    }
  }

  // Turn the allocations that settled one invoice into its figures. An
  // allocation on the bill's OWN side (a journal crediting a supplier against
  // its purchase bill, debiting a customer against a sale) adds to what is
  // owed rather than settling it — the rule bill-wise follows.
  const settle = (
    list: Row[],
    billSide: 'dr' | 'cr'
  ): { by: Record<PayChannel, number>; movements: Row[]; via: Instrument[] } => {
    const by: Record<PayChannel, number> = { lc: 0, bd: 0, bank: 0, adjustment: 0 }
    const via: Instrument[] = []
    const movements = list
      .map((a) => {
        const owner = owners.get(n(a.eid))
        const vt = up(a.vch_type)
        const channel: PayChannel = owner
          ? owner.kind
          : vt === 'PAYMENT' || vt === 'RECEIPT' || vt === 'CONTRA'
            ? 'bank'
            : 'adjustment'
        const amount = round2(String(a.side) === billSide ? -n(a.amount) : n(a.amount))
        by[channel] = round2(by[channel] + amount)
        if (owner && !via.some((x) => x.kind === owner.kind && x.id === owner.id)) via.push(owner)
        return {
          channel,
          amount,
          // Settled oldest-bill-first because it was paid with no Agst Ref.
          fifo: !!a.fifo,
          advance_ref: a.advance_ref ?? null,
          date: a.entry_date ? String(a.entry_date).slice(0, 10) : null,
          vch_type: a.vch_type ?? null,
          vch_no: a.vch_no ?? null,
          entry_id: n(a.eid),
          instrument: owner ?? null,
          // The bank it went through (Bank movements only).
          bank: channel === 'bank' ? bankOf.get(n(a.eid))?.name ?? null : null,
          bank_last4: channel === 'bank' ? bankOf.get(n(a.eid))?.last4 || null : null,
          // The voucher's whole figure on this party: an LC/BD paying more
          // bills than this one is SPLIT across them.
          line_amount: n(a.line_amount) || null,
          split: !!owner && n(a.line_amount) - Math.abs(amount) > 0.5,
          splits: splitsOf(a)
        }
      })
      .sort((x, y) => String(x.date || '').localeCompare(String(y.date || '')))
    return { by, movements, via }
  }

  const status = (amount: number, settled: number): 'settled' | 'part' | 'pending' =>
    // Under a rupee short is settled: Tally rounds a bill's paise off when it is paid.
    amount > 0.005 && settled >= amount - 0.995 ? 'settled' : settled > 0.005 ? 'part' : 'pending'

  const due = (dateIso: unknown, days: number): { due_date: string | null; days_left: number | null } => {
    const d = String(dateIso || '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !(days > 0)) return { due_date: null, days_left: null }
    const dd = addDays(d, days)
    return { due_date: dd, days_left: daysFromToday(dd) }
  }

  const out: Row[] = []
  // Allocations a purchase invoice has already taken, so a sale ref that happens
  // to read the same can never count them a second time.
  const claimed = new Set<number>()
  const saleWork: Array<() => void> = []
  for (const d of deals) {
    const id = n(d.id)
    const dealInfo = {
      deal_id: id,
      // A chain's rows: its id, so the screen says "Chain" and opens it there.
      chain_id: n(d.chain_id) || null,
      chain_tags: (d.chain_tags as string[] | undefined) ?? [],
      deal_date: d.deal_date ?? null,
      product_code: d.product_code ?? null,
      product_name: d.product_name ?? null,
      deal_lc: n(d.lc_id) ? { kind: 'lc' as const, id: n(d.lc_id), ref: String(d.lc_no || '') } : null
    }

    // --- what we owe the supplier, invoice by invoice
    for (const oid of orders.get(id) ?? []) {
      const o = orderRows.get(oid)
      if (!o) continue
      const seen = new Set<number>()
      const hits: Row[] = []
      const take = (rows: Row[] | undefined): void => {
        for (const r of rows ?? []) {
          if (seen.has(n(r.id))) continue
          seen.add(n(r.id))
          claimed.add(n(r.id))
          hits.push(r)
        }
      }
      take(byOrder.get(oid))
      const inv = up(o.invoice_no)
      if (inv) for (const nm of ledgerNames(o.supplier_name)) take(byAcctRef.get(`${nm}|${inv}`))
      const { by, movements, via } = settle([...hits, ...(advByOrder.get(oid) ?? [])], 'cr')
      const amount = round2(n(o.net_amount))
      const settled = round2(by.lc + by.bd + by.bank + by.adjustment)
      const financed = [
        ...(dealInfo.deal_lc ? [dealInfo.deal_lc] : []),
        ...(lcByOrder.get(oid) ?? []),
        ...(bdByOrder.get(oid) ?? [])
      ].filter((x, i, arr) => arr.findIndex((y) => y.kind === x.kind && y.id === x.id) === i)
      const st = status(amount, settled)
      const dd = due(o.order_date, supDays.get(n(o.supplier_id)) ?? 0)
      const qty = n(o.ordered_qty)
      out.push({
        ...dealInfo,
        side: 'purchase',
        ...pendingQty(qty, String(o.uom || d.uom || 'MT'), amount, settled),
        key: `p:${oid}`,
        order_id: oid,
        invoice_no: o.invoice_no ?? '',
        invoice_date: o.order_date ?? null,
        party_id: o.supplier_id ?? null,
        party_name: o.supplier_name ?? null,
        ledger_id: ledgerOf.get(`o${oid}`) ?? null,
        amount,
        settled_lc: by.lc,
        settled_bd: by.bd,
        settled_bank: by.bank,
        settled_adjustment: by.adjustment,
        settled_total: settled,
        pending: amount - settled < 0.995 ? 0 : round2(amount - settled),
        excess: Math.max(0, round2(settled - amount)),
        status: st,
        ...dd,
        overdue: st !== 'settled' && dd.days_left != null && dd.days_left < 0,
        financed_by: financed,
        settled_via: via,
        movements
      })
    }

    // --- what the buyer owes us, one row per invoice key (an invoice can run
    // across several sale rows under one invoice_group)
    const groups = new Map<string, Row[]>()
    for (const sid of sales.get(id) ?? []) {
      const l = saleRows.get(sid)
      if (!l) continue
      const k = saleRefKey(l)
      if (!k) continue
      groups.set(k, [...(groups.get(k) ?? []), l])
    }
    const dealBds = Array.from(
      new Map(
        (orders.get(id) ?? []).flatMap((oid) => bdByOrder.get(oid) ?? []).map((x) => [x.id, x] as [number, Instrument])
      ).values()
    )
    for (const [k, ls] of groups) saleWork.push(() => {
      const first = ls[0]
      const amount = round2(ls.reduce((a, l) => a + n(l.amount) + n(l.gst_amount) + n(l.round_off) - n(l.tds_amount), 0))
      // Matched on the ref alone, the way the deal register counts a receipt,
      // so the two screens always agree — an imported ledger whose name drifted
      // from the customer master still counts. Only what a purchase bill has
      // already taken is left out.
      // A receipt that names only the invoice number, not the group, counts too.
      const named = Array.from(new Set(ls.map((l) => up(l.invoice_no)).filter((x) => x && x !== up(k)))).flatMap((x) =>
        (byKey.get(x) ?? []).filter((a) => !a.sale_invoice_group && !n(a.order_id))
      )
      const { by, movements, via } = settle(
        [...[...(byKey.get(up(k)) ?? []), ...named].filter((a) => !claimed.has(n(a.id))), ...(advBySale.get(up(k)) ?? [])],
        'dr'
      )
      const settled = round2(by.lc + by.bd + by.bank + by.adjustment)
      const st = status(amount, settled)
      const dd = due(first.sale_date, cusDays.get(n(first.customer_id)) ?? 0)
      const qty = ls.reduce((a, l) => a + n(l.qty), 0)
      out.push({
        ...dealInfo,
        side: 'sale',
        ...pendingQty(qty, String(first.uom || d.uom || 'MT'), amount, settled),
        key: `s:${k}`,
        sale_ids: ls.map((l) => n(l.id)),
        // What the invoice is printed as; `ref_key` is what receipts are
        // allocated against, which for a grouped invoice is its group.
        invoice_no: Array.from(new Set(ls.map((l) => String(l.invoice_no || '').trim()).filter(Boolean))).join(', ') || k,
        ref_key: k,
        invoice_date: first.sale_date ?? null,
        party_id: first.customer_id ?? null,
        party_name: first.customer_name ?? null,
        ledger_id: ledgerOf.get(`s${n(first.id)}`) ?? null,
        amount,
        settled_lc: by.lc,
        settled_bd: by.bd,
        settled_bank: by.bank,
        settled_adjustment: by.adjustment,
        settled_total: settled,
        pending: amount - settled < 0.995 ? 0 : round2(amount - settled),
        excess: Math.max(0, round2(settled - amount)),
        status: st,
        ...dd,
        overdue: st !== 'settled' && dd.days_left != null && dd.days_left < 0,
        // The instruments this receivable repays: the deal's own LC and any BD
        // that financed its purchase side.
        financed_by: [...(dealInfo.deal_lc ? [dealInfo.deal_lc] : []), ...dealBds],
        settled_via: via,
        movements
      })
    })
  }
  // Sales last, once every purchase bill has claimed its allocations.
  for (const run of saleWork) run()
  const rank = new Map(deals.map((d, i) => [n(d.id), i]))
  return out.sort(
    (a, b) =>
      (rank.get(n(a.deal_id)) ?? 0) - (rank.get(n(b.deal_id)) ?? 0) ||
      (a.side === b.side ? 0 : a.side === 'purchase' ? -1 : 1)
  )
}
