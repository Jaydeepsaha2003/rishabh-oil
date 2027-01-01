import { syncPpLots, lotKey, ppFinishedDetails, roundAdjustmentDetails } from './ppTrace'
import { ALLOC, REC_SHARE } from './tankerAlloc'
import type { ResultSet } from '@libsql/client'
import { getClient } from './db'
import {
  getActiveCompanyId,
  companiesOfFactory,
  factoryOfCompanies,
  coversWholeFactory
} from './company'
import { getSetting } from './repos'
import { ensureStockAdjustments } from './stockAdjust'
import { ensureOuts } from './consignment'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

// WHAT ONE ENTRY AGAINST AN SKU COUNTS.
// ---------------------------------------------------------------------------
// unit_size and base_per_pouch both describe ONE POUCH. That is not what every
// SKU is COUNTED in: a SKU whose pack type is Box is entered a CASE at a time,
// so its entries have to be multiplied by the pouches in a case before the
// tonnage means anything. VPATI DALDA 1 LTR X20P packs 0.893 KG a pouch and
// 17.86 KG a box; 4,687 boxes are 83.71 MT, not 4.185.
//
// The SKU register has always known this (see skustock.ts, which computes the
// same figure the same way). The Book Stock register did not, so its Packed
// column reported every box-type SKU short by exactly pouches_per_box — 10.301
// MT against the 206 that was actually packed. Stated here once and used by
// both the column and its hover, so the two cannot drift apart again.
const SKU_BOX_MULT =
  "CASE WHEN UPPER(TRIM(COALESCE(pk.pouch_label, ''))) = 'BOX' THEN MAX(1, COALESCE(pk.pouches_per_box, 1)) ELSE 1 END"

// Stock per product is derived from movements (no stored balance), scoped to
// the ACTIVE COMPANY'S FACTORY — every company that runs out of the same
// plant, because the oil in the tank belongs to the tank and not to whichever
// set of books it was purchased under. One company buying and another
// manufacturing is one physical stock, and reading it two ways was the bug:
//   + raw received on purchase orders   (orders.received_qty where status='received', by oil_type_id)
//   + produced output                   (production.qty)
//   − consumed in production            (production_items.qty)
//   − sold (fulfilled)                  (sales.qty where status='done')
// Book stock per product. With a range, the register becomes a period view:
// opening = every movement strictly before `from`, the flow columns cover only
// [from, to], and stock (closing) = opening + the period's net. Without a range
// it is the lifetime view it always was (opening 0, flows all-time).
// MNC STOCK IS PHYSICAL STOCK (Book Stock = what is in the tanks).
//
// A party's (MNC's) oil deposited at our site is in our tanks from the day it
// lands — the opening dip counts it, and a deposit after the count is a receipt.
// Its purchase invoice only moves ownership, so an invoice drawing on such a
// pool (a supplier + product with deposits on record) is NOT a receipt again,
// and the party taking its own oil back (consignment_outs) goes out as Dispatch.
// A direct MNC purchase with no deposit pool still lands on its invoice.
// shortcut: an invoice larger than its pool's deposits is all treated as a draw; split it if a pool is ever over-invoiced.
const MNC_POOLED = (o: string): string => `COALESCE(${o}.is_consignment, 0) = 1 AND EXISTS (
  SELECT 1 FROM consignment_stock mp WHERE mp.company_id = ${o}.company_id AND mp.supplier_id = ${o}.supplier_id AND mp.product_id = ${o}.oil_type_id)`

