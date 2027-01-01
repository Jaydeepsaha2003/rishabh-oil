import type { ResultSet } from '@libsql/client'
import { ALLOC } from './tankerAlloc'
import { getClient, todayISO } from './db'
import { assertAdmin, visibleFrom } from './access-gate'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

function toPlain(res: ResultSet): Row[] {
  return res.rows.map((r) => {
    const o: Row = {}
    for (const col of res.columns) o[col] = (r as unknown as Row)[col]
    return o
  })
}

// Local wall-clock HH:MM — a gate time is read off the barrier, not off UTC.
function nowHHMM(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function n(v: unknown): number {
  const x = Number(v)
  return Number.isFinite(x) ? x : 0
}

export async function listGateEntries(): Promise<Row[]> {
  // A user given a day count on Gate Entry sees only that many days back. The
  // bound is applied in SQL so the older rows are never fetched, let alone
  // rendered.
  //
  // But an UNFINISHED entry is never hidden, however old. A tanker still
  // waiting to be weighed is today's problem whenever it arrived, and a window
  // that hid it would strand the work rather than shorten the history — the
  // desk would see "no tankers waiting for weight" while three sat in the yard.
  //
  // Same rule the tanker register follows: the window hides what is done, never
  // what is outstanding.
  const from = await visibleFrom('gateEntry')
  const res = await getClient().execute({
    args: from ? [from] : [],
    sql: `
    SELECT g.*, p.code AS oil_code, p.name AS oil_name,
           b.bargain_no, COALESCE(ds.name, s.name, dc.name) AS supplier_name,
           dc.name AS gate_customer_name,
           COALESCE(sl.invoice_no, (SELECT invoice_no FROM sales WHERE invoice_group = g.invoice_group LIMIT 1)) AS sale_invoice,
           COALESCE((SELECT m.name FROM customers cc JOIN customers m ON m.id = CASE WHEN cc.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(cc.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM customers mm WHERE mm.id = cc.linked_party_id), ''))) THEN cc.linked_party_id ELSE cc.id END WHERE cc.id = COALESCE(sl.customer_id, (SELECT customer_id FROM sales WHERE invoice_group = g.invoice_group LIMIT 1))), sl.customer, (SELECT customer FROM sales WHERE invoice_group = g.invoice_group LIMIT 1)) AS sale_customer,
           -- A vehicle can carry several invoices out; the register names them
           -- all rather than only the one written on the entry.
           (SELECT COUNT(*) FROM gate_entry_sales gs WHERE gs.gate_entry_id = g.id) AS sale_count,
           (SELECT GROUP_CONCAT(x.invoice_no, ', ') FROM gate_entry_sales gs
              JOIN sales x ON x.id = gs.sale_id WHERE gs.gate_entry_id = g.id) AS sale_invoices
    -- The gate sees the MAIN party (DIL EXIM), never a sub-ledger (DIL EXIM –
    -- RAJKOT): the joins below resolve every party through linked_party_id.
    FROM gate_entries g
    LEFT JOIN products p ON p.id = g.oil_type_id
    LEFT JOIN purchase_tankers pt ON pt.id = g.tanker_id
    LEFT JOIN bargains b ON b.id = pt.bargain_id
    LEFT JOIN suppliers s ON s.id = (SELECT CASE WHEN x.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(x.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM suppliers mm WHERE mm.id = x.linked_party_id), ''))) THEN x.linked_party_id ELSE x.id END FROM suppliers x WHERE x.id = pt.supplier_id)
    LEFT JOIN suppliers ds ON ds.id = (SELECT CASE WHEN x.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(x.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM suppliers mm WHERE mm.id = x.linked_party_id), ''))) THEN x.linked_party_id ELSE x.id END FROM suppliers x WHERE x.id = g.supplier_id)
    LEFT JOIN customers dc ON dc.id = (SELECT CASE WHEN x.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(x.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM customers mm WHERE mm.id = x.linked_party_id), ''))) THEN x.linked_party_id ELSE x.id END FROM customers x WHERE x.id = g.customer_id)
    LEFT JOIN sales sl ON sl.id = g.sale_id
    ${/* Compared directly, not through substr(): a function around the column
          makes the whole thing unindexable, and a plain string compare is
          correct anyway since the dates sort lexicographically. */ ''}
    ${from ? "WHERE (g.entry_date >= ? OR COALESCE(g.status, '') <> 'completed')" : ''}
    ORDER BY g.id DESC
  `
  })
  return toPlain(res)
}

// Every gate entry behind one purchase invoice or one sales invoice, with
// enough on each row to answer "what actually came through the barrier" without
// leaving the document being looked at.
//
// The links are not the same on the two sides, so both are offered:
//   a purchase reaches its entries through its TANKERS (gate_entries.tanker_id
//   -> purchase_tankers.order_id), because the vehicle is what the gate sees;
//   a sale reaches them three ways — the entry names the sale outright, or the
//   vehicle carried several invoices out (gate_entry_sales), or the entry and
//   the sale share an invoice_group. All three are ORed, because a load can be
//   recorded any of those ways depending on how it was entered.
//
// The Gate Entry day window still applies. It is an access control, not a
// display preference, so a document opened from Purchase or Sales must not
// become a way around it — but the count of what it hid comes back, so the
// reader is told rather than shown a short list that looks complete. Same rule
// the register uses: the window hides what is COMPLETED, never what is still
// outstanding in the yard.
export async function gateEntriesFor(args: {
  orderId?: number
  saleIds?: number[]
  invoiceGroup?: string
}): Promise<{ rows: Row[]; hidden: number; window_from: string }> {
  const orderId = n(args?.orderId)
  const saleIds = (args?.saleIds || []).map(n).filter((x) => x > 0)
  const group = String(args?.invoiceGroup || '').trim()
  const where: string[] = []
  const bind: (string | number)[] = []
  if (orderId) {
    where.push(`g.tanker_id IN (SELECT a.tanker_id FROM ${ALLOC} a WHERE a.order_id = ?)`)
    bind.push(orderId)
  }
  if (saleIds.length) {
    const ph = saleIds.map(() => '?').join(', ')
    where.push(`g.sale_id IN (${ph})`)
    bind.push(...saleIds)
    where.push(
      `EXISTS (SELECT 1 FROM gate_entry_sales gs WHERE gs.gate_entry_id = g.id AND gs.sale_id IN (${ph}))`
    )
    bind.push(...saleIds)
  }
  if (group) {
    where.push("g.invoice_group = ? AND COALESCE(g.invoice_group, '') <> ''")
    bind.push(group)
  }
  // Nothing to match on would otherwise select the whole register.
  if (!where.length) return { rows: [], hidden: 0, window_from: '' }

  const res = await getClient().execute({
    args: bind,
    sql: `
    SELECT g.*, p.code AS oil_code, p.name AS oil_name,
           b.bargain_no,
           COALESCE(ds.name, s.name, dc.name) AS party_name,
           dc.name AS gate_customer_name,
           pt.tanker_no AS purchase_tanker_no,
           pt.loaded_qty AS tanker_loaded_qty,
           pt.order_id AS purchase_order_id,
           o.invoice_no AS purchase_invoice_no,
           t.name AS transporter_name,
           src.name AS source_name,
           (SELECT COUNT(*) FROM gate_entry_sales gs WHERE gs.gate_entry_id = g.id) AS sale_count,
           (SELECT GROUP_CONCAT(x.invoice_no, ', ') FROM gate_entry_sales gs
              JOIN sales x ON x.id = gs.sale_id WHERE gs.gate_entry_id = g.id) AS sale_invoices,
           COALESCE(sl.invoice_no, (SELECT invoice_no FROM sales WHERE invoice_group = g.invoice_group LIMIT 1)) AS sale_invoice,
           COALESCE((SELECT m.name FROM customers cc JOIN customers m ON m.id = CASE WHEN cc.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(cc.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM customers mm WHERE mm.id = cc.linked_party_id), ''))) THEN cc.linked_party_id ELSE cc.id END WHERE cc.id = COALESCE(sl.customer_id, (SELECT customer_id FROM sales WHERE invoice_group = g.invoice_group LIMIT 1))), sl.customer, (SELECT customer FROM sales WHERE invoice_group = g.invoice_group LIMIT 1)) AS sale_customer
    FROM gate_entries g
    LEFT JOIN products p ON p.id = g.oil_type_id
    LEFT JOIN purchase_tankers pt ON pt.id = g.tanker_id
    LEFT JOIN orders o ON o.id = pt.order_id
    LEFT JOIN bargains b ON b.id = pt.bargain_id
    LEFT JOIN transporters t ON t.id = pt.transporter_id
    LEFT JOIN sources src ON src.id = pt.source_id
    LEFT JOIN suppliers s ON s.id = (SELECT CASE WHEN x.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(x.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM suppliers mm WHERE mm.id = x.linked_party_id), ''))) THEN x.linked_party_id ELSE x.id END FROM suppliers x WHERE x.id = pt.supplier_id)
    LEFT JOIN suppliers ds ON ds.id = (SELECT CASE WHEN x.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(x.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM suppliers mm WHERE mm.id = x.linked_party_id), ''))) THEN x.linked_party_id ELSE x.id END FROM suppliers x WHERE x.id = g.supplier_id)
    LEFT JOIN customers dc ON dc.id = (SELECT CASE WHEN x.linked_party_id IS NOT NULL AND LOWER(TRIM(COALESCE(x.business_type, ''))) = LOWER(TRIM(COALESCE((SELECT mm.business_type FROM customers mm WHERE mm.id = x.linked_party_id), ''))) THEN x.linked_party_id ELSE x.id END FROM customers x WHERE x.id = g.customer_id)
    LEFT JOIN sales sl ON sl.id = g.sale_id
    WHERE ${where.join(' OR ')}
    ORDER BY g.entry_date DESC, g.id DESC
  `
  })
  const all = toPlain(res)
  const from = await visibleFrom('gateEntry')
  if (!from) return { rows: all, hidden: 0, window_from: '' }
  // Same rule as the register: an entry still waiting on the yard is never
  // hidden, however old it is.
  const rows = all.filter(
    (r) => String(r.entry_date || '') >= from || String(r.status || '') !== 'completed'
  )
  return { rows, hidden: all.length - rows.length, window_from: from }
}

// Continuous gate-entry number per direction: GE/0001 inbound, GO/0001
// outbound (used as a default; the gateman can overwrite it with the physical
// gate-register number).
export async function nextGateEntryNo(direction: 'in' | 'out' = 'in'): Promise<string> {
  const res = await getClient().execute({
    sql: "SELECT gate_entry_no FROM gate_entries WHERE COALESCE(direction, 'in') = ?",
    args: [direction]
  })
  let maxSeq = 0
  for (const r of res.rows) {
    const parts = String(r.gate_entry_no).split('/')
    const seq = parseInt(parts[parts.length - 1] ?? '0', 10)
    if (!Number.isNaN(seq) && seq > maxSeq) maxSeq = seq
  }
  return `${direction === 'out' ? 'GO' : 'GE'}/${String(maxSeq + 1).padStart(4, '0')}`
}

// Dispatched sale INVOICES (grouped, any company — the gate is shared) for the
// gate-out picker, with how many gate-out entries each already has. A whole
// invoice leaves together, so items are rolled up per invoice_group.
export async function listDispatchableSales(): Promise<Row[]> {
  const res = await getClient().execute(`
    SELECT s.invoice_group,
           MAX(s.sale_date) AS sale_date,
           MAX(s.invoice_no) AS invoice_no,
           MAX(s.customer) AS customer,
           SUM(s.qty) AS qty,
           MAX(s.uom) AS uom,
           COUNT(*) AS item_count,
           GROUP_CONCAT(pr.name, ', ') AS product_name,
           MAX(pr.material_type) AS product_category,
           (SELECT COUNT(*) FROM gate_entries g
              WHERE g.direction = 'out'
                AND (g.invoice_group = s.invoice_group
                     OR EXISTS (SELECT 1 FROM gate_entry_sales gs
                                WHERE gs.gate_entry_id = g.id AND gs.invoice_group = s.invoice_group))) AS gate_outs
    FROM sales s
    LEFT JOIN products pr ON pr.id = s.product_id
    -- A trading sale is a pass-through on paper: the goods never come to our
    -- yard, so no vehicle is ever weighed out against it.
    WHERE s.status = 'done' AND s.invoice_group IS NOT NULL
      AND COALESCE(s.is_trading, 0) = 0 AND s.rejected_at IS NULL
      AND s.gate_out_waived_at IS NULL
    GROUP BY s.invoice_group
    ORDER BY MAX(s.sale_date) DESC, MAX(s.id) DESC
    LIMIT 300
  `)
  return toPlain(res)
}

// An invoice that will never have a gate-out, said so deliberately.
//
// The waiting list is built from every dispatched invoice with no gate-out
// against it, which is right for today's work and wrong for history: invoices
// billed before the gate register existed, a delivery taken by the customer's
// own vehicle, a paper slip lost years ago. None of them will ever be weighed
// out, and they sat in the queue forever making it useless as a to-do list.
//
// A SEPARATE flag, not sales.rejected_at. That column means the customer
// refused the invoice — the Sales register renders it as "Cancelled" — and a
// perfectly good delivered invoice must not be restated as cancelled just to
// clear it off a gate queue. Nothing else about the sale changes: no stock, no
// journal, no revenue. The only thing being said is "no vehicle will be
// weighed out against this".
export async function waiveGateOut(group: string, reason: string): Promise<{ group: string }> {
  const g = String(group || '').trim()
  if (!g) throw new Error('No invoice given')
  const trimmed = String(reason || '').trim()
  if (!trimmed) throw new Error('Say why no gate-out is needed — it is kept on the record')
  const c = getClient()
  const has = await c.execute({
    sql: 'SELECT COUNT(*) AS n FROM sales WHERE invoice_group = ?',
    args: [g]
  })
  if (!n((has.rows[0] as unknown as Row).n)) throw new Error('That invoice no longer exists')
  // Refuse where a gate-out already exists: the vehicle WAS weighed, so the
  // requirement was met rather than waived, and hiding it would lose the link.
  const done = await c.execute({
    sql: `SELECT COUNT(*) AS n FROM gate_entries g
           WHERE g.direction = 'out'
             AND (g.invoice_group = ?
                  OR EXISTS (SELECT 1 FROM gate_entry_sales gs
                              WHERE gs.gate_entry_id = g.id AND gs.invoice_group = ?))`,
    args: [g, g]
  })
  if (n((done.rows[0] as unknown as Row).n))
    throw new Error('This invoice already has a gate-out recorded against it')
  await c.execute({
    sql: `UPDATE sales
             SET gate_out_waived_at = datetime('now'), gate_out_waived_reason = ?
           WHERE invoice_group = ?`,
    args: [trimmed, g]
  })
  return { group: g }
}

export async function unwaiveGateOut(group: string): Promise<{ group: string }> {
  await getClient().execute({
    sql: 'UPDATE sales SET gate_out_waived_at = NULL, gate_out_waived_reason = NULL WHERE invoice_group = ?',
    args: [String(group || '').trim()]
  })
  return { group: String(group || '').trim() }
}

// Several at once, one reason. Each is tried on its own so one invoice that
// already has a gate-out does not stop the other eleven — the caller gets both
// lists back and says which was which.
export async function waiveGateOuts(
  groups: string[],
  reason: string
): Promise<{ done: string[]; failed: { group: string; error: string }[] }> {
  const done: string[] = []
  const failed: { group: string; error: string }[] = []
  for (const g of groups) {
    try {
      await waiveGateOut(g, reason)
      done.push(g)
    } catch (e) {
      failed.push({ group: g, error: (e as Error).message })
    }
  }
  return { done, failed }
}

// The waived invoices, for the Rejected tab — they belong beside the rejected
// gate entries because both answer the same question: what is off the queue,
// and why.
export async function listWaivedGateOuts(): Promise<Row[]> {
  const res = await getClient().execute(`
    SELECT s.invoice_group,
           MAX(s.sale_date) AS sale_date,
           MAX(s.invoice_no) AS invoice_no,
           MAX(s.customer) AS customer,
           SUM(s.qty) AS qty,
           MAX(s.uom) AS uom,
           -- What is on the invoice, not just how much of it. A waived
           -- dispatch is recognised by what it was carrying — "162 MT" says
           -- nothing about which oil never had a lorry weighed against it.
           COUNT(*) AS line_count,
           (SELECT GROUP_CONCAT(x.nm, ', ') FROM (
              SELECT DISTINCT COALESCE(pk.name, pr.name, 'Item') AS nm
                FROM sales s2
                LEFT JOIN products pr ON pr.id = s2.product_id
                LEFT JOIN packagings pk ON pk.id = s2.packaging_id
               WHERE s2.invoice_group = s.invoice_group
               ORDER BY nm
            ) x) AS items,
           MAX(s.gate_out_waived_at) AS waived_at,
           MAX(s.gate_out_waived_reason) AS waived_reason
      FROM sales s
     WHERE s.invoice_group IS NOT NULL AND s.gate_out_waived_at IS NOT NULL
     GROUP BY s.invoice_group
     ORDER BY MAX(s.gate_out_waived_at) DESC
     LIMIT 300
  `)
  return toPlain(res)
}

// Total received qty recorded at the gate for a tanker. Only COMPLETED entries
// count — an arrival still waiting for weighment is not a received quantity.
// Returns null when the tanker has no completed gate entry yet.
export async function tankerGateReceived(tankerId: number): Promise<number | null> {
  const res = await getClient().execute({
    sql: `SELECT COALESCE(SUM(received_qty), 0) AS qty, COUNT(*) AS cnt
          FROM gate_entries
          WHERE tanker_id = ? AND status = 'completed' AND COALESCE(no_weighment, 0) = 0`,
    args: [tankerId]
  })
  if (!res.rows.length || n(res.rows[0].cnt) === 0) return null
  return n(res.rows[0].qty)
}

// Which product categories each party actually trades in, so the gate can
// narrow a long party list to the ones that make sense for the goods at the
// barrier. Derived from real documents (purchases, bargains, sales) and from
// the supplier's declared type — never from a hand-kept list that can go stale.
export async function partyCategories(): Promise<Row[]> {
  const res = await getClient().execute(`
    SELECT DISTINCT UPPER(COALESCE(p.material_type, '')) AS cat, 'supplier' AS side, o.supplier_id AS id
      FROM orders o JOIN products p ON p.id = o.oil_type_id WHERE o.supplier_id IS NOT NULL
    UNION
    SELECT DISTINCT UPPER(COALESCE(p.material_type, '')), 'supplier', b.supplier_id
      FROM bargains b JOIN products p ON p.id = b.oil_type_id WHERE b.supplier_id IS NOT NULL
    UNION
    SELECT DISTINCT UPPER(COALESCE(su.supplier_type, '')), 'supplier', su.id
      FROM suppliers su WHERE COALESCE(su.supplier_type, '') != ''
    UNION
    SELECT DISTINCT UPPER(COALESCE(p.material_type, '')), 'customer', s.customer_id
      FROM sales s JOIN products p ON p.id = s.product_id WHERE s.customer_id IS NOT NULL
    UNION
    SELECT DISTINCT UPPER(COALESCE(p.material_type, '')), 'customer', sb.customer_id
      FROM sales_bargains sb JOIN products p ON p.id = sb.product_id WHERE sb.customer_id IS NOT NULL
  `)
  return toPlain(res).filter((r) => String(r.cat || '').trim() !== '' && Number(r.id) > 0)
}

// The dispatch quantity as the challan gives it: a number, or NA when the
// challan carries none. NA is the only word accepted — anything else is a
// typo, not an answer, and is treated as nothing having been entered.
export function parseDispatch(v: unknown): { qty: number; na: boolean } | null {
  if (v == null || v === '') return null
  if (typeof v === 'string' && v.trim().toUpperCase() === 'NA') return { qty: 0, na: true }
  const x = Number(v)
  if (!Number.isFinite(x)) return null
  if (x < 0) throw new Error('Dispatch quantity cannot be negative')
  return { qty: x, na: false }
}

export async function createGateEntry(v: Row): Promise<{ id: number }> {
  const c = getClient()
  const direction = v.direction === 'out' ? 'out' : 'in'
  // The simple register line: a vehicle, optionally who it is with, and what
  // it carries. Nothing else is asked of it and it never waits to be weighed.
  const kind = String(v.entry_kind || 'standard') === 'simple' ? 'simple' : 'standard'
  if (kind === 'simple') {
    if (!String(v.tanker_no || '').trim()) throw new Error('Enter the vehicle number')
    if (!String(v.note || '').trim()) throw new Error('Say what the vehicle is carrying')
  }
  // A sale invoice is the normal case but not compulsory — empty vehicles,
  // returns and weighment runs leave too. What such an exit must carry is the
  // reason, so the register never holds an unexplained departure.
  // A list is accepted here too, for a loaded vehicle weighed straight at the
  // gate rather than coming in empty first.
  const outGroups: string[] = Array.isArray(v.invoice_groups)
    ? (v.invoice_groups as unknown[]).map((g) => String(g || '').trim()).filter(Boolean)
    : []
  if (outGroups.length && !v.invoice_group) v.invoice_group = outGroups[0]
  if (kind === 'standard' && direction === 'out' && !v.invoice_group && !v.sale_id && !String(v.note || '').trim()) {
    throw new Error('Pick the sale invoice being dispatched, or write why the vehicle is leaving without one')
  }
  // Every gate entry names its vehicle — either a tanker from the movement
  // register or a typed vehicle number; an entry with neither is untraceable.
  if (!n(v.tanker_id) && !String(v.tanker_no || '').trim()) {
    throw new Error('Pick a tanker from the list or type the vehicle number')
  }
  // The system serial is always auto-assigned fresh (authoritative, no stale
  // preview / duplicates). The user's optional manual number lives in ref_no.
  const gateNo = await nextGateEntryNo(direction)
  // Two-step flow: an entry without a weighed quantity stays 'pending' until
  // the weighbridge figure is entered, which completes the transaction.
  // Without weighment: the entry is done the moment it is recorded — it never
  // joins the weighbridge queue and keeps whatever quantity was declared.
  const dIn = parseDispatch(v.dispatch_na ? 'NA' : v.dispatch_qty)
  const noWeighment = !!v.no_weighment || kind === 'simple'
  const status = noWeighment ? 'completed' : v.status || (n(v.received_qty) > 0 ? 'completed' : 'pending')
  const res = await c.execute({
    sql: `INSERT INTO gate_entries
      (gate_entry_no, ref_no, entry_date, entry_time, tanker_id, tanker_no, oil_type_id, dispatch_qty, dispatch_na, received_qty, uom, status, note, direction, sale_id, invoice_group, rec_type, gross_weight, tare_weight, supplier_id, is_direct_mnc, no_weighment, customer_id, person, entry_kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      gateNo,
      v.ref_no ? String(v.ref_no).trim() : null,
      v.entry_date,
      // Whatever the barrier says, else the clock now — the gateman should not
      // have to type the time of an entry he is making as it happens.
      v.entry_time ? String(v.entry_time).slice(0, 5) : nowHHMM(),
      v.tanker_id ? n(v.tanker_id) : null,
      v.tanker_no || null,
      v.oil_type_id ? n(v.oil_type_id) : null,
      dIn ? dIn.qty : 0,
      dIn?.na ? 1 : 0,
      n(v.received_qty),
      v.uom || 'MT',
      status,
      v.note || null,
      direction,
      v.sale_id ? n(v.sale_id) : null,
      v.invoice_group ? String(v.invoice_group) : null,
      String(v.rec_type || 'OIL'),
      v.gross_weight != null && v.gross_weight !== '' ? n(v.gross_weight) : null,
      v.tare_weight != null && v.tare_weight !== '' ? n(v.tare_weight) : null,
      v.supplier_id ? n(v.supplier_id) : null,
      v.is_direct_mnc ? 1 : 0,
      noWeighment ? 1 : 0,
      v.customer_id ? n(v.customer_id) : null,
      v.person ? String(v.person).trim() : null,
      kind
    ]
  })
  const newId = Number(res.lastInsertRowid)
  // Every invoice on the vehicle, the primary one included, so the registers
  // see them all. A single-invoice entry gets one row, which keeps this and the
  // Gate Out path identical from here on.
  const linkGroups = outGroups.length ? outGroups : v.invoice_group ? [String(v.invoice_group)] : []
  if (linkGroups.length) await setGateEntrySales(newId, linkGroups)
  return { id: newId }
}

// Step 2 for the gateman: enter gross & tare from the weighbridge; the net
// (received qty) is gross − tare. Completes the entry.
export async function completeGateEntry(
  id: number,
  gross: number,
  tare: number
): Promise<{ id: number }> {
  const g = Number(gross)
  const t = Number(tare) || 0
  if (!Number.isFinite(g) || g <= 0) throw new Error('Enter the gross weight')
  if (t < 0) throw new Error('Tare weight cannot be negative')
  const net = Math.round((g - t) * 1000) / 1000
  if (net <= 0) throw new Error('Net weight (gross − tare) must be greater than zero')
  await getClient().execute({
    sql: "UPDATE gate_entries SET gross_weight = ?, tare_weight = ?, received_qty = ?, status = 'completed' WHERE id = ?",
    args: [g, t, net, id]
  })
  return { id }
}

// Save whatever the weighbridge has so far. Gross and tare rarely arrive
// together — the loaded weight is taken on the way in and the empty weight
// only after unloading — so each is stored on its own and the entry stays in
// the queue until BOTH are in, at which point it completes on net = gross − tare.
export async function saveGateWeights(
  id: number,
  gross: number | null,
  tare: number | null,
  awaitingGrossOut?: boolean | null,
  // The challan quantity is often only to hand at the weighbridge, not when
  // the guard first waved the vehicle in, so it can be set or corrected here.
  // 'NA' records that the challan gives none. Left alone entirely when the
  // caller doesn't pass anything.
  dispatchQty?: number | string | null,
  // A vehicle weighed Tare-only at Gate In and flagged for sale gets its sale
  // invoice named here, at Gate Out, when its Gross is taken — that is the
  // first point the invoice actually exists. More than one may be named: a
  // tanker can carry several bills out on the same trip.
  invoiceGroup?: string | string[] | null,
  // The day the vehicle actually left, for an entry that came in and is now
  // going back out. Defaults to today when the caller doesn't say.
  outDate?: string | null,
  // And the clock time it left, HH:MM. Defaults to now, so the ordinary Gate
  // Out never has to type it; supplied only when a slip is keyed in later.
  outTime?: string | null
): Promise<{ id: number; status: string; net: number | null; missing: string | null }> {
  const c = getClient()
  const cur = await c.execute({ sql: 'SELECT * FROM gate_entries WHERE id = ?', args: [id] })
  if (!cur.rows.length) throw new Error('Gate entry not found')
  const row = cur.rows[0]

  const given = (v: number | null, existing: unknown): number | null => {
    if (v == null || !Number.isFinite(Number(v))) return existing == null ? null : n(existing)
    return Number(v)
  }
  const g = given(gross, row.gross_weight)
  const t = given(tare, row.tare_weight)
  if (g != null && g < 0) throw new Error('Gross weight cannot be negative')
  if (t != null && t < 0) throw new Error('Tare weight cannot be negative')
  if (g == null && t == null) throw new Error('Enter the gross or the tare weight')

  const both = g != null && t != null
  const net = both ? Math.round((g - t) * 1000) / 1000 : null
  if (both && (net as number) <= 0) {
    throw new Error('Net weight (gross − tare) must be greater than zero — check the two figures')
  }
  // Only touch the flag when the caller actually decided one way or the
  // other — leave it as whatever it already was otherwise (e.g. a later
  // gross-only save from the new Gate Out picker shouldn't reset it).
  const flag = typeof awaitingGrossOut === 'boolean' ? (awaitingGrossOut ? 1 : 0) : n(row.awaiting_gross_out)
  const d = parseDispatch(dispatchQty)
  const dispQty = d ? d.qty : n(row.dispatch_qty)
  const dispNa = d ? d.na : !!n(row.dispatch_na)
  // Naming the invoice also pulls across who it is for, so the entry reads as
  // a proper dispatch rather than an unexplained vehicle. Left as it was when
  // the caller names nothing.
  let group = row.invoice_group as string | null
  let saleId = row.sale_id as number | null
  let customerId = row.customer_id as number | null
  // Naming invoices REPLACES whatever was linked — the caller sends the whole
  // list, so unticking one removes it. Saying nothing leaves the links alone.
  const namedGroups = Array.isArray(invoiceGroup)
    ? invoiceGroup.map((g) => String(g || '').trim()).filter(Boolean)
    : invoiceGroup != null && String(invoiceGroup).trim() !== ''
      ? [String(invoiceGroup).trim()]
      : []
  if (namedGroups.length) {
    const primary = await setGateEntrySales(id, namedGroups)
    group = primary.group
    saleId = primary.saleId
    customerId = primary.customerId ?? customerId
  }
  // A vehicle taken in empty, flagged for sale and now weighed out against an
  // invoice has made a DISPATCH — file it as one. It arrived through Gate In,
  // but what the register is recording is the load leaving, so leaving it as
  // an inbound entry hides it from Gate Out and, worse, leaves its invoice
  // looking as though it never went out (which would let a second vehicle be
  // linked to the same invoice). The flag comes off at the same time: it has
  // stopped awaiting anything.
  const nowOut = both && n(row.awaiting_gross_out) === 1 && !!group
  const direction = nowOut ? 'out' : String(row.direction || 'in')
  // A vehicle has left when its weighment CLOSES — both figures in — not when
  // either one of them is entered. A purchase tanker is weighed Gross loaded on
  // arrival and Tare once it has tipped, so the tare is normally the closing
  // weight and the day it is taken is the day the vehicle goes out. Stamp it so
  // the register can show the visit from both ends (IN on arrival, OUT on the
  // closing weight) without turning the entry outbound: the goods genuinely
  // came in.
  //
  // Keyed off the pair closing rather than off the tare specifically, because a
  // vehicle can be weighed Tare FIRST — brought in empty, tare taken at the
  // barrier, gross still to come. That vehicle has not left; it is standing on
  // the premises awaiting its second weight, and stamping it OUT on the tare
  // alone put a departure time against a row the register itself still showed
  // as Pending Wt. It now gets its out stamp when the gross arrives and the
  // weighment is actually finished.
  //
  // Never over a date already set — correcting a weight afterwards must not
  // move the time the vehicle really left — and never for the Tare-first sale
  // flow above, which gets its out date at Gate Out instead. Covers a dispatch
  // created straight as OUT too (a loaded vehicle weighed at the gate, which
  // passes through neither case above and used to complete with a blank OUT).
  const pairClosed =
    !nowOut &&
    both &&
    (n(row.awaiting_gross_out) !== 1 || !group) &&
    !row.out_date
  // entry_date stays as the day it arrived; the departure gets its own date so
  // the register can show the visit from both ends.
  const leftOn =
    nowOut || pairClosed
      ? String(outDate || '').slice(0, 10) || todayISO()
      : (row.out_date as string | null)
  // Stamped at the same moment the out DATE is, off the local wall clock, and
  // only when the departure is being recorded for the first time — correcting a
  // weight afterwards must not move the time the vehicle actually left. A
  // caller may pass its own, e.g. when a gate slip is keyed in later.
  const leftAt =
    (nowOut || pairClosed) && !row.out_time
      ? (outTime ? String(outTime).slice(0, 5) : nowHHMM())
      : (row.out_time as string | null)
  await c.execute({
    sql: `UPDATE gate_entries
          SET gross_weight = ?, tare_weight = ?, received_qty = ?, status = ?, awaiting_gross_out = ?,
              dispatch_qty = ?, dispatch_na = ?, invoice_group = ?, sale_id = ?, customer_id = ?,
              direction = ?, out_date = ?, out_time = ?
          WHERE id = ?`,
    args: [
      g, t, both ? net : 0, both ? 'completed' : 'pending', nowOut ? 0 : flag,
      dispQty, dispNa ? 1 : 0, group, saleId, customerId, direction, leftOn, leftAt, id
    ]
  })
  return {
    id,
    status: both ? 'completed' : 'pending',
    net,
    missing: both ? null : g == null ? 'gross' : 'tare'
  }
}

// A VEHICLE TAKEN IN EMPTY (tare at Gate In) THAT LEAVES WITH THE MNC PARTY'S
// OWN STOCK: it becomes an outbound MNC stock out, its gross completes it, and
// the net is booked as that party's stock out (consignment.syncMncGateOut, run
// by the IPC handler).
export async function completeMncGateOut(
  id: number,
  gross: number,
  supplierId: number,
  productId: number,
  outDate?: string | null,
  outTime?: string | null
): Promise<{ id: number; status: string; net: number | null; missing: string | null }> {
  if (!n(supplierId) || !n(productId)) throw new Error('Pick whose stock is going out (party · product)')
  const c = getClient()
  const row = (await c.execute({ sql: 'SELECT note FROM gate_entries WHERE id = ?', args: [id] })).rows[0]
  if (!row) throw new Error('Gate entry not found')
  const p = (await c.execute({ sql: "SELECT s.name AS sn, COALESCE(pr.code, pr.name) AS pn FROM suppliers s, products pr WHERE s.id = ? AND pr.id = ?", args: [n(supplierId), n(productId)] })).rows[0]
  await c.execute({
    sql: `UPDATE gate_entries SET direction = 'out', is_direct_mnc = 1, supplier_id = ?, oil_type_id = ?, customer_id = NULL,
            awaiting_gross_out = 0, note = COALESCE(NULLIF(TRIM(note), ''), ?) WHERE id = ?`,
    args: [n(supplierId), n(productId), `MNC stock out — ${String(p?.sn || '')} · ${String(p?.pn || '')}`, id]
  })
  return saveGateWeights(id, gross, null, false, null, null, outDate, outTime)
}

// Replace the invoices linked to one gate entry. The FIRST is the primary and
// is also written onto the entry itself, so every existing register keeps
// working unchanged; all of them, primary included, land in the link table.
async function setGateEntrySales(
  entryId: number,
  groups: string[]
): Promise<{ group: string | null; saleId: number | null; customerId: number | null }> {
  const c = getClient()
  const clean = Array.from(new Set(groups.map((g) => String(g || '').trim()).filter(Boolean)))
  await c.execute({ sql: 'DELETE FROM gate_entry_sales WHERE gate_entry_id = ?', args: [entryId] })
  let first: { group: string; saleId: number | null; customerId: number | null } | null = null
  for (const g of clean) {
    const sale = await c.execute({
      sql: 'SELECT id, customer_id FROM sales WHERE invoice_group = ? ORDER BY id LIMIT 1',
      args: [g]
    })
    if (!sale.rows.length) throw new Error(`Sale invoice ${g} no longer exists`)
    const saleId = Number(sale.rows[0].id)
    const customerId = sale.rows[0].customer_id == null ? null : Number(sale.rows[0].customer_id)
    await c.execute({
      sql: 'INSERT OR IGNORE INTO gate_entry_sales (gate_entry_id, invoice_group, sale_id) VALUES (?, ?, ?)',
      args: [entryId, g, saleId]
    })
    if (!first) first = { group: g, saleId, customerId }
  }
  return first
    ? { group: first.group, saleId: first.saleId, customerId: first.customerId }
    : { group: null, saleId: null, customerId: null }
}

// Every invoice on one gate entry, for the register and the slip.
export async function gateEntrySales(entryId: number): Promise<Row[]> {
  const res = await getClient().execute({
    sql: `SELECT gs.invoice_group, gs.sale_id, s.invoice_no, s.customer,
                 (SELECT ROUND(SUM(x.qty), 3) FROM sales x WHERE x.invoice_group = gs.invoice_group) AS qty,
                 (SELECT x.uom FROM sales x WHERE x.invoice_group = gs.invoice_group LIMIT 1) AS uom
          FROM gate_entry_sales gs
          LEFT JOIN sales s ON s.id = gs.sale_id
          WHERE gs.gate_entry_id = ?
          ORDER BY gs.id`,
    args: [entryId]
  })
  return toPlain(res)
}

// Finish an entry with no weighment at all. Oil is always weighed — the whole
// purchase and stock chain is built on that figure — so only other categories
// (packaging, miscellaneous, scrap and the like) may skip it.
export async function skipGateWeighment(id: number): Promise<{ id: number }> {
  const c = getClient()
  const cur = await c.execute({ sql: 'SELECT rec_type, dispatch_qty FROM gate_entries WHERE id = ?', args: [id] })
  if (!cur.rows.length) throw new Error('Gate entry not found')
  if (String(cur.rows[0].rec_type || 'OIL').toUpperCase() === 'OIL') {
    throw new Error('Oil is always weighed — enter the gross and tare weights for this vehicle')
  }
  await c.execute({
    sql: "UPDATE gate_entries SET status = 'completed', no_weighment = 1, received_qty = ? WHERE id = ?",
    args: [n(cur.rows[0].dispatch_qty), id]
  })
  return { id }
}

export async function updateGateEntry(id: number, v: Row): Promise<{ id: number }> {
  const gross = v.gross_weight != null && v.gross_weight !== '' ? n(v.gross_weight) : null
  const tare = v.tare_weight != null && v.tare_weight !== '' ? n(v.tare_weight) : null
  const both = gross != null && tare != null
  const net = both ? Math.round(((gross as number) - (tare as number)) * 1000) / 1000 : null
  if (both && (net as number) <= 0) {
    throw new Error('Net weight (gross − tare) must be greater than zero — check the two figures')
  }
  // A weighed entry's net IS gross − tare and is never typed: the weighbridge
  // decides it, not the operator. An entry with NEITHER weight is one
  // finished without weighment and carries its own typed received qty; one
  // with only ONE of the two is genuinely still incomplete — treating a
  // blank tare as zero (the previous bug here) let editing an unrelated
  // field on a half-weighed entry silently mark it Completed with the full
  // gross carried over as the net.
  const received = gross == null && tare == null ? n(v.received_qty) : both ? (net as number) : 0
  // A quick entry (entry_kind 'simple') is never weighed, so correcting one
  // must not send it back to the weighbridge queue.
  const status = received > 0 ? 'completed' : 'pending'
  const dUp = parseDispatch(v.dispatch_na ? 'NA' : v.dispatch_qty)
  await getClient().execute({
    sql: `UPDATE gate_entries SET gate_entry_no = ?, ref_no = ?, entry_date = ?, entry_time = COALESCE(?, entry_time), tanker_id = ?, tanker_no = ?,
          oil_type_id = ?, dispatch_qty = ?, dispatch_na = ?, received_qty = ?, uom = ?,
          status = CASE WHEN entry_kind = 'simple' THEN 'completed' ELSE ? END, note = ?, sale_id = ?,
          person = CASE WHEN ? = 1 THEN ? ELSE person END, rec_type = ?, gross_weight = ?, tare_weight = ?, supplier_id = ?, customer_id = ?, is_direct_mnc = ? WHERE id = ?`,
    args: [
      String(v.gate_entry_no || '').trim(),
      v.ref_no ? String(v.ref_no).trim() : null,
      v.entry_date,
      v.entry_time ? String(v.entry_time).slice(0, 5) : null,
      v.tanker_id ? n(v.tanker_id) : null,
      v.tanker_no || null,
      v.oil_type_id ? n(v.oil_type_id) : null,
      dUp ? dUp.qty : 0,
      dUp?.na ? 1 : 0,
      received,
      v.uom || 'MT',
      status,
      v.note || null,
      v.sale_id ? n(v.sale_id) : null,
      v.person !== undefined ? 1 : 0,
      String(v.person ?? '').trim() || null,
      String(v.rec_type || 'OIL'),
      gross,
      tare,
      v.supplier_id ? n(v.supplier_id) : null,
      v.customer_id ? n(v.customer_id) : null,
      v.is_direct_mnc ? 1 : 0,
      id
    ]
  })
  // OUT date / time: stamped when the weighment closes, corrected by an admin only.
  if (v.out_date !== undefined || v.out_time !== undefined) {
    const cur = (await getClient().execute({ sql: 'SELECT out_date, out_time FROM gate_entries WHERE id = ?', args: [id] })).rows[0] as unknown as Row | undefined
    const od = v.out_date ? String(v.out_date).slice(0, 10) : null
    const ot = v.out_time ? String(v.out_time).slice(0, 5) : null
    if (cur && (od !== (cur.out_date ? String(cur.out_date).slice(0, 10) : null) || ot !== (cur.out_time ? String(cur.out_time).slice(0, 5) : null))) {
      await assertAdmin('Changing the out date / time')
      if (ot && !/^([01]\d|2[0-3]):[0-5]\d$/.test(ot)) throw new Error('Out time must be HH:MM, e.g. 18:45')
      if (od && v.entry_date && od < String(v.entry_date).slice(0, 10)) throw new Error('The vehicle cannot go out before the day it came in')
      await getClient().execute({ sql: 'UPDATE gate_entries SET out_date = ?, out_time = ? WHERE id = ?', args: [od, ot, id] })
    }
  }
  return { id }
}

export async function deleteGateEntry(id: number): Promise<{ id: number }> {
  // The invoice links go with the entry — they are meaningless without it.
  await getClient().execute({ sql: 'DELETE FROM gate_entry_sales WHERE gate_entry_id = ?', args: [id] })
  await getClient().execute({ sql: 'DELETE FROM gate_entries WHERE id = ?', args: [id] })
  return { id }
}

// A tanker that will never be completed — the party refused it and it went
// elsewhere instead — gets marked Rejected rather than deleted, so the gate
// register still explains what happened to it. Deliberately doesn't touch
// the linked sale/stock at all; a Credit Note (or whatever the actual
// correction is) is a separate, manual step.
export async function rejectGateEntry(id: number, reason: string): Promise<{ id: number }> {
  const trimmed = String(reason || '').trim()
  if (!trimmed) throw new Error('Enter a reason for rejecting this entry')
  await getClient().execute({
    sql: "UPDATE gate_entries SET rejected_at = datetime('now'), rejected_reason = ? WHERE id = ?",
    args: [trimmed, id]
  })
  return { id }
}

export async function unrejectGateEntry(id: number): Promise<{ id: number }> {
  await getClient().execute({
    sql: 'UPDATE gate_entries SET rejected_at = NULL, rejected_reason = NULL WHERE id = ?',
    args: [id]
  })
  return { id }
}
