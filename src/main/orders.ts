import { withDbTransaction } from './dbTransaction'
import { sameSupplierFamily } from './partyFamily'
import { splitShare } from '../renderer/src/lib/tankerShare'
import { ALLOC, ensureTankerInvoices, SHORT_SHARE, REC_SHARE } from './tankerAlloc'
import type { InValue, ResultSet } from '@libsql/client'
import { getClient, todayISO } from './db'
import { getSetting } from './repos'
import { tankerGateReceived } from './gate'
import { shortageOilRate, repriceOpenShortage } from './tankerShortage'
import { createBargain, ensureOilType, adjustBargainQty } from './bargains'
import {
  consignmentAvailable,
  consignmentDeposited,
  autoAssignConsignmentLots,
  planConsignmentDraw,
  applyConsignmentDraw,
  type DrawPlan,
  releaseConsignmentLots,
  toLotPicks,
  type LotAllocation
} from './consignment'
import { deleteJournalByRef, postPurchaseJournal } from './journal'
import { companiesOfFactory, getActiveCompanyId } from './company'
import { visibleFromFor, currentScope } from './access-gate'
import { recordChanges, ORDER_FIELDS } from './history'
import { assertPurchaseInvoiceNoFree } from './invoiceno'
import { groupsUnder } from './ledgerGroups'
import { ensureRejections, REJ_JOIN } from './transporterBilling'

const STAGES = [
  'ordered',
  'at_port',
  'payment_cleared',
  'in_transit',
  'outside_factory',
  'inside_factory',
  'received'
]

const TANKER_STAGES = ['supplier_factory', 'loaded', 'transit', 'outside_factory', 'inside_factory', 'empty']

// The Empty-stage received qty must match the gate weighment, but weighbridge
// readings drift — allow this much difference (in MT) before blocking.
const GATE_MATCH_BUFFER = 1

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

/** The other rows of the bill this row belongs to, as the caller named them. */
function billSiblings(v: Row): number[] {
  return Array.isArray(v?.bill_sibling_ids)
    ? v.bill_sibling_ids.map((x: unknown) => Number(x)).filter((x: number) => x > 0)
    : []
}

// Bargain condition "DLD" (delivered) — supplier bears transport. Accept the
// legacy "Delivered" value too. Anything else (e.g. "EX") is buyer-borne.
function isDelivered(v: unknown): boolean {
  const s = String(v || '').toUpperCase()
  return s === 'DLD' || s === 'DELIVERED'
}

// A blank/unknown condition means "not overridden" — normalising to null (not
// to 'EX') is what lets a tanker keep deferring to its bargain instead of
// silently pinning itself to one condition the moment anything is saved.
function normCondition(v: unknown): 'EX' | 'DLD' | null {
  const s = String(v ?? '').trim().toUpperCase()
  if (!s) return null
  return s === 'DLD' || s === 'DELIVERED' ? 'DLD' : 'EX'
}

// The condition that actually governs THIS tanker: its own choice when one was
// made when it was sent to the supplier, otherwise the bargain's. Freight and
// the shortage penalty both hang off this, so a per-tanker override has to be
// honoured here or the picker on the send-to-supplier dialog means nothing.
function tankerIsEx(tankerCondition: unknown, bargainType: unknown): boolean {
  const own = normCondition(tankerCondition)
  return own ? own === 'EX' : !isDelivered(bargainType)
}

// --- the calculation engine (kept in sync with src/renderer/src/lib/orderCalc.ts) ---
export interface MoneyInput {
  orderedQty: number
  invoiceRate: number
  bargainRate: number
  gstPct: number
  tdsPct: number
  addsInterest: boolean
  interestPct: number
  interestDays: number
  additionalInterest?: number // manual per-unit interest added to the adjusted rate
  // Slab TDS (cumulative per financial year): base % up to threshold, then above %.
  tdsThreshold?: number
  tdsPctAbove?: number
  tdsPrior?: number // taxable already billed to this party this FY (before this order)
  // Per-bargain shares when the invoice spans more than one bargain rate. Each
  // line is rated (and rounded) on its own, matching how suppliers bill.
  // additionalInterest/interestDays here override the invoice-level ones
  // above for just that one line — absent means it inherits the shared value.
  lines?: { rate: number; qty: number; bargainId?: number; additionalInterest?: number; interestDays?: number }[]
  // Applied to the total excluding TDS, which then becomes the TDS base.
  roundOff?: number
  // Per-unit adjustment on the billed rate. `null`/absent = the legacy
  // round-up-to-the-rupee; a number = exactly that much (0 = nothing).
  rateRoundOff?: number | null
  // A TDS typed on the bill (orders.tds_manual): replaces the slab's figure.
  // null/absent = worked out as always.
  tdsManual?: number | null
}

// What the user typed as the TDS, or null when it is left to the slab.
export function tdsManualOf(r: Row | null | undefined): number | null {
  return r && r.tds_manual != null && r.tds_manual !== '' && Number.isFinite(Number(r.tds_manual)) ? Number(r.tds_manual) : null
}

// A typed TDS carries to the final (bargain-rate) block in the same proportion
// the slab's own figures stand in; with no slab figure to scale, as typed.
function withManualTds(manual: number | null | undefined, tds: number, finalTds: number): { tds: number; finalTds: number } {
  if (manual == null) return { tds, finalTds }
  const t = Math.round(manual * 100) / 100
  return { tds: t, finalTds: tds > 0 ? Math.round(((finalTds * t) / tds) * 100) / 100 : t }
}

// Tiered TDS: the part of `taxable` still under the threshold (given `prior`
// already billed) is taxed at basePct, the rest at abovePct.
function tierTds(
  taxable: number,
  prior: number,
  threshold: number,
  basePct: number,
  abovePct: number
): number {
  if (!threshold || threshold <= 0) return (taxable * basePct) / 100
  const below = Math.max(0, Math.min(threshold - prior, taxable))
  const above = taxable - below
  return (below * basePct) / 100 + (above * abovePct) / 100
}

// Indian FY (Apr–Mar) date range for the given date.
function fyRange(dateStr: string): { start: string; end: string } {
  const d = new Date(dateStr)
  const y = d.getFullYear()
  const startY = d.getMonth() + 1 >= 4 ? y : y - 1
  return { start: `${startY}-04-01`, end: `${startY + 1}-03-31` }
}

// A Trading supplier can be the same real-world party (PAN) as an existing
// Manufacturing supplier, kept as its own row so a trading deal never mixes
// with the manufacturing relationship's bargains. When one is linked to the
// other (suppliers.linked_party_id), the law's TDS slab is per-PAN, not per
// row — so every id sharing that link resolves together here.
async function relatedSupplierIds(supplierId: number): Promise<number[]> {
  const c = getClient()
  const row = await c.execute({ sql: 'SELECT linked_party_id FROM suppliers WHERE id = ?', args: [supplierId] })
  const root = n(row.rows[0]?.linked_party_id) || supplierId
  const linked = await c.execute({ sql: 'SELECT id FROM suppliers WHERE linked_party_id = ?', args: [root] })
  return Array.from(new Set([root, supplierId, ...linked.rows.map((r) => Number(r.id))]))
}

export async function supplierFyTaxable(
  supplierId: number,
  dateStr: string,
  excludeId: number,
  /** The purchase's own company; the desk's open one when left out. */
  companyId?: number
): Promise<number> {
  const { start, end } = fyRange(dateStr)
  const c = getClient()
  const ids = await relatedSupplierIds(supplierId)
  const res = await c.execute({
    // A bill of the SAME day counts as before this one only if it was entered
    // first (lower id): two same-day bills used to count each other, and the
    // first one of the year (UNI-26-27-463) was taxed in full.
    sql: `SELECT COALESCE(SUM(taxable_value), 0) AS t FROM orders
          WHERE supplier_id IN (${ids.map(() => '?').join(',')}) AND order_date BETWEEN ? AND ? AND id != ? AND company_id = ?
            AND (order_date < ? OR ? = 0 OR id < ?)`,
    args: [...ids, start, dateStr, excludeId || 0, companyId || getActiveCompanyId(), dateStr, excludeId || 0, excludeId || 0]
  })
  // Add the "purchase bill amount as on <date>" if that date is in this FY —
  // it seeds the cumulative taxable so the TDS slab picks up from the right
  // point. Any of the linked rows can carry its own opening figure.
  // This company's own figure (partyOpenings.ts): KR FINMARK's slab no longer
  // starts from what KR FOODS had bought from the same supplier.
  const { partyOpeningInYear } = await import('./partyOpenings')
  const opening = await partyOpeningInYear('supplier', companyId || getActiveCompanyId(), ids, start, end)
  return (Number(res.rows[0].t) || 0) + opening
}

export interface MoneyResult {
  interest_pct: number
  interest_days: number
  interest_per_unit: number
  adjusted_rate: number
  // Provisional block — on the (interest-adjusted) invoice rate.
  taxable_value: number
  gst_amount: number
  tds_amount: number
  net_amount: number
  // Final block — on the booked bargain rate.
  final_taxable_value: number
  final_gst_amount: number
  final_tds_amount: number
  final_net_amount: number
}

// Blank means "not stated" and keeps the legacy ceiling; a typed 0 means no
// adjustment at all. They are different answers and must not collapse.
function rateRoundOff(v: Row): number | null {
  return v.rate_round_off != null && v.rate_round_off !== '' ? Number(v.rate_round_off) : null
}

export function computeMoney(i: MoneyInput): MoneyResult {
  const interestPct = i.addsInterest ? i.interestPct : 0
  const interestDays = i.addsInterest ? i.interestDays : 0
  // Interest is simple interest on the GST-INCLUSIVE bargain rate:
  // I = BG rate × (1 + GST%) × Int% × days / 365; adjusted rate = rate + I.
  // e.g. 122800 @ 5% GST, 15% for 15d → 128940 × 15% × 15/365 = 794.8356.
  const interestPerUnit =
    i.bargainRate * (1 + (i.gstPct || 0) / 100) * (interestPct / 100) * (interestDays / 365)
  // Manual additional interest (₹ per unit) folds into the adjusted rate too.
  const rawAdjustedRate = i.invoiceRate + interestPerUnit + (i.additionalInterest || 0)

  // Provisional (invoice) block.
  const threshold = i.tdsThreshold || 0
  const abovePct = i.tdsPctAbove || 0
  const prior = i.tdsPrior || 0

  // Suppliers bill each bargain line at a WHOLE-RUPEE rate (rounded up), so the
  // taxable value is the sum of those line values — not one blended rate times
  // the total quantity. With a single bargain this is just ceil(rate) × qty.
  // Each line's own additional interest / interest days (when set) apply only
  // to that line, added straight into its own rate rather than blended in.
  const round2 = (v: number): number => Math.round(v * 100) / 100
  const lines = (i.lines || []).filter((l) => n(l.qty) > 0)
  const lineQty = lines.reduce((s, l) => s + n(l.qty), 0)
  // Whatever the invoice rate carries ABOVE the blended bargain rate — freight
  // the supplier billed inside the rate, usually — belongs on every line, the
  // same way a single-bargain invoice folds it into its one rate. Without this
  // a multi-bargain invoice, priced purely off each bargain's own rate, would
  // silently drop it on every re-save. The paisa guard stops the blended
  // average's OWN rounding from reading as a premium and pushing each line's
  // ceil() up by a whole rupee.
  // The rate the invoice AVERAGES OUT AT, weighted by how much came on each
  // bargain: (T1 x T1 qty + T2 x T2 qty) / total qty. 30 MT at 1,33,000 and
  // 4 MT at 1,30,000 is not an invoice at 1,31,500 — almost all of the oil
  // came at the higher rate, and a plain mean says otherwise.
  //
  // Must stay identical to the renderer'''s own blend: the gap between the
  // invoice rate and this is booked as supplier freight, so half a rupee of
  // disagreement invents half a rupee of carriage on every tonne.
  const blendedRate = lineQty > 0 ? round2(lines.reduce((s, l) => s + n(l.rate) * n(l.qty), 0) / lineQty) : 0
  const rawPremium = round2(i.invoiceRate - blendedRate)
  const ratePremium = Math.abs(rawPremium) < 0.01 ? 0 : rawPremium
  // What the supplier actually bills per unit. Left unstated (NULL) this is the
  // old rule -- round up to the whole rupee -- which is what every purchase
  // entered before this was struck on, so those reproduce exactly. Stated, it
  // is the exact rate plus whatever adjustment was agreed, and 0 means none.
  const billedRate = (raw: number): number =>
    // 1e-6: 24.88 x 120720 / 24.88 is 120720.00000000001 in floating point, which ceil made 120721.
    i.rateRoundOff == null ? Math.ceil(raw - 1e-6) : round2(raw + n(i.rateRoundOff))
  const taxableValue =
    lines.length > 1 && lineQty > 0
      ? lines.reduce((s, l) => {
          const days = l.interestDays != null ? n(l.interestDays) : interestDays
          const addl = l.additionalInterest != null ? n(l.additionalInterest) : i.additionalInterest || 0
          const kF = (1 + (i.gstPct || 0) / 100) * (interestPct / 100) * (days / 365)
          return s + billedRate(n(l.rate) + n(l.rate) * kF + addl + ratePremium) * n(l.qty)
        }, 0)
      : billedRate(rawAdjustedRate) * i.orderedQty
  // The rate actually charged (taxable ÷ qty) — what the invoice shows per unit.
  const adjustedRate = i.orderedQty > 0 ? taxableValue / i.orderedQty : billedRate(rawAdjustedRate)
  const gstAmount = (taxableValue * i.gstPct) / 100
  // The round off lands on the total excluding TDS, and that rounded figure is
  // the base TDS is deducted on — so the rounding flows into TDS and the net.
  const roundOff = Number(i.roundOff) || 0
  const roundedTotal = taxableValue + gstAmount + roundOff
  // TDS IS STRUCK ON THE TAXABLE VALUE, never on the GST-inclusive total.
  //
  // GST is the government's money passing through: withholding a slice of it
  // takes tax on tax, and the supplier's certificate is issued against the
  // goods value. This used to run on taxable + GST + round off, which on a
  // Rs 14,00,00,000 purchase at 0.1% deducted Rs 1,47,000 where Rs 1,40,000
  // was due — the error scales with the GST rate, so it was never visible as
  // a rounding difference.
  //
  // The round off still lands on the total and the net is still that rounded
  // total less TDS; only the BASE the percentage is applied to changes.
  //
  // TDS is rounded to paise ONCE and the net derived from that rounded
  // figure, so the summary and the ledger cannot disagree by a paisa.
  const finalTaxable = i.bargainRate * i.orderedQty
  const { tds: tdsAmount, finalTds } = withManualTds(
    i.tdsManual,
    round2(tierTds(taxableValue, prior, threshold, i.tdsPct, abovePct)),
    round2(tierTds(finalTaxable, prior, threshold, i.tdsPct, abovePct))
  )
  const netAmount = round2(roundedTotal - tdsAmount)

  // Final (bargain rate) block.
  const finalGst = (finalTaxable * i.gstPct) / 100
  const finalRounded = finalTaxable + finalGst + roundOff
  const finalNet = round2(finalRounded - finalTds)

  return {
    interest_pct: interestPct,
    interest_days: interestDays,
    interest_per_unit: interestPerUnit,
    adjusted_rate: adjustedRate,
    taxable_value: taxableValue,
    gst_amount: gstAmount,
    tds_amount: tdsAmount,
    net_amount: netAmount,
    final_taxable_value: finalTaxable,
    final_gst_amount: finalGst,
    final_tds_amount: finalTds,
    final_net_amount: finalNet
  }
}

// Tanker stage dates must be chronological — e.g. a receipt on 3rd July can't
// follow a loading on 16th July. Empty/missing dates are skipped.
const STAGE_DATE_FIELDS: Array<[string, string]> = [
  ['loaded_date', 'Loading date'],
  ['transit_date', 'Transit date'],
  ['outside_factory_date', 'Outside factory date'],
  ['inside_factory_date', 'Inside factory date'],
  ['empty_date', 'Receipt (empty) date']
]

function ddmmyyyy(iso: string): string {
  return iso.split('-').reverse().join('/')
}

function assertStageDateOrder(t: Row): void {
  let prevVal = ''
  let prevLabel = ''
  for (const [key, label] of STAGE_DATE_FIELDS) {
    const val = String(t[key] || '').slice(0, 10)
    if (!val) continue
    if (prevVal && val < prevVal) {
      throw new Error(
        `${label} (${ddmmyyyy(val)}) cannot be before the ${prevLabel.toLowerCase()} (${ddmmyyyy(prevVal)})`
      )
    }
    prevVal = val
    prevLabel = label
  }
}

async function getSupplier(id: number): Promise<Row | null> {
  const res = await getClient().execute({
    sql: 'SELECT * FROM suppliers WHERE id = ? LIMIT 1',
    args: [id]
  })
  return res.rows.length ? (toPlain(res)[0] as Row) : null
}

// Replace the supplier payable ledger entry for an order.
//
// Exported so a one-time repair can restate the payable through the same
// function that writes it normally — a second copy of this in a script is a
// second thing to keep in step.
export async function setSupplierPayable(
  orderId: number,
  supplierId: number,
  amount: number,
  date: string
): Promise<void> {
  const c = getClient()
  await c.execute({
    sql: "DELETE FROM supplier_ledger WHERE order_id = ? AND entry_type = 'payable'",
    args: [orderId]
  })
  await c.execute({
    sql: `INSERT INTO supplier_ledger (supplier_id, order_id, entry_date, entry_type, amount, note, company_id)
          VALUES (?, ?, ?, 'payable', ?, 'Order net amount', (SELECT company_id FROM orders WHERE id = ?))`,
    args: [supplierId, orderId, date, amount, orderId]
  })
}

export async function listOrders(forModule?: string, companyId?: number, companyIds?: number[]): Promise<Row[]> {
  // "All companies" on the page: every company named, ids checked as numbers.
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0)
  // Bounded to what this user may see. The bound goes in the SQL so the older
  // rows are never fetched; `forModule` lets a page that only borrows this
  // register (Accounts, Treasury) keep its own window instead of this one.
  //
  // An invoice whose oil has not all arrived is live work, so it is never
  // hidden however old — the same rule the tanker register and the gate
  // register follow. The window shortens the history, not the workload.
  const from = await visibleFromFor('orders', forModule)
  // THE INTER-COMPANY DESK SEES THE TRANSFERS AND NOTHING ELSE.
  //
  // In the SQL rather than in the page, for the same reason the unload desk's
  // reader is a query of its own: what this desk must not see is what the mill
  // pays a third party for oil, and a column filtered in the renderer has
  // already crossed the wire. A transfer purchase is the one with a sale
  // behind it, which is exactly what intercompany_sale_id records.
  const intercoOnly = (await currentScope('orders')) === 'intercompany'
  await ensureRejections()
  const res = await getClient().execute({
    // Accounting names its own book (F3), which is not always the session's.
    args: [...(cos.length ? [] : [Number(companyId) || getActiveCompanyId()]), ...(from ? [from] : [])],
    sql: `
    SELECT o.*,
           (SELECT name FROM companies WHERE id = o.company_id) AS company_name,
           s.name AS supplier_name,
           -- Read the product master first; oil_types is only a legacy mirror kept
           -- for the FK, and a product missing from it left the label blank.
           -- A product may carry its label in name with a blank code, so empty
           -- strings have to fall through as well as NULLs.
           COALESCE(NULLIF(pr.code, ''), NULLIF(pr.name, ''), NULLIF(ot.code, ''), ot.name) AS oil_code,
           COALESCE(NULLIF(pr.name, ''), NULLIF(pr.code, ''), ot.name) AS oil_name,
           -- "Category" is material_type on the Products master; pr.category is
           -- its Sub-category, exposed separately so both can be shown.
           pr.material_type AS product_category,
           pr.category AS product_sub_category,
           src.name AS source_name,
           t.name AS transporter_name,
           (SELECT COUNT(*) FROM ${ALLOC} a WHERE a.order_id = o.id) AS tanker_count,
           -- The transporter's freight on this invoice: the freight bill(s) that took
           -- it, and how much is still waiting for one (the Freight column says so).
           (SELECT GROUP_CONCAT(DISTINCT b.bill_no) FROM transporter_ledger l JOIN transporter_bills b ON b.id = l.bill_id
             WHERE l.order_id = o.id AND l.entry_type = 'freight') AS freight_bill_nos,
           (SELECT b.journal_entry_id FROM transporter_ledger l JOIN transporter_bills b ON b.id = l.bill_id
             WHERE l.order_id = o.id AND l.entry_type = 'freight' ORDER BY b.id LIMIT 1) AS freight_bill_je,
           (SELECT ROUND(COALESCE(SUM(l.amount), 0), 2) FROM transporter_ledger l ${REJ_JOIN}
             WHERE l.order_id = o.id AND l.entry_type = 'freight' AND l.bill_id IS NULL AND fr.id IS NULL) AS freight_unbilled,
           -- Rejected on Fr. inward working: the reason, which is never blank.
           (SELECT GROUP_CONCAT(DISTINCT fr.reason) FROM transporter_ledger l ${REJ_JOIN}
             WHERE l.order_id = o.id AND l.entry_type = 'freight' AND l.bill_id IS NULL AND fr.id IS NOT NULL) AS freight_rejected,
           (SELECT GROUP_CONCAT(pt.tanker_no, ', ') FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id WHERE a.order_id = o.id) AS tanker_nos,
           -- One key per physical tanker, for the total: a lorry on two invoices
           -- is ONE tanker — whether it is one tanker row shared through ALLOC,
           -- or the same vehicle number entered again on another invoice the
           -- same loading day. A tanker with no number keys on its own id.
           (SELECT GROUP_CONCAT(CASE WHEN TRIM(COALESCE(pt.tanker_no, '')) <> '' AND pt.loaded_date IS NOT NULL
                                     THEN 'V' || UPPER(REPLACE(REPLACE(pt.tanker_no, ' ', ''), ',', '')) || '@' || pt.loaded_date
                                     ELSE 'T' || a.tanker_id END)
              FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id WHERE a.order_id = o.id) AS tanker_ids_csv,
           -- A tanker split over several invoices: where ELSE each of this
           -- invoice's tankers is billed — "tanker|invoice|qty|this qty" per
           -- other invoice, ';;' between them — for the Tankers chip's hover.
           (SELECT GROUP_CONCAT(COALESCE(pt.tanker_no, '') || '|' || COALESCE(o2.invoice_no, '#' || o2.id) || '|' || COALESCE(a2.qty, 0) || '|' || COALESCE(a.qty, 0), ';;')
              FROM ${ALLOC} a
              JOIN purchase_tankers pt ON pt.id = a.tanker_id
              -- The same tanker row, or the same vehicle loaded the same day
              -- and entered again on another invoice.
              JOIN purchase_tankers pt2 ON (pt2.id = pt.id OR (TRIM(COALESCE(pt.tanker_no, '')) <> '' AND pt2.loaded_date = pt.loaded_date AND UPPER(REPLACE(pt2.tanker_no, ' ', '')) = UPPER(REPLACE(pt.tanker_no, ' ', ''))))
              JOIN ${ALLOC} a2 ON a2.tanker_id = pt2.id AND a2.order_id <> a.order_id
              JOIN orders o2 ON o2.id = a2.order_id
             WHERE a.order_id = o.id) AS tanker_shared,
           -- How much of the tankers this invoice took — less than they loaded
           -- when a tanker is shared with another invoice.
           (SELECT COALESCE(SUM(a.qty), 0) FROM ${ALLOC} a WHERE a.order_id = o.id) AS tanker_booked_qty,
           -- The gate's entry numbers for those tankers, for the Accounts
           -- purchase register's Vehicle column (the sales register shows its
           -- gate pass the same way).
           (SELECT GROUP_CONCAT(ge.gate_entry_no, ', ') FROM gate_entries ge JOIN ${ALLOC} a ON a.tanker_id = ge.tanker_id
             WHERE a.order_id = o.id AND ge.direction = 'in') AS gate_entry_nos,
           -- The lab readings, as two counts: how many of this invoice's tankers
           -- have been emptied, and how many of those carry a reading. The
           -- register draws one glyph from the pair — green when they match,
           -- amber when they do not — without loading a single value.
           (SELECT COUNT(*) FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id
             WHERE a.order_id = o.id AND pt.status = 'empty') AS empty_tankers,
           (SELECT COUNT(*) FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id
             WHERE a.order_id = o.id AND pt.status = 'empty'
               AND EXISTS (SELECT 1 FROM tanker_quality tq
                            WHERE tq.tanker_id = pt.id AND TRIM(COALESCE(tq.value, '')) <> '')) AS quality_tankers,
           (SELECT COUNT(*) FROM order_quality oq
             WHERE oq.order_id = o.id AND TRIM(COALESCE(oq.value, '')) <> '') AS quality_on_order,
           -- Shortage rolled up from the tankers. The order's own
           -- actual_shortage_qty columns are only written on the tanker-less
           -- receipt path, so a tanker purchase showed nothing at all.
           -- A shared tanker gives each invoice its share (see tankerAlloc.ts).
           (SELECT COALESCE(SUM(MAX(0, pt.loaded_qty - pt.received_qty) * ${SHORT_SHARE}), 0)
              FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id
             WHERE a.order_id = o.id AND pt.status = 'empty' AND pt.received_qty IS NOT NULL) AS tanker_shortage_qty,
           -- Already recovered by docking the transporter's freight, so the part
           -- still open is what a debit note would be raised for.
           (SELECT COALESCE(SUM(pt.shortage_charge_amount * ${SHORT_SHARE}), 0)
              FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id WHERE a.order_id = o.id) AS tanker_shortage_charged,
           -- Freight earned on this invoice, before the shortage deduction.
           (SELECT COALESCE(SUM(pt.transport_amount * CASE WHEN pt.loaded_qty > 0 THEN MIN(1.0, a.qty / pt.loaded_qty) ELSE 1.0 END), 0)
              FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id WHERE a.order_id = o.id) AS tanker_freight_total,
           (SELECT COUNT(*) FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id
             WHERE a.order_id = o.id AND pt.status = 'empty' AND pt.received_qty IS NOT NULL) AS tanker_weighed_count,
           -- How this purchase is being funded, if through an LC. A purchase is
           -- tagged by issuing a bill under an LC against it, so the LC comes
           -- back through lc_issuances rather than sitting on the order itself.
           (SELECT GROUP_CONCAT(DISTINCT lc.lc_no) FROM lc_issuances li
              JOIN letters_of_credit lc ON lc.id = li.lc_id
             WHERE li.order_id = o.id) AS lc_nos,
           (SELECT li.lc_id FROM lc_issuances li WHERE li.order_id = o.id LIMIT 1) AS lc_id,
           (SELECT COALESCE(SUM(li.amount), 0) FROM lc_issuances li WHERE li.order_id = o.id) AS lc_amount,
           -- Outstanding until every bill drawn for it has been settled.
           (SELECT COUNT(*) FROM lc_issuances li
             WHERE li.order_id = o.id AND COALESCE(li.status, 'outstanding') != 'settled') AS lc_bills_open,
           (SELECT MIN(li.due_date) FROM lc_issuances li
             WHERE li.order_id = o.id AND COALESCE(li.status, 'outstanding') != 'settled') AS lc_next_due,
           -- Settled via the Payment/Receipt voucher's bill-wise allocation
           -- (Accounting), linked to this exact order — not the old
           -- payments-page mechanism, which is being removed.
           COALESCE((SELECT SUM(ba.amount) FROM journal_bill_allocs ba WHERE ba.order_id = o.id AND ba.method = 'agst_ref'), 0) AS paid_amount
    FROM orders o
    LEFT JOIN suppliers s ON s.id = o.supplier_id
    LEFT JOIN products pr ON pr.id = o.oil_type_id
    LEFT JOIN products ot ON ot.id = o.oil_type_id
    LEFT JOIN sources src ON src.id = o.source_id
    LEFT JOIN transporters t ON t.id = o.transporter_id
    WHERE ${cos.length ? `o.company_id IN (${cos.join(',')})` : 'o.company_id = ?'}${from ? " AND (o.order_date >= ? OR COALESCE(o.status, '') <> 'received')" : ''}${
      intercoOnly ? ' AND o.intercompany_sale_id IS NOT NULL' : ''
    }
    ORDER BY o.id DESC
  `
  })
  return toPlain(res)
}