export async function stockLevels(
  range?: { from?: string; to?: string },
  companyIds?: number[]
): Promise<Row[]> {
  const c = getClient()
  // One company, several, or all. No selection means the active company's
  // FACTORY — every company at that site — because stock is physical. An
  // explicit list still wins, so the company filter on the register keeps
  // working and a caller that wants one company's books can ask for it.
  const cidList = (companyIds || []).map(Number).filter((x) => x > 0)
  if (!cidList.length) cidList.push(...(await companiesOfFactory()))
  await ensureStockAdjustments()
  await ensureOuts()
  const ph = cidList.map(() => '?').join(', ')
  const from = String(range?.from || '')
  const to = String(range?.to || '')

  // Each movement source with its effective date. Note the sold query counts
  // OFF-STOCK (track_stock = 0) sales too: off-stock only means the
  // not-enough-stock guard was skipped at dispatch; the goods still physically
  // left, so stock must reflect it (and may go negative). Trading purchases/
  // sales (affects_stock = 0) are the one true exclusion: goods bought and
  // sold straight through, on our books but never on our floor.
  const SOURCES = {
    received: {
      base: `SELECT oil_type_id AS pid, SUM(received_qty) AS q FROM orders o WHERE status = 'received' AND COALESCE(affects_stock, 1) = 1 AND company_id IN (${ph})
               AND NOT (${MNC_POOLED('o')})`,
      // Dated when the oil actually landed — the day the tanker was emptied,
      // which is what received_date records. Stock is a physical register, so
      // a tanker invoiced at the end of one month and emptied in the next is
      // that next month's receipt. (Falls back to the invoice date for an
      // older row that never got an emptied date written to it.)
      //
      // A consignment or direct purchase has no tanker journey at all — the
      // goods are already standing at our site and the invoice is what draws
      // them into our books, so that is the day they land. Its received_date
      // is only ever a stamp of when the invoice happened to be booked, which
      // would otherwise drag a July draw into August.
      date: `CASE WHEN COALESCE(is_consignment, 0) = 1
                  THEN order_date
                  ELSE COALESCE(received_date, order_date) END`,
      group: 'GROUP BY oil_type_id'
    },
    // An MNC's oil landing in our tanks (not the opening balance — the dip has that).
    mncIn: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM consignment_stock
              WHERE COALESCE(is_opening, 0) = 0 AND company_id IN (${ph})`,
      date: 'deposit_date',
      group: 'GROUP BY product_id'
    },
    // The MNC taking its own oil back out of our tanks.
    mncOut: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM consignment_outs WHERE company_id IN (${ph})`,
      date: 'out_date',
      group: 'GROUP BY product_id'
    },
    // Oil bought out of an MNC's pool. It moves no tank (see MNC_POOLED) and no
    // figure below reads it; the register's "Our own" view shows it as a receipt.
    mncBought: {
      base: `SELECT oil_type_id AS pid, SUM(received_qty) AS q FROM orders o WHERE status = 'received' AND COALESCE(affects_stock, 1) = 1 AND company_id IN (${ph})
               AND ${MNC_POOLED('o')}`,
      date: 'order_date',
      group: 'GROUP BY oil_type_id'
    },
    // Recirculation is excluded from all three production sources.
    //
    // It draws nothing and makes nothing — the same oil goes in and comes
    // back out — so counting it would put a quantity into Produced and the
    // same quantity into Consumed, two figures that cancel in the closing
    // balance but overstate what the plant did on both sides of the sheet.
    // It is reported on its own below, as the paired +/- it actually is.
    produced: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM production
              WHERE company_id IN (${ph}) AND COALESCE(kind, 'batch') <> 'recirculation'`,
      date: 'prod_date',
      group: 'GROUP BY product_id'
    },
    // Oil run back through the plant to keep it turning while the mill is
    // idle. Carried so the register can SAY it happened; it moves no balance.
    recirculated: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM production
              WHERE company_id IN (${ph}) AND COALESCE(kind, 'batch') = 'recirculation'`,
      date: 'prod_date',
      group: 'GROUP BY product_id'
    },
    // A by-product line ('output', e.g. fatty acid off a refining batch) is
    // made by the batch just as the main product is, so it adds to stock.
    // Dead loss ('loss') is neither consumed nor produced — it just goes.
    byProduct: {
      base: `SELECT i.product_id AS pid, SUM(i.qty) AS q FROM production_items i
             JOIN production p ON p.id = i.production_id
             WHERE i.kind = 'output' AND p.company_id IN (${ph})
               AND COALESCE(p.kind, 'batch') <> 'recirculation'`,
      date: 'p.prod_date',
      group: 'GROUP BY i.product_id'
    },
    consumed: {
      base: `SELECT i.product_id AS pid, SUM(i.qty) AS q FROM production_items i
             JOIN production p ON p.id = i.production_id
             WHERE i.kind = 'input' AND p.company_id IN (${ph})
               AND COALESCE(p.kind, 'batch') <> 'recirculation'`,
      date: 'p.prod_date',
      group: 'GROUP BY i.product_id'
    },
    // WHAT A PP BATCH USED WITHOUT TAKING IT.
    //
    // A batch finished out of the product's own vessels draws no shea, no RPS
    // and no fatty oil — the vessel already holds them, blended — so their
    // rows sat blank and the register said the recipe had done nothing. It
    // had: the PP was drawn at the recipe's own TOR, and 'pp_equiv' is the
    // split of that draw (see recipeMath).
    //
    // It is shown TWICE and on purpose: once in Adjusted and once in
    // Consumed, where the two cancel. The register then states what the
    // formulation used while every balance stays exactly where it was, which
    // is the truth — that oil left the tanks when the PP was made.
    // `stock` below never reads it.
    ppEquiv: {
      base: `SELECT i.product_id AS pid, SUM(i.qty) AS q FROM production_items i
             JOIN production p ON p.id = i.production_id
             WHERE i.kind = 'pp_equiv' AND p.company_id IN (${ph})
               AND COALESCE(p.kind, 'batch') <> 'recirculation'`,
      date: 'p.prod_date',
      group: 'GROUP BY i.product_id'
    },
    // Stock leaves on the INVOICE date, and the quantity is the dispatched one.
    //
    // The mill invoices as the lorry goes, so the invoice date IS the dispatch:
    // 158 of 163 lines have the two the same. It used to date by the unloaded
    // date, which kept goods on our books for as long as the lorry was on the
    // road — twelve days on one August invoice. Then by the loaded date, which
    // was nearly right but is re-stamped whenever an invoice is edited, so a
    // July dispatch could silently reappear as an August one.
    //
    // The invoice date is the one figure on a sale that never moves by itself,
    // and it is what the Sales register counts by — so the two pages can no
    // longer disagree about which month a dispatch belongs to.
    // LOOSE sales only — see packedOut below for why a packed sale is excluded.
    //
    // Loose oil goes straight out of the plant tank, so it is drawn here exactly
    // as it always was. A packed sale draws its SKU's piece count instead, the
    // oil having already left the tank when it was packed.
    sold: {
      base: `SELECT s.product_id AS pid, SUM(s.qty) AS q FROM sales s
             LEFT JOIN packagings pk ON pk.id = s.packaging_id
             WHERE s.status = 'done' AND COALESCE(s.affects_stock, 1) = 1
               AND s.company_id IN (${ph})
               AND NOT (COALESCE(s.sale_type, 'LOOSE') = 'PACKED' AND pk.product_id IS NOT NULL)`,
      date: 's.sale_date',
      group: 'GROUP BY s.product_id'
    },
    // Oil drawn out of the plant tank to be packed into SKUs.
    packedOut: {
      base: `SELECT pk.product_id AS pid,
                    SUM(a.delta * (
                      CASE
                        WHEN COALESCE(pk.unit_size, 0) > 0 THEN
                          CASE UPPER(COALESCE(pk.unit_uom, 'KG'))
                            WHEN 'GM' THEN pk.unit_size / 1000.0
                            WHEN 'G' THEN pk.unit_size / 1000.0
                            WHEN 'ML' THEN pk.unit_size / 1000.0
                            WHEN 'QUINTAL' THEN pk.unit_size * 100.0
                            WHEN 'MT' THEN pk.unit_size * 1000.0
                            WHEN 'TON' THEN pk.unit_size * 1000.0
                            WHEN 'KL' THEN pk.unit_size * 1000.0
                            ELSE pk.unit_size
                          END
                        ELSE
                          CASE UPPER(COALESCE(pk.base_uom, 'KG'))
                            WHEN 'GM' THEN pk.base_per_pouch / 1000.0
                            WHEN 'G' THEN pk.base_per_pouch / 1000.0
                            WHEN 'ML' THEN pk.base_per_pouch / 1000.0
                            WHEN 'QUINTAL' THEN pk.base_per_pouch * 100.0
                            WHEN 'MT' THEN pk.base_per_pouch * 1000.0
                            WHEN 'TON' THEN pk.base_per_pouch * 1000.0
                            WHEN 'KL' THEN pk.base_per_pouch * 1000.0
                            ELSE pk.base_per_pouch
                          END
                      END
                    ) * (${SKU_BOX_MULT}) / 1000.0) AS q
             FROM sku_adjustments a
             JOIN packagings pk ON pk.id = a.packaging_id
             WHERE pk.product_id IS NOT NULL
               AND COALESCE(a.kind, CASE WHEN a.delta < 0 THEN 'correction' ELSE 'packing' END) = 'packing'
               AND a.company_id IN (${ph})`,
      date: 'a.adj_date',
      group: 'GROUP BY pk.product_id'
    },
    // Hand adjustments from the register (stockAdjust.ts): + or −, each with
    // its reason. Before the period they are part of the opening; inside it
    // they land in the Adjusted column.
    adjusted: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM stock_adjustments
              WHERE deleted_at IS NULL AND company_id IN (${ph})`,
      date: 'adj_date',
      group: 'GROUP BY product_id'
    },
    transferredIn: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM stock_transfers WHERE to_company_id IN (${ph})`,
      date: 'transfer_date',
      group: 'GROUP BY product_id'
    },
    transferredOut: {
      base: `SELECT product_id AS pid, SUM(qty) AS q FROM stock_transfers WHERE from_company_id IN (${ph})`,
      date: 'transfer_date',
      group: 'GROUP BY product_id'
    },
    // A return REVERSES the movement that first booked the goods, so each one
    // is netted off the column it came from rather than inflating the other
    // side: a sales return reduces Dispatch, a purchase return reduces Receipt.
    // Only real returns move goods — a credit note to a supplier or a debit
    // note to a customer is a rate/claim adjustment, money only — and a note
    // with no item lines moves nothing at all.
    returnedIn: {
      base: `SELECT ni.product_id AS pid, SUM(ni.qty) AS q
             FROM note_items ni JOIN notes nt ON nt.id = ni.note_id
             WHERE nt.note_type = 'credit' AND nt.party_type = 'customer'
               AND ni.product_id IS NOT NULL AND nt.company_id IN (${ph})`,
      date: 'nt.note_date',
      group: 'GROUP BY ni.product_id'
    },
    returnedOut: {
      base: `SELECT ni.product_id AS pid, SUM(ni.qty) AS q
             FROM note_items ni JOIN notes nt ON nt.id = ni.note_id
             WHERE nt.note_type = 'debit' AND nt.party_type = 'supplier'
               AND ni.product_id IS NOT NULL AND nt.company_id IN (${ph})`,
      date: 'nt.note_date',
      group: 'GROUP BY ni.product_id'
    }
  } as const

  const fid = await factoryOfCompanies(cidList)
  const floor = await openingFloor(cidList, fid)
  // The opening belongs to the whole site, so it is only brought forward when
  // the whole site is in view. Filter down to one of the companies sharing the
  // plant and you get its MOVEMENTS since the books opened — adding the site's
  // entire opening to one company's flows would credit it with oil the other
  // company paid for.
  const whole = fid ? await coversWholeFactory(fid, cidList) : true

  const slice = async (
    src: { base: string; date: string; group: string },
    kind: 'period' | 'opening'
  ): Promise<Map<number, number>> => {
    if (kind === 'opening' && !from) return new Map()
    let sql = src.base
    const args: (string | number)[] = [...cidList]
    // FROM BEFORE THE COUNT: the opening is worked BACK from it. The count is
    // the stock on its morning, so the stock on an earlier From is the count
    // less what moved in between — those movements come off here (negated)
    // and show in the period columns instead, never on both sides.
    let back = false
    if (kind === 'opening') {
      if (floor && from === floor) return new Map()
      if (floor && from < floor) {
        // One company of a shared site carries no counted opening to work back from.
        if (fid && !whole) return new Map()
        back = true
        sql += ` AND ${src.date} >= ? AND ${src.date} < ?`
        args.push(from, floor)
      } else {
        sql += ` AND ${src.date} < ?`
        args.push(from)
        if (floor) {
          sql += ` AND ${src.date} >= ?`
          args.push(floor)
        }
      }
    } else {
      // No From at all is the register since the count; an earlier From is
      // honoured as asked (see the opening above).
      const lo = from || floor
      if (lo) {
        sql += ` AND ${src.date} >= ?`
        args.push(lo)
      }
      if (to) {
        sql += ` AND ${src.date} <= ?`
        args.push(to)
      }
    }
    const res = await c.execute({ sql: `${sql} ${src.group}`, args })
    const m = new Map<number, number>()
    for (const r of res.rows) m.set(Number(r.pid), (back ? -1 : 1) * (Number(r.q) || 0))
    return m
  }

  // Stock brought forward, which is a BALANCE and not a movement — so it is
  // read here rather than added to SOURCES. It belongs in the Opening column
  // whatever range is asked for, because that is what it is; showing it as a
  // receipt in whichever month it happens to fall would make it look like the
  // mill bought 500 MT of IVF on the 1st of July.
  //
  // Bounded by `to` only: a range that ends before the books began has no
  // opening to bring forward yet.
  // Returns two figures per product: the whole counted opening, and the part
  // of it that was the ADJUSTMENT rather than oil anybody dipped. The second is
  // a component of the first, never an addition to it — see the Adjusted column
  // on the register, which says so where somebody might otherwise add them up.
  const openingBalance = async (): Promise<{
    total: Map<number, number>
    adj: Map<number, number>
    adjNote: Map<number, string>
    note: Map<number, string>
  }> => {
    const args: (string | number)[] = fid ? [fid] : [...cidList]
    // Raw + PP (work in process) + the count's own adjustment: the register
    // opens at the TOTAL that was counted, not at the tank figure alone.
    // Keyed to the FACTORY: the opening is the oil standing in the tank, and
    // the tank is not divided between companies. Filtering the register down
    // to one company narrows the movements, not the opening it starts from.
    if (fid && !whole) return { total: new Map(), adj: new Map(), adjNote: new Map(), note: new Map() }
    // The note the count carries is the reason for the correction, in the
    // person's own words. It rides alongside the figure so the Adjusted hover
    // can name the adjustment by what it is, not by a stock word. Only the rows
    // that actually hold an adjustment contribute one.
    const noteExpr = `GROUP_CONCAT(CASE WHEN COALESCE(adj_qty, 0) <> 0 AND note IS NOT NULL AND TRIM(note) <> '' THEN TRIM(note) END, ' · ')`
    // Every note on the count, adjustment or not — the Opening hover shows it,
    // because a note is often about the tank itself (FFA, which vessel), not a
    // correction.
    const anyNoteExpr = `GROUP_CONCAT(CASE WHEN note IS NOT NULL AND TRIM(note) <> '' THEN TRIM(note) END, ' · ')`
    let sql = fid
      ? `SELECT product_id AS pid,
                SUM(qty + COALESCE(pp_qty, 0) + COALESCE(adj_qty, 0)) AS q,
                SUM(COALESCE(adj_qty, 0)) AS a,
                ${noteExpr} AS nt,
                ${anyNoteExpr} AS an
           FROM stock_openings WHERE factory_id = ?`
      : `SELECT product_id AS pid,
                SUM(qty + COALESCE(pp_qty, 0) + COALESCE(adj_qty, 0)) AS q,
                SUM(COALESCE(adj_qty, 0)) AS a,
                ${noteExpr} AS nt,
                ${anyNoteExpr} AS an
           FROM stock_openings WHERE company_id IN (${ph})`
    // Not bounded by `to`: a period ending before the count opens at the
    // count worked back (see slice), so the count is always the anchor.
    const res = await c.execute({ sql: `${sql} GROUP BY product_id`, args })
    const total = new Map<number, number>()
    const adj = new Map<number, number>()
    const adjNote = new Map<number, string>()
    const note = new Map<number, string>()
    for (const r of res.rows) {
      total.set(Number(r.pid), Number(r.q) || 0)
      adj.set(Number(r.pid), Number(r.a) || 0)
      if (r.nt != null && String(r.nt).trim()) adjNote.set(Number(r.pid), String(r.nt).trim())
      if (r.an != null && String(r.an).trim()) note.set(Number(r.pid), String(r.an).trim())
    }
    return { total, adj, adjNote, note }
  }

  // OIL CALLED BY ITS RIGHT NAME.
  //
  // A vessel counted as PP WITH its free fatty acid still in it is not the
  // finished oil it is filed under — it is the blend on the way there. Where
  // the count names the recipe it is being made to, the register restates it:
  // the finished oil comes DOWN by what is standing in that vessel, and the
  // shea, the RPS and the fatty oil it was made from go UP in the recipe's own
  // proportions.
  //
  // It is an adjustment, not a production. Nothing was made, nothing was
  // consumed, and the tonnage is conserved to the kilo — the same oil is
  // simply being reported under the products it actually consists of. So it
  // lands in the Adjusted column, beside the count's own correction, and every
  // product's Closing follows it because the oil really is theirs.
  const ppDetails = new Map<number, Row[]>()
  const ppScopeKey = fid ? `f${fid}` : `c${cidList[0] || getActiveCompanyId()}`
  const ppLots = await syncPpLots(ppScopeKey)
  const finishedDetails = await ppFinishedDetails(cidList, from || floor, to)
  const ppRestate = async (): Promise<Map<number, number>> => {
    const out = new Map<number, number>()
    if (fid && !whole) return out
    const scope = fid ? `f${fid}` : `c${cidList[0] || getActiveCompanyId()}`
    const res = await c.execute({
      sql: `SELECT sop.product_id AS pid, sop.qty AS qty, sop.formulation_id AS fid, sop.stage_id
              FROM stock_opening_pp sop
             WHERE sop.scope = ? AND sop.ffa = 'with'
               AND sop.formulation_id IS NOT NULL AND sop.qty > 0.0005
               -- N on the breakdown: held as the finished oil's PP, not restated.
               AND COALESCE(sop.in_use, 1) = 1`,
      args: [scope]
    })
    if (!res.rows.length) return out
    const add = (pid: number, q: number): void => {
      out.set(pid, (out.get(pid) || 0) + q)
    }
    for (const raw of res.rows) {
      const r = raw as unknown as Row
      const qty = Number(r.qty) || 0
      const lot = ppLots.get(lotKey(Number(r.pid), Number(r.stage_id)))
      const items = lot?.items?.length ? { rows: lot.items as Row[] } : await c.execute({
        sql: `SELECT product_id, qty FROM formulation_items
               WHERE formulation_id = ? AND COALESCE(kind, 'input') = 'input'`,
        args: [Number(r.fid)]
      })
      // A recipe whose inputs come to nothing cannot divide anything, and
      // splitting by a zero would put the whole tonnage on one product or none
      // at all. Left alone is the honest answer.
      const share = items.rows.reduce((t, x) => t + (Number((x as unknown as Row).qty) || 0), 0)
      if (!(share > 0)) continue
      const detail = (pid: number, q: number, basis: string): void => {
        const rows = ppDetails.get(pid) || []
        rows.push({ ...lot, kind:'PP restated', qty:q, basis })
        ppDetails.set(pid, rows)
      }
      detail(Number(r.pid), -qty, 'Opening PP reclassified into its formulation ingredients')
      // Out of the finished oil...
      add(Number(r.pid), -qty)
      // ...and into the oils it is made of, in the recipe's own ratio. The
      // LAST input carries the rounding, so the two sides cancel to the kilo
      // rather than leaving a gram of invented stock behind.
      let placed = 0
      const inputs = items.rows.map((x) => x as unknown as Row)
      inputs.forEach((x, i) => {
        const part =
          i === inputs.length - 1
            ? Math.round((qty - placed) * 1000) / 1000
            : Math.round(((qty * (Number(x.qty) || 0)) / share) * 1000) / 1000
        placed = Math.round((placed + part) * 1000) / 1000
        add(Number(x.product_id), part)
        detail(Number(x.product_id), part, `${qty} × ${Number(x.qty)} / ${share}; final ingredient carries rounding`)
      })
    }
    return out
  }

  // What the MNCs held in our tanks on the morning the register opens: every
  // deposit so far, less what they took back and what we bought from them.
  // One company of a shared site carries no opening, so it has none to split.
  const mncHeld = async (): Promise<Map<number, number>> => {
    const at = from || floor
    if (!at || (fid && !whole)) return new Map()
    const r = await c.execute({
      sql: `SELECT pid, SUM(q) AS q FROM (
              SELECT product_id AS pid, qty AS q FROM consignment_stock
               WHERE company_id IN (${ph}) AND (COALESCE(is_opening, 0) = 1 OR deposit_date < ?)
              UNION ALL SELECT product_id, -qty FROM consignment_outs WHERE company_id IN (${ph}) AND out_date < ?
              UNION ALL SELECT oil_type_id, -received_qty FROM orders o
               WHERE status = 'received' AND COALESCE(affects_stock, 1) = 1 AND company_id IN (${ph}) AND order_date < ? AND ${MNC_POOLED('o')}
            ) GROUP BY pid`,
      args: [...cidList, at, ...cidList, at, ...cidList, at]
    })
    return new Map(r.rows.map((x) => [Number(x.pid), Math.round((Number(x.q) || 0) * 1000) / 1000]))
  }

  const keys = Object.keys(SOURCES) as (keyof typeof SOURCES)[]
  const held = await mncHeld()
  const mncNames = new Map(
    (
      await c.execute({
        sql: `SELECT m.product_id AS pid, GROUP_CONCAT(DISTINCT s.name) AS names FROM consignment_stock m
                JOIN suppliers s ON s.id = m.supplier_id WHERE m.company_id IN (${ph}) GROUP BY m.product_id`,
        args: [...cidList]
      })
    ).rows.map((x) => [Number(x.pid), String(x.names || '')])
  )
  const [products, brought, restated, ...maps] = await Promise.all([
    // show_in_stock is the switch on the Products page. Filtered here rather
    // than in the page, because stockLevels() is what BOTH stock sheets are
    // built from — Book Stock reads it directly and the opening sheet maps
    // over it — so one WHERE keeps the two in step instead of two filters that
    // can drift. COALESCE, so a row written before the column existed still
    // shows.
    c.execute(
      // uom is selected because every screen that renders a stock figure
      // needs to say what the figure IS. Without it each of them fell back
      // to 'MT', so a PCS product's dispatch hovered as "526.04 MT" — the
      // quantity right, the unit invented.
      `SELECT id, code, name, category, material_type, uom, active FROM products
        WHERE COALESCE(show_in_stock, 1) = 1
        ORDER BY category, name`
    ),
    openingBalance(),
    ppRestate(),
    ...keys.map((k) => slice(SOURCES[k], 'period')),
    ...keys.map((k) => slice(SOURCES[k], 'opening'))
  ])
  const period = Object.fromEntries(keys.map((k, i) => [k, maps[i] as Map<number, number>]))
  // Each hand adjustment in the period, so the Adjusted hover can name it.
  const manualAdj = new Map<number, { kind: string; qty: number; basis: string }[]>()
  {
    const conds = ['deleted_at IS NULL', `company_id IN (${ph})`]
    const args: (string | number)[] = [...cidList]
    const lo = from || floor
    if (lo) { conds.push('adj_date >= ?'); args.push(lo) }
    if (to) { conds.push('adj_date <= ?'); args.push(to) }
    const r = await c.execute({
      sql: `SELECT product_id, adj_date, qty, note FROM stock_adjustments WHERE ${conds.join(' AND ')} ORDER BY adj_date, id`,
      args
    })
    for (const x of r.rows as unknown as Row[]) {
      const list = manualAdj.get(Number(x.product_id)) || []
      list.push({ kind: 'Adjustment', qty: Number(x.qty) || 0, basis: `${String(x.adj_date).split('-').reverse().join('-')} · ${String(x.note || '')}` })
      manualAdj.set(Number(x.product_id), list)
    }
  }
  const opening = Object.fromEntries(keys.map((k, i) => [k, maps[keys.length + i] as Map<number, number>]))

  return products.rows.map((p) => {
    const id = Number(p.id)
    const g = (m: Record<string, Map<number, number>>, k: string): number => m[k].get(id) || 0
    // A with-FFA vessel reported as the oils it is made of — see ppRestate.
    // Part of the opening, because the oil was counted; it is only being
    // attributed to the products it actually consists of.
    const restate = Math.round(((restated as Map<number, number>).get(id) || 0) * 1000) / 1000
    // `open` stays the FULL counted total (raw + PP + the adjustment) plus
    // whatever moved before the period starts — Closing has to reconcile to
    // the books whether or not the adjustment is shown on its own line, so
    // nothing here may drop it.
    const open =
      restate +
      (brought.total.get(id) || 0) +
      g(opening, 'received') + g(opening, 'mncIn') + g(opening, 'produced') + g(opening, 'byProduct') + g(opening, 'transferredIn') + g(opening, 'adjusted') -
      g(opening, 'consumed') - g(opening, 'sold') - g(opening, 'mncOut') - g(opening, 'transferredOut') - g(opening, 'packedOut') +
      g(opening, 'returnedIn') - g(opening, 'returnedOut')
    // What actually gets shown as "Opening" — Raw + PP, the adjustment held
    // out and given its own column instead. Subtracted from the full `open`
    // rather than rebuilt from Raw + PP alone, so a period that starts after
    // the count still gets its "moved before the period" component right.
    // The count's own correction, plus what a named recipe restated. Both are
    // adjustments to the opening rather than movements, so they share the
    // column — and both are already inside `open`, the restatement because it
    // is added to it two lines down.
    const adjPortion = (brought.adj.get(id) || 0) + restate
    const openingShown = Math.round((open - adjPortion) * 1000) / 1000
    const rec = g(period, 'received') + g(period, 'mncIn') - g(period, 'returnedOut')
    // A by-product of someone else's batch is produced stock all the same, so
    // it lands in the same column rather than needing one of its own.
    const prod = g(period, 'produced') + g(period, 'byProduct')
    const cons = g(period, 'consumed')
    // The restatement, on both columns at once. Deliberately kept out of every
    // figure that feeds Closing.
    const ppEq = g(period, 'ppEquiv')
    // The MNC's stock outs leave with the dispatches (shown apart on the hover and as mnc_out).
    const sld = g(period, 'sold') + g(period, 'mncOut') - g(period, 'returnedIn')
    const tIn = g(period, 'transferredIn')
    const tOut = g(period, 'transferredOut')
    // Oil that left the tank to be packed. Its own column, because "where did
    // the DALDA go" has a different answer from "who did we sell it to".
    const packed = g(period, 'packedOut')
    // Hand adjustments inside the period — shown in Adjusted, counted in Closing.
    const manual = Math.round(g(period, 'adjusted') * 1000) / 1000
    return {
      id,
      code: p.code,
      name: p.name,
      category: p.category,
      material_type: p.material_type,
      // What this product is COUNTED in. MT for everything weighed, PCS for
      // a countable item like a carton — and the two must never be added.
      uom: String(p.uom || 'MT'),
      active: p.active,
      // Raw + PP only — see openingShown above. The adjustment is its own
      // column now, so it is held out here rather than folded silently in.
      opening: openingShown,
      // The Raw + PP part of what was entered as stock brought forward,
      // rather than derived from movements before the range — kept on the
      // same footing as `opening` above so "Brought forward" + "Moved before
      // this period" still adds up to it on the hover.
      //
      // `brought.adj`, NOT `adjPortion`. The two differ by the restatement,
      // and the restatement is not inside `brought.total` — it is added to
      // `open` separately, two lines up. Taking it off here subtracted
      // something that was never in the figure, so an oil restated by 18
      // reported its counted Raw + PP as 93.15 when 75.15 was what the sheet
      // actually held, and the hover's own arithmetic then invented 18 MT of
      // movement to bridge the gap. It cancels correctly in `openingShown`
      // because `open` carries the restatement to cancel against; this
      // figure has nothing to cancel.
      opening_brought: Math.round(((brought.total.get(id) || 0) - (brought.adj.get(id) || 0)) * 1000) / 1000,
      // The correction struck on the count — the difference between what the
      // dip said and what the card said, rather than oil anybody measured.
      // Its own column; no longer folded into `opening` above.
      opening_adj: Math.round((adjPortion + ppEq + manual) * 1000) / 1000,
      // The hand adjustments' part of Adjusted, on its own.
      manual_adj: manual,
      adjustment_details: roundAdjustmentDetails([
        ...((brought.adj.get(id) || 0) ? [{kind:'Count correction',qty:brought.adj.get(id),basis:brought.adjNote.get(id) || 'Opening count correction'}] : []),
        ...(ppDetails.get(id) || []), ...(finishedDetails.get(id) || []),
        ...(manualAdj.get(id) || [])
      ]),
      // WHAT THE ADJUSTED COLUMN IS MADE OF, in three named parts.
      //
      // It carries three unlike things that happen to land in one column, and
      // a figure that is the sum of three unlike things cannot be checked. So
      // each travels on its own and the hover names it: the correction struck
      // on the count, the with-FFA vessel restated as its own oils, and the
      // batch finished out of PP. They add to `opening_adj` exactly.
      opening_adj_count: Math.round((brought.adj.get(id) || 0) * 1000) / 1000,
      // The count's own note, in the person's words — shown by the Adjusted
      // hover in place of a generic description when they wrote one.
      opening_adj_note: brought.adjNote.get(id) || '',
      // Every note the opening count carries, with or without an adjustment.
      opening_note: brought.note.get(id) || '',
      // The part of the Adjusted column that is a restatement of a PP batch
      // rather than a correction to the count, so the hover can tell them
      // apart and the two are never confused for one another.
      pp_equiv: ppEq,
      // The part of Adjusted that is a with-FFA vessel reported as the oils it
      // is made of, rather than a correction to the count.
      pp_restated: restate,
      received: rec,
      produced: prod,
      // Shown beside Produced as the +N -N it is, never added to it. Nothing
      // in `stock` below reads this.
      recirculated: g(period, 'recirculated'),
      // Consumed carries the PP equivalence too — the other half of the pair
      // that Adjusted above holds. They cancel; `stock` uses the raw `cons`.
      consumed: Math.round((cons + ppEq) * 1000) / 1000,
      sold: sld,
      mnc_in: g(period, 'mncIn'),
      mnc_out: g(period, 'mncOut'),
      mnc_bought: g(period, 'mncBought'),
      mnc_held_open: held.get(id) || 0,
      mnc_names: mncNames.get(id) || '',
      transferred_in: tIn,
      transferred_out: tOut,
      packed_out: packed,
      // Still built off the FULL `open` (Raw + PP + adjustment), so Closing
      // reconciles to the books regardless of how Opening is broken out on
      // screen — the adjustment has not gone anywhere, it is just labelled.
      stock: open + rec + prod + tIn - cons - sld - tOut - packed + manual
    }
  })
}

