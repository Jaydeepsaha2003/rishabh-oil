import { useCallback, useState } from 'react'
import { ArrowDown, ArrowUp, Filter, X } from 'lucide-react'
import { ColumnFilter } from '@/components/ui/column-filter'
import { cn } from '@/lib/utils'

// EXCEL-STYLE FILTERS ON EVERY COLUMN OF A TABLE, WITHOUT A HOOK PER TABLE.
//
// The Accounting screens draw their tables inside render-time blocks that run
// only when that screen is showing, so a hook per table is not possible. One
// hook holds every table's selections, keyed by a table id; `colFilter` is a
// plain function that can be called anywhere in render — it filters the rows
// and hands back the funnel for each header.
//
// The selections live in a module-level store as well as in state, so opening
// an invoice from a register and pressing Esc back finds the same columns
// still narrowed (the register remounts on the way back).
//
// Totals stay honest by construction: callers sum `rows` from the result, the
// rows actually on screen, never the list before the funnels.

type Sel = Record<string, string[]>
export type ColFilterStore = {
  state: Record<string, Sel>
  set: (table: string, key: string, values: string[]) => void
  clear: (table: string) => void
}

const memo: Record<string, Sel> = {}

export function useColFilterStore(): ColFilterStore {
  const [state, setState] = useState<Record<string, Sel>>(() => ({ ...memo }))
  const set = useCallback((table: string, key: string, values: string[]) => {
    setState((prev) => {
      const next = { ...prev, [table]: { ...(prev[table] || {}), [key]: values } }
      memo[table] = next[table]
      return next
    })
  }, [])
  const clear = useCallback((table: string) => {
    setState((prev) => {
      const next = { ...prev, [table]: {} }
      memo[table] = {}
      return next
    })
  }, [])
  return { state, set, clear }
}

export type ColDef<T> = {
  key: string
  /** The value(s) this row shows in the column, as text. Several for a cell that lists several (parties). */
  get: (r: T) => unknown
  /** Order of the options: text A→Z (default), numbers / dates low→high, or as the rows run. */
  sort?: 'text' | 'num' | 'none'
  /** What the rows are ordered by, where that is not the text shown (a month by its date). With sort 'num' the options follow it too. */
  by?: (r: T) => string | number | null | undefined
}

const BLANK = '(blank)'
function valuesOf<T>(c: ColDef<T>, r: T): string[] {
  const raw = c.get(r)
  const list = Array.isArray(raw) ? raw : [raw]
  const out = list.map((v) => (v == null ? '' : String(v).trim())).map((v) => v || BLANK)
  return out.length ? out : [BLANK]
}

export type ColFilterResult<T> = {
  /** The rows that pass every column's funnel — what the table and its totals show. */
  rows: T[]
  /** The header label with its funnel. */
  head: (key: string, label: string, opts?: { align?: 'start' | 'center' | 'end'; onDark?: boolean; bare?: boolean }) => React.ReactNode
  /** The sort alone, for a column whose filter is the page's own. */
  sortProps: (key: string) => { sortDir: 'asc' | 'desc' | null; onSort: (d: 'asc' | 'desc' | null) => void }
  /** Whether a row passes every column's funnel (for counting rows outside `rows`). */
  passes: (r: T) => boolean
  /** How many columns are narrowed right now. */
  active: number
  clear: () => void
  /** The column sorted on and which way, if any. */
  sorted: { key: string; dir: 'asc' | 'desc' } | null
  /** Back to the table's own order. */
  clearSort: () => void
}

// SORTING, KEPT WITH THE FILTERS: the table's '__sort' entry is
// [column key, 'asc' | 'desc'] — so it survives the same remounts they do.
const SORT = '__sort'
const numOf = (s: string): number => {
  const m = /^(\d{2})-(\d{2})-(\d{4})/.exec(s)
  if (m) return Number(`${m[3]}${m[2]}${m[1]}`)
  const x = Number(s.replace(/[₹,\s]|Cr$|Dr$/gi, ''))
  return Number.isFinite(x) ? x : Number.NaN
}

const ordered = (a: string, b: string): number => {
  const x = numOf(a)
  const y = numOf(b)
  return Number.isNaN(x) || Number.isNaN(y) ? a.localeCompare(b, undefined, { numeric: true }) : x - y
}