// The bargains an invoice was drawn against, with everything written against
// them: the bargain's own remarks, and every quantity adjustment made to it.
//
// A note put on a bargain is the reason the purchase looks the way it does --
// why the quantity moved, what was agreed on the phone -- and it was only
// readable from the bargain register, so anyone looking at the invoice could not
// see it. It belongs on the invoice too, since that is where the bargain is
// being used.
//
// Two queries whatever the invoice's size: one for the bargains reached through
// its tankers (primary and excess both), one for every adjustment against them.
export async function purchaseBargainNotes(orderId: number): Promise<Row[]> {
  const c = getClient()
  const bg = await c.execute({
    sql: `SELECT DISTINCT b.id, b.bargain_no, b.bargain_date, b.qty, b.uom, b.rate_per_uom,
                 b.rate_expiry_date, b.remarks, s.name AS supplier_name
          FROM purchase_tankers pt
          JOIN bargains b ON b.id = pt.bargain_id OR b.id = pt.extra_bargain_id
          LEFT JOIN suppliers s ON s.id = b.supplier_id
          WHERE pt.order_id = ?
          ORDER BY b.bargain_date, b.id`,
    args: [orderId]
  })
  const bargains = toPlain(bg)
  if (!bargains.length) return []
  const ids = bargains.map((b) => n(b.id))
  const adj = await c.execute({
    sql: `SELECT bargain_id, delta, adj_date, note
          FROM bargain_adjustments
          WHERE kind = 'purchase' AND bargain_id IN (${ids.map(() => '?').join(',')})
          ORDER BY adj_date, id`,
    args: ids
  })
  const byBargain = new Map<number, Row[]>()
  for (const a of toPlain(adj)) {
    const k = n(a.bargain_id)
    const list = byBargain.get(k) || []
    list.push(a)
    byBargain.set(k, list)
  }
  return bargains.map((b) => ({ ...b, adjustments: byBargain.get(n(b.id)) || [] }))
}

// Per-bargain rate/qty shares for the tankers on an invoice. A split tanker
// contributes to BOTH its primary and its excess bargain, so an invoice spanning
// two bargains is priced line-wise (each at its own rate) like the supplier does.
async function bargainLinesForTankers(
  tankerIds: unknown,
  // ONE TANKER, SEVERAL INVOICES: how much of each tanker THIS invoice takes —
  // typed on the form (qtys), or as already booked for orderId. Neither, and
  // it is the whole tanker, as it always was.
  opts: { orderId?: number; qtys?: unknown } = {}
): Promise<{ rate: number; qty: number; bargainId: number }[]> {
  const ids = (Array.isArray(tankerIds) ? tankerIds : []).map((x) => n(x)).filter((x) => x > 0)
  if (ids.length === 0) return []
  const share = await tankerShares(ids, opts)
  const res = await getClient().execute({
    // THE RATE THE TANKER WAS BILLED AT, falling back to its bargain'''s only
    // for a tanker that predates the frozen column. Reading the live bargain
    // rate here defeated the freeze entirely: the invoice screen showed what it
    // was billed at, then saving it re-priced every line off whatever the
    // bargain says today — so a rate corrected on the master silently re-rated
    // any invoice that was opened and saved afterwards.
    sql: `SELECT pt.id, pt.loaded_qty, pt.extra_qty, pt.bargain_id, pt.extra_bargain_id,
                 COALESCE(pt.bargain_rate, b.rate_per_uom) AS rate,
                 COALESCE(pt.extra_bargain_rate, xb.rate_per_uom) AS extra_rate
          FROM purchase_tankers pt
          LEFT JOIN bargains b ON b.id = pt.bargain_id
          LEFT JOIN bargains xb ON xb.id = pt.extra_bargain_id
          WHERE pt.id IN (${ids.map(() => '?').join(',')})`,
    args: ids
  })
  const m = new Map<string, { rate: number; qty: number; bargainId: number }>()
  const add = (id: unknown, rate: number, qty: number): void => {
    if (!id || qty <= 0) return
    const k = String(id)
    const cur = m.get(k) || { rate, qty: 0, bargainId: n(id) }
    cur.qty += qty
    m.set(k, cur)
  }
  for (const r of toPlain(res)) {
    const loaded = n(r.loaded_qty)
    const extra = r.extra_bargain_id ? n(r.extra_qty) : 0
    // This invoice's share of the tanker over its two bargains: the own
    // bargain first, then the excess (lib/tankerShare.ts). A share saved before
    // that rule has no excess part recorded and keeps its proportional split.
    const sh = share.get(n(r.id))
    const q = sh ? Math.min(loaded, sh.qty) : loaded
    const ex = !sh ? extra : sh.extra != null ? Math.min(extra, sh.extra) : loaded > 0 ? (extra * q) / loaded : 0
    add(r.bargain_id, n(r.rate), q - ex)
    if (extra > 0) add(r.extra_bargain_id, n(r.extra_rate), ex)
  }
  return Array.from(m.values())
}

/** How much of each tanker an invoice takes: typed, else as booked for the order, else none given (whole). */
async function tankerShares(
  ids: number[],
  opts: { orderId?: number; qtys?: unknown }
): Promise<Map<number, { qty: number; extra: number | null }>> {
  const out = new Map<number, { qty: number; extra: number | null }>()
  const typed = (opts.qtys && typeof opts.qtys === 'object' ? opts.qtys : {}) as Record<string, unknown>
  await ensureTankerInvoices()
  for (const id of ids) {
    if (!(n(typed[String(id)]) > 0)) continue
    // Typed on the form: the first bargain is used up before the excess one,
    // after what the OTHER invoices on the lorry already took.
    out.set(id, { qty: round3(n(typed[String(id)])), extra: (await splitForInvoice(id, n(typed[String(id)]), [n(opts.orderId)])).extra })
  }
  const rest = ids.filter((id) => !out.has(id))
  if (rest.length && n(opts.orderId)) {
    const r = await getClient().execute({
      sql: `SELECT tanker_id, qty, extra_part FROM ${ALLOC} a WHERE a.order_id = ? AND a.tanker_id IN (${rest.map(() => '?').join(',')})`,
      args: [n(opts.orderId), ...rest]
    })
    for (const x of toPlain(r)) out.set(n(x.tanker_id), { qty: n(x.qty), extra: x.extra_part == null ? null : n(x.extra_part) })
  }
  return out
}

/** A share of a tanker split over its own and excess bargain, given what the other invoices on it took. */
async function splitForInvoice(tankerId: number, share: number, mine: number[]): Promise<{ own: number; extra: number }> {
  const c = getClient()
  const t = toPlain(await c.execute({ sql: 'SELECT loaded_qty, extra_qty, extra_bargain_id FROM purchase_tankers WHERE id = ?', args: [tankerId] }))[0] || {}
  const others = toPlain(await c.execute({ sql: `SELECT order_id, qty, extra_part FROM ${ALLOC} a WHERE a.tanker_id = ?`, args: [tankerId] }))
    .filter((a) => !mine.includes(n(a.order_id)))
    .map((a) => ({ qty: n(a.qty), extra_part: a.extra_part == null ? null : n(a.extra_part) }))
  return splitShare(n(t.loaded_qty), t.extra_bargain_id ? n(t.extra_qty) : 0, round3(share), others)
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000

/**
 * TAKE AN INVOICE OFF ITS TANKERS — before it is re-assigned on an edit, or
 * when it is deleted. A tanker it shared with another invoice stays on that
 * one (which becomes its primary); a tanker left with a single invoice for its
 * whole load goes back to the plain one-invoice form. Returns the tankers left
 * with no invoice at all.
 */
async function unlinkOrderTankers(orderId: number): Promise<number[]> {
  await ensureTankerInvoices()
  const c = getClient()
  const touched = new Set<number>([
    ...toPlain(await c.execute({ sql: 'SELECT id FROM purchase_tankers WHERE order_id = ?', args: [orderId] })).map((r) => n(r.id)),
    ...toPlain(await c.execute({ sql: 'SELECT tanker_id FROM tanker_invoices WHERE order_id = ?', args: [orderId] })).map((r) => n(r.tanker_id))
  ])
  await c.execute({ sql: 'DELETE FROM tanker_invoices WHERE order_id = ?', args: [orderId] })
  const freed: number[] = []
  for (const tid of touched) {
    const t = toPlain(await c.execute({ sql: 'SELECT order_id, loaded_qty FROM purchase_tankers WHERE id = ?', args: [tid] }))[0]
    if (!t) continue
    const rows = toPlain(await c.execute({ sql: 'SELECT order_id, qty FROM tanker_invoices WHERE tanker_id = ? ORDER BY id', args: [tid] }))
    if (!rows.length) {
      if (n(t.order_id) === orderId) {
        await c.execute({ sql: 'UPDATE purchase_tankers SET order_id = NULL WHERE id = ?', args: [tid] })
        freed.push(tid)
      }
      continue
    }
    const primary = rows.some((r) => n(r.order_id) === n(t.order_id)) ? n(t.order_id) : n(rows[0].order_id)
    await c.execute({ sql: 'UPDATE purchase_tankers SET order_id = ? WHERE id = ?', args: [primary, tid] })
    // One invoice left, for the whole load: the plain form again.
    if (rows.length === 1 && Math.abs(n(rows[0].qty) - n(t.loaded_qty)) < 0.001) {
      await c.execute({ sql: 'DELETE FROM tanker_invoices WHERE tanker_id = ?', args: [tid] })
    }
  }
  return freed
}

// Per-bargain additional-interest / interest-days overrides typed on the
// form, merged onto the priced lines by bargain id before computeMoney runs.
interface BargainInterestOverride {
  bargain_id: number
  additional_interest?: number | string | null
  interest_days?: number | string | null
}
function applyBargainInterestOverrides<T extends { rate: number; qty: number; bargainId?: number }>(
  lines: T[],
  overrides: unknown
): (T & { additionalInterest?: number; interestDays?: number })[] {
  const list = Array.isArray(overrides) ? (overrides as BargainInterestOverride[]) : []
  const byBargain = new Map(list.map((o) => [n(o.bargain_id), o]))
  return lines.map((l) => {
    const o = l.bargainId ? byBargain.get(l.bargainId) : undefined
    const additionalInterest =
      o && o.additional_interest != null && o.additional_interest !== '' ? n(o.additional_interest) : undefined
    const interestDays =
      o && o.interest_days != null && o.interest_days !== '' ? n(o.interest_days) : undefined
    return { ...l, additionalInterest, interestDays }
  })
}

async function saveOrderBargainInterest(orderId: number, overrides: unknown): Promise<void> {
  const c = getClient()
  await c.execute({ sql: 'DELETE FROM order_bargain_interest WHERE order_id = ?', args: [orderId] })
  const list = Array.isArray(overrides) ? (overrides as BargainInterestOverride[]) : []
  for (const o of list) {
    const bargainId = n(o.bargain_id)
    const additionalInterest = o.additional_interest != null && o.additional_interest !== '' ? n(o.additional_interest) : 0
    const interestDays = o.interest_days != null && o.interest_days !== '' ? n(o.interest_days) : 0
    if (!bargainId || (!additionalInterest && !interestDays)) continue
    await c.execute({
      sql: 'INSERT INTO order_bargain_interest (order_id, bargain_id, additional_interest, interest_days) VALUES (?, ?, ?, ?)',
      args: [orderId, bargainId, additionalInterest, interestDays]
    })
  }
}

export async function listOrderBargainInterest(orderId: number): Promise<Row[]> {
  const res = await getClient().execute({
    sql: 'SELECT bargain_id, additional_interest, interest_days FROM order_bargain_interest WHERE order_id = ?',
    args: [orderId]
  })
  return toPlain(res)
}

// How a consignment / direct purchase is spread across bargains. The quantity is
// typed rather than taken tanker by tanker, so the split lives on the invoice.
export interface OrderBargainLine {
  bargain_id: number
  qty: number
}

// Merge repeated bargains, drop empties. Adding the same bargain twice simply
// means "put more quantity on it".
function toBargainLines(v: unknown): OrderBargainLine[] {
  const m = new Map<number, OrderBargainLine>()
  for (const l of Array.isArray(v) ? v : []) {
    const id = n((l as OrderBargainLine)?.bargain_id)
    const qty = n((l as OrderBargainLine)?.qty)
    if (!id || qty <= 0) continue
    const cur = m.get(id) || { bargain_id: id, qty: 0 }
    cur.qty += qty
    m.set(id, cur)
  }
  return Array.from(m.values())
}

// Check the lines against the invoice and each bargain, and return them priced.
async function priceBargainLines(
  lines: OrderBargainLine[],
  supplierId: number,
  productId: number,
  orderedQty: number,
  uom: string
): Promise<{ lines: { rate: number; qty: number; bargainId: number }[]; primaryBargainId: number }> {
  if (!lines.length) return { lines: [], primaryBargainId: 0 }
  const total = lines.reduce((sum, l) => sum + l.qty, 0)
  if (Math.abs(total - orderedQty) > 0.001) {
    throw new Error(
      `The bargain quantities add up to ${total.toFixed(3)} but the invoice is for ${orderedQty.toFixed(3)} ${uom}`
    )
  }
  const out: { rate: number; qty: number; bargainId: number }[] = []
  for (const l of lines) {
    const r = await getClient().execute({
      sql: 'SELECT id, bargain_no, supplier_id, oil_type_id, rate_per_uom FROM bargains WHERE id = ? LIMIT 1',
      args: [l.bargain_id]
    })
    if (!r.rows.length) throw new Error('One of the chosen bargains no longer exists')
    const b = toPlain(r)[0]
    if (!(await sameSupplierFamily(n(b.supplier_id), supplierId))) throw new Error(`Bargain ${b.bargain_no} belongs to a different supplier`)
    if (n(b.oil_type_id) !== productId) throw new Error(`Bargain ${b.bargain_no} is for a different product`)
    out.push({ rate: n(b.rate_per_uom), qty: l.qty, bargainId: l.bargain_id })
  }
  return { lines: out, primaryBargainId: lines[0].bargain_id }
}

async function saveOrderBargains(orderId: number, lines: OrderBargainLine[]): Promise<void> {
  const c = getClient()
  await c.execute({ sql: 'DELETE FROM order_bargains WHERE order_id = ?', args: [orderId] })
  for (const l of lines) {
    await c.execute({
      sql: 'INSERT INTO order_bargains (order_id, bargain_id, qty) VALUES (?, ?, ?)',
      args: [orderId, l.bargain_id, l.qty]
    })
  }
}

export async function listOrderBargains(orderId: number): Promise<Row[]> {
  const res = await getClient().execute({
    sql: `SELECT ob.id, ob.bargain_id, ob.qty, b.bargain_no, b.rate_per_uom, b.bargain_date
          FROM order_bargains ob LEFT JOIN bargains b ON b.id = ob.bargain_id
          WHERE ob.order_id = ? ORDER BY ob.id`,
    args: [orderId]
  })
  return toPlain(res)
}

// Consignment / direct draws across every bargain — the rows a bargain needs to
// show alongside its tankers, since these purchases carry no tanker of their own.
// The consignment / direct purchases that drew on a bargain. Bargains are
// general, and listBargains already counts every company's draw in the balance,
// so this drilldown has to be able to show every company's too — scoped to the
// active company it silently hid the other book's invoices while their quantity
// still sat in the register's Dispatch figure. companyIds narrows it; empty
// means all.
export async function listConsignmentDraws(companyIds?: number[]): Promise<Row[]> {
  const cos = (companyIds || []).map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0)
  const res = await getClient().execute({
    sql: `SELECT ob.bargain_id, ob.qty, o.id AS order_id, o.invoice_no, o.order_date, o.uom,
                 o.invoice_rate, o.adjusted_rate, o.taxable_value, o.ordered_qty,
                 o.company_id, co.name AS company_name,
                 s.name AS supplier_name, p.code AS oil_code, p.name AS oil_name,
                 (SELECT GROUP_CONCAT(cs.tanker_no, ', ') FROM consignment_stock cs
                   WHERE cs.order_id = o.id AND cs.tanker_no IS NOT NULL) AS tanker_nos
          FROM order_bargains ob
          JOIN orders o ON o.id = ob.order_id
          LEFT JOIN companies co ON co.id = o.company_id
          LEFT JOIN suppliers s ON s.id = o.supplier_id
          LEFT JOIN products p ON p.id = o.oil_type_id
          ${cos.length ? `WHERE o.company_id IN (${cos.join(',')})` : ''}
          ORDER BY o.order_date, o.id`,
    args: []
  })
  return toPlain(res)
}