// The rate the physical count is valued at (₹ per stock unit): the LAST
// PURCHASE INVOICE rate (as billed — not the adjusted rate, not the bargain) of the product, else its LAST SALE rate. Inter-company bills
// (a purchase from or sale to the other company of the group) are not a market
// rate and are skipped. Intermediates are not valued at all — work in
// progress is not accounted for.
export async function productValuationRates(): Promise<Map<number, number>> {
  return new Map([...(await productValuationBasis())].map(([k, v]) => [k, v.rate]))
}

type ValBasis = { rate: number; basis: 'purchase' | 'sale'; src_id: number; src_company_id: number }
export async function productValuationBasis(): Promise<Map<number, ValBasis>> {
  const c = getClient()
  const cid = getActiveCompanyId()
  const out = new Map<number, ValBasis>()
  // This company's latest first, else the other book's (the stock is one factory's).
  const latest = async (sql: string, basis: 'purchase' | 'sale'): Promise<void> => {
    for (const r of (await c.execute({ sql, args: [cid] })).rows) {
      const pid = Number(r.pid)
      if (!out.has(pid) && Number(r.rate) > 0) out.set(pid, { rate: Number(r.rate), basis, src_id: Number(r.src_id), src_company_id: Number(r.src_company_id) })
    }
  }
  await latest(
    `SELECT o.oil_type_id AS pid, o.invoice_rate AS rate, o.id AS src_id, o.company_id AS src_company_id
       FROM orders o
       JOIN products p ON p.id = o.oil_type_id
       LEFT JOIN suppliers su ON su.id = o.supplier_id
      WHERE o.invoice_rate > 0
        AND COALESCE(p.category, '') <> 'intermediate'
        AND o.intercompany_sale_id IS NULL AND su.company_link_id IS NULL
      ORDER BY (o.company_id = ?) DESC, COALESCE(o.received_date, o.order_date) DESC, o.id DESC`,
    'purchase'
  )
  await latest(
    // An MT line under ₹1,000 is a per-KG figure typed on it (RPS-4C at 134) — skipped, not guessed at.
    `SELECT s.product_id AS pid, s.rate, s.id AS src_id, s.company_id AS src_company_id FROM sales s
       JOIN products p ON p.id = s.product_id
       LEFT JOIN customers cu ON cu.id = s.customer_id
      WHERE s.rate > 0 AND s.qty > 0 AND COALESCE(s.is_rate_adj, 0) = 0 AND s.return_supplier_id IS NULL AND COALESCE(s.sale_type, '') <> 'PACKED'
        AND NOT (COALESCE(s.uom, 'MT') = 'MT' AND s.rate < 1000)
        AND COALESCE(p.category, '') <> 'intermediate'
        AND cu.company_link_id IS NULL
      ORDER BY (s.company_id = ?) DESC, s.sale_date DESC, s.id DESC`,
    'sale'
  )
  return out
}