export function colFilter<T>(store: ColFilterStore, table: string, rows: T[], cols: ColDef<T>[]): ColFilterResult<T> {
  const sel = store.state[table] || {}
  const live = cols.filter((c) => (sel[c.key] || []).length)
  const sets = new Map(live.map((c) => [c.key, new Set(sel[c.key])]))
  const passes = (r: T, except?: string): boolean =>
    live.every((c) => c.key === except || valuesOf(c, r).some((v) => sets.get(c.key)!.has(v)))
  const filtered = live.length ? rows.filter((r) => passes(r)) : rows
  const byKey = new Map(cols.map((c) => [c.key, c]))
  // The column sorted on, if any: blanks always last, the rest by number
  // (dates and amounts) for a 'num' column, else as text, numbers in order.
  const [sortKey, sortDir] = (sel[SORT] || []) as [string?, string?]
  const sortCol = sortKey ? byKey.get(sortKey) : undefined
  const shown = sortCol
    ? filtered
        .map((r, i) => ({ r, i, v: sortCol.by ? String(sortCol.by(r) ?? '') || BLANK : valuesOf(sortCol, r)[0] }))
        .sort((a, b) => {
          const ab = a.v === BLANK
          const bb = b.v === BLANK
          if (ab || bb) return ab === bb ? a.i - b.i : ab ? 1 : -1
          let d = 0
          if (sortCol.sort === 'num') d = ordered(a.v, b.v)
          else d = a.v.localeCompare(b.v, undefined, { numeric: true, sensitivity: 'base' })
          return (sortDir === 'desc' ? -d : d) || a.i - b.i
        })
        .map((x) => x.r)
    : filtered

  const sortProps: ColFilterResult<T>['sortProps'] = (key) => ({
    sortDir: sortKey === key ? (sortDir === 'desc' ? 'desc' : 'asc') : null,
    onSort: (d) => store.set(table, SORT, d ? [key, d] : [])
  })

  const head: ColFilterResult<T>['head'] = (key, label, opts) => {
    const c = byKey.get(key)
    if (!c) return label
    // Options come from the rows passing every OTHER funnel, so this list does
    // not shrink under the cursor while it is being ticked.
    const counts = new Map<string, number>()
    for (const r of rows) {
      if (live.length && !passes(r, key)) continue
      for (const v of new Set(valuesOf(c, r))) counts.set(v, (counts.get(v) || 0) + 1)
    }
    const num = (s: string): number => {
      const x = numOf(s)
      return Number.isNaN(x) ? Number.POSITIVE_INFINITY : x
    }
    // A label that does not read as its own order (a month) takes its rows'.
    const rank = new Map<string, string>()
    if (c.sort === 'num' && c.by)
      for (const r of rows) {
        const at = String(c.by(r) ?? '')
        for (const v of valuesOf(c, r)) if (at && (!rank.has(v) || ordered(at, rank.get(v)!) < 0)) rank.set(v, at)
      }
    const entries = [...counts.entries()]
    if (c.sort !== 'none') entries.sort((a, b) => {
      if (a[0] === BLANK) return 1
      if (b[0] === BLANK) return -1
      if (rank.size) return !rank.has(a[0]) ? 1 : !rank.has(b[0]) ? -1 : ordered(rank.get(a[0])!, rank.get(b[0])!)
      return c.sort === 'num' ? num(a[0]) - num(b[0]) || a[0].localeCompare(b[0]) : a[0].localeCompare(b[0], undefined, { numeric: true })
    })
    return (
      <ColumnFilter
        label={label}
        options={entries.map(([value, count]) => ({ value, label: value, count }))}
        value={sel[key] || []}
        onApply={(v) => store.set(table, key, v)}
        {...sortProps(key)}
        align={opts?.align}
        onDark={opts?.onDark}
        bare={opts?.bare}
      />
    )
  }
  // Clear lets go of the filters; the sort stays, as a choice of view.
  return {
    rows: shown,
    passes: (r: T) => passes(r),
    head,
    sortProps,
    active: live.length,
    clear: () => {
      const keep = sel[SORT]
      store.clear(table)
      if (keep?.length) store.set(table, SORT, keep)
    },
    sorted: sortCol && sortKey ? { key: sortKey, dir: sortDir === 'desc' ? 'desc' : 'asc' } : null,
    clearSort: () => store.set(table, SORT, [])
  }
}

/** What is sorted and filtered right now, one chip each; pressing a chip lets go of it. */
export function ClearFiltersButton({ onClick, className }: { onClick: () => void; className?: string }): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 flex-none items-center gap-1.5 rounded-[4px] border border-[#C9DCCF] bg-white px-2.5 text-[11.5px] font-extrabold text-[#B3261E] hover:bg-[#FDF3F2]',
        className
      )}
    >
      <X className="h-3.5 w-3.5" /> Clear filters
    </button>
  )
}

export function ColFilterChips<T>({
  store,
  table,
  cf,
  labels,
  className,
  onClearAll
}: {
  store: ColFilterStore
  table: string
  cf: ColFilterResult<T>
  /** Column key → how the column is headed. */
  labels: Record<string, string>
  className?: string
  /** The page has filters of its own on: one button clears those with these. */
  onClearAll?: () => void
}): React.JSX.Element | null {
  const picked = Object.entries(store.state[table] || {}).filter(([k, v]) => labels[k] && v.length)
  if (!cf.sorted && !picked.length && !onClearAll) return null
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      {cf.sorted && (
        <button
          type="button"
          onClick={cf.clearSort}
          title="Back to the register's own order"
          className="flex h-8 items-center gap-1.5 rounded-[4px] border border-[#C3D2C6] bg-white px-2.5 text-[11.5px] font-bold text-[#33473E] hover:bg-[#F7FAF6]"
        >
          {cf.sorted.dir === 'asc' ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
          Sorted by {labels[cf.sorted.key]}
          <X className="h-3.5 w-3.5 text-[#5A6B62]" />
        </button>
      )}
      {picked.map(([k, v]) => (
        <button
          key={k}
          type="button"
          onClick={() => store.set(table, k, [])}
          title={`Clear this filter: ${v.slice(0, 15).join(', ')}${v.length > 15 ? '…' : ''}`}
          className="flex h-8 max-w-[280px] items-center gap-1.5 rounded-[4px] border border-[#0B3D2E] bg-[#EEF6E8] px-2.5 text-[11.5px] font-bold text-[#0B3D2E] hover:bg-[#E2EFDA]"
        >
          <Filter className="h-3 w-3 flex-none fill-current" />
          <span className="truncate">
            {labels[k]}: {v.length === 1 ? v[0] : `${v.length} picked`}
          </span>
          <X className="h-3.5 w-3.5 flex-none" />
        </button>
      ))}
      {onClearAll ? (
        <ClearFiltersButton onClick={onClearAll} />
      ) : picked.length > 1 && (
        <button type="button" onClick={cf.clear} className="h-8 px-1.5 text-[11.5px] font-bold text-[#B3261E] hover:underline">
          Clear all
        </button>
      )}
    </div>
  )
}
