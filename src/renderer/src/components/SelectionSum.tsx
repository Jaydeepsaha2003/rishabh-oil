import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { formatINR, formatNum } from '@/lib/format'

/**
 * SELECT CELLS, SEE THE TOTAL — the way Excel's status bar does.
 *
 * Any cell marked `data-sum="<number>" data-sum-col="<column key>"` (and
 * optionally `data-sum-label`, `data-sum-kind="qty" | "money"`) can be picked:
 * drag over them — down a column or across columns (Debit and Credit together),
 * the list scrolling by itself at its edge — Ctrl-click cells one by one, or
 * Ctrl-drag to add another block (any column), Shift-click to take a run. A bar at the foot of the screen shows how many, the sum, the average,
 * the smallest and the largest. Esc or a plain click elsewhere clears it.
 * A plain single click on a cell still does what it did (opens the row).
 */
export function SelectionSum(): React.JSX.Element | null {
  const [sel, setSel] = useState<HTMLElement[]>([])
  const live = useRef<HTMLElement[]>([])
  const drag = useRef<{ anchor: HTMLElement; col: string; moved: boolean; scope?: HTMLElement; cells?: HTMLElement[]; x?: number; y?: number; base?: HTMLElement[] } | null>(null)
  const eatClick = useRef(false)

  useEffect(() => {
    const cellOf = (t: EventTarget | null): HTMLElement | null => (t instanceof Element ? (t.closest('[data-sum-col]') as HTMLElement | null) : null)
    const colCells = (col: string): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(`[data-sum-col="${CSS.escape(col)}"]`))
    const apply = (next: HTMLElement[]): void => {
      for (const el of live.current) if (!next.includes(el)) el.removeAttribute('data-sum-on')
      for (const el of next) el.setAttribute('data-sum-on', '')
      live.current = next
      setSel(next)
    }
    const range = (a: HTMLElement, b: HTMLElement, col: string): HTMLElement[] => {
      const all = colCells(col)
      const i = all.indexOf(a)
      const j = all.indexOf(b)
      if (i < 0 || j < 0) return [b]
      return all.slice(Math.min(i, j), Math.max(i, j) + 1)
    }
    const onDown = (e: MouseEvent): void => {
      if (e.button !== 0) return
      if (e.target instanceof Element && e.target.closest('[data-sum-bar]')) return
      const cell = cellOf(e.target)
      if (!cell) {
        if (live.current.length) apply([])
        return
      }
      const col = String(cell.dataset.sumCol)
      const same = live.current.length > 0 && live.current[0].dataset.sumCol === col
      const kind = cell.dataset.sumKind || 'money'
      if (e.ctrlKey || e.metaKey) {
        // ADD TO WHAT IS PICKED, whichever column — a Cr + Dr drag, then one
        // more Debit cell further down. Money and quantities never mix.
        e.preventDefault()
        eatClick.current = true
        const base = live.current.filter((x) => (x.dataset.sumKind || 'money') === kind)
        const next = base.includes(cell) ? base.filter((x) => x !== cell) : [...base, cell]
        apply(next)
        // Ctrl held and dragged: a further block joins the selection.
        const scope = scrollBox(cell)
        const cells = Array.from(scope.querySelectorAll<HTMLElement>('[data-sum-col]')).filter((el) => (el.dataset.sumKind || 'money') === kind)
        drag.current = { anchor: cell, col, moved: false, scope, cells, x: e.clientX, y: e.clientY, base: next.filter((x) => x !== cell) }
        return
      }
      if (e.shiftKey && same) {
        e.preventDefault()
        eatClick.current = true
        apply(range(live.current[0], cell, col))
        return
      }
      const scope = scrollBox(cell)
      const cells = Array.from(scope.querySelectorAll<HTMLElement>('[data-sum-col]')).filter((el) => (el.dataset.sumKind || 'money') === kind)
      drag.current = { anchor: cell, col, moved: false, scope, cells, x: e.clientX, y: e.clientY }
    }
    // The nearest box that scrolls up and down — the drag's world.
    const scrollBox = (el: HTMLElement): HTMLElement => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const oy = getComputedStyle(p).overflowY
        if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 1) return p
      }
      return document.documentElement
    }
    // DRAG AS A RECTANGLE: from the cell pressed to the pointer, every cell it
    // covers — any column, and rows with no figure in between are passed over,
    // never a stop. Worked out from positions, not from which cell the mouse
    // happens to be over, so it follows the pointer smoothly.
    const sweep = (): void => {
      const d = drag.current
      if (!d || d.x == null || d.y == null || !d.cells) return
      const a = d.anchor.getBoundingClientRect()
      if (!d.moved && d.x >= a.left && d.x <= a.right && d.y >= a.top && d.y <= a.bottom) return
      d.moved = true
      document.body.style.userSelect = 'none'
      window.getSelection()?.removeAllRanges()
      const x1 = Math.min(a.left + 1, d.x)
      const x2 = Math.max(a.right - 1, d.x)
      const y1 = Math.min(a.top + a.height / 2, d.y)
      const y2 = Math.max(a.top + a.height / 2, d.y)
      const block = d.cells.filter((el) => {
        if (el === d.anchor) return true
        if (!el.isConnected || !(Number(el.dataset.sum) || 0)) return false
        const r = el.getBoundingClientRect()
        return r.right > x1 && r.left < x2 && r.bottom > y1 && r.top < y2
      })
      // A Ctrl-drag keeps what was picked before it and adds the block.
      const next = d.base?.length ? [...d.base, ...block.filter((el) => !d.base!.includes(el))] : block
      if (next.length !== live.current.length || next.some((el, i) => el !== live.current[i])) apply(next)
    }
    let frame = 0
    const later = (): void => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        sweep()
      })
    }
    const onMove = (e: MouseEvent): void => {
      const d = drag.current
      if (!d || !(e.buttons & 1) || !d.scope) return
      d.x = e.clientX
      d.y = e.clientY
      later()
    }
    // Wheel or scrollbar moved while the button is held: the rows under the
    // pointer changed, so the rectangle is worked out again.
    const onScroll = (): void => {
      if (drag.current?.scope) later()
    }
    // HELD NEAR THE TOP OR FOOT of the list, it scrolls on its own — faster
    // the closer to the edge — and the selection grows with it.
    let tick = 0
    const edge = (): void => {
      tick = requestAnimationFrame(edge)
      const d = drag.current
      if (!d?.moved || !d.scope || d.y == null) return
      const box = d.scope === document.documentElement ? { top: 0, bottom: window.innerHeight } : d.scope.getBoundingClientRect()
      const zone = 48
      let dy = 0
      if (d.y < box.top + zone) dy = -Math.ceil(((box.top + zone - d.y) / zone) * 18)
      else if (d.y > box.bottom - zone) dy = Math.ceil(((d.y - (box.bottom - zone)) / zone) * 18)
      if (dy) {
        d.scope.scrollTop += dy
        sweep()
      }
    }
    tick = requestAnimationFrame(edge)
    const onUp = (e: MouseEvent): void => {
      const d = drag.current
      // A quick flick: take the pointer where it was let go before ending.
      if (d?.scope) {
        cancelAnimationFrame(frame)
        frame = 0
        d.x = e.clientX
        d.y = e.clientY
        sweep()
      }
      drag.current = null
      document.body.style.userSelect = ''
      if (d?.moved) eatClick.current = true
      else if (d && !eatClick.current && live.current.length) apply([])
    }
    // The click that ends a drag (or a Ctrl/Shift pick) must not open the row.
    const onClick = (e: MouseEvent): void => {
      if (!eatClick.current) return
      eatClick.current = false
      e.preventDefault()
      e.stopPropagation()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && live.current.length) {
        e.preventDefault()
        e.stopPropagation()
        apply([])
      }
    }
    document.addEventListener('mousedown', onDown, true)
    document.addEventListener('mousemove', onMove, true)
    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('mouseup', onUp, true)
    document.addEventListener('click', onClick, true)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('mousemove', onMove, true)
      document.removeEventListener('scroll', onScroll, true)
      cancelAnimationFrame(tick)
      cancelAnimationFrame(frame)
      document.removeEventListener('mouseup', onUp, true)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [])

  // Cells that left the page (a filter, a new screen) leave the selection.
  useEffect(() => {
    if (!sel.length) return
    const t = window.setInterval(() => {
      const kept = live.current.filter((el) => el.isConnected)
      if (kept.length !== live.current.length) {
        live.current = kept
        setSel(kept)
      }
    }, 600)
    return () => window.clearInterval(t)
  }, [sel.length])

  if (!sel.length) return <style>{CSS_RULE}</style>
  const vals = sel.map((el) => Number(el.dataset.sum) || 0)
  const sum = vals.reduce((t, v) => t + v, 0)
  const qty = sel[0].dataset.sumKind === 'qty'
  const fmt = (v: number): string => (qty ? formatNum(Math.round(v * 1000) / 1000) : formatINR(Math.round(v * 100) / 100))
  const labels = [...new Set(sel.map((el) => el.dataset.sumLabel || ''))]
  const label = labels.length === 1 ? labels[0] : ''
  // Cells of more than one column: each column's own total, and Debit less
  // Credit as the net when those two are what is picked.
  const byLabel = labels.length > 1 ? labels.map((l) => ({ l, v: sel.filter((el) => (el.dataset.sumLabel || '') === l).reduce((t, el) => t + (Number(el.dataset.sum) || 0), 0) })) : []
  const drcr = labels.length === 2 && labels.includes('Debit') && labels.includes('Credit')
  const net = drcr ? byLabel.reduce((t, x) => t + (x.l === 'Debit' ? x.v : -x.v), 0) : 0
  return (
    <>
      <style>{CSS_RULE}</style>
      <div
        data-sum-bar=""
        className="fixed bottom-[68px] left-1/2 z-[100] flex -translate-x-1/2 items-center gap-4 rounded-[8px] border-2 border-[#1B4E82] bg-[#EAF2FC] px-4 py-2 text-[12px] font-semibold text-[#1B4E82] shadow-[0_10px_30px_rgba(27,78,130,.35)]"
      >
        {label && <span className="rounded-[3px] bg-[#1B4E82] px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-[.12em] text-white">{label}</span>}
        <span>
          {sel.length} selected
        </span>
        {byLabel.map((x) => (
          <span key={x.l}>
            {x.l || 'Other'} <b className="tabular-nums text-[#0A1F17]">{fmt(x.v)}</b>
          </span>
        ))}
        {drcr ? (
          <span>
            Net <b className="text-[14px] tabular-nums text-[#0A1F17]">{fmt(Math.abs(net))}</b> {Math.abs(net) < 0.005 ? '' : net > 0 ? 'Dr' : 'Cr'}
          </span>
        ) : (
          <span>
            Sum <b className="text-[14px] tabular-nums text-[#0A1F17]">{fmt(sum)}</b>
          </span>
        )}
        {sel.length > 1 && !drcr && (
          <>
            <span>
              Avg <b className="tabular-nums text-[#0A1F17]">{fmt(sum / sel.length)}</b>
            </span>
            <span>
              Min <b className="tabular-nums text-[#0A1F17]">{fmt(Math.min(...vals))}</b>
            </span>
            <span>
              Max <b className="tabular-nums text-[#0A1F17]">{fmt(Math.max(...vals))}</b>
            </span>
          </>
        )}
        <button
          type="button"
          title="Clear the selection (Esc)"
          onClick={() => {
            for (const el of sel) el.removeAttribute('data-sum-on')
            live.current = []
            setSel([])
          }}
          className="rounded p-0.5 text-[#1B4E82] hover:bg-[#D3E3F7]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </>
  )
}

const CSS_RULE = `[data-sum-col]{cursor:cell}[data-sum-on]{background:#DCEBFF !important;box-shadow:inset 2px 0 0 #1B4E82;transition:background-color .08s}`
