import * as React from 'react'
import { format, isValid, parse } from 'date-fns'
import { CalendarIcon } from 'lucide-react'
import type { Matcher } from 'react-day-picker'
import { useEscClosesPanel } from '@/lib/escape'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

interface Props {
  value?: string // ISO yyyy-mm-dd
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  min?: string // ISO — dates before this are disabled
  max?: string // ISO — dates after this are disabled
  className?: string
  /** The calendar's own layer, when the field sits in something layered high. */
  popoverClassName?: string
}

function toDate(iso?: string): Date | undefined {
  if (!iso) return undefined
  const d = parse(String(iso).slice(0, 10), 'yyyy-MM-dd', new Date())
  return isValid(d) ? d : undefined
}

// Date picker that displays DD-MM-YYYY but stores an ISO (yyyy-mm-dd) string,
// so it's a drop-in replacement for <input type="date">.
export function DatePicker({
  value,
  onChange,
  placeholder = 'DD-MM-YYYY',
  disabled,
  min,
  max,
  className,
  popoverClassName
}: Props): React.JSX.Element {
  const [open, setOpen] = React.useState(false)
  const selected = toDate(value)

  // Build one matcher per defined bound — a combined {before, after} object with
  // an undefined side is treated as a (broken) interval and silently matches nothing.
  const matchers: Matcher[] = []
  const minDate = toDate(min)
  const maxDate = toDate(max)
  if (minDate) matchers.push({ before: minDate })
  if (maxDate) matchers.push({ after: maxDate })

  const change = (o: boolean): void => {
    setOpen(o)
    if (!o) {
      window.setTimeout(() => {
        document.body.style.pointerEvents = ''
      }, 0)
    }
  }
  useEscClosesPanel(open, () => change(false))

  return (
    // modal — otherwise the calendar is mouse-dead inside modal dialogs. That
    // trade-off has its own cost: a modal Popover leaves body pointer-events
    // disabled for a tick after it closes (a known Radix quirk), which
    // silently swallows whatever the user clicks next — commonly the very
    // next date field — until they click a second time. Clearing it right
    // after close (rather than waiting on Radix's own cleanup) is what makes
    // the first click after picking a date actually register.
    <Popover
      modal
      open={open}
      onOpenChange={change}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          // Lets a dense form shrink its date fields with the rest.
          data-slot="date-picker"
          disabled={disabled}
          className={cn(
            'h-9 w-full justify-start rounded-none text-left font-normal',
            !selected && 'text-muted-foreground',
            className
          )}
        >
          <CalendarIcon className="mr-2 h-4 w-4 shrink-0 opacity-70" />
          {selected ? format(selected, 'dd-MM-yyyy') : <span>{placeholder}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className={cn('w-auto p-0', popoverClassName)} align="start">
        <Calendar
          mode="single"
          selected={selected}
          defaultMonth={selected}
          onSelect={(d) => {
            if (d) onChange(format(d, 'yyyy-MM-dd'))
            setOpen(false)
          }}
          disabled={matchers.length ? matchers : undefined}
          initialFocus
        />
      </PopoverContent>
    </Popover>
  )
}