// Current stock of one product for a specific company (used to validate
// transfers in either direction, independent of the active company).
async function productStockForCompany(companyId: number, productId: number): Promise<number> {
  const c = getClient()
  const one = async (sql: string): Promise<number> => {
    const r = await c.execute({ sql, args: [companyId, productId] })
    return Number(r.rows[0]?.q) || 0
  }
  const rec = await one("SELECT COALESCE(SUM(received_qty), 0) AS q FROM orders WHERE status = 'received' AND COALESCE(affects_stock, 1) = 1 AND company_id = ? AND oil_type_id = ?")
  const prod = await one(
    "SELECT COALESCE(SUM(qty), 0) AS q FROM production WHERE company_id = ? AND product_id = ? AND COALESCE(kind, 'batch') <> 'recirculation'"
  )
  // By-products of other batches count as produced; only 'input' is consumed.
  const byProd = await one(
    "SELECT COALESCE(SUM(i.qty), 0) AS q FROM production_items i JOIN production p ON p.id = i.production_id WHERE i.kind = 'output' AND p.company_id = ? AND i.product_id = ? AND COALESCE(p.kind, 'batch') <> 'recirculation'"
  )
  const cons = await one(
    "SELECT COALESCE(SUM(i.qty), 0) AS q FROM production_items i JOIN production p ON p.id = i.production_id WHERE i.kind = 'input' AND p.company_id = ? AND i.product_id = ? AND COALESCE(p.kind, 'batch') <> 'recirculation'"
  )
  const sld = await one("SELECT COALESCE(SUM(qty), 0) AS q FROM sales WHERE status = 'done' AND COALESCE(affects_stock, 1) = 1 AND company_id = ? AND product_id = ?")
  const tIn = await one('SELECT COALESCE(SUM(qty), 0) AS q FROM stock_transfers WHERE to_company_id = ? AND product_id = ?')
  const tOut = await one('SELECT COALESCE(SUM(qty), 0) AS q FROM stock_transfers WHERE from_company_id = ? AND product_id = ?')
  // Returns, same rule as stockLevels: a sales return comes back in, a purchase
  // return goes back out. Kept in step here or the dispatch guard would
  // disagree with the register it is meant to protect.
  const retIn = await one(`SELECT COALESCE(SUM(ni.qty), 0) AS q FROM note_items ni JOIN notes nt ON nt.id = ni.note_id
                           WHERE nt.note_type = 'credit' AND nt.party_type = 'customer' AND nt.company_id = ? AND ni.product_id = ?`)
  const retOut = await one(`SELECT COALESCE(SUM(ni.qty), 0) AS q FROM note_items ni JOIN notes nt ON nt.id = ni.note_id
                            WHERE nt.note_type = 'debit' AND nt.party_type = 'supplier' AND nt.company_id = ? AND ni.product_id = ?`)
  await ensureStockAdjustments()
  const adj = await one('SELECT COALESCE(SUM(qty), 0) AS q FROM stock_adjustments WHERE deleted_at IS NULL AND company_id = ? AND product_id = ?')
  return rec + prod + byProd + tIn - cons - sld - tOut + retIn - retOut + adj
}

// Day zero for every stock figure.
// -----------------------------------------------------------------------------
// A counted opening is a BALANCE, not a movement. 163.46 MT of CPO in the tank
// on 1 September already embodies every drum bought and every litre consumed
// before that morning — that is what counting a tank means. Adding those
// earlier movements on top of it counts them twice.
//
// That is exactly what the register was doing: CPO's opening read 417.285
// against a count sheet that says 163.46, and CPO-BUNGE read 544 against a
// sheet where it was never counted at all. The difference in both cases was
// pre-opening movement brought forward a second time.
//
// So movements dated before the opening are not stock arithmetic any more.
// They are not deleted and are still on their own documents — the purchase, the
// dispatch, the production run — they are simply superseded by the count, which
// is the whole point of striking one.
//
// This lives at module level because the hover has to answer the question the
// same way the cell does. It did not, and that is why MAHUWA's Receipt read 0
// while its tooltip listed five suppliers and 159.675 MT: all five landed in
// July and August, before the books opened.
//
// Applied only when EVERY selected company has an opening of its own: rolling
// two companies together must never cut one company's history short with the
// other's later start date. A company with no opening keeps its full history.
/** The day a company's site opened its books — the register starts there, so
 *  nothing dated before it (a hand adjustment included) can show in it. */
export async function bookOpeningDate(companyId: number): Promise<string> {
  const cids = [Number(companyId)].filter((x) => x > 0)
  return openingFloor(cids, await factoryOfCompanies(cids))
}

async function openingFloor(cidList: number[], factoryId = 0): Promise<string> {
  if (!cidList.length) return ''
  // One opening set per factory, so the cut is simply the day that site's
  // books opened — there is no need to check that every company has an
  // opening of its own, which is what used to drop the cut entirely when a
  // second company at the same plant had none.
  if (factoryId) {
    const fr = await getClient().execute({
      sql: 'SELECT MIN(as_of) AS first FROM stock_openings WHERE factory_id = ?',
      args: [factoryId]
    })
    const first = (fr.rows[0] as unknown as Row | undefined)?.first
    return first ? String(first).slice(0, 10) : ''
  }
  const ph = cidList.map(() => '?').join(', ')
  const res = await getClient().execute({
    sql: `SELECT COUNT(DISTINCT company_id) AS cos, MIN(as_of) AS first
          FROM stock_openings WHERE company_id IN (${ph})`,
    args: [...cidList]
  })
  const r = res.rows[0] as unknown as Row | undefined
  if (!r || Number(r.cos) !== cidList.length || !r.first) return ''
  return String(r.first).slice(0, 10)
}

