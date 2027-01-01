import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { peekPageIntent, takePageIntent } from '@/lib/pageIntent'
import { toast } from 'sonner'
import { AlertTriangle, ArrowRightLeft, BookOpen, Boxes, Info, Search, Building2, CalendarCheck, CalendarRange, ClipboardCheck, Factory, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Eye, EyeOff, History as HistoryIcon, Layers, Loader2, Plus, SlidersHorizontal, TrendingDown, TrendingUp, Trash2, Upload, X, Database } from 'lucide-react'
import { RowActions } from '@/components/ui/row-actions'
import { StockFifoMap } from '@/components/StockFifoMap'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DatePicker } from '@/components/ui/date-picker'
import { downloadProductionReport } from '@/lib/productionReportExcel'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table'
import { HelpTip, InfoTip, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PageHeader } from '@/components/PageHeader'
import { ConsignmentOpeningDialog } from '@/components/ConsignmentOpening'
import { PpBreakdown } from '@/components/PpBreakdown'
import { StockAdjustDrawer } from '@/components/StockAdjustDrawer'
import { useIsMobile } from '@/lib/useIsMobile'
import { StockMobile } from './StockMobile'
import { errText, formatDate, formatDateShort, formatINR, formatNum, todayISO } from '@/lib/format'
import { cn } from '@/lib/utils'
import { lotTint } from '@/lib/lotTint'
import { useSessionState } from '@/lib/viewstate'
import { STOCK_VIEWS, hasMncStock, ownBreakdown, ownRow, viewRow, type StockView } from '@/lib/ownStock'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { useGlobalDateRange, globalRangeAppliesTo } from '@/lib/globalDateRange'
import { downloadDayCloseExcel, parseDayCloseExcel } from '@/lib/dayCloseExcel'
import { downloadSkuCountExcel, parseSkuCountExcel } from '@/lib/skuCountExcel'
import { ExcelButton } from '@/components/ExcelButton'
import { NUM_QTY, exportRowsToExcel, type ExcelColumn } from '@/lib/excel'
import { FyPicker } from '@/components/FyPicker'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

// A bare input in the app's own clothes, without <Input>'s auto-uppercase
// wiring — the parcel rows set their own case as they are typed.
const PLAIN_LOT_INPUT =
  'h-8 w-full min-w-0 rounded-md border border-input bg-transparent px-2 text-[12.5px] outline-none ' +
  'placeholder:text-muted-foreground/60 focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20 ' +
  'disabled:cursor-not-allowed disabled:opacity-60'

// A figure on the register with its workings behind it. The register showed a
// number per SKU per day and nothing about how it got there -- a dispatch of
// 34,000 was unarguable and unexplainable at the same time -- so hovering the
// number now says which parties took it, or which entries built it.
//
// The dashed underline is the only hint of it, so the table stays a table.
function CellWithWorkings({
  value,
  className,
  title,
  lines,
  footer,
  extra
}: {
  value: string
  className?: string
  title: string
  lines: { left: string; mid?: string; right: string }[]
  footer?: string
  // A block below the footer, for anything that is more than one more line —
  // the negative-since panel builds its own rows.
  extra?: React.ReactNode
}): React.JSX.Element {
  if (!lines.length && !extra) return <span className={className}>{value}</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            'cursor-help underline decoration-dotted decoration-slate-400 underline-offset-4',
            className
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-md">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-white/60">{title}</div>
        <div className="space-y-0.5">
          {lines.slice(0, 12).map((l, i) => (
            <div key={i} className="flex items-baseline gap-2 whitespace-nowrap text-[11px]">
              <span className="shrink-0 text-white/60">{l.left}</span>
              {l.mid && <span className="min-w-0 truncate">{l.mid}</span>}
              <span className="ml-auto shrink-0 font-semibold tabular-nums">{l.right}</span>
            </div>
          ))}
          {lines.length > 12 && <div className="text-[10px] text-white/50">… {lines.length - 12} more</div>}
        </div>
        {footer && <div className="mt-1 border-t border-white/20 pt-1 text-[10px] text-white/70">{footer}</div>}
        {extra}
      </TooltipContent>
    </Tooltip>
  )
}

// THE OPENING CELL'S HOVER, AS A CARD.
//
// What the period opened at, the two things it is made of — the count brought
// forward and what moved between that count and the From date — each with what
// it means under it, the total they come to, and the count's own note in a box
// of its own. Light, because it is read rather than glanced at.
function OpeningHover({ row: r, periodLabel, openingFrom }: { row: Row; periodLabel: string; openingFrom: string }): React.JSX.Element {
  const uom = String(r.uom || 'MT')
  const opening = Number(r.opening) || 0
  const brought = Number(r.opening_brought) || 0
  // The Our own view: the MNC's oil inside the count is taken off as its own line.
  const mnc = r.tank_row ? Number(r.mnc_held_open) || 0 : 0
  const moved = Math.round((opening - brought + mnc) * 1000) / 1000
  const note = String(r.opening_note || '').trim()
  const signed = (v: number): string => (Math.abs(v) < 1e-9 ? '0' : `${v > 0 ? '+' : '−'} ${formatNum(Math.abs(v))}`)
  const line = (label: string, sub: string, value: string, tone: string): React.JSX.Element => (
    <div className="flex items-start gap-3 border-b border-dashed border-[#E4ECE3] py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-bold text-[#0A1F17]">{label}</div>
        <div className="mt-0.5 text-[10.5px] font-semibold leading-snug text-[#8CA396]">{sub}</div>
      </div>
      <div className="doc-ref whitespace-nowrap pt-px text-[13px] font-bold" style={{ color: tone }}>
        {value} <span className="text-[10px] font-semibold text-[#8CA396]">{uom}</span>
      </div>
    </div>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help !text-[#33473E] underline decoration-dotted decoration-slate-400 underline-offset-4">{formatNum(opening)}</span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        className="!w-[320px] !max-w-[90vw] !overflow-hidden !rounded-[10px] !border !border-[#DCE7DB] !bg-white !p-0 !text-[#0A1F17] !shadow-[0_18px_40px_-12px_rgba(10,31,23,.35)]"
      >
        <div className="bg-[linear-gradient(180deg,#145A43,#0B3D2E)] px-3.5 py-2.5 text-white">
          <div className="text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">Opening · {String(r.name || '')}</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="doc-ref text-[20px] font-bold tracking-[-0.02em] text-[#C7F03F]">{formatNum(opening)}</span>
            <span className="text-[11px] font-bold text-[#8FBFA8]">{uom}</span>
          </div>
          <div className="mt-0.5 text-[10.5px] font-semibold text-[#8FBFA8]">at the start of {periodLabel}</div>
        </div>
        <div className="px-3.5 py-1">
          {line(
            'Brought forward',
            `Raw + PP as counted${openingFrom ? ` on ${formatDate(openingFrom)}` : ''}`,
            formatNum(brought),
            '#0A1F17'
          )}
          {line(
            'Moved before this period',
            'Received and produced, less consumed and dispatched, between the count and the From date',
            signed(moved),
            Math.abs(moved) < 1e-9 ? '#8CA396' : moved > 0 ? '#0B6B45' : '#B3261E'
          )}
          {mnc !== 0 && line("MNC's oil left out", 'What the party still held in our tanks that morning', signed(-mnc), '#B3261E')}
        </div>
        <div className="flex items-center justify-between border-t border-[#DCE7DB] bg-[#EFF5EC] px-3.5 py-2">
          <span className="text-[10.5px] font-extrabold uppercase tracking-[.1em] text-[#0B3D2E]">Opens the period at</span>
          <span className="doc-ref text-[13.5px] font-bold text-[#0B3D2E]">
            {formatNum(opening)} <span className="text-[10px] font-semibold text-[#5A6B62]">{uom}</span>
          </span>
        </div>
        {note && (
          <div className="border-t border-[#F1E2B8] bg-[#FFF8E6] px-3.5 py-2.5">
            <div className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#8A5300]">Note on the opening count</div>
            <div className="mt-1 whitespace-normal text-[12px] font-semibold leading-snug text-[#5C3B00] [overflow-wrap:anywhere]">{note}</div>
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

// WHAT AN ADJUSTMENT IS, IN THE WORDS OF THE PERSON READING THE REGISTER.
//
// The Adjusted column carries three unlike things, and each used to be spelt
// out as one long line of internal terms ("Legacy draw; opening reference not
// recorded; 3.5 / 9 of batch PP; offsets Consumed"). What somebody checking the
// register wants is: why did this oil move, from where, and how much. So each
// detail is put under a plain heading — the batch or count it came from — with
// the vessel as the line and the quantity beside it. The same wording feeds the
// hover, the click-through panel and the Excel note.
function adjustmentPlain(d: Row, oil: string): { head: string; line: string; note?: string } {
  // The vessel, led by its PP reference where there is one — the number the
  // Opening Stock sheet shows against that vessel.
  const vessel = [String(d.reference || '').trim(), String(d.vessel || '').trim() || 'vessel not recorded'].filter(Boolean).join(' · ')
  const pp = String(d.product_name || '').trim() || 'part-processed oil'
  const date = d.prod_date ? formatDate(d.prod_date) : ''
  if (d.kind === 'Count correction') {
    return { head: 'Stock count correction', line: String(d.basis || '').trim() || 'The count differed from the book' }
  }
  if (d.kind === 'PP restated') {
    return Number(d.qty) < 0
      ? { head: `Opening ${oil} in vessels, shown as its ingredient oils`, line: vessel }
      : { head: `Part of the opening ${pp} in vessels`, line: vessel }
  }
  if (d.kind === 'PP finished') {
    const share = Number(d.drawn_qty) > 0 ? `${formatNum(d.drawn_qty)} MT of ${pp} drawn from this vessel` : undefined
    return { head: `Used by batch #${d.production_id}${date ? ` on ${date}` : ''} from ${pp}`, line: vessel, note: share }
  }
  return { head: String(d.kind || 'Adjustment'), line: String(d.basis || '') }
}

// Details under their heading, in the order they first appear.
function groupAdjustments(details: Row[], oil: string): { head: string; items: { d: Row; line: string; note?: string }[] }[] {
  const out: { head: string; items: { d: Row; line: string; note?: string }[] }[] = []
  for (const d of details) {
    const p = adjustmentPlain(d, oil)
    let g = out.find((x) => x.head === p.head)
    if (!g) out.push((g = { head: p.head, items: [] }))
    g.items.push({ d, line: p.line, note: p.note })
  }
  return out
}

// What the pair of columns does to Closing, said once at the foot.
function adjustmentFooter(details: Row[]): string[] {
  const out: string[] = []
  if (details.some((d) => d.kind === 'PP finished')) out.push('Also counted in Consumed, so Closing does not change.')
  if (details.some((d) => d.kind === 'PP restated')) out.push('Opening part-processed oil is shown as the oils it is made of.')
  return out
}

// One line per detail for the Excel note.
function adjustmentText(d: Row, oil = ''): string {
  const p = adjustmentPlain(d, oil)
  return [p.head, p.line, p.note].filter(Boolean).join(' · ')
}

export function AdjustmentCell({ row }: { row: Row }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState<number | null>(null)
  const details: Row[] = row.adjustment_details || []
  const unit = String(row.uom || 'MT')
  const oil = String(row.name || '')
  if (!details.length && Math.abs(Number(row.opening_adj) || 0) < 1e-9) return <span>—</span>
  const groups = groupAdjustments(details, oil)
  const footer = adjustmentFooter(details)
  const sign = (q: unknown): string => `${Number(q) > 0 ? '+' : ''}${formatNum(Number(q))}`
  return <>
    <Tooltip><TooltipTrigger asChild>
      <button type="button" className="underline decoration-dotted underline-offset-4" onClick={() => setOpen(true)}
        aria-label={`Review ${row.name} adjustment ${formatNum(row.opening_adj)} ${unit}`}>
        {formatNum(row.opening_adj)}
      </button>
    </TooltipTrigger><TooltipContent className="max-w-md">
      <div className="flex items-baseline justify-between gap-4 font-semibold">
        <span>Adjusted · {oil}</span>
        <span className="tabular-nums">{sign(row.opening_adj)} {unit}</span>
      </div>
      {groups.slice(0, 4).map((g, i) => (
        <div key={i} className="mt-2 text-xs">
          <div className="whitespace-normal text-white/70">{g.head}</div>
          {g.items.slice(0, 6).map((it, j) => (
            <div key={j} className="flex items-baseline gap-3">
              <span className="min-w-0 flex-1 truncate">{it.line}</span>
              <span className="shrink-0 font-semibold tabular-nums">{sign(it.d.qty)} {unit}</span>
            </div>
          ))}
        </div>
      ))}
      {groups.length > 4 && <div className="mt-1 text-[10px] text-white/60">… and {groups.length - 4} more</div>}
      <div className="mt-2 border-t border-white/20 pt-1.5 text-[11px] text-white/70">
        {footer.map((f) => <div key={f}>{f}</div>)}
        <div>Click for the full detail.</div>
      </div>
    </TooltipContent></Tooltip>
    <Dialog open={open} onOpenChange={(value) => { setOpen(value); setSource(null) }}>
      <DialogContent readOnly aria-describedby={undefined} className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{oil} · Adjusted {sign(row.opening_adj)} {unit}</DialogTitle></DialogHeader>
        {footer.length > 0 && <p className="text-sm text-muted-foreground">{footer.join(' ')}</p>}
        {groups.map((g, i) => (
          <div key={i} className="rounded border p-3 text-sm">
            <div className="font-semibold">{g.head}</div>
            {g.items.map((it, j) => {
              const k = details.indexOf(it.d)
              return (
                <div key={j} className="mt-2 border-t pt-2 first:border-t-0 first:pt-0">
                  <div className="flex items-baseline justify-between gap-3">
                    <span>{it.line}</span>
                    <strong className="tabular-nums">{sign(it.d.qty)} {unit}</strong>
                  </div>
                  {(it.note || it.d.formulation_name) && (
                    <div className="text-xs text-muted-foreground">
                      {[it.note, it.d.formulation_name && `Recipe: ${it.d.formulation_name}`].filter(Boolean).join(' · ')}
                    </div>
                  )}
                  {it.d.reference ? (
                    <>
                      <button type="button" className="mt-1 text-xs font-semibold underline" onClick={() => setSource(source === k ? null : k)}>
                        {it.d.reference} · {source === k ? 'Hide' : 'Show'} the opening count it came from
                      </button>
                      {it.d.reference_matched && (
                        <div className="text-[11px] text-muted-foreground">
                          Matched by vessel and date — this batch was made before references were saved with each draw.
                        </div>
                      )}
                    </>
                  ) : it.d.kind !== 'Count correction' ? (
                    <div className="mt-1 text-xs text-muted-foreground">Entered before vessel references were kept, so the opening count it came from is not linked.</div>
                  ) : null}
                  {source === k && <div className="mt-2 rounded bg-muted p-3 text-xs">
                    <div className="font-semibold">{it.d.reference} · {it.d.product_name} · {it.d.vessel}</div>
                    <div>Opening count on {it.d.opening_date ? formatDate(it.d.opening_date) : 'a date not recorded'} · {it.d.ffa === 'with' ? 'with FFA' : it.d.ffa === 'without' ? 'without FFA' : 'FFA not stated'}</div>
                    <div>Counted: {formatNum(it.d.counted_qty)} {it.d.uom || unit}</div>
                    {(it.d.items || []).map((item: Row, m: number) => <div key={m}>{item.product_name || `Product #${item.product_id}`}: {formatNum(item.qty)} in the recipe</div>)}
                  </div>}
                </div>
              )
            })}
          </div>
        ))}
        <p className="text-right font-semibold">Total: {sign(details.reduce((sum, d) => sum + Number(d.qty || 0), 0))} {unit}</p>
      </DialogContent>
    </Dialog>
  </>
}

// Whole days between two ISO dates.
function daysApart(from: string, to: string): number {
  const a = Date.parse(`${String(from).slice(0, 10)}T00:00:00`)
  const b = Date.parse(`${String(to).slice(0, 10)}T00:00:00`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.max(0, Math.round((b - a) / 86400000))
}

// The unit a packed SKU is counted in -- its Type in the Packed SKU master.
// Every quantity this screen stores, shows and accepts is a count of THESE,
// so it is the only unit named anywhere on it. The master's outer/case level
// is deliberately not shown: restating a count as cases put a second unit in
// front of people who had only ever entered the first, and where a SKU's
// per-case figure disagrees with its Type the case number was plain wrong.
function pieceLabel(row: Row | null): string {
  return String(row?.pouch_label || 'Piece')
}

// Step an ISO date by whole days, for the day-wise registers' arrows.
function shiftDate(iso: string, days: number): string {
  const s = String(iso || '').slice(0, 10)
  const d = new Date(`${s || new Date().toISOString().slice(0, 10)}T00:00:00`)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}


// Every export is stamped to the minute, so two downloads of the same register
// taken an hour apart never overwrite each other in the Downloads folder.
function nowStamp(): string {
  const d = new Date()
  const p2 = (x: number): string => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
}

// The two movement registers share one column set: a line per document, with
// the vehicle, the bill and both weights.
// Whose books the line belongs to. Only worth a column when more than one
// company is in the download — on a single-company export it would be the same
// value on every row.
const COMPANY_COLUMN: ExcelColumn = {
  header: 'Company', key: 'company', width: 22, value: (r) => r.company || ''
}

const REGISTER_COLUMNS: ExcelColumn[] = [
  // The document's own date, and first, because that is what a register is
  // reconciled by: the bill's date leads, then the lorry's two dates. A
  // purchase billed on the 27th and received on the 2nd, or an invoice raised
  // one month and unloaded the next, could not be tied to the ledger from
  // this sheet at all before — the ledger posts on the invoice date and the
  // register only carried movement dates. On a return line it is the note's
  // own date.
  { header: 'Invoice date', key: 'invoice_date', width: 14, value: (r) => (r.invoice_date ? formatDate(r.invoice_date) : '') },
  { header: 'Loading date', key: 'loaded_date', width: 14, value: (r) => (r.loaded_date ? formatDate(r.loaded_date) : '') },
  { header: 'Receiving date', key: 'received_date', width: 14, value: (r) => (r.received_date ? formatDate(r.received_date) : '') },
  {
    header: 'Party name', key: 'party', width: 28, divider: true,
    // A return is the same party with the goods going the other way, so it is
    // labelled rather than left looking like an ordinary movement.
    value: (r) => (Number(r.is_return) === 1 ? `${r.party || ''} — return` : r.party || '')
  },
  { header: 'Transporter', key: 'transporter', width: 26, value: (r) => r.transporter || '' },
  { header: 'Bill no', key: 'bill_no', width: 18, value: (r) => r.bill_no || '' },
  { header: 'Vehicle no', key: 'vehicle_no', width: 16, value: (r) => r.vehicle_no || '' },
  // What KIND of goods moved, before which goods they were. Both registers
  // run to hundreds of lines across oil, husk and packaging, and reading them
  // by kind meant knowing every product name by heart.
  { header: 'Category', key: 'category', width: 16, divider: true, value: (r) => r.category || '' },
  { header: 'Oil type', key: 'oil_type', width: 18, value: (r) => r.oil_type || '' },
  {
    header: 'Dispatch qty', key: 'dispatch_qty', width: 14, align: 'right', numFmt: NUM_QTY, total: 'sum',
    // Returns come through negative, so the column total is the net movement —
    // the same figure the Book Stock register shows.
    fillFor: (r) => (Number(r.is_return) === 1 ? 'FFEAF0FB' : undefined),
    value: (r) => Number(r.dispatch_qty) || 0
  },
  { header: 'Received qty', key: 'received_qty', width: 14, align: 'right', numFmt: NUM_QTY, total: 'sum', value: (r) => Number(r.received_qty) || 0 },
  {
    header: 'Shortage', key: 'shortage', width: 12, align: 'right', numFmt: NUM_QTY, total: 'sum',
    // Only meaningful once both weights exist; a blank received qty would
    // otherwise read as the whole load having gone missing.
    fillFor: (r) => (r.received_qty != null && Number(r.dispatch_qty) - Number(r.received_qty) > 0.0005 ? 'FFFFD9D9' : undefined),
    value: (r) => (r.received_qty == null ? 0 : Math.round((Number(r.dispatch_qty) - Number(r.received_qty)) * 1000) / 1000)
  }
]

// The receipt register carries one column the dispatch side has no equivalent
// for: how much of the shortage the supplier actually wears. Computed in the
// backend by the same EX/tolerance rule the purchase screens use.
const DEDUCTIBLE_COLUMN: ExcelColumn = {
  header: 'Deductible', key: 'deductible', width: 13, align: 'right', numFmt: NUM_QTY, total: 'sum',
  fillFor: (r) => (r.deductible != null ? 'FFFFD9D9' : undefined),
  value: (r) => Number(r.deductible) || 0
}

const CAT_LABEL: Record<string, string> = {
  raw: 'Raw',
  intermediate: 'Intermediate',
  finished: 'Finished'
}

// Products' material Category (OIL / HUSK / SPENT EARTH / ...) is stored
// upper-case; shown title-case here purely for readability.
const titleCase = (s: string): string => s.replace(/\w\S*/g, (w) => w[0] + w.slice(1).toLowerCase())

// What the register actually COUNTS, per unit — a box of 20 pouches weighs
// what its 20 pouches add up to, not what one pouch alone weighs.
//
// unit_size/base_per_pouch always describe ONE POUCH, no matter what the SKU
// is counted in — the packaging master's "Unit size" field is required and
// base_per_pouch is only that same figure converted to KG/L (see Packaging.tsx
// deriveBase), so the two are never in real conflict; unit_size is honoured
// first purely because it carries the master's own UOM.
//
// What that one pouch weighs is not what every SKU is COUNTED in, though.
// Most SKUs are ticked a pouch/jar/tin at a time, and for those the piece IS
// the pouch. VPATI DALDA 1 LTR X20P is different: its Pack type is Box, its
// PACK is 0.893 KG (one pouch) and its TOTAL is 17.86 KG (the whole box, 20 ×
// 0.893) — and every tick on this sheet against a Box-type SKU is a box, not
// a pouch, the same way a Jar-type SKU's tick is a jar. Converting a box
// count by the pouch's own weight read 4,687 boxes as 4,687 pouches and
// understated the tonnage by a factor of 20 (pouches_per_box).
function unitMT(r: Row): number {
  const useOverride = Number(r.unit_size) > 0
  const size = useOverride ? Number(r.unit_size) : Number(r.base_per_pouch || 0)
  const uom = useOverride ? String(r.unit_uom || 'KG') : String(r.base_uom || 'KG')
  const perPouch = packSizeMT(size, uom)
  const countedByBox = String(r.pouch_label || '').trim().toLowerCase() === 'box'
  return countedByBox ? perPouch * Math.max(1, Number(r.pouches_per_box) || 1) : perPouch
}

// Pack size → MT per piece. Litres are treated 1 L ≈ 1 KG (the mill's dispatch
// reports total 15 Ltr and 15 Kg SKUs into one MT figure the same way).
function packSizeMT(size: number, uom: string): number {
  const u = String(uom || 'KG').toUpperCase()
  const kg =
    u === 'GM' || u === 'G' || u === 'ML'
      ? size / 1000
      : u === 'QUINTAL'
        ? size * 100
        : u === 'MT' || u === 'TON' || u === 'KL'
          ? size * 1000
          : size // KG or L
  return kg / 1000
}

// Compact, colour-coded stat tile used across the Stock tabs.
const STAT_TONES: Record<string, string> = {
  slate: 'border-slate-200 bg-slate-50 text-slate-700',
  emerald: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  rose: 'border-rose-200 bg-rose-50 text-rose-800',
  sky: 'border-sky-200 bg-sky-50 text-sky-800',
  amber: 'border-amber-200 bg-amber-50 text-amber-900',
  violet: 'border-violet-200 bg-violet-50 text-violet-800'
}
function MiniStat({
  label,
  value,
  hint,
  tone = 'slate'
}: {
  label: string
  value: string
  // What the unfiltered register comes to, shown only while the figure above
  // is a subtotal — so narrowing to one product never hides the mill total.
  hint?: string
  tone?: string
}): React.JSX.Element {
  return (
    <div className={cn('rounded-lg border px-3 py-2', STAT_TONES[tone] || STAT_TONES.slate)}>
      <div className="text-[10px] font-medium uppercase tracking-wide opacity-70">{label}</div>
      <div className="mt-0.5 text-[15px] font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-[10px] tabular-nums opacity-60">{hint}</div>}
    </div>
  )
}

// One figure on a strip: label, number, and the unfiltered total when the
// number above is a subtotal.
//
// It replaces a card. Three cards across a 1,800px page gave "PACKED IN 0" a
// 590px box, which is not emphasis — it is distance. On one strip the same
// three figures are read in a glance instead of a sweep.
function Figure({
  label,
  value,
  hint,
  tone
}: {
  label: string
  value: string
  hint?: string
  tone: string
}): React.JSX.Element {
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5">
      <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className={cn('text-[14px] font-bold tabular-nums', tone)}>{value}</span>
      {hint && <span className="text-[10.5px] tabular-nums text-muted-foreground">{hint}</span>}
    </span>
  )
}

// A number cell that reveals a party-wise breakdown on hover.
function PartyCell({
  value,
  parties,
  uom,
  tone,
  wash,
  caption,
  note
}: {
  value: number
  parties: Row[]
  // The row's own unit. Optional in the type only because the packed-SKU
  // sheet has its own labelling; every product-register call passes it, and
  // the 'MT' fallback below is what made a PCS product's dispatch hover as
  // "526.04 MT".
  uom?: string
  tone?: string
  // The column-group wash. Separate from `tone` because tone is the figure's
  // own colour — in or out — and the wash is which block the column sits in.
  wash?: string
  // Named above the lines when the breakdown is not "who did we trade with" —
  // the packing hover lists SKUs, and a list of SKUs with no heading reads like
  // a list of customers.
  caption?: string
  // A sentence under the lines, for a column whose figure is not a movement
  // and would otherwise be read as one.
  note?: string
}): React.JSX.Element {
  const cell = <span className="tabular-nums">{formatNum(value)}</span>
  // A dash is not a quantity. Painting it the column's own green or red — as
  // the desktop does, because there it is one dash among figures — turns a
  // register whose columns are mostly empty into a field of coloured marks.
  // On the website the zero goes grey and the colour is left to mean something.
  const cls = cn(
    'text-right tabular-nums',
    tone || 'text-emerald-700',
    wash,
    __WEB__ && !value && '!text-[#C3D2C6]'
  )
  // A figure with no breakdown behind it still gets a hover, saying so.
  //
  // It used to return a bare cell, which is indistinguishable from a figure
  // that HAS a breakdown the tooltip failed to open — and that is exactly the
  // report that kept coming back: "the hover does not work on this one". A
  // dead-silent cell cannot tell you whether there is nothing to show or
  // something went wrong, so now it says which.
  const empty = !parties || parties.length === 0
  if (empty && !value) return <TableCell className={cls}>—</TableCell>
  const hasReturn = !empty && parties.some((p) => p.isReturn)
  return (
    <TableCell className={cls}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className={cn(
              'cursor-help underline decoration-dotted underline-offset-4',
              hasReturn ? 'decoration-rose-400 decoration-2' : 'decoration-slate-400'
            )}
          >
            {cell}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-[480px]">
          {empty ? (
            <div className="text-[11px] leading-snug">
              {note ||
                'No party breakdown came back for this figure. The quantity is right — it is the detail behind it that is missing, which usually means the breakdown was read for a different company or period than the register.'}
            </div>
          ) : (
          <div>
            {caption && (
              <div className="mb-1 border-b border-white/25 pb-1 text-[10px] font-bold uppercase tracking-wider opacity-80">
                {caption}
              </div>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5">
              {parties.map((p, i) => (
                <Fragment key={i}>
                  <span className={cn('min-w-0 [overflow-wrap:anywhere]', p.isReturn && 'italic opacity-90')}>
                    {p.party}
                  </span>
                  {/* Pieces first when the line carries them: that is the
                      figure on the packing sheet, and the tonnage is derived
                      from it. */}
                  <span
                    className={cn(
                      'whitespace-nowrap text-right font-normal tabular-nums opacity-70',
                      p.isReturn && 'opacity-60'
                    )}
                  >
                    {p.pieces != null ? `${formatNum(Math.abs(Number(p.pieces) || 0))} pcs` : ''}
                  </span>
                  <span
                    className={cn(
                      'whitespace-nowrap text-right font-medium tabular-nums',
                      Number(p.qty) < 0 && 'text-rose-300',
                      p.isReturn && 'opacity-90'
                    )}
                  >
                    {Number(p.qty) < 0 ? '−' : ''}
                    {formatNum(Math.abs(Number(p.qty) || 0))} {uom || 'MT'}
                  </span>
                </Fragment>
              ))}
              {/* The rule runs across all three tracks, so it reads as one line
                  under the list rather than three. */}
              {caption && parties.length > 1 && (
                <>
                  <span className="mt-1 border-t border-white/25 pt-1 font-semibold">Total</span>
                  <span className="mt-1 whitespace-nowrap border-t border-white/25 pt-1 text-right font-normal tabular-nums opacity-70">
                    {parties.some((p) => p.pieces != null)
                      ? `${formatNum(parties.reduce((t, p) => t + (Number(p.pieces) || 0), 0))} pcs`
                      : ''}
                  </span>
                  <span className="mt-1 whitespace-nowrap border-t border-white/25 pt-1 text-right font-semibold tabular-nums">
                    {formatNum(parties.reduce((t, p) => t + (Number(p.qty) || 0), 0))} {uom || 'MT'}
                  </span>
                </>
              )}
              {/* The cell is net of any returns, so the lines have to add up to
                  it — otherwise the hover looks like it contradicts the column. */}
              {parties.some((p) => p.isReturn) && (
                <>
                  <span className="mt-1 border-t border-white/25 pt-1 font-semibold">Net</span>
                  <span className="mt-1 border-t border-white/25 pt-1" />
                  <span className="mt-1 whitespace-nowrap border-t border-white/25 pt-1 text-right font-semibold tabular-nums">
                    {formatNum(parties.reduce((t, p) => t + (Number(p.qty) || 0), 0))} {uom || 'MT'}
                  </span>
                </>
              )}
            </div>
            {/* What this column IS, where the figure alone would be read as a
                movement. */}
            {note && (
              <div className="mt-1 border-t border-white/25 pt-1 text-[10.5px] leading-snug opacity-80">
                {note}
              </div>
            )}
          </div>
          )}
        </TooltipContent>
      </Tooltip>
    </TableCell>
  )
}

// The three things a reader comes to this page to do, from the handoff. They
// were two strips before — a Book/Actual pair with a Register/Opening pair
// tucked under one of them — which made "where the register starts" look like
// a mode of the register rather than the thing the register is built on.
//
// Each carries a subtitle because the labels alone do not separate them: "Book
// Stock" and "Actual Stock" are the same three words rearranged until you are
// told one is what the ledger says and the other is what somebody counted.
// Which view the page was on, kept across a refresh.
//
// App.tsx already puts the PAGE in the URL, so F5 on /stock comes back on
// Stock — but which of its three menus, and which tab under them, was ordinary
// component state, so a reload always landed on Book Stock. Someone working
// down the Packed SKU register lost their place every time they refreshed.
//
// sessionStorage rather than the query string, deliberately. App.tsx owns the
// path and rewrites the whole URL whenever `page` changes; a child writing
// search params into that same URL races the parent's effect and loses — and
// child effects run first, so on the render that navigates here it would write
// the view onto the PREVIOUS page's URL. Storage has no such ordering problem.
//
// Per tab and per session on purpose: two tabs can sit on different views, and
// tomorrow starts on Book Stock rather than wherever last week ended.
const STOCK_VIEW_KEY = 'stock.view'

function readStockView<T extends string>(field: string, allowed: readonly T[], fallback: T): T {
  if (!__WEB__) return fallback
  try {
    const raw = sessionStorage.getItem(STOCK_VIEW_KEY)
    if (!raw) return fallback
    const v = (JSON.parse(raw) as Record<string, unknown>)[field]
    return (allowed as readonly string[]).includes(String(v)) ? (v as T) : fallback
  } catch {
    // Private windows, and browsers set to block site data, throw on the
    // accessor itself. Losing the place on refresh is the old behaviour, so
    // falling back to it costs nothing.
    return fallback
  }
}

function writeStockView(view: Record<string, string>): void {
  if (!__WEB__) return
  try {
    sessionStorage.setItem(STOCK_VIEW_KEY, JSON.stringify(view))
  } catch {
    /* see above */
  }
}

const STOCK_MENUS = [
  { key: 'book', label: 'Book / Theoretical Stock', sub: 'WHAT THE BOOKS SAY', icon: BookOpen },
  { key: 'actual', label: 'Actual Stock', sub: 'WHAT WAS COUNTED', icon: ClipboardCheck },
  { key: 'opening', label: 'Opening Stock', sub: 'WHERE IT ALL STARTS', icon: CalendarCheck }
] as const

type StockMenu = (typeof STOCK_MENUS)[number]['key']

// A figure, what it is measured in, and the one line that says why it matters.
// The accent is a 3px rule along the top rather than a tint behind the whole
// card: four tinted cards in a row read as four warnings.
// The KPI strip, folded away.
//
// Every view on this page opens with four cards summarising the table beneath
// it, which on a laptop spent a third of the screen restating what the reader
// had come to read. They fold, shut by default.
//
// Collapsed is not a bare chevron. The same figures stay on one line — all of
// them, whatever the view — so the strip still answers "is anything wrong here"
// at a glance and only has to be opened for the detail behind it. It never
// wraps: past the width it has, the line scrolls sideways rather than pushing
// the control to two rows and giving back the space the fold just saved.
function KpiFold({
  line,
  children
}: {
  line: { k: string; v: string; fg?: string; tip?: string }[]
  children: React.ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          'flex w-full items-center gap-3 rounded-[4px] border border-[#D6E2D6] bg-white px-3.5 text-left transition-colors hover:bg-[#F7FAF6]',
          open ? 'h-[38px] rounded-b-none border-b-0' : 'h-[42px]'
        )}
      >
        <ChevronRight
          className={cn('h-4 w-4 shrink-0 text-[#5A6B62] transition-transform', open && 'rotate-90')}
        />
        <span className="shrink-0 text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">
          Summary
        </span>
        {!open && (
          <span className="no-scrollbar flex min-w-0 items-baseline gap-x-5 overflow-x-auto">
            {line.map((f) => (
              <span key={f.k} title={f.tip} className="flex items-baseline gap-1.5 whitespace-nowrap">
                <span className="text-[10.5px] font-bold uppercase tracking-[.08em] text-[#8FA79B]">
                  {f.k}
                </span>
                <span className="doc-ref text-[12.5px] font-bold" style={{ color: f.fg || '#0A1F17' }}>
                  {f.v}
                </span>
              </span>
            ))}
          </span>
        )}
      </button>
      {open && (
        <div className="grid gap-2.5 rounded-[4px] rounded-t-none border border-t-0 border-[#D6E2D6] bg-[#F7FAF6] p-2.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr))]">
          {children}
        </div>
      )}
    </div>
  )
}

function StockKpi({
  label,
  value,
  unit,
  sub,
  accent,
  fg
}: {
  label: string
  value: string
  unit?: string
  sub: string
  accent: string
  fg?: string
}): React.JSX.Element {
  return (
    <div
      className="rounded-[4px] border border-[#D6E2D6] bg-white px-3.5 py-3"
      style={{ borderTop: `3px solid ${accent}` }}
    >
      <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <div
          className="doc-ref min-w-0 truncate text-[21px] font-bold tracking-[-0.03em]"
          style={{ color: fg || '#0A1F17' }}
        >
          {value}
        </div>
        {!!unit && <div className="text-[11px] font-bold text-[#5A6B62]">{unit}</div>}
      </div>
      <div className="mt-1 text-[11.5px] font-semibold leading-[1.45] text-[#5A6B62]">{sub}</div>
    </div>
  )
}

// Stock is read by FACTORY. The oil stands in one set of tanks and the tanks
// do not know which company paid for it — one company can buy while another
// manufactures, and that is still one physical stock.
//
// So the default is the whole site, and the company entries below it are a
// BREAKDOWN of that site, not a different register. Picking one narrows the
// movements to that company's own purchases and sales; the opening drops to
// zero there, because the opening belongs to the site and crediting one
// company with all of it would hand it oil the other company paid for.
function FactoryPicker({
  companies,
  value,
  onChange,
  factoryName
}: {
  companies: Row[]
  value: number[]
  onChange: (ids: number[]) => void
  factoryName: string
}): React.JSX.Element {
  const current = value.length === 0 || value.length === companies.length ? 'factory' : String(value[0])
  const site = factoryName || 'Plant'
  return (
    <Select
      value={current}
      onValueChange={(v) => {
        if (v === 'factory') onChange([])
        else onChange([Number(v)])
      }}
      showCheckbox
    >
      {/* The trigger says WHICH site, not which site plus the word for
          looking at all of it. "— whole site" is the meaningful half only
          inside the open menu, where it distinguishes the site from the
          companies listed under it; on the face of a closed control it is
          six characters of nothing, and it was pushing the name itself into
          an ellipsis. */}
      <SelectTrigger className={cn('h-9 w-[15rem] text-xs', __WEB__ && '!w-auto !min-w-[150px] !max-w-[230px]')}>
        <span className="flex min-w-0 items-center gap-1.5">
          <Factory className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground', __WEB__ && '!text-[#5A6B62]')} />
          {__WEB__ ? (
            <span className="truncate">
              {current === 'factory'
                ? site
                : companies.find((c) => String(c.id) === current)?.name || site}
            </span>
          ) : (
            <SelectValue />
          )}
        </span>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="factory">{site} — whole site</SelectItem>
        {companies.map((c) => (
          <SelectItem key={String(c.id)} value={String(c.id)}>
            {c.name} — movements only
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** Entries for a share row's hover, newest first; a long list keeps the last 12 and sums the rest, so it still adds up. */
function moveLines(moves: Row[], kind: string, label: string): Row[] {
  const all = moves.filter((m) => m.kind === kind)
  const shown = all.length > 14 ? all.slice(0, 12) : all
  const rest = all.slice(shown.length)
  return [
    ...shown.map((m) => ({ party: [formatDate(m.date), m.ref, label].filter(Boolean).join(' · '), qty: m.qty })),
    ...(rest.length ? [{ party: `${rest.length} earlier entries${label ? ` · ${label}` : ''}`, qty: rest.reduce((t, m) => t + (Number(m.qty) || 0), 0) }] : [])
  ]
}

/** Under a product in the Combined view: how much of the tank is ours and how much the MNC's, each figure with its working on hover. */
function ShareRows({ row, ranged, breakdown, openDate }: { row: Row; ranged: boolean; breakdown?: Row; openDate: string }): React.JSX.Element {
  const uom = String(row.uom || 'MT')
  const mncName = String(row.mnc_names || 'the MNC')
  const b = (breakdown || {}) as Record<string, Row[]>
  const moves = b.moves || []
  const held = Number(row.mnc_held_open) || 0
  const bought = Number(row.mnc_bought) || 0
  const out = Number(row.mnc_out) || 0
  const on = openDate ? ` on ${formatDate(openDate)}` : ''
  const wash = '!py-[4px] text-[12px] font-semibold'
  const grey = '!text-[#5A6B62]'
  const signed = (v: number): string => `${v < 0 ? '−' : '+'} ${formatNum(Math.abs(v))}`
  return (
    <>
      {((row.parts || []) as Row[]).map((p, i) => {
        const own = i === 0
        const num = (k: string): number => Number(p[k]) || 0
        const figure = (k: string, caption: string, parties: Row[], note?: string): React.JSX.Element => (
          <PartyCell key={k} uom={uom} value={num(k)} parties={parties} tone={grey} wash={wash} caption={caption} note={note} />
        )
        const steps: [string, number][] = [
          ['Receipt', num('received')],
          ['Produced', num('produced')],
          ['Consumed', -num('consumed')],
          ['Packed', -num('packed_out')],
          ...(own
            ? ([['Dispatch', -num('sold')]] as [string, number][])
            : ([['Taken back by it', -out], ['Bought by us', -bought]] as [string, number][]))
        ]
        // Whatever else the row's closing carries (a count correction, a hand adjustment), so the lines always add up.
        const adj = Math.round((num('stock') - num('opening') - steps.reduce((t, [, v]) => t + v, 0)) * 1000) / 1000
        const neg = num('stock') < -1e-9
        return (
          <TableRow key={p.party} className="!border-b-[#E4ECE3] !bg-[#F4F8FD] hover:!bg-[#F4F8FD]">
            <TableCell className="!py-[4px] !pl-7 text-[11.5px] font-bold text-[#1B4E82]">↳ {p.party}</TableCell>
            {ranged && (
              <TableCell className={cn('text-right tabular-nums', wash, grey)}>
                {Math.abs(num('opening')) > 1e-9 || held ? (
                  <CellWithWorkings
                    value={formatNum(num('opening'))}
                    title={`Opening${on} · ${p.party}`}
                    lines={
                      own
                        ? [
                            { left: 'All oil in the tanks', right: formatNum(row.opening) },
                            { left: `Less ${mncName}'s oil`, right: `− ${formatNum(held)}` }
                          ]
                        : [{ left: 'Its oil in our tanks that morning', right: formatNum(held) }]
                    }
                    footer={own ? `= ${formatNum(num('opening'))} ${uom} ours` : 'All it had brought in by then, less what it took back and what we bought'}
                  />
                ) : (
                  '—'
                )}
              </TableCell>
            )}
            {ranged && (
              <TableCell className={cn('text-right tabular-nums', wash, grey)}>{Math.abs(num('opening_adj')) > 1e-9 ? formatNum(num('opening_adj')) : '—'}</TableCell>
            )}
            {own
              ? figure('received', 'Our receipts', [...(b.receipt || []).filter((x) => !x.mnc), ...moveLines(moves, 'bought', `bought from ${mncName}`)], bought ? 'Oil bought from its stock was already in our tanks: it becomes ours, the tank total does not change.' : undefined)
              : figure('received', 'Brought in by it', moveLines(moves, 'in', ''))}
            {figure('produced', 'Produced by', own ? b.produced || [] : [])}
            {figure('recirculated', 'Recirculated', own ? (b.recirculated || []).map((x) => ({ ...x, party: [formatDate(String(x.date || '')), x.plant, x.recipe].filter(Boolean).join(' · ') })) : [], own ? 'Recirculation entry effect not taken into account' : undefined)}
            {figure('consumed', 'Consumed by', own ? b.consumed || [] : [])}
            {figure('packed_out', 'Packed into', own ? b.packed || [] : [])}
            {own
              ? figure('sold', 'Our dispatches', [...moveLines(moves, 'sale', ''), ...(b.dispatch || []).filter((x) => x.isReturn)])
              : figure(
                  'sold',
                  'Left its stock',
                  [...moveLines(moves, 'out', 'taken back'), ...moveLines(moves, 'bought', 'bought by us')],
                  `${formatNum(out)} taken back by it + ${formatNum(bought)} bought by us = ${formatNum(num('sold'))} ${uom}. What we bought stayed in the tank, so it is not in the product's own Dispatch.`
                )}
            <TableCell className={cn('!py-[4px] text-right text-[12.5px] font-bold tabular-nums', neg ? 'text-[#B3261E]' : 'text-[#0A1F17]')}>
              <CellWithWorkings
                value={formatNum(num('stock'))}
                title={`Closing · ${p.party}`}
                lines={[
                  { left: `Opening${on}`, right: formatNum(num('opening')) },
                  ...steps.filter(([, v]) => Math.abs(v) > 1e-9).map(([left, v]) => ({ left, right: signed(v) })),
                  ...(Math.abs(adj) > 0.0005 ? [{ left: 'Adjusted', right: signed(adj) }] : [])
                ]}
                footer={`= ${formatNum(num('stock'))} ${uom}`}
                extra={
                  neg ? (
                    <div className="mt-1 max-w-[300px] whitespace-normal text-[10.5px] leading-snug text-rose-200">
                      {own
                        ? `${formatNum(Math.abs(num('stock')))} ${uom} more went out as ours than we had. Either a purchase from ${mncName} is not entered yet, or one of our dispatches was its oil.`
                        : `${formatNum(Math.abs(num('stock')))} ${uom} more left its stock than it had with us. Check its deposits and what was booked as taken back or bought.`}
                    </div>
                  ) : undefined
                }
              />
            </TableCell>
            {__WEB__ && <TableCell />}
          </TableRow>
        )
      })}
    </>
  )
}

function StockTable({ rows: allRows, breakdown, label = 'stock', range, onRange, companyPicker, companySplit = {}, stagePicker, companyIds = [], openingFrom = '', onOpenProduct, jumpTo, onJumped }: { rows: Row[]; breakdown: Record<number, { receipt: Row[]; dispatch: Row[]; packed: Row[]; produced: Row[]; consumed: Row[]; recirculated: Row[] }>; label?: string; range: { from: string; to: string }; onRange: (r: { from: string; to: string }) => void; companyPicker?: React.ReactNode; companySplit?: Record<number, Row[]>; stagePicker?: React.ReactNode; companyIds?: number[]; openingFrom?: string; onOpenProduct?: (id: number) => void; jumpTo?: number | null; onJumped?: () => void }): React.JSX.Element {
  const ranged = !!(range.from || range.to)
  // A product with no opening, no movement and no closing balance is just noise
  // in a long list, so it can be folded away. Everything below — KPIs, section
  // counts, the grid and the Excel export — reads the filtered set, so what is
  // downloaded is always what is on screen.
  const [hideIdle, setHideIdle] = useState(false)
  // The product whose book stock is being adjusted by hand (StockAdjustDrawer).
  const [adjusting, setAdjusting] = useState<Row | null>(null)
  // The product whose balance is being traced back to its entries (FIFO).
  const [mapping, setMapping] = useState<Row | null>(null)
  // Which category sections are folded shut. Keyed by shut rather than open so
  // the default — every section showing — needs no seeding when the categories
  // on screen change with the filters.
  const [shut, setShut] = useState<Record<string, boolean>>({})
  const FLOW_KEYS = ['opening', 'received', 'produced', 'transferred_in', 'transferred_out', 'consumed', 'sold', 'stock']
  const isIdle = useCallback(
    (r: Row): boolean => FLOW_KEYS.every((k) => Math.abs(Number(r[k]) || 0) < 1e-9),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )
  // Adjusting and tracing work on the tank's balance, whichever view is on.
  const tankRow = (r: Row): Row => (r.tank_row as Row) || r
  const idleCount = useMemo(() => allRows.filter(isIdle).length, [allRows, isIdle])
  const rows = useMemo(() => (hideIdle ? allRows.filter((r) => !isIdle(r)) : allRows), [allRows, hideIdle, isIdle])

  // ARRIVING FROM THE OPENING SHEET.
  //
  // The same trip the product name here offers in the other direction, and the
  // same two obstacles: a row folded away behind Hide zero rows, or inside a
  // section somebody shut, cannot be scrolled to — the browser fails silently
  // on an element that is not rendered, which reads as the click having done
  // nothing. So both are undone for the row being looked for before the scroll
  // is attempted.
  //
  // Only the table that HOLDS the product answers; the other two categories
  // are rendered beside it and would otherwise each clear the request.
  useEffect(() => {
    const pid = Number(jumpTo) || 0
    if (!pid) return
    const mine = allRows.find((r) => Number(r.id) === pid)
    if (!mine) return
    if (hideIdle && isIdle(mine)) {
      setHideIdle(false)
      return
    }
    // Sections are the material type — OIL, HUSK, PACKAGING — which is what
    // `groups` keys `shut` by.
    const section = String(mine.material_type || '').trim().toUpperCase() || 'UNCATEGORIZED'
    if (section && shut[section]) {
      setShut((prev) => ({ ...prev, [section]: false }))
      return
    }
    const t = window.setTimeout(() => {
      const el = document.querySelector(`[data-book-row="${pid}"]`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.classList.add('row-flash')
        window.setTimeout(() => el.classList.remove('row-flash'), 2600)
      }
      onJumped?.()
    }, 60)
    return () => window.clearTimeout(t)
  }, [jumpTo, allRows, hideIdle, isIdle, shut, onJumped])
  // The footer row is one figure across every category section on the sheet,
  // so only a product actually counted on the tonnage scale may add to it —
  // summing a KG or PCS product's real quantity in here is the same "counted
  // as MT" mistake the per-row uom column exists to prevent. Each row still
  // shows its own figure in its own unit above the footer; this just keeps
  // that figure out of the one number that has to stay tonnes.
  const sum = (k: string): number =>
    rows.reduce((s, r) => (String(r.uom || 'MT').toUpperCase() === 'MT' ? s + (Number(r[k]) || 0) : s), 0)
  const totals = {
    opening: sum('opening'),
    // The correction inside that opening, totalled separately so the footer
    // can show it without anybody adding the two together.
    opening_adj: sum('opening_adj'),
    received: sum('received'),
    produced: sum('produced'),
    // Totalled like any other column, but deliberately left OUT of inFlow
    // below: it is a +N −N pair and adding it to what came in would inflate
    // the movement the register reports.
    recirculated: sum('recirculated'),
    transferred_in: sum('transferred_in'),
    transferred_out: sum('transferred_out'),
    consumed: sum('consumed'),
    packed_out: sum('packed_out'),
    sold: sum('sold'),
    stock: sum('stock')
  }
  const negatives = rows.filter((r) => Number(r.stock) < -1e-9).length
  const inFlow = totals.received + totals.produced + totals.transferred_in
  const outFlow = totals.consumed + totals.sold + totals.transferred_out + totals.packed_out
  // Cluster products by their material Category (OIL / HUSK / PACKAGING /
  // CHEMICAL / ...) so a long product list reads as sections instead of one
  // flat wall of rows. Order follows first appearance, which is already
  // category, name from the backend query.
  const groups = useMemo(() => {
    const order: string[] = []
    const byGroup = new Map<string, Row[]>()
    for (const r of rows) {
      const g = String(r.material_type || '').trim().toUpperCase() || 'UNCATEGORIZED'
      if (!byGroup.has(g)) {
        byGroup.set(g, [])
        order.push(g)
      }
      byGroup.get(g)!.push(r)
    }
    return order.map((g) => ({ label: g, rows: byGroup.get(g)! }))
  }, [rows])
  // Excel rows: a line per product, then a line per party underneath it —
  // exactly what the hover shows — with the parties on outline level 1 so each
  // product collapses in Excel.
  // Shared by the two-level export (product + party lines) and the flat
  // product-only one, so the two can never drift apart.
  const flowColumns: ExcelColumn[] = [
    { header: 'Product', key: 'name', width: 26, value: (r) => r.name || '' },
    ...(ranged
      ? [
          {
            header: 'Opening', key: 'opening', align: 'right' as const, numFmt: NUM_QTY,
            total: 'sum' as const, divider: true, value: (r: Row) => Number(r.opening) || 0
          },
          {
            // Part of the Opening beside it, not a column to add to it. The
            // note says so in the file as well as on the screen, because a
            // spreadsheet gets forwarded to people who never saw either.
            header: 'Adjusted', key: 'opening_adj', align: 'right' as const, numFmt: NUM_QTY,
            total: 'sum' as const, value: (r: Row) => Number(r.opening_adj) || 0,
            note: (r: Row) => (r.adjustment_details || []).map((d: Row) =>
              `${formatNum(d.qty)} ${r.uom || 'MT'} · ${adjustmentText(d, String(r.name || ''))}`).join('\n') || undefined
          }
        ]
      : []),
    { header: 'Receipt', key: 'received', align: 'right', numFmt: NUM_QTY, total: 'sum', divider: !ranged, value: (r) => Number(r.received) || 0 },
    { header: 'Produced', key: 'produced', align: 'right', numFmt: NUM_QTY, total: 'sum', value: (r) => Number(r.produced) || 0 },
    { header: 'Transfer in', key: 'transferred_in', align: 'right', numFmt: NUM_QTY, total: 'sum', value: (r) => Number(r.transferred_in) || 0 },
    { header: 'Transfer out', key: 'transferred_out', align: 'right', numFmt: NUM_QTY, total: 'sum', divider: true, value: (r) => Number(r.transferred_out) || 0 },
    { header: 'Consumed', key: 'consumed', align: 'right', numFmt: NUM_QTY, total: 'sum', value: (r) => Number(r.consumed) || 0 },
    { header: 'Packed', key: 'packed_out', align: 'right', numFmt: NUM_QTY, total: 'sum', value: (r) => Number(r.packed_out) || 0 },
    { header: 'Dispatch', key: 'sold', align: 'right', numFmt: NUM_QTY, total: 'sum', value: (r) => Number(r.sold) || 0 },
    {
      header: ranged ? 'Closing' : 'In stock', key: 'stock', align: 'right', numFmt: NUM_QTY,
      total: 'sum', divider: true,
      headerFill: 'FF14532D',
      fillFor: (r) => (Number(r.stock) < -0.0005 ? 'FFFFD9D9' : 'FFEAF5EC'),
      value: (r) => Number(r.stock) || 0
    }
  ]

  // Three things can be taken off this screen, so the download button opens a
  // menu rather than assuming which one was wanted: what came in, what went
  // out, and the product-level flow summary this page already shows.
  const [dlOpen, setDlOpen] = useState(false)
  const [dlBusy, setDlBusy] = useState('')
  const periodLabel = ranged
    ? `${formatDate(range.from || '')} to ${formatDate(range.to || todayISO())}`
    : `as on ${formatDate(todayISO())}`
  const periodSlug = ranged ? `${range.from || 'start'}-to-${range.to || todayISO()}` : todayISO()

  async function downloadMovement(kind: 'receipt' | 'dispatch'): Promise<void> {
    setDlBusy(kind)
    try {
      const regs = await window.api.stock.registers(companyIds, ranged ? range : undefined)
      const data = kind === 'receipt' ? regs.receipts : regs.dispatches
      if (!data.length) {
        toast.error(`No ${kind}s in this period`)
        return
      }
      const name = kind === 'receipt' ? 'Receipt' : 'Dispatch'
      await exportRowsToExcel({
        filename: `${kind}-register-${periodSlug}-${nowStamp()}`,
        sheetName: `${name} register`,
        title: `${name} register`,
        subtitle:
          `${data.length} ${kind}${data.length === 1 ? '' : 's'} · quantities in MT · ${periodLabel}` +
          (kind === 'dispatch'
            ? ' · credit-note returns included as negative lines, so the total is the net dispatch'
            : ' · debit-note returns included as negative lines') +
          ` · generated ${formatDate(todayISO())}`,
        freezeCols: 2,
        totalLabel: 'TOTAL',
        columns: (() => {
          const base = [...REGISTER_COLUMNS]
          // Always, and before the party — whose book the movement belongs to
          // is read before whose goods they were.
          //
          // It used to appear only when several companies were selected,
          // which is the case where it is least needed: a sheet exported from
          // one company still leaves the desk, gets mailed on and printed,
          // and by then nothing on it says which of the two books it came
          // from. The column costs one cell per row and settles that.
          base.splice(base.findIndex((c) => c.key === 'party'), 0, COMPANY_COLUMN)
          return kind === 'receipt' ? [...base, DEDUCTIBLE_COLUMN] : base
        })(),
        rows: data
      })
      toast.success(`Exported ${data.length} ${kind} row${data.length === 1 ? '' : 's'}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setDlBusy('')
      setDlOpen(false)
    }
  }

  // The Complete Production Report: one line per batch, every product it
  // touched as a column. Built in lib/productionReportExcel so this page does
  // not carry thirty lines of column definitions it never draws.
  async function downloadProduction(): Promise<void> {
    setDlBusy('production')
    try {
      const written = await downloadProductionReport(ranged ? range : undefined, companyIds, nowStamp())
      if (!written) toast.error('No production in this period')
      else toast.success(`Exported ${written} production row${written === 1 ? '' : 's'}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setDlBusy('')
      setDlOpen(false)
    }
  }

  // The flow register: one line per product, or the same thing with each
  // product's parties opened up underneath it.
  async function downloadFlow(withParties: boolean): Promise<void> {
    setDlBusy(withParties ? 'flowparty' : 'flow')
    try {
      await exportRowsToExcel({
        filename: `${label}-stock-${withParties ? 'by-party' : 'flow'}-${periodSlug}-${nowStamp()}`,
        sheetName: `${label} stock`,
        title: `${label.charAt(0).toUpperCase()}${label.slice(1)} stock ${withParties ? 'by party' : 'flow'}`,
        subtitle:
          `${rows.length} product${rows.length === 1 ? '' : 's'} · quantities in MT · ${periodLabel}` +
          ` · generated ${formatDate(todayISO())}`,
        freezeCols: 1,
        totalLabel: 'GRAND TOTAL',
        columns: withParties
          ? [
              flowColumns[0],
              { header: 'Party', key: 'party', width: 24, value: (r: Row) => r.party || '' },
              { header: 'Flow', key: 'flow', width: 12, value: (r: Row) => r.flow || '' },
              ...flowColumns.slice(1)
            ]
          : flowColumns,
        rows: withParties ? sheetRows : rows,
        isGroup: withParties ? (r) => !!r.is_group : undefined,
        outlineDetail: withParties
      })
      toast.success(`Exported ${rows.length} product row${rows.length === 1 ? '' : 's'}`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setDlBusy('')
      setDlOpen(false)
    }
  }

  const sheetRows = rows.flatMap((r) => {
    const bd = breakdown[r.id as number]
    const split = companySplit[r.id as number] || []
    const kids: Row[] = [
      // The Combined view's two shares: ours and the MNC's.
      ...((r.parts || []) as Row[]).map((x) => ({
        party: x.party,
        flow: 'Share of the tank',
        opening: x.opening,
        received: x.received,
        produced: x.produced,
        transferred_in: x.transferred_in,
        transferred_out: x.transferred_out,
        consumed: x.consumed,
        packed_out: x.packed_out,
        sold: x.sold,
        stock: x.stock
      })),
      // Company rows first: whose books hold how much of this product.
      ...split.map((x) => ({
        party: String(x.company),
        flow: 'Company',
        opening: x.opening,
        received: x.received,
        produced: x.produced,
        transferred_in: x.transferred_in,
        transferred_out: x.transferred_out,
        consumed: x.consumed,
        packed_out: x.packed_out,
        sold: x.sold,
        stock: x.stock
      })),
      ...(bd?.receipt || []).map((x) => ({ party: x.party, flow: 'Receipt', received: x.qty })),
      ...(bd?.dispatch || []).map((x) => ({ party: x.party, flow: 'Dispatch', sold: x.qty }))
    ]
    return [{ ...r, is_group: true }, ...kids.map((k) => ({ name: r.name, ...k }))]
  })

  return (
    <div className="space-y-3">
    {/* Superseded on the website by the KPI row above the menu's tables, which
        says the same four things and names the products that closed negative
        instead of only counting them. Two strips of the same figures, one
        under the other, is worse than either. */}
    {!__WEB__ && (
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <MiniStat label="Products" value={String(rows.length)} tone="slate" />
        <MiniStat label="Total in" value={formatNum(inFlow)} tone="emerald" />
        <MiniStat label="Total out" value={formatNum(outFlow)} tone="rose" />
        <MiniStat label={negatives ? `In stock · ${negatives} negative` : 'In stock'} value={formatNum(totals.stock)} tone={negatives ? 'amber' : 'sky'} />
      </div>
    )}
    <div className={cn('flex flex-wrap items-center justify-end gap-2', __WEB__ && cn(SK_BAR, '!justify-start !gap-2.5'))}>
      {stagePicker}
      {idleCount > 0 && (
        <Button
          variant={hideIdle ? 'default' : 'outline'}
          size="sm"
          className={cn(
            'h-9 gap-1.5 text-xs',
            __WEB__ &&
              (hideIdle
                ? '!h-[38px] !gap-[7px] !rounded-[4px] !border !border-[#0B3D2E] !bg-[#0B3D2E] !px-[13px] !text-[12.5px] !font-bold !text-white hover:!bg-[#072B20]'
                : cn(SK_BTN, '!text-[#5A6B62]'))
          )}
          title={
            hideIdle
              ? `Showing only products with movement — ${idleCount} idle product${idleCount === 1 ? '' : 's'} hidden`
              : `${idleCount} product${idleCount === 1 ? '' : 's'} have no opening, no movement and no closing balance`
          }
          onClick={() => setHideIdle((v) => !v)}
        >
          {hideIdle ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {hideIdle ? `${idleCount} zero-rows hidden` : `Hide ${idleCount} zero rows`}
        </Button>
      )}
      {__WEB__ && <span className="mx-0.5 hidden h-[26px] w-px shrink-0 bg-[#DCE7DB] sm:block" />}
      {companyPicker}
      {__WEB__ && <span className="mx-0.5 hidden h-[26px] w-px shrink-0 bg-[#DCE7DB] sm:block" />}
      {/* w-28 could not hold "Custom range", so the one control that tells you
          the period is not a named FY was the one showing an ellipsis. */}
      <FyPicker from={range.from} to={range.to} onRange={(f, t) => onRange({ from: f, to: t })} className={cn('h-9 w-28 text-xs', __WEB__ && '!w-[148px]')} />
      {/* Period for the register: opening balance before it, flows within it. */}
      {!__WEB__ && <span className="text-[11px] font-semibold text-muted-foreground">From</span>}
      <div className="w-40"><DatePicker value={range.from} onChange={(v) => onRange({ ...range, from: v })} max={range.to || undefined} /></div>
      {/* A From earlier than the opening count opens at the count worked
          back (stockLevels), so say where that Opening came from. */}
      {!!openingFrom && (!range.from || range.from < openingFrom) && (
        <span
          className={cn(
            'flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-[10.5px] font-semibold text-amber-900',
            // Not a warning — nothing is wrong. It is the opening count
            // telling you where the register starts, so it takes the violet
            // the handoff reserves for exactly that.
            __WEB__ && cn(SK_NOTE, '!rounded-[4px] !border-l-[3px] !px-2.5 !py-1 !text-[11px] !font-bold !text-[#3D3179]')
          )}
          title={`The opening stock was counted on ${formatDate(openingFrom)}. A From before that shows the movements from that date, and its Opening is worked back from the count — the count less what came in and went out in between — so Closing still agrees with the count.`}
        >
          <AlertTriangle className={cn('h-3 w-3 shrink-0', __WEB__ && '!text-[#5B4BA8]')} />
          opening worked back from the {formatDate(openingFrom)} count
          <button
            type="button"
            className={cn('ml-0.5 underline underline-offset-2 hover:no-underline', __WEB__ && '!font-extrabold !text-[#5B4BA8]')}
            onClick={() => onRange({ ...range, from: openingFrom })}
          >
            set From
          </button>
        </span>
      )}
      <span className={cn('text-[11px] font-semibold text-muted-foreground', __WEB__ && '!-mx-1 !text-[11.5px] !font-semibold !text-[#8FA79B]')}>{__WEB__ ? 'to' : 'To'}</span>
      <div className="w-40"><DatePicker value={range.to} onChange={(v) => onRange({ ...range, to: v })} min={range.from || undefined} /></div>
      {ranged && (
        <Button variant="ghost" size="sm" className={cn('h-8 px-2 text-xs', __WEB__ && SK_CLEAR)} onClick={() => onRange({ from: '', to: '' })}>
          Clear
        </Button>
      )}
      {__WEB__ && (
        <HelpTip
          className="ml-auto mr-0.5 shrink-0 !text-[#8FA79B] hover:!text-[#0B3D2E] [&_svg]:!h-[17px] [&_svg]:!w-[17px]"
          text="Closing = Opening + Receipt + Produced − Consumed − Packed − Dispatch. Balances move on their own: a purchase adds raw oil, a production run consumes inputs and adds outputs, a sale reduces finished goods. A negative closing is a real shortage, never blocked at save."
        />
      )}
      <Popover open={dlOpen} onOpenChange={setDlOpen}>
        <PopoverTrigger asChild>
          <Button
            size="icon"
            className={cn(
              'h-9 w-9 bg-emerald-700 text-white shadow-sm hover:bg-emerald-800',
              __WEB__ && '!h-[38px] !w-[38px] !rounded-[4px] !bg-[#0B3D2E] hover:!bg-[#072B20]'
            )}
            title="Download a register as Excel"
            aria-label="Download a register as Excel"
          >
            <Download className="h-4 w-4" />
          </Button>
        </PopoverTrigger>
        {/* A LIST of what can be downloaded, and nothing else.
            It used to explain each sheet in two lines of prose, which made a
            four-item menu 22rem wide and taller than the filter row it hangs
            off — and the explanations were read once and then scrolled past
            forever. The four icon colours came from four different palettes
            (emerald, rose, sky, indigo) and none of them was this page's. */}
        <PopoverContent
          align="end"
          className={cn(
            'w-56 p-1',
            __WEB__ && '!w-[236px] !rounded-[4px] !border-[#D6E2D6] !p-[5px] !shadow-[0_10px_30px_rgba(11,61,46,0.13)]'
          )}
        >
          <p
            className={cn(
              'px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground',
              __WEB__ && '!px-[7px] !pb-[5px] !text-[9.5px] !font-extrabold !tracking-[0.1em] !text-[#7C9188]'
            )}
          >
            {periodLabel}
          </p>
          {([
            { key: 'receipt', icon: TrendingUp, label: 'Receipt register', run: () => downloadMovement('receipt') },
            { key: 'dispatch', icon: TrendingDown, label: 'Dispatch register', run: () => downloadMovement('dispatch') },
            { key: 'flow', icon: Layers, label: 'Stock flow', run: () => downloadFlow(false) },
            { key: 'flowparty', icon: Building2, label: 'Stock flow, by party', run: () => downloadFlow(true) },
            // The production report is a report on the same period as the four
            // above it, so it belongs on the same menu rather than behind a
            // view of its own. Thirty-six columns is a spreadsheet's job.
            { key: 'production', icon: Factory, label: 'Production report', run: () => downloadProduction() }
          ] as const).map((o) => (
            <button
              key={o.key}
              type="button"
              disabled={!!dlBusy}
              onClick={() => void o.run()}
              className={cn(
                'flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-[7px] text-left text-[13px] font-semibold hover:bg-accent disabled:cursor-wait disabled:opacity-60',
                __WEB__ &&
                  '!gap-[9px] !rounded-[3px] !px-[7px] !py-[7px] !text-[12.5px] !font-bold !text-[#0A1F17] hover:!bg-[#EAF0E9]'
              )}
            >
              {/* One ink for every row — this page's forest green — so the
                  menu reads as part of the register it sits on rather than as
                  four unrelated buttons. */}
              <o.icon className={cn('h-4 w-4 shrink-0 text-emerald-700', __WEB__ && '!h-[15px] !w-[15px] !text-[#0B3D2E]')} />
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {dlBusy === o.key && <Loader2 className={cn('h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground', __WEB__ && '!text-[#0B3D2E]')} />}
            </button>
          ))}
        </PopoverContent>
      </Popover>
    </div>
    {rows.length === 0 ? (
      <div className={cn('rounded-xl border bg-card py-10 text-center text-muted-foreground shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6E2D6] !shadow-none')}>
        {hideIdle && allRows.length ? 'Every product here is at zero for this period.' : 'Nothing here yet.'}
      </div>
    ) : __WEB__ ? (
      /* ONE table, not one per category.
         A card per category gave every section its own header band and its own
         total, so a register of three categories repeated the column names
         three times and ended in four totals. The reader's question — how does
         this product compare with that one — was being asked across four
         separate grids.
         So: one head, one grand total, and the categories become rows inside
         the body that fold. A folded section still states its own totals, so
         collapsing it loses the detail and not the arithmetic. */
      (() => {
        const cols = STOCK_TABLE_COLS(ranged)
        const dash = <span className="text-[#C3D2C6]">—</span>
        const fig = (v: number, fg: string): React.JSX.Element =>
          Math.abs(v) > 1e-9 ? <span style={{ color: fg }}>{formatNum(v)}</span> : dash
        const IN_FG = '#0B6B45'
        const OUT_FG = '#8C2F26'
        return (
          <div className="overflow-hidden rounded-[4px] border border-[#D6E2D6]">
            {/* The wrapper is the scroll container, and a sticky <thead>
                sticks to whichever container scrolls. Without a max-height
                here that container is the PAGE, so the column names peeled off
                the card and rode up over the Stock title and the company
                picker. Bounded, the head stays inside its own card — the same
                arrangement the Packed SKU register already uses. */}
            <Table
              wrapperClassName="max-h-[calc(100vh-330px)]"
              className="doc-ref min-w-[820px] text-[12px] [&_td]:border-l [&_td]:border-l-[#DCE7DB] [&_td]:px-[9px] [&_td]:py-[5px] [&_td:first-child]:border-l-0 [&_th]:h-11 [&_th]:px-[9px]"
            >
              <TableHeader className="sticky top-0 z-10">
                <TableRow className="!border-b-0 !bg-[#072B20] hover:!bg-[#072B20] [&>th]:!h-[30px] [&>th]:!p-0 [&>th]:!text-[11px] [&>th]:!font-extrabold [&>th]:!uppercase [&>th]:!tracking-[.1em] [&>th]:!text-[#8FBFA8]">
                  <TableHead />
                  {ranged && (
                    <TableHead colSpan={2} className={cn('!text-center', SK_RULE, SK_OPEN)}>
                      Open
                    </TableHead>
                  )}
                  <TableHead colSpan={3} className={cn('!text-center !text-[#9FE3BF]', SK_RULE, SK_IN)}>In</TableHead>
                  <TableHead colSpan={3} className={cn('!text-center !text-[#F0AFAA]', SK_RULE, SK_OUT)}>Out</TableHead>
                  <TableHead className={cn('!text-center !text-[#C7F03F]', SK_RULE, SK_CLOSE)}>Close</TableHead>
                  <TableHead className={SK_RULE} />
                </TableRow>
                <TableRow className="!border-b-0 !bg-[#0B3D2E] hover:!bg-[#0B3D2E]">
                  {cols.map((h) => (
                    <TableHead
                      key={h.l}
                      className={cn(
                        '!bg-transparent !text-[11px] !font-extrabold !uppercase !tracking-[.07em] !text-[#8FBFA8]',
                        h.r && 'text-right',
                        h.wash,
                        h.fg,
                        !h.r && '!text-white'
                      )}
                    >
                      {h.l}
                    </TableHead>
                  ))}
                  <TableHead className={cn('!w-[64px] !bg-transparent !text-center !text-[11px] !font-extrabold !uppercase !tracking-[.07em] !text-white', SK_RULE)}>
                    Action
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((grp) => {
                  const gSum = (k: string): number => grp.rows.reduce((t, r) => t + (Number(r[k]) || 0), 0)
                  const gStock = gSum('stock')
                  const open = !shut[grp.label]
                  return (
                    <Fragment key={grp.label}>
                      <TableRow
                        onClick={() => setShut((prev) => ({ ...prev, [grp.label]: !!open }))}
                        className="cursor-pointer !border-y !border-y-[#DCE7DB] !bg-[#EFF5EC] hover:!bg-[#E8F1E4]"
                      >
                        <TableCell className="!py-[7px]">
                          <span className="flex items-center gap-2">
                            <ChevronRight
                              className={cn('h-4 w-4 shrink-0 text-[#5A6B62] transition-transform', open && 'rotate-90')}
                            />
                            <span className="text-[11px] font-extrabold uppercase tracking-[.11em] text-[#0A1F17]">
                              {titleCase(grp.label)}
                            </span>
                            <span className="text-[10.5px] font-bold text-[#5A6B62]">· {grp.rows.length}</span>
                          </span>
                        </TableCell>
                        {ranged && <TableCell className={cn('text-right font-bold', SK_BRULE)}>{fig(gSum('opening'), '#33473E')}</TableCell>}
                        {ranged && <TableCell className="text-right font-bold">{fig(gSum('opening_adj'), '#7C9188')}</TableCell>}
                        <TableCell className={cn('text-right font-bold', SK_BRULE)}>{fig(gSum('received'), IN_FG)}</TableCell>
                        <TableCell className="text-right font-bold">{fig(gSum('produced'), IN_FG)}</TableCell>
                        <TableCell className="text-right font-bold">{fig(gSum('recirculated'), IN_FG)}</TableCell>
                        <TableCell className={cn('text-right font-bold', SK_BRULE)}>{fig(gSum('consumed'), OUT_FG)}</TableCell>
                        <TableCell className="text-right font-bold">{fig(gSum('packed_out'), OUT_FG)}</TableCell>
                        <TableCell className="text-right font-bold">{fig(gSum('sold'), OUT_FG)}</TableCell>
                        <TableCell
                          className={cn(
                            'text-right !text-[13px] font-bold !tracking-[-0.02em] !bg-[#EAF2E6]',
                            SK_BRULE,
                            gStock < -1e-9 ? '!text-[#B3261E]' : '!text-[#0A1F17]'
                          )}
                        >
                          {formatNum(gStock)}
                        </TableCell>
                        <TableCell className={SK_BRULE} />
                      </TableRow>
                      {open &&
                        grp.rows.map((r) => {
                          const closing = Number(r.stock) || 0
                          const neg = closing < -1e-9
                          // How much of everything that came in is still here.
                          // A bar rather than a second figure: the question it
                          // answers — is this tank nearly empty — is a shape.
                          const inflow =
                            (Number(r.opening) || 0) + (Number(r.opening_adj) || 0) +
                            (Number(r.received) || 0) + (Number(r.produced) || 0)
                          const pct = inflow > 0 ? Math.max(0, Math.min(100, (closing / inflow) * 100)) : 0
                          const mark = neg ? '#B3261E' : pct < 12 && inflow > 0 ? '#C2700A' : 'transparent'
                          return (
                            <Fragment key={r.id as number}>
                            <TableRow data-book-row={Number(r.id)} className="!border-b-[#DCE7DB] !bg-transparent">
                              <TableCell
                                className="!py-[5px]"
                                style={mark === 'transparent' ? undefined : { boxShadow: `inset 3px 0 0 ${mark}` }}
                              >
                                {/* THE NAME IS THE WAY BACK TO WHERE THE ROW
                                    STARTED. Every question this register raises
                                    — why is this negative, where did the
                                    opening come from — is answered on the
                                    Opening Stock sheet, and finding the product
                                    there by hand is the tedious part. */}
                                <span className="flex items-center gap-1.5">
                                  {onOpenProduct ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenProduct(Number(r.id))}
                                      title={`Open ${String(r.name)} on the Opening Stock sheet`}
                                      className="truncate text-left text-[12.5px] font-bold tracking-[-0.01em] text-[#0A1F17] underline decoration-[#C3D2C6] decoration-dotted underline-offset-[3px] transition-colors hover:text-[#0B6B45] hover:decoration-[#0B6B45]"
                                    >
                                      {r.name}
                                    </button>
                                  ) : (
                                    <span className="text-[12.5px] font-bold tracking-[-0.01em] text-[#0A1F17]">{r.name}</span>
                                  )}
                                  {neg && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#B3261E]" />}
                                </span>
                              </TableCell>
                              {ranged && (
                                <TableCell className={cn('text-right', SK_NUM, SK_BRULE, SK_BOPEN)}>
                                  {/* Opening is two different things added
                                      together — Raw + PP as counted on the
                                      opening morning, and everything that
                                      moved between then and the From date —
                                      and the row could not say which. The
                                      adjustment struck on the same count is
                                      its own column now, not folded in here. */}
                                  {Math.abs(Number(r.opening) || 0) > 1e-9 || String(r.opening_note || '').trim() ? (
                                    <OpeningHover row={r} periodLabel={periodLabel} openingFrom={openingFrom} />
                                  ) : (
                                    dash
                                  )}
                                </TableCell>
                              )}
                              {ranged && (
                                <TableCell className={cn('text-right', SK_NUM, SK_BOPEN, '!text-[#7C9188]')}>
                                  {/* WHY THE ADJUSTMENT HAPPENED.
                                      Three unlike things land in this column
                                      and the cell shows their sum — which
                                      cannot be checked, and does not say which
                                      of the three a reader is looking at. Each
                                      is named in two or three words, with its
                                      own figure, so the sum can be read back
                                      to what caused it. */}
                                  <AdjustmentCell row={r} />
                                </TableCell>
                              )}
                              <PartyCell
                                uom={String(r.uom || 'MT')}
                                value={Number(r.received)}
                                parties={breakdown[r.id as number]?.receipt || []}
                                wash={cn(SK_NUM, SK_BRULE, SK_BIN)}
                              />
                              <PartyCell
                                uom={String(r.uom || 'MT')}
                                value={Number(r.produced)}
                                parties={breakdown[r.id as number]?.produced || []}
                                wash={cn(SK_NUM, SK_BIN)}
                                caption="Produced by"
                              />
                              {/* RECIRCULATED — one figure, like every other
                                  column.
                                  It was written +N −N to say that the tonnage
                                  cancels. It does cancel, but two numbers in a
                                  column of one is not how a register states a
                                  quantity, and the closing balance never read
                                  this column anyway. The figure stands on its
                                  own and the hover says what it is: which day,
                                  on which plant, and that it moved no stock. */}
                              <PartyCell
                                uom={String(r.uom || 'MT')}
                                value={Number(r.recirculated)}
                                // Day and plant, in the app's own date format —
                                // the server sends them apart so the label is
                                // built where dates are formatted.
                                parties={(breakdown[r.id as number]?.recirculated || []).map((x) => ({
                                  ...x,
                                  party: [
                                    formatDate(String(x.date || '')),
                                    String(x.plant || ''),
                                    String(x.recipe || '')
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')
                                }))}
                                tone="text-sky-800"
                                wash={cn(SK_NUM, SK_BIN, '!text-[#1B4E82]')}
                                caption="Recirculated"
                                note="Recirculation entry effect not taken into account"
                              />
                              <PartyCell
                                uom={String(r.uom || 'MT')}
                                value={Number(r.consumed)}
                                parties={breakdown[r.id as number]?.consumed || []}
                                tone="text-rose-700"
                                wash={cn(SK_NUM, SK_BRULE, SK_BOUT)}
                                caption="Consumed by"
                              />
                              <PartyCell
                                uom={String(r.uom || 'MT')}
                                value={Number(r.packed_out)}
                                parties={breakdown[r.id as number]?.packed || []}
                                tone="text-rose-700"
                                wash={cn(SK_NUM, SK_BOUT)}
                                caption="Packed into"
                              />
                              <PartyCell
                                uom={String(r.uom || 'MT')}
                                value={Number(r.sold)}
                                parties={breakdown[r.id as number]?.dispatch || []}
                                tone="text-rose-700"
                                wash={cn(SK_NUM, SK_BOUT)}
                              />
                              <TableCell
                                className={cn('!py-[5px]', SK_BRULE)}
                                style={{ background: neg ? '#FDF3F2' : '#F7FBF4' }}
                              >
                                <span
                                  className="block text-right text-[13.5px] font-bold tracking-[-0.02em]"
                                  style={{ color: neg ? '#B3261E' : '#0A1F17' }}
                                >
                                  {/* The row's own sum, so the one figure
                                      everybody reads can be checked without
                                      adding six cells across by eye. */}
                                  <CellWithWorkings
                                    value={formatNum(closing)}
                                    title={neg ? 'How this closed below nil' : 'How this closing was reached'}
                                    lines={[
                                      ...(ranged ? [{ left: 'Opening', right: formatNum(r.opening) }] : []),
                                      { left: 'Receipt', right: `+ ${formatNum(r.received)}` },
                                      { left: 'Produced', right: `+ ${formatNum(r.produced)}` },
                                      { left: 'Consumed', right: `− ${formatNum(r.consumed)}` },
                                      { left: 'Packed', right: `− ${formatNum(r.packed_out)}` },
                                      { left: 'Dispatch', right: `− ${formatNum(r.sold)}` },
                                      ...(Math.abs(Number(r.manual_adj) || 0) > 1e-9
                                        ? [{ left: 'Adjusted by hand', right: `${Number(r.manual_adj) > 0 ? '+' : '−'} ${formatNum(Math.abs(Number(r.manual_adj)))}` }]
                                        : [])
                                    ]}
                                    footer={
                                      neg
                                        ? `= ${formatNum(closing)} — more has gone out than ever came in, so the register is carrying a balance the mill never had`
                                        : `= ${formatNum(closing)} MT`
                                    }
                                  />
                                </span>
                              </TableCell>
                              <TableCell className={cn('!py-[4px] text-center', SK_BRULE)}>
                                <span className="inline-flex justify-center">
                                  <RowActions
                                    label={`Actions for ${String(r.name)}`}
                                    actions={[
                                      { label: 'Adjust stock', icon: SlidersHorizontal, onClick: () => setAdjusting(r) },
                                      { label: 'Stock mapping', icon: Layers, onClick: () => setMapping(r) }
                                    ]}
                                  />
                                </span>
                              </TableCell>
                            </TableRow>
                            <ShareRows row={r} ranged={ranged} breakdown={breakdown[r.id as number]} openDate={range.from || openingFrom} />
                            </Fragment>
                          )
                        })}
                    </Fragment>
                  )
                })}
                <TableRow className="!border-0 !bg-[#0B3D2E] hover:!bg-[#0B3D2E]">
                  <TableCell className="!text-[11.5px] !font-extrabold !uppercase !tracking-[.09em] !text-white">
                    Grand total <span className="font-bold text-[#8FBFA8]">· {rows.length} {rows.length === 1 ? 'product' : 'products'}</span>
                  </TableCell>
                  {ranged && <TableCell className={cn('text-right font-bold !text-[#C3D2C6]', SK_RULE)}>{formatNum(totals.opening)}</TableCell>}
                  {ranged && <TableCell className="text-right font-bold !text-[#8FA79B]">{totals.opening_adj ? formatNum(totals.opening_adj) : '—'}</TableCell>}
                  <TableCell className={cn('text-right font-bold !text-[#9FE3BF]', SK_RULE)}>{formatNum(totals.received)}</TableCell>
                  <TableCell className="text-right font-bold !text-[#9FE3BF]">{formatNum(totals.produced)}</TableCell>
                  <TableCell className="text-right font-bold !text-[#9FE3BF]">{formatNum(totals.recirculated)}</TableCell>
                  <TableCell className={cn('text-right font-bold !text-[#F0AFAA]', SK_RULE)}>{formatNum(totals.consumed)}</TableCell>
                  <TableCell className="text-right font-bold !text-[#F0AFAA]">{formatNum(totals.packed_out)}</TableCell>
                  <TableCell className="text-right font-bold !text-[#F0AFAA]">{formatNum(totals.sold)}</TableCell>
                  <TableCell className={cn('text-right !text-[14px] font-bold !tracking-[-0.02em] !text-[#C7F03F]', SK_RULE, SK_CLOSE)}>
                    {formatNum(totals.stock)}
                  </TableCell>
                  <TableCell className={SK_RULE} />
                </TableRow>
              </TableBody>
            </Table>
            <StockAdjustDrawer product={adjusting ? tankRow(allRows.find((x) => Number(x.id) === Number(adjusting.id)) ?? adjusting) : null} companyIds={companyIds} openingFrom={openingFrom} onClose={() => setAdjusting(null)} />
            <StockFifoMap product={mapping ? tankRow(allRows.find((x) => Number(x.id) === Number(mapping.id)) ?? mapping) : null} range={range} companyIds={companyIds} onClose={() => setMapping(null)} />
          </div>
        )
      })()
    ) : (
      <div className="space-y-3">
        {groups.map((grp) => {
          const gSum = (k: string): number => grp.rows.reduce((s, r) => s + (Number(r[k]) || 0), 0)
          const gStock = gSum('stock')
          return (
            <div key={grp.label} className={cn('overflow-hidden rounded-xl border bg-card shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6E2D6] !shadow-none')}>
              <div
                className={cn(
                  'flex items-center justify-between bg-[#1a2c56] px-3.5 py-2',
                  __WEB__ && '!bg-[#0B3D2E]'
                )}
              >
                <span className={cn('text-[12px] font-bold uppercase tracking-wide text-white', __WEB__ && '!text-[13px] !font-extrabold !tracking-[.09em]')}>{titleCase(grp.label)}</span>
                <span className={cn('text-[11px] font-medium text-white/70', __WEB__ && '!text-[11.5px] !font-semibold !text-[#8FBFA8]')}>{grp.rows.length} product{grp.rows.length === 1 ? '' : 's'}</span>
              </div>
              <Table
                className={cn(
                  'ruled-slate min-w-[820px] text-[12px] [&_td]:px-3 [&_td]:py-1.5 [&_th]:h-9 [&_th]:px-3',
                  __WEB__ && 'doc-ref'
                )}
              >
                <TableHeader>
                  {/* A band naming what the column sets below mean, so Receipt
                      and Produced read as one idea and Consumed / Packed /
                      Dispatch as another — without renaming or merging any
                      column. */}
                  {__WEB__ && (
                    <TableRow className="!border-b-0 !bg-[#072B20] hover:!bg-[#072B20] [&>th]:!h-[30px] [&>th]:!p-0 [&>th]:!text-[11px] [&>th]:!font-extrabold [&>th]:!uppercase [&>th]:!tracking-[.1em] [&>th]:!text-[#8FBFA8]">
                      <TableHead />
                      {ranged && (
                        <TableHead colSpan={2} className={cn('!text-center', SK_RULE, SK_OPEN)}>
                          Open
                        </TableHead>
                      )}
                      <TableHead colSpan={3} className={cn('!text-center !text-[#9FE3BF]', SK_RULE, SK_IN)}>In</TableHead>
                      <TableHead colSpan={3} className={cn('!text-center !text-[#F0AFAA]', SK_RULE, SK_OUT)}>Out</TableHead>
                      <TableHead className={cn('!text-center !text-[#C7F03F]', SK_RULE, SK_CLOSE)}>Close</TableHead>
                    </TableRow>
                  )}
                  <TableRow className={cn(__WEB__ && '!border-b-0 !bg-[#0B3D2E] hover:!bg-[#0B3D2E]')}>
                    {STOCK_TABLE_COLS(ranged).map((h) => (
                      <TableHead
                        key={h.l}
                        className={cn(
                          'bg-slate-100 text-[10px] font-semibold uppercase tracking-wide',
                          h.tone || 'text-slate-700',
                          h.r && 'text-right',
                          __WEB__ &&
                            '!bg-transparent !text-[12px] !font-extrabold !tracking-[.05em] !text-[#8FBFA8]',
                          __WEB__ && h.wash,
                          __WEB__ && h.fg,
                          __WEB__ && !h.r && '!text-white'
                        )}
                      >
                        {h.l}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {grp.rows.map((r, i) => (
                    /* The zebra goes on the website: striping rows ACROSS the
                       column washes cross-hatches the grid and both readings
                       get harder. The washes do the work the stripes were
                       doing, and they run the way the meaning does. */
                    <Fragment key={r.id as number}>
                    <TableRow
                      className={cn(
                        'border-b',
                        i % 2 === 1 && 'bg-muted/30',
                        // No hover tint here: a cell background paints over its row's, so
                        // with the column washes on, a row hover would light up the
                        // product name and nothing else. The washes are the guide.
                        __WEB__ && '!border-b-[#DCE7DB] !bg-transparent'
                      )}
                    >
                      <TableCell className={cn('font-medium', __WEB__ && '!text-[12.5px] !font-bold !tracking-[-0.01em] !text-[#0A1F17]')}>{r.name}</TableCell>
                      {ranged && (
                        <TableCell className={cn('text-right tabular-nums text-slate-700', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BOPEN))}>
                          {Number(r.opening) ? formatNum(r.opening) : '—'}
                        </TableCell>
                      )}
                      {ranged && (
                        <TableCell
                          title="Part of the Opening beside it — the correction struck on the count, not a movement of its own"
                          className={cn('text-right tabular-nums text-slate-500', __WEB__ && cn(SK_NUM, SK_BOPEN, '!text-[#7C9188]'))}
                        >
                          <AdjustmentCell row={r} />
                        </TableCell>
                      )}
                      <PartyCell uom={String(r.uom || 'MT')} value={Number(r.received)} parties={breakdown[r.id as number]?.receipt || []} wash={__WEB__ ? cn(SK_NUM, SK_BRULE, SK_BIN) : undefined} />
                      <TableCell className={cn('text-right tabular-nums text-emerald-700', __WEB__ && cn(SK_NUM, SK_BIN))}>
                        {Number(r.produced) ? formatNum(r.produced) : '—'}
                      </TableCell>
                      {/* Oil run back through the plant to keep it turning
                          while the mill was idle. It never moves the closing
                          balance — the same oil went in and came out — but it
                          did happen, and a register that shows nothing at all
                          cannot answer "what was the plant doing that week".
                          Written as the +N −N it is, so the column cannot be
                          mistaken for tonnage that went anywhere. */}
                      <TableCell
                        className={cn('text-right tabular-nums text-sky-800', __WEB__ && cn(SK_NUM, SK_BIN, '!text-[#1B4E82]'))}
                        title={
                          Number(r.recirculated) > 0
                            ? 'Recirculated — put through the plant and taken off again. No stock moved.'
                            : undefined
                        }
                      >
                        {Number(r.recirculated) > 0 ? (
                          <span className="whitespace-nowrap">
                            +{formatNum(r.recirculated)} −{formatNum(r.recirculated)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className={cn('text-right tabular-nums text-rose-700', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BOUT))}>{Number(r.consumed) ? formatNum(r.consumed) : '—'}</TableCell>
                      {/* Oil drawn out of the tank to be packed into SKUs. It is
                          the answer to "the DALDA left but nobody sold it" —
                          without the column the tonnage simply vanishes, and
                          without the hover you cannot see which SKUs took it. */}
                      <PartyCell
                        uom={String(r.uom || 'MT')}
                        value={Number(r.packed_out)}
                        parties={breakdown[r.id as number]?.packed || []}
                        tone="text-rose-700"
                        wash={__WEB__ ? cn(SK_NUM, SK_BOUT) : undefined}
                        caption="Packed into"
                      />
                      <PartyCell uom={String(r.uom || 'MT')} value={Number(r.sold)} parties={breakdown[r.id as number]?.dispatch || []} tone="text-rose-700" wash={__WEB__ ? cn(SK_NUM, SK_BOUT) : undefined} />
                      <TableCell
                        className={cn(
                          'text-right font-bold tabular-nums',
                          Number(r.stock) < -1e-9 ? 'text-red-600' : 'text-sky-900',
                          __WEB__ &&
                            cn(
                              'doc-ref !text-[13.5px] !font-bold !tracking-[-0.02em]',
                              SK_BRULE,
                              SK_BCLOSE,
                              Number(r.stock) < -1e-9 ? '!text-[#B3261E]' : '!text-[#0A1F17]'
                            )
                        )}
                      >
                        {formatNum(r.stock)}
                      </TableCell>
                    </TableRow>
                    <ShareRows row={r} ranged={ranged} breakdown={breakdown[r.id as number]} openDate={range.from || openingFrom} />
                    </Fragment>
                  ))}
                  {/* The section's own total, in the pale sage the handoff
                      gives a summary row — one step darker than the body so it
                      closes the block without competing with the grand total
                      below. */}
                  <TableRow className={cn('border-t-2 border-teal-500 bg-teal-50 hover:bg-teal-50', __WEB__ && '!border-t !border-t-[#DCE7DB] !bg-[#EFF5EC] hover:!bg-[#EFF5EC]')}>
                    <TableCell className={cn('text-[11px] font-bold uppercase tracking-wide text-teal-900', __WEB__ && '!text-[11px] !font-extrabold !tracking-[.11em] !text-[#0A1F17]')}>
                      {titleCase(grp.label)} total
                    </TableCell>
                    {ranged && <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, SK_BRULE, '!font-bold !text-[#33473E]'))}>{formatNum(gSum('opening'))}</TableCell>}
                    {ranged && <TableCell className={cn('text-right font-bold tabular-nums text-slate-500', __WEB__ && cn(SK_NUM, '!font-bold !text-[#7C9188]'))}>{gSum('opening_adj') ? formatNum(gSum('opening_adj')) : '—'}</TableCell>}
                    <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, SK_BRULE, '!font-bold !text-[#0B6B45]'))}>{formatNum(gSum('received'))}</TableCell>
                    <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#0B6B45]'))}>{formatNum(gSum('produced'))}</TableCell>
                    <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#1B4E82]'))}>{formatNum(gSum('recirculated'))}</TableCell>
                    <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, SK_BRULE, '!font-bold !text-[#8C2F26]'))}>{formatNum(gSum('consumed'))}</TableCell>
                    <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#8C2F26]'))}>{formatNum(gSum('packed_out'))}</TableCell>
                    <TableCell className={cn('text-right font-bold tabular-nums text-teal-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#8C2F26]'))}>{formatNum(gSum('sold'))}</TableCell>
                    <TableCell className={cn('text-right font-bold tabular-nums', gStock < -1e-9 ? 'text-red-600' : 'text-teal-900', __WEB__ && cn('doc-ref !text-[13px] !font-bold !tracking-[-0.02em]', SK_BRULE, '!bg-[#EAF2E6]', gStock < -1e-9 ? '!text-[#B3261E]' : '!text-[#0A1F17]'))}>{formatNum(gStock)}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )
        })}
        {groups.length > 1 && (
          <div className={cn('overflow-hidden rounded-xl border-2 border-amber-500 bg-amber-100 shadow-sm', __WEB__ && '!rounded-[4px] !border !border-[#0B3D2E] !bg-[#0B3D2E] !shadow-none')}>
            <Table className="ruled-slate min-w-[820px] text-[12px] [&_td]:px-3 [&_td]:py-2 [&_th]:h-9 [&_th]:px-3">
              <TableBody>
                <TableRow className={cn('bg-amber-100 hover:bg-amber-100', __WEB__ && '!border-0 !bg-[#0B3D2E] hover:!bg-[#0B3D2E]')}>
                  <TableCell className={cn('text-[11px] font-bold uppercase tracking-wide text-amber-900', __WEB__ && '!text-[11.5px] !font-extrabold !tracking-[.09em] !text-white')}>
                    Grand total across every category
                  </TableCell>
                  {ranged && <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#C3D2C6]'))}>{formatNum(totals.opening)}</TableCell>}
                  {ranged && <TableCell className={cn('text-right font-bold tabular-nums text-slate-500', __WEB__ && cn(SK_NUM, '!font-bold', '!text-[#8FA79B]'))}>{totals.opening_adj ? formatNum(totals.opening_adj) : '—'}</TableCell>}
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#9FE3BF]'))}>{formatNum(totals.received)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#9FE3BF]'))}>{formatNum(totals.produced)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, '!font-bold', '!text-[#9FE3BF]'))}>{formatNum(totals.recirculated)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#F0AFAA]'))}>{formatNum(totals.consumed)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#F0AFAA]'))}>{formatNum(totals.packed_out)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#F0AFAA]'))}>{formatNum(totals.sold)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn('doc-ref !text-[14px] !font-bold !tracking-[-0.02em]', SK_RULE, SK_CLOSE, '!text-[#C7F03F]'))}>{formatNum(totals.stock)}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    )}
    </div>
  )
}

// Column banding for the register, from the handoff. Eight columns of figures
// give the eye nothing to hold on to, so they are grouped into the four
// readings the row actually contains — what it opened at, what came in, what
// went out, what it closed at — with a lime hairline opening each group and a
// wash behind it. The closing pair takes the lime, because it is the answer
// the row exists to give.
// The register head, shared by every table on the page. Forest with a lime
// hairline between column groups; the two opening sheets take the violet
// instead, because they are the one surface that is not a register.
const SK_HEAD =
  '!bg-[#0B3D2E] hover:!bg-[#0B3D2E] [&_th]:!h-11 [&_th]:!text-[9.5px] [&_th]:!font-extrabold [&_th]:!uppercase [&_th]:!tracking-[.11em] [&_th]:!text-[#8FBFA8]'

// The filter strip from the handoff: a white band under the menu, its controls
// all 38px on a 4px corner in the sage outline. Applied as one descendant rule
// rather than at each call site, because a strip is built from six different
// components — a Select, two DatePickers, a Switch, an Input, a Popover
// trigger — and the one thing that must be true of them is that they line up.
// Dates go mono, so a column of them reads as a column.
const SK_BAR =
  '!rounded-[4px] !border !border-[#D6E2D6] !bg-white !px-3 !py-2.5 ' +
  // A filter strip is read as one object, so its controls share one outline
  // weight and one corner. Hover lifts the border rather than the fill: a
  // filling control on a white strip reads as selected, which none of these
  // are until you open them.
  '[&_[data-slot=select-trigger]]:hover:!border-[#8FA79B] [&_[data-slot=date-picker]]:hover:!border-[#8FA79B] [&_[data-slot=select-trigger]]:!shadow-none ' +
  "[&_[data-slot=select-trigger]]:!h-[38px] [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:!bg-white [&_[data-slot=select-trigger]]:!text-[12.5px] [&_[data-slot=select-trigger]]:!font-bold [&_[data-slot=select-trigger]]:!text-[#0A1F17] " +
  // A DatePicker is a Popover trigger, not an <input> — it renders a Button
  // carrying data-slot="date-picker". Reaching it by that slot rather than by
  // element is the difference between the dates going mono and the SEARCH box
  // going mono while the dates keep the app's default height.
  "[&_[data-slot=date-picker]]:!h-[38px] [&_[data-slot=date-picker]]:!rounded-[4px] [&_[data-slot=date-picker]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:!bg-white [&_[data-slot=date-picker]]:!text-[12.5px] [&_[data-slot=date-picker]]:!font-medium [&_[data-slot=date-picker]]:!text-[#0A1F17] " +
  '[&_input]:!h-[38px] [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:!bg-white [&_input]:!text-[12.5px] [&_input]:!font-medium [&_input]:!text-[#0A1F17]'

// The segmented control — Register/Opening, Day wise/Range/All time. A tray in
// the pale sage with the live segment lifted out of it in forest, rather than
// the app's blue pill: on this page the forest is what "selected" looks like.
const SK_SEG = '!gap-[3px] !rounded-[4px] !border !border-[#DCE7DB] !bg-[#EAF0E9] !p-[3px]'
const SK_SEG_ON = '!rounded-[2px] !bg-[#0B3D2E] !px-3 !text-[12px] !font-extrabold !text-white'
const SK_SEG_OFF =
  '!rounded-[2px] !bg-transparent !px-3 !text-[12px] !font-bold !text-[#5A6B62] hover:!bg-white/70 hover:!text-[#0A1F17]'
const SK_SEG_ITEM = '!h-[30px] !py-0 !leading-none !transition-colors'

// Radix drives the tab strip off data-state rather than a ternary, so the live
// segment has to be described the same way — same tray, same lift, one styling
// vocabulary for both kinds of picker on the page.
const SK_TAB =
  '!h-[30px] !rounded-[2px] !px-3 !py-0 !text-[12px] !font-bold !leading-none !text-[#5A6B62] !shadow-none data-[state=active]:!bg-[#0B3D2E] data-[state=active]:!font-extrabold data-[state=active]:!text-white'

// CLEAR is a link, not a button: it undoes a filter rather than doing
// anything, and giving it a border would put it on a level with the controls
// it cancels.
const SK_CLEAR =
  '!h-[38px] !px-2.5 !text-[11.5px] !font-extrabold !tracking-[.05em] !text-[#0B6B45] hover:!bg-[#EAF0E9] hover:!text-[#0B3D2E]'

// A control that carries an action rather than a filter: the outlined button
// from the handoff, and its lime primary.
const SK_BTN =
  '!h-[38px] !gap-[7px] !rounded-[4px] !border !border-[#C3D2C6] !bg-white !px-[13px] !text-[12.5px] !font-bold !text-[#0A1F17] hover:!bg-[#F7FAF6]'
const SK_BTN_GO =
  '!h-[38px] !gap-1.5 !rounded-[4px] !border-0 !bg-[#C7F03F] !px-[15px] !text-[12.5px] !font-extrabold !text-[#0B3D2E] hover:!bg-[#B9E52C]'

// The violet notice, from the handoff. Reserved for things the opening count
// is telling you — it is the one surface on the page that is not a register,
// and it says so in its own colour rather than borrowing the warning amber.
const SK_NOTE =
  '!rounded-[4px] !border !border-[#D6CEF5] !border-l-4 !border-l-[#5B4BA8] !bg-[#EDE9FB] !px-3.5 !py-[11px]'

// An entry form, as opposed to a filter strip. Same vocabulary, one size up:
// the handoff draws form fields at 42px against the strip's 38px, because
// typing a quantity into something is a heavier act than narrowing a list.
const SK_FORM =
  "[&_[data-slot=select-trigger]]:!h-[42px] [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:!bg-white [&_[data-slot=select-trigger]]:!text-[12.5px] [&_[data-slot=select-trigger]]:!font-semibold [&_[data-slot=select-trigger]]:!text-[#0A1F17] " +
  '[&_input]:!h-[42px] [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:!bg-white [&_input]:!text-[12.5px] [&_input]:!font-semibold [&_input]:!text-[#0A1F17] ' +
  '[&_label]:!text-[10px] [&_label]:!font-extrabold [&_label]:!uppercase [&_label]:!tracking-[.13em] [&_label]:!text-[#5A6B62]'

// The same four groups again, carried down into the body. The head alone was
// only half the idea: below it the eye still met eight identical white columns
// and had to count across to know whether a figure was something coming in or
// going out. So each group gets the palest wash of its own meaning — barely a
// tint, enough to read as a block — and the hairline continues in the body's
// lighter grey rather than the head's lime.
const SK_BRULE = '!border-l !border-l-[#C3D2C6]'
const SK_BOPEN = '!bg-[#FCFDFB] !text-[#33473E]'
const SK_BIN = '!bg-[#F5FBF7] !text-[#0B6B45]'
const SK_BOUT = '!bg-[#FDF8F7] !text-[#8C2F26]'
const SK_BCLOSE = '!bg-[#F2F7EE]'
// Consignment and the opening sheets are the two surfaces on this page that
// are not the mill's own register — someone else's oil, and the day before the
// books start — so their bodies wash violet where a register washes green.
const SK_VOPEN = '!bg-[#FBFAFE] !text-[#33473E]'
const SK_VIN = '!bg-[#F5FBF7] !text-[#0B6B45]'
const SK_VOUT = '!bg-[#FDF8F7] !text-[#8C2F26]'
const SK_VCLOSE = '!bg-[#F4F1FD]'
const SK_VRULE = '!border-l !border-l-[#D6CEF5]'
// Figures take doc-ref, not a second typeface. The handoff sets its numbers
// in IBM Plex Mono; the app is set in Inter and stays that way, and doc-ref
// already gets what the mono was wanted for — tabular figures on a fixed
// pitch, a slashed zero, a little tracking — out of the font we have.
// 14px, not 12.5. This register's whole job is the four counts across a row,
// and they were set smaller than the SKU name beside them — the label read
// louder than the figure it labels.
const SK_NUM = 'doc-ref !text-[14px] !font-bold'

const SK_RULE = '!border-l !border-l-[#C7F03F]/[.18]'
const SK_OPEN = '!bg-white/[0.03]'
const SK_IN = '!bg-[#12855A]/[.16]'
const SK_OUT = '!bg-[#B3261E]/[.14]'
const SK_CLOSE = '!bg-[#C7F03F]/[.1]'

// Shared column header set for every per-category stock table.
function STOCK_TABLE_COLS(
  ranged: boolean
): { l: string; r?: boolean; tone?: string; wash?: string; fg?: string }[] {
  return [
    { l: 'Product' },
    ...(ranged
      ? [
          { l: 'Opening', r: true, tone: 'text-slate-700', wash: cn(SK_RULE, SK_OPEN) },
          // A COMPONENT of the Opening beside it, not a column to add to it:
          // how much of what the register opens at was the correction struck
          // on the count rather than oil somebody dipped. Kept in the Open
          // band for that reason — moved anywhere else it would read as a
          // movement.
          { l: 'Adjusted', r: true, tone: 'text-slate-500', wash: SK_OPEN }
        ]
      : []),
    { l: 'Receipt', r: true, tone: 'text-emerald-700', wash: cn(SK_RULE, SK_IN) },
    { l: 'Produced', r: true, tone: 'text-emerald-700', wash: SK_IN },
    // FILTER RECIRCULATION, ON ITS OWN.
    //
    // It was a second line inside Produced, which put a figure that moves no
    // stock underneath one that does and left the column header lying about
    // what was in the cell. It is a different question — not "what did the
    // plant make" but "what did the plant do" — so it gets a column, in the
    // blue the register uses for a figure that is stated rather than counted.
    { l: 'Recirculated', r: true, tone: 'text-sky-800', wash: SK_IN },
    { l: 'Consumed', r: true, tone: 'text-rose-700', wash: cn(SK_RULE, SK_OUT) },
    { l: 'Packed', r: true, tone: 'text-rose-700', wash: SK_OUT },
    { l: 'Dispatch', r: true, tone: 'text-rose-700', wash: SK_OUT },
    {
      l: ranged ? 'Closing' : 'In stock',
      r: true,
      tone: 'text-sky-800',
      wash: cn(SK_RULE, SK_CLOSE),
      fg: '!text-[#C7F03F]'
    }
  ]
}

// ---------------------------------------------------------------------------
// Opening stock: what was in the tanks the morning the books begin.
//
// Book stock here is derived entirely from movements, so a mill that has been
// trading for years but whose books start on a date opens every product at
// nothing — and every gram consumed since reads as stock it never had. That is
// why thirteen products close negative, IVF worst at -532.7 MT. This screen is
// how that is answered, and every later reconciliation stands on it.
//
// The screen is built around the number that actually decides whether the
// entry is right: the CLOSING the register will show once the opening is
// applied. Typing a quantity and being told "still short 412.7" is the whole
// job; a bare list of empty boxes would leave the storekeeper guessing.
// ---------------------------------------------------------------------------
// Switching company remounts every page — App keys <main> on the active
// company so every screen refetches. That is what we want for the data, but it
// also resets which Stock view was open, and a reader who switched company
// FROM the opening sheet wants the other company's opening sheet, not the
// register. The switcher leaves this one-shot note behind; Stock honours it
// once on mount and clears it.
const RESUME_OPENING = 'stock.resumeOpening'

// One product's line on the opening sheet, as typed. `tanks` is Raw split by
// tank; when it has lines, qty is their sum and the Raw box is read-only.
type TankLine = { tank: string; qty: string }
type OpeningDraft = { qty: string; pp: string; adj: string; rate: string; note: string; tanks?: TankLine[] }
const tankTotal = (lines: TankLine[] | undefined): number =>
  Math.round((lines || []).reduce((s, l) => s + (Number(l.qty) || 0), 0) * 1000) / 1000
const tanksOf = (v: unknown): TankLine[] =>
  Array.isArray(v) ? (v as Row[]).map((l) => ({ tank: String(l.tank || ''), qty: l.qty == null ? '' : String(l.qty) })) : []
// The lines as the server keeps them — what a save sends and what dirty compares.
const tanksKey = (lines: TankLine[] | undefined): string =>
  JSON.stringify((lines || []).filter((l) => l.tank.trim() || (Number(l.qty) || 0) !== 0).map((l) => [l.tank.trim(), Number(l.qty) || 0]))

// RAW, SPLIT BY TANK — the button beside the Raw box and the list it opens.
// Each line is a tank and what it held that morning; Raw becomes their sum.
// The lines are saved with the opening (Save opening stock), not on their own.
function RawTanks({
  product,
  uom,
  lines,
  rawNow,
  names,
  onChange
}: {
  product: string
  uom: string
  lines: TankLine[]
  rawNow: string
  names: string[]
  onChange: (lines: TankLine[]) => void
}): React.JSX.Element {
  const listId = useMemo(() => `tank-names-${Math.random().toString(36).slice(2, 8)}`, [])
  const set = (i: number, patch: Partial<TankLine>): void => onChange(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)))
  // The first tank starts from the Raw already typed, so splitting a figure
  // begins from that figure rather than from nothing.
  const add = (): void => onChange([...lines, { tank: '', qty: lines.length === 0 && rawNow ? rawNow : '' }])
  const total = tankTotal(lines)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={lines.length ? `Raw is held in ${lines.length} tank${lines.length === 1 ? '' : 's'} — open the list` : 'Split Raw by tank — T-1, T-2…'}
          className={cn(
            'flex h-8 shrink-0 items-center gap-0.5 rounded-md border px-1.5 text-[10.5px] font-bold transition-colors',
            lines.length ? 'border-[#5B4BA8]/40 bg-[#EDE9FB] text-[#3D3179] hover:bg-[#E1DAF8]' : 'border-input bg-white text-muted-foreground hover:bg-muted'
          )}
        >
          <Database className="h-3.5 w-3.5" />
          {lines.length ? lines.length : null}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[340px] p-0">
        <div className="border-b bg-[#F8F6FE] px-3 py-2">
          <div className="text-[10px] font-extrabold uppercase tracking-[.12em] text-[#3D3179]">Raw by tank</div>
          <div className="truncate text-[12.5px] font-bold text-[#0A1F17]">{product}</div>
        </div>
        <div className="grid gap-1.5 p-3">
          {lines.length === 0 && (
            <div className="text-[11.5px] text-muted-foreground">
              Raw is one figure{rawNow ? ` (${rawNow} ${uom})` : ''}. Add the tanks it stands in — the first starts from that figure.
            </div>
          )}
          {lines.map((l, i) => (
            <div key={i} className="flex items-center gap-1.5">
              <input
                list={listId}
                placeholder={`Tank ${i + 1}`}
                value={l.tank}
                onChange={(e) => set(i, { tank: e.target.value.slice(0, 60) })}
                className="h-8 min-w-0 flex-1 rounded-md border bg-white px-2 text-[12.5px] outline-none focus:border-[#5B4BA8] focus:ring-1 focus:ring-[#5B4BA8]/20"
              />
              <input
                inputMode="decimal"
                placeholder="0"
                value={l.qty}
                onChange={(e) => set(i, { qty: e.target.value.replace(/[^0-9.]/g, '') })}
                className="doc-ref h-8 w-[92px] rounded-md border bg-white px-2 text-right text-[13px] tabular-nums outline-none focus:border-[#5B4BA8] focus:ring-1 focus:ring-[#5B4BA8]/20"
              />
              <button
                type="button"
                title="Remove this tank"
                onClick={() => onChange(lines.filter((_, k) => k !== i))}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:bg-rose-50 hover:text-rose-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <datalist id={listId}>
            {names.map((nm) => (
              <option key={nm} value={nm} />
            ))}
          </datalist>
          <button
            type="button"
            onClick={add}
            className="mt-0.5 flex h-8 items-center justify-center gap-1 rounded-md border border-dashed border-[#C7BCF0] text-[11.5px] font-bold text-[#3D3179] hover:bg-[#F8F6FE]"
          >
            <Plus className="h-3.5 w-3.5" /> Add tank
          </button>
        </div>
        {lines.length > 0 && (
          <div className="flex items-center justify-between border-t bg-[#FAF9FE] px-3 py-2 text-[12px]">
            <span className="font-semibold text-muted-foreground">
              {lines.length} tank{lines.length === 1 ? '' : 's'} · Raw
            </span>
            <span className="doc-ref font-extrabold tabular-nums text-[#3D3179]">
              {formatNum(total)} {uom}
            </span>
          </div>
        )}
        <div className="border-t px-3 py-1.5 text-[10.5px] text-muted-foreground">Kept with the opening — press Save opening stock to store it.</div>
      </PopoverContent>
    </Popover>
  )
}

function OpeningStock({
  companies,
  onCompanyChange,
  jumpTo,
  onJumped,
  onOpenProduct
}: {
  companies: Row[]
  onCompanyChange?: (id: string) => void
  /** A product to scroll to and flash, set by a click on the Book register. */
  jumpTo?: number | null
  onJumped?: () => void
  /** Open this product on the Book Stock register — the return trip. */
  onOpenProduct?: (id: number) => void
}): React.JSX.Element {
  const [data, setData] = useState<Row | null>(null)
  // An opening is counted in three parts, the way the plant counts it: what is
  // in the tank (Raw), what is already in process (PP / WIP), and the
  // correction between the dip and the stock card (Adj). The register opens at
  // the TOTAL of all three, and the Day close screen shows that same total as
  // the physical count for the opening date.
  //
  // Adj is signed. It exists so a disagreement can be stated without editing
  // the figure that was actually measured — oil sitting in a line rather than
  // a vessel, a drum counted twice, a dip that reads short of the card.
  const [draft, setDraft] = useState<Record<number, OpeningDraft>>({})
  const [asOf, setAsOf] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // No filter tab. One sheet, every product, worked top to bottom.
  //
  // It used to open on a "Needs an answer" tab whose count (products already
  // below zero) never matched the rows on screen, because rows already filled
  // in were kept visible too. Two tabs, a count that disagreed with the list,
  // and a sheet that changed shape as it was worked down — for a screen whose
  // whole job is "go through the products and type what was in the tank".
  // Products that still need an opening carry a Short badge on the row, which
  // is where the reader is already looking.
  const [search, setSearch] = useState('')
  // HIDE WHAT HAS NOTHING TO SAY: no movement since the opening and no opening
  // of its own. Such a row asks nothing of the person counting. Remembered in
  // this browser; a row that gets a figure or a movement shows again by itself.
  const [hideIdle, setHideIdleState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('stock.openingHideIdle') === '1'
    } catch {
      return false
    }
  })
  const setHideIdle = (v: boolean): void => {
    setHideIdleState(v)
    try {
      localStorage.setItem('stock.openingHideIdle', v ? '1' : '0')
    } catch {
      // Not remembered, that is all.
    }
  }
  // WHICH CATEGORIES ARE FOLDED. A forty-row sheet is worked one category at a
  // time; a folded one still shows its heading and its Sub total, so the
  // figures that matter stay on screen. Remembered in this browser only.
  // Folded by default: the sheet opens on three headings and their Sub totals,
  // and a category is opened to be worked. A choice made here is remembered.
  const [folded, setFolded] = useState<Record<string, boolean>>(() => {
    const all = { raw: true, intermediate: true, finished: true }
    try {
      const kept = localStorage.getItem('stock.openingFolded')
      return kept ? JSON.parse(kept) || all : all
    } catch {
      return all
    }
  })
  const setFold = (next: Record<string, boolean>): void => {
    setFolded(next)
    try {
      localStorage.setItem('stock.openingFolded', JSON.stringify(next))
    } catch {
      // A blocked storage only means it is not remembered.
    }
  }
  // The four figures, folded away by default like every other view's. This
  // sheet is worked down over twenty minutes and the cards were holding the
  // top of the screen the whole time.
  const [openKpis, setOpenKpis] = useState(false)
  // Which product's PP breakdown is open. PP is one number on this sheet and
  // seven vessels on the plant's own — see components/PpBreakdown.
  const [ppRow, setPpRow] = useState<Row | null>(null)
  // WHICH MORNING THESE FIGURES BELONG TO.
  //
  // The sheet opens holding the count that is in force. Change the date and
  // those figures are no longer an answer to the question on screen — they are
  // the PREVIOUS morning's count wearing a new date, and saving them would
  // record a count nobody took. So moving to another date clears the sheet to
  // be filled in afresh.
  //
  // Kept, not destroyed: a mistyped date is the commonest reason to be here,
  // and losing twenty minutes of typing to one is unforgivable.
  const [loadedAsOf, setLoadedAsOf] = useState('')
  const [clearedFrom, setClearedFrom] = useState<{
    date: string
    draft: Record<number, OpeningDraft>
    // The PP vessels handed into history when the date moved, kept so undo can
    // put them back exactly as they were.
    pp?: Row[]
  } | null>(null)
  // Where the figures on screen came from, once the date has moved: the day
  // close they were carried from, and how many products it actually filled.
  const [carried, setCarried] = useState<{ from: string; filled: number } | null>(null)
  // EVERY COUNT THIS SITE HAS EVER STRUCK.
  //
  // The tanks can be counted again — a quarter end, a re-dip after a
  // discrepancy — and the new count takes over as the morning the register
  // starts from. The one it replaced is not deleted: it is the evidence behind
  // every closing balance that was read off it, so it stays here, whole, and
  // can be read back or lifted into the sheet as a starting point.
  const [sets, setSets] = useState<Row[]>([])
  const [openSet, setOpenSet] = useState(0)
  const [setLines, setSetLines] = useState<Row[]>([])
  const [setBusy, setSetBusy] = useState(false)

  // JUST THE ROWS, NOT THE WHOLE SCREEN.
  //
  // load() below also puts the date, the draft and the undo back to what is on
  // file — right when the page opens, wrong in the middle of re-dating a sheet,
  // which is exactly when the PP panel needs re-reading.
  // Set the instant a date change begins, because clearedFrom cannot be: it is
  // written after an await, and the hand-over inside that await bumps the app
  // revision — which fires the live refresh a beat before the state that would
  // have told it to hold off.
  const reDating = useRef(false)

  const refreshSheet = useCallback(async (): Promise<void> => {
    try {
      setData(await window.api.stockOpening.list())
    } catch {
      // The sheet on screen is still good; only the vessel counts are stale.
    }
  }, [])

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const d = await window.api.stockOpening.list()
      setData(d)
      setAsOf(String(d.as_of || d.books_from || ''))
      setLoadedAsOf(String(d.as_of || ''))
      setClearedFrom(null)
      reDating.current = false
      // Never fatal: the sheet is the job, the history is the record of it.
      void window.api.stockOpening
        .sets()
        .then((h) => setSets(Array.isArray(h) ? h : []))
        .catch(() => setSets([]))
      const next: Record<number, OpeningDraft> = {}
      for (const r of (d.rows as Row[]) || []) {
        next[Number(r.id)] = {
          qty: r.qty == null ? '' : String(r.qty),
          pp: r.pp_qty == null || Number(r.pp_qty) === 0 ? '' : String(r.pp_qty),
          adj: r.adj_qty == null || Number(r.adj_qty) === 0 ? '' : String(r.adj_qty),
          rate: r.rate == null ? '' : String(r.rate),
          note: r.note == null ? '' : String(r.note),
          tanks: tanksOf(r.raw_tanks)
        }
      }
      setDraft(next)
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])
  // A BACKGROUND REFRESH MUST NOT THROW AWAY A SHEET BEING WRITTEN.
  //
  // load() puts the date, the draft and the undo back to what is on file,
  // which is right when the page opens and wrong the moment somebody is
  // part-way through re-dating an opening: a revision bump from anywhere in
  // the app — another desk saving, or this page's own hand-over of the PP
  // breakdown — would silently put the date back and lose the figures typed
  // since. While a re-dating is in progress only the rows are re-read.
  // A tank line's own auto-save bumps the revision too; answering that with
  // load() would throw away every other figure typed and not yet saved.
  const tankSavedAt = useRef(0)
  useLiveRefresh(() => (reDating.current || clearedFrom || Date.now() - tankSavedAt.current < 10000 ? refreshSheet() : load()))

  const rows: Row[] = useMemo(() => ((data?.rows as Row[]) || []), [data])

  // A saved breakdown patches its own row and nothing else.
  //
  // Reloading the sheet here would be the obvious move and the wrong one: this
  // screen holds an unsaved draft of every product on it, worked down over
  // twenty minutes, and load() clears the lot. So the one row that changed is
  // updated in place.
  const applyPp = useCallback((productId: number, total: number, lines: Row[]): void => {
    setData((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        rows: ((prev.rows as Row[]) || []).map((r) =>
          Number(r.id) === productId ? { ...r, pp_lines: lines, pp_qty: lines.length ? total : r.pp_qty } : r
        )
      }
    })
    setDraft((p) => ({
      ...p,
      [productId]: {
        qty: p[productId]?.qty ?? '',
        tanks: p[productId]?.tanks,
        adj: p[productId]?.adj ?? '',
        rate: p[productId]?.rate ?? '',
        note: p[productId]?.note ?? '',
        // Cleared rather than zeroed when the last stage goes: PP is back to
        // being a figure nobody has stated, which is not the same as nil.
        pp: lines.length ? String(total) : ''
      }
    }))
    setPpRow((cur) => (cur && Number(cur.id) === productId ? { ...cur, pp_lines: lines } : cur))
  }, [])

  // What the register will close at for a row, given what is typed right now.
  // The opening a row contributes: Raw + PP + Adj together.
  const openingOf = useCallback(
    (id: number): number => {
      const d = draft[id]
      if (!d) return 0
      return (Number(d.qty) || 0) + (Number(d.pp) || 0) + (Number(d.adj) || 0)
    },
    [draft]
  )
  // Any one of the three is an answer. An adjustment on its own is a real
  // statement about a product whose tank genuinely opened at nothing.
  const answeredOf = useCallback(
    (id: number): boolean => {
      const d = draft[id]
      return !!d && (d.qty !== '' || d.pp !== '' || d.adj !== '')
    },
    [draft]
  )

  const projected = useCallback(
    (r: Row): number => Number(r.movement_closing) + openingOf(Number(r.id)),
    [openingOf]
  )

  const setField = (id: number, key: 'qty' | 'pp' | 'adj' | 'rate' | 'note', value: string): void => {
    setDraft((p) => ({
      ...p,
      [id]: {
        qty: p[id]?.qty ?? '',
        pp: p[id]?.pp ?? '',
        adj: p[id]?.adj ?? '',
        rate: p[id]?.rate ?? '',
        note: p[id]?.note ?? '',
        tanks: key === 'qty' ? [] : p[id]?.tanks,
        [key]: value
      }
    }))
  }
  // Raw split by tank: the lines, and Raw follows their sum. Taking the last
  // line away leaves Raw at the figure it had, as one number again.
  const setTanks = (id: number, lines: TankLine[]): void => {
    setDraft((p) => {
      const cur = p[id] || { qty: '', pp: '', adj: '', rate: '', note: '' }
      return {
        ...p,
        [id]: { ...cur, tanks: lines, qty: lines.length ? String(tankTotal(lines)) : cur.qty }
      }
    })
    queueTankSave(id)
  }

  // THE TANK LINES SAVE THEMSELVES. Typed into a sheet already struck, a
  // product's tanks (and Raw, their sum) are written a moment after the last
  // keystroke — that row alone, through the same save and the same check that
  // nobody else has moved the sheet — so a refresh no longer loses them. Not
  // while a line still lacks a tank name or a figure, and not on a sheet
  // being re-dated or not yet struck: there Save is still the deliberate act.
  const draftLive = useRef(draft)
  draftLive.current = draft
  const dataLive = useRef(data)
  dataLive.current = data
  const asOfLive = useRef(asOf)
  asOfLive.current = asOf
  const loadedAsOfLive = useRef(loadedAsOf)
  loadedAsOfLive.current = loadedAsOf
  const clearedLive = useRef(clearedFrom)
  clearedLive.current = clearedFrom
  const tankTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  useEffect(() => () => tankTimers.current.forEach((t) => clearTimeout(t)), [])
  function queueTankSave(id: number): void {
    const prev = tankTimers.current.get(id)
    if (prev) clearTimeout(prev)
    tankTimers.current.set(
      id,
      setTimeout(() => {
        tankTimers.current.delete(id)
        void autoSaveTanks(id)
      }, 1400)
    )
  }
  async function autoSaveTanks(id: number): Promise<void> {
    const d = draftLive.current[id]
    const sheet = dataLive.current
    const date = asOfLive.current
    if (!d || !sheet || !date || date !== loadedAsOfLive.current || reDating.current || clearedLive.current) return
    const lines = d.tanks || []
    if (!lines.length || lines.some((l) => !l.tank.trim() || l.qty.trim() === '' || !Number.isFinite(Number(l.qty)))) return
    const row = ((sheet.rows as Row[]) || []).find((r) => Number(r.id) === id)
    if (!row || tanksKey(lines) === tanksKey(tanksOf(row.raw_tanks))) return
    // Stamped before the call: the revision event can arrive before the reply.
    tankSavedAt.current = Date.now()
    try {
      await window.api.stockOpening.save(
        [
          {
            product_id: id,
            qty: String(tankTotal(lines)),
            raw_tanks: lines.map((l) => ({ tank: l.tank.trim(), qty: Number(l.qty) || 0 })),
            pp_qty: d.pp ?? '',
            adj_qty: d.adj ?? '',
            rate: d.rate ?? '',
            note: d.note ?? ''
          }
        ],
        date,
        undefined,
        String(sheet.version || '')
      )
      tankSavedAt.current = Date.now()
      toast.success(`Tanks saved — ${String(row.name || 'product')}`, { id: `tanks-${id}` })
      // The rows and the sheet's version again, the drafts left as typed.
      await refreshSheet()
    } catch (e) {
      toast.error(`Tanks not saved — ${errText(e)}`, { id: `tanks-${id}` })
    }
  }
  // Tank names already used on this sheet, offered as each line is typed.
  const tankNames = useMemo(() => {
    const s = new Set<string>()
    for (const d of Object.values(draft)) for (const l of d.tanks || []) if (l.tank.trim()) s.add(l.tank.trim())
    return [...s].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  }, [draft])

  // No movement since the opening date, and nothing counted or on file.
  const isIdle = useCallback(
    (r: Row): boolean =>
      Math.abs(Number(r.movement_closing) || 0) < 0.0005 && !answeredOf(Number(r.id)) && r.total == null,
    [answeredOf]
  )
  const idleCount = useMemo(() => rows.filter(isIdle).length, [rows, isIdle])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter((r) => {
      if (q && !String(r.name || '').toLowerCase().includes(q) && !String(r.code || '').toLowerCase().includes(q)) {
        return false
      }
      if (hideIdle && isIdle(r)) return false
      return true
    })
  }, [rows, search, hideIdle, isIdle])

  // GOING TO THE ROW SOMEBODY ASKED FOR.
  //
  // Arriving from the Book register, the sheet opens on forty rows and the one
  // that was clicked looks like all the others. So it is scrolled to the
  // middle of the view and flashed — long enough to find, short enough to stop
  // being a mark on the row.
  //
  // The search box is cleared first if it would hide the row: the sheet
  // remembers a search, and scrolling to an element that is not rendered fails
  // silently, which reads as the click having done nothing.
  useEffect(() => {
    const pid = Number(jumpTo) || 0
    if (!pid || !rows.length) return
    if (!shown.some((r) => Number(r.id) === pid)) {
      setSearch('')
      if (hideIdle) setHideIdle(false)
      return
    }
    // A row inside a folded category is not drawn, so open its category first.
    const cat = String(rows.find((r) => Number(r.id) === pid)?.category || '')
    if (cat && folded[cat]) {
      setFold({ ...folded, [cat]: false })
      return
    }
    // After paint: the row has to exist before it can be scrolled to.
    const t = window.setTimeout(() => {
      const el = document.querySelector(`[data-opening-row="${pid}"]`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.classList.add('row-flash')
        window.setTimeout(() => el.classList.remove('row-flash'), 2600)
      }
      onJumped?.()
    }, 60)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpTo, rows.length, shown, onJumped, folded])

  const stats = useMemo(() => {
    let entered = 0
    let value = 0
    let stillShort = 0
    let raw = 0
    let pp = 0
    let adj = 0
    for (const r of rows) {
      const id = Number(r.id)
      const d = draft[id]
      if (answeredOf(id)) {
        entered++
        // "Opens at ... MT" is one figure for every product on the sheet, so
        // only a product actually counted on the tonnage scale may add to it
        // — a KG or PCS product's quantity is real, but it is not tonnes, and
        // summing it in here is exactly the "PCS logged as MT" mistake this
        // sheet's own uom column exists to prevent. Its own row still shows
        // its own figure in its own unit; it just does not fold into this one.
        if (String(r.uom || 'MT').toUpperCase() === 'MT') {
          value += openingOf(id) * (Number(d?.rate) || 0)
          raw += Number(d?.qty) || 0
          pp += Number(d?.pp) || 0
          adj += Number(d?.adj) || 0
        }
      }
      if (projected(r) < -0.0005) stillShort++
    }
    return { entered, value, stillShort, raw, pp, adj, total: raw + pp + adj }
  }, [rows, draft, projected, answeredOf, openingOf])

  const dirty = useMemo(() => {
    for (const r of rows) {
      const d = draft[Number(r.id)] || { qty: '', pp: '', adj: '', rate: '', note: '' }
      const wasQty = r.qty == null ? '' : String(r.qty)
      const wasPp = r.pp_qty == null || Number(r.pp_qty) === 0 ? '' : String(r.pp_qty)
      const wasAdj = r.adj_qty == null || Number(r.adj_qty) === 0 ? '' : String(r.adj_qty)
      const wasRate = r.rate == null ? '' : String(r.rate)
      const wasNote = r.note == null ? '' : String(r.note)
      if (tanksKey(d.tanks) !== tanksKey(tanksOf(r.raw_tanks))) return true
      if (d.qty !== wasQty || d.pp !== wasPp || d.adj !== wasAdj || d.rate !== wasRate || d.note !== wasNote) {
        return true
      }
    }
    return false
  }, [rows, draft])

  /**
   * A NEW MORNING IS A NEW COUNT.
   *
   * Clears Raw, PP, Adj, the rate and the note so the sheet is ready to be
   * filled in for the date now on it. Only when the date actually moves off
   * the one the sheet was loaded with — going back to it puts the figures
   * straight back.
   *
   * PP is the exception, and it has to be: where a product's PP has been
   * broken down by vessel, that breakdown IS the figure and the server takes
   * it from there whatever this sheet sends (see saveStockOpenings). Clearing
   * the box would show a blank that fills itself back in on save, which is
   * worse than leaving it — so those rows keep their PP and the note below
   * says so.
   */
  async function countAfresh(nextDate: string): Promise<void> {
    const from = loadedAsOf
    if (!from || nextDate === from) return
    reDating.current = true

    // THE VESSELS GO WITH THE MORNING THEY WERE COUNTED IN.
    //
    // stock_opening_pp says which vessel holds what and at what FFA, and has
    // no date on it — it describes whichever opening is in force. Re-dating
    // the sheet left the PREVIOUS morning's seven vessels standing in the
    // panel, and because a product's PP is read from its breakdown whatever is
    // typed, the PP box could not be set at all.
    //
    // Handed over here, the moment the date is chosen, rather than at save:
    // the point of emptying it is so the new morning's vessels can be entered,
    // and a clear at save time would delete exactly what had just been set.
    // The outgoing breakdown goes into its own set in history first, and the
    // rows come back so Put back can undo the whole move.
    let handedBack: Row[] = []
    try {
      const over = await window.api.stockOpening.handOverPp(nextDate)
      handedBack = (over?.rows as Row[]) || []
    } catch (e) {
      // The figures can still be carried across; say what did not happen
      // rather than leaving a stale breakdown to be discovered later.
      toast.error(`Could not clear the PP breakdown — ${errText(e)}`)
    }

    // THE CLOSE OF THE NIGHT BEFORE IS THE OPENING OF THE MORNING.
    //
    // Nothing else it could be: what was counted in the tanks on the 13th
    // evening is what is standing in them on the 14th morning. So moving the
    // date does not merely clear the sheet — it carries that count across,
    // product by product, and says which day it came from.
    //
    // The nearest close BEFORE the date, not strictly the day before: a mill
    // that did not close on the 13th still closed on the 12th, and the 12th's
    // count is a far better answer than a blank sheet. The date it came from
    // is named so nobody has to assume.
    let items: Row[] = []
    let source = ''
    try {
      const prev = await window.api.stockCount.previous(nextDate)
      items = Array.isArray(prev?.items) ? (prev.items as Row[]) : []
      source = String(prev?.source_date || '')
    } catch {
      // No day close to be had — fall through and clear, which is still
      // better than re-dating yesterday's opening.
    }
    const by = new Map(items.map((i) => [Number(i.product_id), i]))

    // Read from the current draft rather than from inside a setState updater:
    // an updater must be pure, and React may run it twice.
    const next: typeof draft = {}
    let filled = 0
    for (const [k, v] of Object.entries(draft)) {
      const id = Number(k)
      const hit = by.get(id)
      const qty = hit && hit.actual_qty != null ? String(hit.actual_qty) : ''
      // PP COMES FORWARD FROM THE DAY CLOSE, like the raw figure.
      //
      // It used to hold on to whatever the PREVIOUS opening had typed, so a
      // sheet re-dated to the 14th showed the 14th's raw stock beside the
      // 13th's PP — one date's figures under another date's heading, which is
      // the one thing an opening must never do.
      //
      // Every product now takes the count of the morning before, the vessel
      // breakdown included: saving a new date files the old breakdown away and
      // clears the live one (see saveStockOpenings), so this figure is no
      // longer overruled by vessels belonging to the day it replaced. The
      // breakdown itself starts empty, for the floor to set against the new
      // morning.
      const pp = hit && hit.pp_qty != null ? String(hit.pp_qty) : ''
      if (qty || pp) filled += 1
      // The rest starts clean: an adjustment and a note belong to the count
      // they were written against, and the rate is the opening's own.
      next[id] = { qty, pp, adj: '', rate: '', note: '', tanks: [] }
    }
    // Keep whatever was handed over the FIRST time the date moved. Moving it
    // again finds an empty breakdown and hands back nothing, and that must not
    // erase the undo for the vessels already taken.
    setClearedFrom((prev) => ({
      date: from,
      draft,
      pp: handedBack.length ? handedBack : prev?.pp || []
    }))
    setCarried(source ? { from: source, filled } : null)
    setDraft(next)
    // The panel reads its vessels off the loaded sheet, so it has to be read
    // again for the rows to come back empty. Only `data` — a full load() would
    // put the date, the draft and this very undo back to what was on file.
    await refreshSheet()
  }

  async function putBackCleared(): Promise<void> {
    if (!clearedFrom) return
    const back = clearedFrom
    setDraft(back.draft)
    setAsOf(back.date)
    setClearedFrom(null)
    setCarried(null)
    reDating.current = false
    if (back.pp?.length) {
      try {
        await window.api.stockOpening.putBackPp(back.pp)
        await refreshSheet()
      } catch (e) {
        toast.error(`Could not put the PP breakdown back — ${errText(e)}`)
      }
    }
  }

  async function showSet(id: number): Promise<void> {
    if (openSet === id) {
      setOpenSet(0)
      setSetLines([])
      return
    }
    setOpenSet(id)
    setSetLines([])
    setSetBusy(true)
    try {
      setSetLines(await window.api.stockOpening.setLines(id))
    } catch (e) {
      toast.error(errText(e))
      setOpenSet(0)
    } finally {
      setSetBusy(false)
    }
  }

  // An old count, put back in the boxes — NOT applied. Re-striking an opening
  // moves the ground every later figure stands on, so it stays a deliberate
  // act: the figures are offered, the date is chosen, and Save is still the
  // thing that changes the register.
  function loadSet(lines: Row[], from: string): void {
    setDraft((prev) => {
      const next = { ...prev }
      for (const l of lines) {
        const pid = Number(l.product_id)
        if (!next[pid]) continue
        next[pid] = {
          qty: l.qty == null || Number(l.qty) === 0 ? '' : String(l.qty),
          pp: l.pp_qty == null || Number(l.pp_qty) === 0 ? '' : String(l.pp_qty),
          adj: l.adj_qty == null || Number(l.adj_qty) === 0 ? '' : String(l.adj_qty),
          rate: l.rate == null ? '' : String(l.rate),
          note: l.note == null ? '' : String(l.note),
          tanks: tanksOf(l.raw_tanks)
        }
      }
      return next
    })
    toast.success(`Figures from ${formatDate(from)} loaded — set the date and Save to strike them`)
  }

  async function save(): Promise<void> {
    if (!asOf) return void toast.error('Pick the date this opening is struck on')
    setSaving(true)
    try {
      const payload = rows.map((r) => ({
        product_id: Number(r.id),
        qty: draft[Number(r.id)]?.qty ?? '',
        raw_tanks: (draft[Number(r.id)]?.tanks || [])
          .filter((l) => l.tank.trim() || (Number(l.qty) || 0) !== 0)
          .map((l) => ({ tank: l.tank.trim(), qty: Number(l.qty) || 0 })),
        pp_qty: draft[Number(r.id)]?.pp ?? '',
        adj_qty: draft[Number(r.id)]?.adj ?? '',
        rate: draft[Number(r.id)]?.rate ?? '',
        note: draft[Number(r.id)]?.note ?? ''
      }))
      // The fingerprint this page loaded with. If the openings have moved
      // since — somebody else saved, or a batch drew a vessel — the save is
      // refused rather than overwriting figures this screen never saw.
      const res = await window.api.stockOpening.save(payload, asOf, undefined, String(data?.version || ''))
      toast.success(
        `Opening stock saved — ${res.saved} ${res.saved === 1 ? 'product' : 'products'}` +
          (res.cleared ? `, ${res.cleared} cleared` : '')
      )
      await load()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setSaving(false)
    }
  }

  // Whose tanks these are. Taken from the payload rather than a separate
  // lookup, so the name on screen is the company the save will actually write
  // into — the two cannot disagree.
  const cid = Number(data?.company_id || 0)
  // The SITE this sheet belongs to. Opening stock is the oil standing in the
  // tanks that morning, and the tanks are not divided between the companies
  // trading through the plant — so there is one sheet per factory, and the
  // company only records who struck it.
  const facName = String(data?.factory_name || '')
  // The one thing worth saying about the struck-on date, if anything at all:
  // it is not set, the ledger has no start of its own to agree with, or the two
  // disagree. Resolved here so the banner shows a single footer line rather
  // than three conditional blocks stacked beside the field.
  const dateNote = useMemo((): { text: string; tip: string } | null => {
    if (!asOf) {
      return {
        text: 'Pick this date first',
        tip: 'This is the morning the books officially begin. Nothing before it is reconciled against these figures, and every register opens its default period from this day — so it has to be set before an opening can be saved.'
      }
    }
    const from = data?.books_from ? String(data.books_from).slice(0, 10) : ''
    if (!from) {
      return {
        text: 'Ledger start not set',
        tip: 'The ledger has no start date set yet (Accounts → Opening balances). Pick the morning the tanks were counted — ideally the same day the accounts begin, so stock and the ledger agree about when the books open.'
      }
    }
    if (from !== asOf) {
      return {
        text: `Ledger begins ${formatDate(from)}`,
        tip: 'Stock and the ledger normally open on the same morning. A different date here is allowed — a mill may dip its tanks on another day — but the two figures then describe two different moments.'
      }
    }
    return null
  }, [asOf, data])

  const clashes = (data?.name_clashes as Row[]) || []
  // Every product caught in one of those clashes, so a row can ask whether
  // its own name is ambiguous.
  const clashIds = useMemo(
    () => new Set<number>(clashes.flatMap((c) => ((c.ids as number[]) || []).map(Number))),
    [clashes]
  )

  if (loading && !data) {
    return <div className="py-16 text-center text-sm text-muted-foreground">Reading the register…</div>
  }

  return (
    <div className="space-y-4">
      {/* ---------------------------------------------------------- banner --
          One band carrying the title, the date the opening is struck on, and
          the four figures — instead of four stacked blocks.

          The prose that used to sit here now lives behind the (i). Four lines
          explaining WHY are worth reading once; after that they are four lines
          between the reader and the work. */}
      <div className={cn('overflow-hidden rounded-xl border border-[#d9d2b8] shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6CEF5] !shadow-none')}>
        <div className={cn('flex flex-wrap items-center gap-x-6 gap-y-4 bg-gradient-to-r from-[#1a2c56] to-[#2c4a8c] px-6 py-5', __WEB__ && '!items-center !gap-x-4 !gap-y-2.5 !border-b !border-b-[#D6CEF5] !bg-none !bg-[#EDE9FB] !px-4 !py-3')}>
          <span className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-inset ring-white/20', __WEB__ && '!h-auto !w-auto !bg-transparent !ring-0')}>
            <Layers className={cn('h-5 w-5 text-white', __WEB__ && '!h-[19px] !w-[19px] !text-[#5B4BA8]')} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className={cn('text-[16px] font-bold leading-tight text-white', __WEB__ && '!text-[11px] !font-extrabold !uppercase !tracking-[.13em] !text-[#3D3179]')}>{__WEB__ ? 'Counted on the opening morning' : 'Stock brought forward'}</h3>
              <InfoTip
                className={cn('text-white/60 hover:text-white', __WEB__ && '!text-[#5B4BA8] hover:!text-[#3D3179]')}
                text="The register works out every balance from movements — purchases in, production, dispatches out. Anything already in the tanks before the books opened was never a movement, so it has to be told once. Until it is, oil consumed since that morning reads as stock the mill never had, which is what puts a product below zero."
              />
            </div>
            <p className={cn('mt-1 text-[12px] leading-relaxed text-white/65', __WEB__ && '!mt-0.5 !text-[11.5px] !font-semibold !leading-[1.5] !text-[#4A3D8C]')}>
              {__WEB__
                ? 'Book stock here is derived entirely from movements, so a mill already running needs this count once — the register starts from it and never reaches behind it.'
                : 'What was in the tanks the morning the books began.'}
            </p>
          </div>

          {/* The two settings everything on this screen hangs on — whose tanks,
              and which morning — grouped in their own panel as proper labelled
              fields. They used to run along the same row as the title with
              their labels beside them and a caption stacked under each, four
              text runs deep in the space of one. */}
          <div className={cn('shrink-0 rounded-xl bg-white/[0.08] p-3.5 ring-1 ring-inset ring-white/15', __WEB__ && '!rounded-none !bg-transparent !p-0 !ring-0')}>
            <div className={cn('flex flex-wrap items-end gap-x-4 gap-y-3', __WEB__ && '!items-center !gap-x-3')}>
              {/* The factory, not a company picker. Switching company used to
                  rebuild this sheet for the other set of books; there is one
                  sheet per site now, so a switcher here would look like it
                  changed the figures and change nothing. */}
              {!!facName && (
                <>
                  <div>
                    <div className={cn('mb-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-white/55', __WEB__ && '!mb-1 !text-[9px] !font-extrabold !tracking-[.13em] !text-[#5B4BA8]')}>
                      Counting for
                      <InfoTip
                        className={cn('text-white/45 hover:text-white', __WEB__ && '!text-[#8478C4] hover:!text-[#3D3179]')}
                        text="Which plant's tanks are being counted. Opening stock belongs to the plant, not to a company: every company trading through this site reads and writes the same sheet, because there is one set of tanks. Purchases, sales and the ledgers stay with the company that booked them."
                      />
                    </div>
                    <div className={cn('flex h-10 w-[15rem] items-center gap-2 rounded-md border border-white/20 bg-white/10 px-3 text-[13px] font-semibold text-white', __WEB__ && '!h-9 !w-auto !min-w-[130px] !rounded-[4px] !border-[#C7BCF0] !bg-white !px-3 !text-[12.5px] !font-bold !text-[#3D3179]')}>
                      <Factory className={cn('h-4 w-4 shrink-0 text-white/60', __WEB__ && '!text-[#5B4BA8]')} />
                      <span className="truncate">{facName}</span>
                    </div>
                  </div>
                  <div className={cn('h-10 w-px self-end bg-white/15', __WEB__ && '!h-6 !self-center !bg-[#D6CEF5]')} />
                </>
              )}
              <div>
                <div className={cn('mb-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-white/55', __WEB__ && '!mb-1 !text-[9px] !font-extrabold !tracking-[.13em] !text-[#5B4BA8]')}>
                  <span>Struck on <span className={cn('text-amber-300', __WEB__ && '!text-[#B3261E]')}>*</span></span>
                  <InfoTip
                    className={cn('text-white/45 hover:text-white', __WEB__ && '!text-[#8478C4] hover:!text-[#3D3179]')}
                    text="The morning the books officially begin. Nothing before it is reconciled against these figures, and every register opens its default period from this day."
                  />
                </div>
                <div
                  className={cn(
                    'w-[11.5rem] [&_button]:h-10 [&_button]:text-[13px] [&_button]:font-semibold [&_button]:text-white [&_button:hover]:bg-white/20',
                    asOf
                      ? '[&_button]:border-white/20 [&_button]:bg-white/10'
                      : '[&_button]:border-amber-300 [&_button]:bg-amber-400/20',
                    __WEB__ &&
                      cn(
                        '!w-[150px] [&_button]:!h-9 [&_button]:!rounded-[4px] [&_button]:!bg-white [&_button]:!text-[12.5px] [&_button]:!font-bold [&_button]:!text-[#3D3179] [&_button:hover]:!bg-[#F8F6FE]',
                        asOf ? '[&_button]:!border-[#C7BCF0]' : '[&_button]:!border-[#B3261E]'
                      )
                  )}
                >
                  <DatePicker
                    value={asOf}
                    onChange={(v) => {
                      void countAfresh(v)
                      setAsOf(v)
                    }}
                  />
                </div>
              </div>
            </div>

            {/* One footer for the notes those fields used to carry stacked
                underneath them — the warning, if there is one, first. */}
            <div className={cn('mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] leading-snug', __WEB__ && '!mt-1.5')}>
              {!!dateNote && (
                <>
                  <span className={cn('flex items-center gap-1 font-semibold text-amber-200', __WEB__ && '!font-bold !text-[#8A5300]')}>
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    {dateNote.text}
                    <InfoTip className={cn('text-amber-200/70 hover:text-amber-100', __WEB__ && '!text-[#C2700A] hover:!text-[#8A5300]')} text={dateNote.tip} />
                  </span>
                  <span className={cn('text-white/25', __WEB__ && '!text-[#C7BCF0]')}>·</span>
                </>
              )}
              {clearedFrom ? (
                <>
                  {/* Said where the date was changed, not as a toast that is
                      gone before the consequence is noticed. */}
                  <span
                    className={cn(
                      'flex items-center gap-1.5 font-semibold',
                      carried ? 'text-emerald-200' : 'text-amber-200',
                      __WEB__ && (carried ? '!font-bold !text-[#0B6B45]' : '!font-bold !text-[#8A5300]')
                    )}
                  >
                    {carried ? <Check className="h-3 w-3 shrink-0" /> : <AlertTriangle className="h-3 w-3 shrink-0" />}
                    {carried
                      ? `Carried from the day close of ${formatDate(carried.from)} — ${carried.filled} product${carried.filled === 1 ? '' : 's'}`
                      : `No day close before this date — counting afresh, the ${formatDate(clearedFrom.date)} figures are cleared`}
                  </span>
                  <button
                    type="button"
                    onClick={putBackCleared}
                    className={cn('underline underline-offset-2', __WEB__ && '!font-bold !text-[#3D3179]')}
                  >
                    undo
                  </button>
                  <span className={cn('text-white/25', __WEB__ && '!text-[#C7BCF0]')}>·</span>
                </>
              ) : null}
              <span className={cn('text-white/50', __WEB__ && '!font-semibold !text-[#8478C4]')}>every register opens from this day</span>
            </div>
          </div>
        </div>

        {/* The figures those settings produce. Four cells, not five: the two
            below-zero counts are one question asked twice — how many were
            short, how many still are — so they read as a movement rather than
            as two unrelated numbers. Each cell now has room for its value AND
            a line of small print saying what the value is made of, which is
            what the long uppercase labels were straining to do on their own.

            The grid's own gap draws the dividers, so they land correctly at
            every breakpoint instead of only at the widest one. */}
        {/* The handoff gives the opening its own colour — a violet used
            nowhere else in the app, because "where the register starts" is not
            a warning, not a result and not money. It is a beginning, and it
            wanted a hue that says so. */}
        {__WEB__ && (() => {
          const moved = rows.reduce((t, r) => t + (Number(r.movement_closing) || 0), 0)
          const blanks = rows.length - stats.entered
          const line: { k: string; v: string; fg?: string }[] = [
            { k: 'Opens at', v: `${formatNum(stats.total)} MT`, fg: '#3D3179' },
            { k: 'Movements', v: `${formatNum(moved)} MT`, fg: moved < -0.0005 ? '#8C2F26' : '#0A1F17' },
            {
              k: 'Still negative',
              v: stats.stillShort ? String(stats.stillShort) : 'none',
              fg: stats.stillShort ? '#B3261E' : '#0B6B45'
            },
            { k: 'Not counted', v: blanks ? String(blanks) : 'none', fg: blanks ? '#8A5300' : '#0B6B45' }
          ]
          return (
            <button
              type="button"
              onClick={() => setOpenKpis((o) => !o)}
              aria-expanded={openKpis}
              className={cn(
                'flex h-[40px] w-full items-center gap-3 bg-white px-4 text-left transition-colors hover:bg-[#F8F6FE]',
                openKpis && 'border-b border-b-[#EDE9FB]'
              )}
            >
              <ChevronRight
                className={cn('h-4 w-4 shrink-0 text-[#5B4BA8] transition-transform', openKpis && 'rotate-90')}
              />
              <span className="shrink-0 text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5B4BA8]">
                Summary
              </span>
              {!openKpis && (
                <span className="no-scrollbar flex min-w-0 items-baseline gap-x-5 overflow-x-auto">
                  {line.map((f) => (
                    <span key={f.k} className="flex items-baseline gap-1.5 whitespace-nowrap">
                      <span className="text-[10.5px] font-bold uppercase tracking-[.08em] text-[#8FA79B]">{f.k}</span>
                      <span className="doc-ref text-[12.5px] font-bold" style={{ color: f.fg || '#0A1F17' }}>
                        {f.v}
                      </span>
                    </span>
                  ))}
                </span>
              )}
            </button>
          )
        })()}
        {(!__WEB__ || openKpis) && (
        <div
          className={cn(
            'grid grid-cols-2 gap-px border-t border-[#d9d2b8] bg-[#e6dfc4] lg:grid-cols-4',
            __WEB__ && '!border-t-[#D6CEF5] !bg-[#E7E0F7]',
            __WEB__ &&
              '!grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] !gap-2.5 !border-t-0 !bg-transparent !p-4'
          )}
        >
          {(__WEB__
            ? (() => {
                const moved = rows.reduce((t, r) => t + (Number(r.movement_closing) || 0), 0)
                const blanks = rows.length - stats.entered
                const shortNames = rows
                  .filter((r) => Number(r.shortfall) > 0.0005 && !answeredOf(Number(r.id)))
                  .map((r) => String(r.name))
                return [
                  {
                    accent: '#5B4BA8',
                    fg: '#3D3179',
                    label: 'Register opens at',
                    tip: 'The tank figure plus the work already in process, plus any adjustment. The register opens at this total, and the Day close screen shows the same total as the physical count for this date.',
                    value: <span>{formatNum(stats.total)}</span>,
                    unit: 'MT',
                    note:
                      `${stats.entered} of ${rows.length} products counted` +
                      (stats.value > 0 ? ` · ${formatINR(stats.value)}` : '')
                  },
                  {
                    accent: '#0B3D2E',
                    fg: moved < -0.0005 ? '#8C2F26' : '#0A1F17',
                    label: 'Movements since',
                    tip: 'Everything the register has booked after the opening date — purchases in, production, dispatches out. Where this is negative it is the hole the opening figures have to fill; a product consumed before it was ever booked in reads as stock the mill never had.',
                    value: <span>{formatNum(moved)}</span>,
                    unit: 'MT',
                    note: asOf ? `everything booked after ${formatDate(asOf)}` : 'pick the opening date first'
                  },
                  {
                    accent: '#B3261E',
                    fg: stats.stillShort ? '#B3261E' : '#0B6B45',
                    label: 'Still closing negative',
                    tip: 'How many products would STILL close below nil with what is typed right now. This is the number to drive to zero: while it is above zero, the register carries balances the mill never had.',
                    value: <span>{stats.stillShort}</span>,
                    unit: stats.stillShort === 1 ? 'product' : 'products',
                    note: shortNames.length
                      ? `drive this to nil: ${shortNames.slice(0, 3).join(', ')}${shortNames.length > 3 ? ` +${shortNames.length - 3} more` : ''}`
                      : 'every product closes at nil or above'
                  },
                  {
                    accent: '#C2700A',
                    fg: blanks ? '#8A5300' : '#0B6B45',
                    label: 'Not counted yet',
                    tip: 'Products with nothing entered at all. A blank is not the same as a counted nil: blank stays off the register entirely, while a typed 0 says the tank was looked at and found empty.',
                    value: <span>{blanks}</span>,
                    unit: blanks === 1 ? 'product' : 'products',
                    note: 'blank is not the same as a counted nil'
                  }
                ]
              })()
            : [
            {
              accent: '#5B4BA8',
              fg: '#3D3179',
              label: 'Opening total',
              tip: 'The tank figure plus the work already in process. The register opens at this total, and the Day close screen shows the same total as the physical count for this date.',
              value: <span className="text-[#1a2c56]">{formatNum(stats.total)}</span>,
              note:
                `${formatNum(stats.raw)} raw + ${formatNum(stats.pp)} in process` +
                (Math.abs(stats.adj) > 0.0005
                  ? ` ${stats.adj < 0 ? '−' : '+'} ${formatNum(Math.abs(stats.adj))} adjusted`
                  : '')
            },
            {
              accent: '#C2700A',
              fg: '#8A5300',
              label: 'Answered',
              tip: 'How many products have an opening entered — Raw or PP counts. A blank is not the same as zero: blank means not yet counted and stays off the register entirely.',
              value: (
                <span
                  className={cn(
                    stats.entered === 0
                      ? 'text-amber-700'
                      : stats.entered === rows.length
                        ? 'text-emerald-700'
                        : 'text-[#1a2c56]'
                  )}
                >
                  {stats.entered}
                  <span className="text-[15px] font-semibold text-muted-foreground"> / {rows.length}</span>
                </span>
              ),
              note: (
                <span className="block">
                  <span
                    className={cn(
                      'mb-1.5 flex h-1.5 overflow-hidden rounded-full bg-[#e6dfc4]',
                      __WEB__ && '!bg-[#E7E0F7]'
                    )}
                  >
                    <span
                      className={cn(
                        'h-full rounded-full transition-all',
                        stats.entered === rows.length ? 'bg-emerald-500' : 'bg-[#2c4a8c]'
                      )}
                      style={{ width: `${rows.length ? Math.round((stats.entered / rows.length) * 100) : 0}%` }}
                    />
                  </span>
                  {rows.length - stats.entered > 0
                    ? `${rows.length - stats.entered} still blank`
                    : 'every product counted'}
                </span>
              )
            },
            {
              accent: '#B3261E',
              fg: '#B3261E',
              label: 'Below zero',
              tip: 'Products the register would carry as a negative balance. The first number counts them on movements since the opening date alone — each has been consumed or dispatched more than it was booked in, which is the hole an opening figure is here to fill. The second counts how many would STILL close negative with what is typed right now, and is the one to drive to nil.',
              value: (
                <span className="flex items-baseline gap-2">
                  <span className={cn(Number(data?.negative_count) ? 'text-rose-700' : 'text-emerald-700')}>
                    {Number(data?.negative_count ?? 0)}
                  </span>
                  <span className="text-[15px] font-normal text-muted-foreground">→</span>
                  <span className={cn(stats.stillShort ? 'text-rose-700' : 'text-emerald-700')}>
                    {stats.stillShort}
                  </span>
                </span>
              ),
              note: 'to begin with → with what is typed'
            },
            {
              accent: '#12855A',
              fg: '#0B6B45',
              label: 'Opening value',
              tip: '(Raw + PP) × rate, summed. Only needed if the opening is to be posted to the ledger as well as the stock register; leave the rates blank otherwise.',
              value: <span className="text-[#1a2c56]">{formatINR(stats.value)}</span>,
              note: stats.value > 0 ? 'what the ledger would open at' : 'rates are optional — leave them blank to skip'
            }
          ]).map((k) => (
            <div
              key={k.label}
              className={cn(
                'bg-[#fffdf4] px-5 py-4',
                __WEB__ && '!rounded-[4px] !border !border-[#D6E2D6] !bg-white !px-3.5 !py-3'
              )}
              style={__WEB__ ? { borderTop: `3px solid ${k.accent}` } : undefined}
            >
              <div className="flex items-center gap-1">
                <span
                  className={cn(
                    'text-[10px] font-bold uppercase tracking-widest text-muted-foreground',
                    __WEB__ && '!text-[9.5px] !font-extrabold !tracking-[.13em] !text-[#5A6B62]'
                  )}
                >
                  {k.label}
                </span>
                <InfoTip text={k.tip} />
              </div>
              {/* text-inherit so the figure takes the card's own accent rather
                  than the navy each value carries for the desktop. */}
              <div
                className={cn(
                  'mt-1.5 text-[22px] font-bold leading-none tabular-nums',
                  __WEB__ && 'doc-ref !mt-1.5 !text-[21px] !tracking-[-0.03em] [&_span]:!text-inherit'
                )}
                style={__WEB__ ? { color: k.fg } : undefined}
              >
                {k.value}
                {__WEB__ && 'unit' in k && !!k.unit && (
                  <span className="ml-1.5 !text-[11px] !font-bold !text-[#5A6B62]" style={{ color: '#5A6B62' }}>
                    {k.unit}
                  </span>
                )}
              </div>
              <div
                className={cn(
                  'mt-2 text-[10.5px] leading-snug text-muted-foreground',
                  __WEB__ && '!mt-1 !text-[11.5px] !font-semibold !leading-[1.45] !text-[#5A6B62]'
                )}
              >
                {k.note}
              </div>
            </div>
          ))}
        </div>
        )}
      </div>

      {/* --------------------------------------------------- name clashes --
          One line per clash. The paragraph explaining what a clash means, and
          why merging would be wrong, is behind the (i) — it is the same
          sentence every time and does not need re-reading on every visit. */}
      {!__WEB__ && clashes.length > 0 && (
        <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2', __WEB__ && '!rounded-[4px] !border-[#F0DCB4] !border-l-4 !border-l-[#C2700A] !bg-[#FFFBF2]')}>
          <span className={cn('flex items-center gap-1.5 text-[12px] font-bold text-amber-900', __WEB__ && '!text-[12.5px] !font-extrabold !text-[#8A5300]')}>
            <AlertTriangle className="h-3.5 w-3.5" />
            {clashes.length === 1 ? 'One product name is' : `${clashes.length} product names are`} used twice
            <InfoTip
              className="text-amber-700 hover:text-amber-950"
              text="Where the categories differ these are two DIFFERENT products that happen to share a name — a raw oil and the finished oil made from it. They must not be merged: that would collapse what the mill buys into what it makes. Give one of each pair a clearer name so this sheet, and every report, can tell them apart."
            />
          </span>
          {clashes.map((cl) => (
            <span
              key={String(cl.key)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-white px-2.5 py-0.5 text-[11px]"
              title={`ids ${(cl.ids as number[]).join(' and ')}`}
            >
              <span className="font-semibold text-amber-900">{String(cl.names?.[0] ?? cl.key)}</span>
              <span className="text-muted-foreground">
                {(cl.categories as string[]).map((x) => CAT_LABEL[x] || x || '—').join(' · ')}
              </span>
              {!cl.same_category && (
                <Badge variant="warning" className="text-[10px]">Different goods</Badge>
              )}
            </span>
          ))}
        </div>
      )}

      {/* --------------------------------------------------------- filters */}
      <div className={cn('flex flex-wrap items-center gap-3 rounded-xl border border-[#e0d8bd] bg-white px-4 py-3 shadow-sm', __WEB__ && cn(SK_BAR, '!shadow-none'))}>
        <Input
          placeholder="Find a product…"
          className={cn('h-10 w-64 text-[13px]', __WEB__ && '!w-72')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {idleCount > 0 && (
          <button
            type="button"
            onClick={() => setHideIdle(!hideIdle)}
            title="Products with no movement since the opening date and no opening of their own"
            className={cn(
              'flex h-10 items-center gap-1.5 rounded-md border px-3 text-[12px] font-semibold',
              hideIdle ? 'border-[#1a2c56] bg-[#1a2c56] text-white' : 'bg-white text-[#1a2c56] hover:bg-muted',
              __WEB__ && (hideIdle ? '!rounded-[3px] !border-[#3D3179] !bg-[#3D3179]' : '!rounded-[3px] !border-[#D6CEF5] !text-[#3D3179] hover:!bg-[#F8F6FE]')
            )}
          >
            {hideIdle ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            {hideIdle ? `Show ${idleCount} with no movement` : `Hide ${idleCount} with no movement`}
          </button>
        )}
        {/* A statement of where the sheet stands, not a control. */}
        <div className="flex items-center gap-2 text-[12px]">
          <span className={cn('font-semibold text-[#1a2c56]', __WEB__ && '!text-[12.5px] !font-extrabold !text-[#0B3D2E]')}>
            {stats.entered} of {rows.length} filled in
          </span>
          {(() => {
            const need = rows.filter((r) => Number(r.shortfall) > 0.0005 && !answeredOf(Number(r.id))).length
            return need ? (
              <span className="rounded-md bg-rose-100 px-2 py-0.5 font-semibold text-rose-800">
                {need} still short
              </span>
            ) : (
              <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                nothing short
              </span>
            )
          })()}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {dirty && (
            <span className="flex items-center gap-1.5 rounded-md bg-amber-100 px-2.5 py-1 text-[11.5px] font-semibold text-amber-900">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              Unsaved changes
            </span>
          )}
          <Button onClick={save} disabled={saving || !dirty} className={cn('h-10 bg-[#1a2c56] px-5 hover:bg-[#24407e]', __WEB__ && SK_BTN_GO)}>
            {saving ? 'Saving…' : 'Save opening stock'}
          </Button>
        </div>
      </div>

      {/* ---------------------------------------------------------- sheet */}
      {shown.length > 0 && (
        <div className="-mb-1 flex justify-end">
          {(() => {
            const cats = (['raw', 'intermediate', 'finished'] as const).filter((c) => shown.some((r) => String(r.category) === c))
            const allFolded = cats.length > 0 && cats.every((c) => folded[c])
            return (
              <button
                type="button"
                onClick={() => setFold(Object.fromEntries(cats.map((c) => [c, !allFolded])))}
                className={cn(
                  'flex items-center gap-1 rounded-[3px] border px-2.5 py-1 text-[11px] font-bold text-muted-foreground hover:bg-muted',
                  __WEB__ && '!border-[#D6CEF5] !text-[#3D3179] hover:!bg-[#F8F6FE]'
                )}
              >
                {allFolded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                {allFolded ? 'Expand all' : 'Collapse all'}
              </button>
            )
          })()}
        </div>
      )}
      {(['raw', 'intermediate', 'finished'] as const).map((cat) => {
        const catRows = shown.filter((r) => String(r.category) === cat)
        if (!catRows.length) return null
        const isFolded = !!folded[cat]
        // THE SUB TOTAL. Tonnes only: a KG or PCS product's figure is real but
        // it is not tonnes, and adding it in is the "PCS logged as MT" mistake
        // the opening total above already refuses (see stats). Such rows are
        // named under the figure instead of being folded in.
        const sub = (() => {
          let moved = 0
          let raw = 0
          let pp = 0
          let adj = 0
          let total = 0
          let closes = 0
          let value = 0
          let counted = 0
          let other = 0
          for (const r of catRows) {
            const id = Number(r.id)
            if (answeredOf(id)) counted++
            if (String(r.uom || 'MT').toUpperCase() !== 'MT') {
              other++
              continue
            }
            const d = draft[id]
            moved += Number(r.movement_closing) || 0
            raw += Number(d?.qty) || 0
            pp += Number(d?.pp) || 0
            adj += Number(d?.adj) || 0
            total += openingOf(id)
            closes += projected(r)
            value += openingOf(id) * (Number(d?.rate) || 0)
          }
          return { moved, raw, pp, adj, total, closes, value, counted, other }
        })()
        return (
          <div key={cat} className={cn('overflow-hidden rounded-xl border border-[#d9d2b8] shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6CEF5] !shadow-none')}>
            <div
              role="button"
              tabIndex={0}
              aria-expanded={!isFolded}
              title={isFolded ? `Show the ${CAT_LABEL[cat]} products` : `Fold ${CAT_LABEL[cat]} away — its Sub total stays`}
              onClick={() => setFold({ ...folded, [cat]: !isFolded })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setFold({ ...folded, [cat]: !isFolded })
                }
              }}
              className={cn(
                'flex cursor-pointer select-none flex-wrap items-center justify-between gap-2 border-b border-[#d9d2b8] bg-[#f1ecd9] px-4 py-2.5 hover:brightness-[.98]',
                __WEB__ && '!border-b-[#D6CEF5] !bg-[#F8F6FE] hover:!bg-[#F1EEFD]'
              )}
            >
              <span className={cn('flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-widest text-[#1a2c56]', __WEB__ && '!text-[10px] !font-extrabold !tracking-[.16em] !text-[#3D3179]')}>
                {isFolded ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                {CAT_LABEL[cat]}
                {isFolded && (
                  <span className="ml-1 normal-case tracking-normal text-muted-foreground">
                    · {sub.counted}/{catRows.length} counted · opens at {formatNum(sub.total)} MT
                  </span>
                )}
              </span>
              <span className="flex items-center gap-3 text-[11px] tabular-nums text-muted-foreground">
                {/* What this section still owes, so a long sheet can be worked
                    section by section rather than only in total. */}
                {(() => {
                  const short = catRows.reduce(
                    (t, r) => t + Math.max(0, -(Number(r.movement_closing) + Number(draft[Number(r.id)]?.qty || 0))),
                    0
                  )
                  return short > 0.0005 ? (
                    <span className="font-semibold text-rose-700">still short {formatNum(short)}</span>
                  ) : (
                    <span className="font-semibold text-emerald-700">nothing short</span>
                  )
                })()}
                <span>
                  {catRows.length} {catRows.length === 1 ? 'product' : 'products'}
                </span>
              </span>
            </div>
            {/* w-full alone let the browser squeeze nine columns into
                whatever width it had, so on a laptop the figures crushed
                together instead of scrolling. A minimum width makes the card
                slide sideways instead — it still fills a wide screen, and the
                Note column takes any slack there is. */}
            <div className="overflow-x-auto">
              <table className={cn('ruled-cols w-full min-w-[1200px] bg-[#fffdf4] text-[13px]', __WEB__ && cn('sheet-violet !bg-white', '[&_input:focus]:!border-[#5B4BA8] [&_input:focus]:!ring-[#5B4BA8]/20 [&_input]:!rounded-[3px] [&_input]:!border-[#DCE7DB]'))}>
                <thead>
                  {/* What the sheet is actually asking, named once above the
                      columns: what has happened since that morning, what was
                      counted on it, and what the register therefore opens at. */}
                  {__WEB__ && (
                    <tr className="!bg-[#3D3179] text-left text-[11px] font-extrabold uppercase tracking-[.1em] text-[#C7BCF0]">
                      <th className="h-[30px] p-0" />
                      <th className="h-[30px] border-l border-l-white/20 bg-white/[.06] p-0 text-center">Since opening</th>
                      <th colSpan={3} className="h-[30px] border-l border-l-white/20 bg-white/10 p-0 text-center text-white">Counted that morning</th>
                      <th className="h-[30px] border-l border-l-white/20 bg-white/[.16] p-0 text-center font-extrabold text-white">Register opens at</th>
                      <th colSpan={3} className="h-[30px] border-l border-l-white/20 p-0" />
                    </tr>
                  )}
                  <tr className={cn('border-b border-[#e0d8bd] bg-[#faf6e8] text-left text-[10px] uppercase tracking-widest text-muted-foreground', __WEB__ && '!border-b-0 !bg-[#5B4BA8] !text-[12px] !font-extrabold !tracking-[.05em] !text-[#DAD2F5]')}>
                    <th className="pin-col min-w-[190px] px-3 py-2">Product</th>
                    <th className="w-[110px] px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        Moved since
                        <InfoTip text="Everything that has happened to this product SINCE the opening date — received, produced, consumed, sold, packed. Movements before that date are deliberately left out: that morning is the fresh start. They are still in the Book Stock register if you widen the period by hand. Negative here is exactly the hole the opening has to fill." />
                      </span>
                    </th>
                    <th className="w-[150px] px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        Raw
                        <InfoTip text="What was physically in the tanks that morning. Leave it blank if it has not been counted yet; enter 0 to state that it genuinely opened at nothing. The two are different, and only the second shows on the register." />
                      </span>
                    </th>
                    <th className="w-[110px] px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        PP (WIP)
                        <InfoTip text="Work already in process that morning — in the refinery, in a tanker on site, packed but not yet counted as finished. Counted separately from the tank, and the register opens at Raw + PP + Adj. The button beside the box breaks it down by vessel — bleacher, deo scrubber, filter press — with a With FFA / W/O FFA mark on each. Once a breakdown exists it is the only way in, so the register can never disagree with the count it came from." />
                      </span>
                    </th>
                    <th className="w-[110px] px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        Adj. MT
                        <InfoTip text="The correction between what was counted and what the stock card says — signed, so −2 takes two off the opening and +2 adds two. It is here so a disagreement can be stated without editing the figure that was actually measured: oil in a line rather than a vessel, a drum counted twice, a dip reading short of the card. It counts into the Total exactly like Raw and PP do." />
                      </span>
                    </th>
                    <th className={cn('w-[100px] bg-[#f4efdd] px-3 py-2 text-right', __WEB__ && '!bg-white/[.10]')}>
                      <span className="inline-flex items-center gap-1">
                        Total
                        <InfoTip text="Raw + PP + Adj. This is the figure the register actually opens at, and the same figure the Day close screen shows as the physical count for the opening date." />
                      </span>
                    </th>
                    <th className="w-[140px] px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        Rate
                        <InfoTip text="Cost per unit, needed only if the opening is to carry a value as well as a quantity. The chip beside the box offers the weighted-average cost the register already uses for this product." />
                      </span>
                    </th>
                    <th className="w-[130px] px-3 py-2 text-right">
                      <span className="inline-flex items-center gap-1">
                        Closes at
                        <InfoTip text="Total + everything moved since the opening date — what the register will read once this is saved. This is the figure that decides whether the entry is right: drive it to nil or above." />
                      </span>
                    </th>
                    <th className="min-w-[160px] px-3 py-2 text-left">
                      <span className="inline-flex items-center gap-1">
                        Note
                        <InfoTip text="Why this row reads the way it does — which tank was dipped, who counted it, what the adjustment is for. It is saved with the opening and is the only place that reasoning survives; a figure with no explanation is one nobody can check a year later. A note needs a figure to hang on: a row with a note but no Raw, PP or Adj is not an opening, so it is not kept." />
                      </span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(isFolded ? [] : catRows).map((r) => {
                    const id = Number(r.id)
                    const d = draft[id] || { qty: '', pp: '', adj: '', rate: '', note: '' }
                    const proj = projected(r)
                    const short = Number(r.shortfall)
                    const answered = answeredOf(id)
                    const rowTotal = openingOf(id)
                    const ppCount = Array.isArray(r.pp_lines) ? (r.pp_lines as Row[]).length : 0
                    return (
                      <tr
                        key={id}
                        data-opening-row={id}
                        className={cn(
                          'border-t border-[#f0ead2] transition-colors hover:bg-[#fbf6e4]',
                          // row-answered is read by .pin-col in main.css, which
                          // has to repaint the tint opaquely — see the note there.
                          answered && 'row-answered bg-emerald-50/40',
                          // The sheet's head is violet, so its rows are too —
                          // the beige belonged to the design this replaced.
                          __WEB__ && cn('!border-t-[#D6CEF5] hover:!bg-[#F8F6FE]', answered && '!bg-[#F3FAF5]')
                        )}
                      >
                        <td className="pin-col px-3 py-1.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            {/* A tick beside what is done, so a long sheet shows
                                its own progress as it is worked down. */}
                            {answered ? (
                              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                            ) : (
                              <span className="h-3.5 w-3.5 shrink-0" />
                            )}
                            {/* THE NAME IS THE WAY TO WHAT HAPPENED NEXT.
                                The register's product names come here to ask
                                where a figure started; this is the same trip
                                back — what the opening became once the month's
                                receipts, production and sales ran through it. */}
                            {onOpenProduct ? (
                              <button
                                type="button"
                                onClick={() => onOpenProduct(id)}
                                title={`Open ${String(r.name)} on the Book Stock register`}
                                className={cn(
                                  'text-left font-medium text-[#1a2c56] underline decoration-dotted underline-offset-[3px] transition-colors',
                                  __WEB__ &&
                                    '!text-[12.5px] !font-bold !text-[#0A1F17] !decoration-[#C3D2C6] hover:!text-[#5B4BA8] hover:!decoration-[#5B4BA8]'
                                )}
                              >
                                {String(r.name)}
                              </button>
                            ) : (
                              <span className={cn('font-medium text-[#1a2c56]', __WEB__ && '!text-[12.5px] !font-bold !text-[#0A1F17]')}>{String(r.name)}</span>
                            )}
                            {!__WEB__ && r.code ? (
                              <span className="doc-ref rounded bg-[#f1ecd9] px-1.5 text-[10.5px] text-muted-foreground">
                                {String(r.code)}
                              </span>
                            ) : null}
                            {short > 0.0005 && !answered && (
                              <Badge variant="destructive" className={cn('text-[10px]', __WEB__ && '!rounded-[2px] !border !border-[#F0D6D4] !bg-[#FDF3F2] !px-[6px] !py-[2px] !text-[9.5px] !font-extrabold !tracking-[.05em] !text-[#B3261E]')}>
                                {__WEB__ ? 'STILL SHORT' : 'Short'}
                              </Badge>
                            )}
                            {/* Blank and zero are different answers, and only
                                one of them means the tank was looked at. */}
                            {__WEB__ && !answered && (
                              <span className="rounded-[2px] bg-[#EAF0E9] px-[6px] py-[2px] text-[9.5px] font-extrabold tracking-[.05em] text-[#5A6B62]">
                                NOT COUNTED
                              </span>
                            )}
                          </div>
                          {/* Only when the name does not identify the row on
                              its own.
                              This line used to be under every product —
                              "CORN OIL · Raw · MT" beside a row already
                              headed CORN OIL — which is the same fact said
                              twice on forty rows to disambiguate the two that
                              need it. RPL appears in this mill once raw and
                              once finished, and THOSE two cannot be told
                              apart by name; everything else can. So the line
                              is kept for a clashing name and dropped for the
                              rest. */}
                          {__WEB__ && clashIds.has(Number(r.id)) && (
                            <div className="doc-ref mt-[3px] text-[10.5px] font-semibold text-[#5A6B62]">
                              {[r.code ? String(r.code) : null, CAT_LABEL[String(r.category)] || null, 'MT']
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          )}
                        </td>
                        <td
                          className={cn(
                            'whitespace-nowrap px-3 py-1.5 text-right tabular-nums',
                            Number(r.movement_closing) < -0.0005 ? 'font-semibold text-rose-700' : 'text-muted-foreground',
                            __WEB__ && cn('doc-ref !text-[12.5px] !font-bold', SK_VRULE, '!bg-[#FCFDFB]')
                          )}
                        >
                          {formatNum(r.movement_closing)}
                          {/* A bare negative here is the most misread figure on
                              the page: it is not a loss, it is the size of the
                              opening this row still needs. Naming it is the
                              difference between "something is wrong" and "type
                              this much". */}
                          {__WEB__ && (
                            <span className="mt-[2px] block text-[9px] font-extrabold uppercase tracking-[.06em] text-[#8FA79B]">
                              {Number(r.movement_closing) < -0.0005 ? 'the hole to fill' : 'net added'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center justify-end gap-1.5">
                            {/* The shortfall is the smallest opening that clears the
                                negative — offered, never applied on its own, because it
                                is a floor and not a count. */}
                            {short > 0.0005 && !answered && (
                              <button
                                type="button"
                                title={`Fill the ${formatNum(short)} needed to reach zero — then correct it to the counted figure`}
                                className="shrink-0 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10.5px] font-medium text-sky-800 hover:bg-sky-100"
                                onClick={() => setField(id, 'qty', String(short))}
                              >
                                {formatNum(short)}
                              </button>
                            )}
                            {/* Locked while tanks are listed: Raw is their sum,
                                and two places to type it is how they disagree. */}
                            <input
                              inputMode="decimal"
                              readOnly={!!d.tanks?.length}
                              title={d.tanks?.length ? `${d.tanks.length} tank${d.tanks.length === 1 ? '' : 's'} add up to this — open them to change it` : undefined}
                              className={cn(
                                'doc-ref h-8 w-[84px] rounded-md border px-2 text-right text-[13px] tabular-nums outline-none focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20',
                                d.tanks?.length ? 'cursor-default bg-muted/60 font-semibold' : 'bg-white'
                              )}
                              value={d.qty}
                              onChange={(e) => setField(id, 'qty', e.target.value.replace(/[^0-9.]/g, ''))}
                            />
                            <RawTanks
                              product={String(r.name)}
                              uom={String(r.uom || 'MT')}
                              lines={d.tanks || []}
                              rawNow={d.qty}
                              names={tankNames}
                              onChange={(lines) => setTanks(id, lines)}
                            />
                          </div>
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center justify-end gap-1">
                            {/* Locked once a breakdown exists. Two places to
                                type the same figure is how a register ends up
                                disagreeing with the count it was made from, so
                                while the stages are there they are the only
                                way in. */}
                            <input
                              inputMode="decimal"
                              placeholder="0"
                              readOnly={ppCount > 0}
                              title={
                                ppCount > 0
                                  ? `${ppCount} stage${ppCount === 1 ? '' : 's'} add up to this - open the breakdown to change it`
                                  : undefined
                              }
                              className={cn(
                                'doc-ref h-8 w-[74px] rounded-md border px-2 text-right text-[13px] tabular-nums outline-none placeholder:text-muted-foreground/50 focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20',
                                ppCount > 0 ? 'cursor-default bg-muted/60 font-semibold' : 'bg-white'
                              )}
                              value={d.pp}
                              onChange={(e) => setField(id, 'pp', e.target.value.replace(/[^0-9.]/g, ''))}
                            />
                            <button
                              type="button"
                              title={
                                ppCount > 0
                                  ? `PP is made of ${ppCount} stage${ppCount === 1 ? '' : 's'} - open the breakdown`
                                  : 'Break PP down by stage - bleacher, deo scrubber, filter press...'
                              }
                              onClick={() => setPpRow(r)}
                              className={cn(
                                'flex h-8 shrink-0 items-center gap-0.5 rounded-md border px-1.5 text-[10.5px] font-bold transition-colors',
                                ppCount > 0
                                  ? 'border-[#5B4BA8]/40 bg-[#EDE9FB] text-[#3D3179] hover:bg-[#E1DAF8]'
                                  : 'border-input bg-white text-muted-foreground hover:bg-muted'
                              )}
                            >
                              <Layers className="h-3.5 w-3.5" />
                              {ppCount > 0 ? ppCount : null}
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center justify-end">
                            {/* The only quantity box on this sheet that takes a
                                minus sign — a correction that takes stock OFF
                                the count is the ordinary case, so the filter
                                has to let one through. */}
                            <input
                              inputMode="decimal"
                              placeholder="0"
                              className={cn(
                                'doc-ref h-8 w-[84px] rounded-md border bg-white px-2 text-right text-[13px] tabular-nums outline-none placeholder:text-muted-foreground/50 focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20',
                                (Number(d.adj) || 0) < 0 && 'text-rose-700'
                              )}
                              value={d.adj}
                              onChange={(e) =>
                                setField(
                                  id,
                                  'adj',
                                  e.target.value.replace(/[^0-9.-]/g, '').replace(/(?!^)-/g, '')
                                )
                              }
                            />
                          </div>
                        </td>
                        <td
                          className={cn(
                            'whitespace-nowrap bg-[#faf6e8] px-3 py-1.5 text-right font-semibold tabular-nums',
                            answered ? 'text-[#1a2c56]' : 'text-muted-foreground/60',
                            __WEB__ && cn('!bg-[#F3F0FC]', answered ? '!text-[#3D3179]' : '!text-[#8CA396]')
                          )}
                        >
                          {answered ? formatNum(rowTotal) : '—'}
                        </td>
                        <td className="px-3 py-1.5">
                          <div className="flex items-center justify-end gap-1.5">
                            {Number(r.suggested_rate) > 0 && d.rate === '' && (
                              <button
                                type="button"
                                title="Weighted-average cost the register already values this product at"
                                className="shrink-0 rounded border px-1.5 py-0.5 text-[10.5px] text-muted-foreground hover:bg-muted"
                                onClick={() => setField(id, 'rate', String(r.suggested_rate))}
                              >
                                {formatNum(r.suggested_rate)}
                              </button>
                            )}
                            <input
                              inputMode="decimal"
                              className="doc-ref h-8 w-[92px] rounded-md border bg-white px-2 text-right text-[13px] tabular-nums outline-none focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20"
                              value={d.rate}
                              onChange={(e) => setField(id, 'rate', e.target.value.replace(/[^0-9.]/g, ''))}
                            />
                          </div>
                        </td>
                        <td
                          className={cn(
                            'whitespace-nowrap px-3 py-1.5 text-right font-bold tabular-nums',
                            proj < -0.0005 ? 'text-rose-700' : answered ? 'text-emerald-700' : 'text-muted-foreground'
                          )}
                        >
                          {formatNum(proj)}
                          {proj < -0.0005 ? (
                            <div className="text-[10.5px] font-normal text-rose-600">
                              still short {formatNum(-proj)}
                            </div>
                          ) : answered ? (
                            <div className="text-[10.5px] font-normal text-emerald-600">accounted for</div>
                          ) : null}
                        </td>
                        <td className="px-3 py-1.5">
                          <input
                            className="h-8 w-full min-w-[140px] rounded-md border bg-white px-2 text-[12.5px] outline-none placeholder:text-muted-foreground/50 focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20"
                            placeholder={
                              (Number(d.adj) || 0) !== 0 ? 'why the adjustment?' : 'tank, counter, anything worth recording'
                            }
                            value={d.note}
                            onChange={(e) => setField(id, 'note', e.target.value)}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr
                    className={cn(
                      'border-t-2 border-[#d9d2b8] bg-[#f4efdd] text-[12.5px] font-bold tabular-nums text-[#1a2c56]',
                      __WEB__ && '!border-t-[#C7BCF0] !bg-[#EDE9FB] !text-[#3D3179]'
                    )}
                  >
                    <td className="pin-col px-3 py-2">
                      <div className="text-[11px] font-extrabold uppercase tracking-[.08em]">{CAT_LABEL[cat]} · Sub total</div>
                      <div className="text-[10.5px] font-semibold normal-case tracking-normal text-muted-foreground">
                        {sub.counted} of {catRows.length} counted
                        {sub.other > 0 ? ` · ${sub.other} not in MT left out` : ''}
                      </div>
                    </td>
                    <td className={cn('whitespace-nowrap px-3 py-2 text-right', sub.moved < -0.0005 && 'text-rose-700')}>{formatNum(sub.moved)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">{formatNum(sub.raw)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">{formatNum(sub.pp)}</td>
                    <td className={cn('whitespace-nowrap px-3 py-2 text-right', sub.adj < -0.0005 && 'text-rose-700')}>{formatNum(sub.adj)}</td>
                    <td className={cn('whitespace-nowrap bg-[#efe8d0] px-3 py-2 text-right', __WEB__ && '!bg-[#E1DAF8]')}>{formatNum(sub.total)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right" title="The opening's value at the rates entered — Total × Rate, row by row">
                      {sub.value > 0.005 ? formatINR(sub.value) : '—'}
                    </td>
                    <td className={cn('whitespace-nowrap px-3 py-2 text-right', sub.closes < -0.0005 ? 'text-rose-700' : 'text-emerald-700')}>
                      {formatNum(sub.closes)}
                    </td>
                    <td className="px-3 py-2" />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )
      })}

      {!shown.length && (
        <div className="rounded-md border border-dashed py-12 text-center text-sm text-muted-foreground">
          {hideIdle && !search.trim() ? 'Every product here has no movement and no opening — Show them to see the list.' : 'No product matches that search.'}
        </div>
      )}

      <p className="text-[11.5px] leading-relaxed text-muted-foreground">
        Blank means <b>not yet counted</b>; <span className="doc-ref">0</span> means it genuinely
        opened at nothing. Hover any heading for what it holds.
      </p>

      {/* EVERY COUNT EVER STRUCK HERE.
          Saving against a new date does not overwrite the last count — it
          takes over from it, and the one it replaced stays readable below.
          The register, and every page that opens its period from it, follows
          whichever count is in force. */}
      {sets.length > 0 && (
        <div className={cn('overflow-hidden rounded-xl border shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6CEF5] !shadow-none')}>
          <div className={cn('flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2.5', __WEB__ && '!border-b-[#D6CEF5] !bg-[#EDE9FB] !px-4 !py-2.5')}>
            <HistoryIcon className={cn('h-4 w-4 text-muted-foreground', __WEB__ && '!text-[#3D3179]')} />
            <span className={cn('text-[11px] font-semibold uppercase tracking-wide text-muted-foreground', __WEB__ && '!text-[11px] !font-extrabold !tracking-[.09em] !text-[#3D3179]')}>
              Openings struck here
            </span>
            <span className="min-w-0 flex-1" />
            <span className={cn('text-[10.5px] font-semibold text-muted-foreground', __WEB__ && '!text-[#8478C4]')}>
              {sets.length === 1 ? 'one count' : `${sets.length} counts`} · nothing is ever removed
            </span>
          </div>
          {sets.map((h) => {
            const id = Number(h.id)
            const on = openSet === id
            return (
              <div key={id} className={cn('border-b last:border-b-0', __WEB__ && '!border-b-[#EDE9FB]')}>
                <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => void showSet(id)}
                    className={cn('flex min-w-0 flex-1 items-center gap-2 text-left', __WEB__ && 'hover:opacity-80')}
                  >
                    {on ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
                    <span className="doc-ref text-[12.5px] font-bold">{formatDate(String(h.as_of))}</span>
                    {!!h.is_current && (
                      <span className={cn('rounded-[2px] bg-emerald-100 px-1.5 py-[1px] text-[10px] font-extrabold uppercase tracking-[.06em] text-emerald-800', __WEB__ && '!bg-[#E9F5EE] !text-[#0B6B45]')}>
                        in force
                      </span>
                    )}
                    <span className="truncate text-[11px] font-semibold text-muted-foreground">
                      {Number(h.products)} {Number(h.products) === 1 ? 'product' : 'products'} ·{' '}
                      {formatNum(Number(h.total_qty))} MT
                      {Number(h.revisions) > 1 ? ` · corrected ${Number(h.revisions) - 1}×` : ''}
                      {h.created_by_name ? ` · ${String(h.created_by_name)}` : ''}
                    </span>
                  </button>
                  {/* Offered, never applied — see loadSet. */}
                  {!h.is_current && (
                    <button
                      type="button"
                      disabled={setBusy || saving}
                      onClick={() => {
                        void window.api.stockOpening
                          .setLines(id)
                          .then((l) => loadSet(l, String(h.as_of)))
                          .catch((e) => toast.error(errText(e)))
                      }}
                      title="Put these figures back in the sheet. Nothing changes until you pick a date and Save."
                      className={cn('shrink-0 rounded-[3px] border px-2 py-1 text-[11px] font-bold disabled:opacity-40', __WEB__ && '!border-[#C7BCF0] !text-[#3D3179] hover:!bg-[#EDE9FB]')}
                    >
                      Use these figures
                    </button>
                  )}
                </div>
                {on && (
                  <div className={cn('border-t bg-muted/20 px-4 py-2', __WEB__ && '!border-t-[#EDE9FB] !bg-[#FAF9FE]')}>
                    {setBusy && setLines.length === 0 ? (
                      <div className="py-3 text-center text-[11.5px] text-muted-foreground">Reading that count…</div>
                    ) : setLines.length === 0 ? (
                      <div className="py-3 text-center text-[11.5px] text-muted-foreground">
                        That count recorded no products.
                      </div>
                    ) : (
                      <table className="w-full text-[11.5px]">
                        <thead>
                          <tr className="text-left text-[10px] font-extrabold uppercase tracking-[.07em] text-muted-foreground">
                            <th className="py-1">Product</th>
                            <th className="py-1 text-right">In tank</th>
                            <th className="py-1 text-right">In process</th>
                            <th className="py-1 text-right">Adjustment</th>
                            <th className="py-1 text-right">Opened at</th>
                          </tr>
                        </thead>
                        <tbody>
                          {setLines.map((l) => {
                            // WHICH VESSEL HELD WHAT, THAT MORNING.
                            //
                            // Re-dating an opening empties the live breakdown,
                            // so this is where those vessels live afterwards —
                            // and a blend is argued about by its FFA, not by
                            // its tonnage, which is the part worth keeping.
                            const vessels = (l.pp_lines as Row[]) || []
                            return (
                              <Fragment key={Number(l.product_id)}>
                                <tr className={cn('border-t', __WEB__ && '!border-t-[#EDE9FB]')}>
                                  <td className="py-1 font-semibold">{String(l.product_name)}</td>
                                  <td className="py-1 text-right tabular-nums">
                                    {formatNum(Number(l.qty))}
                                    {Array.isArray(l.raw_tanks) && (l.raw_tanks as Row[]).length > 0 && (
                                      <div className="text-[10px] font-semibold text-muted-foreground">
                                        {(l.raw_tanks as Row[]).map((tk) => `${String(tk.tank || '—')} ${formatNum(Number(tk.qty))}`).join(' · ')}
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-1 text-right tabular-nums">{formatNum(Number(l.pp_qty))}</td>
                                  <td className="py-1 text-right tabular-nums">{formatNum(Number(l.adj_qty))}</td>
                                  <td className="py-1 text-right font-bold tabular-nums">
                                    {formatNum(Number(l.qty) + Number(l.pp_qty) + Number(l.adj_qty))} {String(l.uom)}
                                  </td>
                                </tr>
                                {vessels.length > 0 && (
                                  <tr>
                                    <td />
                                    <td colSpan={4} className="pb-1.5 pt-0.5">
                                      <div className="flex flex-wrap justify-end gap-1.5">
                                        {vessels.map((v) => (
                                          <span
                                            key={Number(v.stage_id)}
                                            className={cn(
                                              'rounded-[2px] border px-1.5 py-[1px] text-[10px] font-semibold',
                                              __WEB__
                                                ? '!border-[#D6CEF5] !bg-[#F6F3FE] !text-[#3D3179]'
                                                : 'border-muted bg-muted/40 text-muted-foreground'
                                            )}
                                          >
                                            {v.reference ? `${v.reference} · ` : ''}{String(v.stage_name)} {formatNum(Number(v.qty))}
                                            {v.ffa ? (
                                              <span className="opacity-70"> · {String(v.ffa)} FFA</span>
                                            ) : null}
                                          </span>
                                        ))}
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            )
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      <PpBreakdown
        version={String(data?.version || '')}
        product={ppRow}
        open={!!ppRow}
        onOpenChange={(o) => !o && setPpRow(null)}
        onSaved={applyPp}
      />
    </div>
  )
}

function StatCard({ label, value, tone }: { label: string; value: string; tone?: string }): React.JSX.Element {
  // Same parchment-and-navy ledger palette as the count sheet below it.
  return (
    <div className="rounded-md border border-[#d9d2b8] bg-[#fffdf4] px-3 py-2 shadow-sm">
      <div className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className={cn('mt-0.5 text-[16px] font-bold tabular-nums text-[#1a2c56]', tone)}>{value}</div>
    </div>
  )
}

// The two work-sections of the day-close sheet — one person owns each. Actual
// value is auto-valued at the weighted-average cost (never hand-typed).
const DAY_SECTIONS: Array<{ key: string; title: string; cats: string[] }> = [
  { key: 'raw-intermediate', title: 'Raw + Intermediate', cats: ['raw', 'intermediate'] },
  { key: 'finished', title: 'Finished', cats: ['finished'] }
]

// Daily physical-count sheet: enter actual closing stock and compare with the
// computed book stock to see the difference (for tally / reconciliation). Split
// into two owners — Raw/Intermediate and Finished — each with its own protected
// Excel download/upload; actual value = actual qty × weighted-average cost.
function DayClose({ onOpenRecord }: { onOpenRecord?: (target: 'orders' | 'sales', id: number, from?: { companyId?: number }) => void }): React.JSX.Element {
  const [date, setDate] = useState(todayISO())
  // The sheet is one day by nature — you cannot type a week's count into it —
  // so a range cannot narrow the sheet. What a range IS good for is the run of
  // closings: whether every day this month was closed, and where the
  // differences fell. That is a panel of its own, and picking a day in it jumps
  // the sheet to that day.
  const [histOpen, setHistOpen] = useState(false)
  const [histFrom, setHistFrom] = useState(() => `${todayISO().slice(0, 8)}01`)
  const [histTo, setHistTo] = useState(todayISO())
  const [hist, setHist] = useState<Row[] | null>(null)
  const [histBusy, setHistBusy] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [section, setSection] = useState<string>(DAY_SECTIONS[0].key)

  const load = useCallback(async (background = false) => {
    // Skipped on a live refresh: raising the spinner here is what made the
    // page blink every few seconds. The rows already on screen stay until the
    // new ones arrive. See useLiveRefresh.
    if (!background) setLoading(true)
    setRows(await window.api.stockCount.sheet(date))
    setLoading(false)
  }, [date])

  useEffect(() => {
    load()
  }, [load])

  const loadHistory = useCallback(async () => {
    setHistBusy(true)
    try {
      setHist(await window.api.stockCount.history(histFrom, histTo))
    } catch (e) {
      toast.error(errText(e))
      setHist([])
    } finally {
      setHistBusy(false)
    }
  }, [histFrom, histTo])

  useEffect(() => {
    if (histOpen) void loadHistory()
  }, [histOpen, loadHistory])

  function setField(pid: number, key: string, value: unknown): void {
    setRows((rs) => rs.map((r) => (r.product_id === pid ? { ...r, [key]: value } : r)))
  }

  const rateOf = (r: Row): number => Number(r.rate) || 0
  // The physical count is Raw qty (actual_qty) + PP combined — that's what
  // actually exists on the ground, so valuation and the book/actual
  // reconciliation both run off the combined total, not Raw alone.
  const totalOf = (r: Row): number => (Number(r.actual_qty) || 0) + (Number(r.pp_qty) || 0)
  const actualValueOf = (r: Row): number => totalOf(r) * rateOf(r)
  // ACTUAL − BOOK. What was counted, less what the books say should be there:
  // a shortfall reads negative, a surplus positive. It was book − actual, the
  // opposite sign to the phone's count sheet, so one shortage read +2 on the
  // desktop and −2 on the phone.
  const diffOf = (r: Row): number => totalOf(r) - Number(r.book_qty || 0)

  // Fill the sheet from the last count taken before this date — for the days
  // the plant is shut, when the stock on the ground has not moved.
  //
  // It fills the form, it does NOT save: a shutdown day is still a day someone
  // is asserting a figure for, so it goes in front of them first and is only
  // recorded when they press Save. Rows already filled in are left alone, so a
  // partly-counted sheet is never overwritten by yesterday's numbers.
  const [carrying, setCarrying] = useState(false)
  async function carryForward(): Promise<void> {
    setCarrying(true)
    try {
      const prev = await window.api.stockCount.previous(date)
      if (!prev.source_date) {
        toast.error('No earlier day close on file to copy from')
        return
      }
      const by = new Map(prev.items.map((i) => [Number(i.product_id), i]))
      let filled = 0
      let kept = 0
      setRows((rs) =>
        rs.map((r) => {
          const src = by.get(Number(r.product_id))
          if (!src) return r
          const hasActual = r.actual_qty !== '' && r.actual_qty != null
          const hasPp = r.pp_qty !== '' && r.pp_qty != null
          if (hasActual || hasPp) {
            kept += 1
            return r
          }
          if (src.actual_qty == null && src.pp_qty == null) return r
          filled += 1
          return {
            ...r,
            actual_qty: src.actual_qty == null ? r.actual_qty : src.actual_qty,
            pp_qty: src.pp_qty == null ? r.pp_qty : src.pp_qty
          }
        })
      )
      if (!filled) {
        toast.error(
          kept
            ? `Every counted row is already filled in — nothing copied from ${formatDate(prev.source_date)}`
            : `Nothing to copy from ${formatDate(prev.source_date)}`
        )
        return
      }
      toast.success(
        `Filled ${filled} ${filled === 1 ? 'row' : 'rows'} from ${formatDate(prev.source_date)}` +
          (kept ? ` · ${kept} already filled, left as they were` : '') +
          ' — check them and Save'
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCarrying(false)
    }
  }

  async function save(): Promise<void> {
    setSaving(true)
    try {
      const res = await window.api.stockCount.save(date, rows)
      toast.success(`Saved ${res.count} actual ${res.count === 1 ? 'count' : 'counts'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  // Merge an uploaded sheet into this section's rows and SAVE it straight away —
  // an uploaded count sheet is meant to be recorded, so it must not sit unsaved
  // in the grid (where a reload or date change would silently discard it).
  async function applyImport(
    cats: string[],
    parsed: Array<{ product_id?: number; name?: string; actual_qty?: string; pp_qty?: string; note?: string }>
  ): Promise<{ applied: number; saved: number }> {
    const byId = new Map<string, (typeof parsed)[number]>()
    const byName = new Map<string, (typeof parsed)[number]>()
    for (const p of parsed) {
      if (p.product_id != null) byId.set(String(p.product_id), p)
      if (p.name) byName.set(p.name.trim().toLowerCase(), p)
    }
    let applied = 0
    const merged = rows.map((r) => {
      if (!cats.includes(String(r.category))) return r
      const p = byId.get(String(r.product_id)) || byName.get(String(r.name).toLowerCase())
      if (!p) return r
      const hasQty = p.actual_qty != null && p.actual_qty !== ''
      const hasPp = p.pp_qty != null && p.pp_qty !== ''
      const hasNote = p.note != null && p.note !== ''
      if (!hasQty && !hasNote) return r
      applied++
      return {
        ...r,
        actual_qty: hasQty ? p.actual_qty : r.actual_qty,
        pp_qty: hasPp ? p.pp_qty : r.pp_qty,
        note: hasNote ? p.note : r.note
      }
    })
    setRows(merged)
    const res = await window.api.stockCount.save(date, merged)
    await load()
    return { applied, saved: res.count }
  }

  return (
    <div className="space-y-5">
      {/* Date and section sit on one line — both pick what the sheet below
          shows, so they belong together rather than stacked apart. */}
      <Tabs value={section} onValueChange={setSection}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">Closing date</Label>
              {/* Stepped, because a day close is read one day after another and
                  re-picking from a calendar each time is the slow way to do it. */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="Previous day"
                  onClick={() => setDate(shiftDate(date, -1))}
                  className={cn('flex h-9 w-7 shrink-0 items-center justify-center rounded-md border bg-white hover:bg-muted', __WEB__ && '!h-[38px] !w-[30px] !rounded-[4px] !border-[#C3D2C6] !text-[#33473E] hover:!bg-[#EAF0E9]')}
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <DatePicker max={todayISO()} value={date} onChange={(v) => setDate(v || todayISO())} className="w-40" />
                <button
                  type="button"
                  title="Next day"
                  disabled={date >= todayISO()}
                  onClick={() => setDate(shiftDate(date, 1))}
                  className="flex h-9 w-7 shrink-0 items-center justify-center rounded-md border bg-white hover:bg-muted disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                {date !== todayISO() && (
                  <Button variant="outline" className="h-9 px-2 text-xs" onClick={() => setDate(todayISO())}>
                    Today
                  </Button>
                )}
                <Button
                  variant={histOpen ? 'default' : 'outline'}
                  className="h-9 gap-1 px-2 text-xs"
                  title="Which days have been closed over a period, and how each came out"
                  onClick={() => setHistOpen((o) => !o)}
                >
                  <CalendarRange className="h-3.5 w-3.5" /> Date range
                </Button>
              </div>
            </div>
            <TabsList className={cn(__WEB__ && SK_SEG)}>
              {DAY_SECTIONS.map((s) => (
                <TabsTrigger key={s.key} value={s.key} className={cn(__WEB__ && SK_TAB)}>{s.title}</TabsTrigger>
              ))}
            </TabsList>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => void carryForward()}
              disabled={carrying || saving || loading}
              title="Plant shut? Fill this sheet from the last day close before this date, then check and save"
            >
              <Copy className="h-4 w-4" /> {carrying ? 'Copying…' : 'Same as previous day'}
            </Button>
            <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save day close'}</Button>
          </div>
        </div>
        {histOpen && (
          <div className="mt-4 overflow-hidden rounded-lg border border-[#d9d2b8] bg-[#fffdf4]">
            <div className="flex flex-wrap items-end gap-3 border-b border-[#e5dfc8] bg-[#f7f4e8] px-3 py-2">
              <div className="flex flex-col gap-1">
                <Label className="text-[10px] uppercase tracking-wide text-muted-foreground">From</Label>
                <DatePicker value={histFrom} max={histTo} onChange={(v) => setHistFrom(v || histFrom)} className="h-8 w-36 text-[12px]" />
              </div>
              <div className="flex flex-col gap-1">
                <Label className="text-[10px] uppercase tracking-wide text-muted-foreground">To</Label>
                <DatePicker value={histTo} min={histFrom} max={todayISO()} onChange={(v) => setHistTo(v || histTo)} className="h-8 w-36 text-[12px]" />
              </div>
              {/* The periods actually asked for, rather than making the user
                  count back to the first of the month every time. */}
              {(
                [
                  ['This month', `${todayISO().slice(0, 8)}01`, todayISO()],
                  ['Last 7 days', shiftDate(todayISO(), -6), todayISO()],
                  ['Last 30 days', shiftDate(todayISO(), -29), todayISO()]
                ] as const
              ).map(([label, f, t]) => (
                <Button
                  key={label}
                  variant="outline"
                  className="h-8 bg-white px-2 text-[11px]"
                  onClick={() => { setHistFrom(f); setHistTo(t) }}
                >
                  {label}
                </Button>
              ))}
              <span className="ml-auto text-[11px] text-muted-foreground">
                {histBusy ? 'Loading…' : `${(hist || []).length} day${(hist || []).length === 1 ? '' : 's'} closed in this period`}
              </span>
            </div>
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-[13px]">
                <thead className="sticky top-0 bg-[#f1ecd9]">
                  <tr className="text-left text-[10px] uppercase tracking-widest text-muted-foreground">
                    <th className="px-3 py-1.5">Closing date</th>
                    <th className="px-3 py-1.5 text-right">Products</th>
                    <th className="px-3 py-1.5 text-right">Mismatches</th>
                    <th className="px-3 py-1.5 text-right">Net difference</th>
                    <th className="px-3 py-1.5 text-right">Actual value</th>
                    <th className="px-3 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {(hist || []).length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">
                        {histBusy ? 'Loading…' : 'No day close saved in this period.'}
                      </td>
                    </tr>
                  ) : (
                    (hist || []).map((h) => {
                      // net_diff comes back book − actual; turned to actual −
                      // book here, the sheet's own sign.
                      const diff = -(Number(h.net_diff) || 0)
                      const mis = Number(h.mismatches) || 0
                      return (
                        <tr
                          key={String(h.count_date)}
                          className={cn(
                            'cursor-pointer border-b border-dotted hover:bg-amber-50',
                            String(h.count_date) === date && 'bg-amber-100/70'
                          )}
                          style={{ borderColor: '#e5dfc8' }}
                          onClick={() => setDate(String(h.count_date))}
                          title="Open this day in the sheet"
                        >
                          <td className="px-3 py-1.5 font-medium tabular-nums">{formatDate(h.count_date)}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums">{formatNum(h.products)}</td>
                          <td className={cn('px-3 py-1.5 text-right tabular-nums', mis > 0 && 'font-semibold text-rose-700')}>
                            {mis || '—'}
                          </td>
                          <td className={cn('px-3 py-1.5 text-right tabular-nums', Math.abs(diff) > 0.0005 && 'font-semibold text-rose-700')}>
                            {Math.abs(diff) > 0.0005 ? formatNum(diff) : '—'}
                          </td>
                          <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{formatINR(h.actual_value)}</td>
                          <td className="px-3 py-1.5 text-right text-[11px] text-muted-foreground">open →</td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
            <div className="border-t border-[#e5dfc8] bg-[#f7f4e8] px-3 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
              One row per day that has a close saved. A date missing from this list was never closed — which is the
              thing a single-day sheet cannot tell you. Click a row to open that day.
            </div>
          </div>
        )}
        {DAY_SECTIONS.map((s) => (
          <TabsContent key={s.key} value={s.key} className="mt-4">
            <DayCloseSection
              section={s}
              date={date}
              loading={loading}
              rows={rows.filter((r) => s.cats.includes(r.category))}
              setField={setField}
              onImport={applyImport}
              rateOf={rateOf}
              actualValueOf={actualValueOf}
              diffOf={diffOf}
              totalOf={totalOf}
              onOpenRecord={onOpenRecord}
            />
          </TabsContent>
        ))}
      </Tabs>

      <p className="text-xs text-muted-foreground">
        Book qty is the system-computed stock (received + produced − consumed − sold). Total = Raw qty + PP, the actual
        physical count. Difference = total − book (actual − book); a negative value means physical stock is short of the books. Actual
        value is valued automatically at the weighted-average cost (rate × total). Download a protected Excel per
        section — only the Raw qty, PP and Note cells are editable — hand it to the person counting, then upload it
        back — uploading records the counts immediately.
      </p>
    </div>
  )
}

// One section (Raw+Intermediate or Finished): its own download/upload + grid.
function DayCloseSection({
  section,
  date,
  loading,
  rows,
  setField,
  onImport,
  rateOf,
  actualValueOf,
  diffOf,
  totalOf,
  onOpenRecord
}: {
  section: { key: string; title: string; cats: string[] }
  date: string
  loading: boolean
  rows: Row[]
  setField: (pid: number, key: string, value: unknown) => void
  onImport: (cats: string[], parsed: Array<{ product_id?: number; name?: string; actual_qty?: string; pp_qty?: string; note?: string }>) => Promise<{ applied: number; saved: number }>
  rateOf: (r: Row) => number
  actualValueOf: (r: Row) => number
  diffOf: (r: Row) => number
  totalOf: (r: Row) => number
  onOpenRecord?: (target: 'orders' | 'sales', id: number, from?: { companyId?: number }) => void
}): React.JSX.Element {
  const fileRef = useRef<HTMLInputElement>(null)

  const counted = rows.filter((r) => (r.actual_qty !== null && r.actual_qty !== '') || (r.pp_qty !== null && r.pp_qty !== ''))
  const totalDiff = counted.reduce((s, r) => s + diffOf(r), 0)
  const totalActualValue = rows.reduce((s, r) => s + actualValueOf(r), 0)
  const mismatches = counted.filter((r) => Math.abs(diffOf(r)) > 0.0005).length

  async function onDownload(): Promise<void> {
    try {
      await downloadDayCloseExcel(rows, section, date)
      toast.success(`Downloaded the protected ${section.title} sheet`)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  // Upload a filled Excel — match by Product ID (or name) into this section's rows.
  async function onUpload(file: File | undefined): Promise<void> {
    if (!file) return
    try {
      const parsed = await parseDayCloseExcel(file)
      if (!parsed.length) {
        toast.error('No data rows found in the file')
        return
      }
      const byId = new Map<string, (typeof parsed)[number]>()
      const byName = new Map<string, (typeof parsed)[number]>()
      for (const p of parsed) {
        if (p.product_id != null) byId.set(String(p.product_id), p)
        if (p.name) byName.set(p.name.trim().toLowerCase(), p)
      }
      const { applied, saved } = await onImport(section.cats, parsed)
      if (applied === 0) {
        toast.error('No matching products in this section — check you uploaded the right sheet')
      } else {
        toast.success(`Imported ${applied} ${applied === 1 ? 'row' : 'rows'} and saved (${saved} counts recorded)`)
      }
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* The handoff leads on the two figures being compared — what the
            register carries and what was actually counted — rather than on how
            many rows have been filled in. The count of products moves into the
            caption under the total, where it belongs: it qualifies the figure
            rather than competing with it. */}
        {__WEB__ ? (
          <div className="min-w-0 flex-1">
          <KpiFold
            line={[
              { k: 'Book', v: `${formatNum(rows.reduce((a, r) => a + (Number(r.book_qty) || 0), 0))} MT` },
              { k: 'Counted', v: `${formatNum(counted.reduce((a, r) => a + totalOf(r), 0))} MT` },
              {
                k: 'Difference',
                v: formatNum(Math.abs(totalDiff) < 0.0005 ? 0 : totalDiff),
                fg: Math.abs(totalDiff) < 0.0005 ? '#0B6B45' : '#8A5300'
              },
              { k: 'Value', v: formatINR(totalActualValue), fg: '#0B6B45' }
            ]}
          >
            <StockKpi
              label="Book qty"
              value={formatNum(rows.reduce((a, r) => a + (Number(r.book_qty) || 0), 0))}
              unit="MT"
              sub="what the register carries for this date"
              accent="#0B3D2E"
            />
            <StockKpi
              label="Counted total"
              value={formatNum(counted.reduce((a, r) => a + totalOf(r), 0))}
              unit="MT"
              sub={`${counted.length} of ${rows.length} products counted`}
              accent="#C7F03F"
            />
            <StockKpi
              label="Net difference"
              value={formatNum(Math.abs(totalDiff) < 0.0005 ? 0 : totalDiff)}
              unit="MT"
              sub={
                Math.abs(totalDiff) < 0.0005
                  ? 'books and count agree'
                  : totalDiff < 0
                    ? 'physical stock is short of the books'
                    : 'more counted than the books carry'
              }
              accent="#C2700A"
              fg={Math.abs(totalDiff) < 0.0005 ? '#0B6B45' : '#8A5300'}
            />
            <StockKpi
              label="Actual value"
              value={formatINR(totalActualValue)}
              sub={mismatches ? `${mismatches} product${mismatches === 1 ? '' : 's'} disagree with the books` : 'counted total at the rates below'}
              accent="#12855A"
              fg="#0B6B45"
            />
          </KpiFold>
          </div>
        ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 flex-1">
          <StatCard label="Products counted" value={`${counted.length} / ${rows.length}`} />
          <StatCard label="Mismatches" value={String(mismatches)} tone={mismatches ? 'text-amber-700' : 'text-emerald-700'} />
          <StatCard label="Net difference (actual − book)" value={`${formatNum(totalDiff)}`} tone={Math.abs(totalDiff) > 0.0005 ? 'text-amber-700' : ''} />
          <StatCard label="Section actual value" value={formatINR(totalActualValue)} />
        </div>
        )}
        <div className="flex items-center gap-2">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => onUpload(e.target.files?.[0])}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" size="sm" onClick={onDownload}>
                <Download className="mr-2 h-4 w-4" /> Excel
              </Button>
            </TooltipTrigger>
            <TooltipContent>Download the protected {section.title} sheet (only Raw qty, PP + Note editable)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                <Upload className="mr-2 h-4 w-4" /> Upload
              </Button>
            </TooltipTrigger>
            <TooltipContent>Upload the filled {section.title} sheet — the counts are recorded straight away</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Tally-style count sheet: ruled columns on a cream ledger, the two
          typed columns tinted so it is obvious what the counter fills in. */}
      <div className="overflow-hidden rounded-md border border-[#d9d2b8] bg-[#fffdf4] shadow-lg">
        <Table className="[&_td]:border-r [&_td]:border-[#e8e2cc] [&_td:last-child]:border-r-0 [&_th]:border-r [&_th]:border-[#b9c9e4] [&_th:last-child]:border-r-0">
          <TableHeader>
            {/* Books against Counted, the gap between them, then the money that
                follows from it — the four readings this sheet exists to
                compare, named so the eye can find them. */}
            {__WEB__ && (
              <TableRow className="!border-b-0 !bg-[#072B20] hover:!bg-[#072B20] [&>th]:!h-[30px] [&>th]:!p-0 [&>th]:!text-[11px] [&>th]:!font-extrabold [&>th]:!uppercase [&>th]:!tracking-[.1em] [&>th]:!text-[#8FBFA8]">
                <TableHead colSpan={2} />
                <TableHead className={cn('!text-center', SK_RULE, SK_OPEN)}>Books</TableHead>
                <TableHead colSpan={3} className={cn('!text-center !text-[#C7F03F]', SK_RULE, SK_CLOSE)}>Counted</TableHead>
                <TableHead className={cn('!text-center !text-[#F0C98A]', SK_RULE, '!bg-[#C2700A]/[.18]')}>Gap</TableHead>
                <TableHead colSpan={2} className={cn('!text-center', SK_RULE, SK_OPEN)}>Valuation</TableHead>
                <TableHead />
              </TableRow>
            )}
            <TableRow className={cn('bg-[#dce6f5] hover:bg-[#dce6f5] [&_th]:h-9 [&_th]:py-0 [&_th]:text-[10px] [&_th]:font-bold [&_th]:uppercase [&_th]:tracking-widest [&_th]:text-[#1a2c56]', __WEB__ && SK_HEAD)}>
              <TableHead className={cn(__WEB__ && '!text-white')}>Product</TableHead>
              <TableHead>Category</TableHead>
              <TableHead className={cn('text-right', __WEB__ && cn(SK_RULE, SK_OPEN))}>Book qty</TableHead>
              <TableHead className={cn('w-[130px] bg-[#cfe0f7] text-right', __WEB__ && cn('!bg-[#C7F03F]/[.1]', SK_RULE))}>Raw qty</TableHead>
              <TableHead className={cn('w-[120px] bg-[#cfe0f7] text-right', __WEB__ && '!bg-[#C7F03F]/[.1]')}>PP</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SK_CLOSE)}>Total</TableHead>
              <TableHead className={cn('text-right', __WEB__ && cn(SK_RULE, '!bg-[#C2700A]/[.18]'))} title="Actual − Book: negative is short of the books, positive is more than they carry">Difference</TableHead>
              <TableHead className={cn('text-right', __WEB__ && cn(SK_RULE, SK_OPEN))}>Rate (₹)</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SK_OPEN)}>Actual value (₹)</TableHead>
              <TableHead className={cn('w-[180px]', __WEB__ && SK_RULE)}>Note</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={10} className="py-10 text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={10} className="py-10 text-center text-muted-foreground">No products in this section.</TableCell></TableRow>
            ) : (
              rows.map((r, i) => {
                const has = (r.actual_qty !== null && r.actual_qty !== '') || (r.pp_qty !== null && r.pp_qty !== '')
                const diff = diffOf(r)
                const off = has && Math.abs(diff) > 0.0005
                return (
                  <TableRow
                    key={r.product_id as number}
                    className={cn(
                      'border-b border-[#e8e2cc] transition-colors hover:bg-[#eef4ff]',
                      i % 2 === 1 && 'bg-[#faf7ea]',
                      // A counted row that disagrees with the books is what the
                      // whole sheet exists to surface — tint the line, not just
                      // the one figure.
                      off && 'bg-amber-50/70 hover:bg-amber-50',
                      // On the website the columns carry the tinting, so a row
                      // tint would only reach the cells that have none. The
                      // disagreement is marked on the name instead, and the Gap
                      // column says it in figures.
                      __WEB__ && '!border-b-[#DCE7DB] !bg-transparent hover:!bg-transparent'
                    )}
                  >
                    <TableCell className={cn('py-1.5 text-[13px] font-semibold', __WEB__ && cn('!text-[12.5px] !font-bold !text-[#0A1F17]', off && '!bg-[#FFFBF2] !shadow-[inset_3px_0_0_#C2700A]'))}>{r.name}</TableCell>
                    <TableCell className="py-1.5">
                      <span className={cn('rounded border border-[#d9d2b8] bg-[#f4f1e2] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#1a2c56]', __WEB__ && '!rounded-[2px] !border-[#DCE7DB] !bg-[#EAF0E9] !px-[7px] !text-[9.5px] !font-extrabold !tracking-[.09em] !text-[#33473E]')}>
                        {CAT_LABEL[r.category] || r.category}
                      </span>
                    </TableCell>
                    <TableCell className={cn('py-1.5 text-right text-[13px] tabular-nums text-muted-foreground', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BOPEN))}>{formatNum(r.book_qty)}</TableCell>
                    <TableCell className={cn('bg-[#f2f7ff]/70 py-1.5 text-right', __WEB__ && cn(SK_BRULE, '!bg-[#F6FBEE]'))}>
                      <Input
                        type="number"
                        className={cn('h-7 w-28 bg-white text-right text-[13px]', __WEB__ && '!h-[30px] !rounded-[3px] !border-[#C3D2C6] !text-[12.5px] !font-bold')}
                        placeholder="—"
                        value={r.actual_qty ?? ''}
                        onChange={(e) => setField(r.product_id, 'actual_qty', e.target.value)}
                      />
                    </TableCell>
                    <TableCell className={cn('bg-[#f2f7ff]/70 py-1.5 text-right', __WEB__ && '!bg-[#F6FBEE]')}>
                      <Input
                        type="number"
                        className={cn('h-7 w-24 bg-white text-right text-[13px]', __WEB__ && '!h-[30px] !rounded-[3px] !border-[#DCE7DB] !text-[12.5px] !font-semibold')}
                        placeholder="—"
                        value={r.pp_qty ?? ''}
                        onChange={(e) => setField(r.product_id, 'pp_qty', e.target.value)}
                      />
                    </TableCell>
                    <TableCell className={cn('py-1.5 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn('doc-ref !text-[13px] !font-bold', '!bg-[#F6FBEE] !text-[#0A1F17]'))}>
                      {has ? formatNum(totalOf(r)) : '—'}
                    </TableCell>
                    <TableCell className={cn('py-1.5 text-right text-[13px] font-semibold tabular-nums', off ? (diff < 0 ? 'text-amber-700' : 'text-red-600') : 'text-muted-foreground', __WEB__ && cn(SK_NUM, SK_BRULE, '!bg-[#FFFBF2] !font-bold', off ? '!text-[#8A5300]' : '!text-[#8FA79B]'))}>
                      {has ? formatNum(diff) : '—'}
                    </TableCell>
                    <TableCell className={cn('py-1.5 text-right text-[13px] tabular-nums text-muted-foreground', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BOPEN, '!font-medium !text-[#5A6B62]'))}>{r.rate_basis === 'wip' ? (
                        <span title="Intermediate — work in progress is not valued" className="text-[11px] italic text-[#8FA79B]">not valued</span>
                      ) : rateOf(r) && r.rate_src_id && onOpenRecord && (r.rate_basis === 'purchase' || r.rate_basis === 'sale') ? (
                        // Opens the invoice the rate was read off.
                        <button
                          type="button"
                          onClick={() => onOpenRecord(r.rate_basis === 'purchase' ? 'orders' : 'sales', Number(r.rate_src_id), { companyId: Number(r.rate_src_company_id) || undefined })}
                          title={`Open the ${r.rate_basis === 'purchase' ? 'purchase' : 'sale'} this rate is from`}
                          className="tabular-nums underline decoration-[#C3D2C6] decoration-dotted underline-offset-[3px] hover:text-[#1B4E82] hover:decoration-[#1B4E82]"
                        >
                          {formatNum(rateOf(r))}
                        </button>
                      ) : rateOf(r) ? (
                        formatNum(rateOf(r))
                      ) : (
                        <span title="No outside purchase or sale of this product on record (inter-company bills are not counted)" className="text-[#B3261E]">no rate</span>
                      )}
                      {/* Where the rate came from: last purchase, else last sale. */}
                      {rateOf(r) > 0 && (r.rate_basis === 'purchase' || r.rate_basis === 'sale') && (
                        <span title={r.rate_basis === 'purchase' ? 'Last purchase rate (inter-company purchases skipped)' : 'Never bought from outside — last sale rate (inter-company sales skipped)'} className="ml-1 rounded bg-[#EEF3EC] px-1 text-[9.5px] font-bold uppercase text-[#5A6B62]">
                          {r.rate_basis === 'purchase' ? 'pur' : 'sale'}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className={cn('py-1.5 text-right text-[13px] font-medium tabular-nums', __WEB__ && cn(SK_NUM, SK_BOPEN, '!font-bold !text-[#0A1F17]'))}>{has ? formatINR(actualValueOf(r)) : '—'}</TableCell>
                    <TableCell className={cn('py-1.5', __WEB__ && SK_BRULE)}>
                      <Input
                        className={cn('h-7 bg-white text-[13px]', __WEB__ && '!h-[30px] !rounded-[3px] !border-[#DCE7DB] !text-[12.5px] !font-medium')}
                        placeholder="optional"
                        value={r.note ?? ''}
                        onChange={(e) => setField(r.product_id, 'note', e.target.value)}
                      />
                    </TableCell>
                  </TableRow>
                )
              })
            )}
            {!loading && rows.length > 0 && (
              <TableRow className={cn('border-t-2 border-[#1a2c56] bg-[#f0ecd9] text-[#1a2c56] hover:bg-[#f0ecd9]', __WEB__ && '!border-0 !bg-[#0B3D2E] !text-white hover:!bg-[#0B3D2E]')}>
                <TableCell colSpan={2} className={cn('py-2 text-[12px] font-bold uppercase tracking-widest', __WEB__ && '!text-[11.5px] !font-extrabold !tracking-[.09em] !text-white')}>Grand total</TableCell>
                <TableCell className={cn('py-2 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold !text-[#C3D2C6]'))}>
                  {formatNum(rows.reduce((a, r) => a + (Number(r.book_qty) || 0), 0))}
                </TableCell>
                <TableCell className={cn('py-2 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold !text-[#C3D2C6]'))}>
                  {formatNum(rows.reduce((a, r) => a + (Number(r.actual_qty) || 0), 0))}
                </TableCell>
                <TableCell className={cn('py-2 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold !text-[#C3D2C6]'))}>
                  {formatNum(rows.reduce((a, r) => a + (Number(r.pp_qty) || 0), 0))}
                </TableCell>
                <TableCell className={cn('py-2 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold !text-[#C3D2C6]'))}>
                  {formatNum(rows.reduce((a, r) => a + totalOf(r), 0))}
                </TableCell>
                <TableCell className={cn('py-2 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold !text-[#C3D2C6]'))}>
                  {formatNum(
                    rows.reduce(
                      (a, r) =>
                        a + ((r.actual_qty !== null && r.actual_qty !== '') || (r.pp_qty !== null && r.pp_qty !== '') ? diffOf(r) : 0),
                      0
                    )
                  )}
                </TableCell>
                <TableCell className="py-2" />
                <TableCell className={cn('py-2 text-right text-[13px] font-bold tabular-nums', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold !text-[#C3D2C6]'))}>
                  {formatINR(rows.reduce((a, r) => a + actualValueOf(r), 0))}
                </TableCell>
                <TableCell className="py-2" />
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

// The filter list is keyed on what a SKU packs, not on the SKU itself: one
// entry per product (its linked finished product, or the short name typed on
// the SKU), which selects every SKU of that product at once. SKUs with no
// product named at all have nothing to group under, so they are listed
// individually by SKU name. `value` stays a list of SKU ids either way.
function skuFilterOptions(skus: Row[]): { key: string; label: string; ids: string[]; count: number }[] {
  const byProduct = new Map<string, string[]>()
  const loose: { key: string; label: string; ids: string[]; count: number }[] = []
  for (const s of skus) {
    const id = String(s.id)
    const product = String(s.product_name || '').trim()
    if (product) byProduct.set(product, [...(byProduct.get(product) ?? []), id])
    else loose.push({ key: `sku:${id}`, label: String(s.name || ''), ids: [id], count: 0 })
  }
  const products = Array.from(byProduct, ([label, ids]) => ({
    key: `product:${label}`,
    label,
    ids,
    count: ids.length
  })).sort((a, b) => a.label.localeCompare(b.label))
  loose.sort((a, b) => a.label.localeCompare(b.label))
  return [...products, ...loose]
}

// Searchable multi-select for narrowing the Packed SKU table — a long list is
// unworkable as a plain dropdown, so this is a checklist-style combobox (type
// to filter, click to toggle).
function SkuMultiSelect({
  skus,
  value,
  onChange
}: {
  skus: Row[]
  value: string[]
  onChange: (v: string[]) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const picked = new Set(value)
  const options = useMemo(() => skuFilterOptions(skus), [skus])
  const selectedOptions = options.filter((o) => o.ids.every((id) => picked.has(id)))

  // A product entry is all-or-nothing: it turns every SKU under it on or off.
  function toggle(ids: string[]): void {
    const next = new Set(value)
    if (ids.every((id) => next.has(id))) ids.forEach((id) => next.delete(id))
    else ids.forEach((id) => next.add(id))
    onChange(Array.from(next))
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          // The same hook select.tsx exposes, so a strip that sizes its
          // dropdowns sizes this one too. Without it this was the one control
          // on the row still at 32px with a 6px corner.
          data-slot="select-trigger"
          className={cn(
            'flex h-8 min-w-[11rem] max-w-xs items-center gap-1.5 rounded-md border bg-white px-2.5 text-[13px]',
            'focus:outline-none focus:ring-2 focus:ring-primary/40',
            !value.length && 'text-muted-foreground',
            __WEB__ && '!min-w-[140px] !max-w-[190px] !shrink-0'
          )}
        >
          <span className="truncate">
            {value.length === 0
              ? 'Filter by product…'
              : value.length === skus.length
                ? 'All products'
                : selectedOptions.length === 1
                  ? selectedOptions[0].label
                  : `${value.length} SKUs selected`}
          </span>
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[300px] p-0">
        <Command>
          <CommandInput placeholder="Search product or SKU…" />
          <CommandList className="max-h-72">
            <CommandEmpty>Nothing matches.</CommandEmpty>
            {options.map((o) => {
              const all = o.ids.every((id) => picked.has(id))
              const some = !all && o.ids.some((id) => picked.has(id))
              return (
                <CommandItem key={o.key} value={o.label} onSelect={() => toggle(o.ids)}>
                  <span
                    className={cn(
                      'mr-2 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                      all
                        ? 'border-primary bg-primary text-primary-foreground'
                        : some
                          ? 'border-primary text-primary'
                          : 'border-muted-foreground/40'
                    )}
                  >
                    {all ? <Check className="h-3 w-3" /> : some ? <span className="h-0.5 w-2 bg-primary" /> : null}
                  </span>
                  <span className="truncate">{o.label}</span>
                  {o.count > 0 && (
                    <span className="ml-auto shrink-0 pl-2 text-[11px] text-muted-foreground">
                      {o.count} SKU{o.count === 1 ? '' : 's'}
                    </span>
                  )}
                </CommandItem>
              )
            })}
          </CommandList>
          <div className="flex items-center justify-between border-t p-1.5">
            <span className="px-1 text-[11px] text-muted-foreground">
              {value.length} of {skus.length} SKUs
            </span>
            <div className="flex items-center gap-0.5">
              {value.length < skus.length && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-1.5 text-[11px]"
                  onClick={() => onChange(skus.map((s) => String(s.id)))}
                >
                  <Check className="h-3 w-3" /> Select all
                </Button>
              )}
              {value.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-1.5 text-[11px]"
                  onClick={() => onChange([])}
                >
                  <X className="h-3 w-3" /> Clear
                </Button>
              )}
            </div>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

// Packs on the shelf the morning the books began.
// -----------------------------------------------------------------------------
// The tanks got this first, on the Book Stock side. The packed shelf needed it
// for the same reason and it reads the same way: state what was counted, and
// every figure after it is worked forward from that rather than from the whole
// history. Movements before the counted morning are superseded — still listed
// against their SKU, simply not arithmetic any more.
function SkuOpeningStock({ onSaved }: { onSaved: () => void }): React.JSX.Element {
  const [data, setData] = useState<Row | null>(null)
  const [draft, setDraft] = useState<Record<number, { qty: string; note: string }>>({})
  const [asOf, setAsOf] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')

  // `seed` distinguishes the first read from a re-read: only the first sets the
  // date and fills the draft, so changing the date recomputes "moved since"
  // without wiping what is being typed.
  const load = useCallback(async (asOfOverride?: string): Promise<void> => {
    const seed = asOfOverride == null
    if (seed) setLoading(true)
    try {
      const d = await window.api.skuOpening.list(asOfOverride)
      setData(d)
      if (seed) {
        // No count struck yet: default to the day the TANKS were counted, so
        // the two halves of one stocktake do not drift apart by accident.
        setAsOf(String(d.as_of || (await window.api.stockOpening.date().catch(() => '')) || ''))
        const next: Record<number, { qty: string; note: string }> = {}
        for (const r of (d.rows as Row[]) || []) {
          next[Number(r.id)] = {
            qty: r.qty == null ? '' : String(r.qty),
            note: r.note == null ? '' : String(r.note)
          }
        }
        setDraft(next)
      }
    } catch (e) {
      toast.error(errText(e))
    } finally {
      if (seed) setLoading(false)
    }
  }, [])
  useEffect(() => { void load() }, [load])
  // This load takes an as-of date, not the background flag — wrapped so the
  // hook cannot pass one into it. It raises no spinner, so it never blinked.
  useLiveRefresh(() => load())

  // Moving the date re-asks "what has moved since?" straight away, so the
  // shortfall on every row is the one for the morning actually being counted.
  useEffect(() => {
    if (!asOf) return
    void load(asOf)
  }, [asOf, load])

  const rows: Row[] = useMemo(() => ((data?.rows as Row[]) || []), [data])
  const answeredOf = useCallback((id: number): boolean => (draft[id]?.qty ?? '') !== '', [draft])
  const projected = useCallback(
    (r: Row): number => Number(r.movement_closing) + (Number(draft[Number(r.id)]?.qty) || 0),
    [draft]
  )

  const setField = (id: number, key: 'qty' | 'note', value: string): void => {
    setDraft((p) => ({ ...p, [id]: { qty: p[id]?.qty ?? '', note: p[id]?.note ?? '', [key]: value } }))
  }

  const stats = useMemo(() => {
    let entered = 0
    let pcs = 0
    let stillShort = 0
    for (const r of rows) {
      const id = Number(r.id)
      if (answeredOf(id)) {
        entered++
        pcs += Number(draft[id]?.qty) || 0
      }
      if (projected(r) < -0.0005) stillShort++
    }
    return { entered, pcs, stillShort }
  }, [rows, draft, answeredOf, projected])

  const dirty = useMemo(() => {
    for (const r of rows) {
      const d = draft[Number(r.id)] || { qty: '', note: '' }
      if (d.qty !== (r.qty == null ? '' : String(r.qty))) return true
      if (d.note !== (r.note == null ? '' : String(r.note))) return true
    }
    return false
  }, [rows, draft])

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(
      (r) =>
        String(r.name || '').toLowerCase().includes(q) ||
        String(r.product_name || '').toLowerCase().includes(q)
    )
  }, [rows, search])

  async function save(): Promise<void> {
    if (!asOf) return void toast.error('Pick the date this count was taken')
    setSaving(true)
    try {
      const payload = rows.map((r) => ({
        packaging_id: Number(r.id),
        qty: draft[Number(r.id)]?.qty ?? '',
        note: draft[Number(r.id)]?.note ?? ''
      }))
      const res = await window.api.skuOpening.save(payload, asOf)
      toast.success(
        `Packed opening saved — ${res.saved} ${res.saved === 1 ? 'SKU' : 'SKUs'}` +
          (res.cleared ? `, ${res.cleared} cleared` : '')
      )
      await load()
      onSaved()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setSaving(false)
    }
  }

  if (loading && !data) {
    return <div className="py-16 text-center text-sm text-muted-foreground">Reading the shelf…</div>
  }

  return (
    <div className="space-y-4">
      <div className={cn('overflow-hidden rounded-xl border border-[#d9d2b8] shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6CEF5] !shadow-none')}>
        <div className={cn('flex flex-wrap items-center gap-x-6 gap-y-4 bg-gradient-to-r from-[#1a2c56] to-[#2c4a8c] px-6 py-5', __WEB__ && '!from-[#3D3179] !to-[#5B4BA8]')}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-inset ring-white/20">
            <Boxes className="h-5 w-5 text-white" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="text-[16px] font-bold leading-tight text-white">Packs brought forward</h3>
              <InfoTip
                className="text-white/60 hover:text-white"
                text="What was already in packs on the shelf the morning the books began. The packed register works every balance out from packing entries and dispatches, so packs made before that morning would otherwise be counted twice — once in this count and once in their own entry. Once this is struck, nothing before it is packed-SKU arithmetic any more."
              />
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-white/65">
              Counted in pieces, per SKU — the shelf's own opening.
            </p>
          </div>
          <div className="shrink-0 rounded-xl bg-white/[0.08] p-3.5 ring-1 ring-inset ring-white/15">
            <div className={cn('mb-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-white/55', __WEB__ && '!mb-1 !text-[9px] !font-extrabold !tracking-[.13em] !text-[#5B4BA8]')}>
              <span>Counted on <span className="text-amber-300">*</span></span>
              <InfoTip
                className={cn('text-white/45 hover:text-white', __WEB__ && '!text-[#8478C4] hover:!text-[#3D3179]')}
                text="The morning the shelf was counted. Nothing before it is reconciled against these figures. It defaults to the day the tanks were counted, because the two halves of one stocktake belong on the same date."
              />
            </div>
            <div
              className={cn(
                'w-[11.5rem] [&_button]:h-10 [&_button]:text-[13px] [&_button]:font-semibold [&_button]:text-white [&_button:hover]:bg-white/20',
                asOf
                  ? '[&_button]:border-white/20 [&_button]:bg-white/10'
                  : '[&_button]:border-amber-300 [&_button]:bg-amber-400/20'
              )}
            >
              <DatePicker value={asOf} onChange={setAsOf} />
            </div>
            <div className="mt-2.5 text-[10.5px] leading-snug text-white/50">
              the packed register opens from this day
            </div>
          </div>
        </div>

        <div className={cn('grid grid-cols-2 gap-px border-t border-[#d9d2b8] bg-[#e6dfc4] lg:grid-cols-4', __WEB__ && '!border-t-[#D6CEF5] !bg-[#E7E0F7]')}>
          {[
            {
              label: 'Opening pieces',
              tip: 'Every SKU\u2019s counted pieces, added up. This is what the packed register opens at.',
              value: <span className="text-[#1a2c56]">{formatNum(stats.pcs)}</span>,
              note: 'across every SKU counted'
            },
            {
              label: 'Answered',
              tip: 'How many SKUs have a count entered. A blank is not nought: blank means not counted yet and stays off the register entirely.',
              value: (
                <span
                  className={cn(
                    stats.entered === 0
                      ? 'text-amber-700'
                      : stats.entered === rows.length
                        ? 'text-emerald-700'
                        : 'text-[#1a2c56]'
                  )}
                >
                  {stats.entered}
                  <span className="text-[15px] font-semibold text-muted-foreground"> / {rows.length}</span>
                </span>
              ),
              note: `${Math.max(0, rows.length - stats.entered)} still blank`
            },
            {
              label: 'Below zero',
              tip: 'SKUs the register would carry as a negative. The first counts them on movements since the counted morning alone — each has shipped more than was packed, which is the hole this count fills. The second counts how many would STILL be negative with what is typed, and is the one to drive to nil.',
              value: (
                <span className="flex items-baseline gap-2">
                  <span className={cn(Number(data?.negative_count) ? 'text-rose-700' : 'text-emerald-700')}>
                    {Number(data?.negative_count ?? 0)}
                  </span>
                  <span className="text-[15px] font-normal text-muted-foreground">→</span>
                  <span className={cn(stats.stillShort ? 'text-rose-700' : 'text-emerald-700')}>
                    {stats.stillShort}
                  </span>
                </span>
              ),
              note: 'to begin with → with what is typed'
            },
            {
              label: 'Counted on',
              tip: 'The morning this count belongs to. Every packed figure is worked forward from it.',
              value: <span className="text-[#1a2c56]">{asOf ? formatDate(asOf) : '—'}</span>,
              note: data?.as_of ? 'already struck' : 'not struck yet'
            }
          ].map((k) => (
            <div key={k.label} className={cn('bg-[#fffdf4] px-5 py-4', __WEB__ && '!bg-white !px-3.5 !py-3')}>
              <div className="flex items-center gap-1">
                <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                  {k.label}
                </span>
                <InfoTip text={k.tip} />
              </div>
              <div className="mt-1.5 text-[22px] font-bold leading-none tabular-nums">{k.value}</div>
              <div className="mt-2 text-[10.5px] leading-snug text-muted-foreground">{k.note}</div>
            </div>
          ))}
        </div>
      </div>

      <div className={cn('flex flex-wrap items-center gap-3 rounded-xl border border-[#e0d8bd] bg-white px-4 py-3 shadow-sm', __WEB__ && cn(SK_BAR, '!shadow-none'))}>
        <Input
          placeholder="Find an SKU…"
          className="h-10 w-64 text-[13px]"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="text-[12px] font-semibold text-[#1a2c56]">
          {stats.entered} of {rows.length} counted
        </span>
        <div className="ml-auto flex items-center gap-2">
          {dirty && (
            <span className="flex items-center gap-1.5 rounded-md bg-amber-100 px-2.5 py-1 text-[11.5px] font-semibold text-amber-900">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              Unsaved changes
            </span>
          )}
          <Button onClick={save} disabled={saving || !dirty} className="h-10 bg-[#1a2c56] px-5 hover:bg-[#24407e]">
            {saving ? 'Saving…' : 'Save packed opening'}
          </Button>
        </div>
      </div>

      <div className={cn('overflow-hidden rounded-xl border border-[#d9d2b8] shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6CEF5] !shadow-none')}>
        <div className="overflow-x-auto">
          <table className={cn('ruled-cols w-full min-w-[900px] bg-[#fffdf4] text-[13px]', __WEB__ && cn('sheet-violet !bg-white', '[&_input:focus]:!border-[#5B4BA8] [&_input:focus]:!ring-[#5B4BA8]/20 [&_input]:!rounded-[3px] [&_input]:!border-[#DCE7DB]'))}>
            <thead>
              <tr className={cn('border-b border-[#e0d8bd] bg-[#faf6e8] text-left text-[10px] uppercase tracking-widest text-muted-foreground', __WEB__ && '!border-b-0 !bg-[#5B4BA8] !text-[12px] !font-extrabold !tracking-[.05em] !text-[#DAD2F5]')}>
                <th className="pin-col min-w-[220px] px-3 py-2">SKU</th>
                <th className="w-[110px] px-3 py-2 text-right">Pack</th>
                <th className="w-[130px] px-3 py-2 text-right">
                  <span className="inline-flex items-center gap-1">
                    Moved since
                    <InfoTip text="Packed in less dispatched SINCE the counted morning. Movements before it are deliberately left out — that morning is the fresh start. Negative here is exactly the hole this count has to fill." />
                  </span>
                </th>
                <th className={cn('w-[130px] bg-[#f4efdd] px-3 py-2 text-right', __WEB__ && '!bg-white/[.10]')}>
                  <span className="inline-flex items-center gap-1">
                    Opening (pcs)
                    <InfoTip text="Pieces physically on the shelf that morning. Leave it blank if the SKU has not been counted; enter 0 to state that it genuinely had none. The two are different, and only the second shows on the register." />
                  </span>
                </th>
                <th className="w-[140px] px-3 py-2 text-right">
                  <span className="inline-flex items-center gap-1">
                    Closes at
                    <InfoTip text="Opening + everything moved since — what the packed register will read once this is saved. This is the figure that decides whether the entry is right: drive it to nil or above." />
                  </span>
                </th>
                <th className="min-w-[160px] px-3 py-2 text-left">
                  <span className="inline-flex items-center gap-1">
                    Note
                    <InfoTip text="Why this row reads the way it does — which rack was counted, who counted it. Saved with the opening; a note needs a figure to hang on, so a row with only a note is not kept." />
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const id = Number(r.id)
                const d = draft[id] || { qty: '', note: '' }
                const answered = answeredOf(id)
                const proj = projected(r)
                const short = Number(r.shortfall)
                return (
                  <tr
                    key={id}
                    className={cn(
                      'border-t border-[#f0ead2] transition-colors hover:bg-[#fbf6e4]',
                      answered && 'row-answered bg-emerald-50/40',
                      __WEB__ && cn('!border-t-[#D6CEF5] hover:!bg-[#F8F6FE]', answered && '!bg-[#F3FAF5]')
                    )}
                  >
                    <td className="pin-col px-3 py-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        {answered ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                        ) : (
                          <span className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="font-medium text-[#1a2c56]">{String(r.name)}</span>
                        {r.product_name ? (
                          <span className={cn('rounded bg-[#f1ecd9] px-1.5 text-[10.5px] text-muted-foreground', __WEB__ && '!rounded-[2px] !bg-[#EDE9FB] !text-[#5A4C8F]')}>
                            {String(r.product_name)}
                          </span>
                        ) : null}
                        {short > 0.0005 && !answered && (
                          <Badge variant="destructive" className="text-[10px]">Short</Badge>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right text-[12px] text-muted-foreground">
                      {Number(r.unit_size) > 0
                        ? `${formatNum(r.unit_size)} ${String(r.unit_uom || '')}`.trim()
                        : `${formatNum(r.base_per_pouch)} ${String(r.base_uom || '')}`.trim()}
                    </td>
                    <td
                      className={cn(
                        'whitespace-nowrap px-3 py-1.5 text-right tabular-nums',
                        Number(r.movement_closing) < -0.0005
                          ? 'font-semibold text-rose-700'
                          : 'text-muted-foreground'
                      )}
                    >
                      {formatNum(r.movement_closing)}
                    </td>
                    <td className={cn('bg-[#faf6e8] px-3 py-1.5', __WEB__ && '!bg-[#F3F0FC]')}>
                      <div className="flex items-center justify-end gap-1.5">
                        {short > 0.0005 && d.qty === '' && (
                          <button
                            type="button"
                            title="The smallest count that clears the shortfall"
                            className="shrink-0 rounded border px-1.5 py-0.5 text-[10.5px] text-rose-700 hover:bg-rose-50"
                            onClick={() => setField(id, 'qty', String(short))}
                          >
                            {formatNum(short)}
                          </button>
                        )}
                        <input
                          inputMode="decimal"
                          className="doc-ref h-8 w-[84px] rounded-md border bg-white px-2 text-right text-[13px] tabular-nums outline-none focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20"
                          value={d.qty}
                          onChange={(e) => setField(id, 'qty', e.target.value.replace(/[^0-9.]/g, ''))}
                        />
                      </div>
                    </td>
                    <td
                      className={cn(
                        'whitespace-nowrap px-3 py-1.5 text-right font-bold tabular-nums',
                        proj < -0.0005 ? 'text-rose-700' : answered ? 'text-emerald-700' : 'text-muted-foreground'
                      )}
                    >
                      {formatNum(proj)}
                      {proj < -0.0005 ? (
                        <div className="text-[10.5px] font-normal text-rose-600">still short {formatNum(-proj)}</div>
                      ) : answered ? (
                        <div className="text-[10.5px] font-normal text-emerald-600">accounted for</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-1.5">
                      <input
                        className="h-8 w-full min-w-[140px] rounded-md border bg-white px-2 text-[12.5px] outline-none placeholder:text-muted-foreground/50 focus:border-[#1a2c56] focus:ring-1 focus:ring-[#1a2c56]/20"
                        placeholder="rack, counter, anything worth recording"
                        value={d.note}
                        onChange={(e) => setField(id, 'note', e.target.value)}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// Packed finished stock per SKU (packaging). A lightweight, manually-maintained
// count: add packs in / remove, and it's reduced automatically by dispatched
// PACKED sales of that SKU. on-hand = packed in − packed sold (in units).
function SkuStock(): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  // The parts behind each figure, for the hover. One pair of queries for every
  // SKU on the page rather than one per tooltip.
  const [parts, setParts] = useState<Map<number, Row>>(new Map())
  // The comments typed on a SKU's corrections in the period, oldest first —
  // shown under the Adj. figure and as their own column in the download.
  const adjNotes = (id: number): string[] =>
    (((parts.get(id)?.packed_in as Row[]) || []) as Row[])
      .filter((a) => String(a.kind) === 'correction')
      .map((a) => String(a.note || '').trim())
      .filter(Boolean)
  const [adjustRow, setAdjustRow] = useState<Row | null>(null)
  const [adjustForm, setAdjustForm] = useState<{
    mode: 'add' | 'remove'
    amount: string
    note: string
    date: string
    // Real packing off the line, or a hand fix to a wrong count. The register
    // used to guess this from the sign, which made every correction that ADDED
    // stock look like a day's production.
    kind: 'packing' | 'correction'
  }>({
    mode: 'add',
    kind: 'packing',
    amount: '',
    note: '',
    date: todayISO()
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The hand entries behind the SKU being updated. Loaded with the dialog,
  // because the dialog is where they were made and where a wrong one has to be
  // findable — an on-hand of 1,548 with no sight of the entries behind it is a
  // figure nobody can check.
  const [adjLog, setAdjLog] = useState<Row[]>([])
  const [adjLogLoading, setAdjLogLoading] = useState(false)
  /**
   * DAY ZERO FOR THE PACKED SHELF.
   *
   * A counted shelf already accounts for every pack made and every pack sold
   * before it, so the register starts at the opening date and nothing earlier
   * is packed-SKU arithmetic any more. That is right, and it is invisible: a
   * run packed on the 15th with the shelf counted on the 16th is excluded, and
   * the SKU reads 0 on hand with its two packing entries still listed
   * underneath — the figure and its own evidence disagreeing, with nothing on
   * screen to say why.
   *
   * It applies to EVERY SKU, including ones that were never in the count: the
   * opening is a stock-take of the whole shelf, so an SKU left out of it was
   * counted at nothing.
   */
  const [packFloor, setPackFloor] = useState('')
  useEffect(() => {
    void window.api.skuOpening
      .date()
      .then((d) => setPackFloor(String(d || '').slice(0, 10)))
      .catch(() => setPackFloor(''))
  }, [])
  // Which entries the list is showing. A long-lived SKU carries packing runs
  // and corrections mixed together, and the reason for opening this screen is
  // usually one or the other.
  const [adjLogKind, setAdjLogKind] = useState<'all' | 'packing' | 'correction'>('all')

  // Which period the register is read over.
  //
  //   'day'   — one date, walked with the arrows: the mill's own daily sheet,
  //             and what Count sheet / Upload closing are keyed to.
  //   'range' — From..To, for "what moved this month".
  //   'all'   — running totals since the beginning.
  //
  // 'day' and 'range' are the same arithmetic (opening b/f + packed in −
  // dispatched = closing) over a different number of days, which is why the
  // whole page keeps reading `dayMode` — derived below — rather than growing a
  // second set of branches that could disagree with the first.
  // Which half of the packed screen is being read: the moving register, or the
  // count it starts from. Same arrangement as Book Stock, because it is the
  // same pair of jobs.
  const [skuView, setSkuView] = useState<'register' | 'opening'>('register')
  const [spanMode, setSpanMode] = useState<'day' | 'range' | 'all'>('day')
  const [date, setDate] = useState(todayISO())
  const [skuRange, setSkuRange] = useState({ from: '', to: '' })
  const dayMode = spanMode !== 'all'
  // Count sheet and Upload closing set ONE day's closing, so over a range they
  // act on its last day — the date the closing figure belongs to.
  const sheetDate =
    spanMode === 'day' ? date : spanMode === 'range' ? skuRange.to || todayISO() : todayISO()

  // A period broadcast to the stock screens (Alt+F2) seeds the range, so the
  // dates are already there when Range is picked. The MODE is left alone: the
  // day sheet is the workflow this page is built around, and switching it out
  // from under the reader on load would be a surprise.
  const globalRangeSku = useGlobalDateRange()
  useEffect(() => {
    if (!globalRangeAppliesTo(globalRangeSku, 'stock')) return
    if (!globalRangeSku.from && !globalRangeSku.to) return
    setSkuRange({ from: globalRangeSku.from, to: globalRangeSku.to })
  }, [globalRangeSku.version]) // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async (background = false) => {
    // Skipped on a live refresh: raising the spinner here is what made the
    // page blink every few seconds. The rows already on screen stay until the
    // new ones arrive. See useLiveRefresh.
    if (!background) setLoading(true)
    // The SAME period object goes to both, so the hover can never cover a
    // different stretch from the cell it explains.
    const when =
      spanMode === 'day'
        ? date
        : spanMode === 'range'
          ? { from: skuRange.from, to: skuRange.to }
          : undefined
    const [list, breakdown] = await Promise.all([
      window.api.skuStock.list(when),
      // The workings behind the figures, for the hover. Asked for once for the
      // whole page, so a tooltip costs nothing when it opens.
      window.api.skuStock.breakdown(when).catch(() => [] as Row[])
    ])
    setRows(list)
    setParts(new Map(breakdown.map((b) => [Number(b.sku), b])))
    setLoading(false)
  }, [spanMode, date, skuRange.from, skuRange.to])
  useEffect(() => { load() }, [load])
  useLiveRefresh(load)

  const unitLabel = (r: Row): string => {
    const size = Number(r.unit_size) || 0
    if (size > 0) return `${formatNum(size)} ${r.unit_uom || ''}`.trim()
    const bpp = Number(r.base_per_pouch) || 0
    return bpp > 0 ? `${formatNum(bpp)} ${r.base_uom || ''}`.trim() : '—'
  }

  // What a full pack of this SKU weighs — the Box, Jar, Pouch or Case
  // itself, not the stock standing in it.
  //
  // base_per_pouch is one COUNTED piece and pouches_per_box is how many of
  // them a case holds, so the product is the pack. For most SKUs the case
  // holds one piece and this equals the Pack column beside it; where it does
  // not — 90 pouches of 200 ML, 12 bottles of 1 L — the pack weight is the
  // figure nobody can work out in their head, and it is the one a loading
  // sheet is written from.
  //
  // Kept in the SKU's own base unit rather than converted: a KG SKU and an L
  // SKU do not belong in one column of numbers, and saying which is which is
  // what stops them being added together.
  const packTotal = (r: Row): { qty: number; uom: string } => ({
    qty: (Number(r.base_per_pouch) || 0) * (Number(r.pouches_per_box) || 1),
    uom: String(r.base_uom || 'KG')
  })

  // Tonnage of one SKU's on-hand pieces (pieces × the weight of ONE COUNTED
  // UNIT → MT). Same unitMT the day-register's own Open/Close chips use below,
  // so this page's TONNAGE summary and the export can never disagree with the
  // figure printed against each row.
  const skuMT = (r: Row): number => (Number(r.on_hand) || 0) * unitMT(r)

  // Every SKU's tonnage, summed — the sheet's TOTAL (MT).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const totalMT = useMemo(() => rows.reduce((s, r) => s + skuMT(r), 0), [rows])

  const loadAdjLog = useCallback(async (pid: number): Promise<void> => {
    if (!pid) return
    setAdjLogLoading(true)
    try {
      setAdjLog(await window.api.skuStock.adjustments(pid))
    } catch {
      setAdjLog([])
    } finally {
      setAdjLogLoading(false)
    }
  }, [])

  // Removing an entry moves the plant tank as well as the shelf when it was a
  // PACKING entry, so the confirmation says so — that is the half people do not
  // expect, and it is the half that put DALDA at -3.583.
  async function removeAdj(a: Row): Promise<void> {
    if (!adjustRow) return
    const pcs = Number(a.delta) || 0
    const mt = Number(a.mt) || 0
    const packing = String(a.kind) === 'packing'
    const label = pieceLabel(adjustRow).toLowerCase()
    if (
      !window.confirm(
        `Remove this ${packing ? 'packing' : 'correction'} entry — ` +
          `${pcs < 0 ? '−' : '+'}${formatNum(Math.abs(pcs))} ${label} on ${formatDate(a.adj_date)}?` +
          (packing && Math.abs(mt) > 0.0005
            ? `\n\n${formatNum(Math.abs(mt))} MT goes back to the plant tank.`
            : '\n\nThis only moves pieces on the shelf; no oil moves.')
      )
    ) {
      return
    }
    setSaving(true)
    setError(null)
    try {
      await window.api.skuStock.deleteAdjustment(Number(a.id))
      toast.success('Entry removed')
      const pid = Number(adjustRow.id)
      await loadAdjLog(pid)
      // The dialog's own "On hand" read-out is derived from the row, so the row
      // has to be refreshed too or it keeps quoting the figure it opened with.
      const fresh = await window.api.skuStock.list(
        spanMode === 'day' ? date : spanMode === 'range' ? { from: skuRange.from, to: skuRange.to } : undefined
      )
      setRows(fresh)
      const mine = fresh.find((r) => Number(r.id) === pid)
      if (mine) setAdjustRow(mine)
      void load()
    } catch (e) {
      setError(errText(e))
    } finally {
      setSaving(false)
    }
  }

  function openAdjust(row: Row): void {
    setAdjustRow(row)
    void loadAdjLog(Number(row.id))
    // Default the entry to the day being viewed, so day-wise updates land there.
    // Counted in cases by default: that is how packed output comes off the line,
    // and it is what was being typed into a field that meant pieces.
    setAdjustForm({ mode: 'add', kind: 'packing', amount: '', note: '', date: sheetDate })
    setError(null)
  }

  async function saveAdjust(): Promise<void> {
    if (!adjustRow) return
    const amt = Number(adjustForm.amount)
    if (!amt || amt <= 0) { setError('Enter a quantity greater than zero'); return }
    // Refused here as well as in the main process, so the message lands on the
    // field rather than arriving as a failed save.
    if (adjustForm.kind === 'correction' && !adjustForm.note.trim()) {
      setError('Say what is being corrected — a correction without a reason cannot be checked later')
      return
    }
    // The register counts, and this column stores, PIECES. A case of 40 pouches
    // is 40 of them, so an entry made in cases is converted here rather than
    // being stored as if 40 pouches were 40 cases.
    const pieces = amt
    const delta = adjustForm.mode === 'add' ? pieces : -pieces
    setSaving(true)
    setError(null)
    try {
      await window.api.skuStock.adjust(
        Number(adjustRow.id),
        delta,
        adjustForm.note || undefined,
        adjustForm.date || undefined,
        adjustForm.kind
      )
      toast.success(
        `${adjustForm.mode === 'add' ? 'Added' : 'Removed'} ${formatNum(Math.abs(pieces))} ${pieceLabel(adjustRow)} — ${adjustRow.name}`
      )
      setAdjustRow(null)
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const totalOnHand = rows.reduce((s, r) => s + (Number(r.on_hand) || 0), 0)
  const negatives = rows.filter((r) => Number(r.on_hand) < -1e-6).length

  // Search + hide-empty, so a long SKU list stays workable. skuPick narrows to
  // specific SKUs (searchable multi-select) — it starts with everything ticked,
  // and an empty pick means no narrowing rather than an empty table.
  const [search, setSearch] = useState('')
  const [hideEmpty, setHideEmpty] = useState(false)
  const [skuPick, setSkuPick] = useState<string[]>([])
  // Everything starts ticked, so the filter reads as "all of this is showing"
  // rather than an empty box. Any SKU added later is ticked too, but only
  // while nothing has been unticked by hand — once it has, the picks stand.
  const seeded = useRef(false)
  const allPicked = useRef(true)
  useEffect(() => {
    if (!rows.length) return
    const ids = rows.map((r) => String(r.id))
    if (!seeded.current) {
      seeded.current = true
      setSkuPick(ids)
      return
    }
    if (allPicked.current) setSkuPick(ids)
  }, [rows])
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const picked = new Set(skuPick)
    return rows.filter((r) => {
      // Matches the SKU name or the product it packs (linked finished product,
      // or the short name typed on the SKU).
      if (q && ![r.name, r.product_name].some((v) => String(v || '').toLowerCase().includes(q))) return false
      if (picked.size && !picked.has(String(r.id))) return false
      if (hideEmpty) {
        const moved = (Number(r.opening) || 0) + (Number(r.added_on ?? r.added) || 0) + (Number(r.sold_on ?? r.sold) || 0)
        if (Math.abs(Number(r.on_hand) || 0) < 1e-6 && Math.abs(moved) < 1e-6) return false
      }
      return true
    })
  }, [rows, search, hideEmpty, skuPick])
  const shownMT = useMemo(() => shown.reduce((s, r) => s + skuMT(r), 0), [shown]) // eslint-disable-line react-hooks/exhaustive-deps
  // WHAT WENT IN AND OUT, IN TONNES.
  //
  // Closing has always carried both — the count in the SKU's own unit, and
  // what that weighs — because 1,638 boxes of one thing and 872 boxes of
  // another are not comparable quantities. The same is true of what was packed
  // and what was sold, and the footer stated those in pieces alone: a total of
  // 12,552 pieces across SKUs of 8.4, 13 and 17.86 KG is a number with no
  // meaning. Each SKU converts at its own pack size, boxes included (unitMT).
  const shownInMT = useMemo(
    () => shown.reduce((s, r) => s + (dayMode ? Number(r.added_on) || 0 : Number(r.added) || 0) * unitMT(r), 0),
    [shown, dayMode]
  )
  const shownOutMT = useMemo(
    () => shown.reduce((s, r) => s + (dayMode ? Number(r.sold_on) || 0 : Number(r.sold) || 0) * unitMT(r), 0),
    [shown, dayMode]
  )

  // --- Excel count sheet -------------------------------------------------
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [importing, setImporting] = useState(false)

  async function downloadCountSheet(): Promise<void> {
    try {
      await downloadSkuCountExcel(
        shown.map((r) => ({ ...r, pack_label: unitLabel(r) })),
        sheetDate,
        skuMT
      )
      toast.success('Count sheet downloaded — only the Counted column is editable')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  // A filled-in sheet is applied as dated adjustments: for each SKU the delta
  // between the counted closing and what the system holds, dated to the day
  // being viewed. Untouched rows come back equal, so they change nothing.
  async function importCountSheet(file: File): Promise<void> {
    setImporting(true)
    try {
      const parsed = await parseSkuCountExcel(file)
      if (!parsed.length) {
        toast.error('No counted rows found — use the downloaded count sheet')
        return
      }
      const when = sheetDate
      let applied = 0
      let unchanged = 0
      const missing: string[] = []
      for (const p of parsed) {
        const row =
          rows.find((r) => Number(r.id) === p.id) ||
          rows.find((r) => String(r.name || '').toLowerCase() === p.name.toLowerCase())
        if (!row) {
          missing.push(p.name)
          continue
        }
        const delta = p.counted - (Number(row.on_hand) || 0)
        if (Math.abs(delta) < 1e-6) {
          unchanged++
          continue
        }
        // MORE on the floor than the software expected is the day's packing:
        // it draws the oil off the plant tank, which is the whole point of
        // uploading the sheet.
        //
        // LESS is not negative packing — no oil goes back into the tank because
        // a shelf came up short. That is a correction, and it says so, so the
        // register does not read a shrinkage as a day of production run backwards.
        const isPacking = delta > 0
        await window.api.skuStock.adjust(
          Number(row.id),
          delta,
          p.note || (isPacking ? `Packed ${formatDate(when)}` : `Closing count ${formatDate(when)} — short`),
          when,
          isPacking ? 'packing' : 'correction'
        )
        applied++
      }
      await load()
      toast.success(
        `${applied} SKU${applied === 1 ? '' : 's'} updated${unchanged ? `, ${unchanged} already matched` : ''}` +
          (missing.length ? ` · not found: ${missing.slice(0, 3).join(', ')}` : '')
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setImporting(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="space-y-2">
      {/* Three thin rows, not six tall ones.
          ---------------------------------------------------------------------
          Every level of this screen used to claim a line of its own — the view
          toggle, the period, the filters, then three stat cards a third of the
          page wide, then the alert. Each was legible and the stack was not:
          six bands of chrome before a single figure of stock.

          So they are grouped by what the reader is doing, and each group is one
          strip: WHICH VIEW AND WHEN (with its actions), WHAT IS IN VIEW, and
          WHAT IT COMES TO (with the warning that belongs to it). */}
      <div className={cn('flex flex-wrap items-center gap-2', __WEB__ && cn(SK_BAR, '!gap-2.5'))}>
        {!__WEB__ && (
        <div className="inline-flex shrink-0 rounded-lg border p-0.5">
          {(
            [
              ['register', 'Register'],
              ['opening', 'Opening stock']
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setSkuView(k)}
              className={cn(
                'rounded-md px-3 py-1 text-[12.5px] font-semibold transition',
                skuView === k ? 'bg-[#1a2c56] text-white' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        )}
        {skuView === 'register' && (
          <>
        {!__WEB__ && <span className="mx-0.5 hidden h-6 w-px shrink-0 bg-border sm:block" />}
        <div className={cn('inline-flex rounded-lg border p-0.5', __WEB__ && SK_SEG)}>
          {(
            [
              ['day', __WEB__ ? 'Day' : 'Day wise'],
              ['range', 'Range'],
              ['all', __WEB__ ? 'All' : 'All time']
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                // Picking Range with nothing in it would read as all-time and
                // look broken, so it opens on the month the viewed day sits in.
                if (k === 'range' && !skuRange.from && !skuRange.to) {
                  setSkuRange({ from: `${date.slice(0, 7)}-01`, to: date })
                }
                setSpanMode(k)
              }}
              className={cn(
                'rounded-md px-3 py-1 text-[13px] font-medium transition',
                spanMode === k ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                __WEB__ && cn(SK_SEG_ITEM, spanMode === k ? SK_SEG_ON : SK_SEG_OFF)
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {spanMode === 'range' && (
          <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
            <span className="text-muted-foreground">From</span>
            <DatePicker
              value={skuRange.from}
              max={skuRange.to || todayISO()}
              onChange={(v) => setSkuRange((p) => ({ ...p, from: v || '' }))}
              className="w-36"
            />
            <span className="text-muted-foreground">To</span>
            <DatePicker
              value={skuRange.to}
              min={skuRange.from || undefined}
              max={todayISO()}
              onChange={(v) => setSkuRange((p) => ({ ...p, to: v || '' }))}
              className="w-36"
            />
            {/* Opening is what the shelf held the morning the period began, so
                say which morning that is rather than leaving "Opening" to mean
                whatever the reader assumes. */}
            <span className="text-[11px] text-muted-foreground">
              {skuRange.from
                ? `opening as at ${formatDate(skuRange.from)}`
                : 'opening at nil — no start date set'}
            </span>
          </div>
        )}
        {spanMode === 'day' && (
          <div className="flex items-center gap-1.5 text-[13px]">
            {/* Reading a day-wise register means walking day by day, and going
                through the calendar for each step is the slow way round.
                Forward stops at today, since there is no stock after it. The
                word "Date" is gone: a calendar between two arrows is not
                mistakable for anything else. */}
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8 shrink-0"
              title="Previous day"
              onClick={() => setDate(shiftDate(date, -1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <DatePicker max={todayISO()} value={date} onChange={(v) => setDate(v || todayISO())} className="w-36" />
            <Button
              variant="outline"
              size="icon"
              className="h-8 w-8 shrink-0"
              title={date >= todayISO() ? 'Already on today' : 'Next day'}
              disabled={date >= todayISO()}
              onClick={() => setDate(shiftDate(date, 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-muted-foreground"
              disabled={date >= todayISO()}
              onClick={() => setDate(todayISO())}
            >
              Today
            </Button>
          </div>
        )}
        {__WEB__ && (
          <>
            <span className="mx-0.5 hidden h-[26px] w-px shrink-0 bg-[#DCE7DB] sm:block" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SKU…"
              className="!h-[38px] !min-w-[130px] !flex-1 !rounded-[4px] !border-[#C3D2C6] !text-[12.5px] !font-medium"
            />
            <SkuMultiSelect
              skus={rows}
              value={skuPick}
              onChange={(v) => {
                allPicked.current = v.length === rows.length
                setSkuPick(v)
              }}
            />
            {/* A switch with a label beside it was two objects for one binary,
                and it did not line up with anything else on the strip. It is
                the same toggle Book Stock uses now. */}
            <Button
              type="button"
              variant={hideEmpty ? 'default' : 'outline'}
              size="sm"
              onClick={() => setHideEmpty(!hideEmpty)}
              className={cn(
                'shrink-0',
                hideEmpty
                  ? '!h-[38px] !gap-[7px] !rounded-[4px] !border !border-[#0B3D2E] !bg-[#0B3D2E] !px-[13px] !text-[12.5px] !font-bold !text-white hover:!bg-[#072B20]'
                  : cn(SK_BTN, '!shrink-0 !text-[#5A6B62]')
              )}
            >
              {hideEmpty ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              Untouched
            </Button>
            <span className="shrink-0 whitespace-nowrap text-[11px] font-bold text-[#8FA79B]">
              {shown.length === rows.length
                ? `${rows.length} SKUs`
                : `${shown.length}/${rows.length}`}
            </span>
            <span className="mx-0.5 hidden h-[26px] w-px shrink-0 bg-[#DCE7DB] sm:block" />
          </>
        )}
        <div className={cn('ml-auto flex items-center gap-2', __WEB__ && '!ml-0 !gap-2')}>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importCountSheet(f)
            }}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={downloadCountSheet}
            disabled={!shown.length}
            title={__WEB__ ? 'Download a blank count sheet for this day' : undefined}
            className={cn(__WEB__ && '!h-[38px] !w-[38px] !rounded-[4px] !border-[#C3D2C6] !p-0 !text-[#33473E] hover:!bg-[#F7FAF6]')}
          >
            <Download className="h-4 w-4" /> {!__WEB__ && 'Count sheet'}
          </Button>
          <Button
            size="sm"
            className={cn('bg-emerald-600 hover:bg-emerald-700', __WEB__ && cn(SK_BTN_GO, '!shrink-0'))}
            onClick={() => fileRef.current?.click()}
            disabled={importing}
          >
            <Upload className="h-4 w-4" /> {importing ? 'Uploading…' : __WEB__ ? 'Upload' : 'Upload closing'}
          </Button>
          {__WEB__ && (
            <HelpTip
              className="mr-0.5 shrink-0 !text-[#8FA79B] hover:!text-[#0B3D2E] [&_svg]:!h-[17px] [&_svg]:!w-[17px]"
              text={
                dayMode
                  ? 'Day wise: opening (brought forward) + packed in on this date − dispatched on this date = closing. Rows with movement on the day are tinted. Closing (MT) = pieces × pack size (1 L counted as 1 KG). Use the sliders icon for one SKU, or Count sheet → Upload closing to set the whole day at once.'
                  : 'All time: packs added − packs sold on dispatched PACKED sales = on hand. On hand (MT) = pieces × pack size (1 L counted as 1 KG).'
              }
            />
          )}
          <ExcelButton
            filename={`packed-sku-stock-${spanMode === 'range' ? `${skuRange.from || 'start'}-to-${skuRange.to || todayISO()}` : sheetDate}`}
            sheetName="Packed SKU stock"
            title={`Packed SKU stock${
              spanMode === 'day'
                ? ` — ${formatDate(date)}`
                : spanMode === 'range'
                  ? ` — ${formatDate(skuRange.from || '')} to ${formatDate(skuRange.to || todayISO())}`
                  : ''
            }`}
            columns={
              dayMode
                ? [
                    { header: 'SKU', key: 'name', value: (r) => r.name || '' },
                    { header: 'Pack size', key: 'size', value: (r) => unitLabel(r) },
                    { header: 'Type', key: 'type', value: (r) => pieceLabel(r) },
                    { header: 'Total', key: 'pack_total', value: (r) => (packTotal(r).qty > 0 ? `${formatNum(packTotal(r).qty)} ${packTotal(r).uom}` : '') },
                    { header: 'Opening (pcs)', key: 'opening', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.opening) || 0 },
                    // Corrections and packing apart, as on the screen — the
                    // net `added_on` read as packing that never happened.
                    { header: 'Adj.', key: 'adj_on', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.adj_on) || 0 },
                    { header: 'Adj. comment', key: 'adj_note', value: (r) => adjNotes(Number(r.id)).join('; ') },
                    { header: 'Packed in', key: 'packed_on', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.packed_on) || 0 },
                    { header: 'Dispatch', key: 'sold_on', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.sold_on) || 0 },
                    { header: 'Closing (pcs)', key: 'on_hand', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.on_hand) || 0 },
                    { header: 'Closing (MT)', key: 'mt', align: 'right' as const, numFmt: '#,##0.000', value: (r) => skuMT(r) }
                  ]
                : [
                    { header: 'SKU', key: 'name', value: (r) => r.name || '' },
                    { header: 'Pack size', key: 'size', value: (r) => unitLabel(r) },
                    { header: 'Type', key: 'type', value: (r) => pieceLabel(r) },
                    { header: 'Total', key: 'pack_total', value: (r) => (packTotal(r).qty > 0 ? `${formatNum(packTotal(r).qty)} ${packTotal(r).uom}` : '') },
                    { header: 'Adj.', key: 'adj_in', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.adj_in) || 0 },
                    { header: 'Adj. comment', key: 'adj_note', value: (r) => adjNotes(Number(r.id)).join('; ') },
                    { header: 'Packed in', key: 'packed_in', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.packed_in) || 0 },
                    { header: 'Sold (packed)', key: 'sold', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.sold) || 0 },
                    { header: 'On hand (pcs)', key: 'on_hand', align: 'right' as const, numFmt: '#,##0.000', value: (r) => Number(r.on_hand) || 0 },
                    { header: 'On hand (MT)', key: 'mt', align: 'right' as const, numFmt: '#,##0.000', value: (r) => skuMT(r) }
                  ]
            }
            rows={shown}
          />
        </div>
          </>
        )}
      </div>

      {!__WEB__ && skuView === 'opening' ? (
        <SkuOpeningStock onSaved={() => void load()} />
      ) : (
      <>
      {/* The filters that used to sit here are on the strip above, which is
          where they belong: narrowing the list and choosing the period are the
          same act of deciding what to look at. Desktop keeps its own second
          row — it has less width to play with and no reason to change. */}
      {!__WEB__ && (
      <div className="flex flex-wrap items-center gap-2 border-t pt-2">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search SKU or product…"
          className="h-8 w-52 text-[13px]"
        />
        <SkuMultiSelect
          skus={rows}
          value={skuPick}
          onChange={(v) => {
            allPicked.current = v.length === rows.length
            setSkuPick(v)
          }}
        />
        <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-muted-foreground">
          <Switch checked={hideEmpty} onCheckedChange={setHideEmpty} />
          Hide untouched
        </label>
        <span className="ml-auto text-[12px] text-muted-foreground">
          {shown.length === rows.length
            ? `${rows.length} SKUs`
            : `${shown.length} of ${rows.length} SKUs`}
        </span>
      </div>
      )}

      {/* The band totals WHAT IS ON SCREEN. It used to total every SKU in the
          mill regardless of the filters right above it, so narrowing to one
          product left a closing figure that belonged to everything — a subtotal
          and a grand total looking identical, which is the one thing a total
          must never do. Whenever a filter is on, the full figure is kept on the
          second line rather than lost. */}
      {(() => {
        const sum = (list: Row[], get: (r: Row) => number): number => list.reduce((t, r) => t + get(r), 0)
        const inOf = (r: Row): number => (dayMode ? Number(r.added_on) || 0 : Number(r.added) || 0)
        const outOf = (r: Row): number => (dayMode ? Number(r.sold_on) || 0 : Number(r.sold) || 0)
        const handOf = (r: Row): number => Number(r.on_hand) || 0
        const part = shown.length !== rows.length
        const all = (v: string): string | undefined => (part ? `of ${v}` : undefined)
        return (
          __WEB__ ? (
            /* Four cards, same language as Book Stock and the opening sheet.
               Pieces and tonnage were one cell reading "1,621 pcs · 23.943 MT"
               — two different questions wedged into one figure, and neither
               could be read at a glance. They get a card each. */
            <div className="space-y-2.5">
              <KpiFold
                line={[
                  { k: 'Closing', v: `${formatNum(sum(shown, handOf))} pcs` },
                  { k: 'Tonnage', v: `${formatNum(shownMT)} MT` },
                  {
                    k: dayMode ? 'Packed in' : 'Packed',
                    v: `${formatNum(sum(shown, inOf))} pcs · ${formatNum(shownInMT)} MT`,
                    fg: '#0B6B45'
                  },
                  {
                    k: dayMode ? 'Dispatched' : 'Sold',
                    v: `${formatNum(sum(shown, outOf))} pcs · ${formatNum(shownOutMT)} MT`,
                    fg: '#8C2F26'
                  },
                  {
                    k: 'Below zero',
                    v: negatives ? `${negatives} SKU${negatives === 1 ? '' : 's'}` : 'none',
                    fg: negatives ? '#B3261E' : '#0B6B45',
                    tip: negatives
                      ? 'More has been dispatched than was ever packed in. Either the packing was never entered, or the shelf was never counted. Open the SKU with the sliders icon to see the entries behind it, or strike an opening count on Opening Stock → Packed SKU if the packs predate the books.'
                      : undefined
                  }
                ]}
              >
                <StockKpi
                  label={dayMode ? 'Closing' : 'On the shelf'}
                  value={formatNum(sum(shown, handOf))}
                  unit="pcs"
                  sub={`${shown.length} SKU${shown.length === 1 ? '' : 's'}${part ? ` of ${rows.length}` : ''}`}
                  accent="#C7F03F"
                />
                <StockKpi
                  label="As tonnage"
                  value={formatNum(shownMT)}
                  unit="MT"
                  sub="each count at its own pack size"
                  accent="#0B3D2E"
                />
                <StockKpi
                  label={dayMode ? 'Packed in' : 'Packed (total)'}
                  value={formatNum(sum(shown, inOf))}
                  unit="pcs"
                  sub={`${formatNum(shownInMT)} MT · ${dayMode ? 'on the day shown' : 'since the counted morning'}`}
                  accent="#12855A"
                  fg="#0B6B45"
                />
                <StockKpi
                  label={dayMode ? 'Dispatched' : 'Sold (packed)'}
                  value={formatNum(sum(shown, outOf))}
                  unit="pcs"
                  sub={`${formatNum(shownOutMT)} MT · ${dayMode ? 'on the day shown' : 'since the counted morning'}`}
                  accent="#B3261E"
                  fg="#8C2F26"
                />
              </KpiFold>
              {!__WEB__ && negatives > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-[3px] border border-[#F0D6D4] bg-[#FDF3F2] px-2.5 py-1 text-[11.5px] font-bold text-[#B3261E]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {negatives} below zero
                  <InfoTip
                    className="text-[#B3261E] hover:text-[#8C2F26]"
                    text="More has been dispatched than was ever packed in. Either the packing was never entered, or the shelf was never counted. Open the SKU with the sliders icon to see the entries behind it, or strike an opening count on the Opening stock tab if the packs predate the books."
                  />
                </span>
              )}
            </div>
          ) : (
          /* Desktop keeps the one strip: three figures, pieces and tonnes read
             together as one closing balance, and the below-zero warning riding
             alongside rather than claiming a band of its own. */
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border bg-muted/20 px-3.5 py-2">
            <Figure
              label={dayMode ? 'Packed in' : 'Packed (total)'}
              value={formatNum(sum(shown, inOf))}
              hint={all(formatNum(sum(rows, inOf)))}
              tone="text-emerald-700"
            />
            <span className="hidden h-4 w-px bg-border sm:block" />
            <Figure
              label={dayMode ? 'Dispatched' : 'Sold (packed)'}
              value={formatNum(sum(shown, outOf))}
              hint={all(formatNum(sum(rows, outOf)))}
              tone="text-rose-700"
            />
            <span className="hidden h-4 w-px bg-border sm:block" />
            <Figure
              label={dayMode ? 'Closing' : 'On hand'}
              value={`${formatNum(sum(shown, handOf))} pcs · ${formatNum(shownMT)} MT`}
              hint={all(`${formatNum(totalOnHand)} pcs · ${formatNum(totalMT)} MT`)}
              tone="text-sky-800"
            />
            {negatives > 0 && (
              <span className="ml-auto flex items-center gap-1.5 rounded-md bg-red-50 px-2 py-0.5 text-[11.5px] font-semibold text-red-800">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {negatives} below zero
                <InfoTip
                  className="text-red-700 hover:text-red-900"
                  text="More has been dispatched than was ever packed in. Either the packing was never entered, or the shelf was never counted. Open the SKU with the sliders icon to see the entries behind it, or strike an opening count on the Opening stock tab if the packs predate the books."
                />
              </span>
            )}
          </div>
          )
        )
      })()}

      <div className={cn('rounded-xl border bg-card shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6E2D6] !shadow-none')}>
        <Table
          wrapperClassName={cn('max-h-[calc(100vh-360px)] rounded-xl', __WEB__ && '!rounded-[4px]')}
          className={cn('text-[12px] [&_td]:px-3 [&_td]:py-1.5 [&_th]:h-9 [&_th]:px-3', __WEB__ && 'doc-ref')}
        >
          <TableHeader className="sticky top-0 z-10">
            {/* The same four readings as the Book Stock register — what it
                opened at, what came in, what went out, what it closed at — so
                a reader moving between the two tabs is not learning a second
                table. Closing spans two because pieces and tonnage are one
                answer counted twice. */}
            {__WEB__ && (
              <TableRow className="!border-b-0 !bg-[#072B20] hover:!bg-[#072B20] [&>th]:!h-[30px] [&>th]:!p-0 [&>th]:!text-[11px] [&>th]:!font-extrabold [&>th]:!uppercase [&>th]:!tracking-[.1em] [&>th]:!text-[#8FBFA8]">
                <TableHead colSpan={4} />
                {dayMode && <TableHead className={cn('!text-center', SK_RULE, SK_OPEN)}>Open</TableHead>}
                <TableHead colSpan={2} className={cn('!text-center !text-[#9FE3BF]', SK_RULE, SK_IN)}>In</TableHead>
                <TableHead className={cn('!text-center !text-[#F0AFAA]', SK_RULE, SK_OUT)}>Out</TableHead>
                <TableHead className={cn('!text-center !text-[#C7F03F]', SK_RULE, SK_CLOSE)}>Close</TableHead>
                <TableHead />
              </TableRow>
            )}
            <TableRow className={cn('bg-slate-200 hover:bg-slate-200', __WEB__ && cn(SK_HEAD, '!border-b-0'))}>
              <TableHead className={cn('text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && '!text-white')}>SKU</TableHead>
              <TableHead className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">Pack</TableHead>
              {/* What a full pack weighs, beside the size of one piece. */}
              <TableHead className={cn('text-left text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && '!text-white')}>
                Total
              </TableHead>
              {/* The unit every figure on the row is counted in — the SKU's own
                  Type off the Packed SKU master. Without it the numbers across
                  the row are bare counts of an unnamed thing: Pack size alone
                  does not say whether 3,303 is jars, tins or pouches. */}
              <TableHead className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">Type</TableHead>
              {dayMode && (
                <TableHead className={cn('text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && cn(SK_RULE, SK_OPEN))}>Opening</TableHead>
              )}
              {/* PACKING AND TIDYING UP ARE NOT THE SAME EVENT.
                  Both were summed into "Packed in", so a shelf found 982 too
                  high read as if 982 tins had been packed and then unpacked.
                  Output belongs in one column and the corrections in another,
                  and the closing balance is still the two together. */}
              <TableHead className={cn('text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && cn(SK_RULE, SK_IN))}>
                <span className="inline-flex items-center gap-1">
                  Adj.
                  <InfoTip text="Corrections only — somebody deciding the count on the shelf was wrong. Packing is the column after this one. The closing balance is opening + packed + adj − dispatched." />
                </span>
              </TableHead>
              <TableHead className={cn('text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && cn(SK_RULE, SK_IN))}>
                {dayMode ? 'Packed in' : 'Packed (total)'}
              </TableHead>
              <TableHead className={cn('text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && cn(SK_RULE, SK_OUT))}>
                {dayMode ? 'Dispatch' : 'Sold'}
              </TableHead>
              <TableHead className={cn('text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && cn(SK_RULE, SK_CLOSE, '!text-[#C7F03F]'))}>
                {dayMode ? 'Closing' : 'On hand'}
              </TableHead>
              {!__WEB__ && (
              <TableHead className="text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                {dayMode ? 'Closing (MT)' : 'On hand (MT)'}
              </TableHead>
              )}
              <TableHead className={cn('w-[64px] text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && SK_RULE)}>
                Update
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={(dayMode ? 11 : 10) - (__WEB__ ? 1 : 0)} className="py-12 text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : shown.length === 0 ? (
              <TableRow>
                <TableCell colSpan={(dayMode ? 11 : 10) - (__WEB__ ? 1 : 0)} className="py-12 text-center text-muted-foreground">
                  {rows.length === 0
                    ? 'No SKUs. Add packagings under Masters → Packed SKU first.'
                    : 'No SKU matches this search.'}
                </TableCell>
              </TableRow>
            ) : (
              <>
                {shown.map((r, i) => {
                  const onHand = Number(r.on_hand) || 0
                  // Split at the source by kind — see skustock.ts. `added`
                  // remains the net of the two and is what every balance is
                  // struck off; these two are how it is made up.
                  const packQty = dayMode ? Number(r.packed_on) || 0 : Number(r.packed_in) || 0
                  const adjQty = dayMode ? Number(r.adj_on) || 0 : Number(r.adj_in) || 0
                  const inQty = packQty
                  const outQty = dayMode ? Number(r.sold_on) || 0 : Number(r.sold) || 0
                  const touched = inQty > 1e-6 || outQty > 1e-6
                  const part = parts.get(Number(r.id))
                  // A quantity in the SKU's OWN Type, and nothing else.
                  //
                  // This used to append the same figure divided by the master's
                  // per-case count: 100 packed showed as "100 (2.5 case)". Every
                  // number the register holds for this SKU is a count of its own
                  // Type, so restating it as cases put a second unit on the row
                  // that no entry was ever made in — and where the master's
                  // per-case figure disagrees with the Type, that second number
                  // was simply wrong.
                  const asCases = (pieces: number): string =>
                    `${formatNum(pieces)} ${pieceLabel(r)}`
                  // Pieces and tonnage are two different questions and the row
                  // was only answering the second one at Closing. A pack count
                  // means nothing across SKUs of different sizes — 45 boxes of
                  // 8.4kg and 45 tins of 15kg are not comparable quantities —
                  // so every count states what it weighs underneath it.
                  const mtOf = (pieces: number): number => pieces * unitMT(r)
                  // The tonnage as a chip, not a slash.
                  //
                  // "1,548 / 23.22 MT" is one string doing two jobs: the count
                  // in the SKU's own Type, which is what was entered, and what
                  // that weighs, which is what compares across SKUs. Run
                  // together they read as a fraction. Boxed, the count stays
                  // the figure and the weight sits beside it as a second fact.
                  const mtLine = (pieces: number): React.JSX.Element | null =>
                    Math.abs(pieces) > 1e-9 && Number(r.base_per_pouch || 0) > 0 ? (
                      <span className="ml-1.5 inline-block whitespace-nowrap rounded-[2px] border border-[#D6E2D6] bg-[#F1F5EF] px-[6px] py-[1px] align-middle text-[11.5px] font-bold text-[#33473E]">
                        {formatNum(mtOf(pieces))} MT
                      </span>
                    ) : null
                  // Who took it. One line per invoice, so a party appearing on
                  // two invoices shows as two lines rather than one lump.
                  const outLines = ((part?.dispatch || []) as Row[]).map((dr) => ({
                    left: formatDateShort(dr.sale_date),
                    mid: `${dr.customer || 'Unknown'} · ${dr.invoice_no || 'no invoice no'}`,
                    right: asCases(Number(dr.pieces) || 0)
                  }))
                  // A correction is not packing, and lumping the two together
                  // is how a hand-typed fix passes for production. It is split
                  // on what the entry SAYS it is now that it is asked for; the
                  // sign is only the fallback for entries made before that, and
                  // the backend already applies it.
                  const adjustments = (part?.packed_in || []) as Row[]
                  const fixes = adjustments.filter((a) => String(a.kind) === 'correction')
                  const inLines = adjustments
                    .filter((a) => String(a.kind) !== 'correction')
                    .map((a) => ({
                      left: formatDateShort(a.adj_date),
                      mid: String(a.note || 'Packed'),
                      right: asCases(Number(a.delta) || 0)
                    }))
                  const fixLines = fixes.map((a) => ({
                    left: formatDateShort(a.adj_date),
                    // Who made it matters more than anything else on the line —
                    // a correction is somebody's judgement, not a measurement.
                    mid: `${a.note || 'Correction'}${a.created_by ? ` · ${a.created_by}` : ''}`,
                    right: `${Number(a.delta) > 0 ? '+' : ''}${asCases(Number(a.delta) || 0)}`
                  }))
                  const fixNet = fixes.reduce((t, a) => t + (Number(a.delta) || 0), 0)
                  return (
                    <TableRow
                      key={r.id as number}
                      className={cn(
                        'border-b',
                        i % 2 === 1 && 'bg-muted/30',
                        touched && 'bg-sky-50/70 hover:bg-sky-50',
                        // The zebra and the moved-today tint both painted the
                        // whole row, which the column washes now do better and
                        // more meaningfully. "Moved today" survives as a mark
                        // on the name cell — see below — because a cell
                        // background covers its row's anyway.
                        __WEB__ && '!border-b-[#DCE7DB] !bg-transparent'
                      )}
                    >
                      <TableCell className={cn('font-medium', __WEB__ && cn('!text-[12.5px] !font-bold !text-[#0A1F17]', touched && '!bg-[#F5FBF7] !shadow-[inset_3px_0_0_#C7F03F]'))}>
                        <div className="flex items-center gap-1.5">
                          <span>{r.name}</span>
                          {/* A correction that only shows up if somebody thinks
                              to hover is a correction nobody reviews. */}
                          {fixes.length > 0 && (
                            <CellWithWorkings
                              value={fixes.length === 1 ? 'Corrected' : `Corrected ×${fixes.length}`}
                              className="shrink-0 rounded bg-amber-100 px-1.5 py-px text-[9.5px] font-bold uppercase tracking-wide text-amber-800 no-underline"
                              title={dayMode ? `Hand corrections on ${formatDate(date)}` : 'Hand corrections — all time'}
                              lines={fixLines}
                              footer={`Net ${fixNet > 0 ? '+' : ''}${asCases(fixNet)} by hand — typed in, not counted off a production or dispatch entry.`}
                            />
                          )}
                        </div>
                      </TableCell>
                      <TableCell className={cn('whitespace-nowrap text-muted-foreground', __WEB__ && '!text-[11.5px] !font-semibold !text-[#5A6B62]')}>{unitLabel(r)}</TableCell>
                      {/* A property of the SKU, so it is here whether or not
                          any is on hand — an empty shelf does not change what
                          a case weighs. */}
                      <TableCell className={cn('whitespace-nowrap text-left tabular-nums', __WEB__ && (packTotal(r).qty > 0 ? '!text-[12.5px] !font-bold !text-[#0A1F17]' : '!text-[12.5px] !font-semibold !text-[#C3D2C6]'))}>
                        {packTotal(r).qty > 0 ? (
                          <>
                            {formatNum(packTotal(r).qty)}
                            <span className="ml-1 text-[10.5px] font-semibold text-[#5A6B62]">{packTotal(r).uom}</span>
                          </>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <span className={cn('rounded bg-slate-100 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-slate-600', __WEB__ && '!rounded-[2px] !border !border-[#DCE7DB] !bg-[#EAF0E9] !px-[7px] !py-[2px] !text-[9.5px] !font-extrabold !tracking-[.09em] !text-[#33473E]')}>
                          {pieceLabel(r)}
                        </span>
                      </TableCell>
                      {dayMode && (
                        <TableCell className={cn('text-right tabular-nums text-muted-foreground', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BOPEN))}>
                          {Number(r.opening) ? (
                            <CellWithWorkings
                              value={formatNum(r.opening)}
                              title={`Brought forward into ${formatDate(date)}`}
                              lines={[
                                { left: 'Packed in', mid: 'everything before this date', right: asCases(Number(r.added_before) || 0) },
                                { left: 'Dispatched', mid: 'everything before this date', right: `−${asCases(Number(r.sold_before) || 0)}` }
                              ]}
                              footer={`= ${asCases(Number(r.opening) || 0)} on hand at the start of the day`}
                            />
                          ) : (
                            '—'
                          )}
                          {__WEB__ && mtLine(Number(r.opening) || 0)}
                        </TableCell>
                      )}
                      {/* A correction reads as what it is: signed, because
                          "the count was too high" and "too low" are opposite
                          events and an unsigned figure makes them look alike.
                          Nothing at all shows as a dash rather than a zero —
                          no correction is not a correction of nothing. */}
                      <TableCell
                        className={cn(
                          'text-right font-medium tabular-nums',
                          adjQty < -1e-6 ? 'text-amber-700' : adjQty > 1e-6 ? 'text-sky-700' : 'text-muted-foreground',
                          __WEB__ && cn(SK_NUM, SK_BRULE, SK_BIN)
                        )}
                      >
                        {Math.abs(adjQty) > 1e-6 ? (
                          <CellWithWorkings
                            value={`${adjQty > 0 ? '+' : '−'}${formatNum(Math.abs(adjQty))}`}
                            className={adjQty < 0 ? 'text-amber-700' : 'text-sky-700'}
                            title={dayMode ? `Corrections on ${formatDate(date)}` : 'Corrections — all time'}
                            lines={fixLines}
                            footer={`${fixLines.length} correction${fixLines.length === 1 ? '' : 's'}`}
                          />
                        ) : (
                          '—'
                        )}
                        {__WEB__ && Math.abs(adjQty) > 1e-6 && mtLine(adjQty)}
                        {/* The comment, without hovering — a correction is
                            somebody's judgement and the reason is the point. */}
                        {fixes.some((a) => String(a.note || '').trim()) && (
                          <div
                            className="ml-auto mt-0.5 max-w-[190px] truncate text-right text-[10.5px] font-semibold italic text-[#8A5300]"
                            title={fixes.map((a) => `${formatDateShort(a.adj_date)} · ${a.note || 'Correction'}`).join(' | ')}
                          >
                            {fixes.map((a) => String(a.note || '').trim()).filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className={cn('text-right font-medium tabular-nums text-emerald-700', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BIN))}>
                        {inQty ? (
                          <CellWithWorkings
                            value={formatNum(inQty)}
                            className="text-emerald-700"
                            title={dayMode ? `Packed in on ${formatDate(date)}` : 'Packed in — all time'}
                            lines={inLines}
                            footer={`${inLines.length} packing entr${inLines.length === 1 ? 'y' : 'ies'}`}
                          />
                        ) : (
                          '—'
                        )}
                        {__WEB__ && mtLine(inQty)}
                      </TableCell>
                      <TableCell className={cn('text-right font-medium tabular-nums text-red-600', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BOUT))}>
                        {outQty ? (
                          <CellWithWorkings
                            value={formatNum(outQty)}
                            className="text-red-600"
                            title={dayMode ? `Dispatched on ${formatDate(date)} — by party` : 'Dispatched — by party'}
                            lines={outLines}
                            footer={`${outLines.length} invoice${outLines.length === 1 ? '' : 's'} · ${formatNum((outQty * Number(r.base_per_pouch || 0)) / 1000)} MT`}
                          />
                        ) : (
                          '—'
                        )}
                        {__WEB__ && mtLine(outQty)}
                      </TableCell>
                      <TableCell className={cn('text-right font-bold tabular-nums', onHand < -1e-6 ? 'text-red-600' : 'text-slate-900', __WEB__ && cn('doc-ref !text-[13px] !font-bold', SK_BRULE, SK_BCLOSE, onHand < -1e-6 ? '!text-[#B3261E]' : '!text-[#0A1F17]'))}>
                        <CellWithWorkings
                          value={formatNum(onHand)}
                          className={onHand < -1e-6 ? 'text-red-600' : 'text-slate-900'}
                          title={dayMode ? `How ${formatDate(date)} closed` : 'How the balance stands'}
                          lines={
                            dayMode
                              ? [
                                  { left: 'Opening', right: asCases(Number(r.opening) || 0) },
                                  { left: 'Packed in', right: `+${asCases(inQty)}` },
                                  ...(Math.abs(adjQty) > 1e-6
                                    ? [{ left: 'Corrections', right: `${adjQty > 0 ? '+' : '−'}${asCases(Math.abs(adjQty))}` }]
                                    : []),
                                  { left: 'Dispatched', right: `−${asCases(outQty)}` }
                                ]
                              : [
                                  { left: 'Packed in', right: asCases(Number(r.packed_in) || 0) },
                                  ...(Math.abs(Number(r.adj_in) || 0) > 1e-6
                                    ? [
                                        {
                                          left: 'Corrections',
                                          right: `${Number(r.adj_in) > 0 ? '+' : '−'}${asCases(Math.abs(Number(r.adj_in) || 0))}`
                                        }
                                      ]
                                    : []),
                                  { left: 'Dispatched', right: `−${asCases(Number(r.sold) || 0)}` }
                                ]
                          }
                          footer={
                            onHand < -1e-6
                              ? r.negative_since
                                ? `= ${asCases(onHand)} — below zero since ${formatDate(r.negative_since)}` +
                                  `${daysApart(String(r.negative_since), sheetDate) > 0 ? `, ${daysApart(String(r.negative_since), sheetDate)} days now` : ' — today'}` +
                                  `. Every figure since carries the same error forward.`
                                : `= ${asCases(onHand)} — below zero, so more has gone out than was ever packed in`
                              : `= ${asCases(onHand)} · ${formatNum(skuMT(r))} MT`
                          }
                          extra={
                            onHand < -1e-6 && r.negative_since ? (
                              <div className="mt-1.5 border-t border-white/20 pt-1.5">
                                <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-widest text-rose-300">
                                  Went negative on {formatDate(r.negative_since)}
                                </div>
                                {/* The day it first went under is the day whose
                                    paperwork has the answer — so the balance
                                    either side of that day is spelled out
                                    rather than left to be worked back to. */}
                                <div className="space-y-0.5 text-[11px]">
                                  <div className="flex items-baseline gap-2">
                                    <span className="text-white/60">Stood at</span>
                                    <span className="ml-auto font-semibold tabular-nums">
                                      {asCases(Number(r.negative_trigger?.before) || 0)}
                                    </span>
                                  </div>
                                  {Number(r.negative_trigger?.sale) > 0 && (
                                    <div className="flex items-baseline gap-2">
                                      <span className="text-white/60">Dispatched that day</span>
                                      <span className="ml-auto font-semibold tabular-nums text-rose-300">
                                        −{asCases(Number(r.negative_trigger?.sale) || 0)}
                                      </span>
                                    </div>
                                  )}
                                  {Math.abs(Number(r.negative_trigger?.adj) || 0) > 1e-6 && (
                                    <div className="flex items-baseline gap-2">
                                      <span className="text-white/60">Packed / corrected that day</span>
                                      <span className="ml-auto font-semibold tabular-nums">
                                        {Number(r.negative_trigger?.adj) > 0 ? '+' : ''}
                                        {asCases(Number(r.negative_trigger?.adj) || 0)}
                                      </span>
                                    </div>
                                  )}
                                </div>
                                <div className="mt-1 text-[10px] text-white/70">
                                  It has not been back above zero since. Fix that day and the rest follows.
                                </div>
                              </div>
                            ) : undefined
                          }
                        />
                        {__WEB__ && mtLine(onHand)}
                      </TableCell>
                      {/* ...so the column that existed only to carry it goes.
                          Two cells side by side saying the same thing is worse
                          than either of them alone. */}
                      {!__WEB__ && (
                      <TableCell className="text-right tabular-nums text-violet-700">{formatNum(skuMT(r))}</TableCell>
                      )}
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          title={dayMode ? `Add / remove packs on ${formatDate(date)}` : 'Add / remove packs'}
                          onClick={() => openAdjust(r)}
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
                <TableRow className={cn('border-t-2 border-amber-500 bg-amber-100 hover:bg-amber-100', __WEB__ && '!border-0 !bg-[#0B3D2E] hover:!bg-[#0B3D2E]')}>
                  {/* Nothing is summed under Total: adding pack weights
                      answers no question, and adding KG to L answers a wrong
                      one. The sheet's tonnage is at Closing, where it has
                      always been. */}
                  <TableCell colSpan={dayMode ? 5 : 4} className={cn('font-bold uppercase tracking-wide text-amber-900', __WEB__ && '!text-[11.5px] !font-extrabold !tracking-[.09em] !text-white')}>
                    Total{shown.length !== rows.length ? ' (filtered)' : ''}
                  </TableCell>
                  {/* The corrections, totalled and signed. Kept out of the
                      packed total above so that figure is a day's output and
                      nothing else. */}
                  {(() => {
                    const adjTotal = shown.reduce((t, r) => t + (dayMode ? Number(r.adj_on) || 0 : Number(r.adj_in) || 0), 0)
                    return (
                      <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#9FE3BF]'))}>
                        {Math.abs(adjTotal) > 1e-6 ? `${adjTotal > 0 ? '+' : '−'}${formatNum(Math.abs(adjTotal))}` : '—'}
                      </TableCell>
                    )
                  })()}
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#9FE3BF]'))}>
                    {formatNum(shown.reduce((s, r) => s + (dayMode ? Number(r.packed_on) || 0 : Number(r.packed_in) || 0), 0))}
                    {__WEB__ && Math.abs(shownInMT) > 1e-9 && (
                      <span className="whitespace-nowrap text-[11px] font-semibold text-[#9FE3BF]">
                        <span className="text-[#8FBFA8]">{' / '}</span>
                        {formatNum(shownInMT)} MT
                      </span>
                    )}
                  </TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, '!font-bold', '!text-[#F0AFAA]'))}>
                    {formatNum(shown.reduce((s, r) => s + (dayMode ? Number(r.sold_on) || 0 : Number(r.sold) || 0), 0))}
                    {__WEB__ && Math.abs(shownOutMT) > 1e-9 && (
                      <span className="whitespace-nowrap text-[11px] font-semibold text-[#F0AFAA]">
                        <span className="text-[#C89A96]">{' / '}</span>
                        {formatNum(shownOutMT)} MT
                      </span>
                    )}
                  </TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, SK_RULE, SK_CLOSE, '!font-bold', '!text-[#C7F03F]'))}>
                    {formatNum(shown.reduce((s, r) => s + (Number(r.on_hand) || 0), 0))}
                    {__WEB__ && (
                      <span className="whitespace-nowrap text-[11px] font-semibold text-[#DDF58F]">
                        <span className="text-[#8FBFA8]">{' / '}</span>
                        {formatNum(shownMT)} MT
                      </span>
                    )}
                  </TableCell>
                  {!__WEB__ && (
                  <TableCell className="text-right font-bold tabular-nums text-amber-900">{formatNum(shownMT)} MT</TableCell>
                  )}
                  <TableCell />
                </TableRow>
              </>
            )}
          </TableBody>
        </Table>
      </div>
      {!__WEB__ && (
      <p className="text-xs text-muted-foreground">
        {dayMode
          ? 'Day wise: opening (brought forward) + packed in on this date − dispatched on this date = closing. Rows with movement on the day are tinted. Closing (MT) = pieces × pack size (1 L counted as 1 KG). Use the sliders icon for one SKU, or Count sheet → Upload closing to set the whole day at once.'
          : 'All time: packs added − packs sold on dispatched PACKED sales = on hand. On hand (MT) = pieces × pack size (1 L counted as 1 KG).'}
      </p>
      )}
      </>
      )}

      <Dialog open={!!adjustRow} onOpenChange={(o) => !o && setAdjustRow(null)}>
        {/* Wider and scrollable: it now carries the entry list as well as the
            form, and a 14-entry SKU should not push Save off the screen. */}
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Update packed stock — {adjustRow?.name}</DialogTitle>
          </DialogHeader>
          {/* WHAT IS ON THE SHELF, BEFORE ANYTHING IS TYPED.
              The figure being changed was at the bottom of the form, under the
              note, which is the last place it is looked for — and the pack
              size it is counted in was nowhere at all, though it is the one
              fact that decides whether a typed number is right. */}
          {adjustRow && (
            <div className="-mt-1 flex flex-wrap items-end justify-between gap-3 rounded-[4px] border border-[#E4ECE3] bg-[#F7FAF6] px-3 py-2">
              <div className="min-w-0">
                <div className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">On the shelf now</div>
                <div className="text-[19px] font-extrabold leading-tight tabular-nums text-[#0A1F17]">
                  {formatNum(Number(adjustRow.on_hand) || 0)}{' '}
                  <span className="text-[12px] font-bold text-[#5A6B62]">{pieceLabel(adjustRow)}</span>
                </div>
              </div>
              {/* THE WEIGHT OF WHAT IS BEING COUNTED, NOT OF A POUCH.
                  base_per_pouch is ONE POUCH however the SKU is ticked, and
                  pouches_per_box is how many of them a box holds. Every SKU in
                  these books held one piece to a box until PANGHAT 1 LTR X 20P
                  arrived — 0.893 KG a pouch, twenty to the box — and this strip
                  printed "0.893 KG per box" and a tonnage twenty times short of
                  the entry sitting two inches below it. unitMT is the same
                  conversion the register and the export already use. */}
              <div className="text-right text-[11px] leading-tight text-[#5A6B62]">
                <div>
                  <b className="text-[#0A1F17]">
                    {formatNum(unitMT(adjustRow) * 1000)} {String(adjustRow.base_uom || 'KG')}
                  </b>{' '}
                  per {pieceLabel(adjustRow).toLowerCase()}
                  {Number(adjustRow.pouches_per_box) > 1 &&
                    String(adjustRow.pouch_label || '').trim().toLowerCase() === 'box' && (
                      <span className="text-[10px]">
                        {' '}
                        ({formatNum(adjustRow.pouches_per_box)} × {formatNum(adjustRow.base_per_pouch)})
                      </span>
                    )}
                </div>
                <div>
                  ={' '}
                  <b className="text-[#0A1F17]">
                    {formatNum((Number(adjustRow.on_hand) || 0) * unitMT(adjustRow))} MT
                  </b>{' '}
                  on hand
                </div>
                {!!packFloor && (
                  <div className="text-[10px] text-[#8CA396]">counted from {formatDate(packFloor)}</div>
                )}
              </div>
            </div>
          )}
          {adjustRow && (() => {
            const onHand = Number(adjustRow.on_hand) || 0
            const amt = Number(adjustForm.amount) || 0
            const pieces = amt
            const delta = adjustForm.mode === 'add' ? pieces : -pieces
            const newHand = onHand + delta
            return (
              // min-w-0, AND IT IS NOT DECORATION.
              //
              // DialogContent is a grid, and a grid item's automatic minimum
              // size is its MIN-CONTENT — so one unbreakable string anywhere
              // inside forces the whole column wider than the dialog and every
              // other row stretches with it. The entry notes below are the
              // string: a 122-character correction note set nowrap has a
              // min-content of 776px against a 655px dialog, which is why the
              // form, the Packing/Correction cards and the quantity box all ran
              // off the right edge behind a horizontal scrollbar. Zero here lets
              // the column shrink to the dialog and the text wrap inside it.
              <div className="min-w-0 space-y-3">
                {/* Asked before anything else, because it changes what the
                    entry MEANS. Packing is production; a correction is somebody
                    deciding the count was wrong, and the register now says so
                    on the row rather than leaving it to look like output. */}
                <div className="flex gap-2">
                  {(
                    [
                      ['packing', 'Packing', 'Real packs off the line'],
                      ['correction', 'Correction', 'The count was wrong']
                    ] as const
                  ).map(([k, label, hint]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() =>
                        setAdjustForm((p) => ({ ...p, kind: k, mode: k === 'packing' ? 'add' : p.mode }))
                      }
                      className={cn(
                        'flex-1 rounded-md border px-3 py-2 text-left',
                        adjustForm.kind === k
                          ? k === 'correction'
                            ? 'border-amber-500 bg-amber-50 text-amber-900'
                            : 'border-sky-500 bg-sky-50 text-sky-900'
                          : 'hover:bg-muted/40'
                      )}
                    >
                      <div className="text-sm font-medium">{label}</div>
                      <div className="text-[10.5px] leading-tight text-muted-foreground">{hint}</div>
                    </button>
                  ))}
                </div>
{/* Packing only ever ADDS — it is what came off the line, and a negative
                    run does not exist. A correction can go either way, because the
                    count being wrong is as often too high as too low. */}
                {adjustForm.kind === 'correction' && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setAdjustForm((p) => ({ ...p, mode: 'add' }))}
                      className={cn(
                        'flex-1 rounded-md border px-3 py-2 text-sm font-medium',
                        adjustForm.mode === 'add' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'hover:bg-muted/40'
                      )}
                    >
                      + Count was too low
                    </button>
                    <button
                      type="button"
                      onClick={() => setAdjustForm((p) => ({ ...p, mode: 'remove' }))}
                      className={cn(
                        'flex-1 rounded-md border px-3 py-2 text-sm font-medium',
                        adjustForm.mode === 'remove' ? 'border-red-500 bg-red-50 text-red-700' : 'hover:bg-muted/40'
                      )}
                    >
                      − Count was too high
                    </button>
                  </div>
                )}
{/* Always the SKU's own Type — the unit the Packaging master calls
                    it and the unit the register counts in. It used to offer Case as
                    well, and on a 40-per-case SKU that is the difference between 12
                    and 480: cases typed here were read as pieces and sent an SKU tens
                    of thousands negative. One unit, no conversion to get wrong. The
                    case equivalent is shown underneath for anyone counting in cases. */}
                <div className="flex flex-col gap-1.5">
                  <Label>Quantity to {adjustForm.mode === 'add' ? 'add' : 'remove'}</Label>
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      autoFocus
                      className="flex-1"
                      value={adjustForm.amount}
                      onChange={(e) => setAdjustForm((p) => ({ ...p, amount: e.target.value }))}
                    />
                    <div className="flex h-9 shrink-0 items-center rounded-md bg-muted px-3 text-[13px] font-medium text-muted-foreground">
                      {pieceLabel(adjustRow)}
                    </div>
                  </div>
                  {/* The tonnage with its working shown, in the SKU's own
                      Type and nothing else. It used to print the MT alone and
                      then the same quantity again as a Case count, which put
                      two units in front of someone who had typed one — and
                      hid which figure off the Packaging master it had used.
                      Spelling out "× N per box" makes a wrong master figure
                      visible here instead of only in the tonnage. */}
                  {amt > 0 && (
                    <div className="text-[11px] text-muted-foreground">
                      {formatNum(amt)} {pieceLabel(adjustRow)} × {formatNum(unitMT(adjustRow) * 1000)}{' '}
                      {String(adjustRow.base_uom || 'KG')} per {pieceLabel(adjustRow).toLowerCase()} ={' '}
                      <b className="text-foreground">{formatNum(amt * unitMT(adjustRow))} MT</b> off the plant tank
                    </div>
                  )}
                </div>
                {/* THE ANSWER, BESIDE THE QUESTION.
                    What the shelf becomes was stated at the foot of the form,
                    below the note — three fields away from the box that
                    decides it. It belongs here, where the number is typed. */}
                {amt > 0 && (
                  <div
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-2 rounded-[4px] border px-3 py-2',
                      newHand < -1e-9 ? 'border-[#F0C9C4] bg-[#FDF3F2]' : 'border-[#BFE3CB] bg-[#F1F9F4]'
                    )}
                  >
                    <div className="text-[12px] text-[#33473E]">
                      <span className="tabular-nums">{formatNum(onHand)}</span>
                      <span className="mx-1.5 text-[#8CA396]">→</span>
                      <span
                        className={cn(
                          'text-[15px] font-extrabold tabular-nums',
                          newHand < -1e-9 ? 'text-[#B3261E]' : 'text-[#0B6B45]'
                        )}
                      >
                        {formatNum(newHand)}
                      </span>{' '}
                      <span className="text-[11px] font-semibold text-[#5A6B62]">{pieceLabel(adjustRow)}</span>
                    </div>
                    <div
                      className={cn(
                        'rounded-[2px] px-1.5 py-[2px] text-[11px] font-extrabold tabular-nums',
                        delta < 0 ? 'bg-[#FDECEA] text-[#B3261E]' : 'bg-[#E9F5EE] text-[#0B6B45]'
                      )}
                    >
                      {delta > 0 ? '+' : '−'}
                      {formatNum(Math.abs(delta))} {pieceLabel(adjustRow)}
                    </div>
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  <Label>Date</Label>
                  <DatePicker value={adjustForm.date} onChange={(v) => setAdjustForm((p) => ({ ...p, date: v || '' }))} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>
                    {adjustForm.kind === 'correction' ? 'What is being corrected *' : 'Note (optional)'}
                  </Label>
                  <Input
                    value={adjustForm.note}
                    onChange={(e) => setAdjustForm((p) => ({ ...p, note: e.target.value }))}
                    placeholder={
                      adjustForm.kind === 'correction'
                        ? 'e.g. counted in cases by mistake on 12-08'
                        : 'e.g. packed today'
                    }
                  />
                  {adjustForm.kind === 'correction' && (
                    <span className="text-[10.5px] text-muted-foreground">
                      This will be flagged on the register as a hand correction, against your name.
                    </span>
                  )}
                </div>
                {/* Kept only for the case where nothing has been typed yet:
                    once there is a figure the card above states the result. */}
                {amt <= 0 && (
                <div className="rounded-md bg-muted px-3 py-2 text-sm">
                  On hand: <span className="tabular-nums">{formatNum(onHand)}</span> →{' '}
                  <span className={cn('font-semibold tabular-nums', newHand < -1e-9 && 'text-red-600')}>{formatNum(newHand)}</span>{' '}
                  <span className="text-[11px] text-muted-foreground">{pieceLabel(adjustRow)}</span>
                  {newHand < -1e-9 && (
                    <div className="mt-1 text-[11px] font-medium text-red-600">
                      That would take this SKU below zero — this box counts in{' '}
                      {pieceLabel(adjustRow).toLowerCase()}s, so check the figure is not a case or kilo total.
                    </div>
                  )}
                </div>
                )}
                {/* The below-zero warning still has to be said when a figure
                    HAS been typed — that is precisely when it matters. */}
                {amt > 0 && newHand < -1e-9 && (
                  <p className="text-[11px] font-medium text-red-600">
                    That would take this SKU below zero — this box counts in{' '}
                    {pieceLabel(adjustRow).toLowerCase()}s, so check the figure is not a case or kilo total.
                  </p>
                )}
                {error && <p className="text-sm text-red-600">{error}</p>}

                {/* What is already on this SKU.
                    ---------------------------------------------------------
                    Each row says whether it moved OIL or only pieces, because
                    those are different acts and the difference is invisible
                    otherwise: a +1,000 packing followed by a −1,000 correction
                    nets to nil on the shelf and still leaves the plant tank 15
                    MT down. Deleting the packing entry is what puts that back.

                    Dispatches are not listed. They are sale lines, undone by
                    editing the invoice — showing them here with a bin beside
                    them would offer a deletion this screen must not perform. */}
                <div className="overflow-hidden rounded-lg border">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5">
                    <span className="text-[10.5px] font-bold uppercase tracking-wide text-[#334155]">
                      Entries on this SKU
                    </span>
                    <span className="flex items-center gap-1.5 text-[11px] text-[#475569]">
                      {(
                        [
                          ['all', 'All'],
                          ['packing', 'Packing'],
                          ['correction', 'Corrections']
                        ] as const
                      ).map(([k, label]) => {
                        const n2 =
                          k === 'all' ? adjLog.length : adjLog.filter((a) => String(a.kind) === k).length
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setAdjLogKind(k)}
                            className={cn(
                              'rounded-[2px] px-1.5 py-[2px] text-[10.5px] font-bold',
                              adjLogKind === k ? 'bg-[#0B3D2E] text-white' : 'text-[#475569] hover:bg-black/5'
                            )}
                          >
                            {label} <span className="tabular-nums opacity-70">{n2}</span>
                          </button>
                        )
                      })}
                    </span>
                  </div>
                  {/* THE FIGURE AND ITS EVIDENCE HAVE TO AGREE, OR SAY WHY.
                      Entries before the opening are superseded by the count,
                      which is correct and was completely silent: "0 Box on
                      hand" directly above two packing runs totalling +2,176. */}
                  {!!packFloor && adjLog.some((a) => String(a.adj_date || '').slice(0, 10) < packFloor) && (
                    <div className="border-b bg-amber-50 px-3 py-2 text-[11px] leading-snug text-amber-900">
                      The packed shelf was counted on <b>{formatDate(packFloor)}</b>, and a counted shelf already
                      accounts for everything packed and sold before it — so entries dated earlier are{' '}
                      <b>not in the on-hand figure</b>. To bring one in, date the packed opening earlier, or move the
                      entry on or after {formatDate(packFloor)}, or count these packs into the opening itself.
                    </div>
                  )}
                  <div className="max-h-60 overflow-y-auto">
                    {adjLogLoading ? (
                      <div className="px-3 py-6 text-center text-[12px] text-[#475569]">Reading the entries…</div>
                    ) : adjLog.length === 0 ? (
                      <div className="px-3 py-6 text-center text-[12px] text-[#475569]">
                        Nothing has been entered by hand against this SKU yet.
                      </div>
                    ) : adjLog.filter((a) => adjLogKind === 'all' || String(a.kind) === adjLogKind).length === 0 ? (
                      <div className="px-3 py-6 text-center text-[12px] text-[#475569]">
                        No {adjLogKind === 'packing' ? 'packing runs' : 'corrections'} on this SKU.
                      </div>
                    ) : (
                      adjLog.filter((a) => adjLogKind === 'all' || String(a.kind) === adjLogKind).map((a) => {
                        const pcs = Number(a.delta) || 0
                        const mt = Number(a.mt) || 0
                        const packing = String(a.kind) === 'packing'
                        // Superseded by the opening count — listed, because it
                        // happened, but plainly not part of the balance above.
                        const preFloor = !!packFloor && String(a.adj_date || '').slice(0, 10) < packFloor
                        return (
                          <div
                            key={String(a.id)}
                            className={cn(
                              'flex min-w-0 items-start gap-2 border-b px-3 py-2 last:border-0',
                              preFloor && 'bg-amber-50/40'
                            )}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="text-[12px] font-semibold tabular-nums text-[#0b1728]">
                                  {formatDate(a.adj_date)}
                                </span>
                                <span
                                  className={cn(
                                    'text-[12.5px] font-bold tabular-nums',
                                    pcs < 0 ? 'text-rose-700' : 'text-emerald-700'
                                  )}
                                >
                                  {pcs < 0 ? '−' : '+'}
                                  {formatNum(Math.abs(pcs))} {pieceLabel(adjustRow)}
                                </span>
                                <Badge
                                  variant={packing ? 'default' : 'warning'}
                                  className="text-[9.5px] uppercase"
                                >
                                  {packing ? 'Packing' : 'Correction'}
                                </Badge>
                                {preFloor && (
                                  <span
                                    title={`Before the packed opening of ${formatDate(packFloor)} — the count supersedes it, so it is not in the on-hand figure`}
                                    className="rounded-[2px] border border-amber-300 bg-amber-100 px-1.5 py-[1px] text-[9.5px] font-extrabold uppercase tracking-[.05em] text-amber-800"
                                  >
                                    not counted
                                  </span>
                                )}
                                <span className="text-[11px] font-medium text-[#475569]">
                                  {!packing
                                    ? 'shelf only — no oil moved'
                                    : mt > 0.0005
                                      ? `−${formatNum(mt)} MT from the plant tank`
                                      : mt < -0.0005
                                        ? `+${formatNum(-mt)} MT back to the plant tank`
                                        : 'no oil moved'}
                                </span>
                              </div>
                              {/* WRAPPED, NOT CLIPPED.
                                  This line carries the reason a correction was
                                  made — "reverses entry #209, that packing never
                                  happened" — which is the one thing anybody
                                  opens this list to read. On one line it was cut
                                  off mid-sentence, and it was also what pushed
                                  the dialog wider than itself. */}
                              <div className="break-words text-[11px] leading-snug text-[#475569]">
                                {String(a.created_by || 'unknown')}
                                {a.created_at ? ` · ${String(a.created_at).slice(0, 16).replace('T', ' ')}` : ''}
                                {a.note ? ` · “${String(a.note)}”` : ''}
                              </div>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 shrink-0 text-muted-foreground hover:text-red-600"
                              title="Remove this entry"
                              disabled={saving}
                              onClick={() => void removeAdj(a)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              </div>
            )
          })()}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdjustRow(null)} disabled={saving}>Close</Button>
            <Button onClick={saveAdjust} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// MNC / consignment stock: goods a supplier (e.g. BUNGE) keeps at our place.
// It is NOT our stock until invoiced, so it is shown separately here —
// deposited − invoiced = balance still owned by the supplier.
function MncStock(): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>([])
  const [lots, setLots] = useState<Row[]>([])
  const [invoices, setInvoices] = useState<Row[]>([])
  // STOCK OUT TO THE PARTY — the MNC taking its own stock back; and the open form (by party:product).
  const [mncOuts, setMncOuts] = useState<Row[]>([])
  const [outForm, setOutForm] = useState<{ key: string; date: string; qty: string; note: string; gate?: Record<string, unknown> | null; picking?: boolean } | null>(null)
  const [outSaving, setOutSaving] = useState(false)
  // Linking a hand-typed stock out to the gate out it left on.
  const [linkOut, setLinkOut] = useState<number | null>(null)
  const [gateChoices, setGateChoices] = useState<Record<string, unknown>[] | null>(null)
  const [gateQ, setGateQ] = useState('')
  const openLink = async (id: number): Promise<void> => {
    setLinkOut((cur) => (cur === id ? null : id))
    setGateQ('')
    try {
      setGateChoices(await window.api.consignment.outGateChoices())
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const doLink = async (id: number, gateId: number | null): Promise<void> => {
    try {
      await window.api.consignment.outLink(id, gateId)
      setLinkOut(null)
      await load(true)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState<Set<string>>(new Set())
  // Opening stock: what the MNC already held with us when the books started.
  // No gate entry behind it, so it is entered by hand.
  const [openingOpen, setOpeningOpen] = useState(false)
  // Which party and product the opening dialog opens on, when a row named
  // them. The form itself lives in ConsignmentOpeningDialog, which the
  // Consignment page opens too — see that file for why it is not here.
  const [openingSeed, setOpeningSeed] = useState<{ s?: unknown; p?: unknown }>({})
  // Period for the register: opening balance before it, deposits/invoices
  // within it — same convention as Book Stock's date range.
  const [mncFrom, setMncFrom] = useState('')
  const [mncTo, setMncTo] = useState('')
  const mncRanged = !!(mncFrom || mncTo)
  // The website's register: a search over the lots and invoices, and which of
  // the lots to show — every one, those still partly the party's, or those
  // invoiced in full.
  const [mncQuery, setMncQuery] = useState('')
  const [lotF, setLotF] = useState<'all' | 'open' | 'drawn'>('all')
  // Alt+F2 broadcasts a period from anywhere.
  const globalRangeMnc = useGlobalDateRange()
  useEffect(() => {
    if (globalRangeAppliesTo(globalRangeMnc, 'stock')) { setMncFrom(globalRangeMnc.from); setMncTo(globalRangeMnc.to) }
  }, [globalRangeMnc.version]) // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async (background = false) => {
    // Skipped on a live refresh: raising the spinner here is what made the
    // page blink every few seconds. The rows already on screen stay until the
    // new ones arrive. See useLiveRefresh.
    if (!background) setLoading(true)
    const [sm, ls, inv] = await Promise.all([
      window.api.consignment.summary(mncRanged ? { from: mncFrom, to: mncTo } : undefined),
      window.api.consignment.list('stock'),
      // The purchases that drew this stock down — the detail behind the
      // Invoiced column, on the same period as the summary.
      window.api.consignment.invoices(mncRanged ? { from: mncFrom, to: mncTo } : undefined)
    ])
    setRows(sm)
    setLots(ls)
    setInvoices(inv)
    setMncOuts(await window.api.consignment.outs(mncRanged ? { from: mncFrom, to: mncTo } : undefined).catch(() => [] as Row[]))
    setLoading(false)
  }, [mncRanged, mncFrom, mncTo])

  // The opening lot already recorded for a party + product, if any. A second
  // entry restates it rather than adding another row.
  // Every unbooked opening lot for a party + product. Normally one, but entries
  // made before opening stock became an update-in-place can leave several.
  const openingLotsFor = useCallback(
    (supplierId: unknown, productId: unknown): Row[] =>
      lots
        .filter(
          (l) =>
            Number(l.is_opening) === 1 &&
            l.order_id == null &&
            String(l.supplier_id) === String(supplierId || '') &&
            String(l.product_id) === String(productId || '')
        )
        // Newest first: the last figure entered is the one that counts.
        .sort((a, b) => Number(b.id) - Number(a.id)),
    [lots]
  )
  const openingLotFor = useCallback(
    (supplierId: unknown, productId: unknown): Row | undefined => openingLotsFor(supplierId, productId)[0],
    [openingLotsFor]
  )

  function openOpeningStock(supplierId?: unknown, productId?: unknown): void {
    setOpeningSeed({ s: supplierId, p: productId })
    setOpeningOpen(true)
  }

  useEffect(() => { load() }, [load])
  useLiveRefresh(load)


  const key = (r: Row): string => `${r.supplier_id}:${r.product_id}`
  function toggle(k: string): void {
    setOpen((p) => {
      const next = new Set(p)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  }

  // The Opening figure a row shows: the pre-books manual balance when there is
  // no period selected, or the period's computed opening (which already
  // folds that manual balance in, once it is dated before the range) once a
  // range is chosen — same convention as Book Stock's ranged Opening column.
  const openingFor = useCallback(
    (r: Row): number =>
      mncRanged
        ? Number(r.opening) || 0
        : openingLotsFor(r.supplier_id, r.product_id).reduce((s2, l) => s2 + (Number(l.qty) || 0), 0),
    [mncRanged, openingLotsFor]
  )

  // Roll up per supplier — the "MNC" view (all of Bunge's stock with us).
  const byParty = useMemo(() => {
    const m = new Map<string, { name: string; opening: number; deposited: number; invoiced: number; balance: number; rows: Row[] }>()
    for (const r of rows) {
      const k = String(r.supplier_name || '—')
      if (!m.has(k)) m.set(k, { name: k, opening: 0, deposited: 0, invoiced: 0, balance: 0, rows: [] })
      const g = m.get(k)!
      g.opening += openingFor(r)
      g.deposited += Number(r.deposited) || 0
      g.invoiced += Number(r.invoiced) || 0
      g.balance += Number(r.balance) || 0
      g.rows.push(r)
    }
    return Array.from(m.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [rows, openingFor])

  const tot = rows.reduce(
    (s, r) => ({
      deposited: s.deposited + (Number(r.deposited) || 0),
      invoiced: s.invoiced + (Number(r.invoiced) || 0),
      balance: s.balance + (Number(r.balance) || 0)
    }),
    { deposited: 0, invoiced: 0, balance: 0 }
  )
  const totOpening = byParty.reduce((s, g) => s + g.opening, 0)

  // Excel rows: party+product summary, then each of its lots underneath.
  const mncSheetRows = byParty.flatMap((g) =>
    g.rows.flatMap((p) => [
      {
        supplier_name: g.name,
        product_code: p.product_code || p.product_name,
        opening: openingFor(p),
        deposited: p.deposited,
        invoiced: p.invoiced,
        balance: p.balance,
        uom: p.uom,
        is_group: true
      },
      ...lots
        .filter(
          (l) =>
            String(l.supplier_id) === String(p.supplier_id) && String(l.product_id) === String(p.product_id)
        )
        .map((l) => ({
          supplier_name: g.name,
          product_code: p.product_code || p.product_name,
          deposit_date: l.deposit_date,
          tanker_no: l.tanker_no,
          gate_entry_no: l.gate_entry_no,
          weighed_qty: l.weighed_qty,
          shortage_pct: l.shortage_pct,
          deposited: l.qty,
          uom: l.uom,
          invoice_no: l.invoice_no,
          status: Number(l.qty) > 0 ? 'Completed' : 'Pending'
        }))
    ])
  )

  const mncSheetColumns: ExcelColumn[] = [
    { header: 'Party', key: 'supplier_name', value: (r: Row) => r.supplier_name || '' },
    { header: 'Product', key: 'product', value: (r: Row) => r.product_code || r.product_name || '' },
    { header: 'Opening', key: 'opening', align: 'right', numFmt: '#,##0.000', value: (r: Row) => Number(r.opening) || 0 },
    { header: 'Deposited', key: 'deposited', align: 'right', numFmt: '#,##0.000', value: (r: Row) => Number(r.deposited) || 0 },
    { header: 'Invoiced', key: 'invoiced', align: 'right', numFmt: '#,##0.000', value: (r: Row) => Number(r.invoiced) || 0 },
    { header: mncRanged ? 'Closing' : 'Balance', key: 'balance', align: 'right', numFmt: '#,##0.000', value: (r: Row) => Number(r.balance) || 0 },
    { header: 'UOM', key: 'uom', value: (r: Row) => r.uom || 'MT' },
    { header: 'Date', key: 'deposit_date', value: (r: Row) => (r.deposit_date ? formatDate(r.deposit_date) : '') },
    { header: 'Tanker', key: 'tanker_no', value: (r: Row) => r.tanker_no || '' },
    { header: 'Gate no', key: 'gate_entry_no', value: (r: Row) => r.gate_entry_no || '' },
    { header: 'Weighed', key: 'weighed_qty', align: 'right', numFmt: '#,##0.000', value: (r: Row) => Number(r.weighed_qty) || 0 },
    { header: 'Short %', key: 'shortage_pct', value: (r: Row) => (Number(r.shortage_pct) > 0 ? `${r.shortage_pct}%` : '') },
    { header: 'Status', key: 'status', value: (r: Row) => r.status || '' },
    { header: 'Invoice', key: 'invoice_no', value: (r: Row) => r.invoice_no || '' }
  ]

  // ── THE WEBSITE'S MNC REGISTER, from its canvas ─────────────────────
  // The same figures and the same actions as the register below — this is a
  // second drawing of it, not a second set of numbers. What it adds is the
  // answer to "where did each lot go": a bar per lot split by the invoices that
  // drew on it, the invoices listed with their quantities, and the part still
  // the party's — plus a search and an open / fully-invoiced filter on the lots.
  if (__WEB__) {
    const V = {
      deep: '#3D3179',
      mid: '#5B4BA8',
      soft: '#7A6DB8',
      muted: '#6B6590',
      faint: '#A9A3C4',
      edge: '#E2DEF2',
      rule: '#ECE9F6',
      head: '#F1EFF9',
      paper: '#FAF9FE'
    }
    const SHADES = ['#C4473D', '#E07B6F', '#A8322A', '#EFA096']
    const qq = mncQuery.trim().toLowerCase()
    const inRange = (d: unknown): boolean => {
      if (!mncRanged) return true
      const x = String(d || '').slice(0, 10)
      return (!mncFrom || x >= mncFrom) && (!mncTo || x <= mncTo)
    }
    const q3 = (v: number): string => formatNum(Math.round(v * 1000) / 1000)
    const sameRow = (x: Row, r: Row): boolean =>
      String(x.supplier_id) === String(r.supplier_id) && String(x.product_id) === String(r.product_id)

    type Parcel = { root: Row; parts: Row[]; received: number; drawn: Row[]; open: number }
    // ONE ROW PER LOT AS IT WAS RECEIVED — the slices an invoice cut from a
    // lot are folded back under it (see the same rule in the register below).
    const detailOf = (r: Row): { parcels: Parcel[]; invs: Row[] } => {
      const allMine = lots.filter((l) => sameRow(l, r))
      const byId = new Map(allMine.map((l) => [Number(l.id), l]))
      const rootOf = (l: Row): Row => {
        let cur = l
        for (let g = 0; g < 10 && cur.split_from != null && byId.has(Number(cur.split_from)); g++) {
          cur = byId.get(Number(cur.split_from)) as Row
        }
        return cur
      }
      const m = new Map<number, { root: Row; parts: Row[] }>()
      for (const l of allMine.filter((x) => inRange(x.deposit_date))) {
        const root = rootOf(l)
        const cur = m.get(Number(root.id)) || { root, parts: [] as Row[] }
        cur.parts.push(l)
        m.set(Number(root.id), cur)
      }
      const parcels = Array.from(m.values()).map(({ root, parts }) => ({
        root,
        parts,
        received: parts.reduce((t, p) => t + (Number(p.qty) || 0), 0),
        drawn: parts.filter((p) => p.order_id != null),
        open: Math.round(parts.filter((p) => p.order_id == null).reduce((t, p) => t + (Number(p.qty) || 0), 0) * 1000) / 1000
      }))
      // Newest deposit first; same day, the later entry first.
      parcels.sort(
        (a, b) =>
          String(b.root.deposit_date || '').slice(0, 10).localeCompare(String(a.root.deposit_date || '').slice(0, 10)) ||
          Number(b.root.id) - Number(a.root.id)
      )
      return { parcels, invs: invoices.filter((v) => sameRow(v, r)) }
    }
    // The parcels one invoice came off, read off the WHOLE deposit list — a
    // parcel deposited before the period is still the one it drew.
    const drawnBy = (orderId: unknown): { lot: string; term: string; qty: number }[] => {
      const seen = new Map<string, { lot: string; term: string; qty: number }>()
      for (const l of lots) {
        if (Number(l.order_id) !== Number(orderId)) continue
        const lot = String(l.lot_no || '').trim()
        const term = String(l.terminal_no || '').trim()
        const cur = seen.get(`${lot}|${term}`) || { lot, term, qty: 0 }
        cur.qty += Number(l.qty) || 0
        seen.set(`${lot}|${term}`, cur)
      }
      return Array.from(seen.values())
    }
    const parcelHits = (p: Parcel): boolean =>
      !qq ||
      [p.root.tanker_no, p.root.gate_entry_no, p.root.lot_no, p.root.terminal_no, p.root.note, ...p.drawn.map((d) => d.invoice_no)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(qq)
    const invoiceHits = (v: Row): boolean =>
      !qq ||
      [v.invoice_no, v.bargain_no, ...drawnBy(v.id).flatMap((g) => [g.lot, g.term])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(qq)
    const details = new Map(rows.map((r) => [key(r), detailOf(r)]))
    const allParcels = Array.from(details.values()).flatMap((d) => d.parcels)
    const openingParcels = allParcels.filter((p) => Number(p.root.is_opening) === 1).length
    // Counted off the products on the page, as the Invoiced figure is — the
    // invoice list itself also carries purchases of products held by nobody.
    const invCount = Array.from(details.values()).reduce((t, d) => t + d.invs.length, 0)
    const hasFilter = mncRanged || !!qq || lotF !== 'all'

    const chip = (text: string, tint: { bg: string; fg: string } | null, strong: boolean, small = false): React.JSX.Element => (
      <span
        className="doc-ref whitespace-nowrap rounded-[3px] font-bold"
        style={{
          fontSize: small ? 10 : 10.5,
          padding: small ? '1px 5px' : '2px 6px',
          background: tint ? tint.bg : '#EEF0F2',
          color: tint ? tint.fg : '#5A6B62',
          opacity: strong ? 1 : 0.78
        }}
      >
        {text}
      </span>
    )
    const tile = (o: { k: string; v: string; unit?: string; sub: string; icon: typeof Plus; accent: string; dark?: boolean }): React.JSX.Element => (
      <div
        key={o.k}
        className="relative min-w-0 overflow-hidden rounded-[12px]"
        style={{
          background: o.dark ? 'linear-gradient(160deg,#5E4DB0 0%,#3D3179 55%,#2C2360 100%)' : '#fff',
          border: `1px solid ${o.dark ? 'transparent' : V.edge}`,
          boxShadow: o.dark ? 'inset 0 1px 0 rgba(255,255,255,.12),0 14px 30px -16px rgba(61,49,121,.7)' : '0 1px 2px rgba(61,49,121,.04)',
          padding: '14px 16px'
        }}
      >
        <div
          className="pointer-events-none absolute"
          style={{
            top: -50,
            right: -50,
            width: 140,
            height: 140,
            borderRadius: '50%',
            background: `radial-gradient(circle,${o.dark ? 'rgba(199,188,240,.28)' : `${o.accent}1A`},transparent 70%)`
          }}
        />
        <div className="relative flex items-center gap-2">
          <o.icon className="h-[17px] w-[17px]" style={{ color: o.dark ? '#C7BCF0' : o.accent }} />
          <span className="text-[9.5px] font-extrabold uppercase tracking-[.13em]" style={{ color: o.dark ? '#C7BCF0' : V.muted }}>
            {o.k}
          </span>
        </div>
        <div className="relative mt-2 flex items-baseline gap-1.5">
          <span className="doc-ref whitespace-nowrap text-[21px] font-bold tracking-[-0.03em]" style={{ color: o.dark ? '#fff' : o.accent }}>
            {o.v}
          </span>
          {!!o.unit && (
            <span className="text-[11px] font-extrabold" style={{ color: o.dark ? '#C7BCF0' : V.muted }}>
              {o.unit}
            </span>
          )}
        </div>
        <div className="relative mt-1 text-[11px] font-semibold" style={{ color: o.dark ? '#C7BCF0' : V.muted }}>
          {o.sub}
        </div>
      </div>
    )

    const GRID = 'minmax(260px,1fr) 150px 170px 160px 180px 96px'
    const LOT_GRID = '34px 106px 124px 140px 74px 56px 118px minmax(230px,1fr) 124px 34px'
    const INV_GRID = '36px 100px 116px minmax(200px,1fr) minmax(230px,1fr) 110px 120px 150px'
    const subHead = 'text-[9.5px] font-extrabold uppercase tracking-[.1em]'

    const lotsPanel = (r: Row, d: { parcels: Parcel[]; invs: Row[] }): React.JSX.Element => {
      const counts = {
        all: d.parcels.length,
        open: d.parcels.filter((p) => p.open > 1e-9).length,
        drawn: d.parcels.filter((p) => p.open <= 1e-9 && p.drawn.length > 0).length
      }
      const shown = d.parcels.filter(
        (p) =>
          parcelHits(p) &&
          (lotF === 'all' || (lotF === 'open' ? p.open > 1e-9 : p.open <= 1e-9 && p.drawn.length > 0))
      )
      const invs = d.invs.filter(invoiceHits)
      const invQty = invs.reduce((t, v) => t + (Number(v.ordered_qty) || 0), 0)
      const invNet = invs.reduce((t, v) => t + (Number(v.net_amount) || 0), 0)
      const uom = String(r.uom || 'MT')
      return (
        <div className="flex flex-col gap-4" style={{ padding: '16px 18px 18px 22px', background: V.paper, borderBottom: `1px solid ${V.edge}` }}>
          {/* DEPOSITED — every lot as it came in, and where each one went. */}
          <div>
            <div className="mb-[9px] flex flex-wrap items-center gap-[9px]">
              <span className="h-2 w-2 rounded-full bg-[#12855A]" />
              <span className="text-[10.5px] font-extrabold uppercase tracking-[.14em] text-[#0B6B45]">Deposited — lots received</span>
              <span className="doc-ref rounded-[10px] bg-[#E1F3E8] px-2 py-px text-[10.5px] font-bold text-[#0B6B45]">{d.parcels.length}</span>
              <div className="flex-1" />
              <div className="flex gap-0.5 rounded-[7px] p-0.5" style={{ background: '#ECEAF5', border: '1px solid #DDD8EF' }}>
                {(
                  [
                    ['all', 'All'],
                    ['open', 'Still open'],
                    ['drawn', 'Fully invoiced']
                  ] as const
                ).map(([k, label]) => {
                  const on = lotF === k
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setLotF(k)}
                      className="flex h-[26px] items-center gap-[5px] whitespace-nowrap rounded-[5px] px-2.5 text-[10.5px] font-extrabold"
                      style={{ background: on ? '#fff' : 'transparent', color: on ? V.deep : V.muted, boxShadow: on ? '0 1px 2px rgba(61,49,121,.12)' : 'none' }}
                    >
                      {label}
                      <span className="doc-ref text-[9.5px] opacity-70">{counts[k]}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            {d.parcels.length === 0 ? (
              <p className="text-[12px] font-semibold" style={{ color: V.muted }}>
                No deposit lots recorded{mncRanged ? ' in this period' : ''}.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-[10px] bg-white" style={{ border: `1px solid ${V.edge}`, boxShadow: '0 1px 2px rgba(61,49,121,.04)' }}>
                <div style={{ minWidth: 1080 }}>
                  <div className={cn('grid h-8 items-center', subHead)} style={{ gridTemplateColumns: LOT_GRID, background: V.head, borderBottom: `1px solid ${V.edge}`, color: '#5A5478' }}>
                    <span style={{ padding: '0 10px 0 12px' }}>#</span>
                    <span style={{ padding: '0 8px' }}>Deposit date</span>
                    <span style={{ padding: '0 8px' }}>Tanker · gate</span>
                    <span style={{ padding: '0 8px' }}>Lot · terminal</span>
                    <span style={{ padding: '0 8px', textAlign: 'right' }}>Weighed</span>
                    <span style={{ padding: '0 8px', textAlign: 'right' }}>Short</span>
                    <span style={{ padding: '0 8px', textAlign: 'right' }}>Qty net</span>
                    <span style={{ padding: '0 8px' }}>Where it went</span>
                    <span style={{ padding: '0 8px' }}>Note</span>
                    <span />
                  </div>
                  {shown.map((p, i) => {
                    const l = p.root
                    const tint = lotTint(l.lot_no, l.terminal_no)
                    const isOpening = Number(l.is_opening) === 1
                    const pct = (x: number): string => `${p.received > 0 ? (x / p.received) * 100 : 0}%`
                    return (
                      <div
                        key={String(l.id)}
                        className="grid items-center hover:!bg-[#F7F5FD]"
                        style={{ gridTemplateColumns: LOT_GRID, minHeight: 42, borderBottom: '1px solid #F1EFF7', background: i % 2 ? '#FCFBFF' : '#fff' }}
                      >
                        <span className="doc-ref text-[11px] font-semibold" style={{ padding: '0 10px 0 12px', color: V.faint }}>
                          {d.parcels.indexOf(p) + 1}
                        </span>
                        <span className="doc-ref whitespace-nowrap text-[11.5px] font-semibold" style={{ padding: '0 8px' }}>
                          {formatDate(l.deposit_date)}
                        </span>
                        <div className="min-w-0" style={{ padding: '4px 8px' }}>
                          {l.tanker_no ? (
                            <>
                              <div className="doc-ref truncate text-[11.5px] font-bold">{String(l.tanker_no)}</div>
                              {!!l.gate_entry_no && <div className="doc-ref mt-px text-[10px] font-semibold text-[#8C86A8]">{String(l.gate_entry_no)}</div>}
                            </>
                          ) : isOpening ? (
                            <span className="rounded-[4px] border border-[#D6CEF5] bg-[#EDE9FB] px-[7px] py-0.5 text-[9.5px] font-extrabold uppercase tracking-[.06em] text-[#5B4BA8]">
                              Opening
                            </span>
                          ) : (
                            <span style={{ color: V.faint }}>—</span>
                          )}
                        </div>
                        <div className="flex items-center gap-[3px]" style={{ padding: '0 8px' }}>
                          {!l.lot_no && !l.terminal_no ? (
                            <span style={{ color: V.faint }}>—</span>
                          ) : (
                            <>
                              {!!l.lot_no && chip(String(l.lot_no), tint, true)}
                              {!!l.terminal_no && chip(String(l.terminal_no), tint, false)}
                            </>
                          )}
                        </div>
                        <span className="doc-ref text-right text-[11.5px] font-semibold" style={{ padding: '0 8px', color: V.muted }}>
                          {Number(l.weighed_qty) > 0 ? q3(Number(l.weighed_qty)) : '—'}
                        </span>
                        <span className="doc-ref text-right text-[11.5px] font-semibold" style={{ padding: '0 8px', color: V.muted }}>
                          {Number(l.shortage_pct) > 0 ? `${l.shortage_pct}%` : '—'}
                        </span>
                        <span className="doc-ref whitespace-nowrap text-right text-[12px] font-bold text-[#0B6B45]" style={{ padding: '0 8px' }}>
                          {q3(p.received)} {String(l.uom || uom)}
                        </span>
                        {/* WHERE IT WENT: the lot as a bar, one shade per invoice
                            that drew on it and green for what is still the
                            party's, with the same split spelled out under it. */}
                        <div className="flex min-w-0 flex-col gap-[5px]" style={{ padding: '7px 10px 7px 8px' }}>
                          {p.received <= 0 ? (
                            <span className="text-[10.5px] font-extrabold text-[#8A5300]">Pending — not weighed in yet</span>
                          ) : (
                            <>
                              <div
                                className="flex h-1.5 gap-px overflow-hidden rounded-[3px] bg-[#E9F5EE]"
                                title={
                                  p.drawn.length
                                    ? `${Math.round(((p.received - p.open) / p.received) * 100)}% invoiced · ${q3(p.open)} ${uom} open`
                                    : 'Nothing invoiced yet'
                                }
                              >
                                {p.drawn.map((x, k) => (
                                  <div key={String(x.id)} className="h-full" style={{ width: pct(Number(x.qty) || 0), background: SHADES[k % SHADES.length] }} />
                                ))}
                                {p.open > 1e-9 && <div className="h-full" style={{ width: pct(p.open), background: '#7FC79D' }} />}
                              </div>
                              {p.drawn.map((x, k) => (
                                <div key={String(x.id)} className="flex min-w-0 items-center gap-1.5" title="Invoiced off this lot">
                                  <span className="h-1.5 w-1.5 flex-none rounded-[2px]" style={{ background: SHADES[k % SHADES.length] }} />
                                  <span className="doc-ref whitespace-nowrap text-[10.5px] font-semibold text-[#5A5478]">{String(x.invoice_no || 'booked')}</span>
                                  <span className="min-w-2 flex-1 -translate-y-0.5 border-b border-dotted" style={{ borderColor: V.edge }} />
                                  <span className="doc-ref whitespace-nowrap text-[11px] font-bold text-[#8C2F26]">{q3(Number(x.qty) || 0)}</span>
                                </div>
                              ))}
                              {p.drawn.length > 0 && p.open > 1e-9 && (
                                <div className="flex items-center gap-1.5" title="Still the party's — not invoiced yet">
                                  <span className="h-1.5 w-1.5 flex-none rounded-[2px] bg-[#7FC79D]" />
                                  <span className="text-[10.5px] font-extrabold text-[#0B6B45]">Still open</span>
                                  <span className="min-w-2 flex-1 -translate-y-0.5 border-b border-dotted border-[#CFE8D8]" />
                                  <span className="doc-ref whitespace-nowrap text-[11px] font-bold text-[#0B6B45]">{q3(p.open)}</span>
                                </div>
                              )}
                              {p.drawn.length === 0 && (
                                <div className="flex items-center gap-1.5">
                                  <Boxes className="h-3.5 w-3.5 text-[#0B6B45]" />
                                  <span className="text-[10.5px] font-extrabold text-[#0B6B45]">Not invoiced yet — all still the party’s</span>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                        <span className="truncate text-[10.5px] font-semibold" title={String(l.note || '')} style={{ padding: '0 8px', color: V.muted }}>
                          {String(l.note || '—')}
                        </span>
                        <div className="flex justify-end" style={{ padding: '0 8px 0 4px' }}>
                          {isOpening && p.drawn.length === 0 && p.parts.length === 1 && (
                            <button
                              type="button"
                              title="Delete this opening lot (kept in history — restorable)"
                              className="flex h-[26px] w-[26px] items-center justify-center rounded-[6px] text-[#B3261E] hover:bg-[#FDF0EE]"
                              onClick={async (e) => {
                                e.stopPropagation()
                                if (!confirm(`Delete the opening lot of ${formatNum(l.qty)} ${l.uom || 'MT'}? Its figure stays in the restatement history.`)) return
                                try {
                                  await window.api.consignment.remove(Number(l.id))
                                  toast.success('Opening lot deleted — restorable from the opening dialog history')
                                  await load()
                                } catch (err) {
                                  toast.error((err as Error).message)
                                }
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {shown.length === 0 && (
                    <div className="px-3 py-5 text-center text-[11.5px] font-semibold" style={{ color: V.muted }}>
                      No lot matches {qq ? `“${mncQuery.trim()}”` : 'this filter'}.
                    </div>
                  )}
                  <div className="grid min-h-[38px] items-center bg-[#E9F5EE]" style={{ gridTemplateColumns: LOT_GRID }}>
                    <span className="text-[10px] font-extrabold uppercase tracking-[.1em] text-[#0B6B45]" style={{ gridColumn: 'span 6', padding: '0 12px' }}>
                      {shown.length} of {d.parcels.length} lots shown
                    </span>
                    <span className="doc-ref text-right text-[12.5px] font-bold text-[#0B6B45]" style={{ padding: '0 8px' }}>
                      {q3(shown.reduce((t, p) => t + p.received, 0))} {uom}
                    </span>
                    <span className="text-[10.5px] font-bold text-[#0B6B45]" style={{ gridColumn: 'span 3', padding: '0 8px' }}>
                      {q3(shown.reduce((t, p) => t + p.open, 0))} {uom} still the party’s
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* INVOICED — the purchases that took this stock into our books. */}
          <div>
            <div className="mb-[9px] flex items-center gap-[9px]">
              <span className="h-2 w-2 rounded-full bg-[#C4473D]" />
              <span className="text-[10.5px] font-extrabold uppercase tracking-[.14em] text-[#8C2F26]">Invoiced — purchases booked</span>
              <span className="doc-ref rounded-[10px] bg-[#FBE5E2] px-2 py-px text-[10.5px] font-bold text-[#8C2F26]">{d.invs.length}</span>
            </div>
            {d.invs.length === 0 ? (
              <p className="text-[12px] font-semibold" style={{ color: V.muted }}>
                Nothing invoiced{mncRanged ? ' in this period' : ''} — the whole deposit is still the party&apos;s.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-[10px] bg-white" style={{ border: `1px solid ${V.edge}`, boxShadow: '0 1px 2px rgba(61,49,121,.04)' }}>
                <div style={{ minWidth: 1080 }}>
                  <div className={cn('grid h-8 items-center', subHead)} style={{ gridTemplateColumns: INV_GRID, background: V.head, borderBottom: `1px solid ${V.edge}`, color: '#5A5478' }}>
                    <span style={{ padding: '0 10px 0 12px' }}>#</span>
                    <span style={{ padding: '0 8px' }}>Invoice date</span>
                    <span style={{ padding: '0 8px' }}>Invoice no</span>
                    <span style={{ padding: '0 8px' }}>Lots drawn</span>
                    <span style={{ padding: '0 8px' }}>Bargain</span>
                    <span style={{ padding: '0 8px', textAlign: 'right' }}>Rate</span>
                    <span style={{ padding: '0 8px', textAlign: 'right' }}>Qty invoiced</span>
                    <span style={{ padding: '0 12px 0 8px', textAlign: 'right' }}>Net amount</span>
                  </div>
                  {invs.map((v, i) => {
                    const drew = drawnBy(v.id)
                    return (
                      <div key={String(v.id)} className="grid items-center hover:bg-[#F7F5FD]" style={{ gridTemplateColumns: INV_GRID, minHeight: 40, borderBottom: '1px solid #F1EFF7' }}>
                        <span className="doc-ref text-[11px] font-semibold" style={{ padding: '0 10px 0 12px', color: V.faint }}>
                          {i + 1}
                        </span>
                        <span className="doc-ref text-[11.5px] font-semibold" style={{ padding: '0 8px' }}>
                          {formatDate(v.order_date)}
                        </span>
                        <span className="doc-ref truncate text-[12px] font-bold" style={{ padding: '0 8px' }} title={String(v.invoice_no || '')}>
                          {String(v.invoice_no || '—')}
                        </span>
                        <div className="flex min-w-0 flex-col gap-1" style={{ padding: '6px 8px' }}>
                          {drew.length === 0 ? (
                            <span style={{ color: V.faint }}>—</span>
                          ) : (
                            drew.map((g) => {
                              const tint = lotTint(g.lot, g.term)
                              return (
                                <div key={`${g.lot}|${g.term}`} className="flex items-center gap-1 whitespace-nowrap">
                                  {!g.lot && !g.term ? (
                                    <span className="rounded-[2px] border border-dashed border-slate-300 px-1.5 text-[10px] font-bold text-slate-400">no lot</span>
                                  ) : (
                                    <>
                                      {!!g.lot && chip(g.lot, tint, true, true)}
                                      {!!g.term && chip(g.term, tint, false, true)}
                                    </>
                                  )}
                                  {drew.length > 1 && (
                                    <span className="doc-ref ml-auto pl-2 text-[10.5px] font-bold text-[#5A5478]">{q3(g.qty)}</span>
                                  )}
                                </div>
                              )
                            })
                          )}
                        </div>
                        <span className="doc-ref truncate text-[11px] font-semibold" style={{ padding: '0 8px', color: V.muted }} title={String(v.bargain_no || '')}>
                          {String(v.bargain_no || '—')}
                        </span>
                        <span className="doc-ref text-right text-[11.5px] font-semibold" style={{ padding: '0 8px', color: V.muted }}>
                          {Number(v.invoice_rate) > 0 ? formatNum(v.invoice_rate) : '—'}
                        </span>
                        <span className="doc-ref text-right text-[12px] font-bold text-[#8C2F26]" style={{ padding: '0 8px' }}>
                          {drew.length ? (
                            <DrawnFromCard invoiceNo={String(v.invoice_no || 'This invoice')} qty={Number(v.ordered_qty) || 0} uom={String(v.uom || 'MT')} drew={drew}>
                              <span className="cursor-help underline decoration-rose-300 decoration-dotted underline-offset-4">
                                {q3(Number(v.ordered_qty) || 0)} {String(v.uom || 'MT')}
                              </span>
                            </DrawnFromCard>
                          ) : (
                            `${q3(Number(v.ordered_qty) || 0)} ${String(v.uom || 'MT')}`
                          )}
                        </span>
                        <span className="doc-ref whitespace-nowrap text-right text-[12px] font-bold" style={{ padding: '0 12px 0 8px' }}>
                          {formatINR(v.net_amount)}
                        </span>
                      </div>
                    )
                  })}
                  {invs.length === 0 && (
                    <div className="px-3 py-5 text-center text-[11.5px] font-semibold" style={{ color: V.muted }}>
                      No invoice matches “{mncQuery.trim()}”.
                    </div>
                  )}
                  <div className="grid min-h-[38px] items-center bg-[#FBEDEB]" style={{ gridTemplateColumns: INV_GRID }}>
                    <span className="text-[10px] font-extrabold uppercase tracking-[.1em] text-[#8C2F26]" style={{ gridColumn: 'span 6', padding: '0 12px' }}>
                      {invs.length} invoice{invs.length === 1 ? '' : 's'}
                    </span>
                    <span className="doc-ref text-right text-[12.5px] font-bold text-[#8C2F26]" style={{ padding: '0 8px' }}>
                      {q3(invQty)} {uom}
                    </span>
                    <span className="doc-ref text-right text-[12.5px] font-bold" style={{ padding: '0 12px 0 8px' }}>
                      {formatINR(invNet)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* TAKEN BACK BY THE PARTY — the MNC taking its own stock out. Never in
              our books; it leaves the party's balance here. */}
          {(() => {
            const key = `${String(r.supplier_id)}:${String(r.product_id)}`
            const outs = mncOuts.filter((o) => `${String(o.supplier_id)}:${String(o.product_id)}` === key)
            const outQty = outs.reduce((t, o) => t + (Number(o.qty) || 0), 0)
            const open = outForm?.key === key ? outForm : null
            const save = async (): Promise<void> => {
              if (!open) return
              setOutSaving(true)
              try {
                await window.api.consignment.outCreate({ supplier_id: r.supplier_id, product_id: r.product_id, out_date: open.date, qty: Number(open.qty), note: open.note, uom, gate_link_id: open.gate ? Number(open.gate.id) : null })
                toast.success(`${q3(Number(open.qty))} ${uom} taken out by ${String(r.supplier_name || 'the party')}`)
                setOutForm(null)
                await load(true)
              } catch (e) {
                toast.error((e as Error).message)
              } finally {
                setOutSaving(false)
              }
            }
            return (
              <div>
                <div className="mb-[9px] flex items-center gap-[9px]">
                  <span className="h-2 w-2 rounded-full bg-[#6D5BD0]" />
                  <span className="text-[10.5px] font-extrabold uppercase tracking-[.14em] text-[#3D3179]">Taken back by the party — stock out</span>
                  <span className="doc-ref rounded-[10px] bg-[#ECE8FB] px-2 py-px text-[10.5px] font-bold text-[#3D3179]">{outs.length}</span>
                  {!open && (
                    <button
                      type="button"
                      onClick={() => setOutForm({ key, date: new Date().toISOString().slice(0, 10), qty: '', note: '' })}
                      className="ml-auto flex h-7 items-center gap-1 rounded-[6px] px-2.5 text-[11px] font-extrabold text-white"
                      style={{ background: V.deep }}
                      title="The party takes its own stock back — record the quantity; it comes off what is still theirs"
                    >
                      <Plus className="h-3.5 w-3.5" /> Stock out to party
                    </button>
                  )}
                </div>
                {open && (
                  <div className="mb-2 flex flex-wrap items-end gap-3 rounded-[10px] bg-white px-3 py-3" style={{ border: `1px solid ${V.edge}` }}>
                    <label className="flex flex-col gap-1 text-[10px] font-extrabold uppercase tracking-[.1em]" style={{ color: V.muted }}>
                      Date
                      <input type="date" value={open.date} onChange={(e) => setOutForm({ ...open, date: e.target.value })} className="h-8 rounded-[6px] border px-2 text-[12.5px] font-semibold text-[#0A1F17]" />
                    </label>
                    <label className="flex flex-col gap-1 text-[10px] font-extrabold uppercase tracking-[.1em]" style={{ color: V.muted }}>
                      Qty ({uom}) · max {q3(Number(r.balance) || 0)}
                      <input type="number" step="any" autoFocus value={open.qty} onChange={(e) => setOutForm({ ...open, qty: e.target.value })} className="h-8 w-36 rounded-[6px] border px-2 text-right text-[12.5px] font-bold text-[#0A1F17]" />
                    </label>
                    <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[10px] font-extrabold uppercase tracking-[.1em]" style={{ color: V.muted }}>
                      Note
                      <input value={open.note} onChange={(e) => setOutForm({ ...open, note: e.target.value })} placeholder="Tanker, who took it, reason…" className="h-8 rounded-[6px] border px-2 text-[12.5px] font-semibold text-[#0A1F17]" />
                    </label>
                    {/* The gate out it left on — searchable, like Link gate out on a saved one. */}
                    <label className="flex flex-col gap-1 text-[10px] font-extrabold uppercase tracking-[.1em]" style={{ color: V.muted }}>
                      Gate entry
                      {open.gate ? (
                        <span className="flex h-8 items-center gap-2 rounded-[6px] border bg-[#F4F1FB] px-2 text-[12px] font-bold normal-case tracking-normal text-[#3D3179]">
                          {String(open.gate.gate_entry_no || '')} · {String(open.gate.tanker_no || '')}
                          <button type="button" onClick={() => setOutForm({ ...open, gate: null })} className="text-[#B3261E]" title="Take the gate entry off">
                            ×
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setOutForm({ ...open, picking: !open.picking })
                            setGateQ('')
                            if (!gateChoices) void window.api.consignment.outGateChoices().then(setGateChoices).catch((e) => toast.error((e as Error).message))
                          }}
                          className="h-8 rounded-[6px] border px-3 text-[11.5px] font-bold normal-case tracking-normal text-[#3D3179]"
                        >
                          Link gate out
                        </button>
                      )}
                    </label>
                    <button type="button" onClick={() => setOutForm(null)} disabled={outSaving} className="h-8 rounded-[6px] border px-3 text-[11.5px] font-bold">
                      Cancel
                    </button>
                    <button type="button" onClick={() => void save()} disabled={outSaving || !(Number(open.qty) > 0)} className="h-8 rounded-[6px] px-3 text-[11.5px] font-extrabold text-white disabled:opacity-50" style={{ background: V.deep }}>
                      {outSaving ? 'Saving…' : 'Save stock out'}
                    </button>
                    {open.picking && !open.gate && (
                      <div className="w-full rounded-[8px] border bg-[#FAF9FE] p-2" style={{ borderColor: '#D9D2F0' }}>
                        <input
                          autoFocus
                          value={gateQ}
                          onChange={(e) => setGateQ(e.target.value)}
                          placeholder="Search gate no, tanker, party, product, qty"
                          className="mb-1.5 h-8 w-full rounded-[6px] border px-2 text-[12px] font-semibold"
                        />
                        <div className="max-h-[220px] overflow-y-auto rounded-[6px] bg-white" style={{ border: '1px solid #EEEAF8' }}>
                          {gateChoices == null ? (
                            <div className="px-3 py-3 text-[12px] font-semibold" style={{ color: V.muted }}>Loading gate outs…</div>
                          ) : (
                            (() => {
                              const q = gateQ.trim().toLowerCase()
                              const list = gateChoices.filter((g) => !q || [g.gate_entry_no, g.tanker_no, g.party, g.product_name, g.received_qty].some((x) => String(x ?? '').toLowerCase().includes(q)))
                              if (!list.length) return <div className="px-3 py-3 text-[12px] font-semibold" style={{ color: V.muted }}>No gate out matches.</div>
                              return list.slice(0, 100).map((g) => (
                                <button
                                  key={String(g.id)}
                                  type="button"
                                  // Picked: its date, and its weight when no qty is typed yet.
                                  onClick={() =>
                                    setOutForm({
                                      ...open,
                                      gate: g,
                                      picking: false,
                                      date: String(g.out_date || '').slice(0, 10) || open.date,
                                      qty: open.qty || (g.received_qty != null ? String(q3(Number(g.received_qty) || 0)) : '')
                                    })
                                  }
                                  className="flex w-full items-center gap-3 px-3 py-1.5 text-left text-[12px] hover:bg-[#F4F1FB]"
                                  style={{ borderBottom: '1px solid #F4F2FA' }}
                                >
                                  <span className="doc-ref w-24 font-bold text-[#3D3179]">{String(g.gate_entry_no || '')}</span>
                                  <span className="doc-ref w-24 font-semibold">{formatDate(String(g.out_date || ''))}</span>
                                  <span className="w-28 truncate font-semibold">{String(g.tanker_no || '')}</span>
                                  <span className="doc-ref w-24 text-right font-bold">{g.received_qty != null ? `${q3(Number(g.received_qty) || 0)} ${String(g.uom || 'MT')}` : '—'}</span>
                                  <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: V.muted }}>
                                    {[g.party, g.product_name].filter(Boolean).map(String).join(' · ')}
                                  </span>
                                </button>
                              ))
                            })()
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {outs.length === 0 ? (
                  !open && (
                    <p className="text-[12px] font-semibold" style={{ color: V.muted }}>
                      Nothing taken back{mncRanged ? ' in this period' : ''}.
                    </p>
                  )
                ) : (
                  <div className="overflow-hidden rounded-[10px] bg-white" style={{ border: `1px solid ${V.edge}` }}>
                    {outs.map((o, i) => (
                      <div key={String(o.id)} style={{ borderBottom: '1px solid #F1EFF7' }}>
                      <div className="flex items-center gap-3 px-3 py-2 text-[12px]">
                        <span className="doc-ref w-6 text-[11px] font-semibold" style={{ color: V.faint }}>{i + 1}</span>
                        <span className="doc-ref w-24 font-semibold">{formatDate(String(o.out_date))}</span>
                        <span className="doc-ref w-32 text-right font-bold text-[#3D3179]">{q3(Number(o.qty) || 0)} {String(o.uom || uom)}</span>
                        <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: V.muted }} title={String(o.note || '')}>{String(o.note || '—')}</span>
                        {o.gate_entry_id ? (
                          <span className="text-[10.5px] font-bold" style={{ color: '#0B6B45' }}>Gate out {String(o.gate_entry_no || '')}</span>
                        ) : (
                          // Typed by hand: link it to (or change / take off) any gate out.
                          <button
                            type="button"
                            onClick={() => void openLink(Number(o.id))}
                            title={o.gate_link_id ? 'Change or take off the linked gate out' : 'Link this stock out to its gate out entry'}
                            className="rounded-[5px] border px-2 py-0.5 text-[10.5px] font-bold hover:bg-[#F4F1FB]"
                            style={{ color: o.gate_link_id ? '#0B6B45' : '#3D3179', borderColor: o.gate_link_id ? '#BFE3CB' : '#D9D2F0' }}
                          >
                            {o.gate_link_id ? `Gate out ${String(o.gate_entry_no || '')}${o.link_tanker_no ? ` · ${String(o.link_tanker_no)}` : ''}` : 'Link gate out'}
                          </button>
                        )}
                        <button
                          type="button"
                          title="Delete this stock out — the quantity is the party's again"
                          onClick={async () => {
                            if (!window.confirm(`Delete the stock out of ${q3(Number(o.qty) || 0)} ${uom} on ${formatDate(String(o.out_date))}?`)) return
                            try {
                              await window.api.consignment.outDelete(Number(o.id))
                              await load(true)
                            } catch (e) {
                              toast.error((e as Error).message)
                            }
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-[6px] text-[#B3261E] hover:bg-[#FDECEA]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {linkOut === Number(o.id) && (
                        <div className="mx-3 mb-2 rounded-[8px] border bg-[#FAF9FE] p-2" style={{ borderColor: '#D9D2F0' }}>
                          <div className="mb-1.5 flex items-center gap-2">
                            <input
                              autoFocus
                              value={gateQ}
                              onChange={(e) => setGateQ(e.target.value)}
                              placeholder="Search gate no, tanker, party, product, qty"
                              className="h-8 flex-1 rounded-[6px] border px-2 text-[12px] font-semibold"
                            />
                            {!!o.gate_link_id && (
                              <button type="button" onClick={() => void doLink(Number(o.id), null)} className="h-8 rounded-[6px] border px-2.5 text-[11px] font-bold text-[#B3261E]">
                                Take the link off
                              </button>
                            )}
                            <button type="button" onClick={() => setLinkOut(null)} className="h-8 rounded-[6px] border px-2.5 text-[11px] font-bold">
                              Close
                            </button>
                          </div>
                          <div className="max-h-[260px] overflow-y-auto rounded-[6px] bg-white" style={{ border: '1px solid #EEEAF8' }}>
                            {gateChoices == null ? (
                              <div className="px-3 py-3 text-[12px] font-semibold" style={{ color: V.muted }}>Loading gate outs…</div>
                            ) : (
                              (() => {
                                const q = gateQ.trim().toLowerCase()
                                const list = gateChoices.filter((g) =>
                                  !q || [g.gate_entry_no, g.tanker_no, g.party, g.product_name, g.received_qty].some((x) => String(x ?? '').toLowerCase().includes(q))
                                )
                                if (!list.length) return <div className="px-3 py-3 text-[12px] font-semibold" style={{ color: V.muted }}>No gate out matches.</div>
                                return list.slice(0, 100).map((g) => (
                                  <button
                                    key={String(g.id)}
                                    type="button"
                                    onClick={() => void doLink(Number(o.id), Number(g.id))}
                                    className="flex w-full items-center gap-3 px-3 py-1.5 text-left text-[12px] hover:bg-[#F4F1FB]"
                                    style={{ borderBottom: '1px solid #F4F2FA' }}
                                  >
                                    <span className="doc-ref w-24 font-bold text-[#3D3179]">{String(g.gate_entry_no || '')}</span>
                                    <span className="doc-ref w-24 font-semibold">{formatDate(String(g.out_date || ''))}</span>
                                    <span className="w-28 truncate font-semibold">{String(g.tanker_no || '')}</span>
                                    <span className="doc-ref w-24 text-right font-bold">{g.received_qty != null ? `${q3(Number(g.received_qty) || 0)} ${String(g.uom || 'MT')}` : '—'}</span>
                                    <span className="min-w-0 flex-1 truncate font-semibold" style={{ color: V.muted }}>
                                      {[g.party, g.product_name].filter(Boolean).map(String).join(' · ')}
                                    </span>
                                  </button>
                                ))
                              })()
                            )}
                          </div>
                        </div>
                      )}
                      </div>
                    ))}
                    <div className="flex items-center gap-3 bg-[#F3F0FC] px-3 py-2 text-[11.5px] font-extrabold text-[#3D3179]">
                      <span className="flex-1 uppercase tracking-[.1em] text-[10px]">{outs.length} stock out{outs.length === 1 ? '' : 's'}</span>
                      <span className="doc-ref">{q3(outQty)} {uom}</span>
                    </div>
                  </div>
                )}
              </div>
            )
          })()}
        </div>
      )
    }

    return (
      <div className="flex flex-col gap-3">
        {/* THE FOUR TILES: what is still the party's first, in the dark tile,
            because that is the figure this register exists to report. */}
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,170px),1fr))' }}>
          {tile({ k: 'Closing — still the party’s', v: formatNum(tot.balance), unit: 'MT', sub: 'opening + deposited − invoiced − taken back', icon: Layers, accent: V.deep, dark: true })}
          {tile({
            k: 'Deposited',
            v: formatNum(tot.deposited),
            unit: 'MT',
            sub: `${allParcels.length} lot${allParcels.length === 1 ? '' : 's'} received · ${openingParcels} opening lot${openingParcels === 1 ? '' : 's'}`,
            icon: TrendingDown,
            accent: '#0B6B45'
          })}
          {tile({
            k: 'Invoiced',
            v: formatNum(tot.invoiced),
            unit: 'MT',
            sub: `${invCount} purchase${invCount === 1 ? '' : 's'} booked off it`,
            icon: TrendingUp,
            accent: '#8C2F26'
          })}
          {tile({
            k: 'Opening',
            v: totOpening ? formatNum(totOpening) : '—',
            unit: totOpening ? 'MT' : '',
            sub: mncRanged && mncFrom ? `balance before ${formatDate(mncFrom)}` : 'held before the books started',
            icon: CalendarCheck,
            accent: V.mid
          })}
        </div>

        <div className="overflow-hidden rounded-[12px] bg-white" style={{ border: `1px solid ${V.edge}`, boxShadow: '0 1px 2px rgba(61,49,121,.04),0 12px 30px -18px rgba(61,49,121,.25)' }}>
          {/* The period, a search over the lots and invoices, and the actions. */}
          <div className="flex flex-wrap items-center gap-[9px]" style={{ padding: '12px 14px', borderBottom: `1px solid ${V.rule}`, background: 'linear-gradient(180deg,#FCFBFF,#F6F4FC)' }}>
            <FyPicker
              from={mncFrom}
              to={mncTo}
              onRange={(f, t) => {
                setMncFrom(f)
                setMncTo(t)
              }}
              className="!h-9 !w-[118px] !rounded-[8px] !border-[#D9D3EE] !bg-white !text-[12px] !font-extrabold"
            />
            <div className="flex h-9 items-center gap-1 rounded-[8px] bg-white pl-1 pr-1" style={{ border: `1px solid ${mncRanged ? V.mid : '#D9D3EE'}` }}>
              <DatePicker
                value={mncFrom}
                onChange={(v) => setMncFrom(v || '')}
                max={mncTo || undefined}
                placeholder="From"
                className="!h-[30px] !w-[120px] !rounded-[6px] !border-0 !bg-transparent !px-1.5 !text-[12px] !font-semibold !shadow-none"
              />
              <span className="text-[11px] text-[#A9A3C4]">→</span>
              <DatePicker
                value={mncTo}
                onChange={(v) => setMncTo(v || '')}
                min={mncFrom || undefined}
                placeholder="To"
                className="!h-[30px] !w-[120px] !rounded-[6px] !border-0 !bg-transparent !px-1.5 !text-[12px] !font-semibold !shadow-none"
              />
            </div>
            <div className="flex h-9 max-w-[300px] flex-[1_1_200px] items-center gap-2 rounded-[8px] bg-white px-2.5" style={{ border: `1px solid ${qq ? V.mid : '#D9D3EE'}` }}>
              <Search className="h-4 w-4 flex-none" style={{ color: V.muted }} />
              <input
                value={mncQuery}
                onChange={(e) => setMncQuery(e.target.value)}
                placeholder="Tanker, gate no, lot, invoice"
                className="min-w-0 flex-1 border-0 bg-transparent text-[12px] font-semibold outline-none"
              />
              {!!mncQuery && (
                <button type="button" title="Clear the search" onClick={() => setMncQuery('')} className="flex-none" style={{ color: V.faint }}>
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {hasFilter && (
              <button
                type="button"
                onClick={() => {
                  setMncFrom('')
                  setMncTo('')
                  setMncQuery('')
                  setLotF('all')
                }}
                className="flex h-8 items-center gap-[5px] px-2 text-[11.5px] font-extrabold"
                style={{ color: V.mid }}
              >
                <X className="h-[15px] w-[15px]" />
                Clear
              </button>
            )}
            <div className="flex-1" />
            <div className="flex flex-none items-center gap-[9px]">
              <button
                type="button"
                onClick={() => openOpeningStock()}
                title="For what a party already held with you before the books started"
                className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-[13px] text-[12px] font-extrabold text-white"
                style={{ background: 'linear-gradient(180deg,#6A59BC,#4E3F9C)', boxShadow: '0 8px 18px -10px rgba(61,49,121,.8)' }}
              >
                <Plus className="h-[17px] w-[17px]" />
                Add opening stock
              </button>
              <ExcelButton
                filename={mncRanged ? `mnc-consignment-stock-${mncFrom || 'start'}-to-${mncTo || todayISO()}` : `mnc-consignment-stock-${todayISO()}`}
                sheetName="MNC stock"
                title={`MNC / consignment stock${mncRanged ? ` (${mncFrom || 'start'} → ${mncTo || 'today'})` : ''}`}
                className="!h-9 !w-9 !rounded-[8px] !bg-[#0B6B45] hover:!bg-[#095C3B]"
                columns={mncSheetColumns}
                rows={mncSheetRows}
                isGroup={(r) => !!r.is_group}
                outlineDetail
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <div style={{ minWidth: 1110 }}>
              <div
                className="grid h-[38px] items-center text-[9.5px] font-extrabold uppercase tracking-[.12em]"
                style={{ gridTemplateColumns: GRID, background: 'linear-gradient(180deg,#4E3F9C,#3D3179)', color: '#DAD2F5' }}
              >
                <span className="text-white" style={{ padding: '0 14px' }}>Party / product</span>
                <span style={{ padding: '0 12px', textAlign: 'right' }}>Opening</span>
                <span className="text-[#A8E8C4]" style={{ padding: '0 12px', textAlign: 'right' }}>Deposited</span>
                <span className="text-[#F5B9B3]" style={{ padding: '0 12px', textAlign: 'right' }}>Invoiced</span>
                <span className="flex h-full items-center justify-end text-white" style={{ padding: '0 12px', background: 'rgba(255,255,255,.08)' }}>
                  {mncRanged ? 'Closing' : 'Balance'}
                </span>
                <span style={{ padding: '0 12px' }}>UOM</span>
              </div>

              {loading ? (
                <div className="py-10 text-center text-[12px] font-semibold" style={{ color: V.muted }}>Loading…</div>
              ) : rows.length === 0 ? (
                <div className="py-10 text-center text-[12px] font-semibold" style={{ color: V.muted }}>
                  No consignment stock. Log a deposit under Consignment.
                </div>
              ) : (
                byParty.map((g) => (
                  <div key={g.name}>
                    <div className="grid items-center" style={{ gridTemplateColumns: GRID, minHeight: 38, background: '#ECE9F7', borderBottom: '1px solid #DDD8EF' }}>
                      <span className="flex min-w-0 items-center gap-[9px]" style={{ padding: '0 14px' }}>
                        <Building2 className="h-[17px] w-[17px] flex-none" style={{ color: V.mid }} />
                        <span className="truncate text-[12.5px] font-extrabold" style={{ color: V.deep }}>{g.name}</span>
                        <span className="flex-none text-[10.5px] font-bold" style={{ color: V.soft }}>
                          {g.rows.length} product{g.rows.length === 1 ? '' : 's'}
                        </span>
                      </span>
                      <span className="doc-ref text-right text-[12px] font-bold" style={{ padding: '0 12px', color: V.faint }}>{g.opening ? formatNum(g.opening) : '—'}</span>
                      <span className="doc-ref text-right text-[12px] font-bold text-[#0B6B45]" style={{ padding: '0 12px' }}>{formatNum(g.deposited)}</span>
                      <span className="doc-ref text-right text-[12px] font-bold text-[#8C2F26]" style={{ padding: '0 12px' }}>{formatNum(g.invoiced)}</span>
                      <span className="doc-ref text-right text-[12.5px] font-bold" style={{ padding: '0 12px', color: V.deep }}>{formatNum(g.balance)}</span>
                      <span />
                    </div>
                    {g.rows.map((r) => {
                      const k = key(r)
                      const d = details.get(k) || { parcels: [], invs: [] }
                      // A search opens the products it finds something in.
                      const found = !!qq && (d.parcels.some(parcelHits) || d.invs.some(invoiceHits))
                      const isOpen = open.has(k) || found
                      const opening = openingFor(r)
                      const base = opening + (Number(r.deposited) || 0)
                      const drawnPct = base > 1e-9 ? Math.min(100, ((Number(r.invoiced) || 0) / base) * 100) : 0
                      return (
                        <div key={k}>
                          <div
                            role="button"
                            tabIndex={0}
                            aria-expanded={isOpen}
                            onClick={() => toggle(k)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                toggle(k)
                              }
                            }}
                            className="grid cursor-pointer items-stretch outline-none hover:!bg-[#FAF9FE]"
                            style={{
                              gridTemplateColumns: GRID,
                              minHeight: 50,
                              borderBottom: `1px solid ${V.rule}`,
                              background: isOpen ? V.paper : '#fff',
                              boxShadow: `inset 3px 0 0 ${isOpen ? V.mid : 'transparent'}`
                            }}
                          >
                            <div className="flex min-w-0 items-center gap-[9px]" style={{ padding: '0 14px 0 12px' }}>
                              <ChevronRight className="h-[18px] w-[18px] flex-none transition-transform" style={{ color: V.mid, transform: isOpen ? 'rotate(90deg)' : 'none' }} />
                              <div className="min-w-0">
                                <div className="truncate text-[13px] font-extrabold">{String(r.product_code || r.product_name)}</div>
                                <div className="mt-0.5 text-[10.5px] font-semibold" style={{ color: V.muted }}>
                                  {d.parcels.length} lot{d.parcels.length === 1 ? '' : 's'} · {d.invs.length} invoice{d.invs.length === 1 ? '' : 's'} drew on them
                                </div>
                              </div>
                            </div>
                            <div className="doc-ref flex items-center justify-end text-[13px] font-bold" style={{ padding: '0 12px', color: opening ? '#33473E' : V.faint, borderLeft: `1px solid ${V.rule}` }}>
                              {opening ? formatNum(opening) : '—'}
                            </div>
                            <div className="doc-ref flex items-center justify-end bg-[#F5FBF7] text-[13.5px] font-bold text-[#0B6B45]" style={{ padding: '0 12px', borderLeft: `1px solid ${V.rule}` }}>
                              {formatNum(r.deposited)}
                            </div>
                            <div className="doc-ref flex items-center justify-end bg-[#FDF8F7] text-[13.5px] font-bold text-[#8C2F26]" style={{ padding: '0 12px', borderLeft: `1px solid ${V.rule}` }}>
                              {Number(r.invoiced) ? formatNum(r.invoiced) : '—'}
                            </div>
                            <div className="flex flex-col items-end justify-center bg-[#F1EDFC]" style={{ padding: '6px 12px', borderLeft: `1px solid ${V.edge}` }}>
                              <span className={cn('doc-ref text-[14.5px] font-bold tracking-[-0.02em]', Number(r.balance) < -1e-9 ? 'text-[#B3261E]' : 'text-[#3D3179]')}>
                                {formatNum(r.balance)}
                              </span>
                              <div className="mt-[5px] h-1 w-[90px] overflow-hidden rounded-[2px] bg-[#DDD8EF]">
                                <div className="h-full bg-[#C4473D]" style={{ width: `${drawnPct}%` }} />
                              </div>
                              <span className="mt-[3px] whitespace-nowrap text-[9.5px] font-bold" style={{ color: V.soft }}>
                                {Math.round(drawnPct)}% invoiced
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px] font-extrabold" style={{ padding: '0 8px 0 12px', color: V.muted }}>
                              {String(r.uom || 'MT')}
                              {openingLotFor(r.supplier_id, r.product_id) && (
                                <button
                                  type="button"
                                  title="Modify the opening stock (validated against what is already drawn)"
                                  className="rounded-[6px] p-1 hover:bg-[#ECE9F7]"
                                  style={{ color: V.mid }}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openOpeningStock(r.supplier_id, r.product_id)
                                  }}
                                >
                                  <SlidersHorizontal className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                          {isOpen && lotsPanel(r, d)}
                        </div>
                      )
                    })}
                  </div>
                ))
              )}

              {!loading && rows.length > 0 && (
                <div className="grid min-h-[46px] items-center text-white" style={{ gridTemplateColumns: GRID, background: 'linear-gradient(180deg,#4E3F9C,#3D3179)' }}>
                  <span className="text-[11px] font-extrabold uppercase tracking-[.1em]" style={{ padding: '0 14px' }}>Grand total</span>
                  <span className="doc-ref text-right text-[13px] font-bold text-[#C7BCF0]" style={{ padding: '0 12px' }}>{totOpening ? formatNum(totOpening) : '—'}</span>
                  <span className="doc-ref text-right text-[13px] font-bold text-[#A8E8C4]" style={{ padding: '0 12px' }}>{formatNum(tot.deposited)}</span>
                  <span className="doc-ref text-right text-[13px] font-bold text-[#F5B9B3]" style={{ padding: '0 12px' }}>{formatNum(tot.invoiced)}</span>
                  <span className="doc-ref flex h-full items-center justify-end text-[15px] font-bold" style={{ padding: '0 12px', background: 'rgba(255,255,255,.08)' }}>
                    {formatNum(tot.balance)}
                  </span>
                  <span />
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-start gap-[9px] px-1">
          <Info className="mt-0.5 h-4 w-4 flex-none" style={{ color: V.faint }} />
          <span className="text-[11px] font-semibold leading-[1.6]" style={{ color: V.muted }}>
            Consigned stock belongs to the supplier until you invoice it, so it is kept out of your own stock figures. Deposited − Invoiced = Balance
            still owned by the party. Booking a consignment purchase against a bargain moves that quantity into your books and reduces this balance
            automatically. Expand a product to see its deposit lots and where each one went. Use{' '}
            <b style={{ color: V.deep }}>Add opening stock</b> for what a party already held with you before the books started.
          </span>
        </div>

        <ConsignmentOpeningDialog
          open={openingOpen}
          supplierId={openingSeed.s}
          productId={openingSeed.p}
          onClose={() => setOpeningOpen(false)}
          onSaved={() => void load()}
        />
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* The same four cards as every other view, in consignment's violet.
          They were MiniStats — a different, smaller object saying the same
          kind of thing — which made this tab look like a different app. */}
      {__WEB__ ? (
        <KpiFold
          line={[
            { k: 'Parties', v: String(byParty.length) },
            { k: 'Deposited', v: `${formatNum(tot.deposited)} MT`, fg: '#0B6B45' },
            { k: 'Invoiced', v: `${formatNum(tot.invoiced)} MT`, fg: '#8C2F26' },
            { k: mncRanged ? 'Closing' : 'Balance', v: `${formatNum(tot.balance)} MT`, fg: '#3D3179' }
          ]}
        >
          <StockKpi
            label="Parties"
            value={String(byParty.length)}
            unit={byParty.length === 1 ? 'supplier' : 'suppliers'}
            sub="holding stock at this site"
            accent="#5B4BA8"
            fg="#3D3179"
          />
          <StockKpi
            label={mncRanged ? 'Deposited (period)' : 'Deposited'}
            value={formatNum(tot.deposited)}
            unit="MT"
            sub="brought in and still theirs"
            accent="#12855A"
            fg="#0B6B45"
          />
          <StockKpi
            label={mncRanged ? 'Invoiced (period)' : 'Invoiced (became ours)'}
            value={formatNum(tot.invoiced)}
            unit="MT"
            sub="billed to us, so now our stock"
            accent="#B3261E"
            fg="#8C2F26"
          />
          <StockKpi
            label={mncRanged ? 'Closing (supplier owned)' : 'Balance (supplier owned)'}
            value={formatNum(tot.balance)}
            unit="MT"
            sub="in our tanks, on their books"
            accent="#3D3179"
            fg="#3D3179"
          />
        </KpiFold>
      ) : (
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <MiniStat label="Parties" value={String(byParty.length)} tone="violet" />
        <MiniStat label={mncRanged ? 'Deposited (period)' : 'Deposited'} value={formatNum(tot.deposited)} tone="emerald" />
        <MiniStat label={mncRanged ? 'Invoiced (period)' : 'Invoiced (became ours)'} value={formatNum(tot.invoiced)} tone="rose" />
        <MiniStat label={mncRanged ? 'Closing (supplier owned)' : 'Balance (supplier owned)'} value={formatNum(tot.balance)} tone="violet" />
      </div>
      )}
      <div className={cn('flex flex-wrap items-center justify-between gap-2', __WEB__ && SK_BAR)}>
        <div className="flex flex-wrap items-center gap-2">
          <FyPicker from={mncFrom} to={mncTo} onRange={(f, t) => { setMncFrom(f); setMncTo(t) }} className="h-9 w-28 text-xs" />
          <span className={cn('text-[11px] font-semibold text-muted-foreground', __WEB__ && '!text-[10px] !font-extrabold !uppercase !tracking-[.11em] !text-[#8FA79B]')}>From</span>
          <div className="w-40"><DatePicker value={mncFrom} onChange={(v) => setMncFrom(v || '')} max={mncTo || undefined} /></div>
          <span className={cn('text-[11px] font-semibold text-muted-foreground', __WEB__ && '!text-[10px] !font-extrabold !uppercase !tracking-[.11em] !text-[#8FA79B]')}>To</span>
          <div className="w-40"><DatePicker value={mncTo} onChange={(v) => setMncTo(v || '')} min={mncFrom || undefined} /></div>
          {mncRanged && (
            <Button variant="ghost" size="sm" className={cn('h-8 px-2 text-xs', __WEB__ && SK_CLEAR)} onClick={() => { setMncFrom(''); setMncTo('') }}>
              Clear
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" className={cn(__WEB__ && SK_BTN)} onClick={() => openOpeningStock()}>
          <Plus className="h-4 w-4" /> Add opening stock
        </Button>
        <ExcelButton
          filename={mncRanged ? `mnc-consignment-stock-${mncFrom || 'start'}-to-${mncTo || todayISO()}` : `mnc-consignment-stock-${todayISO()}`}
          sheetName="MNC stock"
          title={`MNC / consignment stock${mncRanged ? ` (${mncFrom || 'start'} → ${mncTo || 'today'})` : ''}`}
          columns={mncSheetColumns}
          rows={mncSheetRows}
          isGroup={(r) => !!r.is_group}
          outlineDetail
        />
        </div>
      </div>
      <div className={cn('rounded-xl border bg-card shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6E2D6] !shadow-none')}>
        <Table
          wrapperClassName={cn('max-h-[calc(100vh-330px)] rounded-xl', __WEB__ && '!rounded-[4px]')}
          className="min-w-[720px] text-[12px] [&_td]:px-3 [&_td]:py-1.5 [&_th]:h-9 [&_th]:px-3"
        >
          <TableHeader>
            <TableRow>
              <TableHead className={cn('sticky top-0 z-20 bg-violet-100 text-[10px] font-semibold uppercase tracking-wide text-violet-900', __WEB__ && '!bg-[#3D3179] !text-[12px] !font-extrabold !tracking-[.05em] !text-white')}>Party / product</TableHead>
              <TableHead className={cn('sticky top-0 z-20 bg-violet-100 text-right text-[10px] font-semibold uppercase tracking-wide text-slate-700', __WEB__ && '!bg-[#3D3179] !text-[12px] !font-extrabold !tracking-[.05em] !text-[#C7BCF0]')}>Opening</TableHead>
              <TableHead className={cn('sticky top-0 z-20 bg-violet-100 text-right text-[10px] font-semibold uppercase tracking-wide text-emerald-700', __WEB__ && '!bg-[#3D3179] !text-[12px] !font-extrabold !tracking-[.05em] !text-[#9FE3BF]')}>Deposited</TableHead>
              <TableHead className={cn('sticky top-0 z-20 bg-violet-100 text-right text-[10px] font-semibold uppercase tracking-wide text-rose-700', __WEB__ && '!bg-[#3D3179] !text-[12px] !font-extrabold !tracking-[.05em] !text-[#F0AFAA]')}>Invoiced</TableHead>
              <TableHead className={cn('sticky top-0 z-20 bg-violet-100 text-right text-[10px] font-semibold uppercase tracking-wide text-violet-900', __WEB__ && '!bg-[#3D3179] !text-[12px] !font-extrabold !tracking-[.05em] !text-white')}>{mncRanged ? 'Closing' : 'Balance'}</TableHead>
              <TableHead className={cn('sticky top-0 z-20 bg-violet-100 text-[10px] font-semibold uppercase tracking-wide text-violet-900', __WEB__ && '!bg-[#3D3179] !text-[12px] !font-extrabold !tracking-[.05em] !text-white')}>UOM</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">No consignment stock. Log a deposit under Consignment.</TableCell></TableRow>
            ) : (
              <>
                {byParty.map((g) => (
                  <Fragment key={g.name}>
                    <TableRow className={cn('border-y-2 border-violet-300 bg-violet-50 hover:bg-violet-50', __WEB__ && '!border-y !border-y-[#DAD2F5] !bg-[#F3F0FC] hover:!bg-[#EDE9FB]')}>
                      <TableCell className={cn('text-[11px] font-bold uppercase tracking-wide text-violet-900', __WEB__ && '!text-[11px] !font-extrabold !tracking-[.11em] !text-[#3D3179]')}>
                        {g.name}
                        <span className={cn('ml-1 font-medium normal-case tracking-normal text-violet-500', __WEB__ && '!text-[10.5px] !font-bold !text-[#5B4BA8]')}>· {g.rows.length} product{g.rows.length === 1 ? '' : 's'}</span>
                      </TableCell>
                      <TableCell className={cn('text-right text-[11px] font-bold tabular-nums text-slate-700', __WEB__ && cn(SK_NUM, SK_VRULE, '!font-bold !text-[#33473E]'))}>{g.opening ? formatNum(g.opening) : '—'}</TableCell>
                      <TableCell className={cn('text-right text-[11px] font-bold tabular-nums text-violet-900', __WEB__ && cn(SK_NUM, SK_VRULE, '!font-bold !text-[#0B6B45]'))}>{formatNum(g.deposited)}</TableCell>
                      <TableCell className={cn('text-right text-[11px] font-bold tabular-nums text-violet-900', __WEB__ && cn(SK_NUM, SK_VRULE, '!font-bold !text-[#8C2F26]'))}>{formatNum(g.invoiced)}</TableCell>
                      <TableCell className={cn('text-right text-[11px] font-bold tabular-nums text-violet-900', __WEB__ && cn(SK_NUM, SK_VRULE, '!bg-[#E9E4FA] !font-bold !text-[#3D3179]'))}>{formatNum(g.balance)}</TableCell>
                      <TableCell />
                    </TableRow>
                    {g.rows.map((r) => {
                      const k = key(r)
                      const isOpen = open.has(k)
                      // `lots` itself stays unranged (openingLotsFor/openingFor
                      // need every opening lot regardless of the picked range,
                      // to keep the "modify opening stock" affordance correct)
                      // — so the date filter is applied here instead, on the
                      // list actually rendered, to match the ranged "Deposited"
                      // total shown on the row above it.
                      const myLots = lots.filter((l) => {
                        if (String(l.supplier_id) !== String(r.supplier_id) || String(l.product_id) !== String(r.product_id)) return false
                        if (!mncRanged) return true
                        const d = String(l.deposit_date || '').slice(0, 10)
                        if (mncFrom && d < mncFrom) return false
                        if (mncTo && d > mncTo) return false
                        return true
                      })
                      // ONE ROW PER LOT AS IT WAS RECEIVED.
                      //
                      // An invoice that takes only part of a lot is stored as a
                      // slice of it (split_from → the lot), so the invoice can
                      // be released and the lot put back together exactly. That
                      // is bookkeeping, not what came in: listed row by row, an
                      // opening of two lots read as four "received" entries the
                      // moment two invoices drew on them. So the slices are
                      // folded back under the lot they came from — the lot shows
                      // what was received, and its status says where it went.
                      const allMine = lots.filter(
                        (l) => String(l.supplier_id) === String(r.supplier_id) && String(l.product_id) === String(r.product_id)
                      )
                      const lotById = new Map(allMine.map((l) => [Number(l.id), l]))
                      const rootOfLot = (l: Row): Row => {
                        let cur = l
                        for (let guard = 0; guard < 10 && cur.split_from != null && lotById.has(Number(cur.split_from)); guard++) {
                          cur = lotById.get(Number(cur.split_from)) as Row
                        }
                        return cur
                      }
                      const parcelMap = new Map<number, { root: Row; parts: Row[] }>()
                      for (const l of myLots) {
                        const root = rootOfLot(l)
                        const key = Number(root.id)
                        const cur = parcelMap.get(key) || { root, parts: [] as Row[] }
                        cur.parts.push(l)
                        parcelMap.set(key, cur)
                      }
                      const myParcels = Array.from(parcelMap.values())
                      const myInvoices = invoices.filter(
                        (v) => String(v.supplier_id) === String(r.supplier_id) && String(v.product_id) === String(r.product_id)
                      )
                      /**
                       * THE PARCELS ONE INVOICE CAME OFF.
                       *
                       * An invoice draws its quantity from the deposit rows,
                       * and those rows carry the lot and the terminal — so
                       * the answer is already on file and only needed
                       * gathering. Read off the WHOLE deposit list rather than
                       * the ranged one: a parcel deposited before the picked
                       * period is still the parcel this invoice drew, and
                       * hiding it would make the invoice look as though it
                       * came off nothing.
                       */
                      const lotsDrawnBy = (orderId: unknown): { lot: string; term: string; qty: number }[] => {
                        const seen = new Map<string, { lot: string; term: string; qty: number }>()
                        for (const l of lots) {
                          if (Number(l.order_id) !== Number(orderId)) continue
                          const lot = String(l.lot_no || '').trim()
                          const term = String(l.terminal_no || '').trim()
                          const key = `${lot}|${term}`
                          const cur = seen.get(key) || { lot, term, qty: 0 }
                          cur.qty += Number(l.qty) || 0
                          seen.set(key, cur)
                        }
                        return Array.from(seen.values())
                      }
                      return (
                        <Fragment key={k}>
                          <TableRow className={cn('cursor-pointer border-b', isOpen && 'bg-slate-100', __WEB__ && cn('!border-b-[#D6CEF5] !bg-transparent', isOpen && '!bg-transparent'))} onClick={() => toggle(k)}>
                            <TableCell className={cn('font-medium', __WEB__ && cn('!text-[12.5px] !font-bold !text-[#0A1F17]', isOpen && '!bg-[#F8F6FE] !shadow-[inset_3px_0_0_#5B4BA8]'))}>
                              <span className="inline-flex items-center gap-1.5">
                                {isOpen ? <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground', __WEB__ && '!text-[#5B4BA8]')} /> : <ChevronRight className={cn('h-3.5 w-3.5 text-muted-foreground', __WEB__ && '!text-[#8FA79B]')} />}
                                {r.product_code || r.product_name}
                              </span>
                            </TableCell>
                            <TableCell className={cn('text-right tabular-nums text-slate-600', __WEB__ && cn(SK_NUM, SK_VRULE, SK_VOPEN))}>
                              {(() => {
                                const o = openingFor(r)
                                return o ? formatNum(o) : '—'
                              })()}
                            </TableCell>
                            <TableCell className={cn('text-right tabular-nums text-emerald-700', __WEB__ && cn(SK_NUM, SK_VRULE, SK_VIN))}>{formatNum(r.deposited)}</TableCell>
                            <TableCell className={cn('text-right tabular-nums text-rose-700', __WEB__ && cn(SK_NUM, SK_VRULE, SK_VOUT))}>{Number(r.invoiced) ? formatNum(r.invoiced) : '—'}</TableCell>
                            <TableCell className={cn('text-right font-bold tabular-nums', Number(r.balance) < -1e-9 ? 'text-red-600' : 'text-violet-900', __WEB__ && cn('doc-ref !text-[13px] !font-bold', SK_VRULE, SK_VCLOSE, Number(r.balance) < -1e-9 ? '!text-[#B3261E]' : '!text-[#3D3179]'))}>{formatNum(r.balance)}</TableCell>
                            <TableCell className={cn('text-muted-foreground', __WEB__ && cn(SK_VRULE, '!text-[11.5px] !font-semibold !text-[#5A6B62]'))}>
                              <span className="flex items-center justify-between gap-2">
                                {r.uom || 'MT'}
                                {openingLotFor(r.supplier_id, r.product_id) && (
                                  <button
                                    type="button"
                                    title="Modify the opening stock (validated against what is already drawn)"
                                    className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-slate-200 hover:text-foreground"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      openOpeningStock(r.supplier_id, r.product_id)
                                    }}
                                  >
                                    <SlidersHorizontal className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </span>
                            </TableCell>
                          </TableRow>
                          {isOpen && (
                            <TableRow className="bg-slate-100 hover:bg-slate-100">
                              <TableCell colSpan={6} className="p-0">
                                <div className="space-y-3 px-6 py-3">
                                  <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-emerald-800">
                                    Deposited — lots received
                                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 tabular-nums text-emerald-900">
                                      {myParcels.length}
                                    </span>
                                  </div>
                                  {myLots.length === 0 ? (
                                    <p className="text-xs text-muted-foreground">No deposit lots recorded.</p>
                                  ) : (
                                    <table className="overflow-hidden rounded-lg border border-slate-300 bg-card text-xs shadow-sm [&_td]:pl-3 [&_th]:pl-3">
                                      <thead>
                                        <tr className="border-b bg-slate-200/70 text-left text-slate-700">
                                          <th className="w-8 py-1.5 pr-3 font-semibold">#</th>
                                          <th className="py-1.5 pr-3 font-semibold">Deposit date</th>
                                          <th className="py-1.5 pr-3 font-semibold">Tanker</th>
                                          <th className="py-1.5 pr-3 font-semibold">Gate no</th>
                                          {/* WHICH PARCEL EACH LORRY CAME OFF.
                                              The register upstairs says it; a
                                              panel listing the same tankers
                                              that did not was the one place
                                              the question had to be taken
                                              somewhere else. Same colours, so
                                              a parcel reads the same on both. */}
                                          <th className="py-1.5 pr-3 font-semibold">Lot · Terminal</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Weighed</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Short %</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Qty (net)</th>
                                          <th className="py-1.5 pr-3 font-semibold">Status</th>
                                          <th className="py-1.5 pr-3 font-semibold">Note</th>
                                          <th className="w-10 py-1.5 pr-3" />
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {myParcels.map(({ root: l, parts }, li) => {
                                          const received = parts.reduce((t, p) => t + (Number(p.qty) || 0), 0)
                                          const drawn = parts.filter((p) => p.order_id != null)
                                          const open = parts.filter((p) => p.order_id == null).reduce((t, p) => t + (Number(p.qty) || 0), 0)
                                          return (
                                          <tr key={l.id as number} className={cn('border-b', li % 2 === 1 ? 'bg-muted/40' : 'bg-card')}>
                                            <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">{li + 1}</td>
                                            <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(l.deposit_date)}</td>
                                            <td className="py-1.5 pr-3 font-medium">
                                              {l.tanker_no ||
                                                (Number(l.is_opening) === 1 ? (
                                                  <span className="text-violet-700">Opening</span>
                                                ) : (
                                                  <span className="text-muted-foreground">—</span>
                                                ))}
                                            </td>
                                            <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">{l.gate_entry_no || '—'}</td>
                                            <td className="py-1.5 pr-3 whitespace-nowrap">
                                              {(() => {
                                                const tint = lotTint(l.lot_no, l.terminal_no)
                                                if (!tint) return <span className="text-muted-foreground">—</span>
                                                const chip = (text: string, strong: boolean): React.JSX.Element => (
                                                  <span
                                                    className="doc-ref rounded-[2px] px-1.5 py-[1px] text-[11px] font-bold"
                                                    style={{ background: tint.bg, color: tint.fg, opacity: strong ? 1 : 0.82 }}
                                                  >
                                                    {text}
                                                  </span>
                                                )
                                                return (
                                                  <span className="inline-flex items-center gap-1">
                                                    {!!l.lot_no && chip(String(l.lot_no), true)}
                                                    {!!l.terminal_no && chip(String(l.terminal_no), false)}
                                                  </span>
                                                )
                                              })()}
                                            </td>
                                            <td className="py-1.5 pr-3 text-right tabular-nums text-muted-foreground">{Number(l.weighed_qty) > 0 ? formatNum(l.weighed_qty) : '—'}</td>
                                            <td className="py-1.5 pr-3 text-right tabular-nums text-muted-foreground">{Number(l.shortage_pct) > 0 ? `${l.shortage_pct}%` : '—'}</td>
                                            <td className="py-1.5 pr-3 text-right font-medium tabular-nums text-emerald-700">{formatNum(received)} {l.uom}</td>
                                            <td className="py-1.5 pr-3">
                                              {received > 0 ? (
                                                <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                                  <span className="font-medium text-emerald-700">Completed</span>
                                                  {/* Where the lot went: each invoice that drew on
                                                      it and how much, then what is still the
                                                      party's. One invoice taking the whole lot
                                                      reads as it always did — just its number. */}
                                                  {drawn.length === 1 && open <= 1e-9 ? (
                                                    <span className="text-[10px] text-muted-foreground">{String(drawn[0].invoice_no || 'booked')}</span>
                                                  ) : (
                                                    <>
                                                      {drawn.map((p) => (
                                                        <span
                                                          key={String(p.id)}
                                                          className="rounded-[2px] bg-rose-50 px-1.5 py-[1px] text-[10px] font-semibold tabular-nums text-rose-800"
                                                          title="Invoiced off this lot"
                                                        >
                                                          {formatNum(p.qty)} → {String(p.invoice_no || 'booked')}
                                                        </span>
                                                      ))}
                                                      {drawn.length > 0 && open > 1e-9 && (
                                                        <span
                                                          className="rounded-[2px] bg-emerald-50 px-1.5 py-[1px] text-[10px] font-semibold tabular-nums text-emerald-800"
                                                          title="Still the party's — not invoiced yet"
                                                        >
                                                          {formatNum(Math.round(open * 1000) / 1000)} open
                                                        </span>
                                                      )}
                                                    </>
                                                  )}
                                                </span>
                                              ) : (
                                                <span className="font-medium text-amber-700">Pending</span>
                                              )}
                                            </td>
                                            <td className="py-1.5 pr-3 text-muted-foreground">{l.note || '—'}</td>
                                            <td className="py-1 pr-2 text-right">
                                              {Number(l.is_opening) === 1 && drawn.length === 0 && parts.length === 1 && (
                                                <button
                                                  type="button"
                                                  title="Delete this opening lot (kept in history — restorable)"
                                                  className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-red-50 hover:text-red-600"
                                                  onClick={async (e) => {
                                                    e.stopPropagation()
                                                    if (!confirm(`Delete the opening lot of ${formatNum(l.qty)} ${l.uom || 'MT'}? Its figure stays in the restatement history.`)) return
                                                    try {
                                                      await window.api.consignment.remove(Number(l.id))
                                                      toast.success('Opening lot deleted — restorable from the opening dialog history')
                                                      await load()
                                                    } catch (err) {
                                                      toast.error((err as Error).message)
                                                    }
                                                  }}
                                                >
                                                  <Trash2 className="h-3.5 w-3.5" />
                                                </button>
                                              )}
                                            </td>
                                          </tr>
                                          )
                                        })}
                                      </tbody>
                                    </table>
                                  )}

                                  {/* The other half of the movement: the
                                      purchases that took this stock into our
                                      books and reduced the party's balance. */}
                                  <div className="flex items-center gap-2 pt-1 text-[10px] font-bold uppercase tracking-widest text-rose-800">
                                    Invoiced — purchases booked
                                    <span className="rounded bg-rose-100 px-1.5 py-0.5 tabular-nums text-rose-900">
                                      {myInvoices.length}
                                    </span>
                                  </div>
                                  {myInvoices.length === 0 ? (
                                    <p className="text-xs text-muted-foreground">
                                      Nothing invoiced{mncRanged ? ' in this period' : ''} — the whole deposit is still the party&apos;s.
                                    </p>
                                  ) : (
                                    <table className="overflow-hidden rounded-lg border border-slate-300 bg-card text-xs shadow-sm [&_td]:pl-3 [&_th]:pl-3">
                                      <thead>
                                        <tr className="border-b bg-slate-200/70 text-left text-slate-700">
                                          <th className="w-8 py-1.5 pr-3 font-semibold">#</th>
                                          <th className="py-1.5 pr-3 font-semibold">Invoice date</th>
                                          <th className="py-1.5 pr-3 font-semibold">Invoice no</th>
                                          <th className="py-1.5 pr-3 font-semibold">Lot · Terminal</th>
                                          <th className="py-1.5 pr-3 font-semibold">Bargain</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Rate</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Qty invoiced</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Net amount</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {myInvoices.map((v, vi) => (
                                          <tr key={v.id as number} className={cn('border-b', vi % 2 === 1 ? 'bg-muted/40' : 'bg-card')}>
                                            <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">{vi + 1}</td>
                                            <td className="py-1.5 pr-3 whitespace-nowrap">{formatDate(v.order_date)}</td>
                                            <td className="py-1.5 pr-3 font-medium">{String(v.invoice_no || '—')}</td>
                                            <td className="py-1.5 pr-3">
                                              {(() => {
                                                const drew = lotsDrawnBy(v.id)
                                                if (!drew.length) return <span className="text-muted-foreground">—</span>
                                                return (
                                                  <span className="flex flex-wrap items-center gap-1">
                                                    {drew.map((g) => {
                                                      if (!g.lot && !g.term) {
                                                        return (
                                                          <span
                                                            key="none"
                                                            className="rounded-[2px] border border-dashed border-slate-300 px-1.5 text-[10px] font-bold text-slate-400"
                                                            title={`${formatNum(g.qty)} off a parcel with no lot on it yet`}
                                                          >
                                                            no lot
                                                          </span>
                                                        )
                                                      }
                                                      // The same colour the register gives the pair, so a
                                                      // parcel looks the same wherever it is read.
                                                      const tint = lotTint(g.lot, g.term)
                                                      const chip = (text: string, strong: boolean): React.JSX.Element => (
                                                        <span
                                                          className="rounded-[2px] px-1.5 text-[10px] font-bold"
                                                          style={
                                                            tint
                                                              ? { background: tint.bg, color: tint.fg, opacity: strong ? 1 : 0.82 }
                                                              : undefined
                                                          }
                                                        >
                                                          {text}
                                                        </span>
                                                      )
                                                      return (
                                                        <span key={`${g.lot}|${g.term}`} className="inline-flex items-center gap-0.5">
                                                          {!!g.lot && chip(g.lot, true)}
                                                          {!!g.term && chip(g.term, false)}
                                                          {/* With one parcel its quantity is the
                                                              invoice's own; with more, each says
                                                              its share right here. */}
                                                          {drew.length > 1 && (
                                                            <span className="ml-0.5 text-[10px] font-bold tabular-nums text-slate-500">
                                                              {formatNum(g.qty)}
                                                            </span>
                                                          )}
                                                        </span>
                                                      )
                                                    })}
                                                  </span>
                                                )
                                              })()}
                                            </td>
                                            <td className="py-1.5 pr-3 text-muted-foreground">{String(v.bargain_no || '—')}</td>
                                            <td className="py-1.5 pr-3 text-right tabular-nums text-muted-foreground">
                                              {Number(v.invoice_rate) > 0 ? formatNum(v.invoice_rate) : '—'}
                                            </td>
                                            <td className="py-1.5 pr-3 text-right font-medium tabular-nums text-rose-700">
                                              {(() => {
                                                const drew = lotsDrawnBy(v.id)
                                                const text = `${formatNum(v.ordered_qty)} ${String(v.uom || '')}`.trim()
                                                if (!drew.length) return text
                                                return (
                                                  <DrawnFromCard
                                                    invoiceNo={String(v.invoice_no || 'This invoice')}
                                                    qty={Number(v.ordered_qty) || 0}
                                                    uom={String(v.uom || 'MT')}
                                                    drew={drew}
                                                  >
                                                    <span className="cursor-help underline decoration-rose-300 decoration-dotted underline-offset-4">{text}</span>
                                                  </DrawnFromCard>
                                                )
                                              })()}
                                            </td>
                                            <td className="py-1.5 pr-3 text-right tabular-nums">{formatINR(v.net_amount)}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                      <tfoot>
                                        <tr className="border-t bg-muted/60 font-semibold">
                                          <td className="py-1.5 pr-3" colSpan={6}>
                                            {myInvoices.length} invoice{myInvoices.length === 1 ? '' : 's'}
                                          </td>
                                          <td className="py-1.5 pr-3 text-right tabular-nums text-rose-700">
                                            {formatNum(myInvoices.reduce((a, v) => a + (Number(v.ordered_qty) || 0), 0))}
                                          </td>
                                          <td className="py-1.5 pr-3 text-right tabular-nums">
                                            {formatINR(myInvoices.reduce((a, v) => a + (Number(v.net_amount) || 0), 0))}
                                          </td>
                                        </tr>
                                      </tfoot>
                                    </table>
                                  )}
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      )
                    })}
                  </Fragment>
                ))}
                <TableRow className={cn('border-t-2 border-amber-500 bg-amber-100 hover:bg-amber-100', __WEB__ && '!border-0 !bg-[#3D3179] hover:!bg-[#3D3179]')}>
                  <TableCell className={cn('text-[11px] font-bold uppercase tracking-wide text-amber-900', __WEB__ && '!text-[11.5px] !font-extrabold !tracking-[.09em] !text-white')}>Grand total</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#C7BCF0]'))}>{formatNum(totOpening)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#9FE3BF]'))}>{formatNum(tot.deposited)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, '!font-bold !text-[#F0AFAA]'))}>{formatNum(tot.invoiced)}</TableCell>
                  <TableCell className={cn('text-right font-bold tabular-nums text-amber-900', __WEB__ && cn(SK_NUM, '!bg-white/[.07] !text-[14px] !font-bold !text-white'))}>{formatNum(tot.balance)}</TableCell>
                  <TableCell />
                </TableRow>
              </>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Consigned stock belongs to the supplier until you invoice it, so it is kept out of your own stock figures above. Deposited − Invoiced = Balance still owned by the party. Booking a consignment purchase against a bargain moves that quantity into your books and reduces this balance automatically. Expand a product to see its deposit lots. Use <span className="font-medium">Add opening stock</span> for what a party already held with you before the books started.
      </p>

      {/* WHAT THE PARTY ALREADY HELD, AS PARCELS. Shared with the
          Consignment page, which is where somebody setting a party up
          actually looks for it — see components/ConsignmentOpening.tsx. */}
      <ConsignmentOpeningDialog
        open={openingOpen}
        supplierId={openingSeed.s}
        productId={openingSeed.p}
        onClose={() => setOpeningOpen(false)}
        onSaved={() => void load()}
      />
    </div>
  )
}

// Move stock from the active (current) company to another company.
function Transfers(): React.JSX.Element {
  const [stock, setStock] = useState<Row[]>([])
  const [companies, setCompanies] = useState<Row[]>([])
  const [activeId, setActiveId] = useState<number>(0)
  const [transfers, setTransfers] = useState<Row[]>([])
  const [form, setForm] = useState<Row>({ product_id: '', to_company_id: '', qty: '', transfer_date: todayISO(), note: '' })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const [s, cs, active, t] = await Promise.all([
      window.api.stock.list(),
      window.api.company.list(),
      window.api.company.getActive(),
      window.api.stock.transfers()
    ])
    setStock(s)
    setCompanies(cs)
    setActiveId(Number(active.id))
    setTransfers(t)
  }, [])

  useEffect(() => {
    load()
  }, [load])
  useLiveRefresh(load)

  const activeName = companies.find((c) => Number(c.id) === activeId)?.name || 'this company'
  const targets = companies.filter((c) => c.active && Number(c.id) !== activeId)
  const chosen = stock.find((s) => String(s.id) === String(form.product_id))
  const available = chosen ? Number(chosen.stock) || 0 : 0

  async function submit(): Promise<void> {
    if (!form.product_id) return setError('Select a product')
    if (!form.to_company_id) return setError('Select the destination company')
    const qty = Number(form.qty) || 0
    if (qty <= 0) return setError('Enter a quantity greater than zero')
    if (qty > available + 1e-6) return setError(`Only ${formatNum(available)} in stock to transfer`)
    setSaving(true)
    setError(null)
    try {
      await window.api.stock.transfer({
        product_id: Number(form.product_id),
        to_company_id: Number(form.to_company_id),
        qty,
        transfer_date: form.transfer_date,
        note: form.note || null
      })
      toast.success('Stock transferred')
      setForm({ product_id: '', to_company_id: '', qty: '', transfer_date: todayISO(), note: '' })
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function remove(row: Row): Promise<void> {
    if (!window.confirm('Reverse this transfer? The stock returns to the source company.')) return
    try {
      await window.api.stock.deleteTransfer(row.id as number)
      toast.success('Transfer reversed')
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="space-y-5">
      {/* The one entry form on this page. It takes the strip's control
          sizing so a Select here is the same object as a Select on a filter
          bar — the handoff draws its form fields taller than its filters, at
          42px, because typing into something is a heavier act than narrowing
          a list. */}
      <div className={cn('rounded-xl border bg-card p-5 shadow-sm', __WEB__ && cn('!rounded-[4px] !border-[#D6E2D6] !shadow-none', SK_FORM))}>
        <h3 className={cn('mb-1 font-medium', __WEB__ && '!text-[14px] !font-extrabold !tracking-[-0.01em] !text-[#0A1F17]')}>Transfer stock to another company</h3>
        <p className={cn('mb-4 text-xs text-muted-foreground', __WEB__ && '!text-[11.5px] !font-semibold !leading-[1.55] !text-[#5A6B62]')}>
          Moves stock out of <b>{activeName}</b> and into the destination company. This is a physical stock move only — it does not create a sale or any ledger entry.
        </p>
        <div className="grid gap-4 md:grid-cols-4">
          <div className="flex flex-col gap-1.5">
            <Label>Product *</Label>
            <Select value={String(form.product_id || '')} onValueChange={(v) => setForm((p) => ({ ...p, product_id: v }))}>
              <SelectTrigger><SelectValue placeholder="Select product" /></SelectTrigger>
              <SelectContent>
                {stock.map((s) => (
                  <SelectItem key={s.id} value={String(s.id)}>{s.name} · {formatNum(s.stock)} in stock</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>To company *</Label>
            <Select value={String(form.to_company_id || '')} onValueChange={(v) => setForm((p) => ({ ...p, to_company_id: v }))}>
              <SelectTrigger><SelectValue placeholder="Select company" /></SelectTrigger>
              <SelectContent>
                {targets.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Quantity * {chosen ? `(max ${formatNum(available)})` : ''}</Label>
            <Input type="number" value={form.qty} onChange={(e) => setForm((p) => ({ ...p, qty: e.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Date</Label>
            <DatePicker value={form.transfer_date || ''} onChange={(v) => setForm((p) => ({ ...p, transfer_date: v }))} />
          </div>
          <div className="flex flex-col gap-1.5 md:col-span-3">
            <Label>Note</Label>
            <Input value={form.note ?? ''} onChange={(e) => setForm((p) => ({ ...p, note: e.target.value }))} />
          </div>
          <div className="flex items-end">
            <Button className={cn('w-full', __WEB__ && cn(SK_BTN_GO, '!h-[42px] !w-full'))} onClick={submit} disabled={saving}>
              <ArrowRightLeft className="h-4 w-4" /> {saving ? 'Transferring…' : 'Transfer'}
            </Button>
          </div>
        </div>
        {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
      </div>

      <div className={cn('overflow-hidden rounded-xl border bg-card shadow-sm', __WEB__ && '!rounded-[4px] !border-[#D6E2D6] !shadow-none')}>
        <Table>
          <TableHeader>
            <TableRow className={cn(__WEB__ && SK_HEAD)}>
              <TableHead className={cn(__WEB__ && '!text-white')}>Date</TableHead>
              <TableHead>Direction</TableHead>
              <TableHead>Product</TableHead>
              <TableHead>From → To</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead>Note</TableHead>
              <TableHead className="text-right">Action</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {transfers.length === 0 ? (
              <TableRow><TableCell colSpan={7} className={cn('py-10 text-center text-muted-foreground', __WEB__ && '!text-[12.5px] !font-semibold !text-[#8FA79B]')}>No transfers yet.</TableCell></TableRow>
            ) : (
              transfers.map((t) => (
                <TableRow key={t.id as number} className={cn(__WEB__ && '!border-b-[#DCE7DB]')}>
                  <TableCell className={cn(__WEB__ && cn(SK_NUM, '!font-semibold !text-[#33473E]'))}>{formatDate(t.transfer_date)}</TableCell>
                  <TableCell>
                    {/* Direction is the one thing a transfer row is really
                        saying, so it takes the in/out colours the rest of the
                        page uses for the same idea rather than a grey pill. */}
                    <Badge
                      variant={t.direction === 'out' ? 'secondary' : 'default'}
                      className={cn(
                        __WEB__ &&
                          cn(
                            '!rounded-[2px] !px-[7px] !py-[2px] !text-[9.5px] !font-extrabold !uppercase !tracking-[.09em]',
                            t.direction === 'out'
                              ? '!bg-[#FDF3F2] !text-[#8C2F26]'
                              : '!bg-[#F1FAF4] !text-[#0B6B45]'
                          )
                      )}
                    >
                      {t.direction === 'out' ? 'Out' : 'In'}
                    </Badge>
                  </TableCell>
                  <TableCell className={cn('font-medium', __WEB__ && '!text-[12.5px] !font-bold !text-[#0A1F17]')}>{t.product_code || t.product_name}</TableCell>
                  <TableCell className={cn('text-muted-foreground', __WEB__ && '!text-[11.5px] !font-semibold !text-[#5A6B62]')}>{t.from_company_name} → {t.to_company_name}</TableCell>
                  <TableCell className={cn('text-right tabular-nums', __WEB__ && cn(SK_NUM, SK_BRULE, SK_BCLOSE, '!font-bold !text-[#0A1F17]'))}>{formatNum(t.qty)} {t.uom}</TableCell>
                  <TableCell className={cn('max-w-[200px] truncate text-muted-foreground', __WEB__ && cn(SK_BRULE, '!text-[11.5px] !font-medium !text-[#5A6B62]'))}>{t.note || '—'}</TableCell>
                  <TableCell className="text-right">
                    {t.direction === 'out' && (
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" onClick={() => remove(t)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}


// WHERE AN INVOICE'S QUANTITY CAME FROM.
//
// An MNC invoice draws its quantity off the deposited parcels, and each parcel
// carries its lot and its terminal — so "54.5 MT" is really "30 off 6TH · AVTL
// and 24.5 off 5TH · AVTL". The chips name the parcels; this card, on hover,
// says how much came off each one, in the parcel's own colours, and owns up to
// any part of the invoice that was not drawn off a deposit at all.
function DrawnFromCard({
  invoiceNo,
  qty,
  uom,
  drew,
  children
}: {
  invoiceNo: string
  qty: number
  uom: string
  drew: { lot: string; term: string; qty: number }[]
  children: React.ReactNode
}): React.JSX.Element {
  if (!drew.length) return <>{children}</>
  const total = drew.reduce((t, g) => t + g.qty, 0)
  const gap = qty - total
  const unit = uom || 'MT'
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side="left"
        className="!max-w-none !rounded-[8px] !border !border-slate-200 !bg-white !p-0 !text-slate-900 !shadow-[0_14px_32px_rgba(15,23,42,.18)]"
      >
        <div className="min-w-[260px]">
          <div className="flex items-baseline justify-between gap-4 border-b border-slate-100 bg-slate-50 px-3 py-2">
            <span className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-slate-500">Drawn from</span>
            <span className="text-[11px] font-bold tabular-nums text-slate-700">{invoiceNo}</span>
          </div>
          <div className="px-3 py-1.5">
            {drew.map((g) => {
              const tint = lotTint(g.lot, g.term)
              const share = qty > 0 ? Math.round((g.qty / qty) * 100) : 0
              return (
                <div key={`${g.lot}|${g.term}`} className="flex items-center gap-2 py-1.5">
                  <span className="flex min-w-0 flex-1 items-center gap-1">
                    {!g.lot && !g.term ? (
                      <span className="rounded-[2px] border border-dashed border-slate-300 px-1.5 text-[10px] font-bold text-slate-400">
                        no lot
                      </span>
                    ) : (
                      <>
                        <span
                          className="rounded-[2px] px-1.5 py-px text-[10.5px] font-bold"
                          style={tint ? { background: tint.bg, color: tint.fg } : undefined}
                        >
                          {g.lot || 'no lot'}
                        </span>
                        <span className="text-[10px] font-bold text-slate-300">·</span>
                        <span
                          className="rounded-[2px] px-1.5 py-px text-[10.5px] font-bold"
                          style={tint ? { background: tint.bg, color: tint.fg, opacity: 0.82 } : undefined}
                        >
                          {g.term || 'no terminal'}
                        </span>
                      </>
                    )}
                  </span>
                  {drew.length > 1 && <span className="text-[10px] font-semibold tabular-nums text-slate-400">{share}%</span>}
                  <span className="w-[86px] text-right text-[12px] font-bold tabular-nums text-rose-700">
                    {formatNum(g.qty)} {unit}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="flex items-baseline justify-between gap-4 border-t border-slate-100 px-3 py-2">
            <span className="text-[11px] font-bold text-slate-600">
              {drew.length} parcel{drew.length === 1 ? '' : 's'}
            </span>
            <span className="text-[12px] font-extrabold tabular-nums text-slate-900">
              {formatNum(total)} {unit}
            </span>
          </div>
          {Math.abs(gap) > 0.0005 && (
            <div className="border-t border-amber-100 bg-amber-50 px-3 py-1.5 text-[10.5px] font-semibold text-amber-800">
              {gap > 0
                ? `${formatNum(gap)} ${unit} of the invoice is not drawn off a deposited lot`
                : `${formatNum(-gap)} ${unit} more drawn than the invoice quantity`}
            </div>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

export function Stock({ onCompanyChange, onOpenRecord }: { onCompanyChange?: (id: string) => void; onOpenRecord?: (target: 'orders' | 'sales', id: number, from?: { companyId?: number }) => void }): React.JSX.Element {
  const isMobile = useIsMobile()
  const [stockGroup, setStockGroup] = useState<'book' | 'actual'>(() =>
    peekPageIntent('stock') ? 'book' : readStockView('group', ['book', 'actual'] as const, 'book')
  )
  // Explicitly a string: Tabs' onValueChange hands back a plain string, and
  // letting the restore narrow this to a union makes setTab unassignable to it.
  // Opened from the dashboard's Production card: its dates, and the category
  // line clicked (Raw / Intermediate / Finished) — the Dispatch column there.
  const [stockIntent] = useState(() => takePageIntent('stock'))
  const [tab, setTab] = useState<string>(() =>
    ['raw', 'intermediate', 'finished'].includes(String(stockIntent?.cat || ''))
      ? String(stockIntent?.cat)
      : stockIntent
        ? (() => {
            const t = readStockView('tab', ['raw', 'intermediate', 'finished', 'sku', 'mnc', 'transfers', 'dayclose'] as const, 'raw')
            return ['raw', 'intermediate', 'finished'].includes(t) ? t : 'finished'
          })()
        : readStockView(
            'tab',
            ['raw', 'intermediate', 'finished', 'sku', 'mnc', 'transfers', 'dayclose'] as const,
            'raw'
          )
  )
  // Which product the Opening Stock sheet should scroll to and flash, when it
  // was reached by clicking a name on the Book register. Beside the two view
  // states it travels with.
  const [jumpProduct, setJumpProduct] = useState<number | null>(null)
  // The same journey in reverse — a product named on the opening sheet, to be
  // found on the register.
  const [jumpBookProduct, setJumpBookProduct] = useState<number | null>(null)
  const [bookView, setBookView] = useState<'register' | 'opening'>(() =>
    stockIntent ? 'register' : readStockView('bookView', ['register', 'opening'] as const, 'register')
  )
  // Which opening sheet: the tanks, or the packed shelf. The packed one used
  // to hide behind a picker on the Packed SKU strip, which put "where the
  // packed register starts" inside the packed register.
  const [openingTab, setOpeningTab] = useState<'products' | 'sku'>(() =>
    readStockView('openingTab', ['products', 'sku'] as const, 'products')
  )

  // Written as one object so the four can never be restored out of step with
  // each other — a saved tab of 'sku' under a saved group of 'book' would show
  // a register with no rows in it.
  useEffect(() => {
    writeStockView({ group: stockGroup, tab, bookView, openingTab })
  }, [stockGroup, tab, bookView, openingTab])
  // Honour the note the opening sheet's company switcher left behind, so a
  // switch made there comes back to the opening sheet for the other company
  // instead of dropping the reader on the register. Runs once, then clears —
  // ordinary navigation to Stock still opens on the register.
  useEffect(() => {
    try {
      if (sessionStorage.getItem(RESUME_OPENING) !== '1') return
      sessionStorage.removeItem(RESUME_OPENING)
      setStockGroup('book')
      setBookView('opening')
    } catch {
      // no storage — nothing to resume
    }
  }, [])
  const [tankRows, setRows] = useState<Row[]>([])
  // Everything in the tanks, or only what is ours (an MNC's oil left out).
  const [stockView, setStockView] = useSessionState<StockView>('stock:owner-view', 'tank')
  const ownOnly = stockView === 'own'
  const [tankBreakdown, setBreakdown] = useState<Record<number, { receipt: Row[]; dispatch: Row[]; packed: Row[]; produced: Row[]; consumed: Row[]; recirculated: Row[] }>>({})
  const [range, setRange] = useState(() => (stockIntent ? { from: String(stockIntent.from || ''), to: String(stockIntent.to || '') } : { from: '', to: '' }))
  const ranged = !!(range.from || range.to)
  // Alt+F2 broadcasts a period from anywhere.
  const globalRangeStock = useGlobalDateRange()
  // The dashboard's dates hold until a new period is broadcast.
  const intentVersion = useRef(globalRangeStock.version)

  // The morning the opening stock was struck is where this page's period
  // starts.
  //
  // Everything on the stock screens is reconciled against that count, so a
  // period beginning earlier shows movements that predate every figure they
  // would be checked against — stock the mill never had. That is exactly what
  // an inherited period was doing here: a global 1 July on a book whose
  // opening is struck 1 September, so two months of pre-opening movement led
  // the register.
  //
  // A FLOOR on the inherited period, not a wall. A period picked on this page,
  // or broadcast to this page by name (Alt+F2 scoped to Stock), is honoured
  // exactly as asked — pre-opening movement is still there for anyone who
  // deliberately goes looking, and the strip says so when they do.
  const [openingFrom, setOpeningFrom] = useState('')
  useEffect(() => {
    let live = true
    void (async () => {
      const d = await window.api.stockOpening.date().catch(() => '')
      if (live && d) setOpeningFrom(String(d).slice(0, 10))
    })()
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (stockIntent && globalRangeStock.version === intentVersion.current) return
    if (!globalRangeAppliesTo(globalRangeStock, 'stock')) return
    const asked = globalRangeStock.from
    // Named for this page = deliberate, so nothing is raised.
    const floor = globalRangeStock.scope === 'page' || !openingFrom ? '' : openingFrom
    setRange({
      from: floor && (!asked || asked < floor) ? floor : asked,
      to: globalRangeStock.to
    })
    // openingFrom lands a moment after the period does, so this has to re-run
    // when it arrives or the first paint keeps the unfloored dates.
  }, [globalRangeStock.version, openingFrom]) // eslint-disable-line react-hooks/exhaustive-deps
  const [companies, setCompanies] = useState<Row[]>([])
  const [factoryName, setFactoryName] = useState('')
  const [activeCid, setActiveCid] = useState(0)
  const [cids, setCids] = useState<number[]>([])
  // Per-company rows under each product when more than one company is in view,
  // so the register (and its Excel) says whose stock is whose.
  const [tankSplit, setCompanySplit] = useState<Record<number, Row[]>>({})
  const rows = useMemo(() => tankRows.map(viewRow(stockView)), [tankRows, stockView])
  const breakdown = useMemo(() => (ownOnly ? ownBreakdown(tankBreakdown) : tankBreakdown), [tankBreakdown, ownOnly])
  const companySplit = useMemo(
    () => (ownOnly ? Object.fromEntries(Object.entries(tankSplit).map(([k, l]) => [k, l.map(ownRow)])) : tankSplit),
    [tankSplit, ownOnly]
  )

  // Only the latest request may paint: the page opens on the whole year and then
  // on the opening count's date, and the bigger, slower first answer used to land
  // last — the year's figures under the count's dates.
  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    const sel = cids.length ? cids : undefined
    const [s, b, cs, active, fac] = await Promise.all([
      window.api.stock.list(range.from || range.to ? range : undefined, sel),
      window.api.stock.breakdown(sel, range.from || range.to ? range : undefined),
      window.api.company.list(),
      window.api.company.getActive(),
      window.api.factory.active().catch(() => null)
    ])
    if (seq !== loadSeq.current) return
    setFactoryName(String(fac?.name || ''))
    setRows(s)
    setBreakdown(b)
    setCompanies(cs)
    setActiveCid(Number(active.id))
    // The split needs one levels call per selected company (2-3 at most).
    if (sel && sel.length > 1) {
      const per = await Promise.all(
        sel.map((id) => window.api.stock.list(range.from || range.to ? range : undefined, [id]))
      )
      if (seq !== loadSeq.current) return
      const split: Record<number, Row[]> = {}
      per.forEach((list, i) => {
        const cname = String(cs.find((x) => Number(x.id) === sel[i])?.name || `Company ${sel[i]}`)
        for (const r of list) {
          const moved =
            Math.abs(Number(r.opening) || 0) + (Number(r.received) || 0) + (Number(r.produced) || 0) +
            (Number(r.transferred_in) || 0) + (Number(r.transferred_out) || 0) + (Number(r.consumed) || 0) +
            (Number(r.sold) || 0) + (Number(r.packed_out) || 0) + Math.abs(Number(r.stock) || 0)
          if (moved < 1e-9) continue
          ;(split[Number(r.id)] ??= []).push({ ...r, company: cname })
        }
      })
      setCompanySplit(split)
    } else {
      setCompanySplit({})
    }
  }, [range, cids])

  useEffect(() => {
    load()
  }, [load])

  useLiveRefresh(load)

  const byCat = useMemo(() => (cat: string): Row[] => rows.filter((r) => r.category === cat), [rows])
  const companyPicker = (
    <>
      <FactoryPicker
        companies={companies}
        value={cids}
        onChange={setCids}
        factoryName={factoryName}
      />
      {(stockView !== 'tank' || tankRows.some(hasMncStock)) && (
        <div className="inline-flex h-9 shrink-0 gap-[3px] rounded-[4px] border border-[#DCE7DB] bg-[#EAF0E9] p-[3px]">
          {STOCK_VIEWS.map(([k, label, tip]) => (
            <button key={k} type="button" title={tip} aria-pressed={stockView === k} onClick={() => setStockView(k)} className={cn('whitespace-nowrap rounded-[2px] px-3 text-[12px] font-extrabold', stockView === k ? 'bg-[#0B3D2E] text-white' : 'text-[#5A6B62] hover:text-[#0B3D2E]')}>
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  )
  // Book Stock's three stages, moved off their own tab strip and into the
  // filter row so the register starts higher up the screen.
  const stagePicker = __WEB__ ? (
    <div className={cn('inline-flex shrink-0', SK_SEG)}>
      {(['raw', 'intermediate', 'finished'] as const).map((k) => {
        const on = tab === k
        return (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={cn('flex items-center gap-[7px]', SK_SEG_ITEM, on ? SK_SEG_ON : SK_SEG_OFF)}
          >
            {CAT_LABEL[k]}
            <span className={cn('doc-ref text-[10.5px] font-bold', on ? 'text-[#C7F03F]' : 'text-[#8FA79B]')}>
              {byCat(k).length}
            </span>
          </button>
        )
      })}
    </div>
  ) : (
    <Select value={tab} onValueChange={setTab}>
      <SelectTrigger className="h-9 w-44 text-xs font-semibold">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(['raw', 'intermediate', 'finished'] as const).map((k) => (
          <SelectItem key={k} value={k} className="text-xs">
            {CAT_LABEL[k]} ({byCat(k).length})
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  // FOLLOWING A PRODUCT FROM THE BOOKS TO WHERE IT STARTED.
  //
  // Both views live in this component, so the hop is a state change rather
  // than navigation: switch the menu to Opening Stock and name the product the
  // sheet should take the reader to. It is cleared as soon as the sheet has
  // done it, so returning later does not flash a row nobody asked about.
  const openOnOpeningSheet = useCallback((id: number) => {
    setStockGroup('book')
    setBookView('opening')
    setJumpProduct(Number(id) || null)
  }, [])

  // AND BACK AGAIN.
  //
  // The register is split three ways — raw, intermediate, finished — and a tab
  // that is not showing is not rendered, so the category has to be chosen
  // before the row can be scrolled to. The product's own category decides it;
  // anything unclassified lands on raw, where the register puts it too.
  const openOnBookRegister = useCallback(
    (id: number) => {
      const pid = Number(id) || 0
      if (!pid) return
      const cat = String(rows.find((r) => Number(r.id) === pid)?.category || '').toLowerCase()
      setStockGroup('book')
      setBookView('register')
      setTab(cat === 'intermediate' || cat === 'finished' ? cat : 'raw')
      setJumpBookProduct(pid)
    },
    [rows]
  )

  // Phone. After every hook, so the order cannot change between renders.
  if (__WEB__ && isMobile) return <StockMobile />

  return (
    <>
      <PageHeader title="Stock" subtitle="Live balance per product, and daily book-vs-actual reconciliation" hint="Book balances update automatically (purchases add raw oil, production consumes inputs and adds outputs, sales reduce finished goods). Use Day close to enter the actual physical count each day and see the difference." />
      <div className="p-5">
        {/* Two families: what the books say, and what was physically counted or
            is held for someone else. Switching family lands on its first tab. */}
        {/* Website: one menu of three, per the handoff. Opening Stock is a peer
            of the other two rather than a mode hidden under Book Stock — it is
            where the register begins, not a way of looking at it. The state
            underneath is unchanged, so every existing view still lands exactly
            where it did. */}
        {__WEB__ ? (
          <div className="mb-3 flex flex-wrap items-end gap-1 border-b border-b-[#D6E2D6]">
            {STOCK_MENUS.map((m) => {
              const on = m.key === (bookView === 'opening' && stockGroup === 'book' ? 'opening' : stockGroup)
              const Icon = m.icon
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => {
                    if (m.key === 'opening') {
                      setStockGroup('book')
                      setBookView('opening')
                      return
                    }
                    setStockGroup(m.key)
                    setBookView('register')
                    setTab(m.key === 'book' ? 'raw' : 'sku')
                  }}
                  className={cn(
                    'flex h-[46px] items-center gap-[9px] rounded-t-[4px] px-4 text-left transition-colors',
                    'border-b-[3px]',
                    on ? 'border-b-[#C7F03F] bg-[#F1F5EF]' : 'border-b-transparent hover:bg-[#F7FAF6]'
                  )}
                >
                  <Icon className={cn('h-[19px] w-[19px] shrink-0', on ? 'text-[#0B3D2E]' : 'text-[#8CA396]')} />
                  <span className="min-w-0">
                    <span
                      className={cn(
                        'block whitespace-nowrap text-[13.5px] font-extrabold tracking-[-0.01em]',
                        on ? 'text-[#0A1F17]' : 'text-[#5A6B62]'
                      )}
                    >
                      {m.label}
                    </span>
                    <span
                      className={cn(
                        'block whitespace-nowrap text-[10px] font-bold tracking-[.02em]',
                        on ? 'text-[#0B6B45]' : 'text-[#8CA396]'
                      )}
                    >
                      {m.sub}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        ) : (
        <div className="mb-3 inline-flex rounded-lg border p-0.5">
          {([
            { key: 'book', label: 'Book Stock', first: 'raw' },
            { key: 'actual', label: 'Actual Stock', first: 'sku' }
          ] as const).map((g) => (
            <button
              key={g.key}
              type="button"
              onClick={() => { setStockGroup(g.key); setTab(g.first) }}
              className={cn(
                'rounded-md px-4 py-1.5 text-[13px] font-semibold transition-colors',
                stockGroup === g.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {g.label}
            </button>
          ))}
        </div>
        )}
        {/* Opening stock is not a stage of the register — it is where the
            register starts — so it is its own view rather than a fourth stage
            inside the stage picker. Kept out of `tab` on purpose: that value is
            raw / intermediate / finished, so a tab trigger for the register
            would go dark the moment anyone picked Intermediate. */}
        {!__WEB__ && stockGroup === 'book' && (
          <div className="mb-3 ml-2 inline-flex rounded-lg border p-0.5 align-top">
            {([
              { key: 'register', label: 'Register' },
              { key: 'opening', label: 'Opening stock' }
            ] as const).map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => setBookView(v.key)}
                className={cn(
                  'rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors',
                  bookView === v.key ? 'bg-[#1a2c56] text-white' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        {/* Four figures the register cannot state for itself: what it comes
            to, what came in, what went out, and whether anything closed below
            nil. The last is the one worth the space — a negative balance is a
            bookkeeping hole, and it used to be findable only by reading every
            row of every category. */}
        {__WEB__ && stockGroup === 'book' && bookView !== 'opening' && (() => {
          const inView = rows.filter((r) => r.category === tab)
          const t = (k: string): number => inView.reduce((a, r) => a + (Number(r[k]) || 0), 0)
          const closing = t('stock')
          const inQty = t('received') + t('produced')
          const outQty = t('consumed') + t('sold') + t('packed_out')
          const neg = inView.filter((r) => Number(r.stock) < -1e-9)
          const line: { k: string; v: string; fg?: string }[] = [
            { k: 'Closing', v: `${formatNum(closing)} MT` },
            { k: 'In', v: formatNum(inQty), fg: '#0B6B45' },
            { k: 'Out', v: formatNum(outQty), fg: '#8C2F26' },
            {
              k: 'Negative',
              v: neg.length ? `${neg.length} product${neg.length === 1 ? '' : 's'}` : 'none',
              fg: neg.length ? '#B3261E' : '#0B6B45'
            }
          ]
          return (
            <div className="mb-3">
              <KpiFold line={line}>
              <StockKpi
                label="Closing balance"
                value={formatNum(closing)}
                unit="MT"
                sub={`${inView.length} product${inView.length === 1 ? '' : 's'} in view`}
                accent="#C7F03F"
              />
              <StockKpi
                label="In this period"
                value={formatNum(inQty)}
                unit="MT"
                sub={`${formatNum(t('received'))} received · ${formatNum(t('produced'))} produced`}
                accent="#12855A"
                fg="#0B6B45"
              />
              <StockKpi
                label="Out this period"
                value={formatNum(outQty)}
                unit="MT"
                sub={`${formatNum(t('consumed'))} consumed · ${formatNum(t('packed_out'))} packed · ${formatNum(t('sold'))} dispatched`}
                accent="#B3261E"
                fg="#8C2F26"
              />
              <StockKpi
                label="Negative balances"
                value={String(neg.length)}
                unit={neg.length === 1 ? 'product' : 'products'}
                sub={neg.length ? neg.map((r) => String(r.name)).join(', ') : 'Every product closes at nil or above'}
                accent={neg.length ? '#B3261E' : '#C3D2C6'}
                fg={neg.length ? '#B3261E' : '#0A1F17'}
              />
              </KpiFold>
            </div>
          )
        })()}
        {stockGroup === 'book' && bookView === 'opening' ? (
          __WEB__ ? (
            /* Two sheets, one question: what was standing here the morning the
               books opened. Oil in the tanks, and packs on the shelf. */
            <div className="space-y-3">
              <div className="flex items-end gap-1 border-b border-b-[#D6E2D6]">
                {(
                  [
                    ['products', 'Products', Layers],
                    ['sku', 'Packed SKU', Boxes]
                  ] as const
                ).map(([k, label, Icon]) => {
                  const on = openingTab === k
                  return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setOpeningTab(k)}
                      className={cn(
                        'flex h-[38px] items-center gap-2 border-b-2 px-3.5 text-[13px] font-bold transition-colors',
                        on
                          ? 'border-b-[#3D3179] text-[#0A1F17]'
                          : 'border-b-transparent text-[#5A6B62] hover:text-[#0A1F17]'
                      )}
                    >
                      <Icon className={cn('h-4 w-4 shrink-0', on ? 'text-[#5B4BA8]' : 'text-[#8FA79B]')} />
                      {label}
                    </button>
                  )
                })}
              </div>
              {openingTab === 'products' ? (
                <OpeningStock companies={companies} onCompanyChange={onCompanyChange} jumpTo={jumpProduct} onJumped={() => setJumpProduct(null)} onOpenProduct={openOnBookRegister} />
              ) : (
                <SkuOpeningStock onSaved={() => undefined} />
              )}
            </div>
          ) : (
          <OpeningStock companies={companies} onCompanyChange={onCompanyChange} jumpTo={jumpProduct} onJumped={() => setJumpProduct(null)} onOpenProduct={openOnBookRegister} />
          )
        ) : (
        <Tabs value={tab} onValueChange={setTab}>
          {stockGroup !== 'book' && (
            <TabsList className={cn(__WEB__ && SK_SEG)}>
              {(
                [
                  ['sku', 'Packed SKU'],
                  ['mnc', 'MNC / Consignment'],
                  ['transfers', 'Transfers'],
                  ['dayclose', 'Day close (actual vs book)']
                ] as const
              ).map(([k, label]) => (
                <TabsTrigger key={k} value={k} className={cn(__WEB__ && SK_TAB)}>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          <TabsContent value="raw" className="mt-1">
            <StockTable rows={byCat('raw')} breakdown={breakdown} label="raw" range={range} onRange={setRange} companyPicker={companyPicker} companySplit={companySplit} stagePicker={stagePicker} companyIds={cids} openingFrom={openingFrom} onOpenProduct={openOnOpeningSheet} jumpTo={jumpBookProduct} onJumped={() => setJumpBookProduct(null)} />
          </TabsContent>
          <TabsContent value="intermediate" className="mt-1">
            <StockTable rows={byCat('intermediate')} breakdown={breakdown} label="intermediate" range={range} onRange={setRange} companyPicker={companyPicker} companySplit={companySplit} stagePicker={stagePicker} companyIds={cids} openingFrom={openingFrom} onOpenProduct={openOnOpeningSheet} jumpTo={jumpBookProduct} onJumped={() => setJumpBookProduct(null)} />
          </TabsContent>
          <TabsContent value="finished" className="mt-1">
            <StockTable rows={byCat('finished')} breakdown={breakdown} label="finished" range={range} onRange={setRange} companyPicker={companyPicker} companySplit={companySplit} stagePicker={stagePicker} companyIds={cids} openingFrom={openingFrom} onOpenProduct={openOnOpeningSheet} jumpTo={jumpBookProduct} onJumped={() => setJumpBookProduct(null)} />
          </TabsContent>
          <TabsContent value="sku" className="mt-6">
            <SkuStock />
          </TabsContent>
          <TabsContent value="mnc" className="mt-4">
            <MncStock />
          </TabsContent>
          <TabsContent value="transfers" className="mt-6">
            <Transfers />
          </TabsContent>
          <TabsContent value="dayclose" className="mt-6">
            <DayClose onOpenRecord={onOpenRecord} />
          </TabsContent>
        </Tabs>
        )}
      </div>
    </>
  )
}
