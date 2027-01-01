import * as React from 'react'
import { addMonths, format, parse } from 'date-fns'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { useEscClosesPanel } from '@/lib/escape'
import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const toDate = (ym: string): Date => parse(ym, 'yyyy-MM', new Date(2000, 0, 1))

// Month field holding 'yyyy-mm', in place of <input type="month">: ‹ › step a
// month at a time, the middle opens the year's twelve months.
export function MonthPicker({
  value,
  onChange,
  max,
  className
}: {
  value: string
  onChange: (value: string) => void
  /** Months after this one ('yyyy-mm') cannot be picked. */
  max?: string
  className?: string
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false)
  const [year, setYear] = React.useState(Number(value.slice(0, 4)))
  const box = React.useRef<HTMLDivElement>(null)
  const now = format(new Date(), 'yyyy-MM')
  const allowed = (ym: string): boolean => !max || ym <= max
  const step = (by: number): string => format(addMonths(toDate(value), by), 'yyyy-MM')

  const change = (o: boolean): void => {
    setOpen(o)
    if (o) setYear(Number(value.slice(0, 4)))
    // Same as DatePicker: a modal popover leaves the page dead for a tick.
    else window.setTimeout(() => (document.body.style.pointerEvents = ''), 0)
  }
  useEscClosesPanel(open, () => change(false))
  const pick = (ym: string): void => {
    onChange(ym)
    change(false)
  }

  // Arrow keys walk the months; kept from the page, which has its own use for them.
  const onKeys = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[e.key]
    if (!by) return
    e.preventDefault()
    e.stopPropagation()
    const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-month]')]
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const to = all[at < 0 ? 0 : at + by]
    if (to && !to.disabled) to.focus()
  }

  const arrow =
    'flex h-full w-9 flex-none items-center justify-center text-[#0B3D2E] outline-none hover:bg-[#EEF6E8] focus-visible:bg-[#EEF6E8] disabled:cursor-not-allowed disabled:text-[#C3D2C6] disabled:hover:bg-transparent'
  const yearBtn =
    'flex h-8 w-8 items-center justify-center rounded-[6px] text-white outline-none hover:bg-white/15 focus-visible:bg-white/15 disabled:opacity-30 disabled:hover:bg-transparent'

  return (
    <Popover modal open={open} onOpenChange={change}>
      <div
        ref={box}
        className={cn(
          'flex h-10 w-full items-stretch overflow-hidden rounded-[7px] border border-[#C9DCCF] bg-white shadow-[0_1px_2px_rgba(10,31,23,.06)] focus-within:border-[#0B6B45] hover:border-[#0B6B45]',
          className
        )}
      >
        <button type="button" aria-label="Previous month" title="Previous month" onClick={() => onChange(step(-1))} className={cn(arrow, 'border-r border-[#DCE6DC]')}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Month: ${format(toDate(value), 'MMMM yyyy')}`}
            className="flex min-w-0 flex-1 items-center justify-center gap-2 px-2 text-[12.5px] font-bold text-[#0A1F17] outline-none hover:bg-[#F7FAF6] focus-visible:bg-[#F7FAF6]"
          >
            <CalendarDays className="h-4 w-4 flex-none text-[#0B6B45]" />
            <span className="truncate">{format(toDate(value), 'MMMM yyyy')}</span>
          </button>
        </PopoverTrigger>
        <button
          type="button"
          aria-label="Next month"
          title="Next month"
          disabled={!allowed(step(1))}
          onClick={() => onChange(step(1))}
          className={cn(arrow, 'border-l border-[#DCE6DC]')}
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
      <PopoverContent
        // Inside a dialog it must live in the dialog, or the keyboard never reaches it (see popover.tsx).
        container={box.current?.closest<HTMLElement>('[role="dialog"]')}
        align="center"
        collisionPadding={8}
        onKeyDown={onKeys}
        onOpenAutoFocus={(e) => {
          const on = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-pressed="true"]')
          if (!on) return
          e.preventDefault()
          on.focus()
        }}
        className="w-[288px] overflow-hidden rounded-[10px] border-[#C9DCCF] p-0"
      >
        <div className="flex items-center justify-between bg-[#0B3D2E] px-2 py-1.5">
          <button type="button" aria-label="Previous year" title="Previous year" onClick={() => setYear(year - 1)} className={yearBtn}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span aria-live="polite" className="text-[14px] font-extrabold tabular-nums text-white">
            {year}
          </span>
          <button
            type="button"
            aria-label="Next year"
            title="Next year"
            disabled={!allowed(`${year + 1}-01`)}
            onClick={() => setYear(year + 1)}
            className={yearBtn}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-4 gap-1.5 p-2.5">
          {MONTHS.map((m, i) => {
            const ym = `${year}-${String(i + 1).padStart(2, '0')}`
            const on = ym === value
            return (
              <button
                key={m}
                type="button"
                data-month
                aria-pressed={on}
                disabled={!allowed(ym)}
                onClick={() => pick(ym)}
                className={cn(
                  'h-10 rounded-[6px] border text-[12.5px] font-bold outline-none focus-visible:ring-2 focus-visible:ring-[#0B6B45]/40 disabled:cursor-not-allowed disabled:text-[#C3D2C6]',
                  on
                    ? 'border-[#0B3D2E] bg-[#0B3D2E] text-[#C7F03F]'
                    : ym === now
                      ? 'border-[#0B6B45] text-[#0B6B45] hover:bg-[#EEF6E8]'
                      : 'border-transparent text-[#33473E] enabled:hover:bg-[#EEF6E8]'
                )}
              >
                {m}
              </button>
            )
          })}
        </div>
        <div className="border-t border-[#EAF0E9] p-1.5 text-center">
          <button
            type="button"
            onClick={() => pick(now)}
            className="h-8 w-full rounded-[6px] text-[12px] font-extrabold text-[#0B6B45] outline-none hover:bg-[#EEF6E8] focus-visible:bg-[#EEF6E8]"
          >
            This month
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