// Party-wise breakdown per product for the active company: who we RECEIVED
// each raw product from (suppliers, on received purchases) and who we
// DISPATCHED each product to (customers, on done stock-tracked sales). Used for
// the hover detail on the Stock page's Receipt / Dispatch columns.
export async function stockPartyBreakdown(
  companyIds?: number[],
  range?: { from?: string; to?: string }
): Promise<Record<number, { receipt: Row[]; dispatch: Row[]; packed: Row[]; produced: Row[]; consumed: Row[]; recirculated: Row[] }>> {
  const c = getClient()
  const cidList = (companyIds || []).map(Number).filter((x) => x > 0)
  // The SAME default scope stockLevels uses — the whole factory, not the active
  // company.
  //
  // This is what made the hover contradict the cell it explains. With no
  // company list passed, stockLevels read every company at the site while this
  // read one, so a factory-wise register showed a receipt of 137.795 and its
  // tooltip listed 39.25 — the one company's share of it. Worse, a product
  // whose only receipt belonged to the OTHER company had a figure and an empty
  // tooltip, which is the "hover does not work" that kept coming back.
  //
  // The comment further down already says the split must cover the same period
  // the register shows. It has to cover the same COMPANIES too.
  if (!cidList.length) cidList.push(...(await companiesOfFactory()))
  const ph = cidList.map(() => '?').join(', ')
  const multi = cidList.length > 1
  // The split must cover the SAME period the register shows, or the hover
  // contradicts the row it belongs to. Dates match stockLevels exactly — and
  // that includes its floor: with no range asked for, stockLevels still begins
  // at the counted opening, so this has to as well. Reading the range alone was
  // how a cell showing 0 came to have a tooltip listing 159.675 MT.
  const asked = String(range?.from || '')
  const to = String(range?.to || '')
  const fid = await factoryOfCompanies(cidList)
  const floor = await openingFloor(cidList, fid)
  const from = asked || floor
  const bounds = (dateExpr: string): { sql: string; args: string[] } => {
    const parts: string[] = []
    const args: string[] = []
    if (from) {
      parts.push(`AND ${dateExpr} >= ?`)
      args.push(from)
    }
    if (to) {
      parts.push(`AND ${dateExpr} <= ?`)
      args.push(to)
    }
    return { sql: parts.join(' '), args }
  }
  // Same date rule stockLevels uses for its own Receipt column — a tanker
  // purchase counts on the day it was actually emptied, a consignment/direct
  // one on its invoice date. Without this, a receipt that the register places
  // in this period (by received_date) could still be filtered out of the
  // party breakdown here (still going by order_date alone), leaving the cell
  // with a total but no names to show for it on hover.
  const recDateExpr = `CASE WHEN COALESCE(o.is_consignment, 0) = 1
                             THEN o.order_date
                             ELSE COALESCE(o.received_date, o.order_date) END`
  const recB = bounds(recDateExpr)
  // Same rule as the register's Dispatch column above — the hover has to cover
  // exactly the period the cell it explains does.
  const dispB = bounds('s.sale_date')
  const out: Record<number, { receipt: Row[]; dispatch: Row[]; packed: Row[]; produced: Row[]; consumed: Row[]; recirculated: Row[] }> = {}
  const ensure = (pid: number): { receipt: Row[]; dispatch: Row[]; packed: Row[]; produced: Row[]; consumed: Row[]; recirculated: Row[] } =>
    (out[pid] ??= { receipt: [], dispatch: [], packed: [], produced: [], consumed: [], recirculated: [] })

  // A RUN IS NAMED BY ITS PLANT, NOT BY THE BOOKS IT WAS FILED UNDER.
  //
  // Buying and selling belong to a company — there is a supplier, an invoice
  // and a ledger behind them — so those rows lead with the company. Production
  // does not: a batch is work on the plant floor and its output lands in one
  // set of tanks, whichever company happened to be selected when it was
  // recorded. Reading "KR FINMARK PVT LTD · SHEA-BASED" against 35 MT said the
  // oil was made by a company, which is not a thing that happened.
  //
  // The company name is still the fallback, for a site that has no factory
  // assigned yet — a nameless row would be worse than a wrong one.
  const site = (plant: unknown, party: unknown): string =>
    multi ? `${plant || '—'} · ${party}` : String(party)

  // With more than one company in view, the party rows say whose books each
  // figure belongs to — COMPANY first, then the party. Reading a factory-wise
  // register the question is "which of my two companies bought this", and the
  // company was arriving last, after a supplier name long enough to push it
  // out of sight. Leading with it also lines the rows up by company, so a
  // hover listing eight receipts groups itself.
  const rec = await c.execute({
    sql: `SELECT o.oil_type_id AS pid, COALESCE(s.name, 'Unknown') AS party, co.name AS company, SUM(o.received_qty) AS qty
          FROM orders o
          LEFT JOIN suppliers s ON s.id = o.supplier_id
          LEFT JOIN companies co ON co.id = o.company_id
          WHERE o.status = 'received' AND COALESCE(o.affects_stock, 1) = 1 AND o.company_id IN (${ph}) ${recB.sql}
            AND NOT (${MNC_POOLED('o')})
          GROUP BY o.oil_type_id, s.name, o.company_id
          HAVING SUM(o.received_qty) > 0
          ORDER BY qty DESC`,
    args: [...cidList, ...recB.args]
  })
  for (const r of rec.rows)
    ensure(Number(r.pid)).receipt.push({
      party: multi ? `${r.company || '—'} · ${r.party}` : String(r.party),
      qty: Number(r.qty) || 0
    })
  // MNC oil in and out of our tanks — see MNC_POOLED.
  await ensureOuts()
  for (const [tbl, dt, where, list, label] of [
    ['consignment_stock', 'x.deposit_date', 'AND COALESCE(x.is_opening, 0) = 0', 'receipt', 'MNC stock in'],
    ['consignment_outs', 'x.out_date', '', 'dispatch', 'MNC stock out']
  ] as const) {
    const b = bounds(dt)
    const r = await c.execute({
      sql: `SELECT x.product_id AS pid, COALESCE(s.name, 'Unknown') AS party, co.name AS company, SUM(x.qty) AS qty
              FROM ${tbl} x
              LEFT JOIN suppliers s ON s.id = x.supplier_id
              LEFT JOIN companies co ON co.id = x.company_id
             WHERE x.company_id IN (${ph}) ${where} ${b.sql}
             GROUP BY x.product_id, s.name, x.company_id
            HAVING SUM(x.qty) > 0`,
      args: [...cidList, ...b.args]
    })
    for (const x of r.rows)
      ensure(Number(x.pid))[list].push({
        party: `${multi ? `${x.company || '—'} · ` : ''}${String(x.party)} (${label})`,
        qty: Number(x.qty) || 0,
        mnc: true
      })
  }
  // What we bought out of an MNC's pool: not a receipt into the tanks, but the
  // "Our own" view lists it as one, so it travels beside the receipts.
  const bought = await c.execute({
    sql: `SELECT o.oil_type_id AS pid, COALESCE(s.name, 'Unknown') AS party, co.name AS company, SUM(o.received_qty) AS qty
            FROM orders o
            LEFT JOIN suppliers s ON s.id = o.supplier_id
            LEFT JOIN companies co ON co.id = o.company_id
           WHERE o.status = 'received' AND COALESCE(o.affects_stock, 1) = 1 AND o.company_id IN (${ph}) ${recB.sql}
             AND ${MNC_POOLED('o')}
           GROUP BY o.oil_type_id, s.name, o.company_id
          HAVING SUM(o.received_qty) > 0`,
    args: [...cidList, ...recB.args]
  })
  for (const r of bought.rows) {
    const e = ensure(Number(r.pid)) as Record<string, Row[]>
    ;(e.bought ??= []).push({ party: `${multi ? `${r.company || '—'} · ` : ''}${String(r.party)} (bought from its stock with us)`, qty: Number(r.qty) || 0 })
  }
  // The same movements entry by entry, for the Combined view's two share rows:
  // the MNC's in / taken back / sold to us, and our own sales of that product.
  {
    const inB = bounds('x.deposit_date')
    const outB = bounds('x.out_date')
    const moves = await c.execute({
      sql: `SELECT * FROM (
              SELECT 'in' AS kind, x.product_id AS pid, x.deposit_date AS d, COALESCE(NULLIF(TRIM(x.tanker_no), ''), x.note, '') AS ref, x.qty AS qty, co.name AS company
                FROM consignment_stock x LEFT JOIN companies co ON co.id = x.company_id
               WHERE COALESCE(x.is_opening, 0) = 0 AND x.company_id IN (${ph}) ${inB.sql}
              UNION ALL
              SELECT 'out', x.product_id, x.out_date, COALESCE(x.note, ''), x.qty, co.name
                FROM consignment_outs x LEFT JOIN companies co ON co.id = x.company_id
               WHERE x.company_id IN (${ph}) ${outB.sql}
              UNION ALL
              SELECT 'bought', o.oil_type_id, o.order_date, COALESCE(o.invoice_no, ''), o.received_qty, co.name
                FROM orders o LEFT JOIN companies co ON co.id = o.company_id
               WHERE o.status = 'received' AND COALESCE(o.affects_stock, 1) = 1 AND o.company_id IN (${ph}) ${recB.sql}
                 AND ${MNC_POOLED('o')}
              UNION ALL
              SELECT 'sale', s.product_id, s.sale_date, COALESCE(s.invoice_no, '') || ' · ' || COALESCE(cu.name, s.customer, ''), SUM(s.qty), co.name
                FROM sales s
                LEFT JOIN customers cu ON cu.id = s.customer_id
                LEFT JOIN companies co ON co.id = s.company_id
                LEFT JOIN packagings pk ON pk.id = s.packaging_id
               WHERE s.status = 'done' AND COALESCE(s.affects_stock, 1) = 1 AND s.company_id IN (${ph})
                 AND s.product_id IN (SELECT product_id FROM consignment_stock)
                 AND NOT (COALESCE(s.sale_type, 'LOOSE') = 'PACKED' AND pk.product_id IS NOT NULL)
                 ${dispB.sql}
               GROUP BY s.product_id, s.company_id, s.sale_date, s.invoice_no, COALESCE(cu.name, s.customer, '')
            ) WHERE qty <> 0 ORDER BY d DESC`,
      args: [...cidList, ...inB.args, ...cidList, ...outB.args, ...cidList, ...recB.args, ...cidList, ...dispB.args]
    })
    // The company is named only where a product's entries sit in more than one.
    const cos = new Map<number, Set<string>>()
    for (const r of moves.rows) cos.set(Number(r.pid), (cos.get(Number(r.pid)) || new Set<string>()).add(String(r.company || '')))
    for (const r of moves.rows) {
      const e = ensure(Number(r.pid)) as Record<string, Row[]>
      ;(e.moves ??= []).push({
        kind: String(r.kind),
        date: String(r.d || '').slice(0, 10),
        ref: [String(r.ref || '').replace(/^ · | · $/g, ''), (cos.get(Number(r.pid))?.size || 0) > 1 ? String(r.company || '') : ''].filter(Boolean).join(' · '),
        qty: Number(r.qty) || 0
      })
    }
  }

  // A PACKED sale of a finished good leaves from the SKU shelf, not from the
  // bulk tank — the oil came out of the tank earlier, as packing, and is
  // already in the Packed column. Counting it here too would dispatch the same
  // oil twice, which is why the register's own `sold` source excludes it.
  //
  // The hover did not, and that is why DALDA's Dispatch cell read 0 while its
  // tooltip listed 51.05 MT: those were packed sales the cell had correctly
  // left out. Same exclusion, verbatim, so the two cannot drift again.
  const disp = await c.execute({
    sql: `SELECT s.product_id AS pid, COALESCE(cu.name, s.customer, 'Unknown') AS party, co.name AS company, SUM(s.qty) AS qty
          FROM sales s
          LEFT JOIN customers cu ON cu.id = s.customer_id
          LEFT JOIN companies co ON co.id = s.company_id
          LEFT JOIN packagings pk ON pk.id = s.packaging_id
          WHERE s.status = 'done' AND COALESCE(s.affects_stock, 1) = 1 AND s.company_id IN (${ph})
            AND NOT (COALESCE(s.sale_type, 'LOOSE') = 'PACKED' AND pk.product_id IS NOT NULL)
            ${dispB.sql}
          GROUP BY s.product_id, COALESCE(cu.name, s.customer), s.company_id
          HAVING SUM(s.qty) > 0
          ORDER BY qty DESC`,
    args: [...cidList, ...dispB.args]
  })
  for (const r of disp.rows)
    ensure(Number(r.pid)).dispatch.push({
      party: multi ? `${r.company || '—'} · ${r.party}` : String(r.party),
      qty: Number(r.qty) || 0
    })

  const prodB = bounds('p.prod_date')

  // Output of a run, plus by-product lines, exactly as the register's own
  // `produced` and `byProduct` sources add them together — recirculation
  // excluded from both, as it is there. Without that the tooltip contradicted
  // the cell it explains: a product whose only run was a recirculation showed
  // Produced 0 and hovered "Production run 1 MT". It has a column and a hover
  // of its own; it does not belong in this one.
  const made = await c.execute({
    sql: `SELECT pid, party, plant, SUM(qty) AS qty FROM (
            SELECT p.product_id AS pid, COALESCE(NULLIF(TRIM(r.name), ''), rp.name || ' recipe', NULLIF(TRIM(op.name), '') || ' (One-Time Run)', 'Production run') AS party,
                   COALESCE(f.name, co.name) AS plant, p.qty AS qty
              FROM production p
              LEFT JOIN formulations r ON r.id = p.formulation_id
              LEFT JOIN products rp ON rp.id = r.product_id
              LEFT JOIN products op ON op.id = p.product_id
              LEFT JOIN companies co ON co.id = p.company_id
              LEFT JOIN factories f ON f.id = co.factory_id
             WHERE p.company_id IN (${ph}) AND COALESCE(p.kind, 'batch') <> 'recirculation' ${prodB.sql}
            UNION ALL
            SELECT i.product_id AS pid, COALESCE(NULLIF(TRIM(r.name), ''), rp.name || ' recipe', NULLIF(TRIM(op.name), '') || ' (One-Time Run)', 'Production run') || ' · by-product' AS party,
                   COALESCE(f.name, co.name) AS plant, i.qty AS qty
              FROM production_items i
              JOIN production p ON p.id = i.production_id
              LEFT JOIN formulations r ON r.id = p.formulation_id
              LEFT JOIN products rp ON rp.id = r.product_id
              LEFT JOIN products op ON op.id = p.product_id
              LEFT JOIN companies co ON co.id = p.company_id
              LEFT JOIN factories f ON f.id = co.factory_id
             WHERE i.kind = 'output' AND p.company_id IN (${ph})
               AND COALESCE(p.kind, 'batch') <> 'recirculation' ${prodB.sql}
          ) GROUP BY pid, party, plant HAVING SUM(qty) > 0 ORDER BY qty DESC`,
    args: [...cidList, ...prodB.args, ...cidList, ...prodB.args]
  })
  for (const r of made.rows)
    ensure(Number(r.pid)).produced.push({
      party: site(r.plant, r.party),
      qty: Number(r.qty) || 0
    })

  // RECIRCULATION, run by run.
  //
  // Every other column's hover answers "who" — which supplier, which customer.
  // This one answers "when", because recirculation has no counterparty: the
  // oil went through the plant and came back. So each line is the day and the
  // plant it happened on, which is what makes the figure checkable against the
  // Production page.
  const recircRuns = await c.execute({
    sql: `SELECT p.product_id AS pid, p.prod_date AS d,
                 COALESCE(f.name, co.name) AS plant, r.name AS recipe, SUM(p.qty) AS qty
            FROM production p
            LEFT JOIN formulations r ON r.id = p.formulation_id
            LEFT JOIN products rp ON rp.id = r.product_id
            LEFT JOIN companies co ON co.id = p.company_id
            LEFT JOIN factories f ON f.id = co.factory_id
           WHERE COALESCE(p.kind, 'batch') = 'recirculation'
             AND p.company_id IN (${ph}) ${prodB.sql}
           GROUP BY p.product_id, p.prod_date, plant, recipe
           HAVING SUM(p.qty) > 0
           ORDER BY p.prod_date DESC`,
    args: [...cidList, ...prodB.args]
  })
  for (const r of recircRuns.rows)
    ensure(Number(r.pid)).recirculated.push({
      // Sent in pieces, so the label is assembled where dates are formatted.
      // `party` is the same line pre-joined, for anything reading this list
      // without knowing what is in it.
      date: String(r.d || ''),
      plant: String(r.plant || ''),
      recipe: String(r.recipe || ''),
      party: [String(r.d || ''), String(r.plant || ''), String(r.recipe || '')]
        .filter(Boolean)
        .join(' \u00b7 '),
      qty: Number(r.qty) || 0
    })

  // WHAT THE COLUMN COUNTS, LINE BY LINE — and it counts two things.
  //
  // 'input' is oil drawn out of the tanks for a batch. 'pp_equiv' is oil a
  // batch used WITHOUT drawing it: the vessel already held it, blended, when
  // the PP was made, so the Consumed cell adds it (see the ppEquiv source) and
  // the hover has to as well, or it explains less than the figure above it.
  //
  // The PP lines say so in their own name — SHEA-BASED (Op. Stock PP,
  // Finished) — because the two are not the same event and a reader checking
  // the day's sheet will find only the first one on it.
  //
  // A 'loss' line is neither consumed nor produced — it just goes — and
  // recirculation is excluded from both, exactly as the register's own sources
  // exclude them, or the hover would out-total the cell it explains.
  const used = await c.execute({
    sql: `SELECT pid, party, plant, SUM(qty) AS qty FROM (
            SELECT i.product_id AS pid,
                   COALESCE(NULLIF(TRIM(r.name), ''), rp.name || ' recipe', NULLIF(TRIM(op.name), '') || ' (One-Time Run)', 'Production run')
                     -- OIL THAT CAME OUT OF A VESSEL, NOT A TANK.
                     -- A batch that drew this product from its own partly
                     -- processed stock records the draw in pp_draws. The
                     -- quantity is the same either way, but where it came from
                     -- is the difference between oil that was bought and oil
                     -- that was already half made — so the line says which.
                     || CASE WHEN EXISTS (
                          SELECT 1 FROM pp_draws d
                           WHERE d.production_id = p.id AND d.product_id = i.product_id
                        ) THEN ' (Op. Stock PP, Finished)' ELSE '' END AS party,
                   COALESCE(f.name, co.name) AS plant, i.qty AS qty
              FROM production_items i
              JOIN production p ON p.id = i.production_id
              LEFT JOIN formulations r ON r.id = p.formulation_id
              LEFT JOIN products rp ON rp.id = r.product_id
              LEFT JOIN products op ON op.id = p.product_id
              LEFT JOIN companies co ON co.id = p.company_id
              LEFT JOIN factories f ON f.id = co.factory_id
             WHERE i.kind = 'input' AND p.company_id IN (${ph})
               AND COALESCE(p.kind, 'batch') <> 'recirculation' ${prodB.sql}
            UNION ALL
            SELECT i.product_id AS pid,
                   COALESCE(NULLIF(TRIM(r.name), ''), rp.name || ' recipe', NULLIF(TRIM(op.name), '') || ' (One-Time Run)', 'Production run') || ' (Op. Stock PP, Finished)' AS party,
                   COALESCE(f.name, co.name) AS plant, i.qty AS qty
              FROM production_items i
              JOIN production p ON p.id = i.production_id
              LEFT JOIN formulations r ON r.id = p.formulation_id
              LEFT JOIN products rp ON rp.id = r.product_id
              LEFT JOIN products op ON op.id = p.product_id
              LEFT JOIN companies co ON co.id = p.company_id
              LEFT JOIN factories f ON f.id = co.factory_id
             WHERE i.kind = 'pp_equiv' AND p.company_id IN (${ph})
               AND COALESCE(p.kind, 'batch') <> 'recirculation' ${prodB.sql}
          ) GROUP BY pid, party, plant HAVING SUM(qty) > 0 ORDER BY qty DESC`,
    args: [...cidList, ...prodB.args, ...cidList, ...prodB.args]
  })
  for (const r of used.rows)
    ensure(Number(r.pid)).consumed.push({
      party: site(r.plant, r.party),
      qty: Number(r.qty) || 0
    })

  // Note returns move stock, so the register's Receipt and Dispatch figures are
  // already NET of them. Without these lines the hover listed only the sales
  // (or purchases) and never added up to the cell above it. They come back
  // signed negative, which is also how they read: goods going the other way.
  const noteB = bounds('nt.note_date')
  const noteSide = async (
    noteType: 'credit' | 'debit',
    partyType: 'customer' | 'supplier',
    master: string
  ): Promise<Row[]> => {
    const res = await c.execute({
      sql: `SELECT ni.product_id AS pid, COALESCE(m.name, 'Unknown') AS party, co.name AS company,
                   nt.note_no AS note_no, SUM(ni.qty) AS qty
            FROM note_items ni
            JOIN notes nt ON nt.id = ni.note_id
            LEFT JOIN ${master} m ON m.id = nt.party_id
            LEFT JOIN companies co ON co.id = nt.company_id
            WHERE nt.note_type = ? AND nt.party_type = ? AND ni.product_id IS NOT NULL
              AND nt.company_id IN (${ph}) ${noteB.sql}
            GROUP BY ni.product_id, m.name, nt.company_id, nt.note_no
            HAVING SUM(ni.qty) > 0
            ORDER BY qty DESC`,
      args: [noteType, partyType, ...cidList, ...noteB.args]
    })
    return res.rows as unknown as Row[]
  }
  for (const r of await noteSide('credit', 'customer', 'customers'))
    ensure(Number(r.pid)).dispatch.push({
      party: `${multi ? `${r.company || '—'} · ${r.party}` : String(r.party)} — return ${r.note_no}`,
      qty: -(Number(r.qty) || 0),
      isReturn: true
    })
  for (const r of await noteSide('debit', 'supplier', 'suppliers'))
    ensure(Number(r.pid)).receipt.push({
      party: `${multi ? `${r.company || '—'} · ${r.party}` : String(r.party)} — return ${r.note_no}`,
      qty: -(Number(r.qty) || 0),
      isReturn: true
    })

  // Which SKUs the packed tonnage went into. Same conversion and the same
  // 'packing'-only rule as the packedOut source in stockLevels, so the lines
  // add up to the cell they explain rather than to a different definition of it.
  //
  // Pieces come back alongside the tonnage because that is how the packing hall
  // counts: a line reading "17,105 pieces · 256.575 MT" can be checked against
  // the day's sheet, where "256.575 MT" alone cannot.
  const packB = bounds('a.adj_date')
  const packMT = `
    CASE
      WHEN COALESCE(pk.unit_size, 0) > 0 THEN
        CASE UPPER(COALESCE(pk.unit_uom, 'KG'))
          WHEN 'GM' THEN pk.unit_size / 1000.0
          WHEN 'G' THEN pk.unit_size / 1000.0
          WHEN 'ML' THEN pk.unit_size / 1000.0
          WHEN 'QUINTAL' THEN pk.unit_size * 100.0
          WHEN 'MT' THEN pk.unit_size * 1000.0
          WHEN 'TON' THEN pk.unit_size * 1000.0
          WHEN 'KL' THEN pk.unit_size * 1000.0
          ELSE pk.unit_size
        END
      ELSE
        CASE UPPER(COALESCE(pk.base_uom, 'KG'))
          WHEN 'GM' THEN pk.base_per_pouch / 1000.0
          WHEN 'G' THEN pk.base_per_pouch / 1000.0
          WHEN 'ML' THEN pk.base_per_pouch / 1000.0
          WHEN 'QUINTAL' THEN pk.base_per_pouch * 100.0
          WHEN 'MT' THEN pk.base_per_pouch * 1000.0
          WHEN 'TON' THEN pk.base_per_pouch * 1000.0
          WHEN 'KL' THEN pk.base_per_pouch * 1000.0
          ELSE pk.base_per_pouch
        END
    END * (${SKU_BOX_MULT}) / 1000.0`
  const packed = await c.execute({
    sql: `SELECT pk.product_id AS pid, pk.name AS sku, co.name AS company,
                 SUM(a.delta) AS pieces, SUM(a.delta * (${packMT})) AS qty
          FROM sku_adjustments a
          JOIN packagings pk ON pk.id = a.packaging_id
          LEFT JOIN companies co ON co.id = a.company_id
          WHERE pk.product_id IS NOT NULL
            AND COALESCE(a.kind, CASE WHEN a.delta < 0 THEN 'correction' ELSE 'packing' END) = 'packing'
            AND a.company_id IN (${ph}) ${packB.sql}
          GROUP BY pk.product_id, pk.id, a.company_id
          HAVING SUM(a.delta) <> 0
          ORDER BY qty DESC`,
    args: [...cidList, ...packB.args]
  })
  for (const r of packed.rows)
    ensure(Number(r.pid)).packed.push({
      party: multi ? `${r.sku} · ${r.company || ''}` : String(r.sku),
      pieces: Number(r.pieces) || 0,
      qty: Number(r.qty) || 0
    })

  return out
}

