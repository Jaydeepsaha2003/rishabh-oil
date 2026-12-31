// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

const r3 = (v: number): number => Math.round(v * 1000) / 1000
const n = (v: unknown): number => Number(v) || 0

/** Whether an MNC keeps (or kept) its own oil of this product in our tanks. */
export const hasMncStock = (r: Row): boolean => ['mnc_held_open', 'mnc_in', 'mnc_out', 'mnc_bought'].some((k) => Math.abs(n(r[k])) > 0.0005)

/**
 * A Book Stock row as OUR OWN oil only.
 *
 * The register counts everything in the tanks, an MNC's oil included, so buying
 * that oil from it moves nothing. Seen as ours alone, the MNC's oil comes out of
 * the opening, what we bought from it is the receipt, and what it brought in or
 * took back is not ours to count. Own closing + what the MNC still holds = tanks.
 */
export function ownRow(r: Row): Row {
  if (!hasMncStock(r)) return r
  const heldClose = n(r.mnc_held_open) + n(r.mnc_in) - n(r.mnc_out) - n(r.mnc_bought)
  return {
    ...r,
    tank_row: r,
    opening: r3(n(r.opening) - n(r.mnc_held_open)),
    received: r3(n(r.received) - n(r.mnc_in) + n(r.mnc_bought)),
    sold: r3(n(r.sold) - n(r.mnc_out)),
    stock: r3(n(r.stock) - heldClose)
  }
}

export type StockView = 'tank' | 'own' | 'both'
export const STOCK_VIEWS: [StockView, string, string][] = [
  ['tank', 'All in tanks', "Everything standing in the tanks, an MNC's oil included. Buying that oil moves nothing, so it is not a receipt here."],
  ['own', 'Our own', "Only our oil: the MNC's stock is left out, and what we bought from it is a Receipt."],
  ['both', 'Combined', "The tank total, with our share and the MNC's share on two lines under it."]
]

/** The tank row carrying its two shares: ours, and the MNC's (what we bought leaves its share). */
function combinedRow(r: Row): Row {
  if (!hasMncStock(r)) return r
  const own = ownRow(r)
  return {
    ...r,
    parts: [
      { ...own, party: 'Our own', note: n(r.mnc_bought) ? `Receipt includes ${r3(n(r.mnc_bought))} bought from the MNC's stock` : '' },
      {
        party: String(r.mnc_names || "MNC's oil"),
        opening: r3(n(r.mnc_held_open)),
        received: r3(n(r.mnc_in)),
        sold: r3(n(r.mnc_out) + n(r.mnc_bought)),
        stock: r3(n(r.stock) - n(own.stock)),
        note: `${r3(n(r.mnc_out))} taken back by it · ${r3(n(r.mnc_bought))} sold to us (stayed in the tank)`
      }
    ]
  }
}

export const viewRow = (view: StockView) => (view === 'own' ? ownRow : view === 'both' ? combinedRow : (r: Row): Row => r)

/** The hover lists that explain an ownRow's Receipt and Dispatch. */
export function ownBreakdown<T extends { receipt: Row[]; dispatch: Row[] }>(b: Record<number, T>): Record<number, T> {
  return Object.fromEntries(
    Object.entries(b).map(([id, x]) => [
      id,
      { ...x, receipt: [...x.receipt.filter((p) => !p.mnc), ...((x as Row).bought || [])], dispatch: x.dispatch.filter((p) => !p.mnc) }
    ])
  )
}
