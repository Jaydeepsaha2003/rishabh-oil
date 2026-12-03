import { ChevronLeft, ChevronRight } from 'lucide-react'
import { DayPicker } from 'react-day-picker'
import { cn } from '@/lib/utils'

export type CalendarProps = React.ComponentProps<typeof DayPicker>

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  fixedWeeks = true,
  ...props
}: CalendarProps): React.JSX.Element {
  const thisYear = new Date().getFullYear()
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      // Month and year pickable from the caption (an FD maturity years out, an
      // old invoice) as well as the arrows. min / max still narrow the years.
      captionLayout="dropdown-buttons"
      fromYear={2015}
      toYear={thisYear + 15}
      // Always renders 6 week-rows, so the popover is the same height on
      // every month — flicking through months with the arrows doesn't shift
      // the "next month" button out from under the pointer.
      fixedWeeks={fixedWeeks}
      className={cn('p-3', className)}
      classNames={{
        months: 'flex flex-col sm:flex-row gap-2',
        month: 'flex flex-col gap-4',
        caption: 'flex justify-center pt-1 relative items-center w-full',
        caption_label: 'text-sm font-medium',
        // v8 lays a see-through <select> over the label; these place it.
        caption_dropdowns: 'flex items-center gap-1',
        dropdown_month: 'relative inline-flex items-center rounded-md px-1.5 py-0.5 hover:bg-accent [&>div]:flex [&>div]:items-center [&>div]:gap-0.5',
        dropdown_year: 'relative inline-flex items-center rounded-md px-1.5 py-0.5 hover:bg-accent [&>div]:flex [&>div]:items-center [&>div]:gap-0.5',
        dropdown: 'absolute inset-0 z-10 w-full cursor-pointer appearance-none opacity-0',
        dropdown_icon: 'h-3 w-3 opacity-60',
        vhidden: 'sr-only',
        nav: 'flex items-center gap-1',
        nav_button:
          'h-7 w-7 bg-transparent p-0 opacity-60 hover:opacity-100 inline-flex items-center justify-center rounded-md border transition-opacity',
        nav_button_previous: 'absolute left-1',
        nav_button_next: 'absolute right-1',
        table: 'w-full border-collapse space-y-1',
        head_row: 'flex',
        head_cell: 'text-muted-foreground rounded-md w-9 font-normal text-[0.8rem]',
        row: 'flex w-full mt-2',
        cell: 'relative p-0 text-center text-sm focus-within:relative focus-within:z-20 [&:has([aria-selected])]:bg-accent first:[&:has([aria-selected])]:rounded-l-md last:[&:has([aria-selected])]:rounded-r-md',
        day: 'h-9 w-9 p-0 font-normal aria-selected:opacity-100 inline-flex items-center justify-center rounded-md hover:bg-accent hover:text-accent-foreground',
        day_selected:
          'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground focus:bg-primary focus:text-primary-foreground',
        day_today: 'bg-accent text-accent-foreground',
        day_outside: 'text-muted-foreground opacity-50',
        day_disabled: 'text-muted-foreground opacity-50',
        day_hidden: 'invisible',
        ...classNames
      }}
      components={{
        IconLeft: () => <ChevronLeft className="h-4 w-4" />,
        IconRight: () => <ChevronRight className="h-4 w-4" />
      }}
      {...props}
    />
  )
}

export { Calendar }