// Available stock of ONE product in the ACTIVE company, using the same formula
// as stockLevels. A specific sale or production run can be excluded from the
// maths so an edit/toggle/delete doesn't count its own (pre-change) effect.
export async function productStockAvailable(
  productId: number,
  opts: { excludeSaleId?: number; excludeProductionId?: number } = {}
): Promise<number> {
  const c = getClient()
  const cid = getActiveCompanyId()
  const one = async (sql: string, args: number[]): Promise<number> => {
    const r = await c.execute({ sql, args })
    return Number(r.rows[0]?.q) || 0
  }
  const exP = opts.excludeProductionId
  const exS = opts.excludeSaleId
  const rec = await one(
    "SELECT COALESCE(SUM(received_qty), 0) AS q FROM orders WHERE status = 'received' AND COALESCE(affects_stock, 1) = 1 AND company_id = ? AND oil_type_id = ?",
    [cid, productId]
  )
  const prod = await one(
    `SELECT COALESCE(SUM(qty), 0) AS q FROM production WHERE company_id = ? AND product_id = ?${exP ? ' AND id <> ?' : ''}`,
    exP ? [cid, productId, exP] : [cid, productId]
  )
  const byProd = await one(
    `SELECT COALESCE(SUM(i.qty), 0) AS q FROM production_items i JOIN production p ON p.id = i.production_id WHERE i.kind = 'output' AND p.company_id = ? AND i.product_id = ?${exP ? ' AND p.id <> ?' : ''}`,
    exP ? [cid, productId, exP] : [cid, productId]
  )
  const cons = await one(
    `SELECT COALESCE(SUM(i.qty), 0) AS q FROM production_items i JOIN production p ON p.id = i.production_id WHERE i.kind = 'input' AND p.company_id = ? AND i.product_id = ?${exP ? ' AND p.id <> ?' : ''}`,
    exP ? [cid, productId, exP] : [cid, productId]
  )
  const sld = await one(
    `SELECT COALESCE(SUM(qty), 0) AS q FROM sales WHERE status = 'done' AND COALESCE(affects_stock, 1) = 1 AND company_id = ? AND product_id = ?${exS ? ' AND id <> ?' : ''}`,
    exS ? [cid, productId, exS] : [cid, productId]
  )
  const tIn = await one('SELECT COALESCE(SUM(qty), 0) AS q FROM stock_transfers WHERE to_company_id = ? AND product_id = ?', [cid, productId])
  const tOut = await one('SELECT COALESCE(SUM(qty), 0) AS q FROM stock_transfers WHERE from_company_id = ? AND product_id = ?', [cid, productId])
  // Returns, same rule as stockLevels — the availability guard has to see the
  // same balance the Stock page shows, or a dispatch would be refused (or
  // allowed) on a figure nobody can reconcile.
  const retIn = await one(
    `SELECT COALESCE(SUM(ni.qty), 0) AS q FROM note_items ni JOIN notes nt ON nt.id = ni.note_id
     WHERE nt.note_type = 'credit' AND nt.party_type = 'customer' AND nt.company_id = ? AND ni.product_id = ?`,
    [cid, productId]
  )
  const retOut = await one(
    `SELECT COALESCE(SUM(ni.qty), 0) AS q FROM note_items ni JOIN notes nt ON nt.id = ni.note_id
     WHERE nt.note_type = 'debit' AND nt.party_type = 'supplier' AND nt.company_id = ? AND ni.product_id = ?`,
    [cid, productId]
  )
  await ensureStockAdjustments()
  const adj = await one(
    'SELECT COALESCE(SUM(qty), 0) AS q FROM stock_adjustments WHERE deleted_at IS NULL AND company_id = ? AND product_id = ?',
    [cid, productId]
  )
  return rec + prod + byProd + tIn - cons - sld - tOut + retIn - retOut + adj
}