export async function createOrder(v: Row): Promise<{ id: number }> {
  return withDbTransaction(async () => {
  await ensureOilType(n(v.oil_type_id))
  const supplier = await getSupplier(n(v.supplier_id))
  // No tanker movement: the goods are already at our site, so the invoice is
  // booked in one step (no transporter, straight to 'received'). Either an
  // explicit consignment draw or a supplier the master flags as direct.
  // Trading: bought and sold straight through, no bargain and no tanker — it
  // takes the same no-movement booking path as a consignment/direct purchase,
  // it just also never lands in stock (affects_stock, set below).
  const isTrading = !!v.is_trading
  const isConsignment = !!v.is_consignment || !!supplier?.skip_tanker_stages || isTrading
  // The company this purchase belongs to. It is chosen on the form, so a tanker
  // recorded under the wrong company can be billed into the right one — the
  // tankers move with the invoice (see assignTankers). A consignment lot pick
  // below must resolve against this SAME company, since a deposit and the
  // purchase drawing on it always belong to one company together.
  const bookInCompany = v.company_id ? n(v.company_id) : getActiveCompanyId()
  // One invoice number, one purchase. Checked before anything is written so a
  // refused booking leaves nothing half-made behind. Trading purchases come
  // through here too, which is why the rule lives at this level rather than in
  // the purchase form.
  await assertPurchaseInvoiceNoFree(v, bookInCompany)
  // Tankers picked from Log Consignment Stock, each with the bargain(s) it draws
  // against. The invoiced quantity is their sum, exactly as a tanker-based
  // invoice adds up its loaded qty. Validated up front so a bad pick never
  // leaves a half-written invoice behind.
  // THE TYPED QUANTITY LEADS; THE TICKED PARCELS SAY WHERE IT STARTS.
  //
  // This used to read v.ordered_qty = lotAlloc.total, which made the parcels
  // the amount: type 47, tick a 40.444 parcel, and 47 was replaced without a
  // word. Now the plan takes 47 out of the ticked parcels first and off the
  // oldest free ones for the rest, splitting the last parcel it reaches into
  // the part drawn and the part left. See planConsignmentDraw.
  const picks = toLotPicks(v.consignment_lot_ids)
  let drawPlan: DrawPlan | null = null
  let lotAlloc: LotAllocation = { total: 0, lines: [], primaryBargainId: 0 }
  if (picks.length) {
    drawPlan = await planConsignmentDraw(
      picks,
      n(v.supplier_id),
      n(v.oil_type_id),
      n(v.ordered_qty),
      0,
      bookInCompany,
      n(v.bargain_id)
    )
    lotAlloc = drawPlan
    v.ordered_qty = drawPlan.total
    // The invoice's own bargain_id is the first tanker's — the split lives on
    // the tankers, as it does for loaded ones.
    if (drawPlan.primaryBargainId) v.bargain_id = drawPlan.primaryBargainId
  }
  // Typed-quantity route: the user enters how much is being invoiced and splits
  // it across bargains by hand.
  //
  // Ticking parcels no longer throws this away. It used to, because the parcels
  // decided the quantity and their own bargains decided the split; now the
  // quantity is the user's, so the split they typed against it is theirs too —
  // as long as it still adds up to the invoice, which is the only thing that
  // ever made it unusable.
  const typedBgLines = toBargainLines(v.bargain_lines)
  const typedBgTotal = typedBgLines.reduce((t, l) => t + n(l.qty), 0)
  const obLines =
    !picks.length || (typedBgLines.length && Math.abs(typedBgTotal - n(v.ordered_qty)) <= 0.001)
      ? typedBgLines
      : []
  let obPriced: { lines: { rate: number; qty: number }[]; primaryBargainId: number } = { lines: [], primaryBargainId: 0 }
  if (obLines.length) {
    obPriced = await priceBargainLines(
      obLines,
      n(v.supplier_id),
      n(v.oil_type_id),
      n(v.ordered_qty),
      String(v.uom || 'MT')
    )
    if (obPriced.primaryBargainId) v.bargain_id = obPriced.primaryBargainId
  }
  if (isConsignment) {
    if (n(v.ordered_qty) <= 0) throw new Error('Enter the quantity to invoice')
    // Whenever the party actually holds stock with us, the invoice can never
    // draw more than its balance — whether the tankers were named or the
    // quantity typed. A plain direct-purchase supplier holds nothing, so it is
    // unrestricted. A Trading purchase never draws on consigned stock at all —
    // it is a separate pass-through deal, not a draw against what that
    // supplier has deposited with us. The balance is checked in the SAME
    // company the invoice is being booked into — a consignment deposit and its
    // purchase always belong to one company together.
    const deposited = isTrading ? 0 : await consignmentDeposited(n(v.supplier_id), n(v.oil_type_id), bookInCompany)
    if (deposited > 0) {
      const avail = await consignmentAvailable(n(v.supplier_id), n(v.oil_type_id), bookInCompany)
      if (n(v.ordered_qty) > avail + 1e-6) {
        throw new Error(`Only ${avail.toFixed(3)} of consigned stock is available for this supplier and product`)
      }
    }
  }
  // The slab of the company the purchase is booked IN — not the desk's open one
  // (an inter-company purchase is raised from the selling company's screen).
  const prior = await supplierFyTaxable(n(v.supplier_id), String(v.order_date), 0, bookInCompany)
  const roundOff = n(v.round_off)
  // Consignment tankers bring their own per-bargain split; otherwise the split
  // comes from the loaded tankers on the invoice.
  const bargainLines = obPriced.lines.length
    ? obPriced.lines
    : lotAlloc.lines.length
      ? lotAlloc.lines.map((l) => ({ rate: l.rate, qty: l.qty, bargainId: l.bargain_id }))
      : await bargainLinesForTankers(v.tanker_ids, { qtys: v.tanker_qtys })
  const pricedLines = applyBargainInterestOverrides(bargainLines, v.bargain_interest)
  const m = computeMoney({
    orderedQty: n(v.ordered_qty),
    invoiceRate: n(v.invoice_rate),
    bargainRate: n(v.bargain_rate),
    gstPct: n(v.gst_pct),
    tdsPct: supplier?.tds_above_only ? 0 : n(v.tds_pct),
    // per-invoice interest choice from the form wins; fall back to the supplier
    addsInterest: v.charge_interest !== undefined ? !!v.charge_interest : !!supplier?.adds_interest,
    interestPct:
      v.interest_pct !== undefined && v.interest_pct !== '' ? n(v.interest_pct) : n(supplier?.interest_pct),
    interestDays:
      v.interest_days !== undefined && v.interest_days !== '' ? n(v.interest_days) : n(supplier?.interest_days),
    additionalInterest: n(v.additional_interest),
    rateRoundOff: rateRoundOff(v),
    tdsThreshold: n(supplier?.tds_threshold),
    tdsPctAbove: n(v.tds_pct),
    tdsPrior: prior,
    tdsManual: tdsManualOf(v),
    roundOff,
    lines: pricedLines
  })
  const res = await getClient().execute({
    sql: `INSERT INTO orders
      (company_id, invoice_no, order_date, bargain_id, supplier_id, oil_type_id, bargain_type, ordered_qty, uom,
       bargain_rate, invoice_rate, interest_pct, interest_days, additional_interest, adjusted_rate, taxable_value,
       gst_pct, gst_type, gst_amount, tds_pct, tds_amount, round_off, round_off_manual, net_amount,
       final_taxable_value, final_gst_amount, final_tds_amount, final_net_amount,
       tanker_no, transporter_id, allowed_shortage_pct, is_registered_transporter, posting, financed_by_party,
       payment_cleared_date, remarks, freight_paid_to_supplier, is_consignment, received_qty, received_date, status,
       is_trading, affects_stock, rate_round_off)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      bookInCompany,
      v.invoice_no,
      v.order_date,
      v.bargain_id ? n(v.bargain_id) : null,
      n(v.supplier_id),
      n(v.oil_type_id),
      v.bargain_type || 'EX',
      n(v.ordered_qty),
      v.uom || 'MT',
      n(v.bargain_rate),
      n(v.invoice_rate),
      m.interest_pct,
      m.interest_days,
      n(v.additional_interest),
      m.adjusted_rate,
      m.taxable_value,
      n(v.gst_pct),
      v.gst_type || 'CGST_SGST',
      m.gst_amount,
      n(v.tds_pct),
      m.tds_amount,
      roundOff,
      v.round_off_manual ? 1 : 0,
      m.net_amount,
      m.final_taxable_value,
      m.final_gst_amount,
      m.final_tds_amount,
      m.final_net_amount,
      v.tanker_no || null,
      v.transporter_id ? n(v.transporter_id) : null,
      v.allowed_shortage_pct != null && v.allowed_shortage_pct !== '' ? Number(v.allowed_shortage_pct) : null,
      v.is_registered_transporter ? 1 : 0,
      1,
      v.financed_by_party ? 1 : 0,
      v.payment_date || v.order_date,
      v.remarks ? String(v.remarks).trim() : null,
      v.freight_paid_to_supplier ? 1 : 0,
      isConsignment ? 1 : 0,
      // consignment goods are already at site → received on booking
      isConsignment ? n(v.ordered_qty) : null,
      isConsignment ? v.order_date : null,
      isConsignment ? 'received' : 'loaded',
      isTrading ? 1 : 0,
      isTrading ? 0 : 1,
      rateRoundOff(v)
    ]
  })
  const id = Number(res.lastInsertRowid)
  if (tdsManualOf(v) != null) await getClient().execute({ sql: 'UPDATE orders SET tds_manual = ? WHERE id = ?', args: [tdsManualOf(v), id] })
  // The supplier's GST No. this bill was made under, when it has several.
  if (v.party_gstin) await getClient().execute({ sql: 'UPDATE orders SET party_gstin = ? WHERE id = ?', args: [String(v.party_gstin).trim().toUpperCase(), id] })
  // The tanker LR(s) this invoice covers.
  if (v.lr_no !== undefined) await getClient().execute({ sql: 'UPDATE orders SET lr_no = ? WHERE id = ?', args: [String(v.lr_no || '').trim() || null, id] })
  // The bill this row is one line of, when it is one of several. Written here
  // rather than in the INSERT above because two callers in the whole app set
  // it, and the column list of the one function that books every purchase
  // there is should not grow for them.
  const billGroup = String(v.bill_group || '').trim()
  if (billGroup) {
    await getClient().execute({
      sql: 'UPDATE orders SET bill_group = ? WHERE id = ?',
      args: [billGroup, id]
    })
  }
  if (isConsignment) {
    if (drawPlan) {
      await applyConsignmentDraw(id, drawPlan, bookInCompany)
      // Mirror the split onto the invoice, which is what the register reads.
      await saveOrderBargains(
        id,
        obLines.length ? obLines : drawPlan.lines.map((l) => ({ bargain_id: l.bargain_id, qty: l.qty }))
      )
    } else {
      await saveOrderBargains(
        id,
        obLines.length ? obLines : v.bargain_id ? [{ bargain_id: n(v.bargain_id), qty: n(v.ordered_qty) }] : []
      )
      await autoAssignConsignmentLots(id, n(v.supplier_id), n(v.oil_type_id), n(v.ordered_qty), n(v.bargain_id), bookInCompany)
    }
  } else {
    await assignTankers(id, v.tanker_ids, n(v.bargain_id), n(v.transporter_id), bookInCompany, billSiblings(v), v.tanker_qtys)
    await applySupplierFreight(id, v)
  }
  await saveOrderBargainInterest(id, v.bargain_interest)
  await setSupplierPayable(id, n(v.supplier_id), m.net_amount, String(v.order_date))
  await postOrderJournal(id, v, m, supplier, roundOff)
  // Raised. Kept as an event in its own right so the history starts where the
  // invoice does, rather than at whatever was edited first.
  await recordChanges('orders', id, String(v.invoice_no || ''), null, null, ORDER_FIELDS, 'raised')
  // Its tankers' open shortage lines go to this invoice's adjusted rate.
  await repriceOpenShortage(id)
  return { id }
  })
}

// When freight is billed by the supplier (invoice rate > bargain rate), keep
// the per-ton difference as freight DATA on the invoice's tankers — purely for
// maintenance; no transporter ledger is ever posted for such invoices.
async function applySupplierFreight(orderId: number, v: Row): Promise<void> {
  if (!v.freight_paid_to_supplier) return
  const diff = n(v.invoice_rate) - n(v.bargain_rate)
  if (diff <= 0) return
  await getClient().execute({
    sql: 'UPDATE purchase_tankers SET transport_rate_per_ton = ? WHERE order_id = ?',
    args: [diff, orderId]
  })
}

// True when the order's freight sits inside the supplier invoice — then the
// transporter ledger must stay untouched for its tankers.
async function freightPaidToSupplier(orderId: number): Promise<boolean> {
  const res = await getClient().execute({
    sql: 'SELECT freight_paid_to_supplier FROM orders WHERE id = ?',
    args: [orderId]
  })
  return n(res.rows[0]?.freight_paid_to_supplier) === 1
}

// Tally double entry for a purchase: Dr {OIL} PUR A/C + Dr GST INPUT (+ Round off),
// Cr TDS PAYABLE + Cr Supplier.
async function postOrderJournal(
  orderId: number,
  v: Row,
  m: MoneyResult,
  supplier: Row | null,
  roundOff = 0
): Promise<void> {
  const oil = await getClient().execute({
    sql: 'SELECT code, name FROM products WHERE id = ?',
    args: [n(v.oil_type_id)]
  })
  const oilCode = String(oil.rows[0]?.code || oil.rows[0]?.name || 'OIL').toUpperCase()
  // Into the purchase's OWN company's books — not whichever company the desk
  // has open. An inter-company purchase is raised from the seller's books, and
  // without this its voucher was filed there.
  const own = await getClient().execute({ sql: 'SELECT company_id FROM orders WHERE id = ?', args: [orderId] })
  await postPurchaseJournal({
    orderId,
    companyId: n(own.rows[0]?.company_id) || undefined,
    date: String(v.order_date),
    invoiceNo: String(v.invoice_no || ''),
    oilCode,
    supplierName: String(supplier?.name || 'SUPPLIER'),
    taxable: m.taxable_value,
    gst: m.gst_amount,
    tds: m.tds_amount,
    net: m.net_amount,
    roundOff,
    interest: m.interest_per_unit * n(v.ordered_qty),
    gstPct: n(v.gst_pct),
    gstType: v.gst_type
  }).catch((e) => console.error('[journal] purchase post failed:', (e as Error).message))
}

/**
 * ONE SUPPLIER INVOICE COVERING TANKERS OF SEVERAL PRODUCTS.
 * ---------------------------------------------------------------------------
 * A purchase ROW carries one product, because everything hanging off it —
 * the bargain it draws on, its rate, its GST, its lab readings — is per
 * product. A supplier's INVOICE is under no such obligation: one bill can
 * cover a tanker of CPO and a tanker of RPS, and until now the desk had to
 * split it into two invoices and invent a second number for a document that
 * only ever had one.
 *
 * So the bill is written as one row per product, all carrying the real
 * number and a shared bill_group. Nothing here re-implements booking a
 * purchase: each line goes through createOrder exactly as a single-product
 * invoice does, so the bargain draw, the interest, the freight, the tankers,
 * the journal entry and the stock movement are the same code on the same
 * path. The only new thing is that several of them share a number, which the
 * duplicate rule now allows for rows of one group.
 */

let billSeq = 0
function newBillGroup(): string {
  billSeq += 1
  return `PB-${Date.now().toString(36)}-${billSeq}`
}

/** The lines of one bill, as the form sends them. */
function toBillItems(v: Row): Row[] {
  const items: Row[] = Array.isArray(v.items) ? v.items : []
  if (!items.length) throw new Error('Add at least one product to the invoice')
  const seen = new Set<number>()
  for (const it of items) {
    const pid = n(it.oil_type_id)
    if (!pid) throw new Error('Every line needs a product')
    // One row per product is what makes an edit able to find its way back to
    // the line it is changing. Two lines of the same product on one bill would
    // also mean two draws on one bargain, which is a bargain line, not a
    // second invoice line.
    if (seen.has(pid)) throw new Error('The same product is on this invoice twice — put its tankers on one line')
    seen.add(pid)
    const ids = Array.isArray(it.tanker_ids) ? it.tanker_ids.map(Number).filter((x) => x > 0) : []
    if (!ids.length) throw new Error('Every line needs at least one loaded tanker')
  }
  return items
}

/** The header fields every line of a bill inherits, merged onto one line. */
function billLine(header: Row, item: Row, group: string, first: boolean): Row {
  return {
    ...header,
    ...item,
    bill_group: group,
    tanker_ids: item.tanker_ids,
    // Invoice-level money rides on the FIRST line only, exactly as a sales
    // invoice carries its round off. Charged twice it would be charged once
    // per product.
    round_off: first ? header.round_off : 0,
    round_off_manual: first ? header.round_off_manual : 0,
    items: undefined
  }
}

/**
 * Raise one purchase invoice covering several products.
 *
 * Unwinds what it made if a line is refused, for the reason a sales invoice
 * does: a bill the desk was told had not saved must not be half in the books.
 */
export async function createTankerInvoice(v: Row): Promise<{ group: string; ids: number[] }> {
  return withDbTransaction(async () => {
  const items = toBillItems(v)
  const group = newBillGroup()
  const ids: number[] = []
  try {
    for (let i = 0; i < items.length; i++) {
      const res = await createOrder(billLine(v, items[i], group, i === 0))
      ids.push(n(res?.id))
    }
  } catch (e) {
    for (const id of ids.reverse()) {
      await deleteOrder(id).catch((x) =>
        console.error('[orders] could not unwind line', id, 'of a refused invoice:', (x as Error).message)
      )
    }
    throw e
  }
  return { group, ids }
  })
}

/**
 * Edit one — add a product, drop one, change what is on any of them.
 *
 * Matched to the rows already standing BY PRODUCT and changed in place, rather
 * than deleting every line and writing them again the way the sales invoice
 * does. The two look identical from the form and are not at all alike in the
 * books: a purchase row carries its tankers, its journal entry, its bargain
 * draw, its lab readings and any LC it is pledged against. Rebuilding hands
 * every one of those to a new row id for products that did not change, and a
 * failure halfway through leaves the invoice deleted and not re-written.
 *
 * So: a product still on the bill is UPDATED, one taken off is deleted, one
 * added is created. A line that did not change is not touched at all.
 */
export async function updateTankerInvoice(group: string, v: Row): Promise<{ group: string; ids: number[] }> {
  return withDbTransaction(async () => {
  const items = toBillItems(v)
  const g = String(group || '').trim()
  if (!g) throw new Error('This invoice has no bill reference to edit')
  const existing = toPlain(
    await getClient().execute({
      sql: 'SELECT id, oil_type_id, invoice_no FROM orders WHERE bill_group = ? ORDER BY id',
      args: [g]
    })
  )
  if (!existing.length) throw new Error('That invoice is no longer in the books')

  // The number this bill already holds is its own, whatever the rule would say
  // about a stranger holding it — and every line of it holds the same one, so
  // one look answers for all of them.
  const held = existing.map((r) => n(r.id))
  const byProduct = new Map<number, Row>()
  for (const r of existing) byProduct.set(n(r.oil_type_id), r)

  const ids: number[] = []
  for (let i = 0; i < items.length; i++) {
    const line = billLine(v, items[i], g, i === 0)
    // Every row of this bill is excluded from the duplicate-number search: the
    // number belongs to this bill however its lines are rearranged. The same
    // list lets a lorry move between the bill's own lines without reading as
    // one already billed elsewhere.
    line.invoice_dup_exclude_ids = held
    line.bill_sibling_ids = held
    const standing = byProduct.get(n(items[i].oil_type_id))
    if (standing) {
      await updateOrder(n(standing.id), line)
      ids.push(n(standing.id))
      byProduct.delete(n(items[i].oil_type_id))
    } else {
      const res = await createOrder(line)
      ids.push(n(res?.id))
    }
  }
  // Whatever is left was taken off the bill.
  for (const gone of byProduct.values()) await deleteOrder(n(gone.id))
  return { group: g, ids }
  })
}

export async function updateOrder(id: number, v: Row): Promise<{ id: number }> {
  return withDbTransaction(async () => {
  await ensureOilType(n(v.oil_type_id))
  const supplier = await getSupplier(n(v.supplier_id))
  const cur = await getClient().execute({
    sql: 'SELECT is_consignment, company_id FROM orders WHERE id = ? LIMIT 1',
    args: [id]
  })
  const wasConsignment = !!cur.rows[0]?.is_consignment
  // The whole row as it stands, so the save can say what it moved. Taken
  // before anything is written and never allowed to fail the save.
  const beforeRow = await getClient()
    .execute({ sql: 'SELECT * FROM orders WHERE id = ? LIMIT 1', args: [id] })
    .then((r) => (r.rows.length ? (toPlain(r)[0] as Row) : null))
    .catch(() => null)
  // Against the company the purchase is actually booked in, not the one on
  // screen — a register can be open in one book while the invoice lives in the
  // other, and the number must be unique where it is filed.
  await assertPurchaseInvoiceNoFree(v, n(cur.rows[0]?.company_id) || getActiveCompanyId(), id)
  // The book this purchase is FILED in, not the one on screen. A register can
  // be open in one company while the invoice lives in the other, and its
  // parcels only exist in the latter — resolving them against the active
  // company found none of them, and re-picked nothing.
  const lotCompany = n(cur.rows[0]?.company_id) || getActiveCompanyId()
  // Put back what this invoice was holding BEFORE working out what it now
  // takes: a part-withdrawal it made is merged back into its parcel by the
  // release, and a plan drawn up before that would be reading parcel sizes
  // that are about to change under it.
  const home = wasConsignment ? await releaseConsignmentLots(id) : new Map<number, number>()
  // The form names the slices this invoice held, and the release has just merged
  // those back into their parcels, so follow each to where it went. Whole lots
  // first, then the part-used one, then new ticks: an unchanged save draws the
  // same amounts again.
  const rank = (lot: number): number => (!home.has(lot) ? 2 : home.get(lot) === lot ? 0 : 1)
  const picks = toLotPicks(v.consignment_lot_ids)
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((x) => ({ ...x, id: home.get(x.id) ?? x.id }))
    .filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i)
  // Re-picked tankers redefine where the quantity comes from — checked before
  // any write, and the quantity itself stays the one that was typed.
  let drawPlan: DrawPlan | null = null
  let lotAlloc: LotAllocation = { total: 0, lines: [], primaryBargainId: 0 }
  if (wasConsignment && picks.length) {
    drawPlan = await planConsignmentDraw(
      picks,
      n(v.supplier_id),
      n(v.oil_type_id),
      n(v.ordered_qty),
      id,
      lotCompany,
      n(v.bargain_id)
    )
    lotAlloc = drawPlan
    v.ordered_qty = drawPlan.total
    if (drawPlan.primaryBargainId) v.bargain_id = drawPlan.primaryBargainId
  }
  const typedBgLinesU = wasConsignment ? toBargainLines(v.bargain_lines) : []
  const typedBgTotalU = typedBgLinesU.reduce((t, l) => t + n(l.qty), 0)
  const obLines =
    wasConsignment &&
    (!picks.length || (typedBgLinesU.length && Math.abs(typedBgTotalU - n(v.ordered_qty)) <= 0.001))
      ? typedBgLinesU
      : []
  let obPriced: { lines: { rate: number; qty: number; bargainId: number }[]; primaryBargainId: number } = {
    lines: [],
    primaryBargainId: 0
  }
  if (obLines.length) {
    obPriced = await priceBargainLines(
      obLines,
      n(v.supplier_id),
      n(v.oil_type_id),
      n(v.ordered_qty),
      String(v.uom || 'MT')
    )
    if (obPriced.primaryBargainId) v.bargain_id = obPriced.primaryBargainId
  }
  const prior = await supplierFyTaxable(n(v.supplier_id), String(v.order_date), id, lotCompany)
  const roundOff = n(v.round_off)
  const bargainLines = obPriced.lines.length
    ? obPriced.lines
    : lotAlloc.lines.length
      ? lotAlloc.lines.map((l) => ({ rate: l.rate, qty: l.qty, bargainId: l.bargain_id }))
      : await bargainLinesForTankers(v.tanker_ids, { qtys: v.tanker_qtys, orderId: id })
  const pricedLines = applyBargainInterestOverrides(bargainLines, v.bargain_interest)
  const m = computeMoney({
    orderedQty: n(v.ordered_qty),
    invoiceRate: n(v.invoice_rate),
    bargainRate: n(v.bargain_rate),
    gstPct: n(v.gst_pct),
    tdsPct: supplier?.tds_above_only ? 0 : n(v.tds_pct),
    // per-invoice interest choice from the form wins; fall back to the supplier
    addsInterest: v.charge_interest !== undefined ? !!v.charge_interest : !!supplier?.adds_interest,
    interestPct:
      v.interest_pct !== undefined && v.interest_pct !== '' ? n(v.interest_pct) : n(supplier?.interest_pct),
    interestDays:
      v.interest_days !== undefined && v.interest_days !== '' ? n(v.interest_days) : n(supplier?.interest_days),
    additionalInterest: n(v.additional_interest),
    rateRoundOff: rateRoundOff(v),
    tdsThreshold: n(supplier?.tds_threshold),
    tdsPctAbove: n(v.tds_pct),
    tdsPrior: prior,
    // Only a form that carries the field changes it (the phone does not).
    tdsManual: 'tds_manual' in v ? tdsManualOf(v) : tdsManualOf(beforeRow),
    roundOff,
    lines: pricedLines
  })
  await saveOrderBargainInterest(id, v.bargain_interest)
  if ('tds_manual' in v) await getClient().execute({ sql: 'UPDATE orders SET tds_manual = ? WHERE id = ?', args: [tdsManualOf(v), id] })
  await getClient().execute({
    sql: `UPDATE orders SET
      invoice_no = ?, order_date = ?, bargain_id = ?, supplier_id = ?, oil_type_id = ?, bargain_type = ?,
      ordered_qty = ?, uom = ?, bargain_rate = ?, invoice_rate = ?, interest_pct = ?, interest_days = ?, additional_interest = ?,
      adjusted_rate = ?, taxable_value = ?, gst_pct = ?, gst_type = ?, gst_amount = ?, tds_pct = ?, tds_amount = ?, round_off = ?, round_off_manual = ?, net_amount = ?,
      final_taxable_value = ?, final_gst_amount = ?, final_tds_amount = ?, final_net_amount = ?,
      tanker_no = ?, transporter_id = ?, allowed_shortage_pct = ?, is_registered_transporter = ?, posting = 1, financed_by_party = ?,
      payment_cleared_date = ?, remarks = ?, freight_paid_to_supplier = ?, rate_round_off = ?
      WHERE id = ?`,
    args: [
      v.invoice_no,
      v.order_date,
      v.bargain_id ? n(v.bargain_id) : null,
      n(v.supplier_id),
      n(v.oil_type_id),
      v.bargain_type || 'EX',
      n(v.ordered_qty),
      v.uom || 'MT',
      n(v.bargain_rate),
      n(v.invoice_rate),
      m.interest_pct,
      m.interest_days,
      n(v.additional_interest),
      m.adjusted_rate,
      m.taxable_value,
      n(v.gst_pct),
      v.gst_type || 'CGST_SGST',
      m.gst_amount,
      n(v.tds_pct),
      m.tds_amount,
      roundOff,
      v.round_off_manual ? 1 : 0,
      m.net_amount,
      m.final_taxable_value,
      m.final_gst_amount,
      m.final_tds_amount,
      m.final_net_amount,
      v.tanker_no || null,
      v.transporter_id ? n(v.transporter_id) : null,
      v.allowed_shortage_pct != null && v.allowed_shortage_pct !== '' ? Number(v.allowed_shortage_pct) : null,
      v.is_registered_transporter ? 1 : 0,
      v.financed_by_party ? 1 : 0,
      v.payment_date || v.order_date,
      v.remarks ? String(v.remarks).trim() : null,
      v.freight_paid_to_supplier ? 1 : 0,
      rateRoundOff(v),
      id
    ]
  })
  // Only a form that carries the GST No. changes it (the phone does not).
  if ('party_gstin' in v) {
    await getClient().execute({ sql: 'UPDATE orders SET party_gstin = ? WHERE id = ?', args: [v.party_gstin ? String(v.party_gstin).trim().toUpperCase() : null, id] })
  }
  // The tanker LR(s) this invoice covers (the phone does not send it).
  if ('lr_no' in v) await getClient().execute({ sql: 'UPDATE orders SET lr_no = ? WHERE id = ?', args: [String(v.lr_no || '').trim() || null, id] })
  // A direct/consignment invoice has no tankers of its own; keep the received
  // qty locked to the invoiced qty instead of walking the movement stages, and
  // re-assert status='received' — createOrder sets this at booking time, but
  // an edit never touched it, so a row that somehow drifted to 'loaded'
  // (or was created before this invariant existed) would stay stuck there,
  // silently excluded from stock, forever.
  if (wasConsignment) {
    await getClient().execute({
      sql: "UPDATE orders SET received_qty = ?, status = 'received' WHERE id = ?",
      args: [n(v.ordered_qty), id]
    })
    // Re-pick the consignment tankers this invoice draws, and re-state how the
    // quantity is spread across bargains. The release already happened above,
    // before the plan was drawn up against the parcels it restored.
    if (drawPlan) {
      await applyConsignmentDraw(id, drawPlan, lotCompany)
      await saveOrderBargains(
        id,
        obLines.length ? obLines : drawPlan.lines.map((l) => ({ bargain_id: l.bargain_id, qty: l.qty }))
      )
    } else {
      await saveOrderBargains(
        id,
        obLines.length ? obLines : v.bargain_id ? [{ bargain_id: n(v.bargain_id), qty: n(v.ordered_qty) }] : []
      )
      await autoAssignConsignmentLots(
        id,
        n(v.supplier_id),
        n(v.oil_type_id),
        n(v.ordered_qty),
        n(v.bargain_id),
        lotCompany
      )
    }
  } else {
    await unlinkOrderTankers(id)
    const moveTo = v.company_id ? n(v.company_id) : 0
    if (moveTo) {
      await getClient().execute({ sql: 'UPDATE orders SET company_id = ? WHERE id = ?', args: [moveTo, id] })
    }
    await assignTankers(id, v.tanker_ids, n(v.bargain_id), n(v.transporter_id), moveTo, billSiblings(v), v.tanker_qtys)
    await applySupplierFreight(id, v)
  }
  await setSupplierPayable(id, n(v.supplier_id), m.net_amount, String(v.order_date))
  await postOrderJournal(id, v, m, supplier, roundOff)
  const afterRow = await getClient()
    .execute({ sql: 'SELECT * FROM orders WHERE id = ? LIMIT 1', args: [id] })
    .then((r) => (r.rows.length ? (toPlain(r)[0] as Row) : null))
    .catch(() => null)
  await recordChanges('orders', id, String(v.invoice_no || beforeRow?.invoice_no || ''), beforeRow, afterRow, ORDER_FIELDS)
  await repriceOpenShortage(id)
  return { id }
  })
}

// A few things point at a purchase that deleteOrder itself doesn't own —
// unlike the ledger rows/tankers/consignment lots below (which the delete is
// allowed to unwind), these represent a decision made elsewhere (an LC
// naming this invoice, a bill already issued against it, a trading deal
// built from it) that would otherwise surface as a raw FOREIGN KEY error
// instead of telling the user what to undo first.
async function assertOrderNotInUse(id: number): Promise<void> {
  const c = getClient()
  const lc = await c.execute({
    sql: `SELECT l.lc_no FROM lc_linked_orders lo JOIN letters_of_credit l ON l.id = lo.lc_id WHERE lo.order_id = ? LIMIT 1`,
    args: [id]
  })
  if (lc.rows.length) {
    throw new Error(
      `This purchase is linked to LC ${lc.rows[0].lc_no} — edit that LC and untick this invoice before deleting it.`
    )
  }
  const issuance = await c.execute({
    sql: `SELECT l.lc_no FROM lc_issuances i JOIN letters_of_credit l ON l.id = i.lc_id WHERE i.order_id = ? LIMIT 1`,
    args: [id]
  })
  if (issuance.rows.length) {
    throw new Error(
      `A bill has already been issued against this purchase under LC ${issuance.rows[0].lc_no} — that bill has to be removed first.`
    )
  }
  const deal = await c.execute({
    sql: `SELECT DISTINCT d.id, d.deal_date FROM trading_deals d
          LEFT JOIN trading_deal_orders x ON x.deal_id = d.id
          WHERE d.order_id = ? OR x.order_id = ? LIMIT 1`,
    args: [id, id]
  })
  if (deal.rows.length) {
    throw new Error(
      `This purchase is part of a Trading deal dated ${String(deal.rows[0].deal_date).slice(0, 10)} — remove it from that deal on the Trading page first.`
    )
  }
}

/**
 * Bring chosen invoices onto a bargain's new rate, and re-post them.
 *
 * Correcting a bargain rate leaves every invoice already raised on it holding
 * the rate it was billed at — deliberately, because a rate is money and an
 * invoice must not re-price itself because a master changed. But often the
 * correction IS meant to reach them: a rate typed wrong on the day, found a
 * week later. Doing that one invoice at a time, through the form, is how a
 * page gets missed.
 *
 * So the invoices are named and the person picks. Re-rating is not a field
 * update: the line rate decides the taxable value, which decides GST, which
 * decides TDS and the net, and the supplier ledger and the journal are posted
 * from those. All of it is recomputed from the invoice's OWN stored terms —
 * its GST rate, its TDS, its interest, its round off — so nothing changes
 * except what the rate implies.
 *
 * Each invoice is done in full or not at all, and one that fails is reported
 * rather than aborting the rest: a bulk action that stops halfway leaves the
 * book in a state nobody chose.
 */
export async function rerateInvoicesForBargain(
  bargainId: number,
  rate: number,
  orderIds: number[]
): Promise<{ updated: Row[]; failed: Row[] }> {
  const bid = n(bargainId)
  const newRate = Number(rate)
  if (!bid) throw new Error('Which bargain?')
  if (!Number.isFinite(newRate) || newRate <= 0) throw new Error('Enter a rate greater than zero')
  const ids = (Array.isArray(orderIds) ? orderIds : []).map((x) => n(x)).filter((x) => x > 0)
  if (!ids.length) throw new Error('Pick at least one invoice to bring onto the new rate')

  const c = getClient()
  const updated: Row[] = []
  const failed: Row[] = []

  for (const id of ids) {
    try {
      const cur = await c.execute({ sql: 'SELECT * FROM orders WHERE id = ? LIMIT 1', args: [id] })
      if (!cur.rows.length) {
        failed.push({ id, invoice_no: '', reason: 'That invoice no longer exists' })
        continue
      }
      const o = toPlain(cur)[0]
      const before = { net: n(o.net_amount), taxable: n(o.taxable_value) }

      // 1. The rate, where it lives — on the tanker lines this bargain supplied.
      await c.execute({
        sql: 'UPDATE purchase_tankers SET bargain_rate = ? WHERE order_id = ? AND bargain_id = ?',
        args: [newRate, id, bid]
      })
      await c.execute({
        sql: 'UPDATE purchase_tankers SET extra_bargain_rate = ? WHERE order_id = ? AND extra_bargain_id = ?',
        args: [newRate, id, bid]
      })

      // 2. The money, from the invoice's own terms and its newly-rated lines.
      await ensureTankerInvoices()
      const tankerIds = toPlain(
        await c.execute({ sql: `SELECT tanker_id AS id FROM ${ALLOC} a WHERE a.order_id = ?`, args: [id] })
      ).map((t) => n(t.id))
      if (!tankerIds.length) {
        failed.push({
          id,
          invoice_no: String(o.invoice_no || ''),
          reason: 'No tankers on this invoice — open it and save it instead'
        })
        continue
      }
      const supplier = await getSupplier(n(o.supplier_id))
      const prior = await supplierFyTaxable(n(o.supplier_id), String(o.order_date), id, n(o.company_id) || undefined)
      const lines = applyBargainInterestOverrides(
        await bargainLinesForTankers(tankerIds, { orderId: id }),
        await listOrderBargainInterest(id)
      )
      const blended = lines.reduce((t, l) => t + l.qty, 0) > 0
        ? Math.round((lines.reduce((t, l) => t + l.rate * l.qty, 0) / lines.reduce((t, l) => t + l.qty, 0)) * 100) / 100
        : newRate
      // The invoice rate follows the blend, carrying across whatever premium
      // it already had — a genuine freight-in-rate survives, and an invoice
      // with none does not acquire one.
      const oldPremium = Math.round((n(o.invoice_rate) - n(o.bargain_rate)) * 100) / 100
      const premium = Math.abs(oldPremium) < 0.01 ? 0 : oldPremium
      const invoiceRate = Math.round((blended + premium) * 100) / 100
      const m = computeMoney({
        orderedQty: n(o.ordered_qty),
        invoiceRate,
        bargainRate: blended,
        gstPct: n(o.gst_pct),
        tdsPct: supplier?.tds_above_only ? 0 : n(o.tds_pct),
        addsInterest: n(o.interest_pct) > 0,
        interestPct: n(o.interest_pct),
        interestDays: n(o.interest_days),
        additionalInterest: n(o.additional_interest),
        rateRoundOff: o.rate_round_off == null ? null : n(o.rate_round_off),
        tdsThreshold: n(supplier?.tds_threshold),
        tdsPctAbove: n(o.tds_pct),
        tdsPrior: prior,
        tdsManual: tdsManualOf(o),
        roundOff: n(o.round_off),
        lines
      })

      await c.execute({
        sql: `UPDATE orders SET bargain_rate = ?, invoice_rate = ?, adjusted_rate = ?, taxable_value = ?,
                gst_amount = ?, tds_amount = ?, net_amount = ?,
                final_taxable_value = ?, final_gst_amount = ?, final_tds_amount = ?, final_net_amount = ?
              WHERE id = ?`,
        args: [
          blended,
          invoiceRate,
          m.adjusted_rate,
          m.taxable_value,
          m.gst_amount,
          m.tds_amount,
          m.net_amount,
          m.final_taxable_value,
          m.final_gst_amount,
          m.final_tds_amount,
          m.final_net_amount,
          id
        ]
      })

      // 3. The ledger and the journal, from the figures just written.
      const v: Row = { ...o, bargain_rate: blended, invoice_rate: invoiceRate }
      await setSupplierPayable(id, n(o.supplier_id), m.net_amount, String(o.order_date))
      await postOrderJournal(id, v, m, supplier, n(o.round_off))

      // 4. And it goes in the invoice's own history, like any other change.
      await recordChanges(
        'orders',
        id,
        String(o.invoice_no || ''),
        o,
        { ...o, bargain_rate: blended, invoice_rate: invoiceRate, taxable_value: m.taxable_value, net_amount: m.net_amount },
        ORDER_FIELDS
      )

      updated.push({
        id,
        invoice_no: String(o.invoice_no || ''),
        rate: blended,
        taxable_before: before.taxable,
        taxable_after: m.taxable_value,
        net_before: before.net,
        net_after: m.net_amount
      })
    } catch (e) {
      failed.push({ id, invoice_no: '', reason: (e as Error).message })
    }
  }
  return { updated, failed }
}

// A TANKER SPLIT ACROSS TWO BARGAINS, BILLED AS IF IT WERE ONE — the reviewed
// repair in Settings → Accounting checks.
//
// When a tanker's own bargain runs short, the rest of it goes on a second
// bargain (extra_bargain_id / extra_qty), and each part is billed at its own
// bargain's rate — as the supplier bills it and Tally has it. Some invoices
// were saved before the tanker was split, so they still carry the one-rate
// figure: GT/4213 sat ₹8,320.68 under its Tally bill until it was opened and
// saved. This finds them and, for the ones picked, does exactly what opening
// and saving does, through the same arithmetic the bargain re-rate uses
// (bargainLinesForTankers → computeMoney), on each invoice's own terms: GST,
// TDS, interest, any premium in its rate, its round off (re-derived unless it
// was typed by hand).
//
// Only an invoice a rupee or more out is listed. An inter-company purchase
// (its sale has to move with it) and one line of a multi-product bill (the
// lines share one round off) are listed for review, never changed here. Each
// one changed is archived in accounting_repair_log first; its payable, voucher
// and history are written as a save writes them.
export async function repriceSplitTankerInvoices(apply = false, onlyIds?: number[]): Promise<{ findings: Row[]; changed: number }> {
  const c = getClient()
  const round2 = (v: number): number => Math.round(v * 100) / 100
  const pick = onlyIds ? new Set(onlyIds.map((x) => n(x))) : null
  const cand = toPlain(
    await c.execute(`SELECT o.* FROM orders o
                      WHERE EXISTS (SELECT 1 FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id
                                     WHERE a.order_id = o.id AND COALESCE(pt.extra_bargain_id, 0) > 0 AND COALESCE(pt.extra_qty, 0) > 0)
                        AND COALESCE(o.is_trading, 0) = 0
                      ORDER BY o.order_date ASC, o.id ASC`)
  )
  const findings: Row[] = []
  let changed = 0
  for (const o of cand) {
    const id = n(o.id)
    if (pick && !pick.has(id)) continue
    await ensureTankerInvoices()
    const tankerIds = toPlain(await c.execute({ sql: `SELECT tanker_id AS id FROM ${ALLOC} a WHERE a.order_id = ?`, args: [id] })).map((t) => n(t.id))
    const lines = applyBargainInterestOverrides(await bargainLinesForTankers(tankerIds, { orderId: id }), await listOrderBargainInterest(id))
    const qty = lines.reduce((t, l) => t + l.qty, 0)
    if (!(qty > 0) || new Set(lines.map((l) => round2(l.rate))).size < 2) continue
    const supplier = await getSupplier(n(o.supplier_id))
    const prior = await supplierFyTaxable(n(o.supplier_id), String(o.order_date), id, n(o.company_id) || undefined)
    const blended = round2(lines.reduce((t, l) => t + l.rate * l.qty, 0) / qty)
    // Whatever the rate carried above its bargain — freight billed inside it —
    // stays on top of the blend, as the re-rate does.
    const oldPremium = round2(n(o.invoice_rate) - n(o.bargain_rate))
    const invoiceRate = round2(blended + (Math.abs(oldPremium) < 0.01 ? 0 : oldPremium))
    const money = (roundOff: number): MoneyResult =>
      computeMoney({
        orderedQty: n(o.ordered_qty),
        invoiceRate,
        bargainRate: blended,
        gstPct: n(o.gst_pct),
        tdsPct: supplier?.tds_above_only ? 0 : n(o.tds_pct),
        addsInterest: n(o.interest_pct) > 0,
        interestPct: n(o.interest_pct),
        interestDays: n(o.interest_days),
        additionalInterest: n(o.additional_interest),
        rateRoundOff: o.rate_round_off == null ? null : n(o.rate_round_off),
        tdsThreshold: n(supplier?.tds_threshold),
        tdsPctAbove: n(o.tds_pct),
        tdsPrior: prior,
        tdsManual: tdsManualOf(o),
        roundOff,
        lines
      })
    // The round off the form would set: the total excluding TDS to the whole
    // rupee, from a base rounded to paise first. A hand-typed one is kept.
    let roundOff = n(o.round_off)
    if (n(o.round_off_manual) !== 1) {
      const first = money(0)
      const T = round2(first.taxable_value + first.gst_amount)
      roundOff = round2(Math.round(T) - T)
    }
    const m = money(roundOff)
    if (Math.abs(m.taxable_value - n(o.taxable_value)) < 1) continue
    const siblings = String(o.bill_group || '').trim()
      ? n((await c.execute({ sql: 'SELECT COUNT(*) AS k FROM orders WHERE bill_group = ?', args: [String(o.bill_group)] })).rows[0]?.k)
      : 1
    const comp = await c.execute({ sql: 'SELECT name FROM companies WHERE id = ?', args: [n(o.company_id)] }).catch(() => null)
    const review =
      o.intercompany_sale_id != null || String(o.intercompany_group || '').trim()
        ? 'Inter-company purchase — open it and save it, with its sale'
        : siblings > 1
          ? 'One line of a multi-product bill — open the bill and save it'
          : null
    const row: Row = {
      id,
      invoice_no: String(o.invoice_no || ''),
      order_date: String(o.order_date || '').slice(0, 10),
      company: String(comp?.rows[0]?.name || ''),
      supplier: String(supplier?.name || ''),
      qty: round2(qty),
      lines: lines.map((l) => ({ qty: round2(l.qty), rate: l.rate })),
      taxable_before: round2(n(o.taxable_value)),
      taxable_after: round2(m.taxable_value),
      tds_before: round2(n(o.tds_amount)),
      tds_after: round2(m.tds_amount),
      net_before: round2(n(o.net_amount)),
      net_after: round2(m.net_amount),
      review
    }
    findings.push(row)
    if (!apply || review) continue
    await withDbTransaction(async () => {
      // The transaction's own handle — the one taken above writes outside it.
      const c = getClient()
      const je = await c.execute({ sql: 'SELECT id FROM journal_entries WHERE order_id = ? ORDER BY id LIMIT 1', args: [id] })
      await c.execute(`CREATE TABLE IF NOT EXISTS accounting_repair_log (
          repair_key TEXT PRIMARY KEY, entry_id INTEGER NOT NULL, before_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')))`)
      await c.execute({
        sql: 'INSERT OR REPLACE INTO accounting_repair_log(repair_key, entry_id, before_json) VALUES (?, ?, ?)',
        args: [`split_tanker_reprice:${id}:${Date.now()}`, n(je.rows[0]?.id), JSON.stringify(o)]
      })
      await c.execute({
        sql: `UPDATE orders SET bargain_rate = ?, invoice_rate = ?, adjusted_rate = ?, taxable_value = ?,
                gst_amount = ?, tds_amount = ?, round_off = ?, net_amount = ?,
                final_taxable_value = ?, final_gst_amount = ?, final_tds_amount = ?, final_net_amount = ?
              WHERE id = ?`,
        args: [
          blended, invoiceRate, m.adjusted_rate, m.taxable_value,
          m.gst_amount, m.tds_amount, roundOff, m.net_amount,
          m.final_taxable_value, m.final_gst_amount, m.final_tds_amount, m.final_net_amount,
          id
        ]
      })
      const v: Row = { ...o, bargain_rate: blended, invoice_rate: invoiceRate }
      await setSupplierPayable(id, n(o.supplier_id), m.net_amount, String(o.order_date))
      await postOrderJournal(id, v, m, supplier, roundOff)
      await recordChanges(
        'orders',
        id,
        String(o.invoice_no || ''),
        o,
        { ...o, bargain_rate: blended, invoice_rate: invoiceRate, taxable_value: m.taxable_value, gst_amount: m.gst_amount, tds_amount: m.tds_amount, round_off: roundOff, net_amount: m.net_amount },
        ORDER_FIELDS
      )
    })
    changed++
  }
  return { findings, changed }
}

// A PURCHASE WHOSE TDS IS OLDER THAN ITS SLAB — the reviewed repair in
// Settings → Accounting checks.
//
// A purchase's TDS is worked when it is saved, from where the supplier stood
// in the year at that moment: the purchases before it, plus the "Purchase bill
// amount (as on)" on the supplier. Enter that opening figure later — Hukum
// Chand's ₹1,66,93,268 bought before the books began — and every invoice saved
// before it still carries the TDS of a slab that had not been crossed: ₹280 on
// 2026-27/086 where the slab, and Tally, give ₹5,280.
//
// This works each purchase's TDS again exactly as Save does (supplierFyTaxable
// on its own company, the supplier's slab and "No TDS below the slab", the
// invoice's own TDS %), lists every one 50 paise or more out, and for the ones
// picked changes the TDS and nothing else: taxable, GST, round off, rate and
// interest stay as stored; net (and the final block) move by the TDS, the
// supplier's payable follows, and the voucher is re-posted in place. Each is
// archived in accounting_repair_log first. A trading purchase is never touched.
export async function refreshStalePurchaseTds(
  apply = false,
  onlyIds?: number[],
  // One supplier's bills in one company — what the Suppliers form asks about
  // when that company's "Purchase bill amount (as on)" is changed. The
  // supplier's linked rows (same PAN, one slab) come with it.
  scope?: { supplierId: number; companyId: number }
): Promise<{ findings: Row[]; changed: number }> {
  const round2 = (v: number): number => Math.round(v * 100) / 100
  const pick = onlyIds ? new Set(onlyIds.map((x) => n(x))) : null
  const inScope = scope ? new Set(await relatedSupplierIds(n(scope.supplierId))) : null
  const tier = (taxable: number, prior: number, threshold: number, basePct: number, abovePct: number): number => {
    if (!threshold || threshold <= 0) return (taxable * basePct) / 100
    const below = Math.max(0, Math.min(threshold - prior, taxable))
    return (below * basePct) / 100 + ((taxable - below) * abovePct) / 100
  }
  const cand = toPlain(
    // Trading purchases too — their TDS is tiered on the same slab at save
    // (GT/1061, Legacy, sat ₹5,000.30 short of Tally until this included them).
    await getClient().execute(`SELECT o.* FROM orders o ORDER BY o.order_date ASC, o.id ASC`)
  )
  const findings: Row[] = []
  let changed = 0
  for (const o of cand) {
    const id = n(o.id)
    if (scope && (n(o.company_id) !== n(scope.companyId) || !inScope?.has(n(o.supplier_id)))) continue
    const supplier = await getSupplier(n(o.supplier_id))
    if (!supplier) continue
    if (tdsManualOf(o) != null) continue
    const prior = await supplierFyTaxable(n(o.supplier_id), String(o.order_date), id, n(o.company_id) || undefined)
    const basePct = supplier.tds_above_only ? 0 : n(o.tds_pct)
    const tds = round2(tier(n(o.taxable_value), prior, n(supplier.tds_threshold), basePct, n(o.tds_pct)))
    const finalTds = round2(tier(n(o.final_taxable_value), prior, n(supplier.tds_threshold), basePct, n(o.tds_pct)))
    if (Math.abs(tds - n(o.tds_amount)) < 0.5) continue
    if (pick && !pick.has(id)) continue
    const comp = await getClient().execute({ sql: 'SELECT name FROM companies WHERE id = ?', args: [n(o.company_id)] }).catch(() => null)
    const net = round2(n(o.net_amount) + n(o.tds_amount) - tds)
    const finalNet = round2(n(o.final_net_amount) + n(o.final_tds_amount) - finalTds)
    findings.push({
      id,
      invoice_no: String(o.invoice_no || ''),
      order_date: String(o.order_date || '').slice(0, 10),
      company: String(comp?.rows[0]?.name || ''),
      supplier: String(supplier.name || ''),
      taxable: round2(n(o.taxable_value)),
      prior: round2(prior),
      threshold: n(supplier.tds_threshold),
      tds_before: round2(n(o.tds_amount)),
      tds_after: tds,
      net_before: round2(n(o.net_amount)),
      net_after: net
    })
    if (!apply) continue
    await withDbTransaction(async () => {
      // The transaction's own handle.
      const c = getClient()
      const je = await c.execute({
        sql: "SELECT id FROM journal_entries WHERE order_id = ? AND UPPER(vch_type) LIKE 'PURCHASE%' ORDER BY id LIMIT 1",
        args: [id]
      })
      await c.execute(`CREATE TABLE IF NOT EXISTS accounting_repair_log (
          repair_key TEXT PRIMARY KEY, entry_id INTEGER NOT NULL, before_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')))`)
      await c.execute({
        sql: 'INSERT OR REPLACE INTO accounting_repair_log(repair_key, entry_id, before_json) VALUES (?, ?, ?)',
        args: [`stale_tds:${id}:${Date.now()}`, n(je.rows[0]?.id), JSON.stringify(o)]
      })
      await c.execute({
        sql: 'UPDATE orders SET tds_amount = ?, net_amount = ?, final_tds_amount = ?, final_net_amount = ? WHERE id = ?',
        args: [tds, net, finalTds, finalNet, id]
      })
      await setSupplierPayable(id, n(o.supplier_id), net, String(o.order_date))
      // THE VOUCHER, EDITED IN PLACE — two lines and nothing else. Re-posting
      // it whole would give it a new id (a new voucher number, and every one
      // after it shifting) and re-derive every line, which moved a GST line by
      // a paisa on one bill. So the TDS line is set to the new TDS and the
      // supplier's line moves by exactly the same amount: the voucher stays
      // balanced to the paisa and keeps its id, date and number.
      const entry = je.rows.length ? n(je.rows[0]?.id) : 0
      // The supplier's line: Sundry Creditors or any group of the books' own
      // under it (SC-OIL).
      const creditorGroups = await groupsUnder('Sundry Creditors')
      const vLines = entry
        ? toPlain(
            await c.execute({
              sql: `SELECT jl.id, jl.account_id, jl.dr, jl.cr, a.name, a.acc_group FROM journal_lines jl
                      JOIN ledger_accounts a ON a.id = jl.account_id WHERE jl.entry_id = ? ORDER BY jl.id`,
              args: [entry]
            })
          )
        : []
      const tdsLine = vLines.find((l) => String(l.name).toUpperCase() === 'TDS PAYABLE A/C' && n(l.cr) > 0)
      const partyLine = vLines
        .filter((l) => creditorGroups.includes(String(l.acc_group)) && n(l.cr) > 0)
        .sort((a, b) => n(b.cr) - n(a.cr))[0]
      const tdsAcct = tdsLine
        ? n(tdsLine.account_id)
        : n((await c.execute("SELECT id FROM ledger_accounts WHERE UPPER(name) = 'TDS PAYABLE A/C' LIMIT 1")).rows[0]?.id)
      if (entry && partyLine && tdsAcct) {
        const delta = round2(tds - (tdsLine ? n(tdsLine.cr) : 0))
        if (tdsLine) {
          if (tds < 0.005) await c.execute({ sql: 'DELETE FROM journal_lines WHERE id = ?', args: [n(tdsLine.id)] })
          else await c.execute({ sql: 'UPDATE journal_lines SET cr = ? WHERE id = ?', args: [tds, n(tdsLine.id)] })
        } else if (tds > 0.005) {
          await c.execute({ sql: 'INSERT INTO journal_lines (entry_id, account_id, dr, cr) VALUES (?, ?, 0, ?)', args: [entry, tdsAcct, tds] })
        }
        await c.execute({ sql: 'UPDATE journal_lines SET cr = ? WHERE id = ?', args: [round2(n(partyLine.cr) - delta), n(partyLine.id)] })
        const bal = toPlain(await c.execute({ sql: 'SELECT ROUND(SUM(dr), 2) AS dr, ROUND(SUM(cr), 2) AS cr FROM journal_lines WHERE entry_id = ?', args: [entry] }))[0]
        if (Math.abs(n(bal?.dr) - n(bal?.cr)) > 0.005) throw new Error(`${String(o.invoice_no)}: the voucher would not balance after the TDS change — left as it was`)
        await recordChanges('orders', id, String(o.invoice_no || ''), o, { ...o, tds_amount: tds, net_amount: net }, ORDER_FIELDS)
        return
      }
      // No voucher yet, or one not in the usual shape — posted afresh, as a
      // save would.
      // Every figure but the TDS as stored — including the interest the
      // voucher carried, worked the way computeMoney works it.
      const interestPerUnit =
        n(o.interest_pct) > 0
          ? n(o.bargain_rate) * (1 + n(o.gst_pct) / 100) * (n(o.interest_pct) / 100) * (n(o.interest_days) / 365)
          : 0
      const m: MoneyResult = {
        interest_pct: n(o.interest_pct),
        interest_days: n(o.interest_days),
        interest_per_unit: interestPerUnit,
        adjusted_rate: n(o.adjusted_rate),
        taxable_value: n(o.taxable_value),
        gst_amount: n(o.gst_amount),
        tds_amount: tds,
        net_amount: net,
        final_taxable_value: n(o.final_taxable_value),
        final_gst_amount: n(o.final_gst_amount),
        final_tds_amount: finalTds,
        final_net_amount: finalNet
      }
      await postOrderJournal(id, o, m, supplier, n(o.round_off))
      await recordChanges('orders', id, String(o.invoice_no || ''), o, { ...o, tds_amount: tds, net_amount: net }, ORDER_FIELDS)
    })
    changed++
  }
  return { findings, changed }
}

export async function deleteOrder(id: number): Promise<{ id: number }> {
  return withDbTransaction(async () => {
  const c = getClient()
  await assertOrderNotInUse(id)
  await deleteJournalByRef('order_id', id)
  await c.execute({ sql: 'DELETE FROM supplier_ledger WHERE order_id = ?', args: [id] })
  // Honour what the delete promises: the tankers return to the loaded queue, so
  // the stages walked after loading are cleared along with the invoice link.
  // A tanker shared with another invoice stays on it, stages and all.
  const own = toPlain(await c.execute({ sql: 'SELECT id, tanker_no FROM purchase_tankers WHERE order_id = ?', args: [id] }))
  const freed = await unlinkOrderTankers(id)
  // ...and so does its freight: the transporter's entry for a lorry that is
  // still billed on another invoice moves to that invoice instead of going
  // with this one.
  for (const t of own) {
    if (freed.includes(n(t.id))) continue
    await c.execute({
      sql: `UPDATE transporter_ledger
               SET order_id = (SELECT order_id FROM purchase_tankers WHERE id = ?),
                   company_id = (SELECT o.company_id FROM orders o JOIN purchase_tankers pt ON pt.order_id = o.id WHERE pt.id = ?)
             WHERE order_id = ? AND note LIKE ?`,
      args: [n(t.id), n(t.id), id, `Tanker ${String(t.tanker_no)}:%`]
    })
  }
  await c.execute({ sql: 'DELETE FROM transporter_ledger WHERE order_id = ?', args: [id] })
  for (const tid of freed) {
    await c.execute({
      sql: `UPDATE purchase_tankers
            SET order_id = NULL, status = 'loaded', transit_date = NULL, outside_factory_date = NULL,
                inside_factory_date = NULL, empty_date = NULL, received_qty = NULL
            WHERE id = ?`,
      args: [tid]
    })
  }
  // Consignment tankers this invoice drew go back to pending, and its bargain
  // allocation goes with it.
  await releaseConsignmentLots(id)
  await c.execute({ sql: 'DELETE FROM order_bargains WHERE order_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM order_bargain_interest WHERE order_id = ?', args: [id] })
  // Other vouchers set Agst Ref this bill (a debit note, a payment journal)
  // keep their reference by name, as in Tally — only the link to the row being
  // deleted goes, which the foreign key would otherwise refuse the delete on.
  await c.execute({ sql: 'UPDATE journal_bill_allocs SET order_id = NULL WHERE order_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM orders WHERE id = ?', args: [id] })
  return { id }
  })
}

async function assignTankers(
  orderId: number,
  tankerIds: unknown,
  bargainId: number,
  transporterId: number,
  companyId = 0,
  // The OTHER rows of the same bill, when this row is one line of several.
  //
  // "Already attached to another purchase" is the right answer for a tanker
  // billed on somebody else's invoice and the wrong one for a tanker moving
  // between the lines of the bill it is already on — which is what happens the
  // moment a product is taken off a multi-product invoice, or two lines swap a
  // lorry. Those rows are named here so the check can tell the two apart.
  siblingIds: number[] = [],
  // How much of each tanker this invoice takes, by tanker id. Left out (or the
  // whole load) and the tanker is on this invoice alone, as before.
  tankerQtys?: unknown
): Promise<void> {
  const ids = Array.isArray(tankerIds) ? tankerIds.map(Number).filter((x) => x > 0) : []
  if (!ids.length) throw new Error('Select at least one loaded tanker')
  const c = getClient()
  await ensureTankerInvoices()
  const typed = (tankerQtys && typeof tankerQtys === 'object' ? tankerQtys : {}) as Record<string, unknown>
  const mine = new Set<number>([orderId, ...siblingIds])
  for (const tankerId of ids) {
    const res = await c.execute({
      sql: 'SELECT order_id, bargain_id, loaded_qty, tanker_no FROM purchase_tankers WHERE id = ?',
      args: [tankerId]
    })
    if (!res.rows.length) throw new Error('A selected tanker no longer exists')
    const row = res.rows[0]
    if (Number(row.bargain_id) !== bargainId) {
      throw new Error('All tankers on one purchase must belong to the selected bargain')
    }
    // ONE TANKER, SEVERAL INVOICES. What the OTHER invoices already took of
    // this load, and so what is left for this one.
    const loaded = round3(n(row.loaded_qty))
    const others = toPlain(
      await c.execute({ sql: `SELECT order_id, qty FROM ${ALLOC} a WHERE a.tanker_id = ?`, args: [tankerId] })
    ).filter((a) => !mine.has(n(a.order_id)))
    const otherQty = round3(others.reduce((t, a) => t + n(a.qty), 0))
    const left = round3(loaded - otherQty)
    const want = n(typed[String(tankerId)]) > 0 ? round3(n(typed[String(tankerId)])) : left
    if (left <= 0.0005) throw new Error(`Tanker ${String(row.tanker_no || '')} is fully booked on other invoices`)
    if (want > left + 0.001) {
      throw new Error(`Only ${left} of tanker ${String(row.tanker_no || '')} is left to book — the rest is on another invoice`)
    }
    await c.execute({
      sql: `DELETE FROM tanker_invoices WHERE tanker_id = ? AND order_id IN (${[...mine].map(() => '?').join(',')})`,
      args: [tankerId, ...mine]
    })
    const whole = !others.length && Math.abs(want - loaded) < 0.001
    if (!whole) {
      // Shared: every invoice on the tanker holds its own row, the one it was
      // first billed on included.
      if (row.order_id != null && !mine.has(Number(row.order_id))) {
        const has = await c.execute({ sql: 'SELECT 1 FROM tanker_invoices WHERE tanker_id = ? AND order_id = ?', args: [tankerId, Number(row.order_id)] })
        if (!has.rows.length) {
          await c.execute({ sql: 'INSERT INTO tanker_invoices (tanker_id, order_id, qty) VALUES (?, ?, ?)', args: [tankerId, Number(row.order_id), otherQty] })
        }
      }
      const part = await splitForInvoice(tankerId, want, [...mine])
      await c.execute({
        sql: 'INSERT INTO tanker_invoices (tanker_id, order_id, qty, extra_part) VALUES (?, ?, ?, ?)',
        args: [tankerId, orderId, want, part.extra]
      })
    } else {
      await c.execute({ sql: 'DELETE FROM tanker_invoices WHERE tanker_id = ?', args: [tankerId] })
    }
    // The tanker's own invoice stays the one it was first billed on.
    const primary = row.order_id != null && !mine.has(Number(row.order_id)) ? Number(row.order_id) : orderId
    await c.execute({
      // A tanker belongs to whichever company its invoice was booked in, so a
      // clerical mix-up is corrected by re-billing rather than by editing rows.
      //
      // The bargain rate is FROZEN here, the first time the tanker is billed,
      // and never touched again — correcting a bargain rate afterwards leaves
      // every invoice already raised exactly as it was billed. Only an
      // explicit per-bargain edit on the invoice screen moves it.
      sql: `UPDATE purchase_tankers SET order_id = ?,
            company_id = CASE WHEN ? > 0 THEN ? ELSE company_id END,
            transporter_id = CASE WHEN ? > 0 THEN ? ELSE transporter_id END,
            bargain_rate = COALESCE(bargain_rate,
              (SELECT b.rate_per_uom FROM bargains b WHERE b.id = purchase_tankers.bargain_id)),
            extra_bargain_rate = CASE WHEN extra_bargain_id IS NULL THEN extra_bargain_rate
              ELSE COALESCE(extra_bargain_rate,
                (SELECT b.rate_per_uom FROM bargains b WHERE b.id = purchase_tankers.extra_bargain_id)) END
            WHERE id = ?`,
      args: [primary, companyId, companyId, transporterId, transporterId, tankerId]
    })
  }
  // A SHARED lorry that has already moved on: every invoice on it takes its
  // (new) share of what arrived, the freight and the shortage. A tanker on one
  // invoice alone is left exactly as it always was.
  const shared = toPlain(
    await c.execute({
      sql: `SELECT DISTINCT tanker_id FROM tanker_invoices WHERE tanker_id IN (${ids.map(() => '?').join(',')})`,
      args: ids
    })
  )
  for (const r of shared) await syncTankerOrders(n(r.tanker_id))
}

// allCompanies = true is used by the (shared) Gate Entry screen.
export async function listPurchaseTankers(allCompanies = false, forModule?: string): Promise<Row[]> {
  // Only a FINISHED tanker ages out of view. One still on the road is live work
  // whenever it loaded, and hiding it would strand the pipeline rather than
  // shorten the history.
  const from = await visibleFromFor('orders', forModule)
  const base = allCompanies ? [] : [getActiveCompanyId()]
  const res = await getClient().execute({
    args: from ? [...base, from] : base,
    sql: `
    SELECT pt.*, o.invoice_no, o.order_date AS invoice_date, o.company_id AS invoice_company_id,
           -- ONE TANKER, SEVERAL INVOICES: each invoice it is on, with its
           -- share, and how much of the load is booked so far.
           (SELECT json_group_array(json_object('order_id', a.order_id, 'invoice_no', oa.invoice_no, 'qty', a.qty, 'extra_part', a.extra_part))
              FROM ${ALLOC} a JOIN orders oa ON oa.id = a.order_id WHERE a.tanker_id = pt.id) AS invoices_json,
           (SELECT COALESCE(SUM(a.qty), 0) FROM ${ALLOC} a WHERE a.tanker_id = pt.id) AS booked_qty,
           o.allowed_shortage_pct AS order_allowed_shortage_pct,
           b.bargain_no, b.bargain_type,
           -- pt.bargain_rate (from pt.* above) is THE RATE THIS TANKER WAS
           -- BILLED AT, frozen when the invoice was saved. bargain_live_rate
           -- is what its bargain says TODAY. These used to be one name meaning
           -- two things -- the live rate here, the frozen one on the order --
           -- so a screen holding both showed two different numbers under one
           -- label and nobody could tell which was which.
           b.rate_per_uom AS bargain_live_rate,
           b.allowed_shortage_pct, s.name AS supplier_name,
           p.code AS oil_code, p.name AS oil_name, src.name AS source_name,
           p.material_type AS product_category,
           tr.name AS transporter_name, xb.bargain_no AS extra_bargain_no,
           xb.rate_per_uom AS extra_bargain_live_rate,
           -- what the gate recorded for this tanker: its own entry number and
           -- the vehicle number written down there, which is the number the
           -- yard actually saw.
           ge.gate_entry_no, ge.tanker_no AS gate_tanker_no, ge.entry_date AS gate_date,
           -- The number written in the gate's own paper register, which is
           -- what the yard quotes when a tanker is queried — the system's
           -- GE/0196 means nothing to them.
           ge.ref_no AS gate_ref_no,
           ge.received_qty AS gate_qty,
           -- How many technical readings this tanker actually carries, so the
           -- register can say at a glance whether they were taken. A count and
           -- not the rows: the list is long and nothing on it needs the values.
           (SELECT COUNT(*) FROM tanker_quality tq
             WHERE tq.tanker_id = pt.id AND TRIM(COALESCE(tq.value, '')) <> '') AS quality_count,
           (SELECT old_tanker_no || ' -> ' || new_tanker_no || ' (' || loss_qty || ' lost)'
              FROM tanker_replacements WHERE tanker_id = pt.id ORDER BY id DESC LIMIT 1) AS last_replacement
    FROM purchase_tankers pt
    LEFT JOIN orders o ON o.id = pt.order_id
    LEFT JOIN bargains b ON b.id = pt.bargain_id
    LEFT JOIN bargains xb ON xb.id = pt.extra_bargain_id
    LEFT JOIN suppliers s ON s.id = pt.supplier_id
    LEFT JOIN products p ON p.id = pt.oil_type_id
    LEFT JOIN sources src ON src.id = pt.source_id
    LEFT JOIN transporters tr ON tr.id = pt.transporter_id
    LEFT JOIN gate_entries ge ON ge.tanker_id = pt.id AND ge.direction = 'in'
    ${allCompanies ? '' : 'WHERE pt.company_id = ?'}
    ${from ? `${allCompanies ? 'WHERE' : 'AND'} (pt.status != 'empty' OR pt.loaded_date IS NULL OR pt.loaded_date >= ?)` : ''}
    ORDER BY CASE pt.status
      WHEN 'supplier_factory' THEN 1 WHEN 'loaded' THEN 2 WHEN 'transit' THEN 3
      WHEN 'outside_factory' THEN 4 WHEN 'inside_factory' THEN 5 ELSE 6 END, pt.id DESC
  `
  })
  const rows = toPlain(res)
  // The bargains named for a lorry when it was sent (shared lorry, not loaded
  // yet): their numbers and suppliers, so the list shows every party on it.
  const planned = Array.from(new Set(rows.flatMap((r) => {
    try {
      return r.planned_parts && String(r.status) === 'supplier_factory' ? (JSON.parse(String(r.planned_parts)) as unknown[]).map(n).filter(Boolean) : []
    } catch {
      return []
    }
  })))
  if (planned.length) {
    const bs = toPlain(
      await getClient().execute(`SELECT b.id, b.bargain_no, s.name AS supplier_name FROM bargains b LEFT JOIN suppliers s ON s.id = b.supplier_id WHERE b.id IN (${planned.join(',')})`)
    )
    for (const r of rows) {
      if (!r.planned_parts || String(r.status) !== 'supplier_factory') continue
      try {
        r.planned_list = (JSON.parse(String(r.planned_parts)) as unknown[]).map((id) => bs.find((b) => n(b.id) === n(id))).filter(Boolean)
      } catch {
        r.planned_list = []
      }
    }
  }
  return rows
}

export async function createPurchaseTanker(v: Row): Promise<{ id: number }> {
  // Tanker number is often unknown when sending to the supplier — only the
  // bargain is required now; the number is filled in at the Loaded stage.
  if (!v.bargain_id) throw new Error('Bargain is required')
  // Transporter is optional at send time (for both EX and DLD); it can still be
  // set later — the Empty stage requires it for EX freight posting.
  const res = await getClient().execute({
    sql: `INSERT INTO purchase_tankers
      (company_id, tanker_no, loaded_date, bargain_id, supplier_id, oil_type_id, loaded_qty, uom, payment_mode,
       transporter_id, status, condition, planned_parts)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'pending', ?, 'supplier_factory', ?, ?)`,
    args: [
      getActiveCompanyId(),
      String(v.tanker_no || '').trim(),
      v.factory_entry_date || v.loaded_date || null,
      n(v.bargain_id),
      n(v.supplier_id),
      n(v.oil_type_id),
      v.uom || 'MT',
      v.transporter_id ? n(v.transporter_id) : null,
      normCondition(v.condition),
      // Other bargains sharing this lorry (any supplier), qty set at loading.
      (() => {
        const ids = (Array.isArray(v.planned_parts) ? v.planned_parts : []).map(n).filter((x) => x && x !== n(v.bargain_id))
        return ids.length ? JSON.stringify(Array.from(new Set(ids))) : null
      })()
    ]
  })
  return { id: Number(res.lastInsertRowid) }
}

// Edit any stage data of a tanker in one go (the pencil on the movement list).
// Recomputes expected delivery, and — for emptied tankers — freight/shortage
// and the transporter-ledger freight entry; the linked purchase is re-synced.
export async function updateTankerDetails(id: number, v: Row): Promise<{ id: number }> {
  const c = getClient()
  const res = await c.execute({ sql: 'SELECT * FROM purchase_tankers WHERE id = ?', args: [id] })
  if (!res.rows.length) throw new Error('Tanker not found')
  const t = toPlain(res)[0]

  const pick = (key: string): unknown => (v[key] !== undefined ? v[key] : t[key])
  const pickNum = (key: string, fallback: number): number =>
    v[key] !== undefined && v[key] !== '' ? n(v[key]) : fallback

  const bargainId = v.bargain_id ? n(v.bargain_id) : n(t.bargain_id)
  const loadedQty = pickNum('loaded_qty', n(t.loaded_qty))
  const receivedQty = pickNum('received_qty', n(t.received_qty))

  // Stage dates must stay chronological after the edit.
  const mergedDates: Row = {}
  for (const [key] of STAGE_DATE_FIELDS) mergedDates[key] = pick(key)
  assertStageDateOrder(mergedDates)

  // Bargain data (also refresh supplier/oil if the bargain was switched).
  const bRes = await c.execute({
    sql: 'SELECT supplier_id, oil_type_id, bargain_type, rate_per_uom, allowed_shortage_pct FROM bargains WHERE id = ?',
    args: [bargainId]
  })
  if (!bRes.rows.length) throw new Error('Bargain not found')
  const b = bRes.rows[0]

  // Loaded qty must stay within the bargain balance (excluding this tanker).
  // Any excess portion already booked to an auto-created bargain is netted out.
  const extraQty = n(t.extra_qty)
  if (loadedQty > 0) {
    if (extraQty > 0 && loadedQty < extraQty - 1e-6) {
      throw new Error(
        `Loaded qty cannot be below the excess qty (${extraQty.toFixed(3)}) already booked to its own bargain`
      )
    }
    const bal = await c.execute({
      sql: `SELECT b.qty
              - COALESCE((SELECT SUM(loaded_qty - COALESCE(extra_qty, 0)) FROM purchase_tankers WHERE bargain_id = b.id AND id != ?), 0)
              - COALESCE((SELECT SUM(extra_qty) FROM purchase_tankers WHERE extra_bargain_id = b.id AND id != ?), 0)
            AS balance FROM bargains b WHERE b.id = ?`,
      args: [id, id, bargainId]
    })
    if (loadedQty - extraQty > n(bal.rows[0]?.balance) + 1e-6) {
      throw new Error(`Loaded qty exceeds the bargain balance (${n(bal.rows[0]?.balance).toFixed(3)})`)
    }
  }

  // Changing the received qty of an emptied tanker must still match the gate
  // weighment — within a 1 MT operational buffer.
  if (String(t.status) === 'empty' && Math.abs(receivedQty - n(t.received_qty)) > 1e-9) {
    const gateQty = await tankerGateReceived(id)
    if (gateQty == null) throw new Error('No completed gate entry for this tanker')
    if (Math.abs(gateQty - receivedQty) > GATE_MATCH_BUFFER) {
      throw new Error(`Received qty (${receivedQty}) is more than ${GATE_MATCH_BUFFER} MT away from the gate received qty (${gateQty})`)
    }
  }

  // Expected delivery from transit date + port transit days.
  const sourceId = v.source_id !== undefined ? (v.source_id ? n(v.source_id) : null) : (t.source_id ?? null)
  const transitDate = (pick('transit_date') as string) || null
  let expected: string | null = null
  if (sourceId && transitDate) {
    const src = await c.execute({ sql: 'SELECT transit_days FROM sources WHERE id = ?', args: [sourceId] })
    const d = new Date(transitDate)
    d.setDate(d.getDate() + n(src.rows[0]?.transit_days))
    expected = d.toISOString().slice(0, 10)
  }

  // Freight / shortage recompute for emptied tankers.
  let transporterId =
    v.transporter_id !== undefined ? (v.transporter_id ? n(v.transporter_id) : null) : (t.transporter_id ?? null)
  // A TANKER THAT LOST ITS TRANSPORTER but still has its freight line (ASO/26-27/99:
  // oberoi bulk carrier on the line, none on the tanker): a rate typed without
  // naming one keeps the line's transporter rather than deleting the freight.
  if (!transporterId && v.transporter_id === undefined && t.order_id) {
    const was = (
      await c.execute({
        sql: `SELECT transporter_id FROM transporter_ledger WHERE order_id = ? AND entry_type = 'freight' AND note LIKE ? AND transporter_id IS NOT NULL LIMIT 1`,
        args: [n(t.order_id), `Tanker ${t.tanker_no}:%`]
      })
    ).rows[0]
    if (was) transporterId = n(was.transporter_id)
  }
  let rate = pickNum('transport_rate_per_ton', n(t.transport_rate_per_ton))
  let transport = n(t.transport_amount)
  let penalty = n(t.shortage_charge_amount)
  if (String(t.status) === 'empty') {
    // This tanker's own EX/DLD choice wins over the bargain's when one was made.
    const isEx = tankerIsEx(v.condition !== undefined ? v.condition : t.condition, b.bargain_type)
    rate = isEx ? rate : 0
    // Freight is earned on what ARRIVED, not on what was loaded — the client's
    // rule, and the reason a shortage costs the transporter twice over (it
    // shrinks the freight base as well as attracting the penalty below).
    transport = receivedQty * rate
    let pct = b.allowed_shortage_pct == null
      ? n((await getSetting('allowed_shortage_pct')) ?? '0')
      : n(b.allowed_shortage_pct)
    if (t.order_id) {
      const ord = await c.execute({
        sql: 'SELECT allowed_shortage_pct FROM orders WHERE id = ?',
        args: [n(t.order_id)]
      })
      if (ord.rows.length && ord.rows[0].allowed_shortage_pct != null) pct = n(ord.rows[0].allowed_shortage_pct)
    }
    const shortage = Math.max(0, loadedQty - receivedQty)
    const excess = Math.max(0, shortage - (loadedQty * pct) / 100)
    // At the invoice's adjusted rate (tankerShortage.ts), not the bare bargain rate.
    penalty = isEx ? excess * (await shortageOilRate(t.order_id, n(b.rate_per_uom))) : 0
    transporterId = isEx ? transporterId : null

    // Refresh this tanker's freight entry in the transporter ledger — unless
    // the supplier billed the freight (then it stays data-only).
    //
    // The freight and the shortage go on as TWO rows, not one netted figure.
    // Posted as `transport - penalty` they were indistinguishable: a tanker
    // whose shortage exceeded its freight simply showed a negative "freight"
    // with nothing to say why, and there was no shortage line to raise a debit
    // note against — which is the whole point of separating them. The sales
    // side already works this way; this is the same rule on the buying side.
    if (t.order_id) {
      const tankerNo = String(pick('tanker_no') || t.tanker_no)
      await c.execute({
        sql: `DELETE FROM transporter_ledger
               WHERE order_id = ? AND entry_type IN ('freight','shortage_penalty') AND note LIKE ?`,
        args: [n(t.order_id), `Tanker ${t.tanker_no}:%`]
      })
      if (transporterId && !(await freightPaidToSupplier(n(t.order_id)))) {
        const emptyOn = (pick('empty_date') as string) || null
        if (transport > 0.004) {
          await c.execute({
            sql: `INSERT INTO transporter_ledger (transporter_id, order_id, entry_date, entry_type, amount, note, company_id)
                  VALUES (?, ?, ?, 'freight', ?, ?, (SELECT company_id FROM orders WHERE id = ?))`,
            args: [transporterId, n(t.order_id), emptyOn, Math.round(transport * 100) / 100, `Tanker ${tankerNo}: freight`, n(t.order_id)]
          })
        }
        if (penalty > 0.004) {
          await c.execute({
            sql: `INSERT INTO transporter_ledger (transporter_id, order_id, entry_date, entry_type, amount, note, company_id)
                  VALUES (?, ?, ?, 'shortage_penalty', ?, ?, (SELECT company_id FROM orders WHERE id = ?))`,
            args: [
              transporterId,
              n(t.order_id),
              emptyOn,
              -(Math.round(penalty * 100) / 100),
              `Tanker ${tankerNo}: oil shortage ${excess.toFixed(3)} ${String(t.uom || 'MT')} beyond ${pct}% tolerance`,
              n(t.order_id)
            ]
          })
        }
      }
    }
  }

  await c.execute({
    sql: `UPDATE purchase_tankers SET
      tanker_no = ?, bargain_id = ?, supplier_id = ?, oil_type_id = ?,
      loaded_date = ?, loaded_qty = ?, payment_mode = ?,
      transit_date = ?, source_id = ?, expected_delivery_date = ?,
      outside_factory_date = ?, inside_factory_date = ?, empty_date = ?,
      received_qty = ?, transporter_id = ?, transport_rate_per_ton = ?,
      transport_amount = ?, shortage_charge_amount = ?,
      krfl_weighment_doc_no = ?, outside_weighment_doc_no = ?, condition = ?,
      lr_no = ?
      WHERE id = ?`,
    args: [
      String(pick('tanker_no') || t.tanker_no).trim(),
      bargainId,
      n(b.supplier_id),
      n(b.oil_type_id),
      (pick('loaded_date') as string) || null,
      loadedQty,
      (pick('payment_mode') as string) || 'pending',
      transitDate,
      sourceId,
      expected,
      (pick('outside_factory_date') as string) || null,
      (pick('inside_factory_date') as string) || null,
      (pick('empty_date') as string) || null,
      receivedQty,
      transporterId,
      rate,
      transport,
      penalty,
      (pick('krfl_weighment_doc_no') as string) || null,
      (pick('outside_weighment_doc_no') as string) || null,
      normCondition(pick('condition')),
      (String(pick('lr_no') ?? '').trim() || null) as string | null,
      id
    ]
  })

  // A SHARED LORRY'S OWN FACTS — its number, LRs, dates, source and weighment
  // slips — are the lorry's, not one bargain's: an edit on any part carries to
  // every part (they read differently once one was edited). Payment, bargain,
  // qty and freight stay each part's own.
  if (n(t.split_group)) {
    const shared = ['tanker_no', 'lr_no', 'loaded_date', 'transit_date', 'source_id', 'outside_factory_date', 'inside_factory_date', 'krfl_weighment_doc_no', 'outside_weighment_doc_no']
    const sent = shared.filter((k) => v[k] !== undefined)
    if (sent.length) {
      const fresh = toPlain(await c.execute({ sql: `SELECT ${shared.join(', ')}, expected_delivery_date FROM purchase_tankers WHERE id = ?`, args: [id] }))[0]
      const cols = [...sent, 'expected_delivery_date']
      const sibs = toPlain(await c.execute({ sql: 'SELECT id, order_id FROM purchase_tankers WHERE split_group = ? AND id <> ?', args: [n(t.split_group), id] }))
      for (const sb of sibs) {
        await c.execute({
          sql: `UPDATE purchase_tankers SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`,
          args: [...cols.map((k) => (fresh[k] ?? null) as string | number | null), n(sb.id)]
        })
        if (sb.order_id) await syncTankerOrders(n(sb.id), sb.order_id)
      }
    }
  }

  if (t.order_id) await syncTankerOrders(n(t.id), t.order_id)
  return { id }
}

export async function deletePurchaseTanker(id: number): Promise<{ id: number }> {
  const c = getClient()
  const res = await c.execute({ sql: 'SELECT order_id FROM purchase_tankers WHERE id = ?', args: [id] })
  if (res.rows[0]?.order_id != null) throw new Error('Remove this tanker from its purchase before deleting it')
  // A gate entry (GE/0002) is the barrier's own weighment record, so it stays —
  // only its link to the deleted tanker goes. The tanker's lab readings, swap
  // records and invoice shares go with it; left behind they failed the foreign key.
  await c.execute({ sql: 'UPDATE gate_entries SET tanker_id = NULL WHERE tanker_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM tanker_replacements WHERE tanker_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM tanker_quality WHERE tanker_id = ?', args: [id] })
  await ensureTankerInvoices()
  await c.execute({ sql: 'DELETE FROM tanker_invoices WHERE tanker_id = ?', args: [id] })
  await c.execute({ sql: 'DELETE FROM purchase_tankers WHERE id = ?', args: [id] })
  return { id }
}

async function syncPurchaseFromTankers(orderId: number): Promise<void> {
  const c = getClient()
  await ensureTankerInvoices()
  // A tanker shared with another invoice brings this one its SHARE of what
  // arrived, of the freight and of any shortage — in proportion to what this
  // invoice took of the load. A tanker on this invoice alone brings all of it.
  const f = 'CASE WHEN pt.loaded_qty > 0 THEN MIN(1.0, a.qty / pt.loaded_qty) ELSE 1.0 END'
  const res = await c.execute({
    sql: `SELECT COUNT(*) AS total,
                 SUM(CASE WHEN pt.status = 'empty' THEN 1 ELSE 0 END) AS empty_count,
                 SUM(COALESCE(${REC_SHARE}, 0)) AS received_qty,
                 SUM(COALESCE(pt.transport_amount, 0) * ${f}) AS transport_amount,
                 SUM(COALESCE(pt.shortage_charge_amount, 0) * ${SHORT_SHARE}) AS shortage_amount
          FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id WHERE a.order_id = ?`,
    args: [orderId]
  })
  const x = res.rows[0]
  const status = n(x.total) > 0 && n(x.total) === n(x.empty_count) ? 'received' : 'loaded'
  // The receipt date is when the LAST tanker actually finished — never
  // date('now'), which restamped every order's history on each startup sweep.
  await c.execute({
    sql: `UPDATE orders SET status = ?, received_qty = ?, transport_amount = ?,
          shortage_charge_amount = ?,
          received_date = CASE WHEN ? = 'received' THEN COALESCE(
            (SELECT MAX(COALESCE(pt.empty_date, pt.inside_factory_date, pt.outside_factory_date, pt.transit_date, pt.loaded_date))
             FROM ${ALLOC} a JOIN purchase_tankers pt ON pt.id = a.tanker_id WHERE a.order_id = orders.id),
            orders.received_date, orders.order_date, date('now'))
          ELSE received_date END
          WHERE id = ?`,
    args: [status, Math.round(n(x.received_qty) * 1000) / 1000, Math.round(n(x.transport_amount) * 100) / 100, Math.round(n(x.shortage_amount) * 100) / 100, status, orderId]
  })
}

/** Every invoice a tanker is on, brought up to date after the tanker moves. */
async function syncTankerOrders(tankerId: number, primary?: unknown): Promise<void> {
  await ensureTankerInvoices()
  const ids = new Set<number>(
    toPlain(await getClient().execute({ sql: `SELECT DISTINCT order_id FROM ${ALLOC} a WHERE a.tanker_id = ?`, args: [n(tankerId)] })).map((r) => n(r.order_id))
  )
  if (n(primary)) ids.add(n(primary))
  for (const id of ids) if (id) await syncPurchaseFromTankers(id)
}

// Startup backfill: recompute each purchase's status/received totals from its
// tankers (fixes rows whose status was corrupted by the old lifecycle remap).
// One-time repair agreed with the client: round off becomes round-to-the-rupee
// of the total excluding TDS, and TDS is charged on that rounded, GST-inclusive
// total (older rows had TDS on the taxable value alone). Stored round offs are
// re-derived rather than trusted, because the form's auto round-off oscillated
// before 0.3.56 and saved whichever value the loop was passing through. Journal
// vouchers are re-posted at the corrected figures. Runs once, behind a flag.
export async function backfillPurchaseRoundOff(): Promise<void> {
  const c = getClient()
  const done = await c.execute("SELECT value FROM app_settings WHERE key = 'purchase_round_off_backfilled_3'")
  if (done.rows.length && String(done.rows[0].value) === '1') return

  const sup = await c.execute(
    'SELECT id, name, tds_threshold, tds_above_only, opening_purchase_amount, opening_purchase_date FROM suppliers'
  )
  const suppliers = new Map<number, Row>()
  for (const r of toPlain(sup)) suppliers.set(n(r.id), r)

  const res = await c.execute(`
    SELECT o.id, o.company_id, o.supplier_id, o.invoice_no, o.order_date, o.ordered_qty, o.bargain_rate,
           o.gst_pct, o.gst_type, o.interest_pct, o.interest_days, o.taxable_value, o.gst_amount, o.tds_pct, o.tds_amount,
           o.round_off, o.round_off_manual, o.net_amount, o.final_taxable_value, o.final_gst_amount,
           pr.code AS oil_code, pr.name AS oil_name
    FROM orders o LEFT JOIN products pr ON pr.id = o.oil_type_id
    ORDER BY o.order_date ASC, o.id ASC`)

  const round2 = (v: number): number => Math.round(v * 100) / 100
  const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.005
  // Cumulative FY taxable per (company, supplier), accumulated in date order so
  // each row's TDS slab sees only what was billed before it — what the form saw
  // when the invoice was originally saved.
  const prior = new Map<string, number>()
  let applied = 0
  for (const r of toPlain(res)) {
    const s = suppliers.get(n(r.supplier_id))
    const { start, end } = fyRange(String(r.order_date))
    const key = `${n(r.company_id)}|${n(r.supplier_id)}|${start}`
    if (!prior.has(key)) {
      const od = String(s?.opening_purchase_date || '')
      prior.set(key, od && od >= start && od <= end ? n(s?.opening_purchase_amount) : 0)
    }
    const before = prior.get(key)!
    prior.set(key, before + n(r.taxable_value))

    // A round off the user typed by hand is theirs — never restate it. The FY
    // running total above is still advanced, so later invoices' TDS slabs stay
    // correct.
    if (n(r.round_off_manual) === 1) continue

    // Base rounded to PAISA before the rupee rounding — GST can carry a
    // third decimal, and rounding off from the un-rounded figure left the
    // total a paisa short of whole.
    const T = round2(n(r.taxable_value) + n(r.gst_amount))
    const ro = round2(Math.round(T) - T)
    // This repair KEEPS the TDS the invoice was posted with; it only fixes
    // the round-off and the net that follows from it.
    //
    // It runs on every boot, not once. Recomputing TDS here on the new
    // taxable-only basis would therefore restate every historical purchase
    // the next time the server starts — and it re-posts the journal and the
    // supplier payable a few lines below, so the ledger would move with it.
    // Changing a rule going forward is one decision; rewriting sixty posted
    // invoices and their vouchers is a different one, and it is not this
    // routine's to take.
    const tds = round2(n(r.tds_amount))
    const net = round2(T + ro - tds)
    const fT = round2(n(r.final_taxable_value) + n(r.final_gst_amount))
    const fTds = round2(n(r.final_tds_amount))
    const fNet = round2(fT + ro - fTds)
    if (same(ro, n(r.round_off)) && same(tds, n(r.tds_amount)) && same(net, n(r.net_amount))) continue

    console.log(
      `[orders] round-off repair #${r.id} ${r.invoice_no} ${r.order_date}: ` +
        `ro ${n(r.round_off).toFixed(2)} -> ${ro.toFixed(2)} | tds ${n(r.tds_amount).toFixed(2)} -> ${tds.toFixed(2)} | ` +
        `net ${n(r.net_amount).toFixed(2)} -> ${net.toFixed(2)}`
    )
    await c.execute({
      sql: 'UPDATE orders SET round_off = ?, tds_amount = ?, net_amount = ?, final_tds_amount = ?, final_net_amount = ? WHERE id = ?',
      args: [ro, tds, net, fTds, fNet, n(r.id)]
    })
    const interestPerUnit =
      n(r.bargain_rate) * (1 + n(r.gst_pct) / 100) * (n(r.interest_pct) / 100) * (n(r.interest_days) / 365)
    await postPurchaseJournal({
      orderId: n(r.id),
      date: String(r.order_date),
      invoiceNo: String(r.invoice_no || ''),
      oilCode: String(r.oil_code || r.oil_name || 'OIL').toUpperCase(),
      supplierName: String(s?.name || 'SUPPLIER'),
      taxable: n(r.taxable_value),
      gst: n(r.gst_amount),
      tds,
      net,
      roundOff: ro,
      interest: interestPerUnit * n(r.ordered_qty),
      gstPct: n(r.gst_pct),
      gstType: r.gst_type,
      companyId: n(r.company_id) || 1
    }).catch((e) => console.error('[orders] journal re-post failed:', (e as Error).message))
    // The payable ledger entry mirrors net_amount, so it has to be restated
    // with it or the supplier's balance keeps the old figure.
    if (n(r.supplier_id)) {
      await setSupplierPayable(n(r.id), n(r.supplier_id), net, String(r.order_date)).catch((e) =>
        console.error('[orders] payable re-post failed:', (e as Error).message)
      )
    }
    applied++
  }
  await c.execute(
    "INSERT INTO app_settings (key, value) VALUES ('purchase_round_off_backfilled_3', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
  )
  if (applied > 0) console.log(`[orders] round-off repair corrected ${applied} purchases`)
}

// One-time repair: purchase TDS that was struck on the GST-inclusive total.
//
// Until the base changed above, a purchase's TDS ran on taxable + GST + round
// off. The rule is the taxable value alone, so every purchase posted before
// that withheld too much and paid the supplier too little — on a
// Rs 14,00,00,000 invoice at 0.1%, Rs 1,47,000 instead of Rs 1,40,000.
//
// Recomputed on the taxable base with the SAME slab walk the live code uses:
// the supplier's threshold, whether the master exempts the slab, and the
// party's year-to-date taxable BEFORE that invoice — accumulated in posting
// order, so each invoice's slab starts where the last one left off, exactly
// as supplierFyTaxable would have answered at the time.
//
// The voucher and the payable both mirror net_amount, so both are restated
// through the same functions that write them normally. Every change is
// logged: this moves money owed to suppliers, and a repair nobody can read
// afterwards is not one worth running.
//
// Guarded by runOnce in bootstrap. It is idempotent anyway — a second pass
// finds every row already correct and writes nothing.
export async function repairPurchaseTdsOnTaxable(): Promise<void> {
  const c = getClient()
  const round2 = (v: number): number => Math.round(v * 100) / 100
  // Linked parties SHARE a slab.
  //
  // relatedSupplierIds pools a supplier with its linked root and every other
  // party linked to that root — two rows for one PAN are one deductee. Keying
  // the year-to-date on supplier_id alone would have given DIL EXIM
  // COMMODITIES its own fresh Rs 50,00,000 exemption on GT/4311, exempting
  // Rs 50 lakh that the group had already used up and under-withholding
  // Rs 5,000 on that one invoice.
  const roots = new Map<number, number>()
  for (const r of toPlain(await c.execute('SELECT id, linked_party_id FROM suppliers')))
    roots.set(n(r.id), n(r.linked_party_id) || n(r.id))
  const rootOf = (id: number): number => roots.get(id) || id
  const res = await c.execute(`
    SELECT o.id, o.company_id, o.invoice_no, o.order_date, o.supplier_id,
           o.taxable_value, o.gst_amount, o.round_off, o.tds_pct, o.tds_amount, o.net_amount,
           o.final_taxable_value, o.final_gst_amount, o.final_tds_amount, o.final_net_amount,
           o.interest_pct, o.interest_days, o.bargain_rate, o.gst_pct, o.gst_type, o.ordered_qty,
           p.code AS oil_code, p.name AS oil_name,
           s.name AS supplier_name, s.tds_threshold, s.tds_above_only,
           s.opening_purchase_amount, s.opening_purchase_date
      FROM orders o
      LEFT JOIN products p ON p.id = o.oil_type_id
      LEFT JOIN suppliers s ON s.id = o.supplier_id
     WHERE COALESCE(o.tds_pct, 0) > 0
     -- By DATE across the whole book, not supplier by supplier: the slab is
     -- walked in the order the invoices were actually raised, which is what
     -- supplierFyTaxable answers with (everything in the group up to this
     -- invoice's date). Grouping by supplier first would have let a party's
     -- own later invoice see a prior that had not happened yet.
     ORDER BY o.company_id, o.order_date, o.id`)

  const ytd = new Map<string, number>()
  let fixed = 0
  let tdsDelta = 0
  let netDelta = 0

  for (const raw of toPlain(res)) {
    const T = n(raw.taxable_value)
    const G = n(raw.gst_amount)
    const RO = n(raw.round_off)
    const pctAbove = n(raw.tds_pct)
    const pctBelow = raw.tds_above_only ? 0 : pctAbove
    const threshold = n(raw.tds_threshold)
    const { start } = fyRange(String(raw.order_date))
    const key = `${n(raw.company_id)}|${rootOf(n(raw.supplier_id))}|${start}`
    if (!ytd.has(key)) {
      const od = String(raw.opening_purchase_date || '')
      ytd.set(key, od && od >= start ? n(raw.opening_purchase_amount) : 0)
    }
    const prior = ytd.get(key) as number
    ytd.set(key, prior + T)

    const tds = round2(tierTds(T, prior, threshold, pctBelow, pctAbove))
    const net = round2(T + G + RO - tds)
    const fT = n(raw.final_taxable_value)
    const fTds = round2(tierTds(fT, prior, threshold, pctBelow, pctAbove))
    const fNet = round2(fT + n(raw.final_gst_amount) + RO - fTds)

    if (Math.abs(tds - n(raw.tds_amount)) < 0.005 && Math.abs(net - n(raw.net_amount)) < 0.005) continue

    console.log(
      `[orders] TDS basis repair #${raw.id} ${raw.invoice_no} ${String(raw.order_date).slice(0, 10)}: ` +
        `taxable ${T.toFixed(2)} | tds ${n(raw.tds_amount).toFixed(2)} -> ${tds.toFixed(2)} | ` +
        `net ${n(raw.net_amount).toFixed(2)} -> ${net.toFixed(2)}`
    )
    await c.execute({
      sql: `UPDATE orders SET tds_amount = ?, net_amount = ?, final_tds_amount = ?, final_net_amount = ?
             WHERE id = ?`,
      args: [tds, net, fTds, fNet, n(raw.id)]
    })
    const interest =
      n(raw.bargain_rate) *
      (1 + n(raw.gst_pct) / 100) *
      (n(raw.interest_pct) / 100) *
      (n(raw.interest_days) / 365) *
      n(raw.ordered_qty)
    await postPurchaseJournal({
      orderId: n(raw.id),
      date: String(raw.order_date),
      invoiceNo: String(raw.invoice_no || ''),
      oilCode: String(raw.oil_code || raw.oil_name || 'OIL').toUpperCase(),
      supplierName: String(raw.supplier_name || 'SUPPLIER'),
      taxable: T,
      gst: G,
      tds,
      net,
      roundOff: RO,
      interest,
      gstPct: n(raw.gst_pct),
      gstType: raw.gst_type,
      companyId: n(raw.company_id) || 1
    }).catch((e) => console.error(`[orders] TDS repair journal #${raw.id}:`, (e as Error).message))
    if (n(raw.supplier_id)) {
      await setSupplierPayable(n(raw.id), n(raw.supplier_id), net, String(raw.order_date)).catch((e) =>
        console.error(`[orders] TDS repair payable #${raw.id}:`, (e as Error).message)
      )
    }
    fixed++
    tdsDelta += tds - n(raw.tds_amount)
    netDelta += net - n(raw.net_amount)
  }

  if (fixed > 0) {
    console.log(
      `[orders] TDS basis repair: ${fixed} purchases restated onto the taxable value — ` +
        `TDS ${tdsDelta.toFixed(2)}, payable to suppliers ${netDelta.toFixed(2)}`
    )
  }
}

export async function backfillOrderStatuses(): Promise<void> {
  const c = getClient()
  await ensureTankerInvoices()
  const res = await c.execute(`SELECT DISTINCT order_id FROM ${ALLOC} a`)
  for (const r of res.rows) {
    await syncPurchaseFromTankers(n(r.order_id)).catch(() => {})
  }
}

// Undo a mistaken stage move: step the tanker BACK one stage and clear the
// abandoned stage's date. Never below 'loaded' (loading fixed the quantity and
// drew the bargain). If the tanker belongs to an invoice, the order's status
// re-syncs, so a received purchase correctly drops back to loaded.
// Swap the physical vehicle mid-transit — accident, breakdown, whatever
// stops the original tanker completing the trip. The bargain/order/financials
// on this tanker row stay exactly as they were; only its number changes, and
// whatever quantity didn't make it onto the replacement comes off loaded_qty
// (so the bargain's balance and the gate's later weighment both reconcile
// against what actually still arrives). Restricted to Transit — before the
// tanker is billed (Outside Factory onward requires an invoice already tied
// to its original loaded_qty, which a retroactive cut would desync).
export async function replaceTanker(id: number, v: Row): Promise<{ id: number }> {
  const c = getClient()
  const res = await c.execute({ sql: 'SELECT * FROM purchase_tankers WHERE id = ?', args: [id] })
  if (!res.rows.length) throw new Error('Tanker not found')
  const tanker = toPlain(res)[0]
  if (String(tanker.status) !== 'transit') {
    throw new Error('A tanker can only be replaced while In Transit — it is already billed once past that stage')
  }
  const newTankerNo = String(v.new_tanker_no || '').trim()
  if (!newTankerNo) throw new Error('Enter the replacement tanker number')
  const lossQty = n(v.loss_qty)
  if (lossQty < 0) throw new Error('Loss quantity cannot be negative')
  if (lossQty >= n(tanker.loaded_qty)) {
    throw new Error(`Loss cannot be at or above the ${n(tanker.loaded_qty)} ${tanker.uom || 'MT'} loaded — nothing would remain to replace`)
  }
  const newLoadedQty = Math.round((n(tanker.loaded_qty) - lossQty) * 1000) / 1000
  const replacedDate = v.date ? String(v.date).slice(0, 10) : todayISO()
  await c.execute({
    sql: 'UPDATE purchase_tankers SET tanker_no = ?, loaded_qty = ?, loss_qty = loss_qty + ? WHERE id = ?',
    args: [newTankerNo, newLoadedQty, lossQty, id]
  })
  await c.execute({
    sql: `INSERT INTO tanker_replacements (tanker_id, old_tanker_no, new_tanker_no, loss_qty, reason, replaced_date)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [id, tanker.tanker_no || null, newTankerNo, lossQty, v.reason ? String(v.reason).trim() : null, replacedDate]
  })
  return { id }
}

export async function revertPurchaseTanker(id: number): Promise<{ id: number; status: string }> {
  const c = getClient()
  const res = await c.execute({ sql: 'SELECT * FROM purchase_tankers WHERE id = ?', args: [id] })
  if (!res.rows.length) throw new Error('Tanker not found')
  const tanker = toPlain(res)[0]
  const current = TANKER_STAGES.indexOf(String(tanker.status))
  // Loading is a deliberate step now rather than a state the app passed through
  // on its way to transit, so it can be undone back to the supplier's factory.
  // Only the very first stage has nowhere to go.
  if (current <= 0) throw new Error('Already at the supplier factory — nothing to undo')
  const prev = TANKER_STAGES[current - 1]
  // A lorry carrying several bargains' parts goes back as one. Undoing the
  // loading itself takes the other parts away (they were made by it).
  if (n(tanker.split_group)) {
    const g = n(tanker.split_group)
    const parts = toPlain(await c.execute({ sql: 'SELECT id, order_id FROM purchase_tankers WHERE split_group = ? ORDER BY id', args: [g] }))
    if (String(tanker.status) === 'loaded') {
      if (parts.some((p) => n(p.id) !== g && p.order_id)) throw new Error('A part of this tanker is already on a purchase invoice — remove it from the invoice first')
      await c.execute({ sql: 'DELETE FROM purchase_tankers WHERE split_group = ? AND id <> ?', args: [g, g] })
      await c.execute({ sql: 'UPDATE purchase_tankers SET split_group = NULL WHERE id = ?', args: [g] })
    } else {
      for (const p of parts) if (n(p.id) !== n(id)) await revertPurchaseTanker0(n(p.id))
    }
  }
  return revertPurchaseTanker0(id)
}

async function revertPurchaseTanker0(id: number): Promise<{ id: number; status: string }> {
  const c = getClient()
  const tanker = toPlain(await c.execute({ sql: 'SELECT * FROM purchase_tankers WHERE id = ?', args: [id] }))[0]
  if (!tanker) throw new Error('Tanker not found')
  const current = TANKER_STAGES.indexOf(String(tanker.status))
  if (current <= 0) throw new Error('Already at the supplier factory — nothing to undo')
  const prev = TANKER_STAGES[current - 1]
  const dateCol: Record<string, string> = {
    transit: 'transit_date',
    outside_factory: 'outside_factory_date',
    inside_factory: 'inside_factory_date',
    empty: 'empty_date'
  }
  // Undoing the loading itself puts the quantity back too — a tanker at the
  // supplier's factory has not been filled, and a stray loaded_qty would keep
  // it counted as Loaded in the movement pivot.
  const clearQty = String(tanker.status) === 'loaded' ? ', loaded_qty = 0' : ''
  const clear = dateCol[String(tanker.status)]
  // Back from Empty: the sale it was sold on with goes too, and the buying
  // company's purchase with it.
  if (String(tanker.status) === 'empty') {
    const { removeOnwardSale } = await import('./onwardSale')
    await removeOnwardSale(id)
  }
  await c.execute({
    sql: `UPDATE purchase_tankers SET status = ?${clear ? `, ${clear} = NULL` : ''}${String(tanker.status) === 'empty' ? ', received_qty = NULL' : ''}${clearQty} WHERE id = ?`,
    args: [prev, id]
  })
  if (tanker.order_id) await syncTankerOrders(n(tanker.id), tanker.order_id).catch(() => {})
  return { id, status: prev }
}

// The lab readings for one tanker: FFA, colour, moisture, melting point, and
// anything else the sample was tested on. Replaced wholesale on each save —
// they are four or five short readings taken together, not a ledger, so
// diffing them row by row would be machinery for nothing.
//
// A reading with no value is dropped rather than stored blank: "not tested"
// and "tested and found to be nothing" are different answers, and only one of
// them is worth a row.
//
// part_no says which parcel of the load the reading is of — 0 for a load
// sampled once, 1..N for one arriving as several. A split load writes the same
// parameter once per parcel, and part_qty carries how much that parcel was, so
// the blend can be re-derived rather than remembered.
export async function saveTankerQuality(tankerId: number, rows: Row[]): Promise<void> {
  const c = getClient()
  await c.execute({ sql: 'DELETE FROM tanker_quality WHERE tanker_id = ?', args: [n(tankerId)] })
  let order = 0
  for (const r of rows) {
    const name = String(r?.name || '').trim()
    const value = String(r?.value ?? '').trim()
    if (!name || !value) continue
    // An empty string is a real answer here — "a figure with no unit", which
    // is what a Lovibond colour is — so it is stored rather than defaulted.
    const unit = r?.unit === undefined || r?.unit === null ? '%' : String(r.unit).trim()
    const partNo = Math.max(0, Math.trunc(n(r?.part_no)))
    const partQty = String(r?.part_qty ?? '').trim()
    await c.execute({
      sql: 'INSERT INTO tanker_quality (tanker_id, name, value, sort_order, unit, part_no, part_qty) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [n(tankerId), name, value, order++, unit, partNo, partQty || null]
    })
  }
}

// The same two acts for an invoice with no tanker — see order_quality_v1.
export async function saveOrderQuality(orderId: number, rows: Row[]): Promise<void> {
  const c = getClient()
  await c.execute({ sql: 'DELETE FROM order_quality WHERE order_id = ?', args: [n(orderId)] })
  let i = 0
  for (const r of rows) {
    const name = String(r.name || '').trim()
    const value = String(r.value ?? '').trim()
    // Blank is not saved — "not tested" and "tested at nothing" differ.
    if (!name || !value) continue
    const unit = r?.unit === undefined || r?.unit === null ? '%' : String(r.unit).trim()
    const partNo = Math.max(0, Math.trunc(n(r?.part_no)))
    const partQty = String(r?.part_qty ?? '').trim()
    await c.execute({
      sql: 'INSERT INTO order_quality (order_id, name, value, sort_order, unit, part_no, part_qty) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [n(orderId), name, value, i++, unit, partNo, partQty || null]
    })
  }
}

// Local wall clock, not SQLite's UTC now() — a waiver said at half past one in
// the morning should read as that, on that day.
function stampNow(): string {
  const d = new Date()
  const p2 = (x: number): string => String(x).padStart(2, '0')
  return (
    `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ` +
    `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
  )
}

/**
 * NOT EVERY INVOICE HAS SOMETHING TO SAMPLE.
 *
 * A transfer between our own companies, or any invoice whose goods were never
 * drawn and tested here, has no lab reading to give — and the flask sat amber
 * on the register for ever, which teaches everybody to ignore an amber flask.
 * So the desk can say so, once, and the register believes it.
 *
 * Said, not skipped: the decision is stamped and carries whatever reason was
 * given, and it can be taken back — because "we did not test this" is an
 * answer somebody may have to account for later.
 */
export async function waiveOrderQuality(
  orderId: number,
  waived: boolean,
  note?: string
): Promise<{ id: number; waived: boolean }> {
  const id = n(orderId)
  if (!id) throw new Error('Which invoice?')
  // OPENED TO EVERYONE WHO HAS ACCESS TO PURCHASES.
  //
  // This used to stop the readings desk specifically — declaring an invoice
  // has nothing to sample was treated as the purchase desk's call, not a lab
  // result. Whoever has access to this page at all is now trusted to make
  // that call; the readings desk is no longer singled out from it.
  const on = waived !== false
  await getClient().execute({
    sql: `UPDATE orders SET quality_waived = ?, quality_waived_note = ?, quality_waived_at = ? WHERE id = ?`,
    args: [
      on ? 1 : 0,
      on ? String(note ?? '').trim().slice(0, 500) || null : null,
      on ? stampNow() : null,
      id
    ]
  })
  return { id, waived: on }
}

export async function listOrderQuality(orderId: number): Promise<Row[]> {
  return toPlain(
    await getClient().execute({
      sql: 'SELECT id, name, value, sort_order, unit, part_no, part_qty FROM order_quality WHERE order_id = ? ORDER BY sort_order, part_no, id',
      args: [n(orderId)]
    })
  )
}

export async function listTankerQuality(tankerId: number): Promise<Row[]> {
  const res = await getClient().execute({
    sql: 'SELECT id, name, value, sort_order, unit, part_no, part_qty FROM tanker_quality WHERE tanker_id = ? ORDER BY sort_order, part_no, id',
    args: [n(tankerId)]
  })
  return toPlain(res)
}

// The lab readings for many tankers at once — the Purchases Excel's Technical
// Parameters sheet, which would otherwise ask once per tanker. Chunked so a
// long export stays inside SQLite's limit on bound parameters.
export async function listTankerQualityMany(ids: number[]): Promise<Row[]> {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map((x) => n(x)).filter((x) => x > 0))]
  const out: Row[] = []
  for (let i = 0; i < list.length; i += 400) {
    const chunk = list.slice(i, i + 400)
    const res = await getClient().execute({
      sql: `SELECT tanker_id, name, value, sort_order, unit, part_no, part_qty FROM tanker_quality
             WHERE tanker_id IN (${chunk.map(() => '?').join(', ')})
             ORDER BY tanker_id, part_no, sort_order, id`,
      args: chunk
    })
    out.push(...toPlain(res))
  }
  return out
}

// Every FFA the lab has actually recorded, newest first.
//
// A recipe's FFA % is typed in by hand, and the number being typed is a
// remembered average of what has been coming in — which is a reading the mill
// already took, load by load, and files against the tanker. This is that
// history handed back so the recipe can be set from it instead of from
// memory.
//
// Both sources, because "what came in" is not only tankers: a consignment
// invoice is material received with no tanker at all, and its readings hang
// on the invoice (order_quality). Leaving those out would quietly answer a
// narrower question than the one being asked.
//
// The date is the day the material was RECEIVED, not the day it loaded —
// falling back down the stages so a load still in transit sorts by the most
// recent thing known about it rather than dropping to the bottom.
export async function listFfaHistory(productId = 0, limit = 60): Promise<Row[]> {
  const pid = n(productId)
  const lim = Math.min(300, Math.max(1, n(limit) || 60))
  // BY SITE, not by company.
  //
  // Oil is received at a factory. Which company's books the invoice was raised
  // in is an accounting fact about the purchase, not a fact about the tanker
  // that pulled up at the gate — and a recipe is run on whatever is in the
  // tanks, whoever bought it. Scoped to the active company this list hid loads
  // that had physically arrived at the same site, so the FFA offered was an
  // average of some of the oil rather than of the oil.
  //
  // companiesOfFactory falls back to the active company alone where no factory
  // is assigned, so a database that has not been through that migration
  // behaves exactly as it did.
  const cids = await companiesOfFactory()
  const cph = cids.map(() => '?').join(', ')
  const res = await getClient().execute({
    sql: `
    SELECT * FROM (
      SELECT 'tanker' AS kind, pt.id AS id, pt.tanker_no AS ref,
             COALESCE(NULLIF(pt.empty_date, ''), NULLIF(pt.inside_factory_date, ''),
                      NULLIF(pt.outside_factory_date, ''), NULLIF(pt.transit_date, ''),
                      pt.loaded_date) AS received_date,
             pt.status AS status,
             s.name AS party, p.name AS product, p.code AS product_code,
             pt.oil_type_id AS product_id,
             COALESCE(pt.received_qty, pt.loaded_qty) AS qty, pt.uom AS uom,
             o.invoice_no AS invoice_no, tq.value AS ffa, tq.part_qty AS part_qty,
             co.name AS company
        FROM tanker_quality tq
        JOIN purchase_tankers pt ON pt.id = tq.tanker_id
        LEFT JOIN suppliers s ON s.id = pt.supplier_id
        LEFT JOIN products p ON p.id = pt.oil_type_id
        LEFT JOIN orders o ON o.id = pt.order_id
        LEFT JOIN companies co ON co.id = pt.company_id
       WHERE pt.company_id IN (${cph})
         AND UPPER(TRIM(tq.name)) = 'FFA'
         AND TRIM(COALESCE(tq.value, '')) <> ''
      UNION ALL
      SELECT 'consignment', o.id, o.invoice_no,
             COALESCE(NULLIF(o.delivered_date, ''), o.order_date),
             o.status,
             s.name, p.name, p.code, o.oil_type_id,
             COALESCE(o.received_qty, o.ordered_qty), o.uom, o.invoice_no, oq.value, oq.part_qty,
             co.name
        FROM order_quality oq
        JOIN orders o ON o.id = oq.order_id
        LEFT JOIN suppliers s ON s.id = o.supplier_id
        LEFT JOIN products p ON p.id = o.oil_type_id
        LEFT JOIN companies co ON co.id = o.company_id
       WHERE o.company_id IN (${cph})
         AND UPPER(TRIM(oq.name)) = 'FFA'
         AND TRIM(COALESCE(oq.value, '')) <> ''
    )
    WHERE (? = 0 OR product_id = ?)
    ORDER BY received_date DESC, id DESC
    LIMIT ?`,
    args: [...cids, ...cids, pid, pid, lim]
  })
  // A reading that is not a number is dropped here rather than in SQL: the
  // column is free text, and "23", "23.4%" and "approx 23" all arrive from the
  // same field. Anything with no number in it cannot be averaged and would
  // only sit in the list as a row that can be ticked but not used.
  const read: Row[] = toPlain(res)
    .map((r) => {
      const m = String(r.ffa ?? '').match(/-?\d+(\.\d+)?/)
      return { ...r, ffa_num: m ? Number(m[0]) : null }
    })
    .filter((r) => r.ffa_num != null && Number.isFinite(r.ffa_num as number))

  // A LOAD IS ONE LINE, WHATEVER IT WAS SAMPLED IN.
  //
  // A tanker that arrived as two parcels files two FFAs, and this list is
  // "loads that have come in" — so the two are blended back into the one load
  // they belong to rather than offered as two tickable rows. Weighted by each
  // parcel's own quantity, because that is what the blend in the tank actually
  // is; a parcel with no quantity recorded falls back to an equal voice.
  const byLoad = new Map<string, Row[]>()
  const order: string[] = []
  for (const r of read) {
    const k = `${String(r.kind)}:${String(r.id)}`
    if (!byLoad.has(k)) {
      byLoad.set(k, [])
      order.push(k)
    }
    ;(byLoad.get(k) as Row[]).push(r)
  }
  return order.map((k) => {
    const g = byLoad.get(k) as Row[]
    if (g.length === 1) return g[0]
    const w = g.map((r) => (n(r.part_qty) > 0 ? n(r.part_qty) : 0))
    const total = w.reduce((a, b) => a + b, 0)
    const blend =
      total > 0
        ? g.reduce((a, r, i) => a + n(r.ffa_num) * w[i], 0) / total
        : g.reduce((a, r) => a + n(r.ffa_num), 0) / g.length
    const ffa = Math.round(blend * 1000) / 1000
    return { ...g[0], ffa: String(ffa), ffa_num: ffa, parts: g.length }
  })
}

export async function advancePurchaseTanker(id: number, toStatus: string, data: Row): Promise<{ id: number }> {
  const c = getClient()
  const res = await c.execute({ sql: 'SELECT * FROM purchase_tankers WHERE id = ?', args: [id] })
  if (!res.rows.length) throw new Error('Tanker not found')
  const tanker = toPlain(res)[0]
  // ONE LORRY CARRYING SEVERAL BARGAINS' PARTS: a stage is the lorry's, so every
  // part moves with it. The received qty is shared out in proportion to what
  // each part loaded, and the gate is checked once, for the lorry.
  if (n(tanker.split_group) && !data._part) {
    const parts = toPlain(
      await c.execute({ sql: 'SELECT id, loaded_qty FROM purchase_tankers WHERE split_group = ? ORDER BY id', args: [n(tanker.split_group)] })
    )
    let shares: number[] = parts.map(() => n(data.received_qty))
    if (toStatus === 'empty') {
      const total = n(data.received_qty)
      const loaded = parts.reduce((t, p) => t + n(p.loaded_qty), 0)
      if (total <= 0 || total > loaded + 1e-6) throw new Error('Enter a valid empty quantity')
      // The gate may have weighed the lorry against any of its parts.
      const gates = (await Promise.all(parts.map((p) => tankerGateReceived(n(p.id))))).filter((g): g is number => g != null)
      const gateQty = gates.length ? gates.reduce((t, g) => t + g, 0) : null
      if (gateQty == null) throw new Error('No gate entry found for this tanker. Record the gate receipt first.')
      if (Math.abs(gateQty - total) > GATE_MATCH_BUFFER) {
        throw new Error(`Received qty (${total}) is more than ${GATE_MATCH_BUFFER} MT away from the gate received qty (${gateQty}) for this tanker.`)
      }
      // THE SHORTAGE WHERE THE USER PUT IT: each part's received qty, as typed
      // (all of it on one bargain, or split) — they must add up to the lorry's.
      const given = data.part_received && typeof data.part_received === 'object' ? (data.part_received as Record<string, unknown>) : null
      if (given && parts.every((p) => given[String(p.id)] != null && String(given[String(p.id)]) !== '')) {
        shares = parts.map((p) => Math.round(n(given[String(p.id)]) * 1000) / 1000)
        const sum = Math.round(shares.reduce((t, x) => t + x, 0) * 1000) / 1000
        if (Math.abs(sum - total) > 0.0005) throw new Error(`The received qty per bargain adds up to ${sum.toFixed(3)}, not the lorry's ${total.toFixed(3)}`)
        parts.forEach((p, i) => {
          if (shares[i] < 0 || shares[i] > n(p.loaded_qty) + 0.0005) throw new Error('A part cannot receive more than it loaded, or less than nothing')
        })
      } else {
        let left = total
        shares = parts.map((p, i) => {
          if (i === parts.length - 1) return Math.round(left * 1000) / 1000
          const s = Math.round(((total * n(p.loaded_qty)) / loaded) * 1000) / 1000
          left -= s
          return s
        })
      }
    }
    // THE SHORTAGE ON CHOSEN INVOICES: a part on two invoices takes each one's
    // received qty as typed (they add up to the part's). Else NULL = in proportion.
    const perInv = toStatus === 'empty' && data.invoice_received && typeof data.invoice_received === 'object' ? (data.invoice_received as Record<string, Record<string, unknown>>) : {}
    const invRows: { tid: number; oid: number; rec: number | null }[] = []
    if (toStatus === 'empty') {
      for (let i = 0; i < parts.length; i++) {
        const tid = n(parts[i].id)
        const tis = toPlain(await c.execute({ sql: 'SELECT order_id, qty FROM tanker_invoices WHERE tanker_id = ?', args: [tid] }))
        const got = perInv[String(tid)]
        const typed = tis.length > 1 && got && tis.every((t) => got[String(t.order_id)] != null && String(got[String(t.order_id)]) !== '')
        if (typed) {
          const vals = tis.map((t) => Math.round(n(got[String(t.order_id)]) * 1000) / 1000)
          const sum = Math.round(vals.reduce((t, x) => t + x, 0) * 1000) / 1000
          if (Math.abs(sum - shares[i]) > 0.0005) throw new Error(`A part's invoices add up to ${sum.toFixed(3)}, not its ${shares[i].toFixed(3)} received`)
          tis.forEach((t, j) => {
            if (vals[j] < 0 || vals[j] > n(t.qty) + 0.0005) throw new Error('An invoice cannot receive more than it was billed for, or less than nothing')
            invRows.push({ tid, oid: n(t.order_id), rec: vals[j] })
          })
        } else tis.forEach((t) => invRows.push({ tid, oid: n(t.order_id), rec: null }))
      }
      // Written before the parts move, so the invoices' totals read them.
      for (const r of invRows) await c.execute({ sql: 'UPDATE tanker_invoices SET received_qty = ? WHERE tanker_id = ? AND order_id = ?', args: [r.rec, r.tid, r.oid] })
    }
    for (let i = 0; i < parts.length; i++) {
      await advancePurchaseTanker(n(parts[i].id), toStatus, { ...data, received_qty: shares[i], _part: true })
    }
    return { id }
  }
  const current = TANKER_STAGES.indexOf(String(tanker.status))
  const target = TANKER_STAGES.indexOf(toStatus)
  if (target !== current + 1) throw new Error('That is not the next tanker stage')

  // The new stage's date can never fall before an earlier stage's date.
  assertStageDateOrder({
    loaded_date: data.loaded_date ?? tanker.loaded_date,
    transit_date: data.transit_date ?? tanker.transit_date,
    outside_factory_date: data.outside_factory_date ?? tanker.outside_factory_date,
    inside_factory_date: data.inside_factory_date ?? tanker.inside_factory_date,
    empty_date: data.empty_date ?? tanker.empty_date
  })

  if (toStatus === 'loaded') {
    // SPLIT ACROSS BARGAINS (any supplier): the other parts come off the load;
    // this tanker keeps the rest on its own bargain.
    const splitParts = (Array.isArray(data.split_parts) ? (data.split_parts as Row[]) : [])
      .map((p) => ({ bargain_id: n(p.bargain_id), qty: Math.round(n(p.qty) * 1000) / 1000 }))
      .filter((p) => p.bargain_id && p.qty > 0)
    const qty = Math.round((n(data.loaded_qty) - splitParts.reduce((t, p) => t + p.qty, 0)) * 1000) / 1000
    if (qty <= 0) throw new Error(splitParts.length ? 'The parts on other bargains take the whole load — leave some on this bargain' : 'Enter the actual loaded quantity')
    // Every part's bargain checked before anything is written.
    const partBargains = new Map<number, Row>()
    for (const p of splitParts) {
      const b = toPlain(
        await c.execute({
          sql: `SELECT b.id, b.supplier_id, b.oil_type_id, b.uom, b.bargain_no,
                  b.qty
                    - COALESCE((SELECT SUM(loaded_qty - COALESCE(extra_qty, 0)) FROM purchase_tankers WHERE bargain_id = b.id), 0)
                    - COALESCE((SELECT SUM(extra_qty) FROM purchase_tankers WHERE extra_bargain_id = b.id), 0)
                    - COALESCE((SELECT SUM(ordered_qty) FROM orders WHERE bargain_id = b.id AND is_consignment = 1), 0) AS balance
                FROM bargains b WHERE b.id = ?`,
          args: [p.bargain_id]
        })
      )[0]
      if (!b) throw new Error('A bargain picked for a part was not found')
      if (p.qty > n(b.balance) + 1e-6) throw new Error(`${String(b.bargain_no)} has only ${n(b.balance).toFixed(3)} left for its ${p.qty.toFixed(3)} part`)
      partBargains.set(p.bargain_id, b)
    }
    // Tanker number is mandatory at loading (it may have been left blank when the
    // tanker was sent to the supplier). Take the value entered now, else keep any
    // existing one; blank is not allowed past this stage.
    const tankerNo = String(data.tanker_no ?? tanker.tanker_no ?? '').trim()
    if (!tankerNo) throw new Error('Tanker number is required at loading')
    // The bargain may be switched at loading time (defaults to the one chosen
    // when the tanker was sent). Balance is validated against the final choice.
    const bargainId = data.bargain_id ? n(data.bargain_id) : n(tanker.bargain_id)
    if (splitParts.some((p) => p.bargain_id === bargainId)) throw new Error("A part can't go on this tanker's own bargain — change the loaded qty instead")
    const balance = await c.execute({
      sql: `SELECT b.qty
              - COALESCE((SELECT SUM(loaded_qty - COALESCE(extra_qty, 0)) FROM purchase_tankers WHERE bargain_id = b.id AND id != ?), 0)
              - COALESCE((SELECT SUM(extra_qty) FROM purchase_tankers WHERE extra_bargain_id = b.id AND id != ?), 0)
            AS balance
            FROM bargains b WHERE b.id = ?`,
      args: [id, id, bargainId]
    })
    if (!balance.rows.length) throw new Error('Bargain not found')
    const bal = n(balance.rows[0].balance)
    // Trucks sometimes take on more than the bargain has left. With the user's
    // confirmation the excess is either (a) allocated to another EXISTING open
    // bargain (same supplier/oil), or (b) booked as its own new bargain line.
    // Either way this tanker's consumption is split across the two bargains.
    let extraBargainId: number | null = null
    let extraQty = 0
    if (qty > bal + 1e-6) {
      if (!data.allow_excess) {
        throw new Error(`Loaded qty exceeds the bargain balance (${bal.toFixed(3)})`)
      }
      extraQty = Math.round((qty - Math.max(bal, 0)) * 1000) / 1000
      const oRes = await c.execute({ sql: 'SELECT * FROM bargains WHERE id = ?', args: [bargainId] })
      if (!oRes.rows.length) throw new Error('Bargain not found')
      const orig = toPlain(oRes)[0]

      if (data.expand_bargain) {
        // (c) Grow THIS bargain by the excess so the whole load stays on one
        // bargain (logged as a dated Addition at the bargain's own rate). No
        // split — the full qty consumes from bargainId.
        await adjustBargainQty(
          bargainId,
          extraQty,
          `Extra ${extraQty.toFixed(3)} ${orig.uom} on tanker ${tanker.tanker_no || id} at loading`,
          String(data.loaded_date || '').slice(0, 10) || undefined
        )
        extraBargainId = null
        extraQty = 0
      } else if (data.extra_bargain_id) {
        // (a) Use the next available bargain — must be a different bargain with
        // enough balance for the excess quantity.
        const chosenId = n(data.extra_bargain_id)
        if (chosenId === bargainId) throw new Error('The excess bargain must be different from the loading bargain')
        const chRes = await c.execute({
          sql: `SELECT b.id, b.supplier_id, b.oil_type_id,
                  b.qty
                    - COALESCE((SELECT SUM(loaded_qty - COALESCE(extra_qty, 0)) FROM purchase_tankers WHERE bargain_id = b.id AND id != ?), 0)
                    - COALESCE((SELECT SUM(extra_qty) FROM purchase_tankers WHERE extra_bargain_id = b.id AND id != ?), 0)
                    - COALESCE((SELECT SUM(ordered_qty) FROM orders WHERE bargain_id = b.id AND is_consignment = 1), 0)
                  AS balance
                FROM bargains b WHERE b.id = ?`,
          args: [id, id, chosenId]
        })
        if (!chRes.rows.length) throw new Error('Selected bargain not found')
        const ch = chRes.rows[0]
        if (n(ch.supplier_id) !== n(orig.supplier_id) || n(ch.oil_type_id) !== n(orig.oil_type_id)) {
          throw new Error('The excess bargain must be for the same supplier and oil')
        }
        if (extraQty > n(ch.balance) + 1e-6) {
          throw new Error(`The selected bargain has only ${n(ch.balance).toFixed(3)} balance for the ${extraQty.toFixed(3)} excess`)
        }
        extraBargainId = chosenId
      } else {
        // (b) Book the excess as a brand-new bargain line (optional rate).
        const duty = n(orig.duty)
        const hasRate = data.excess_rate !== undefined && data.excess_rate !== null && data.excess_rate !== ''
        const baseRate = hasRate ? n(data.excess_rate) - duty : n(orig.base_rate)
        const created = await createBargain({
          bargain_date: String(data.loaded_date || '').slice(0, 10) || String(orig.bargain_date),
          supplier_id: orig.supplier_id,
          broker_id: orig.broker_id,
          oil_type_id: orig.oil_type_id,
          bargain_type: orig.bargain_type,
          qty: extraQty,
          uom: orig.uom,
          base_rate: baseRate,
          duty,
          allowed_shortage_pct: orig.allowed_shortage_pct
        })
        extraBargainId = created.id
      }
    }
    // Loading STOPS at Loaded. It used to stamp transit_date and jump straight
    // to In transit, which skipped the transit step altogether — and with it
    // the transporter rate that step asks for. Sending the tanker on its way is
    // now its own deliberate step.
    //
    // The source / port IS captured here, because it is known at loading — but
    // not the expected delivery date, which counts transit days from the day the
    // tanker actually departs, and that is the transit step's business.
    const loadSourceId = data.source_id ? n(data.source_id) : (tanker.source_id ?? null)
    await c.execute({
      sql: `UPDATE purchase_tankers SET status = 'loaded', tanker_no = ?, bargain_id = ?, loaded_date = ?, loaded_qty = ?,
            payment_mode = ?, source_id = ?, extra_bargain_id = ?, extra_qty = ?
            WHERE id = ?`,
      args: [
        tankerNo,
        bargainId,
        data.loaded_date || null,
        qty,
        data.payment_mode === 'supplier_finance' ? 'supplier_finance' : 'paid_by_us',
        loadSourceId,
        extraBargainId,
        extraQty,
        id
      ]
    })
    if (splitParts.length) {
      for (const p of splitParts) {
        const b = partBargains.get(p.bargain_id)!
        await c.execute({
          sql: `INSERT INTO purchase_tankers (tanker_no, bargain_id, supplier_id, oil_type_id, loaded_date, loaded_qty, uom, payment_mode, status, source_id, company_id, condition, split_group)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'loaded', ?, ?, ?, ?)`,
          args: [
            tankerNo,
            p.bargain_id,
            n(b.supplier_id),
            n(b.oil_type_id),
            data.loaded_date || null,
            p.qty,
            String(b.uom || tanker.uom || 'MT'),
            data.payment_mode === 'supplier_finance' ? 'supplier_finance' : 'paid_by_us',
            loadSourceId,
            tanker.company_id ?? null,
            tanker.condition ?? null,
            id
          ]
        })
      }
      await c.execute({ sql: 'UPDATE purchase_tankers SET split_group = ? WHERE id = ?', args: [id, id] })
    }
  } else if (toStatus === 'transit') {
    // Keep what loading captured when this step leaves the field alone —
    // reading a blank as "no source" silently discarded it.
    const sourceId = data.source_id ? n(data.source_id) : (tanker.source_id ?? null)
    const transitDate = String(data.transit_date || '')
    let expected: string | null = null
    if (sourceId && transitDate) {
      const src = await c.execute({ sql: 'SELECT transit_days FROM sources WHERE id = ?', args: [sourceId] })
      const d = new Date(transitDate)
      d.setDate(d.getDate() + n(src.rows[0]?.transit_days))
      expected = d.toISOString().slice(0, 10)
    }
    // The freight rate is agreed when the tanker is sent on its way, not when
    // it is emptied weeks later, so it is captured here. On an EX load the
    // freight is ours to pay and there is no rate to fall back on, so it is
    // required; on DLD the supplier carries it and the field is ignored.
    const bt = tanker.bargain_id
      ? (await c.execute({ sql: 'SELECT bargain_type FROM bargains WHERE id = ?', args: [n(tanker.bargain_id)] })).rows[0]?.bargain_type
      : null
    const isEx = tankerIsEx(data.condition !== undefined ? data.condition : tanker.condition, bt)
    const rate = n(data.transport_rate_per_ton)
    const transporterId = data.transporter_id ? n(data.transporter_id) : (tanker.transporter_id ?? null)
    // No freight on an EX load is allowed, but only SAID. "Supplier's own
    // lorry", "freight is in the invoice rate" — a zero with a reason is a
    // decision the register can carry. A bare zero is a skipped field.
    const freightRemark = String(data.freight_remark || '').trim()
    if (isEx && rate <= 0 && !freightRemark) {
      throw new Error(
        `Tanker ${tanker.tanker_no} is on EX terms. Enter the transporter rate per ${String(tanker.uom || 'MT')}, or put 0 and say why there is no freight.`
      )
    }
    // The lorry receipt. Issued with the consignment, so it is captured here
    // with the transit date rather than asked for again at the gate. Same rule
    // as the source above: a field the caller left out keeps what it had, so a
    // step that does not mention it cannot erase it.
    const lrNo =
      data.lr_no !== undefined ? String(data.lr_no || '').trim() || null : (tanker.lr_no ?? null)
    const sets = ["status = 'transit'", 'transit_date = ?', 'source_id = ?', 'expected_delivery_date = ?', 'lr_no = ?']
    const args: (string | number | null)[] = [transitDate || null, sourceId, expected, lrNo]
    if (isEx) {
      sets.push('transport_rate_per_ton = ?', 'transporter_id = ?', 'freight_remark = ?')
      args.push(rate, transporterId, rate > 0 ? null : freightRemark || null)
    }
    args.push(id)
    await c.execute({
      sql: `UPDATE purchase_tankers SET ${sets.join(', ')} WHERE id = ?`,
      args
    })
  } else if (toStatus === 'outside_factory') {
    // Invoice gate: a loaded tanker must be billed on a purchase invoice
    // before it can move past transit.
    if (!tanker.order_id) {
      throw new Error(
        `Tanker ${tanker.tanker_no} is not billed yet. Create the purchase invoice first, then move it further.`
      )
    }
    await c.execute({
      sql: "UPDATE purchase_tankers SET status = 'outside_factory', outside_factory_date = ? WHERE id = ?",
      args: [data.outside_factory_date || null, id]
    })
  } else if (toStatus === 'inside_factory') {
    await c.execute({
      sql: "UPDATE purchase_tankers SET status = 'inside_factory', inside_factory_date = ? WHERE id = ?",
      args: [data.inside_factory_date || null, id]
    })
  } else if (toStatus === 'empty') {
    // A trading company's tanker is sold on as it is emptied — the buyer and
    // its purchase invoice number are asked first, before anything is written.
    const { assertOnwardSale } = await import('./onwardSale')
    await assertOnwardSale(tanker, data)
    // Only when the caller actually sent readings. The Empty form no longer
    // collects them — they are entered from the register whenever the lab
    // result comes back — so an unconditional save here would DELETE what was
    // recorded the moment somebody reverted and re-advanced the tanker.
    if (Array.isArray(data.quality)) await saveTankerQuality(id, data.quality as Row[])
    const receivedQty = n(data.received_qty)
    if (receivedQty <= 0 || receivedQty > n(tanker.loaded_qty) + 1e-6) throw new Error('Enter a valid empty quantity')
    // Cross-check against the gate-recorded received quantity for this tanker,
    // allowing a 1 MT operational buffer between weighbridge and receipt.
    const gateQty = data._part ? receivedQty : await tankerGateReceived(id)
    if (gateQty == null) {
      throw new Error('No gate entry found for this tanker. Record the gate receipt first.')
    }
    if (Math.abs(gateQty - receivedQty) > GATE_MATCH_BUFFER) {
      throw new Error(
        `Received qty (${receivedQty}) is more than ${GATE_MATCH_BUFFER} MT away from the gate received qty (${gateQty}) for this tanker.`
      )
    }
    const bargain = await c.execute({
      sql: 'SELECT bargain_type, rate_per_uom, allowed_shortage_pct FROM bargains WHERE id = ?',
      args: [n(tanker.bargain_id)]
    })
    const b = bargain.rows[0] || {}
    // The tanker's own EX/DLD choice wins over the bargain's when one was made.
    const isEx = tankerIsEx(tanker.condition, b.bargain_type)
    const rate = isEx ? n(data.transport_rate_per_ton) : 0
    // On received qty, not loaded — see the note on the edit path.
    const transport = receivedQty * rate
    // Shortage tolerance: the purchase's own % (set at purchase creation when a
    // transporter is attached) wins; else the bargain's; else the global default.
    let pct = b.allowed_shortage_pct == null
      ? n((await getSetting('allowed_shortage_pct')) ?? '0')
      : n(b.allowed_shortage_pct)
    if (tanker.order_id) {
      const ord = await c.execute({
        sql: 'SELECT allowed_shortage_pct FROM orders WHERE id = ?',
        args: [n(tanker.order_id)]
      })
      if (ord.rows.length && ord.rows[0].allowed_shortage_pct != null) {
        pct = n(ord.rows[0].allowed_shortage_pct)
      }
    }
    const shortage = Math.max(0, n(tanker.loaded_qty) - receivedQty)
    const excess = Math.max(0, shortage - (n(tanker.loaded_qty) * pct) / 100)
    // Docked from the freight, so with no freight there is nothing to dock it
    // from. An EX tanker that moved with no rate agreed — and said why, at the
    // transit step — is not charged a shortage against a transporter who is
    // not being paid. Read off the row as a fallback: the rate was agreed at
    // transit and need not be re-sent here.
    const agreedRate = n(data.transport_rate_per_ton ?? tanker.transport_rate_per_ton)
    const penalty = isEx && agreedRate > 0 ? excess * (await shortageOilRate(tanker.order_id, n(b.rate_per_uom))) : 0
    const transporterId = isEx ? n(data.transporter_id) : null
    await c.execute({
      sql: `UPDATE purchase_tankers SET status = 'empty', empty_date = ?, received_qty = ?,
            transporter_id = ?, transport_rate_per_ton = ?, transport_amount = ?,
            shortage_charge_amount = ?, krfl_weighment_doc_no = ?, krfl_weighment_photo = ?,
            outside_weighment_doc_no = ?, outside_weighment_photo = ? WHERE id = ?`,
      args: [
        data.empty_date || null,
        receivedQty,
        transporterId,
        rate,
        transport,
        penalty,
        data.krfl_weighment_doc_no || null,
        data.krfl_weighment_photo || null,
        data.outside_weighment_doc_no || null,
        data.outside_weighment_photo || null,
        id
      ]
    })
    if (tanker.order_id && transporterId && !(await freightPaidToSupplier(n(tanker.order_id)))) {
      await c.execute({
        sql: `INSERT INTO transporter_ledger
          (transporter_id, order_id, entry_date, entry_type, amount, note, company_id)
          VALUES (?, ?, ?, 'freight', ?, ?, (SELECT company_id FROM orders WHERE id = ?))`,
        args: [transporterId, n(tanker.order_id), data.empty_date || null, transport - penalty,
          `Tanker ${tanker.tanker_no}: freight less shortage`, n(tanker.order_id)]
      })
    }
  }
  if (tanker.order_id) await syncTankerOrders(n(tanker.id), tanker.order_id)
  if (toStatus === 'empty') {
    const { raiseOnwardSale } = await import('./onwardSale')
    await raiseOnwardSale(id, data)
  }
  return { id }
}

// Advance an order one stage along the tanker lifecycle. Only the immediate
// next stage is allowed (no skipping). The 'received' stage does the weighing,
// shortage and transporter-ledger work.
export async function advanceOrder(
  id: number,
  toStatus: string,
  data: Row
): Promise<{ id: number }> {
  const c = getClient()
  const ordRes = await c.execute({ sql: 'SELECT * FROM orders WHERE id = ?', args: [id] })
  if (!ordRes.rows.length) throw new Error('Order not found')
  const order = toPlain(ordRes)[0] as Row

  const ci = STAGES.indexOf(String(order.status))
  const ti = STAGES.indexOf(toStatus)
  if (ti < 0 || ti !== ci + 1) throw new Error('That step is not the next stage for this order')

  const sets: string[] = ['status = ?']
  const args: InValue[] = [toStatus]

  if (toStatus === 'at_port') {
    sets.push('port_entry_date = ?')
    args.push(data.port_entry_date || null)
    if (data.tanker_no !== undefined) {
      sets.push('tanker_no = ?')
      args.push(data.tanker_no || null)
    }
  } else if (toStatus === 'payment_cleared') {
    const financed = !!data.financed_by_party
    const pcDate = (data.payment_cleared_date as string) || null
    // Credit-period interest: charged only on days beyond the credit period, and
    // only for suppliers who DON'T already bill interest in the invoice
    // (adds_interest). Skipped entirely when the party financed it.
    const supplier = await getSupplier(n(order.supplier_id))
    let interestDays = 0
    let interestAmt = 0
    if (
      !financed &&
      supplier &&
      !supplier.adds_interest &&
      n(supplier.interest_pct) > 0 &&
      pcDate &&
      order.order_date
    ) {
      const days = Math.round(
        (new Date(pcDate).getTime() - new Date(String(order.order_date)).getTime()) / 86400000
      )
      interestDays = Math.max(0, days - n(supplier.credit_period_days))
      interestAmt = (n(order.net_amount) * n(supplier.interest_pct) * interestDays) / (100 * 365)
    }
    await c.execute({
      sql: `UPDATE orders SET status = 'payment_cleared', payment_cleared_date = ?, financed_by_party = ?,
            credit_interest_days = ?, credit_interest_amount = ? WHERE id = ?`,
      args: [pcDate, financed ? 1 : 0, interestDays, interestAmt, id]
    })
    await c.execute({
      sql: "DELETE FROM supplier_ledger WHERE order_id = ? AND entry_type = 'interest'",
      args: [id]
    })
    if (interestAmt > 0) {
      await c.execute({
        sql: `INSERT INTO supplier_ledger (supplier_id, order_id, entry_date, entry_type, amount, note, company_id)
              VALUES (?, ?, ?, 'interest', ?, ?, (SELECT company_id FROM orders WHERE id = ?))`,
        args: [
          n(order.supplier_id),
          id,
          pcDate,
          interestAmt,
          `Interest for ${interestDays} days beyond credit period`,
          id
        ]
      })
    }
    return { id }
  } else if (toStatus === 'in_transit') {
    const sourceId = data.source_id ? Number(data.source_id) : null
    const dispatch = (data.dispatch_date as string) || null
    let expected: string | null = null
    if (sourceId && dispatch) {
      const s = await c.execute({
        sql: 'SELECT transit_days FROM sources WHERE id = ?',
        args: [sourceId]
      })
      const days = s.rows.length ? n(s.rows[0].transit_days) : 0
      const d = new Date(dispatch)
      d.setDate(d.getDate() + days)
      expected = d.toISOString().slice(0, 10)
    }
    sets.push('dispatch_date = ?', 'source_id = ?', 'expected_delivery_date = ?')
    args.push(dispatch, sourceId, expected)
  } else if (toStatus === 'outside_factory') {
    sets.push('outside_factory_date = ?')
    args.push(data.outside_factory_date || null)
  } else if (toStatus === 'inside_factory') {
    sets.push('inside_factory_date = ?')
    args.push(data.inside_factory_date || null)
  } else if (toStatus === 'received') {
    const isEx = !isDelivered(order.bargain_type)
    const orderedQty = n(order.ordered_qty)
    const receivedQty = n(data.received_qty)
    const bargainRate = n(order.bargain_rate)
    const transportRate = isEx ? n(data.transport_rate_per_ton) : 0
    // On received qty, like the tanker paths — freight follows what arrived.
    const transportAmount = isEx ? receivedQty * transportRate : 0

    let pct = n((await getSetting('allowed_shortage_pct')) ?? '0')
    if (order.bargain_id) {
      const b = await c.execute({
        sql: 'SELECT allowed_shortage_pct FROM bargains WHERE id = ?',
        args: [Number(order.bargain_id)]
      })
      const bp = b.rows.length ? b.rows[0].allowed_shortage_pct : null
      if (bp != null) pct = Number(bp)
    }
    // the purchase's own tolerance (captured at creation) wins over both
    if (order.allowed_shortage_pct != null) pct = Number(order.allowed_shortage_pct)
    const allowedQty = (orderedQty * pct) / 100
    const actualShortage = Math.max(0, orderedQty - receivedQty)
    const excessShortage = Math.max(0, actualShortage - allowedQty)
    // A shortage is DOCKED FROM THE FREIGHT, so with no freight there is
    // nothing to dock it from. A tanker that came with no rate agreed used to
    // be charged the shortage anyway — against a transporter who was never
    // going to be paid a rupee.
    const shortageCharge = isEx && transportRate > 0 ? excessShortage * (n(order.adjusted_rate) || n(order.invoice_rate) || bargainRate) : 0
    const transporterId = isEx ? n(data.transporter_id) : null

    sets.push(
      'received_date = ?',
      'received_qty = ?',
      'transporter_id = ?',
      'transport_rate_per_ton = ?',
      'transport_amount = ?',
      'allowed_shortage_pct = ?',
      'allowed_shortage_qty = ?',
      'actual_shortage_qty = ?',
      'excess_shortage_qty = ?',
      'shortage_charge_amount = ?'
    )
    args.push(
      data.received_date || null,
      receivedQty,
      transporterId,
      transportRate,
      transportAmount,
      pct,
      allowedQty,
      actualShortage,
      excessShortage,
      shortageCharge
    )
    args.push(id)
    await c.execute({ sql: `UPDATE orders SET ${sets.join(', ')} WHERE id = ?`, args })

    await c.execute({
      sql: "DELETE FROM transporter_ledger WHERE order_id = ? AND entry_type IN ('freight','shortage_penalty')",
      args: [id]
    })
    if (isEx && transporterId && !n(order.freight_paid_to_supplier)) {
      await c.execute({
        sql: `INSERT INTO transporter_ledger (transporter_id, order_id, entry_date, entry_type, amount, note, company_id)
              VALUES (?, ?, ?, 'freight', ?, 'Freight earned', (SELECT company_id FROM orders WHERE id = ?))`,
        args: [transporterId, id, data.received_date || null, transportAmount, id]
      })
      if (shortageCharge > 0) {
        await c.execute({
          sql: `INSERT INTO transporter_ledger (transporter_id, order_id, entry_date, entry_type, amount, note, company_id)
                VALUES (?, ?, ?, 'shortage_penalty', ?, ?, (SELECT company_id FROM orders WHERE id = ?))`,
          args: [
            transporterId,
            id,
            data.received_date || null,
            -shortageCharge,
            `Shortage ${excessShortage.toFixed(3)} ${order.uom} beyond ${pct}% tolerance`,
            id
          ]
        })
      }
    }
    return { id }
  }

  args.push(id)
  await c.execute({ sql: `UPDATE orders SET ${sets.join(', ')} WHERE id = ?`, args })
  return { id }
}

// --- ledgers ---

export async function listSupplierLedger(): Promise<Row[]> {
  const res = await getClient().execute({
    args: [getActiveCompanyId()],
    sql: `
    SELECT l.*, s.name AS supplier_name, o.invoice_no
    FROM supplier_ledger l
    LEFT JOIN suppliers s ON s.id = l.supplier_id
    LEFT JOIN orders o ON o.id = l.order_id
    WHERE l.company_id = ?
    ORDER BY l.id DESC
  `
  })
  return toPlain(res)
}

export async function listTransporterLedger(): Promise<Row[]> {
  const res = await getClient().execute({
    args: [getActiveCompanyId()],
    sql: `
    SELECT l.*, t.name AS transporter_name, o.invoice_no
    FROM transporter_ledger l
    LEFT JOIN transporters t ON t.id = l.transporter_id
    LEFT JOIN orders o ON o.id = l.order_id
    WHERE l.company_id = ?
    ORDER BY l.id DESC
  `
  })
  return toPlain(res)
}

// Manual ledger entry (opening balance, advance, adjustment) — Tally style.
// Stored signed: credit (we owe the party) positive, debit negative.
export async function addLedgerEntry(d: Row): Promise<{ id: number }> {
  const partyType =
    d.party_type === 'transporter'
      ? 'transporter'
      : d.party_type === 'customer'
        ? 'customer'
        : 'supplier'
  const table =
    partyType === 'supplier'
      ? 'supplier_ledger'
      : partyType === 'transporter'
        ? 'transporter_ledger'
        : 'customer_ledger'
  const col =
    partyType === 'supplier'
      ? 'supplier_id'
      : partyType === 'transporter'
        ? 'transporter_id'
        : 'customer_id'
  const amount = n(d.cr) - n(d.dr)
  const res = await getClient().execute({
    sql: `INSERT INTO ${table} (${col}, order_id, entry_date, entry_type, amount, note, company_id)
          VALUES (?, NULL, ?, ?, ?, ?, ?)`,
    args: [n(d.party_id), d.entry_date, d.entry_type || 'manual', amount, d.note || null, getActiveCompanyId()]
  })
  return { id: Number(res.lastInsertRowid) }
}

// Only manual entries can be deleted (auto entries are owned by orders/payments).
export async function deleteLedgerEntry(partyType: string, id: number): Promise<{ id: number }> {
  const table =
    partyType === 'transporter'
      ? 'transporter_ledger'
      : partyType === 'customer'
        ? 'customer_ledger'
        : 'supplier_ledger'
  await getClient().execute({
    sql: `DELETE FROM ${table} WHERE id = ? AND entry_type IN ('opening','advance','adjustment','manual','general','dr_note','cr_note')`,
    args: [id]
  })
  return { id }
}

export async function recordSupplierPayment(data: Row): Promise<{ id: number }> {
  const res = await getClient().execute({
    sql: `INSERT INTO supplier_ledger (supplier_id, order_id, entry_date, entry_type, amount, note, company_id)
          VALUES (?, ?, ?, 'payment', ?, ?, ?)`,
    args: [
      n(data.supplier_id),
      data.order_id ? n(data.order_id) : null,
      data.entry_date,
      -Math.abs(n(data.amount)),
      data.note || 'Payment',
      getActiveCompanyId()
    ]
  })
  return { id: Number(res.lastInsertRowid) }
}

/**
 * THE INTEREST ON A PURCHASE, IN RUPEES — for the ledger's columnar view.
 *
 * The invoice prices interest into its rate, line by line: each bargain line
 * carries its own additional interest per MT (or the invoice's, where none is
 * set) and its own interest days, exactly as computeMoney prices them. This
 * gives the amount that adds up to — Σ (additional ₹/MT + days interest ₹/MT)
 * × that line's quantity — plus any supplier credit interest. An invoice on
 * two bargains carries its interest per bargain, so reading the invoice-level
 * field alone (as the column once did) showed nothing for it; and that field
 * is a rate per MT, not an amount.
 */
export async function orderInterestAmounts(orderIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>()
  const ids = [...new Set(orderIds.map((x) => n(x)).filter((x) => x > 0))]
  if (!ids.length) return out
  const c = getClient()
  const ph = ids.map(() => '?').join(',')
  const orders = toPlain(
    await c.execute({
      sql: `SELECT o.id, o.bargain_id, o.bargain_rate, o.ordered_qty, o.gst_pct, o.interest_pct, o.interest_days,
                   o.additional_interest, o.credit_interest_amount, COALESCE(s.adds_interest, 0) AS adds_interest
              FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id
             WHERE o.id IN (${ph})`,
      args: ids
    })
  )
  const overrides = toPlain(
    await c.execute({ sql: `SELECT order_id, bargain_id, additional_interest, interest_days FROM order_bargain_interest WHERE order_id IN (${ph})`, args: ids })
  )
  await ensureTankerInvoices()
  const tankers = toPlain(await c.execute({ sql: `SELECT a.tanker_id AS id, a.order_id FROM ${ALLOC} a WHERE a.order_id IN (${ph})`, args: ids }))
  const split = toPlain(
    await c.execute({
      sql: `SELECT ob.order_id, ob.bargain_id, ob.qty, b.rate_per_uom AS rate
              FROM order_bargains ob LEFT JOIN bargains b ON b.id = ob.bargain_id WHERE ob.order_id IN (${ph})`,
      args: ids
    })
  )
  for (const o of orders) {
    const id = n(o.id)
    let lines: { rate: number; qty: number; bargainId: number }[] = []
    const tIds = tankers.filter((t) => n(t.order_id) === id).map((t) => n(t.id))
    if (tIds.length) lines = await bargainLinesForTankers(tIds, { orderId: id })
    if (!lines.length) {
      lines = split.filter((s) => n(s.order_id) === id).map((s) => ({ rate: n(s.rate), qty: n(s.qty), bargainId: n(s.bargain_id) }))
    }
    if (!lines.length) lines = [{ rate: n(o.bargain_rate), qty: n(o.ordered_qty), bargainId: n(o.bargain_id) }]
    const pct = n(o.adds_interest) ? n(o.interest_pct) : 0
    const k = (1 + n(o.gst_pct) / 100) * (pct / 100)
    let amt = 0
    if (lines.length === 1) {
      // One line: priced off the invoice's own figures, as computeMoney does.
      const ov = overrides.find((x) => n(x.order_id) === id)
      const addl = n(o.additional_interest) || (ov ? n(ov.additional_interest) : 0)
      const days = n(o.interest_days)
      amt = (addl + n(o.bargain_rate) * k * (days / 365)) * n(o.ordered_qty)
    } else {
      for (const l of lines) {
        const ov = overrides.find((x) => n(x.order_id) === id && n(x.bargain_id) === l.bargainId)
        const addl = ov && ov.additional_interest != null ? n(ov.additional_interest) : n(o.additional_interest)
        const days = ov && n(ov.interest_days) ? n(ov.interest_days) : n(o.interest_days)
        amt += (addl + l.rate * k * (days / 365)) * l.qty
      }
    }
    amt += n(o.credit_interest_amount)
    out.set(id, Math.round(amt * 100) / 100)
  }
  return out
}