// Transfers involving the active company (either direction), newest first.
export async function listStockTransfers(): Promise<Row[]> {
  const cid = getActiveCompanyId()
  const res = await getClient().execute({
    sql: `SELECT t.*, p.code AS product_code, p.name AS product_name,
                 fc.name AS from_company_name, tc.name AS to_company_name
          FROM stock_transfers t
          LEFT JOIN products p ON p.id = t.product_id
          LEFT JOIN companies fc ON fc.id = t.from_company_id
          LEFT JOIN companies tc ON tc.id = t.to_company_id
          WHERE t.from_company_id = ? OR t.to_company_id = ?
          ORDER BY t.id DESC`,
    args: [cid, cid]
  })
  return res.rows.map((r) => {
    const o: Row = {}
    for (const k of res.columns) o[k] = (r as Row)[k]
    o.direction = Number(o.from_company_id) === cid ? 'out' : 'in'
    return o
  })
}

// Move stock FROM the active company TO another company.
export async function createStockTransfer(v: Row): Promise<{ id: number }> {
  const from = getActiveCompanyId()
  const to = Number(v.to_company_id) || 0
  const productId = Number(v.product_id) || 0
  const qty = Number(v.qty) || 0
  if (!to || to === from) throw new Error('Choose a different destination company')
  if (!productId) throw new Error('Select a product')
  if (qty <= 0) throw new Error('Quantity must be greater than zero')
  const avail = await productStockForCompany(from, productId)
  if (qty > avail + 1e-6) throw new Error(`Only ${avail.toFixed(3)} in stock to transfer`)
  const res = await getClient().execute({
    sql: `INSERT INTO stock_transfers (from_company_id, to_company_id, product_id, qty, uom, transfer_date, note)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [from, to, productId, qty, v.uom || 'MT', v.transfer_date, v.note ? String(v.note).trim() : null]
  })
  return { id: Number(res.lastInsertRowid) }
}

// Reverse a transfer — only if the destination still holds enough to give back.
export async function deleteStockTransfer(id: number): Promise<{ id: number }> {
  const c = getClient()
  const cur = await c.execute({ sql: 'SELECT * FROM stock_transfers WHERE id = ?', args: [id] })
  if (!cur.rows.length) return { id }
  const t = cur.rows[0]
  const destStock = await productStockForCompany(Number(t.to_company_id), Number(t.product_id))
  if (destStock - Number(t.qty) < -1e-6) {
    throw new Error('Cannot reverse — the destination company has already used this stock')
  }
  await c.execute({ sql: 'DELETE FROM stock_transfers WHERE id = ?', args: [id] })
  return { id }
}

export async function stockMap(): Promise<Record<number, number>> {
  const levels = await stockLevels()
  const out: Record<number, number> = {}
  for (const l of levels) out[l.id as number] = l.stock as number
  return out
}

// "Produce more" signal per finished product:
//   demand  = pending (undelivered) sales qty + remaining sales-bargain commitments
//   shortfall = demand − finished stock
//   raw_short = even producing the shortfall, some formula component is short on stock
export async function productionNeeds(): Promise<Row[]> {
  const c = getClient()
  const cid = getActiveCompanyId()
  const levels = await stockLevels()
  const stockOf: Record<number, number> = {}
  for (const l of levels) stockOf[l.id as number] = l.stock as number

  const num = async (sql: string, key: string): Promise<Map<number, number>> => {
    const r = await c.execute({ sql, args: [cid] })
    const m = new Map<number, number>()
    for (const row of r.rows) m.set(Number(row[key]), Number(row.q) || 0)
    return m
  }

  // A rejected invoice will never actually ship — it stays on record for the
  // Credit Note against it, but shouldn't keep demanding production for
  // something that's never going out.
  const pending = await num(
    "SELECT product_id AS pid, SUM(qty) AS q FROM sales WHERE status != 'done' AND COALESCE(affects_stock, 1) = 1 AND rejected_at IS NULL AND company_id = ? GROUP BY product_id",
    'pid'
  )

  // Remaining per sales bargain → summed per product.
  const bargains = await c.execute({
    sql: 'SELECT id, product_id, qty FROM sales_bargains WHERE company_id = ?',
    args: [cid]
  })
  const soldByB = await num(
    'SELECT sales_bargain_id AS bid, SUM(qty) AS q FROM sales WHERE sales_bargain_id IS NOT NULL AND company_id = ? GROUP BY sales_bargain_id',
    'bid'
  )
  const contractRemaining = new Map<number, number>()
  for (const b of bargains.rows) {
    const pid = Number(b.product_id)
    const rem = Math.max(0, (Number(b.qty) || 0) - (soldByB.get(Number(b.id)) || 0))
    contractRemaining.set(pid, (contractRemaining.get(pid) || 0) + rem)
  }

  // Formulations + items, to test whether raw can cover the shortfall.
  const forms = await c.execute('SELECT id, product_id FROM formulations')
  const formByProduct = new Map<number, number>()
  for (const f of forms.rows) formByProduct.set(Number(f.product_id), Number(f.id))
  const itemsRes = await c.execute('SELECT formulation_id, product_id, qty FROM formulation_items')
  const itemsByForm = new Map<number, { product_id: number; qty: number }[]>()
  for (const it of itemsRes.rows) {
    const fid = Number(it.formulation_id)
    const arr = itemsByForm.get(fid) || []
    arr.push({ product_id: Number(it.product_id), qty: Number(it.qty) || 0 })
    itemsByForm.set(fid, arr)
  }

  const out: Row[] = []
  for (const l of levels) {
    if (l.category !== 'finished') continue
    const id = l.id as number
    const demand = (pending.get(id) || 0) + (contractRemaining.get(id) || 0)
    const shortfall = demand - (l.stock as number)
    if (shortfall <= 1e-9) continue
    // Can current raw/intermediate stock produce the shortfall?
    let rawShort = false
    const fid = formByProduct.get(id)
    if (fid) {
      for (const it of itemsByForm.get(fid) || []) {
        const need = (shortfall * it.qty) / 100
        if ((stockOf[it.product_id] || 0) < need - 1e-9) rawShort = true
      }
    }
    out.push({
      id,
      name: l.name,
      stock: l.stock,
      demand,
      shortfall,
      raw_short: rawShort
    })
  }
  return out
}

// stock.ts had no row-shaping helper because everything above it returns
// hand-built objects; these registers hand their columns straight back.
function toPlain(res: ResultSet): Row[] {
  return res.rows.map((r) => {
    const o: Row = {}
    for (const col of res.columns) o[col] = (r as unknown as Row)[col]
    return o
  })
}

// ---------------------------------------------------------------------------
// Movement registers: the same period the Book Stock register covers, but one
// line per physical document instead of one per product. Two of them —
// everything that came IN, and everything that went OUT — with the vehicle,
// the bill and both weights, which is what a gate/lorry register is checked
// against.
export async function stockRegisters(
  companyIds?: number[],
  range?: { from?: string; to?: string }
): Promise<{ receipts: Row[]; dispatches: Row[] }> {
  const c = getClient()
  const cidList = (companyIds || []).map(Number).filter((x) => x > 0)
  // The SAME default scope stockLevels uses — the whole factory, not the active
  // company.
  //
  // This is what made the hover contradict the cell it explains. With no
  // company list passed, stockLevels read every company at the site while this
  // read one, so a factory-wise register showed a receipt of 137.795 and its
  // tooltip listed 39.25 — the one company's share of it. Worse, a product
  // whose only receipt belonged to the OTHER company had a figure and an empty
  // tooltip, which is the "hover does not work" that kept coming back.
  //
  // The comment further down already says the split must cover the same period
  // the register shows. It has to cover the same COMPANIES too.
  if (!cidList.length) cidList.push(...(await companiesOfFactory()))
  const ph = cidList.map(() => '?').join(', ')
  const from = String(range?.from || '')
  const to = String(range?.to || '')
  const bounds = (dateExpr: string): { sql: string; args: string[] } => {
    const parts: string[] = []
    const args: string[] = []
    if (from) {
      parts.push(`AND ${dateExpr} >= ?`)
      args.push(from)
    }
    if (to) {
      parts.push(`AND ${dateExpr} <= ?`)
      args.push(to)
    }
    return { sql: parts.join(' '), args }
  }

  // Same receipt date rule stockLevels and the party breakdown use, so a line
  // here always lands in the period its quantity was counted in.
  const recDateExpr = `CASE WHEN COALESCE(o.is_consignment, 0) = 1
                             THEN o.order_date
                             ELSE COALESCE(o.received_date, o.order_date) END`
  const recB = bounds(recDateExpr)

  // A purchase arrives one of two ways: as tankers booked against the order —
  // then the vehicle, its loading date and its own two weights are what the
  // register wants — or as a consignment/direct receipt with no vehicle behind
  // it at all, which still has to appear or the register would not tie back to
  // the stock figure. Hence the two halves.
  const recTankers = await c.execute({
    sql: `SELECT ${recDateExpr} AS received_date,
                 -- The date on the supplier's bill. The register already had
                 -- the loading and receiving dates, which are the lorry's
                 -- dates, not the document's; a purchase invoiced on the 27th
                 -- and received on the 2nd has to be findable by either.
                 o.order_date AS invoice_date,
                 pt.loaded_date AS loaded_date,
                 COALESCE(sp.name, s2.name, 'Unknown') AS party,
                 tr.name AS transporter,
                 o.invoice_no AS bill_no,
                 pt.tanker_no AS vehicle_no,
                 -- The product's own category off the master — OIL, HUSK,
                 -- PACKAGING. The register was one long list of product names
                 -- with no way to read it by kind.
                 p.material_type AS category,
                 p.name AS oil_type,
                 -- This invoice's share of the tanker, when it is shared.
                 a.qty AS dispatch_qty,
                 CASE WHEN pt.status = 'empty'
                      THEN ${REC_SHARE}
                      ELSE NULL END AS received_qty,
                 pt.condition AS tanker_condition,
                 b.bargain_type AS bargain_type,
                 o.allowed_shortage_pct AS order_pct,
                 b.allowed_shortage_pct AS bargain_pct,
                 co.name AS company
          FROM ${ALLOC} a
          JOIN purchase_tankers pt ON pt.id = a.tanker_id
          JOIN orders o ON o.id = a.order_id
          LEFT JOIN bargains b ON b.id = pt.bargain_id
          LEFT JOIN suppliers sp ON sp.id = pt.supplier_id
          LEFT JOIN suppliers s2 ON s2.id = o.supplier_id
          LEFT JOIN transporters tr ON tr.id = COALESCE(pt.transporter_id, o.transporter_id)
          LEFT JOIN products p ON p.id = COALESCE(pt.oil_type_id, o.oil_type_id)
          LEFT JOIN companies co ON co.id = o.company_id
          WHERE o.status = 'received' AND COALESCE(o.affects_stock, 1) = 1
            AND o.company_id IN (${ph}) ${recB.sql}`,
    args: [...cidList, ...recB.args]
  })
  const recDirect = await c.execute({
    sql: `SELECT ${recDateExpr} AS received_date,
                 o.order_date AS invoice_date,
                 o.loaded_date AS loaded_date,
                 COALESCE(s.name, 'Unknown') AS party,
                 tr.name AS transporter,
                 o.invoice_no AS bill_no,
                 o.tanker_no AS vehicle_no,
                 p.material_type AS category,
                 p.name AS oil_type,
                 o.ordered_qty AS dispatch_qty,
                 o.received_qty AS received_qty,
                 NULL AS tanker_condition,
                 COALESCE(b.bargain_type, o.bargain_type) AS bargain_type,
                 o.allowed_shortage_pct AS order_pct,
                 b.allowed_shortage_pct AS bargain_pct,
                 co.name AS company
          FROM orders o
          LEFT JOIN bargains b ON b.id = o.bargain_id
          LEFT JOIN suppliers s ON s.id = o.supplier_id
          LEFT JOIN transporters tr ON tr.id = o.transporter_id
          LEFT JOIN products p ON p.id = o.oil_type_id
          LEFT JOIN companies co ON co.id = o.company_id
          WHERE o.status = 'received' AND COALESCE(o.affects_stock, 1) = 1
            AND o.company_id IN (${ph}) ${recB.sql}
            AND NOT EXISTS (SELECT 1 FROM ${ALLOC} a WHERE a.order_id = o.id)`,
    args: [...cidList, ...recB.args]
  })

  const dispB = bounds('s.sale_date')
  const disp = await c.execute({
    sql: `SELECT s.loaded_date AS loaded_date,
                 COALESCE(s.unloaded_date, s.sale_date) AS received_date,
                 s.sale_date AS invoice_date,
                 COALESCE(cu.name, s.customer, 'Unknown') AS party,
                 tr.name AS transporter,
                 s.invoice_no AS bill_no,
                 -- The vehicle that carried it out. Gate Out links to a sale by
                 -- INVOICE GROUP, not sale_id — joining on gate_entries.sale_id
                 -- matched nothing at all (it is null on every gate row), which
                 -- is why this column came out empty in the register.
                 (SELECT ge.tanker_no FROM gate_entries ge
                   WHERE ge.direction = 'out' AND (ge.invoice_group = s.invoice_group
                    OR EXISTS (SELECT 1 FROM gate_entry_sales gs
                               WHERE gs.gate_entry_id = ge.id AND gs.invoice_group = s.invoice_group))
                     AND s.invoice_group IS NOT NULL
                   ORDER BY ge.id DESC LIMIT 1) AS vehicle_no,
                 p.material_type AS category,
                 p.name AS oil_type,
                 s.qty AS dispatch_qty,
                 -- What the transporter delivered, captured when the invoice was
                 -- marked Unloaded; the gate register is the fallback for a
                 -- vehicle weighed at the yard instead.
                 COALESCE(
                   s.received_qty,
                   (SELECT ge.received_qty FROM gate_entries ge
                     WHERE ge.direction = 'out' AND (ge.invoice_group = s.invoice_group
                    OR EXISTS (SELECT 1 FROM gate_entry_sales gs
                               WHERE gs.gate_entry_id = ge.id AND gs.invoice_group = s.invoice_group))
                       AND s.invoice_group IS NOT NULL AND ge.received_qty > 0
                     ORDER BY ge.id DESC LIMIT 1)
                 ) AS received_qty,
                 co.name AS company
          FROM sales s
          LEFT JOIN customers cu ON cu.id = s.customer_id
          LEFT JOIN transporters tr ON tr.id = s.transporter_id
          LEFT JOIN products p ON p.id = s.product_id
          LEFT JOIN companies co ON co.id = s.company_id
          WHERE s.status = 'done' AND COALESCE(s.affects_stock, 1) = 1
            AND s.company_id IN (${ph}) ${dispB.sql}`,
    args: [...cidList, ...dispB.args]
  })

  // Shortage the supplier wears. Same rule the purchase screens show: only an
  // EX load puts the loss on the supplier (on DLD the transporter or we do), and
  // only the part beyond the agreed tolerance counts. The tolerance falls back
  // order -> bargain -> the company default, and `??` is deliberate so an
  // explicit 0% is honoured rather than treated as "not set".
  const defaultPct = Number((await getSetting('allowed_shortage_pct')) ?? 0) || 0
  const isEx = (tankerCondition: unknown, bargainType: unknown): boolean => {
    const own = String(tankerCondition ?? '').trim().toUpperCase()
    if (own) return own !== 'DLD' && own !== 'DELIVERED'
    return !['DLD', 'DELIVERED'].includes(String(bargainType ?? '').trim().toUpperCase())
  }
  const withDeductible = (r: Row): Row => {
    const loaded = Number(r.dispatch_qty) || 0
    const rec = r.received_qty == null ? null : Number(r.received_qty)
    if (rec == null || loaded <= 0 || !isEx(r.tanker_condition, r.bargain_type)) return { ...r, deductible: null }
    const pct = Number(r.order_pct ?? r.bargain_pct ?? defaultPct) || 0
    const allowed = (loaded * pct) / 100
    const shortage = Math.max(0, loaded - rec)
    return { ...r, deductible: shortage > allowed ? Math.round((shortage - allowed) * 1000) / 1000 : null }
  }

  // Note returns move stock, so they belong in these registers too — as
  // NEGATIVE lines, which is what they are: goods travelling the other way. A
  // credit note to a customer comes back off dispatch, a debit note to a
  // supplier comes back off receipt. Without them the register totals were
  // gross while the Book Stock figures they are checked against were net.
  const noteB = bounds('nt.note_date')
  const noteLines = async (
    noteType: 'credit' | 'debit',
    partyType: 'customer' | 'supplier',
    master: string
  ): Promise<Row[]> => {
    const res = await c.execute({
      sql: `SELECT nt.note_date AS received_date, NULL AS loaded_date,
                   nt.note_date AS invoice_date,
                   COALESCE(m.name, 'Unknown') AS party, NULL AS transporter,
                   nt.note_no AS bill_no, NULL AS vehicle_no,
                   -- A return line had no category, so the column added for
                   -- the ordinary lines came out blank on exactly the rows a
                   -- reader is most likely to stop at.
                   p.material_type AS category,
                   p.name AS oil_type,
                   -ni.qty AS dispatch_qty, NULL AS received_qty,
                   co.name AS company, nt.against_ref AS against_ref,
                   1 AS is_return
            FROM note_items ni
            JOIN notes nt ON nt.id = ni.note_id
            LEFT JOIN ${master} m ON m.id = nt.party_id
            LEFT JOIN products p ON p.id = ni.product_id
            LEFT JOIN companies co ON co.id = nt.company_id
            WHERE nt.note_type = ? AND nt.party_type = ? AND ni.product_id IS NOT NULL
              AND ni.qty > 0 AND nt.company_id IN (${ph}) ${noteB.sql}`,
      args: [noteType, partyType, ...cidList, ...noteB.args]
    })
    return toPlain(res)
  }

  // Newest first, the way every other register on the page reads.
  const bySeq = (a: Row, b: Row): number =>
    String(b.received_date || b.loaded_date || '').localeCompare(String(a.received_date || a.loaded_date || ''))
  const receipts = [
    ...toPlain(recTankers).map(withDeductible),
    ...toPlain(recDirect).map(withDeductible),
    // A purchase return carries no deductible — nothing was short-delivered.
    ...(await noteLines('debit', 'supplier', 'suppliers')).map((r) => ({ ...r, deductible: null }))
  ].sort(bySeq)
  const dispatches = [...toPlain(disp), ...(await noteLines('credit', 'customer', 'customers'))].sort(bySeq)
  return { receipts, dispatches }
}
