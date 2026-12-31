import { FreightBillsStrip } from '@/components/FreightBillsStrip'
import { Fragment, useCallback, useEffect, useMemo, useState, useRef } from 'react'
import { useFormPageEscape } from '@/lib/escape'
import { partyGstOptions } from '@/components/GstRegsPanel'
import { GstRateChips } from '@/components/GstRateChips'
import { takePageIntent } from '@/lib/pageIntent'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, ArrowUp, ArrowDown, BookOpen, ChevronsUpDown, Ban, Building2, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock, Dices, DoorOpen, Download, History, Link2, Lock, LogIn, Shuffle, LogOut, Maximize2, Pencil, Plus, Receipt, RotateCcw, Search, SlidersHorizontal, Tag, Tags, Trash2, Truck, Undo2, Upload, X, ListChecks, Info, Percent, MessageSquare, Star, type LucideIcon} from 'lucide-react'
import { HelpTip, InfoTip, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { moduleScope, canAccess } from '@/lib/modules'
import { useCategories } from '@/lib/useCategories'
import { loadUser } from '@/lib/session'
import { MobileBar } from '@/components/MobileBar'
import { useIsMobile } from '@/lib/useIsMobile'
import { SalesMobile } from './SalesMobile'

// The unloading desk: a user granted the 'unload' scope on Sales reaches this
// page to record one thing — what a delivery actually weighed in at. The rows
// and columns it never gets are filtered in the main process (see
// listSalesForUnloadDesk), so this flag shapes the page to match what the data
// already is rather than being the restriction itself.
// While an unloading desk that also holds TDS is on its TDS list, it is the TDS desk.
const UNLOAD_DESK = (): boolean => moduleScope(loadUser(), 'sales') === 'unload' && !tdsView
// The customer-TDS desk: the same Sales page, its rows narrowed by the server
// to invoices still missing their TDS (saleTds.listSalesForTdsDesk), and the
// one action Book TDS.
// An inter-company desk can hold the TDS desk too (sales.also_tds): its Sales
// page then switches between the two lists, and the TDS one is this desk.
const ALSO_TDS = (): boolean => {
  const u = loadUser()
  const p = (u?.permissions as Record<string, Record<string, unknown>> | undefined)?.sales
  return ['intercompany', 'unload'].includes(String(moduleScope(u, 'sales'))) && !!p && typeof p === 'object' && !!p.also_tds
}
let tdsView = false
const TDS_DESK = (): boolean => moduleScope(loadUser(), 'sales') === 'tds' || (tdsView && ALSO_TDS())

// The top-up desk: a user granted the 'topup' scope on Sales bargains may make
// exactly one change to a bargain — add to its contracted quantity. Not remove
// it, not edit the rate or the customer, not raise one and not delete one. The
// server refuses all of that whatever this flag does (see access-gate.ts); the
// flag is here so the screen does not offer what the save is going to reject.
const TOPUP_DESK = (): boolean => moduleScope(loadUser(), 'salesBargains') === 'topup'

// THE INTER-COMPANY DESK: this login bills what moves between our own
// companies and nothing else. The register is narrowed in the SQL (listSales)
// and every write is checked again on the server (access-gate.ts); what the
// page owes it is a customer list that cannot put it in the wrong place.
const INTERCO_DESK = (): boolean => moduleScope(loadUser(), 'sales') === 'intercompany'
import { cn, inkOn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { MultiSelectFilter } from '@/components/ui/multi-select-filter'
import { ColumnFilter } from '@/components/ui/column-filter'
import { useTableSort } from '@/lib/tableSort'
import { TagPicker, useTagMap } from '@/components/Tags'
import { RowActions } from '@/components/ui/row-actions'
import { LedgerPostings, type PostingTarget } from '@/components/LedgerPostings'
import { RecordHistory, useRecordHistory } from '@/components/RecordHistory'
import { BargainVouchersDialog } from '@/components/BargainVouchers'
import { BargainMoveBalanceDialog } from '@/components/BargainMoveBalance'
import { BargainNote } from '@/components/BargainNote'
import { SaleTdsDialog } from '@/components/SaleTdsDialog'
import { SupplyTransferDialog } from '@/components/SupplyTransferDialog'
import { ShortageNoteDialog } from '@/components/ShortageNoteDialog'
import { SerialNo } from '@/components/SerialNo'
import { GateEntriesDialog } from '@/components/GateEntriesDialog'
import { HistoryDialog, useHistoryDialog } from '@/components/HistoryDialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { PageHeader } from '@/components/PageHeader'
import { FyPicker } from '@/components/FyPicker'
import { UomSelect } from '@/components/UomSelect'
import { DatePicker } from '@/components/ui/date-picker'
import { convertQty, errText, formatDate, formatINR, formatNum, todayISO, utcStampLocal, activityStamp } from '@/lib/format'
import { ExcelButton } from '@/components/ExcelButton'
import { downloadSkuRateExcel, parseSkuRateExcel, caseMT } from '@/lib/skuRateExcel'
import { BASIS_LABEL, invoiceShortages, saleShortage } from '@/lib/saleShortage'
import { ShortageWorkings, type ShortageLine } from '@/components/ShortageWorkings'
import type { ShortageAsk } from '@/components/ShortageNoteDialog'
import { useLiveRefresh } from '@/lib/useLiveRefresh'
import { useGlobalDateRange, globalRangeAppliesTo } from '@/lib/globalDateRange'
import { isManufacturingParty } from '@/lib/constants'
import { useCompany, CompanyTag } from '@/lib/companyContext'
import { useEntryWindow } from '@/lib/useEntryWindow'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

// A rate contract past its expiry date. Still a real open bargain — it is
// offered and labelled rather than hidden.
// The first day a contract struck on `date` may expire — the day after it. A
// contract cannot expire on the day it was struck, so same-day is out too.
// THE SHORTAGE IN QTY AND RUPEES — total, allowed transit loss, deductible;
// each at the line's rate, without and with its GST. Shared by the invoice
// drawer and the Shortage window on the Alter sales invoice page.
function shortageSums(recLines: Row[], defaultPct: unknown): { short: number[]; allowed: number[]; ded: number[] } {
  const sum = { short: [0, 0, 0], allowed: [0, 0, 0], ded: [0, 0, 0] }
  const pooled = invoiceShortages(recLines, defaultPct)
  for (const [li, l] of recLines.entries()) {
    const sh = pooled[li]
    const g = 1 + (Number(l.gst_pct) || 0) / 100
    const allowed = Math.max(0, sh.shortage - sh.excessQty)
    const add = (k: 'short' | 'allowed' | 'ded', q: number): void => {
      sum[k][0] += q
      sum[k][1] += q * sh.rate
      sum[k][2] += q * sh.rate * g
    }
    add('short', sh.shortage)
    add('allowed', sh.applies ? allowed : 0)
    add('ded', sh.applies ? sh.excessQty : 0)
  }
  return sum
}

function ShortageTable({ sum, uom }: { sum: { short: number[]; allowed: number[]; ded: number[] }; uom: string }): React.JSX.Element {
  return (
    <div className="overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
      <div className="grid grid-cols-[minmax(0,1fr)_110px_150px_150px] gap-2 border-b border-[#EAF0E9] bg-[#F7FAF6] px-3 py-1.5 text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#7C9188]">
        <span>Shortage</span>
        <span className="text-right">Qty ({uom})</span>
        <span className="text-right">₹ without GST</span>
        <span className="text-right">₹ with GST</span>
      </div>
      {([
        ['Total shortage', sum.short, 'text-[#0A1F17]'],
        ['Allowed', sum.allowed, 'text-[#0B6B45]'],
        ['Deductible', sum.ded, sum.ded[0] > 0.0005 ? 'text-[#B3261E]' : 'text-[#0B6B45]']
      ] as const).map(([k, v, col]) => (
        <div key={k} className="grid grid-cols-[minmax(0,1fr)_110px_150px_150px] gap-2 border-b border-[#EAF0E9] px-3 py-2 text-[12.5px] font-bold tabular-nums last:border-0">
          <span className={col}>{k}</span>
          <span className="text-right">{formatNum(v[0])}</span>
          <span className="text-right">{formatINR(v[1])}</span>
          <span className={cn('text-right', col)}>{formatINR(v[2])}</span>
        </div>
      ))}
    </div>
  )
}

function dayAfter(date: unknown): string | undefined {
  const v = String(date || '').slice(0, 10)
  if (!v) return undefined
  const d = new Date(`${v}T00:00:00`)
  d.setDate(d.getDate() + 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const rateExpired = (b: Row): boolean => !!b.rate_expiry_date && String(b.rate_expiry_date) < todayISO()

// Dispatch lifecycle: a sale is a pending commitment until the tanker is
// loaded, then tracked in transit and finally unloaded at the customer. Any
// dispatched stage means the finished stock has left the factory.
const DISPATCH_STAGES = [
  { value: 'pending', label: 'Pending', badge: 'warning' as const },
  { value: 'loaded', label: 'Loaded', badge: 'default' as const },
  { value: 'transit', label: 'In transit', badge: 'default' as const },
  { value: 'unloaded', label: 'Unloaded', badge: 'success' as const }
]
function stageInfo(row: Row): (typeof DISPATCH_STAGES)[number] {
  const s = String(row.dispatch_stage || (row.status === 'done' ? 'unloaded' : 'pending'))
  return DISPATCH_STAGES.find((x) => x.value === s) || DISPATCH_STAGES[0]
}

// Sale-bargain type classification (mirrors the purchase-bargain type tabs).
// The five below are the codes already stored on existing bargains, so they stay
// as the base list whatever the master says; the Category master decides which
// of them are OFFERED, and can add its own on top.
const SALE_CATS_BASE: { v: string; label: string }[] = [
  { v: 'FINISHED_OIL', label: 'Finished Oil' },
  { v: 'FATTY', label: 'Fatty' },
  { v: 'SCRAP', label: 'Scrap' },
  { v: 'SPENT_EARTH', label: 'Spent Earth' },
  { v: 'MISC', label: 'Misc' }
]
// A category's master NAME does not always spell its stored code: MISC is
// filed as MISCELLANEOUS. Normalising both ends lets the master switch the
// right option off without renaming anything.
const catKey = (v: unknown): string =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/^MISCELLANEOUS$/, 'MISC')
// Products default to a category the master spells OIL, while the sales side's
// built-in list calls the same thing FINISHED_OIL. They are one category — a
// refined oil is filed under one name in the product register and offered under
// the other on a bargain — so anything matching a product to a sale category
// has to fold them together or the Finished Oil bargains find no products.
const catAlias = (v: unknown): string => {
  const k = catKey(v)
  return k === 'OIL' ? 'FINISHED_OIL' : k
}
const saleCatLabel = (v: unknown): string => {
  const hit = SALE_CATS_BASE.find((c) => c.v === String(v))
  if (hit) return hit.label
  const raw = String(v ?? '').trim()
  if (!raw) return 'Finished Oil'
  // A master-added category: title-case its own name back out of the code.
  return raw
    .split('_')
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(' ')
}

// The sale categories to OFFER: the master's active sales-side rows, plus
// whatever is already stored on a record so an old bargain never becomes
// unreadable. `rows` is the Category master.
// `always` holds the categories of products flagged "Used for both" on the
// Products page. A purchase-only category — OIL, HUSK — is offered here when a
// product inside it is flagged, or the flag could not survive the cascade.
function saleCatsFrom(rows: Row[], stored: unknown[], always: unknown[] = []): { v: string; label: string }[] {
  const forced = new Set(always.map((x) => catAlias(x)).filter(Boolean))
  const live = new Set<string>()
  let sawMaster = false
  for (const r of rows) {
    const side = String(r.applies_to || 'both').toLowerCase()
    const key = catKey(r.name)
    if (side !== 'both' && side !== 'sales' && !forced.has(catAlias(key))) continue
    sawMaster = true
    if (Number(r.active) === 0) continue
    live.add(key)
  }
  // No master rows for this side at all (first run, or it failed to load) —
  // fall back to the built-in list rather than emptying the dropdown.
  const out = SALE_CATS_BASE.filter((c) => !sawMaster || live.has(c.v))
  const have = new Set(out.map((c) => c.v))
  for (const extra of [...live, ...stored.map((x) => catKey(x))]) {
    if (extra && !have.has(extra)) {
      have.add(extra)
      out.push({ v: extra, label: saleCatLabel(extra) })
    }
  }
  return out
}

// First day of the current month, YYYY-MM-DD.
function monthStartISO(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

// SUM() over many dispatch/adjustment rows can carry floating-point residue
// past a real zero (e.g. 0.00002) — round every register figure to 3 decimals
// so `inRegister`'s zero-balance check actually lands on exact zero, same fix
// already applied to adjustSalesBargainQty's balance_qty rounding.
function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

// Period register figures for a bargain, relative to [from,to].
// opening (b/f) + addition (created in period) + adjusted (manual add/remove
// in period) − dispatch (in period) = closing. `futureAdjusted` is any
// adjustment dated after `to` — excluded from the period math (it hasn't
// happened yet as of `to`) but surfaced separately so it isn't just dropped.
function bargainRegister(r: Row, from: string, to: string): { opening: number; addition: number; adjusted: number; dispatch: number; ret: number; closing: number; futureAdjusted: number } {
  const qty = Number(r.qty) || 0
  const before = Number(r.disp_before) || 0
  const inP = Number(r.disp_period) || 0
  const adjBefore = Number(r.adj_before) || 0
  const adjIn = Number(r.adj_in) || 0
  const adjAfter = Number(r.adj_after) || 0
  // Goods that came back on a customer credit note. Dated by the note, so a
  // return sits in the month it was raised — and the opening balance carries
  // whatever came back before the period, the same way dispatches do.
  const retBefore = Number(r.ret_before) || 0
  const retIn = Number(r.ret_in) || 0
  const bdate = String(r.bargain_date || '').slice(0, 10)
  const createdInRange = bdate >= from && bdate <= to
  const createdBefore = bdate < from
  // Original booked qty minus every dated top-up (top-ups get their own
  // Adjusted figure in the month they were made, not folded into Opening or
  // blended into Addition).
  const baseQty = qty - adjBefore - adjIn - adjAfter
  const opening = round3(createdBefore ? Math.max(0, baseQty + adjBefore - before + retBefore) : 0)
  const addition = round3(createdInRange ? baseQty : 0)
  const adjusted = round3(adjIn)
  const dispatch = round3(inP)
  const ret = round3(retIn)
  const closing = round3(opening + addition + adjusted - dispatch + ret)
  return { opening, addition, adjusted, dispatch, ret, closing, futureAdjusted: round3(adjAfter) }
}

// A titled card of form fields in the bargain drawer. Two columns, because
// every field in it is short — a full-width column of 46px boxes reads as a
// much longer form than it is. Anything that needs the width says so with
// col-span-2 on its own wrapper.
function BargainSection({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div>
      <div className="mb-2.5 text-[10px] font-extrabold uppercase tracking-[.14em] text-[#7C9188]">{title}</div>
      {/* Squared to the theme. Every control in the app stands 40px tall in a
          4px-radius box on a #C3D2C6 edge; these were inheriting the component
          default — a 6px radius on the muted border — so the one dialog on the
          page looked softer than the page it opened from. Set on the group
          rather than on each field, so a field added later cannot miss it. */}
      <div className="grid grid-cols-2 gap-3.5 rounded-[4px] border border-[#D6E2D6] bg-white p-4 [&_[data-slot=date-picker]]:!h-10 [&_[data-slot=date-picker]]:!rounded-[4px] [&_[data-slot=date-picker]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:!bg-white [&_[data-slot=select-trigger]]:!h-10 [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:!bg-white [&_input]:!h-10 [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:!bg-white [&_textarea]:!rounded-[4px] [&_textarea]:!border-[#C3D2C6] [&_label]:!text-[11.5px] [&_label]:!font-extrabold [&_label]:!text-[#33473E]">
        {children}
      </div>
    </div>
  )
}

// Column-group tints for the sales-bargain register on the website. Opening /
// Addition / Adjusted are one thought (what was contracted) and Dispatch /
// Return are another (what moved), so each set gets a faint ground and hairline
// edges. Twelve identically-painted columns make the eye count across to work
// out which figure belongs to which idea.
const SB_G = '!bg-[#FBFDFA]'
const SB_GL = '!bg-[#FBFDFA] !border-l !border-l-[#EAF0E9]'
const SB_GR = '!bg-[#FBFDFA] !border-r !border-r-[#EAF0E9]'
// The register has two jobs and they want opposite things. Collapsed it is a
// summary of eight customers and has to fit a 13" screen, so the columns are
// pinned and anything longer than its column is cut. Expanded the reader is
// looking at one bargain and its number is the thing they came for — a number
// ending in "..." is no use — so the widths come off the content instead and
// the table slides sideways if it needs to.
const SB_FIT = '!table-fixed [&_td]:!truncate'
const SB_CELLS =
  '!min-w-[1074px] [&_td]:!whitespace-nowrap [&_td]:!px-2 [&_th]:!whitespace-nowrap [&_th]:!px-2'

const SB_BAL = '!bg-[#EFF5EC]'
const SB_HG = '!bg-white/[0.04]'
const SB_HGL = '!bg-white/[0.04] !border-l !border-l-[#C7F03F]/20'
const SB_HGR = '!bg-white/[0.04] !border-r !border-r-[#C7F03F]/20'

// How far a contract has been drawn down, for the bar under the Balance cell.
// Amber from 95%: a contract that is nearly drawn is the one worth spotting
// before someone promises the rest of it to a customer.
function sbBar(opening: number, addition: number, adjusted: number, dispatch: number, ret: number): { pct: number; color: string } {
  const contracted = opening + addition + adjusted
  const net = dispatch - ret
  const pct = contracted > 0 ? Math.min(100, Math.max(0, (net / contracted) * 100)) : 0
  return { pct, color: pct >= 95 ? '#C2700A' : pct > 0 ? '#12855A' : '#DCE7DB' }
}

// Whether a bargain belongs in the register for [from,to]: created on/before the
// period, and either still open at period end OR finished within the period.
// A bargain shows in the register when it still has an open balance, or when
const SALES_SHOW_SETTLED_KEY = 'salesBargains.showSettled'

// `showZero` is on — in which case the settled ones come too, regardless of
// which period is selected.
function inRegister(r: Row, from: string, to: string, showZero = false): boolean {
  const bdate = String(r.bargain_date || '').slice(0, 10)
  if (bdate > to) return false
  const reg = bargainRegister(r, from, to)
  if (reg.closing > 1e-6) return true
  // Settled. Shown whenever the switch is on, whatever the period.
  //
  // This used to require the bargain to have been created, finished, or had
  // activity inside [from, to] — which reads sensibly and behaves terribly.
  // Turn the switch on with a month selected and nothing happens: the settled
  // bargains were all finished in some earlier month, so none of them
  // qualified, and the control looked broken. The only way to see them was to
  // widen the range, which is not what "Show settled" says it does.
  //
  // The period still governs what the COLUMNS say — the figures come from
  // bargainRegister(from, to) either way — and a bargain dated after the
  // period end is still out, above. This decides membership only.
  return showZero
}

// ---------------- Sales tab ----------------

function SalesTab({
  focusId,
  onFocusHandled,
  onRegister,
  onBack,
  backLabel,
  onOpenOrder,
  onOpenVoucher
}: {
  focusId?: number | null
  onFocusHandled?: () => void
  onRegister?: (a: { open: () => void; canAdd: boolean; formOpen: boolean }) => void
  onBack?: () => void
  backLabel?: string
  onOpenOrder?: (orderId: number, companyId?: number) => void
  onOpenVoucher?: (entryId: number, companyId?: number) => void
}): React.JSX.Element {
  // How far back this user may date a new entry. The save is refused either
  // way; greying the days out just stops the form offering one it will reject.
  const minDate = useEntryWindow('sales')
  const [rows, setRows] = useState<Row[]>([])
  const [products, setProducts] = useState<Row[]>([])
  // CATEGORY FIRST, THEN THE PRODUCT. Each item picks a category and its
  // product list narrows to it. The categories offered are only the ones a
  // sellable product actually sits in — built-in order first — so none opens
  // empty and no product is ever hidden behind a switched-off master row.
  const prodCatOf = (p: Row | undefined): string => (p ? catAlias(p.material_type || 'OIL') : '')
  const itemCats = useMemo(() => {
    const have = new Set(products.map((p) => prodCatOf(p)))
    const out = SALE_CATS_BASE.filter((c) => have.has(c.v))
    for (const v of have) if (!out.some((c) => c.v === v)) out.push({ v, label: saleCatLabel(v) })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products])
  // An item's category: the one picked, else its product's, else the only one.
  const itemCatOf = (it: Row): string =>
    String(it.product_cat || '') ||
    prodCatOf(products.find((p) => String(p.id) === String(it.product_id))) ||
    (itemCats.length === 1 ? itemCats[0].v : '')
  const [bargains, setBargains] = useState<Row[]>([])
  const [customers, setCustomers] = useState<Row[]>([])
  // Suppliers a sale can be billed back to as a purchase return.
  const [returnSuppliers, setReturnSuppliers] = useState<Row[]>([])
  // Purchase bargains, for a purchase return's "Against purchase bargain".
  const [returnBargains, setReturnBargains] = useState<Row[]>([])
  const [packagings, setPackagings] = useState<Row[]>([])
  const [transporters, setTransporters] = useState<Row[]>([])
  const [stock, setStock] = useState<Record<number, Row>>({})
  // The mill-wide shortage tolerance, the last fallback for a delivered sale
  // that names no allowance of its own. Same setting the purchase side reads,
  // so a tanker is judged by one rule whichever way it is travelling.
  const [defaultShortagePct, setDefaultShortagePct] = useState('0.2')
  const [loading, setLoading] = useState(true)

  // The invoice form is a full-screen page (room for many line items + freight/GST).
  const [formPage, setFormPage] = useState(false)
  const [editingGroup, setEditingGroup] = useState<string | null>(null)
  const [shortPop, setShortPop] = useState(false)
  // Esc closes the Shortage window only — never the invoice behind it.
  useEffect(() => {
    if (!shortPop) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      setShortPop(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shortPop])
  const [header, setHeader] = useState<Row>({})
  const [items, setItems] = useState<Row[]>([])
  const [saving, setSaving] = useState(false)
  const [randomizingSalesInvoice, setRandomizingSalesInvoice] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // Which invoice-form line items are unfolded (website form only). Absent =
  // open, so a freshly added item shows its fields without a click.
  const [openItems, setOpenItems] = useState<Record<number, boolean>>({})
  // Has anything been typed since the form opened? Drives the "Unsaved
  // changes" chip in the form's own header — set by the field setters, and
  // cleared whenever a form is opened or a save lands.
  const [dirty, setDirty] = useState(false)
  // Esc leaves the invoice form like its Back button (twice when something was typed).
  useFormPageEscape(formPage, dirty, () => (onBack ? onBack() : setFormPage(false)), saving)
  const [search, setSearch] = useState('')
  // The desk opens with no lower bound: a load that went out last month and is
  // still not unloaded has to be on the list, not behind a date change.
  // Opened from the dashboard's "Yesterday dispatch" tile: that day, and only
  // what it counts — invoices that left and moved stock (see dispatchedOn).
  const [openIntent] = useState(() => takePageIntent('sales'))
  const [dispatchedOn, setDispatchedOn] = useState<string | null>(
    openIntent?.kind === 'dispatched' ? String(openIntent.date) : null
  )
  // Opened from the dashboard's "Production till date" card: exactly the sales
  // behind the line clicked (its categories, inter-company / purchase return /
  // the rest, Fatty Acid in or out), over the card's dates.
  const [prodScope, setProdScope] = useState<Row | null>(openIntent?.kind === 'production' ? openIntent : null)
  const skipGlobalOnce = useRef(!!dispatchedOn || !!prodScope)
  const [dateFrom, setDateFrom] = useState(dispatchedOn || (prodScope ? String(prodScope.from) : '') || (UNLOAD_DESK() || TDS_DESK() ? '' : monthStartISO()))
  const [dateTo, setDateTo] = useState(dispatchedOn || (prodScope ? String(prodScope.to) : '') || todayISO())
  // Empty = every product type.
  const [productType, setProductType] = useState<string[]>([])
  // Rejected invoices: shown with the rest, hidden, or only those.
  const [rejView, setRejView] = useState<'show' | 'hide' | 'only'>('show')
  // Purchase returns (billed to a supplier): shown with the rest → hidden → only those.
  const [retView, setRetView] = useState<'show' | 'hide' | 'only'>('show')
  // Which numbers the invoice series has skipped. A number nobody used is a
  // number somebody has to account for — a cancelled bill, a spoiled form, or
  // one written and never keyed — so it is worth being able to ask.
  // The prefix this company's invoices carry, read from the series it already
  // uses. Handed to the field so it cannot be mistyped — the "KRFL./490" that
  // read as a missing bill was a stray full stop, and no amount of care stops
  // that happening again while the prefix is typed by hand.
  const [series, setSeries] = useState<Row | null>(null)
  useEffect(() => {
    window.api.sales
      .series()
      .then(setSeries)
      .catch(() => {})
  }, [rows.length])

  const [gapsOpen, setGapsOpen] = useState(false)
  const [gaps, setGaps] = useState<Row | null>(null)
  const [gapsBusy, setGapsBusy] = useState(false)

  // Book the missing number: close the report and open a fresh invoice with the
  // number already in it. No navigation involved — this report lives on the
  // Sales page, so the form it wants is the one right behind it.
  function bookGap(prefix: string, num: number): void {
    setGapsOpen(false)
    setEditingGroup(null)
    setHeader({ ...blankHeader(), invoice_no: `${prefix}/${num}` })
    setItems([blankItem()])
    setDirty(false)
    setFormPage(true)
  }

  // Void the number instead. A spoiled form or a cancelled bill is a complete
  // answer to a gap, and recording it is what stops the report growing a tail of
  // questions nobody can close.
  // kind 'trading': the number went on a trading sale (a note is optional).
  const [voidTarget, setVoidTarget] = useState<{ prefix: string; number: number; kind?: 'trading' } | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidBusy, setVoidBusy] = useState(false)

  async function confirmVoid(): Promise<void> {
    if (!voidTarget) return
    setVoidBusy(true)
    try {
      await window.api.sales.cancelInvoiceNo({ ...voidTarget, reason: voidReason })
      toast.success(`${voidTarget.prefix}/${voidTarget.number} recorded as ${voidTarget.kind === 'trading' ? 'a trading sale' : 'cancelled'}`)
      setVoidTarget(null)
      setVoidReason('')
      await loadGaps()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setVoidBusy(false)
    }
  }

  async function undoVoid(prefix: string, num: number): Promise<void> {
    try {
      await window.api.sales.uncancelInvoiceNo({ prefix, number: num })
      toast.success(`${prefix}/${num} back in the missing list`)
      await loadGaps()
    } catch (e) {
      toast.error(errText(e))
    }
  }

  async function loadGaps(): Promise<void> {
    setGapsBusy(true)
    try {
      setGaps(await window.api.sales.invoiceGaps(undefined, dateFrom || undefined, dateTo || undefined))
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setGapsBusy(false)
    }
  }
  // Alt+F2 broadcasts a period from anywhere.
  const globalRange = useGlobalDateRange()
  useEffect(() => {
    // Opened on the dashboard's day: that day stands, not the period.
    if (skipGlobalOnce.current) {
      skipGlobalOnce.current = false
      return
    }
    if (globalRangeAppliesTo(globalRange, 'sales')) { setDateFrom(globalRange.from); setDateTo(globalRange.to) }
  }, [globalRange.version]) // eslint-disable-line react-hooks/exhaustive-deps

  // The customer's TDS on an invoice, posted as its own Journal (SaleTdsDialog).
  // Keyed company|invoice key, as the server stores it.
  const [tdsAsk, setTdsAsk] = useState<{ id: number; afterSave: boolean } | null>(null)
  const [tdsByInv, setTdsByInv] = useState<Record<string, Row>>({})
  // THE TRANSFER BEHIND AN OUTSIDE SALE (SupplyTransferDialog): both ends,
  // keyed company|invoice key — the outside sale (its transfer) and the
  // transfer (the sale it fed).
  const [supplyAsk, setSupplyAsk] = useState<number | null>(null)
  const [supplyByInv, setSupplyByInv] = useState<Record<string, Row>>({})
  const loadTds = useCallback(async () => {
    try {
      const m: Record<string, Row> = {}
      for (const t of await window.api.sales.tdsMap()) m[`${t.company_id}|${t.invoice_key}`] = t
      setTdsByInv(m)
    } catch {
      /* the chip is a hint only */
    }
    try {
      const m: Record<string, Row> = {}
      for (const l of await window.api.sales.supplyLinks()) {
        m[`${l.sale_company_id}|${l.sale_key}`] = { side: 'sale', ...l }
        m[`${l.supply_company_id}|${l.supply_group}`] = { side: 'supply', ...l }
      }
      setSupplyByInv(m)
    } catch {
      /* the chip is a hint only */
    }
  }, [])
  const supplyOf = (first: Row): Row | undefined =>
    supplyByInv[`${first.company_id}|${String(first.invoice_group || first.invoice_no || `sale-${first.id}`)}`]
  // The credit notes linked to an invoice's tanker shortage (ShortageNoteDialog),
  // keyed company|invoice key.
  const [shortNotes, setShortNotes] = useState<Record<string, Row[]>>({})
  const [shortAsk, setShortAsk] = useState<ShortageAsk | null>(null)
  // The shortage question for one invoice: what is due beyond tolerance on its
  // LOOSE lines, and what a credit note for it needs (ShortageNoteDialog).
  // `received` overrides the stored figures — the unload dialog asks before the
  // list has reloaded.
  // THE CUSTOMER HAS NO TOLERANCE: whatever did not arrive is credited, all
  // of it. The tolerance is the transporter's — their debit note counts only
  // the shortage beyond it (sales.ts postSaleShortageDebit).
  const shortageAskFor = (inv: { first: Row; lines: Row[] }, received?: Record<string, number | null>, date?: string): ShortageAsk | null => {
    const parts = inv.lines
      .filter((l) => String(l.sale_type || 'LOOSE').toUpperCase() !== 'PACKED')
      .map((l) => ({ l, sh: saleShortage(received ? { ...l, received_qty: received[String(l.id)] ?? l.received_qty } : l, defaultShortagePct) }))
      .filter((x) => x.sh.applies && x.sh.shortage > 0.0000005)
    const due = Math.round(parts.reduce((t, x) => t + x.sh.shortage * x.sh.rate, 0) * 100) / 100
    if (!(due > 0)) return null
    // The same customer's other invoices (same book) with a shortage and no credit note linked yet.
    const dueOf = (o: { first: Row; lines: Row[] }): number =>
      Math.round(
        o.lines
          .filter((l) => String(l.sale_type || 'LOOSE').toUpperCase() !== 'PACKED')
          .map((l) => saleShortage(l, defaultShortagePct))
          .filter((sh) => sh.applies && sh.shortage > 0.0000005)
          .reduce((t, sh) => t + sh.shortage * sh.rate, 0) * 100
      ) / 100
    const others = (received ? [] : invoices)
      .filter(
        (o) =>
          o.group !== (inv as Row).group &&
          Number(o.first.customer_id) === Number(inv.first.customer_id) &&
          Number(o.first.company_id) === Number(inv.first.company_id) &&
          !o.first.rejected_at &&
          !shortNotesOf(o.first).length
      )
      .map((o) => ({ saleId: Number(o.first.id), invoiceNo: String(o.first.invoice_no || ''), due: dueOf(o), date: String(o.first.sale_date || '').slice(0, 10) }))
      .filter((o) => o.due > 0)
    return {
      others,
      saleId: Number(inv.first.id),
      invoiceNo: String(inv.first.invoice_no || ''),
      customer: String(inv.first.customer_master || inv.first.customer || ''),
      due,
      cn: {
        customerId: Number(inv.first.customer_id) || 0,
        companyId: Number(inv.first.company_id) || 0,
        date: String(date || inv.first.unloaded_date || todayISO()).slice(0, 10),
        gstPct: Number(parts[0].l.gst_pct) || 0,
        detail: parts
          .map((x) => `${String(x.l.product_name || 'Item')} ${formatNum(x.sh.shortage)} ${String(x.l.uom || '')} short @ ${formatNum(x.sh.rate)}`)
          .join('; ')
      }
    }
  }
  const loadShortNotes = useCallback(async () => {
    try {
      const m: Record<string, Row[]> = {}
      for (const t of await window.api.sales.shortageNoteMap()) (m[`${t.company_id}|${t.invoice_key}`] ||= []).push(t)
      setShortNotes(m)
    } catch {
      /* the chip is a hint only */
    }
  }, [])
  const shortNotesOf = (first: Row): Row[] =>
    shortNotes[`${first.company_id}|${String(first.invoice_group || first.invoice_no || `sale-${first.id}`)}`] || []
  const tdsOf = (first: Row): Row | undefined =>
    tdsByInv[`${first.company_id}|${String(first.invoice_group || first.invoice_no || `sale-${first.id}`)}`]

  // ALL COMPANIES (header switch): the sales register lists every company.
  const coCtx = useCompany()
  const allCoIds = coCtx.companies.filter((c) => c.active).map((c) => Number(c.id))
  const allCos = !!coCtx.allCompanies && allCoIds.length > 1 && !UNLOAD_DESK() && !TDS_DESK()
  const allCoKey = allCos ? allCoIds.join(',') : ''
  // Another company's invoice is worked on in its own company: switch, then open.
  const otherCoClick = (e: React.MouseEvent, first: Row): void => {
    if (!allCos || Number(first.company_id) === Number(coCtx.companyId)) return
    e.stopPropagation()
    e.preventDefault()
    coCtx.openInCompany?.('sales', Number(first.id), Number(first.company_id))
  }
  const load = useCallback(async (background = false) => {
    void loadTds()
    void loadShortNotes()
    // Skipped on a live refresh: raising the spinner here is what made the
    // page blink every few seconds. The rows already on screen stay until the
    // new ones arrive. See useLiveRefresh.
    if (!background) setLoading(true)
    // The desk needs the deliveries and nothing else. Sales bargains carry
    // contract rates and the masters are of no use without the invoice form, so
    // they are not even fetched — the thin row set is the whole point.
    if (UNLOAD_DESK() || TDS_DESK()) {
      const [ds, dcfg] = await Promise.all([window.api.sales.list(undefined, undefined, tdsView ? 'tds' : undefined), window.api.settings.all()])
      setRows(ds)
      setDefaultShortagePct(String(dcfg.allowed_shortage_pct ?? '0.2'))
      setLoading(false)
      return
    }
    const [s, pr, sb, st, cu, pk, tr, cfg] = await Promise.all([
      window.api.sales.list(allCoKey ? allCoKey.split(',').map(Number) : undefined),
      window.api.data.list('products'),
      window.api.salesBargains.list(undefined, undefined, undefined, 'sales'),
      window.api.stock.list(),
      window.api.data.list('customers'),
      window.api.data.list('packagings'),
      window.api.data.list('transporters'),
      window.api.settings.all()
    ])
    // Suppliers, for a sale billed back to one as a purchase return.
    window.api.data
      .list('suppliers')
      .then((x) => setReturnSuppliers(x.filter((r) => r.active)))
      .catch(() => setReturnSuppliers([]))
    window.api.bargains
      .list(undefined, undefined, undefined, 'sales')
      .then((x) => setReturnBargains(x))
      .catch(() => setReturnBargains([]))
    setRows(s)
    setDefaultShortagePct(String(cfg.allowed_shortage_pct ?? '0.2'))
    // Finished is what a mill sells — and its WASTE (scrap, gatta, MS scrap…),
    // which is sold off too. `use_both` adds back a product traded rather than
    // made — a raw oil sold on, which the sub-category gate alone would never
    // offer here.
    // A purchase return sends back what was bought — a raw oil too — so the
    // returned products (this one being made, and those on earlier returns)
    // are offered as well.
    const returnedIds = new Set([
      ...(openIntent?.kind === 'purchaseReturn' ? (openIntent.lines as Row[]).map((l) => String(l.product_id)) : []),
      ...s.filter((r) => r.return_supplier_id).map((r) => String(r.product_id))
    ])
    setProducts(
      pr.filter(
        (x) => x.active && (x.category === 'finished' || x.category === 'waste' || Number(x.use_both) === 1 || returnedIds.has(String(x.id)))
      )
    )
    setBargains(sb)
    setCustomers(cu.filter((x) => x.active))
    setPackagings(pk.filter((x) => x.active))
    setTransporters(tr.filter((x) => x.active))
    const sm: Record<number, Row> = {}
    for (const l of st) sm[l.id as number] = l
    setStock(sm)
    setLoading(false)
  }, [loadTds, loadShortNotes, allCoKey])

  useEffect(() => { load() }, [load])
  useLiveRefresh(load)

  // Trading customers are left out — a pass-through deal is booked on the
  // Trading screen, not here. The invoice's own customer always stays listed,
  // so an invoice already raised on one still opens and edits normally.
  // SELLING TO OURSELVES.
  //
  // The other companies on this site are customers like any other — they are
  // in the master with a company_link_id saying which company they stand for,
  // so nothing here needs a second kind of party. Only the company doing the
  // selling is dropped: an invoice to itself is a mis-pick, not a transfer.
  const { companyId: activeCompanyId, companies: allCompanies } = useCompany()

  // A PLACEHOLDER NUMBER FOR A SALE WITH NOTHING OF ITS OWN TO FILE UNDER.
  //
  // The usual case is the series above deciding it — a customer's invoice
  // number is ours to give. This is for the exception: a return, an
  // adjustment, an inter-company entry, anything that needs SOME number and
  // not the next one in a customer-facing sequence. The server draws a
  // genuine seven digits and checks it against every other sale already
  // booked for this company, so it can never collide with a real invoice.
  async function randomizeSalesInvoiceNo(): Promise<void> {
    setRandomizingSalesInvoice(true)
    try {
      const no = await window.api.sales.randomInvoiceNo(activeCompanyId || undefined)
      // OUT OF THE SERIES, ON PURPOSE. The random placeholder is stored as a
      // bare number and NEVER carries the KRFL/ · KRFIN/ prefix — it stands
      // apart from the customer-facing series so it can never collide with, or
      // stretch, the real run. The field detects an out-of-series value and
      // drops its prefix chrome, so the box shows exactly what is stored.
      setHeaderField('invoice_no', no)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRandomizingSalesInvoice(false)
    }
  }
  const companyOfCustomer = useCallback(
    (id: unknown): number => {
      const c = customers.find((x) => String(x.id) === String(id ?? ''))
      return Number(c?.company_link_id) || 0
    },
    [customers]
  )
  // The inter-company desk is offered our own companies and nobody else. Not
  // a courtesy: picking an outside customer is refused on the server, and a
  // dropdown that offers a choice the save will reject is a worse screen than
  // one that never offered it. The invoice's own customer is NOT carried
  // through here the way it is for everybody else — on this desk every
  // invoice it can open is already a transfer, so there is nothing to carry.
  const intercoDesk = INTERCO_DESK()
  const invoiceCustomers = useMemo(
    () =>
      customers.filter((c) => {
        const link = Number(c.company_link_id) || 0
        if (intercoDesk) return link > 0 && link !== Number(activeCompanyId)
        if (link) return link !== Number(activeCompanyId) || String(c.id) === String(header.customer_id || '')
        return isManufacturingParty(c) || String(c.id) === String(header.customer_id || '')
      }),
    [customers, header.customer_id, activeCompanyId, intercoDesk]
  )
  // Is the invoice on screen an inter-company one, and to whom.
  const interCompany = useMemo(() => {
    const link = companyOfCustomer(header.customer_id)
    return link && link !== Number(activeCompanyId) ? link : 0
  }, [companyOfCustomer, header.customer_id, activeCompanyId])
  const interCompanyName = useMemo(
    () => String(allCompanies.find((c) => Number(c.id) === interCompany)?.name || 'the other company'),
    [allCompanies, interCompany]
  )

  // Who did what to one invoice. An invoice is a GROUP of line rows, so its
  // history is keyed by the group string rather than a row id. Events written
  // before that key existed carry only their summary line, so those are matched
  // on it as a fallback -- which is why an older invoice still shows who raised
  // it even though nothing pointed at it at the time.
  const hist = useHistoryDialog()
  const openHistory = (inv: { first: Row; lines: Row[] }): void => {
    const first = inv.first
    hist.open({
      entity: 'Sale',
      key: String(first.invoice_group || `LEGACY-${first.id}`),
      detail: first.invoice_no ? `Inv ${first.invoice_no}` : null,
      title: String(first.invoice_no || 'this invoice'),
      subtitle: `${first.customer || '—'} · ${formatDate(first.sale_date)} · ${inv.lines.length} line${inv.lines.length === 1 ? '' : 's'}`
    })
  }

  // WHAT THIS INVOICE PUT IN THE LEDGERS.
  // One voucher, and a long one — the customer debited, the sale credited, GST
  // out — plus every receipt put against it, which is
  // posted somewhere else entirely and is the half nobody could find.
  // ONLY FOR SOMEBODY WHO IS ALLOWED IN THE BOOKS.
  // The panel is a window on the ledgers, so it answers to the Accounting
  // grant and not to this page's — otherwise a purchase clerk with no reason
  // to see a bank ledger would reach one through a menu on an invoice. Same
  // convention as the Treasury tabs: no session at all (the desktop app) is
  // not a restriction.
  const canSeeLedgers = useMemo(() => {
    const u = loadUser()
    // The ledgers themselves: the Accounting · Ledgers section (which follows
    // Accounting for anyone not set otherwise).
    return !u || canAccess(u, 'accountsLedgers')
  }, [])
  const [postings, setPostings] = useState<PostingTarget | null>(null)
  const openPostings = (inv: Row): void => {
    const first = (inv.first || inv) as Row
    setPostings({
      entity: 'sale',
      id: Number(first.id),
      kicker: 'Sales invoice',
      title: String(first.invoice_no || 'this invoice'),
      subtitle: `${first.customer || '—'} · ${formatDate(first.sale_date)} · ${formatINR(inv.net ?? first.amount)}`
    })
  }

  // Sales grouped into invoices (line items sharing an invoice_group).
  const unloadOnly = UNLOAD_DESK()
  const tdsOnly = TDS_DESK()
  // Columns rendered + the Actions column, for the empty/loading colSpan.
  const colCount = unloadOnly ? 4 : tdsOnly ? 5 : 8
  const invoices = useMemo(() => {
    const m = new Map<string, Row[]>()
    // The unloading desk is FOR-only, and only what is still out. The main
    // process already hands back nothing else (listSalesForUnloadDesk), but the
    // page decides its own layout from the cached grant while the data is
    // scoped by the signed-in session — so if those two ever disagree (a
    // session not yet registered, say) this makes sure an Ex sale or an
    // already-unloaded one still cannot appear on the desk.
    const deskRows = !unloadOnly
      ? rows
      : rows.filter(
          (r) =>
            String(r.freight_term || 'FREIGHT_ON_GOODS') === 'DLD' &&
            // Unloaded ones only while a credit note is still to be linked.
            (String(r.dispatch_stage || (r.status === 'done' ? 'unloaded' : 'pending')) !== 'unloaded' || Number(r.cn_pending) === 1) &&
            !r.rejected_at &&
            Number(r.is_trading) !== 1
        )
    for (const r of deskRows) {
      const g = String(r.invoice_group || `LEGACY-${r.id}`)
      if (!m.has(g)) m.set(g, [])
      m.get(g)!.push(r)
    }
    return Array.from(m.entries())
      .map(([group, lines]) => {
        const first = lines[0]
        const amount = lines.reduce((s, r) => s + (Number(r.amount) || 0), 0)
        // Freight moves the invoice total: recovered adds it, deducted takes it
        // off. Same rule the sale voucher's customer leg is posted on.
        const freight = lines.reduce((s, r) => s + (Number(r.transport_amount) || 0), 0)
        const net =
          lines.reduce((s, r) => s + (Number(r.amount) || 0) + (Number(r.gst_amount) || 0) + (Number(r.round_off) || 0), 0) -
          (Number(first.deduct_freight) === 1 ? freight : 0)
        const qty = lines.reduce((s, r) => s + (Number(r.qty) || 0), 0)
        // The same figure split by the unit each line is actually in. A
        // carton is not a tonne, so an invoice carrying both has no single
        // quantity — `qty` stays for the places that want one number, and the
        // register column reads this instead, which is what lets it print the
        // unit beside the figure rather than leaving the reader to assume MT.
        const qtyByUom = new Map<string, number>()
        for (const r of lines) {
          const u = String(r.uom || 'MT').toUpperCase()
          qtyByUom.set(u, (qtyByUom.get(u) || 0) + (Number(r.qty) || 0))
        }
        return { group, lines, first, amount, net, qty, qtyByUom }
      })
      .sort((a, b) => Number(b.first.id) - Number(a.first.id))
  }, [rows, unloadOnly])

  // Invoice list filtered by the sale date range and a free-text search over
  // invoice no, customer and product names.
  // Product types present across the dispatched lines, for the filter beside the
  // date range. An invoice matches when any of its lines is of that type.
  const productTypes = useMemo(
    () =>
      Array.from(
        new Set(
          invoices.flatMap((inv) => inv.lines.map((r) => String(r.product_category || '')).filter(Boolean))
        )
      ).sort(),
    [invoices]
  )
  // Rejected invoices (the customer refused the consignment) stay right in
  // the main list — they're still sales, just flagged with a badge. Narrowing
  // by dispatch state is done from the "Dispatch" column's own header filter,
  // which lists exactly the states the column actually shows (including
  // "Done" and "Cancelled") — so there's no separate Status dropdown.
  // Excel-style per-column filters on the invoice register. Empty = that
  // column isn't filtering. Keyed by column so one state object covers them all.
  const [invCols, setInvCols] = useState<Record<string, string[]>>({})

  // Everything the date/type/status/search rules allow — the pool the column
  // filters then narrow, and the pool their dropdowns are built from.
  const invBaseRows = useMemo(() => {
    const f = dateFrom || '0000-01-01'
    const t = dateTo || '9999-12-31'
    const q = search.trim().toLowerCase()
    return invoices.filter((inv) => {
      // Trading is a pass-through deal booked and tracked on its own page — it
      // never touches this customer's regular sales relationship, so it does
      // not belong in this register. Same rule the Purchases register uses.
      if (Number(inv.first.is_trading) === 1) return false
      const d = String(inv.first.sale_date || '').slice(0, 10)
      if (d < f || d > t) return false
      // The dashboard's dispatch rule: a line that has left (done) and moves
      // stock, on that day — so the list is exactly the tile's count.
      if (
        dispatchedOn &&
        !inv.lines.some(
          (r) =>
            String(r.status) === 'done' &&
            Number(r.affects_stock ?? 1) !== 0 &&
            String(r.sale_date || '').slice(0, 10) === dispatchedOn
        )
      ) {
        return false
      }
      if (productType.length && !inv.lines.some((r) => productType.includes(String(r.product_category || '')))) {
        return false
      }
      if (rejView !== 'show' && (rejView === 'only') !== !!inv.first.rejected_at) return false
      if (retView !== 'show' && (retView === 'only') !== !!inv.first.return_supplier_id) return false
      // The dashboard's production rule, line by line (same as the card's sum).
      if (prodScope) {
        const cats = (prodScope.cats as string[]) || []
        const fits = inv.lines.some((r) => {
          if (r.rejected_at || Number(r.affects_stock ?? 1) === 0) return false
          if (String(r.uom || 'MT').toUpperCase() !== 'MT') return false
          if (!cats.includes(String(r.product_stage || ''))) return false
          const fatty = /FATTY ACID/i.test(String(r.product_name || ''))
          if (prodScope.fatty === 'only' ? !fatty : fatty) return false
          const kind = r.return_supplier_id ? 'return' : Number(r.is_interco) === 1 ? 'interco' : 'out'
          return !prodScope.scope || prodScope.scope === kind
        })
        if (!fits) return false
      }
      if (!q) return true
      const hay = [
        inv.first.invoice_no,
        inv.first.customer,
        ...inv.lines.map((r) => r.product_name),
        // "rejected" and the reason find a rejected invoice.
        ...(inv.first.rejected_at ? ['rejected', inv.first.rejected_reason] : []),
        ...(inv.first.return_supplier_id ? ['purchase return'] : []),
        // A quantity typed finds it: each line's, and the invoice's total.
        ...inv.lines.map((r) => String(Number(r.qty) || 0)),
        String(Math.round(inv.lines.reduce((t, r) => t + (Number(r.qty) || 0), 0) * 1000) / 1000)
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [invoices, dateFrom, dateTo, search, productType, dispatchedOn, prodScope, rejView, retView])

  // The invoice-register columns that carry a header filter, and how each one
  // reads its value off a grouped invoice. Money/qty format the same way the
  // cell does, so the dropdown lists exactly what's on screen.

  const INV_COLUMNS: { key: string; label: string; of: (inv: Row) => string }[] = useMemo(() => {
    const all: { key: string; label: string; of: (inv: Row) => string }[] = [
      { key: 'invoice_no', label: 'Date / Invoice', of: (inv) => String(inv.first.invoice_no || '') },
      { key: 'customer', label: 'Customer', of: (inv) => String(inv.first.customer || '') },
      {
        key: 'items',
        label: 'Items',
        of: (inv) =>
          Array.from(new Set((inv.lines as Row[]).map((r) => String(r.product_name || '')).filter(Boolean)))
            .sort()
            .join(', ')
      },
      {
        key: 'qty',
        label: 'Qty',
        // What this column FILTERS on is the unit, not the quantity. A funnel
        // offering 149 distinct quantities is a list nobody can use — one
        // offering MT / PCS / KG answers the question actually asked of a
        // mixed register: show me only the tonnage, or only the piece counts.
        // The cell still prints the figures; this is the filter key alone.
        of: (inv) =>
          [...(inv.qtyByUom as Map<string, number>).keys()].sort().join(' · ') || 'MT'
      },
      { key: 'net', label: 'Invoice total', of: (inv) => formatINR(inv.net) },
      {
        // Filters on the TERM (the dropdown then lists exactly FOR and Ex)
        // while the cell also shows what the freight came to, so the column
        // answers both "which ones do we carry?" and "how much?".
        key: 'freight',
        label: 'Freight',
        of: (inv) => (String(inv.first.freight_term || 'FREIGHT_ON_GOODS') === 'DLD' ? 'FOR' : 'Ex')
      },
      {
        key: 'dispatch',
        label: 'Dispatch',
        // Must match exactly what the Dispatch cell RENDERS, or the dropdown
        // offers values the column never shows. An ex-term invoice (customer
        // lifts, so there is no dispatch to track) displays "Done" rather than
        // a stage — filtering on its underlying stage instead was hiding rows
        // that visibly said Done.
        of: (inv) => {
          // Must read the same as the cell — see the note there.
          if (inv.first.rejected_at) return 'Rejected'
          if (String(inv.first.freight_term || 'FREIGHT_ON_GOODS') !== 'DLD') return 'Done'
          return String(stageInfo(inv.first).label || '')
        }
      }
    ]
    // The desk gets Date/Invoice, Customer, Item and Dispatch status — nothing
    // else. Qty, invoice value and the freight term are not its business.
    // The TDS desk: Date/Invoice, Customer, Items and the taxable value the TDS
    // is worked on — the server sends no GST, freight or round off, so the
    // invoice-total column reads the taxable value and is named for it.
    if (tdsOnly) return all.filter((c) => ['invoice_no', 'customer', 'items', 'net'].includes(c.key)).map((c) => (c.key === 'net' ? { ...c, label: 'Taxable' } : c))
    return all.filter((c) => !unloadOnly || ['invoice_no', 'customer', 'items', 'dispatch'].includes(c.key))
  }, [unloadOnly, tdsOnly])

  // Rows that pass every filter EXCEPT this column's own — so each dropdown
  // lists the values still reachable given the other filters, the way Excel
  // narrows its lists, instead of always offering the whole table.
  function invColOptions(key: string): { value: string; label: string; count: number }[] {
    const col = INV_COLUMNS.find((c) => c.key === key)
    if (!col) return []
    // Counted, not just collected — the filter panel shows how many rows sit
    // behind each value, and this walk already visits every one of them.
    const seen = new Map<string, number>()
    for (const inv of invBaseRows) {
      let ok = true
      for (const other of INV_COLUMNS) {
        if (other.key === key) continue
        const sel = invCols[other.key]
        if (sel?.length && !sel.includes(other.of(inv))) { ok = false; break }
      }
      if (ok) {
        const v = col.of(inv)
        seen.set(v, (seen.get(v) || 0) + 1)
      }
    }
    return Array.from(seen.keys())
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((v) => ({ value: v, label: v || '(blank)', count: seen.get(v) || 0 }))
  }

  const filteredInvoices = useMemo(
    () =>
      invBaseRows.filter((inv) =>
        INV_COLUMNS.every((c) => {
          const sel = invCols[c.key]
          return !sel?.length || sel.includes(c.of(inv))
        })
      ),
    [invBaseRows, invCols, INV_COLUMNS]
  )

  // Ten invoices to a page. The register runs to a hundred and more in a
  // period, and every row can expand into a panel — a single scroll of that
  // length is unusable, and it makes the browser lay out work nobody is
  // looking at.
  //
  // The TOTALS above the table stay whole-period on purpose: they answer "what
  // did we sell", which a page of ten cannot.
  const INV_PAGE = 10
  const [invPage, setInvPage] = useState(1)
  const invPageCount = Math.max(1, Math.ceil(filteredInvoices.length / INV_PAGE))
  // Any change to what is being listed puts the reader back on page one —
  // otherwise a filter that leaves three invoices shows an empty page four.
  useEffect(() => {
    setInvPage(1)
  }, [invBaseRows, invCols])
  // What a column is WORTH for sorting, which is not always what it FILTERS
  // on. Qty filters on the unit — a funnel of 149 distinct quantities is
  // useless — but sorting by unit is not what a click on Qty means. Money
  // sorts as money, not as "₹1,00,000" against "₹9,000". And the first column
  // leads with the date, so that is what it orders by.
  const invSortRead = useCallback(
    (inv: Row, key: string): unknown => {
      if (key === 'invoice_no') return String(inv.first?.sale_date || '')
      if (key === 'net') return Number(inv.net) || 0
      if (key === 'qty') {
        let total = 0
        for (const v of (inv.qtyByUom as Map<string, number>).values()) total += Number(v) || 0
        return total
      }
      const col = INV_COLUMNS.find((c) => c.key === key)
      return col ? col.of(inv) : ''
    },
    [INV_COLUMNS]
  )
  const invSort = useTableSort(filteredInvoices, invSortRead)
  const pagedInvoices = useMemo(() => {
    const start = (Math.min(invPage, invPageCount) - 1) * INV_PAGE
    return invSort.sorted.slice(start, start + INV_PAGE)
  }, [invSort.sorted, invPage, invPageCount])
  // Tagged by INVOICE, not by line: an invoice of four products is one
  // document and "Disputed" belongs to the document. invoice_group is what
  // identifies it, which is why a tag's ref is text rather than a row id.
  const invTags = useTagMap('sale', pagedInvoices.map((x) => String(x.group)))

  function blankHeader(): Row {
    return {
      sale_date: todayISO(),
      invoice_no: '',
      customer: '',
      customer_id: '',
      is_return: false,
      return_supplier_id: '',
      return_bargain_id: '',
      freight_term: 'FREIGHT_ON_GOODS',
      transporter_id: '',
      transport_rate: '',
      allowed_shortage_pct: '',
      dispatch_stage: 'pending',
      loaded_date: '',
      transit_date: '',
      unloaded_date: '',
      round_off: '',
      round_off_manual: false,
      tds_pct: ''
    }
  }
  function blankItem(): Row {
    return { product_id: '', sales_bargain_id: '', sale_type: 'LOOSE', packaging_id: '', boxes: '', pouches: '', qty: '', rate: '', gst_pct: '', gst_type: 'CGST_SGST' }
  }

  function openAdd(): void {
    setEditingGroup(null)
    setHeader(blankHeader())
    setItems([blankItem()])
    setDirty(false)
    setFormPage(true)
  }
  // Opened from Purchases → ⋮ Make a purchase return → Sale: a new sale billed
  // back to the supplier, against the same bargain, with the whole qty at the
  // same rate. Once, after the lists it picks from have loaded.
  const returnIntentDone = useRef(false)
  useEffect(() => {
    if (loading || returnIntentDone.current || openIntent?.kind !== 'purchaseReturn') return
    returnIntentDone.current = true
    const it = openIntent
    setEditingGroup(null)
    setHeader({
      ...blankHeader(),
      is_return: true,
      return_supplier_id: String(it.supplier_id),
      return_bargain_id: it.bargain_id ? String(it.bargain_id) : '',
      customer: String(it.supplier_name || '')
    })
    setItems(
      (it.lines as Row[]).map((l) => ({
        ...blankItem(),
        product_id: String(l.product_id),
        qty: String(l.qty || ''),
        rate: String(l.rate || ''),
        gst_pct: String(it.gst_pct ?? ''),
        gst_type: String(it.gst_type || 'CGST_SGST')
      }))
    )
    setDirty(true)
    setFormPage(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])
  useEffect(() => {
    onRegister?.({ open: openAdd, canAdd: products.length > 0 && !unloadOnly && !tdsOnly, formOpen: formPage })
  }, [products.length, formPage]) // eslint-disable-line react-hooks/exhaustive-deps

  function openEditInvoice(inv: { group: string; lines: Row[]; first: Row }): void {
    setEditingGroup(inv.group)
    const f = inv.first
    setHeader({
      sale_date: f.sale_date ?? todayISO(),
      invoice_no: f.invoice_no ?? '',
      customer: f.customer ?? '',
      customer_id: f.customer_id ? String(f.customer_id) : '',
      is_return: !!f.return_supplier_id,
      return_supplier_id: f.return_supplier_id ? String(f.return_supplier_id) : '',
      return_bargain_id: f.return_bargain_id ? String(f.return_bargain_id) : '',
      party_gstin: f.party_gstin ?? '',
      freight_term: f.freight_term ?? 'FREIGHT_ON_GOODS',
      transporter_id: f.transporter_id ? String(f.transporter_id) : '',
      transport_rate: f.transport_rate ?? '',
      allowed_shortage_pct: f.allowed_shortage_pct ?? '',
      deduct_freight: !!f.deduct_freight,
      is_trading: !!f.is_trading,
      dispatch_stage: f.dispatch_stage ?? (f.status === 'done' ? 'unloaded' : 'pending'),
      loaded_date: f.loaded_date ?? '',
      transit_date: f.transit_date ?? '',
      unloaded_date: f.unloaded_date ?? '',
      // Round off lives on the first line of the group; sum is safe either way.
      round_off: inv.lines.reduce((s, r) => s + (Number(r.round_off) || 0), 0) || '',
      // Whether it was typed by hand is RECORDED on the invoice, not guessed
      // from "the value isn't zero" — that old guess froze a figure correct
      // for the OLD totals the moment anything else was edited, so the total
      // stopped landing on a whole rupee. Auto now keeps itself right, and a
      // real manual override is both respected and visibly flagged.
      round_off_manual: !!inv.lines.some((r) => Number(r.round_off_manual) === 1),
      tds_pct: f.tds_pct ?? '',
      // THE OTHER COMPANY'S INVOICE NUMBER, PUT BACK WHERE IT IS ASKED FOR.
      //
      // The lines carried it but the header did not, so reopening a transfer
      // showed an empty required box — and saving was then refused with "enter
      // the purchase invoice number" for an invoice that plainly had one. The
      // desk's only way past that was to type it again from memory, and typing
      // a DIFFERENT number there raises a second purchase in the other company
      // for goods that moved once.
      //
      // Taken from whichever line actually raised a purchase, not from the
      // first line: one transfer is one bill with one number, and a line whose
      // purchase failed to be raised has no number to give.
      purchase_invoice_no: String(
        inv.lines.find((r) => String(r.paired_invoice_no || '').trim())?.paired_invoice_no || ''
      )
    })
    setItems(inv.lines.map((r) => ({
      // Its own line, so the server gives it back its own received qty.
      line_id: Number(r.id) || null,
      product_id: String(r.product_id ?? ''),
      sales_bargain_id: r.sales_bargain_id ? String(r.sales_bargain_id) : '',
      sale_type: r.sale_type ?? 'LOOSE',
      packaging_id: r.packaging_id ? String(r.packaging_id) : '',
      boxes: r.boxes ?? '',
      pouches: r.pouches ?? '',
      qty: r.qty ?? '',
      rate: r.rate ?? '',
      // The per-case rate the line was billed on, so reopening an invoice shows
      // and re-saves the same figure rather than deriving one back through the
      // MT conversion.
      rate_case: r.rate_per_case == null ? '' : String(r.rate_per_case),
      // Reopened as what it is, so the qty stays absent and the one money box
      // is the one that gets edited.
      is_rate_adj: Number(r.is_rate_adj) === 1,
      // Read off the purchase this line raised, so reopening shows what the
      // other company actually has rather than an empty required box.
      purchase_invoice_no: String(r.paired_invoice_no || ''),
      gst_pct: r.gst_pct ?? '',
      gst_type: r.gst_type ?? 'CGST_SGST'
    })))
    setDirty(false)
    setFormPage(true)
  }

  // Deep-link from Ledgers: open the invoice containing the given sale line.
  useEffect(() => {
    if (!focusId || loading) return
    const inv = invoices.find((v) => v.lines.some((r) => Number(r.id) === Number(focusId)))
    if (!inv) {
      // Loaded and still not here: say why instead of sitting silent.
      toast.error('That sale is not in your Sales list — it may be older than your working window (User Access) or on another desk')
      onFocusHandled?.()
      return
    }
    openEditInvoice(inv)
    onFocusHandled?.()
  }, [focusId, invoices, loading]) // eslint-disable-line react-hooks/exhaustive-deps

  function setHeaderField(key: string, value: unknown): void {
    setDirty(true)
    setHeader((p) => ({ ...p, [key]: value }))
  }
  function setItem(idx: number, patch: Row): void {
    setDirty(true)
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)))
  }
  function addItem(): void {
    setDirty(true)
    const cust = customers.find((c) => String(c.id) === String(header.customer_id || ''))
    const gst = Number(cust?.gst_pct) || 0
    setItems((prev) => [...prev, gst > 0 ? { ...blankItem(), gst_pct: String(gst) } : blankItem()])
  }
  // A LINE THAT CARRIES MONEY AND NO GOODS.
  //
  // A rate settled after the oil went out, an allowance, a month-end discount.
  // It still names the product or the SKU it concerns — that is what makes it
  // readable later — and it has no quantity at all, which is why the stock
  // register never sees it.
  function addRateAdj(): void {
    setDirty(true)
    const cust = customers.find((c) => String(c.id) === String(header.customer_id || ''))
    const gst = Number(cust?.gst_pct) || 0
    setItems((prev) => [
      ...prev,
      { ...blankItem(), is_rate_adj: true, ...(gst > 0 ? { gst_pct: String(gst) } : {}) }
    ])
  }
  function removeItem(idx: number): void {
    setDirty(true)
    setItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)))
  }

  // Customer bargain matching (by master id, else name). A customer and its
  // sub-ledgers are one family: a bargain with the main customer serves a
  // sale billed to any of its sub-ledgers, and the reverse.
  const custFam = (id: unknown): string => {
    const c = customers.find((x) => String(x.id) === String(id ?? ''))
    return String(c?.linked_party_id || c?.id || id || '')
  }
  const custId = String(header.customer_id || '')
  const custName = String(header.customer || '').trim().toLowerCase()
  const matchesCustomer = (b: Row): boolean => {
    if (!custId && !custName) return true
    if (custId && b.customer_id != null && String(b.customer_id) !== '') return custFam(b.customer_id) === custFam(custId)
    return String(b.customer || '').trim().toLowerCase() === custName
  }
  // As-of date for rate validity: the invoice's own date. A bargain that
  // lapsed on 27-07 was still live for an invoice dated 16-07, so a back-dated
  // entry must not be told its rate has expired.
  const asOfDate = String(header.sale_date || '').slice(0, 10) || todayISO()
  const notExpired = (b: Row): boolean => !b.rate_expiry_date || String(b.rate_expiry_date) >= asOfDate
  // A contract whose rate date has passed is still a real open bargain — the
  // office decides whether to sell against it. Hiding it just left the picker
  // saying "no bargain" with no reason, so it is offered and labelled instead,
  // with the live ones first.
  const bargainsFor = (item: Row): Row[] =>
    bargains
      .filter(
        (b) =>
          String(b.id) === String(item.sales_bargain_id) ||
          (String(b.product_id) === String(item.product_id) && matchesCustomer(b) && Number(b.balance_qty) > 0)
      )
      .sort((a, b) => Number(notExpired(b)) - Number(notExpired(a)))

  // How much of the sale unit one case holds — the bridge between a case
  // rate and the per-unit rate the invoice actually charges on.
  // NOT rounded. This factor divides the per-case rate to get the per-MT rate
  // that is actually stored, so any rounding here lands straight on the money.
  // A 13.395 KG case is 0.013395 MT — six decimals — and rounding to five gave
  // 0.0134, a 0.037% error that understated a ₹20 lakh line by ₹760. A 15 KG
  // case (0.015 MT) survived it, which is why only some lines looked wrong.
  function mtPerCase(c: { selPack: Row | undefined; packBaseUom: string; saleUom: string }): number {
    if (!c.selPack) return 0
    const perCase = (Number(c.selPack.pouches_per_box) || 0) * (Number(c.selPack.base_per_pouch) || 0)
    return convertQty(perCase, c.packBaseUom, c.saleUom)
  }

  // The unit a line is quoted, billed and stocked in. This MUST follow the
  // same order the main process uses when it stamps the saved row
  // (resolveSaleQty): the bargain, then anything the line already carries,
  // then THE PRODUCT'S OWN unit, and only then MT.
  //
  // The screen stopped at the bargain, so a loose sale of a KG product with no
  // bargain behind it asked for "Qty (MT)" and "Rate /MT" while the row it
  // saved was stamped KG — the field asked for one unit and the book recorded
  // another. The main process already resolved this correctly; only the labels
  // and the on-screen conversions were reading off the wrong unit.
  function saleUomOf(item: Row, b: Row | undefined): string {
    const fromBargain = String(b?.uom || '').trim()
    if (fromBargain) return fromBargain
    const own = String(item.uom || '').trim()
    if (own) return own
    const p = products.find((x) => String(x.id) === String(item.product_id))
    return String(p?.uom || '').trim() || 'MT'
  }

  // Per-item computed quantity (packaging → sale unit), amount and GST.
  function calc(item: Row): {
    isPacked: boolean; selPack: Row | undefined; saleUom: string; packBaseUom: string
    packBaseQty: number; effQty: number; amount: number; gstPct: number; gstAmt: number; net: number
  } {
    const isPacked = item.sale_type === 'PACKED'
    // A rate adjustment IS its figure — nothing multiplies it, because there is
    // no quantity to multiply by. Struck before any of the packing arithmetic
    // below, which has nothing to work on.
    if (item.is_rate_adj) {
      const amt = Math.round((Number(item.rate) || 0) * 100) / 100
      const gp = Number(item.gst_pct) || 0
      const ga = Math.round(amt * (gp / 100) * 100) / 100
      return {
        isPacked,
        selPack: undefined,
        saleUom: saleUomOf(item, undefined),
        packBaseUom: '',
        packBaseQty: 0,
        effQty: 0,
        amount: amt,
        gstPct: gp,
        gstAmt: ga,
        net: amt + ga
      }
    }
    const selPack = isPacked && item.packaging_id ? packagings.find((p) => String(p.id) === String(item.packaging_id)) : undefined
    const b = bargains.find((x) => String(x.id) === String(item.sales_bargain_id))
    const saleUom = saleUomOf(item, b)
    const packBaseUom = selPack ? String(selPack.base_uom || 'KG') : saleUom
    const packBaseQty = selPack
      ? (Number(item.boxes) || 0) * (Number(selPack.pouches_per_box) || 0) * (Number(selPack.base_per_pouch) || 0) +
        (Number(item.pouches) || 0) * (Number(selPack.base_per_pouch) || 0)
      : 0
    const packQty = selPack ? convertQty(packBaseQty, packBaseUom, saleUom) : 0
    const effQty = isPacked ? packQty : Number(item.qty) || 0
    // Packed: cases x rate-per-case, the figure the deal was struck on. Loose:
    // rate x quantity. Converting a case weight to MT is not always exact, so
    // the money must never be taken through that conversion.
    const perCaseBase = selPack
      ? (Number(selPack.pouches_per_box) || 0) * (Number(selPack.base_per_pouch) || 0)
      : 0
    const casesEq = selPack && perCaseBase > 0 ? packBaseQty / perCaseBase : 0
    // The per-case rate is STATED — off the bargain's rate card, or typed. It is
    // never worked back out of the per-MT rate, because that derivation moves
    // with the conversion factor. A line with none (saved before the per-case
    // rate was stored) keeps its original rate x quantity value, exactly as the
    // main process values it.
    const statedCase = Number(item.rate_case)
    const perCaseRate = isPacked && Number.isFinite(statedCase) && statedCase > 0 ? statedCase : 0
    const amount =
      isPacked && perCaseRate > 0 && casesEq > 0
        ? Math.round(casesEq * perCaseRate * 100) / 100
        : effQty * (Number(item.rate) || 0)
    const gstPct = Number(item.gst_pct) || 0
    const gstAmt = Math.round(amount * (gstPct / 100) * 100) / 100
    return { isPacked, selPack, saleUom, packBaseUom, packBaseQty, effQty, amount, gstPct, gstAmt, net: amount + gstAmt }
  }

  const isDld = header.freight_term === 'DLD'
  // What the rate contract behind these lines allows, if it says anything —
  // shown as the placeholder so the invoice's blank field states what leaving
  // it blank will actually mean, rather than just looking unanswered.
  const bargainShortagePct = useMemo(() => {
    for (const it of items) {
      const b = bargains.find((x) => Number(x.id) === Number(it.sales_bargain_id))
      if (b && b.allowed_shortage_pct != null && b.allowed_shortage_pct !== '') return Number(b.allowed_shortage_pct)
    }
    return null
  }, [items, bargains])
  const totals = items.reduce(
    (acc, it) => {
      const c = calc(it)
      acc.amount += c.amount
      acc.gst += c.gstAmt
      acc.qty += c.effQty
      acc.byUom.set(c.saleUom, (acc.byUom.get(c.saleUom) || 0) + c.effQty)
      return acc
    },
    { amount: 0, gst: 0, qty: 0, byUom: new Map<string, number>() }
  )

  // Quantities only add up inside one unit. The strip said "MT" over the sum of
  // every line, which was true only while every line was in MT — an invoice
  // carrying a KG item read its kilos as tonnes. One unit prints as one figure;
  // a mixed invoice prints each unit's own total rather than a meaningless sum.
  const totalQtyLabel =
    [...totals.byUom].map(([u, q]) => `${formatNum(q)} ${u}`).join(' · ') || `${formatNum(0)} MT`

  // Auto round-off to the nearest rupee, same idiom as the purchase form. The
  // base (taxable + GST) does not depend on the round off, so this cannot
  // loop. A manual edit overrides it; clearing the field brings auto back.
  // Rounded to PAISA first. GST can carry a third decimal (5% of an odd
  // taxable value lands on .xx5), and deriving the round off from that
  // un-rounded figure leaves a half-paisa tail — which then surfaced as an
  // invoice total one paisa off a whole rupee.
  const invoiceRawTotal = Math.round((totals.amount + totals.gst) * 100) / 100
  useEffect(() => {
    if (header.round_off_manual) return
    if (!Number.isFinite(invoiceRawTotal) || invoiceRawTotal <= 0) return
    const auto = Math.round(invoiceRawTotal) - invoiceRawTotal
    const val = Math.abs(auto) < 0.005 ? '' : auto.toFixed(2)
    // As numbers (an opened invoice holds 0.3, auto says "0.30"), and set
    // without marking the form changed — it is worked out, not typed.
    if (Math.abs((Number(header.round_off) || 0) - (Number(val) || 0)) > 0.004) setHeader((p) => ({ ...p, round_off: val }))
  }, [invoiceRawTotal, header.round_off_manual, header.round_off])

  // Freight on this invoice, on the same basis the main process uses: the rate
  // per case for a packed line, per MT for a loose one.
  const freightPreview = !isDld
    ? 0
    : Math.round(
        items.reduce((t, it) => {
          const c = calc(it)
          const rate = Number(header.transport_rate) || 0
          if (rate <= 0) return t
          const units = c.isPacked ? Number(it.boxes) || 0 : c.effQty
          return t + units * rate
        }, 0) * 100
      ) / 100
  // Only the deduction moves the invoice: it comes off what the customer owes,
  // because they settle the transporter directly. Left unticked the freight is
  // ours to carry and the customer's bill is the goods alone, exactly as before.
  const freightOnInvoice =
    freightPreview <= 0 || !header.transporter_id || !header.deduct_freight ? 0 : -freightPreview
  const invoiceTotal =
    Math.round((totals.amount + totals.gst + (Number(header.round_off) || 0) + freightOnInvoice) * 100) / 100

  // Rate cards for the bargains used on this invoice, keyed by bargain id then
  // packaging id. Loaded when a line names a bargain; the rate it yields is
  // offered, never forced — the line stays editable.
  const [cards, setCards] = useState<Record<string, Record<string, Row>>>({})
  const loadCard = useCallback(async (bargainId: string): Promise<Record<string, Row>> => {
    if (cards[bargainId]) return cards[bargainId]
    try {
      const rows = await window.api.skuRates.list(Number(bargainId))
      const byPack: Record<string, Row> = {}
      for (const r of rows) {
        if (r.rate_per_case != null || r.rate_per_mt != null) byPack[String(r.packaging_id)] = r
      }
      setCards((p) => ({ ...p, [bargainId]: byPack }))
      return byPack
    } catch {
      return {}
    }
  }, [cards])

  // The card is fetched when a bargain is PICKED — which meant opening an
  // existing invoice never fetched it, and the caption then told the user the
  // bargain had no rate card when it plainly did. Load whatever the lines on
  // the form actually reference, however they got there.
  const itemBargainKey = items
    .map((it) => String(it.sales_bargain_id || ''))
    .filter(Boolean)
    .sort()
    .join(',')
  useEffect(() => {
    for (const id of new Set(itemBargainKey.split(',').filter(Boolean))) {
      if (!cards[id]) void loadCard(id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemBargainKey])

  // A card row turned into the rate THIS line is priced in. The line always
  // charges rate x quantity in the bargain's unit (MT/KG/L) — even a packed
  // line, whose cases are converted to that unit first.
  //
  // Packed deals are negotiated per case, so the per-case figure is the one to
  // trust: it is derived through the exact same MT-per-case conversion the
  // Rate/Case box itself uses, so it can never disagree with what a person
  // reads off the card. The card's independently-typed per-MT column is only a
  // convenience for whoever filled the sheet — a typo there (dividing by the
  // wrong case size, a slipped decimal) would otherwise bill silently wrong,
  // with nothing on this screen able to catch it.
  function cardRateInUnit(hit: Row, saleUom: string, mtPerCaseValue: number): number | null {
    if (hit.rate_per_case != null && mtPerCaseValue > 0) {
      // Six decimals for the same reason the Rate/Case box uses them: the
      // amount is qty x this rate, so paise-level rounding here cannot
      // reproduce cases x rate-per-case on a fractional case weight.
      return Math.round((Number(hit.rate_per_case) / mtPerCaseValue) * 1e6) / 1e6
    }
    const perMt = hit.rate_per_mt == null ? null : Number(hit.rate_per_mt)
    if (perMt == null) return null
    const u = String(saleUom || 'MT').toUpperCase()
    // KG and L are thousandths of the per-MT rate (1 L counted as 1 KG here).
    return u === 'KG' || u === 'L' ? Math.round((perMt / 1000) * 100) / 100 : perMt
  }

  // The card rate for a line, in the unit the line is priced in.
  function cardRateFor(it: Row): number | null {
    const card = cards[String(it.sales_bargain_id || '')]
    const hit = card?.[String(it.packaging_id || '')]
    if (!hit) return null
    const c = calc(it)
    return cardRateInUnit(hit, c.saleUom, mtPerCase(c))
  }

  function selectItemBargain(idx: number, v: string): void {
    if (v === 'none') { setItem(idx, { sales_bargain_id: '' }); return }
    const b = bargains.find((x) => String(x.id) === v)
    const it = items[idx]
    // Pull the bargain's SKU rate card. The lookup must use the packaging and
    // sale type the line is ABOUT to have (the bargain often brings both) —
    // reading items[idx] inside the .then sees the stale pre-bargain line and
    // the card lookup misses, which is exactly how fed rates failed to appear.
    const nextPack = b?.packaging_id ? String(b.packaging_id) : String(it.packaging_id || '')
    void loadCard(v).then((card) => {
      const hit = card[nextPack]
      if (!hit) return
      const nc = calc({ ...it, sales_bargain_id: v, packaging_id: nextPack, sale_type: b?.sale_type || it.sale_type || 'LOOSE' })
      const rate = cardRateInUnit(hit, nc.saleUom, mtPerCase(nc))
      // Rate/Case is a STATED figure, never a computed one: it comes off the
      // card when the card carries it, otherwise from what the user types. The
      // per-MT rate beside it is the derived one, kept only for reporting.
      if (rate != null) {
        setItem(idx, {
          rate: String(rate),
          rate_case: hit.rate_per_case != null ? String(hit.rate_per_case) : '',
          rate_from_card: true
        })
      }
    })
    setItem(idx, {
      sales_bargain_id: v,
      rate: it.rate || b?.rate || '',
      gst_pct: it.gst_pct || (b && Number(b.gst_pct) > 0 ? b.gst_pct : it.gst_pct),
      gst_type: b?.gst_type || it.gst_type || 'CGST_SGST',
      sale_type: b?.sale_type || it.sale_type || 'LOOSE',
      packaging_id: b?.packaging_id ? String(b.packaging_id) : it.packaging_id,
      product_id: it.product_id || (b ? String(b.product_id) : '')
    })
  }

  function chooseCustomer(v: string): void {
    const cust = customers.find((c) => String(c.id) === v)
    const prev = customers.find((c) => String(c.id) === String(header.customer_id || ''))
    const gst = Number(cust?.gst_pct) || 0
    const prevGst = Number(prev?.gst_pct) || 0
    setHeader((p) => ({
      ...p,
      customer_id: v,
      customer: cust?.name ?? p.customer,
      // A new customer starts on its own GST No.
      party_gstin: ''
    }))
    // THE RATE OF TAX IS A FACT ABOUT THE PARTY.
    //
    // The master has carried a GST % for every customer all along and this
    // form never read it, so every line started blank and was typed again —
    // including a sale to one of our own companies, whose rate is settled once
    // under Companies and copied onto its customer row.
    //
    // A rate already typed is left alone. The exception is a line still
    // carrying the PREVIOUS customer's rate: that figure was this form's
    // suggestion, not the desk's answer, and leaving it behind after the party
    // changes is how an invoice goes out at somebody else's rate.
    if (gst > 0 || prevGst > 0) {
      setItems((prev2) =>
        prev2.map((it) => {
          const cur = Number(it.gst_pct) || 0
          const untouched = !String(it.gst_pct ?? '').trim() || (prevGst > 0 && Math.abs(cur - prevGst) < 1e-9)
          return untouched ? { ...it, gst_pct: gst > 0 ? String(gst) : '' } : it
        })
      )
    }
    // Drop item bargains that belong to another customer.
    setItems((prev) => prev.map((it) => {
      const b = bargains.find((x) => String(x.id) === String(it.sales_bargain_id))
      const keep = b && (b.customer_id != null && String(b.customer_id) !== '' ? custFam(b.customer_id) === custFam(v) : true)
      return keep ? it : { ...it, sales_bargain_id: '' }
    }))
  }

  // Selling more than the bargain has left. Mirrors the purchase loading query:
  // the excess is booked as a new bargain, moved onto the next open bargain, or
  // added to this one. `idx` is the line it came from.
  const [excess, setExcess] = useState<{
    idx: number
    qty: number
    balance: number
    uom: string
    mode: 'new' | 'existing' | 'expand'
    diffRate: boolean
    rate: string
    targetBargainId: string
  } | null>(null)
  const [excessBusy, setExcessBusy] = useState(false)

  // How much of a bargain this invoice may still draw: the register balance, plus
  // back whatever the invoice being edited already books on it (those lines are
  // about to be replaced), less what the invoice's OTHER lines take from it.
  function bargainRoom(bargainId: string, exceptIdx: number, lines: Row[]): number {
    const b = bargains.find((x) => String(x.id) === String(bargainId))
    if (!b) return Infinity
    let room = Number(b.balance_qty) || 0
    if (editingGroup) {
      for (const r of rows) {
        if (String(r.invoice_group || `LEGACY-${r.id}`) !== editingGroup) continue
        if (String(r.sales_bargain_id || '') === String(bargainId)) room += Number(r.qty) || 0
      }
    }
    lines.forEach((it, i) => {
      if (i === exceptIdx) return
      if (String(it.sales_bargain_id || '') === String(bargainId)) room -= calc(it).effQty
    })
    return Math.round(room * 1000) / 1000
  }

  // Split a line so `keepQty` stays on its bargain and the rest moves to another.
  // A packed line splits on a pouch boundary — the smallest saleable unit — so no
  // case is ever broken in half.
  function splitLine(it: Row, keepQty: number): [Row, Row] {
    const c = calc(it)
    if (!c.isPacked) {
      const keep = Math.max(0, Math.round(keepQty * 1000) / 1000)
      const rest = Math.round((c.effQty - keep) * 1000) / 1000
      return [{ ...it, qty: String(keep) }, { ...it, qty: String(rest) }]
    }
    const ppb = Number(c.selPack?.pouches_per_box) || 1
    const perPouch = convertQty(Number(c.selPack?.base_per_pouch) || 0, c.packBaseUom, c.saleUom)
    const total = (Number(it.boxes) || 0) * ppb + (Number(it.pouches) || 0)
    const keepPouches = perPouch > 0 ? Math.min(total, Math.floor(keepQty / perPouch + 1e-9)) : 0
    const asPack = (n: number): Row => ({
      boxes: Math.floor(n / ppb) ? String(Math.floor(n / ppb)) : '',
      pouches: n % ppb ? String(n % ppb) : ''
    })
    return [{ ...it, ...asPack(keepPouches) }, { ...it, ...asPack(total - keepPouches) }]
  }

  // Carry out the chosen resolution, then save the invoice.
  async function resolveExcess(): Promise<void> {
    if (!excess) return
    const it = items[excess.idx]
    if (!it) return void setExcess(null)
    const label = String(header.invoice_no || '').trim() || '(no number)'
    const date = String(header.sale_date || todayISO())
    setExcessBusy(true)
    try {
      // (a) Grow this bargain and leave the invoice as typed.
      if (excess.mode === 'expand') {
        const b = bargains.find((x) => String(x.id) === String(it.sales_bargain_id))
        await window.api.salesBargains.adjust(
          Number(it.sales_bargain_id),
          excess.qty,
          `Top-up for invoice ${label}`,
          date
        )
        toast.success(`${b?.bargain_no || 'Bargain'} increased by ${formatNum(excess.qty)} ${excess.uom}`)
        setExcess(null)
        await save(items, true)
        return
      }

      // (b) and (c) both split the line, so work out the halves first — the
      // packed split lands on a pouch boundary and can differ slightly from the
      // raw excess, and the new bargain must cover what actually moves.
      const [keep, extra] = splitLine(it, excess.balance)
      const moveQty = calc(extra).effQty
      if (moveQty <= 1e-9) {
        toast.error('Nothing to move — check the quantity')
        return
      }

      let targetId = excess.targetBargainId
      let extraRate = String(it.rate || '')
      if (excess.mode === 'new') {
        const rate = excess.diffRate && Number(excess.rate) > 0 ? Number(excess.rate) : Number(it.rate) || 0
        if (rate <= 0) {
          toast.error('Enter a rate for the new bargain')
          return
        }
        const made = await window.api.salesBargains.create({
          bargain_date: date,
          customer: String(header.customer || ''),
          customer_id: header.customer_id ? Number(header.customer_id) : null,
          product_id: Number(it.product_id),
          qty: moveQty,
          uom: excess.uom,
          rate,
          sale_type: it.sale_type,
          packaging_id: it.packaging_id ? Number(it.packaging_id) : null,
          gst_pct: Number(it.gst_pct) || 0,
          gst_type: it.gst_type,
          freight_term: header.freight_term,
          note: `Excess of ${formatNum(moveQty)} ${excess.uom} on invoice ${label}`
        })
        targetId = String(made.id)
        extraRate = String(rate)
        toast.success(`New bargain ${made.bargain_no} created for ${formatNum(moveQty)} ${excess.uom}`)
      } else {
        if (!targetId) {
          toast.error('Select the bargain the extra quantity goes to')
          return
        }
        const room = bargainRoom(targetId, -1, items)
        if (moveQty > room + 1e-6) {
          const t = bargains.find((x) => String(x.id) === String(targetId))
          toast.error(`${t?.bargain_no || 'That bargain'} has only ${formatNum(room)} ${excess.uom} free`)
          return
        }
        toast.success(`${formatNum(moveQty)} ${excess.uom} moved to the selected bargain`)
      }

      const moved: Row = { ...extra, sales_bargain_id: targetId, rate: extraRate, rate_from_card: false }
      const next = [...items]
      // Nothing fits on the original bargain (its balance is already used up), so
      // the whole line moves rather than leaving an empty one behind.
      if (calc(keep).effQty <= 1e-9) next[excess.idx] = moved
      else next.splice(excess.idx, 1, keep, moved)
      setItems(next)
      setExcess(null)
      await save(next, true)
    } catch (e) {
      toast.error(errText(e))
      await load()
    } finally {
      setExcessBusy(false)
    }
  }

  // Tally's accept shortcut, on the invoice form only.
  useEffect(() => {
    if (!formPage) return
    function onKey(e: KeyboardEvent): void {
      if (e.ctrlKey && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault()
        if (!saving) void save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formPage, saving, header, items])

  // Loaded, then in transit, then unloaded — the three dates can only run
  // forwards, and the same day is fine. Returns the complaint or null. The
  // main process refuses an out-of-order set as well and has to, being the
  // only side a second window cannot go around; this exists so the answer
  // arrives under the field rather than as a thrown error after the save.
  function stageDateProblem(
    loaded: unknown,
    transit: unknown,
    unloaded: unknown
  ): string | null {
    const d = (x: unknown): string => String(x || '').slice(0, 10)
    const pairs: [string, string, string, string][] = [
      ['loaded', d(loaded), 'In-transit', d(transit)],
      ['in-transit', d(transit), 'Unloaded', d(unloaded)],
      ['loaded', d(loaded), 'Unloaded', d(unloaded)]
    ]
    for (const [aName, a, bName, b] of pairs) {
      if (!a || !b || a <= b) continue
      return `${bName} date (${formatDate(b)}) cannot be before the ${aName} date (${formatDate(a)}).`
    }
    return null
  }

  async function save(overrideItems?: Row[], excessResolved = false): Promise<void> {
    const lines = overrideItems ?? items
    if (!String(header.invoice_no || '').trim()) return void toast.error('Invoice number is required')
    {
      // The main process refuses this too, and has to — it is the only side a
      // script or a second window cannot go around. Said here so the message
      // names the invoice instead of arriving as a thrown error.
      const want = String(header.invoice_no).trim().toUpperCase()
      const hit = rows.find(
        (r) =>
          String(r.invoice_no || '').trim().toUpperCase() === want &&
          String(r.invoice_group || `row:${r.id}`) !== String(editingGroup || '')
      )
      if (hit) {
        return void toast.error(
          `Invoice ${String(header.invoice_no).trim()} is already used — ${String(hit.customer || 'another customer')}` +
            `${hit.sale_date ? `, ${formatDate(hit.sale_date)}` : ''}. Give this one a number of its own.`
        )
      }
    }
    if (header.is_return && !header.return_supplier_id) return void toast.error('Pick the supplier the goods are returned to')
    if (!lines.length) return void toast.error('Add at least one item')
    for (const [i, it] of lines.entries()) {
      if (!it.product_id) return void toast.error(`Item ${i + 1}: select a product`)
      const c = calc(it)
      if (c.isPacked && !it.packaging_id) return void toast.error(`Item ${i + 1}: select a packaging`)
      if (c.effQty <= 0) return void toast.error(`Item ${i + 1}: enter quantity`)
      if ((Number(it.rate) || 0) < 0) return void toast.error(`Item ${i + 1}: rate cannot be negative`)
    }
    if (isDld && !header.transporter_id) return void toast.error('Select a transporter for the FOR delivery')
    {
      const bad = stageDateProblem(header.loaded_date, header.transit_date, header.unloaded_date)
      if (bad) return void toast.error(bad)
    }

    // More on a line than its bargain has left: stop and ask where the extra goes
    // instead of failing the save. The server checks the balance as well, so this
    // is the query, not the guard.
    if (!excessResolved) {
      for (const [i, it] of lines.entries()) {
        if (!it.sales_bargain_id) continue
        const c = calc(it)
        const room = bargainRoom(String(it.sales_bargain_id), i, lines)
        const over = Math.round((c.effQty - room) * 1000) / 1000
        if (over > 1e-6) {
          const b = bargains.find((x) => String(x.id) === String(it.sales_bargain_id))
          setExcess({
            idx: i,
            qty: over,
            balance: Math.max(room, 0),
            uom: c.saleUom,
            mode: 'new',
            diffRate: false,
            rate: String(it.rate || b?.rate || ''),
            targetBargainId: ''
          })
          return
        }
      }
    }

    // An inter-company invoice writes into two sets of books, and the second
    // one needs the invoice number it will be filed under — refused here
    // rather than half-written there. The rate is no longer asked for: it is
    // this invoice's own, on both sides.

    const payload: Row = {
      ...header,
      purchase_invoice_no: String(header.purchase_invoice_no || '').trim() || undefined,

      customer_id: header.customer_id && !header.is_return ? Number(header.customer_id) : null,
      // PURCHASE RETURN: billed to a supplier; its ledger is debited (sales.ts).
      return_supplier_id: header.is_return ? Number(header.return_supplier_id) || null : null,
      return_bargain_id: header.is_return ? Number(header.return_bargain_id) || null : null,
      transporter_id: header.transporter_id ? Number(header.transporter_id) : null,
      round_off: Number(header.round_off) || 0,
      round_off_manual: header.round_off_manual ? 1 : 0,
      // No TDS: a sale carries none — it is posted by hand when the customer
      // deducts it (see SALE_TDS_PCT in sales.ts).
      items: lines.map((it) => ({
        line_id: it.line_id ? Number(it.line_id) : null,
        product_id: Number(it.product_id),
        sales_bargain_id: it.sales_bargain_id ? Number(it.sales_bargain_id) : null,
        sale_type: it.sale_type,
        packaging_id: it.packaging_id ? Number(it.packaging_id) : null,
        boxes: it.boxes,
        pouches: it.pouches,
        qty: it.is_rate_adj ? '' : it.qty,
        rate: it.rate,
        // The server flattens every stock-bearing field of its own accord —
        // this only tells it which kind of line it is looking at.
        is_rate_adj: it.is_rate_adj ? 1 : 0,

        // A packed line is billed on this, not on rate x MT — the case weight
        // does not always convert exactly and the error lands on the money.
        // Only a STATED rate is stored. Never fabricate one for a line that
        // never had it — the main process then values that line the way it
        // always did, rather than on a figure nobody agreed.
        rate_per_case:
          it.sale_type === 'PACKED' && Number.isFinite(Number(it.rate_case)) && Number(it.rate_case) > 0
            ? Number(it.rate_case)
            : null,
        gst_pct: it.gst_pct,
        gst_type: it.gst_type
      }))
    }
    let saved: { group: string; ids: number[] } | null = null
    const submit = async (force: boolean): Promise<void> => {
      const p = force ? { ...payload, force_no_stock: true } : payload
      if (editingGroup) saved = await window.api.sales.updateInvoice(editingGroup, p)
      else saved = await window.api.sales.createInvoice(p)
    }

    // An invoice already off-stock (a trading tanker sold on as it was emptied,
    // or one dispatched anyway) stays off-stock on an edit — no stock check,
    // no question, as when it was first saved.
    const wasOffStock = !!editingGroup && rows.some((r) => String(r.invoice_group) === String(editingGroup) && Number(r.track_stock) === 0)
    // Asked once, when the invoice is first saved — re-saving one is not the moment.
    const isNew = !editingGroup
    setSaving(true)
    try {
      try {
        await submit(wasOffStock)
      } catch (e) {
        const msg = errText(e)
        if (/stock/i.test(msg)) {
          const go = window.confirm(`${msg}\n\nDispatch anyway (off-stock)? The finished-goods stock will still be reduced by this dispatch and may go negative — this only skips the "enough stock" check.`)
          if (!go) { setSaving(false); return }
          await submit(true)
        } else {
          throw e
        }
      }
      toast.success('Invoice saved')
      setDirty(false)
      setFormPage(false)
      await load()
      // Ask whether the customer deducts TDS — for a customer whose master
      // carries a TDS rate, on an invoice that has no TDS journal yet.
      const done = saved as { group: string; ids: number[] } | null
      const cust = customers.find((c) => String(c.id) === String(header.customer_id || ''))
      const firstId = done?.ids?.[0]
      if (isNew && firstId && cust && Number(cust.tds_pct) > 0) {
        const pv = await window.api.sales.tdsPreview(firstId).catch(() => null)
        if (pv && !pv.existing && !pv.none) setTdsAsk({ id: firstId, afterSave: true })
      }
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setSaving(false)
    }
  }

  // Marking an invoice Unloaded is the moment the transporter's delivered
  // weight is known, so that is where it gets asked for — one figure per line,
  // since an invoice can carry several products.
  const [unloadInv, setUnloadInv] = useState<{ group: string; first: Row; lines: Row[] } | null>(null)
  const [unloadDate, setUnloadDate] = useState(todayISO())
  const [unloadQty, setUnloadQty] = useState<Record<string, string>>({})
  const [unloadSaving, setUnloadSaving] = useState(false)

  function openUnload(inv: { group: string; first: Row; lines: Row[] }): void {
    setUnloadInv(inv)
    setUnloadDate(String(inv.first.unloaded_date || todayISO()).slice(0, 10))
    // Deliberately blank. A pre-filled dispatched figure is quicker to accept
    // than to retype, which is exactly the problem — it invites confirming a
    // number nobody weighed. Whatever was recorded before is kept, so a re-open
    // is an edit rather than a fresh ask.
    setUnloadQty(
      Object.fromEntries(inv.lines.map((l) => [String(l.id), l.received_qty != null ? String(l.received_qty) : '']))
    )
  }

  async function confirmUnload(): Promise<void> {
    if (!unloadInv) return
    {
      // Only the unloaded date is being set here, but it still has to land on
      // or after the two the invoice already carries.
      const bad = stageDateProblem(unloadInv.first.loaded_date, unloadInv.first.transit_date, unloadDate)
      if (bad) return void toast.error(bad)
    }
    const received: Record<string, number | null> = {}
    for (const l of unloadInv.lines) {
      const raw = unloadQty[String(l.id)]
      if (raw === '' || raw == null) {
        return void toast.error(`Enter the received qty for ${l.product_name} — it is required to unload`)
      }
      const q = Number(raw)
      if (!Number.isFinite(q) || q < 0) return void toast.error(`Enter a valid received qty for ${l.product_name}`)
      received[String(l.id)] = q
    }
    setUnloadSaving(true)
    try {
      const ok = await changeInvoiceStage(unloadInv.group, 'unloaded', unloadDate, received)
      // Short beyond tolerance: offer the credit note straight away.
      const ask = ok ? shortageAskFor(unloadInv, received, unloadDate) : null
      setUnloadInv(null)
      if (ask) setShortAsk(ask)
    } finally {
      setUnloadSaving(false)
    }
  }

  async function changeInvoiceStage(
    group: string,
    stage: string,
    dateIn?: string,
    received?: Record<string, number | null>
  ): Promise<boolean> {
    const label = DISPATCH_STAGES.find((x) => x.value === stage)?.label || stage
    const today = dateIn || todayISO()
    try {
      await window.api.sales.setInvoiceStage(group, stage, false, today, received)
      toast.success(`Invoice marked ${label}`)
      await load()
      return true
    } catch (e) {
      const msg = errText(e)
      if (/stock/i.test(msg)) {
        const go = window.confirm(`${msg}\n\nDispatch anyway (off-stock)? The finished-goods stock will still be reduced by this invoice and may go negative — this only skips the "enough stock" check.`)
        if (!go) return false
        try {
          await window.api.sales.setInvoiceStage(group, stage, true, today, received)
          toast.success(`Invoice marked ${label} — off-stock (stock still reduced)`)
          await load()
          return true
        } catch (e2) {
          toast.error(errText(e2))
        }
        return false
      }
      toast.error(msg)
      return false
    }
  }

  async function delInvoice(inv: { group: string; first: Row; lines: Row[] }): Promise<void> {
    if (!window.confirm(`Delete invoice ${inv.first.invoice_no || ''} (${inv.lines.length} item${inv.lines.length > 1 ? 's' : ''})?`)) return
    try {
      await window.api.sales.removeInvoice(inv.group)
      toast.success('Invoice deleted')
      await load()
    } catch (e) {
      toast.error(errText(e))
    }
  }

  // Reject: the customer refused the consignment before it was ever fully
  // delivered — the invoice stays on record (its Credit Note is a separate,
  // manual step) but drops out of the Gate Out picker and the "Produce more"
  // demand calc. Doesn't touch stock or the journal.
  const [rejectInv, setRejectInv] = useState<{ group: string; first: Row; lines: Row[] } | null>(null)
  // The invoice whose barrier events are being read. A sale reaches its gate
  // entries three ways — the entry names the sale, the vehicle carried several
  // invoices out, or the two share an invoice_group — so every line's id AND
  // the group go across, and the main process ORs them.
  const [gateInv, setGateInv] = useState<{ group: string; first: Row; lines: Row[] } | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [rejecting, setRejecting] = useState(false)
  // The Reject window's favourite reasons — one shared list, starred from the window.
  const [rejectFavs, setRejectFavs] = useState<string[]>([])
  useEffect(() => {
    if (rejectInv) void window.api.sales.rejectReasons().then(setRejectFavs).catch(() => undefined)
  }, [rejectInv])
  const rejectStarred = rejectFavs.some((f) => f.toLowerCase() === rejectReason.trim().toLowerCase())
  const starReject = async (): Promise<void> => {
    try {
      setRejectFavs(await window.api.sales.rejectReasonFav(rejectReason.trim(), !rejectStarred))
      toast.success(rejectStarred ? 'Taken off the favourite reasons' : 'Saved as a favourite reason')
    } catch (e) {
      toast.error(errText(e))
    }
  }
  // COMMENTS on an invoice: notes anyone can add, with who and when.
  const [comments, setComments] = useState<Row[]>([])
  const loadComments = useCallback(() => {
    void window.api.sales.comments().then((r) => setComments(r as Row[])).catch(() => undefined)
  }, [])
  useEffect(() => loadComments(), [loadComments])
  const commentsOf = useMemo(() => {
    const m = new Map<string, Row[]>()
    for (const c of comments) m.set(String(c.invoice_group), [...(m.get(String(c.invoice_group)) || []), c])
    return m
  }, [comments])
  const [commentInv, setCommentInv] = useState<{ group: string; first: Row } | null>(null)
  const [commentText, setCommentText] = useState('')
  const [commentBusy, setCommentBusy] = useState(false)
  const addComment = async (): Promise<void> => {
    if (!commentInv || !commentText.trim()) return
    setCommentBusy(true)
    try {
      await window.api.sales.commentAdd(commentInv.group, commentText.trim())
      setCommentText('')
      loadComments()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setCommentBusy(false)
    }
  }
  async function saveReject(): Promise<void> {
    if (!rejectInv) return
    if (!rejectReason.trim()) return void toast.error('Enter a reason')
    setRejecting(true)
    try {
      await window.api.sales.rejectInvoice(rejectInv.group, rejectReason.trim())
      toast.success('Invoice marked Rejected')
      setRejectInv(null)
      await load()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setRejecting(false)
    }
  }
  // Cancel delivery: the customer calls it off while the load is on the road.
  // Nothing is ever unloaded, so there is no weighed-in quantity — but the
  // transporter carried it and still has to be paid, so the freight is struck on
  // an assumed quantity, pre-filled with what was dispatched and editable.
  const [cancelInv, setCancelInv] = useState<{ group: string; first: Row; lines: Row[] } | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelQty, setCancelQty] = useState<Record<string, string>>({})
  const [cancelling, setCancelling] = useState(false)
  const cancelFreightQty = (cancelInv?.lines || []).reduce(
    (t, l) => t + (Number(cancelQty[String(l.id)]) || 0),
    0
  )

  function openCancel(inv: { group: string; first: Row; lines: Row[] }): void {
    setCancelInv(inv)
    setCancelReason('')
    // Pre-filled with the dispatched figure: the whole load travelled unless the
    // user says otherwise. Unlike unloading, a number here is an assumption we
    // are making on the transporter's behalf, not a weighbridge reading, so it
    // is offered rather than demanded blank.
    setCancelQty(Object.fromEntries(inv.lines.map((l) => [String(l.id), String(Number(l.qty) || 0)])))
  }

  async function confirmCancel(): Promise<void> {
    if (!cancelInv) return
    if (!cancelReason.trim()) return void toast.error('Enter why the delivery was cancelled')
    const freightQty: Record<string, number | null> = {}
    for (const l of cancelInv.lines) {
      const raw = cancelQty[String(l.id)]
      const q = Number(raw)
      if (raw === '' || raw == null || !Number.isFinite(q) || q < 0) {
        return void toast.error(`Enter a valid freight qty for ${l.product_name}`)
      }
      freightQty[String(l.id)] = q
    }
    setCancelling(true)
    try {
      await window.api.sales.cancelDelivery(cancelInv.group, cancelReason.trim(), freightQty)
      toast.success(`Delivery cancelled — freight kept on ${formatNum(cancelFreightQty)} ${cancelInv.first.uom || 'MT'}`)
      setCancelInv(null)
      await load()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setCancelling(false)
    }
  }

  // ---- Full-invoice drawer (website only) --------------------------------
  // Read-only: it shows what the register already holds, plus the real audit
  // trail behind the invoice — nothing here writes.
  type DrawerInv = { group: string; first: Row; lines: Row[]; qty: number; net: number }
  const [drawer, setDrawer] = useState<DrawerInv | null>(null)
  const [activity, setActivity] = useState<{ what: string; when: string; kind: 'created' | 'in' | 'out' | 'edit' }[]>([])
  const [activityLoading, setActivityLoading] = useState(false)
  const [activityOpen, setActivityOpen] = useState(true)

  function openDrawer(inv: DrawerInv): void {
    setDrawer(inv)
    setActivity([])
    setActivityLoading(true)
    void (async () => {
      try {
        // Two real sources: the audit trail keyed by this invoice's group
        // (created / edited / cancelled …) and the gate register's own in and
        // out entries for it. Merged into one timeline, oldest first.
        const api = window.api as unknown as Record<string, any>
        const [hist, gate] = await Promise.all([
          api.access?.entityHistory?.('Sale', { key: inv.group, limit: 100 }).catch(() => []) ?? [],
          api.gate?.forRecord?.({ invoiceGroup: inv.group }).catch(() => ({ rows: [] })) ?? { rows: [] }
        ])
        const events: { what: string; when: string; kind: 'created' | 'in' | 'out' | 'edit' }[] = []
        for (const h of (hist || []) as Row[]) {
          const action = String(h.action || '')
          events.push({
            what: `${action}${h.username ? ` by ${h.username}` : ''}`,
            // The audit stamp is UTC; the gate's is Indian time — one clock.
            when: utcStampLocal(h.created_at),
            kind: /^created/i.test(action) ? 'created' : 'edit'
          })
        }
        // ONE GATE ROW IS THE WHOLE VISIT: entry_date/entry_time is when the
        // vehicle came in, out_date/out_time when it left. `direction` only
        // says which way the goods moved — a dispatch is 'out' from the moment
        // it arrives — so labelling the arrival time "gate out" put a lorry
        // that came in at 13:11 and left at 22:06 out of the gate at 13:11.
        for (const g of ((gate?.rows || []) as Row[])) {
          const tag = `${g.tanker_no ? ` — ${g.tanker_no}` : ''}${g.gate_entry_no ? ` (${g.gate_entry_no})` : ''}`
          const inAt = [String(g.entry_date || ''), String(g.entry_time || '')].filter(Boolean).join(' ')
          if (inAt) events.push({ what: `Tanker gate in${tag}`, when: inAt, kind: 'in' })
          const outAt = [String(g.out_date || ''), String(g.out_time || '')].filter(Boolean).join(' ')
          if (outAt) events.push({ what: `Tanker gate out${tag}`, when: outAt, kind: 'out' })
        }
        events.sort((a, b) => String(a.when).localeCompare(String(b.when)))
        setActivity(events)
      } finally {
        setActivityLoading(false)
      }
    })()
  }

  async function restoreInvoice(inv: { group: string; first: Row }): Promise<void> {
    try {
      await window.api.sales.unrejectInvoice(inv.group)
      toast.success('Invoice restored')
      await load()
    } catch (e) {
      toast.error(errText(e))
    }
  }

  // Website table re-skin: same forest/lime theme as SalesMobile.tsx's design
  // tokens (T.forest / T.lime), applied to the desktop-width table only on the
  // web build. __WEB__ is compiled out on desktop, so the app there keeps its
  // existing navy/amber look untouched.
  const tableHeaderClass = __WEB__
    ? 'bg-[#0B3D2E] [&_th]:h-[52px] [&_th]:text-[14px] [&_th]:font-extrabold [&_th]:text-white'
    : 'bg-[#1a2c56] [&_th]:text-white'
  const tableHeaderRowClass = __WEB__ ? 'border-0' : 'border-b-2 border-[#1a2c56]/30'
  const totalRowClass = __WEB__
    ? 'border-b-2 border-[#C7F03F] bg-[#F1F5EF] hover:bg-[#F1F5EF] [&_td]:h-[50px]'
    : 'border-b-2 border-amber-400 bg-amber-50 hover:bg-amber-50'
  const totalTextClass = __WEB__ ? 'text-[#0A1F17]' : 'text-amber-900'
  const totalMutedTextClass = __WEB__ ? 'text-[#5A6B62]' : 'text-amber-800/70'
  const tableCardClass = __WEB__
    ? 'overflow-x-auto rounded-l-[4px] border-y border-l border-[#D6E2D6] bg-white'
    : 'overflow-x-auto rounded-lg border bg-card'

  return (
    <div>
      {!formPage && (
      <>
      <div
        className={cn(
          'mb-4 flex flex-wrap items-center gap-3',
          // Sales Desktop handoff: white filter bar, 14px gap, taller controls.
          __WEB__ && 'gap-2.5 rounded-l-[4px] border-y border-l border-[#D6E2D6] bg-white px-4 py-2.5'
        )}
      >
        <div className={cn('relative w-full sm:w-72', __WEB__ && 'min-w-[190px] max-w-[340px] flex-1 sm:w-auto')}>
          <Search className={cn('pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2', __WEB__ ? 'text-[#8AA096]' : 'text-muted-foreground')} />
          <Input
            type="search"
            className={cn('h-9 pl-8', __WEB__ && 'h-9 rounded-[4px] border-[#C3D2C6] pl-9 text-[13px]')}
            placeholder="Search invoice no, customer, product, qty…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              'shrink-0 whitespace-nowrap text-[10px] font-semibold uppercase tracking-wide text-foreground/70',
              __WEB__ && 'text-[10.5px] font-extrabold tracking-[.13em] text-[#5A6B62]'
            )}
          >
            Date
          </span>
          <DatePicker value={dateFrom} onChange={(v) => setDateFrom(v || '')} max={dateTo || undefined} className={cn('h-8 w-[9.5rem] shrink-0 text-[11px]', __WEB__ && 'h-9 w-[8.25rem] rounded-[4px] border-[#C3D2C6] text-[12.5px]')} />
          <span className={cn('shrink-0 text-[10px] text-muted-foreground', __WEB__ && 'text-[12.5px] font-semibold text-[#5A6B62]')}>to</span>
          <DatePicker value={dateTo} onChange={(v) => setDateTo(v || '')} min={dateFrom || undefined} className={cn('h-8 w-[9.5rem] shrink-0 text-[11px]', __WEB__ && 'h-9 w-[8.25rem] rounded-[4px] border-[#C3D2C6] text-[12.5px]')} />
          {prodScope && (
            <button
              type="button"
              onClick={() => setProdScope(null)}
              title="Opened from the dashboard's Production till date — only the sales behind that line. Click to show every invoice in the dates."
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[4px] border border-[#C6DAF0] bg-[#EAF0FA] px-2.5 text-[11.5px] font-extrabold text-[#1B4E82]"
            >
              Production · {String(prodScope.label || '')}
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {dispatchedOn && (
            <button
              type="button"
              onClick={() => setDispatchedOn(null)}
              title="Opened from the dashboard — dispatched and moving stock only. Click to show every invoice in the dates."
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[4px] border border-[#C6DAF0] bg-[#EAF0FA] px-2.5 text-[11.5px] font-extrabold text-[#1B4E82]"
            >
              Dispatched on {formatDate(dispatchedOn)}
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            className={cn(
              'shrink-0 whitespace-nowrap text-[10px] font-semibold uppercase tracking-wide text-foreground/70',
              __WEB__ && 'text-[10.5px] font-extrabold tracking-[.13em] text-[#5A6B62]'
            )}
          >
            Product type
          </span>
          <MultiSelectFilter
            options={productTypes.map((t) => ({ value: t, label: t.toUpperCase() }))}
            value={productType}
            onApply={setProductType}
            allLabel="All product types"
            className={cn('h-9 w-[11.5rem] text-[12px]', __WEB__ && 'h-9 w-auto min-w-[150px] max-w-[230px] flex-1 rounded-[4px] border-[#C3D2C6] text-[12.5px] font-bold')}
          />
        </div>
        {!unloadOnly && !tdsOnly && (
          <Button
            variant="outline"
            size="sm"
            className={cn(
              'h-9 shrink-0 text-[12px]',
              // Alert red from the handoff's token table — the one control on
              // the bar that reports something wrong with the numbering.
              __WEB__ && 'h-9 rounded-[4px] border-transparent bg-[#D7263D] px-3 text-[12.5px] font-bold text-white hover:bg-[#bb1f33] hover:text-white'
            )}
            title="Which numbers the KRFL / KRFIN series has skipped, between the lowest and highest actually used"
            onClick={() => {
              setGapsOpen(true)
              void loadGaps()
            }}
          >
            <ListChecks className="h-3.5 w-3.5" /> Missing invoice nos
          </Button>
        )}
        {/* REJECTED: shown with the rest → hidden → only those. */}
        {!unloadOnly && !tdsOnly && (
          <button
            type="button"
            onClick={() => setRejView((v) => (v === 'show' ? 'hide' : v === 'hide' ? 'only' : 'show'))}
            title="Invoices the customer rejected — click: Shown → Hidden → Only"
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[4px] border px-3 text-[12.5px] font-bold',
              rejView === 'show' ? 'border-[#D6E2D6] bg-white text-[#33473E] hover:bg-[#F7FAF6]' : 'border-[#B3261E] bg-[#FDF0EE] text-[#B3261E]'
            )}
          >
            <Ban className="h-3.5 w-3.5" />
            Rejected {rejView === 'show' ? 'shown' : rejView === 'hide' ? 'hidden' : 'only'}
            <span className="rounded-full bg-[#FDF0EE] px-1.5 text-[11px] font-extrabold tabular-nums text-[#B3261E]">
              {invoices.filter((inv) => !!inv.first.rejected_at).length}
            </span>
          </button>
        )}
        {!unloadOnly && !tdsOnly && (
          <button
            type="button"
            onClick={() => setRetView((v) => (v === 'show' ? 'only' : v === 'only' ? 'hide' : 'show'))}
            title="Invoices billed to a supplier as a purchase return — click: Shown → Only → Hidden"
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[4px] border px-3 text-[12.5px] font-bold',
              retView === 'show' ? 'border-[#D6E2D6] bg-white text-[#33473E] hover:bg-[#F7FAF6]' : 'border-[#C98A1B] bg-[#FFF8E9] text-[#8A5300]'
            )}
          >
            <Undo2 className="h-3.5 w-3.5" />
            Purchase returns {retView === 'show' ? 'shown' : retView === 'hide' ? 'hidden' : 'only'}
            <span className="rounded-full bg-[#FFF8E9] px-1.5 text-[11px] font-extrabold tabular-nums text-[#8A5300]">
              {invoices.filter((inv) => !!inv.first.return_supplier_id).length}
            </span>
          </button>
        )}
        {/* CLEAR: once anything is filtered, one click puts every filter back (dates kept). */}
        {(Object.values(invCols).some((v) => v.length) || search || productType.length || rejView !== 'show' || retView !== 'show') && (
          <button
            type="button"
            onClick={() => {
              setInvCols({})
              setSearch('')
              setProductType([])
              setRejView('show')
              setRetView('show')
            }}
            title="Clear the column filters, search, product type and Rejected view (dates stay)"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[4px] border border-[#0B6B45] bg-[#E9F5EE] px-3 text-[12.5px] font-bold text-[#0B6B45] hover:bg-[#DCEFE3]"
          >
            <X className="h-3.5 w-3.5" /> Clear filters
          </button>
        )}
        {unloadOnly && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-medium text-sky-900">
            <Truck className="h-3.5 w-3.5 shrink-0" />
            Deliveries still out — record what was received on unloading
          </span>
        )}
        {tdsOnly && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-900">
            <Percent className="h-3.5 w-3.5 shrink-0" />
            Invoices missing the customer's TDS — book what was deducted
          </span>
        )}
        {!unloadOnly && !tdsOnly && (
        <ExcelButton
          className="ml-auto"
          filename={`sales-invoices-${todayISO()}`}
          sheetName="Sales invoices"
          title="Sales invoices"
          columns={[
            { header: 'Date', key: 'date', value: (r) => formatDate(r.first.sale_date) },
            { header: 'Invoice no', key: 'inv', value: (r) => r.first.invoice_no || '' },
            { header: 'Customer', key: 'cust', value: (r) => r.first.customer || '' },
            { header: 'Items', key: 'items', value: (r) => r.lines.map((l: Row) => l.product_name).join(', ') },
            { header: 'Qty', key: 'qty', align: 'right', numFmt: '#,##0.000', value: (r) => Number(r.qty) || 0 },
            { header: 'Invoice total', key: 'net', align: 'right', numFmt: '#,##0.00', value: (r) => Number(r.net) || 0 },
            { header: 'Stage', key: 'stage', value: (r) => stageInfo(r.first).label }
          ]}
          rows={filteredInvoices}
        />
        )}
      </div>
      <div className={tableCardClass}>
        <Table className={unloadOnly ? 'min-w-[720px]' : tdsOnly ? 'min-w-[860px]' : 'min-w-[1040px]'}>
          {/* The dark fill belongs on the THEAD, not the row: TableHeader
              carries [&_tr:hover]:bg-transparent (so a header never lights up
              like a data row), and that descendant selector out-specifies any
              hover: class on the row itself — which made the row go
              transparent on hover and show the white card through it. */}
          <TableHeader className={tableHeaderClass}>
            <TableRow className={tableHeaderRowClass}>
              {INV_COLUMNS.map((c) => (
                <TableHead
                  key={c.key}
                  aria-sort={invSort.ariaSort(c.key)}
                  className={cn(
                    c.key === 'invoice_no' && 'w-[150px]',
                    c.key === 'qty' && 'w-[110px] text-right',
                    c.key === 'net' && 'w-[140px] text-right',
                    c.key === 'freight' && 'w-[130px]',
                    // Capped so a long item list wraps inside its own column
                    // instead of stretching the row past one screen.
                    __WEB__ && c.key === 'items' && 'w-[260px]',
                    // The desk has four columns and no Actions, so Dispatch
                    // carries the only control and is pulled to the right —
                    // otherwise Items stretches and leaves a lane of white
                    // space between the item and the button that acts on it.
                    c.key === 'dispatch' && (unloadOnly ? 'w-[240px] text-right' : 'w-[220px]'),
                    unloadOnly && c.key === 'customer' && 'w-[260px]',
                    unloadOnly && c.key === 'items' && 'w-auto'
                  )}
                >
                  <span
                    className={cn(
                      'inline-flex items-center gap-1',
                      (c.key === 'qty' || c.key === 'net' || (unloadOnly && c.key === 'dispatch')) &&
                        'flex-row-reverse'
                    )}
                  >
                    <ColumnFilter
                      label={c.label}
                      options={invColOptions(c.key)}
                      value={invCols[c.key] ?? []}
                      onDark
                      onApply={(v) => setInvCols((p) => ({ ...p, [c.key]: v }))}
                      align={
                        c.key === 'qty' || c.key === 'net' || (unloadOnly && c.key === 'dispatch') ? 'end' : 'start'
                      }
                    />
                    {/* Beside the funnel, not around it: sorting and filtering
                        are two questions, and a button inside a button is not
                        a thing a browser will honour anyway. */}
                    <button
                      type="button"
                      aria-label={`Sort by ${c.label}`}
                      title={
                        invSort.key !== c.key
                          ? `Sort by ${c.label}`
                          : invSort.dir === 'asc'
                            ? `${c.label} — smallest first. Click to turn it round`
                            : `${c.label} — largest first. Click to clear the sort`
                      }
                      onClick={() => invSort.toggle(c.key)}
                      className={cn(
                        'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] hover:bg-white/15',
                        invSort.key === c.key ? 'text-[#C7F03F]' : 'text-white/45'
                      )}
                    >
                      {invSort.key === c.key ? (
                        invSort.dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
                      ) : (
                        <ChevronsUpDown className="h-3 w-3" />
                      )}
                    </button>
                  </span>
                </TableHead>
              ))}
              {!unloadOnly && !tdsOnly && <TableHead className="w-[84px] text-right">Actions</TableHead>}
              {tdsOnly && <TableHead className="w-[230px] text-right">TDS due</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Totals for exactly the rows the filters left — sits under the
                header so the figure is read before scrolling, not after. */}
            {!loading && !unloadOnly && !tdsOnly && filteredInvoices.length > 0 && (
              <TableRow className={totalRowClass}>
                <TableCell className={cn('font-semibold', totalTextClass)}>
                  Total
                  <span className={cn('ml-1.5 font-normal', totalMutedTextClass)}>
                    ({filteredInvoices.length} invoice{filteredInvoices.length === 1 ? '' : 's'})
                  </span>
                </TableCell>
                <TableCell />
                <TableCell />
                {/* Summed BY UNIT, off the lines rather than the invoices.
                    A carton is not a tonne, and adding the two gave a
                    tonnage that was 162 too high the moment one PCS item was
                    invoiced. Reads as one figure while the book is all MT,
                    which is nearly always. */}
                {/* Mixed units: one plain figure, deliberately unlabelled —
                    three groups side by side (11,179.44 MT · 2,297.18 PCS ·
                    526.04 KG) crowded the cell, and no single unit is true of
                    a sum across units anyway. The breakdown stays on hover.

                    ONE unit in view — because the register holds only that
                    unit, or because the Qty funnel was narrowed to it — and
                    the total says so, since then the unit IS true of it. */}
                {(() => {
                  const by = new Map<string, number>()
                  for (const inv of filteredInvoices)
                    for (const r of inv.lines) {
                      const u = String(r.uom || 'MT').toUpperCase()
                      by.set(u, (by.get(u) || 0) + (Number(r.qty) || 0))
                    }
                  const parts = [...by.entries()].sort((a, b) => b[1] - a[1])
                  const total = parts.reduce((t, [, q]) => t + q, 0)
                  const only = parts.length === 1 ? parts[0][0] : ''
                  return (
                    <TableCell
                      className={cn('text-right font-semibold tabular-nums', totalTextClass, __WEB__ && 'text-[14.5px] font-bold')}
                      title={parts.map(([u, q]) => `${formatNum(q)} ${u}`).join(' · ')}
                    >
                      {formatNum(total)}
                      {!!only && <span className="ml-1 text-[10.5px] font-semibold opacity-70">{only}</span>}
                    </TableCell>
                  )
                })()}
                <TableCell className={cn('text-right font-semibold tabular-nums', totalTextClass, __WEB__ && 'text-[15px] font-bold tracking-[-0.02em]')}>
                  {formatINR(filteredInvoices.reduce((t, inv) => t + (Number(inv.net) || 0), 0))}
                </TableCell>
                <TableCell />
                <TableCell />
                <TableCell />
              </TableRow>
            )}
            {loading ? (
              <TableRow><TableCell colSpan={colCount} className="py-10 text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : filteredInvoices.length === 0 ? (
              <TableRow><TableCell colSpan={colCount} className="py-10 text-center text-muted-foreground">
                {tdsOnly
                  ? 'No invoice is missing its customer TDS.'
                  : unloadOnly
                  ? 'Nothing waiting to be received — every delivery in this period has been unloaded.'
                  : invoices.length === 0 ? 'No sales yet.' : 'No sales in this period / search.'}
              </TableCell></TableRow>
            ) : (
              pagedInvoices.map((inv) => {
                const stg = stageInfo(inv.first)
                const exTerm = String(inv.first.freight_term || 'FREIGHT_ON_GOODS') !== 'DLD'
                const idx = DISPATCH_STAGES.findIndex((x) => x.value === stg.value)
                const prevStage = idx > 0 ? DISPATCH_STAGES[idx - 1] : null
                const nextStage = idx < DISPATCH_STAGES.length - 1 ? DISPATCH_STAGES[idx + 1] : null
                const untracked = Number(inv.first.track_stock) === 0
                const isOpen = !!expanded[inv.group]
                // Every unloaded line of this invoice that has something to
                // say about its delivery. It hangs off the FOR tag — one place
                // to look, rather than a figure on the invoice row repeated on
                // each line beneath it.
                const invSh = invoiceShortages(inv.lines, defaultShortagePct)
                const shortLines: ShortageLine[] = inv.lines
                  .map((r, ri) => ({
                    product: String(r.product_name || 'Item'),
                    uom: String(r.uom || ''),
                    s: invSh[ri]
                  }))
                  .filter((l) => l.s.applies && l.s.shortage > 0.0000005)
                const invDue = shortLines.reduce((t, l) => t + (l.s.within ? 0 : l.s.deductible), 0)
                return (
                  <Fragment key={inv.group}>
                    <TableRow
                      className={unloadOnly || tdsOnly ? undefined : 'cursor-pointer'}
                      onClick={unloadOnly || tdsOnly ? undefined : () => setExpanded((p) => ({ ...p, [inv.group]: !p[inv.group] }))}
                      onClickCapture={(e) => otherCoClick(e, inv.first)}
                      title={allCos && Number(inv.first.company_id) !== Number(coCtx.companyId) ? `${inv.first.company_name} — click to open it in that company` : undefined}
                    >
                      {/* DATE / INVOICE: the date, the number in its own box,
                          then one line of chips — the TDS and the tags. */}
                      <TableCell className="align-top">
                        <div className="flex items-start gap-1.5">
                          <span className="mt-[3px] w-3.5 flex-none">
                            {unloadOnly || tdsOnly ? null : isOpen ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
                          </span>
                          <div className="min-w-0">
                            <div className={cn('whitespace-nowrap', __WEB__ && 'text-[14px] font-bold tracking-[-0.01em] text-[#0A1F17]')}>{formatDate(inv.first.sale_date)}</div>
                            <div className="mt-1">
                              <span
                                className={cn(
                                  'doc-ref inline-block max-w-full truncate rounded-[3px] border border-[#DCE7DB] bg-[#F4F7F2] px-1.5 py-px text-xs text-muted-foreground',
                                  __WEB__ && 'text-[12px] font-bold text-[#33473E]'
                                )}
                                title={String(inv.first.invoice_no || '')}
                              >
                                {inv.first.invoice_no || '—'}
                              </span>
                              {allCos && (
                                <CompanyTag id={inv.first.company_id} name={inv.first.company_name} className="ml-1" />
                              )}
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                              {supplyOf(inv.first) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSupplyAsk(Number(supplyOf(inv.first)?.side === 'sale' ? inv.first.id : supplyOf(inv.first)?.sale_id))
                                  }
                                  title={
                                    supplyOf(inv.first)?.side === 'sale'
                                      ? `Bought from our own company under ${String(supplyOf(inv.first)?.supply_invoice_no || '')} — click to see or remove it`
                                      : `The transfer behind ${String(supplyOf(inv.first)?.sale_invoice_no || '')} (an outside sale of the buying company)`
                                  }
                                  className="rounded-[3px] border border-[#C6DAF0] bg-[#EAF0FA] px-1.5 text-[10.5px] font-extrabold leading-[18px] text-[#1B4E82] hover:border-[#1B4E82]"
                                >
                                  {supplyOf(inv.first)?.side === 'sale'
                                    ? `From ${String(supplyOf(inv.first)?.supply_invoice_no || '')}`
                                    : `For ${String(supplyOf(inv.first)?.sale_invoice_no || '')}`}
                                </button>
                              )}
                              {tdsOf(inv.first)?.none && (
                                <button
                                  type="button"
                                  title="The customer deducted no TDS on this invoice — click to change"
                                  onClick={() => setTdsAsk({ id: Number(inv.first.id), afterSave: false })}
                                  className="inline-flex items-stretch overflow-hidden rounded-[3px] border border-[#BFE3CB] text-[10.5px] font-bold leading-[18px] hover:border-[#0B6B45]"
                                >
                                  <span className="bg-[#0B6B45] px-1.5 text-[9.5px] font-extrabold uppercase tracking-[.06em] text-white">TDS</span>
                                  <span className="bg-[#E9F5EE] px-1.5 tabular-nums text-[#0B6B45]">₹0</span>
                                </button>
                              )}
                              {tdsOf(inv.first) && !tdsOf(inv.first)?.none && (
                                <button
                                  type="button"
                                  title={`TDS ${formatINR(Number(tdsOf(inv.first)?.amount))} — Journal ${tdsOf(inv.first)?.vch_no || ''} to ${tdsOf(inv.first)?.ledger}${tdsOf(inv.first)?.edited ? ' · typed, not the slab figure' : ''}`}
                                  onClick={() => setTdsAsk({ id: Number(inv.first.id), afterSave: false })}
                                  className="inline-flex items-stretch overflow-hidden rounded-[3px] border border-[#E3C58C] text-[10.5px] font-bold leading-[18px] hover:border-[#C2700A]"
                                >
                                  <span className="bg-[#9A5A06] px-1.5 text-[9.5px] font-extrabold uppercase tracking-[.06em] text-white">TDS</span>
                                  <span className="bg-[#FFF6E5] px-1.5 tabular-nums text-[#7A4A05]">{formatINR(Number(tdsOf(inv.first)?.amount))}</span>
                                  {tdsOf(inv.first)?.edited && <span className="border-l border-[#E3C58C] bg-white px-1 text-[9.5px] text-[#9A5A06]">edited</span>}
                                </button>
                              )}
                              {/* A customer who deducts TDS, and none booked on this invoice yet. */}
                              {!tdsOf(inv.first) &&
                                !inv.first.rejected_at &&
                                Number(customers.find((c) => Number(c.id) === Number(inv.first.customer_id))?.tds_pct) > 0 && (
                                  <button
                                    type="button"
                                    title="No TDS booked on this invoice yet — click to enter what the customer deducted"
                                    onClick={() => setTdsAsk({ id: Number(inv.first.id), afterSave: false })}
                                    className="rounded-[3px] border border-dashed border-rose-300 bg-white px-1.5 text-[10.5px] font-bold leading-[18px] text-rose-700 hover:bg-rose-50"
                                  >
                                    No TDS
                                  </button>
                                )}
                              {/* Tagging it is not opening it, so the row's click stops here. */}
                              <TagPicker
                                entity="sale"
                                refId={String(inv.group)}
                                tags={invTags.tagsOf(String(inv.group))}
                                onChanged={(next) => invTags.setFor(String(inv.group), next)}
                                compact
                              />
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      {/* CUSTOMER: the name, then one row of badges about the bill. */}
                      <TableCell className="align-top">
                        <div className={cn('truncate font-medium', __WEB__ && 'text-[14.5px] font-bold tracking-[-0.015em] text-[#0A1F17]')} title={inv.first.customer || ''}>
                          {inv.first.customer || '—'}
                        </div>
                        {(!!inv.first.return_supplier_id || !!inv.first.onward_from || !!inv.first.rejected_at || !!commentsOf.get(String(inv.group))?.length) && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {!!commentsOf.get(String(inv.group))?.length && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setCommentInv({ group: String(inv.group), first: inv.first })
                                  setCommentText('')
                                }}
                                title={`Latest: ${String(commentsOf.get(String(inv.group))![0].body)} — click for all comments`}
                                className="inline-flex max-w-[260px] items-center gap-1 rounded-[3px] border border-[#B9D3F0] bg-[#EAF2FC] px-1.5 text-[10.5px] font-bold leading-[18px] text-[#1B4E82] hover:bg-[#DCEAFA]"
                              >
                                <MessageSquare className="h-3 w-3 shrink-0" />
                                <span className="truncate">{commentsOf.get(String(inv.group))!.length} · {String(commentsOf.get(String(inv.group))![0].body)}</span>
                              </button>
                            )}
                            {inv.first.rejected_at && (
                              <span
                                className="inline-flex items-center gap-1 rounded-[3px] border border-[#F0C9C4] bg-[#FDECEA] px-1.5 text-[10.5px] font-bold leading-[18px] text-[#B3261E]"
                                title={inv.first.rejected_reason || ''}
                              >
                                <Ban className="h-3 w-3 shrink-0" /> Rejected{inv.first.rejected_reason ? ` · ${String(inv.first.rejected_reason)}` : ''}
                              </span>
                            )}
                            {!!inv.first.return_supplier_id && (
                              <span
                                className="inline-flex items-center rounded-[3px] border border-[#F1D9A6] bg-[#FFF8E9] px-1.5 text-[10.5px] font-bold leading-[18px] text-[#8A5300]"
                                title="Billed to a supplier as a purchase return — it comes off what we owe them"
                              >
                                Purchase return
                              </span>
                            )}
                            {/* Raised by itself when a trading tanker was emptied — which one. */}
                            {inv.first.onward_from &&
                              (() => {
                                const [tk, pur, sup, emptied, qty, orderId, orderCo] = String(inv.first.onward_from).split('|')
                                const go = onOpenOrder && Number(orderId) ? (): void => onOpenOrder(Number(orderId), Number(orderCo) || undefined) : null
                                return (
                                  <button
                                    type="button"
                                    disabled={!go}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      go?.()
                                    }}
                                    className="inline-flex max-w-full items-center gap-1 truncate rounded-[3px] border border-[#C6DAF0] bg-[#F4F8FD] px-1.5 text-[10.5px] font-bold leading-[18px] text-[#1B4E82] enabled:hover:border-[#1B4E82] enabled:hover:bg-[#EAF0FA]"
                                    title={`Raised automatically when tanker ${tk} was emptied${emptied ? ` on ${formatDate(emptied)}` : ''}${qty ? ` (${qty} MT received)` : ''} — purchase ${pur || '—'}${sup ? ` from ${sup}` : ''}. Taking the tanker back from Empty removes this sale.${go ? ' Click to open the purchase.' : ''}`}
                                  >
                                    <Truck className="h-3 w-3 flex-none" />
                                    <span className="truncate">
                                      {tk}
                                      {pur ? ` · ${pur}` : ''}
                                    </span>
                                  </button>
                                )
                              })()}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="text-sm">{inv.lines.length} item{inv.lines.length > 1 ? 's' : ''}</div>
                        <div className={cn('text-xs text-muted-foreground', __WEB__ ? 'whitespace-normal break-words' : 'truncate')} title={inv.lines.map((r) => r.product_name).join(', ')}>
                          {inv.lines.map((r) => r.product_name).join(', ')}
                        </div>
                      </TableCell>
                      {tdsOnly && (
                        <TableCell className={cn('align-top text-right tabular-nums', __WEB__ && 'text-[14.5px] font-bold tracking-[-0.02em]')}>
                          {formatINR(inv.lines.reduce((t, r) => t + (Number(r.amount) || 0), 0))}
                        </TableCell>
                      )}
                      {!unloadOnly && !tdsOnly && (
                        <>
                      {/* The unit beside every figure, not only on the total
                          row. Read down this column and 33.475 against 162 is
                          two tonnes and a carton count — identical as bare
                          numbers, and the one thing that tells them apart was
                          missing from every row. */}
                      <TableCell className={cn('align-top text-right tabular-nums', __WEB__ && 'text-[14px] font-semibold')}>
                        {[...inv.qtyByUom.entries()]
                          .sort((a, b) => b[1] - a[1])
                          .map(([u, q]) => (
                            <span key={u} className="ml-2 whitespace-nowrap first:ml-0">
                              {formatNum(q)}
                              <span className="ml-1 text-[10.5px] font-semibold opacity-70">{u}</span>
                            </span>
                          ))}
                        {inv.qtyByUom.size === 0 ? formatNum(0) : null}
                      </TableCell>
                      <TableCell className={cn('align-top text-right tabular-nums', __WEB__ && 'text-[14.5px] font-bold tracking-[-0.02em]')}>{formatINR(inv.net)}</TableCell>
                      <TableCell className="align-top">
                        {(() => {
                          // The tag itself, in three states: an Ex sale, a
                          // delivered one with nothing to answer for, and a
                          // delivered one carrying a claim. The last is tinted
                          // and marked, but it stays a tag — the amount lives
                          // behind it rather than beside it, so the column does
                          // not grow a second line and wrap.
                          const tag = (
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
                                exTerm
                                  ? 'bg-slate-200 text-slate-700'
                                  : invDue > 0
                                    ? 'bg-rose-100 text-rose-800 ring-1 ring-inset ring-rose-300'
                                    : 'bg-sky-100 text-sky-800',
                                !exTerm && shortLines.length > 0 && 'underline decoration-dotted underline-offset-2'
                              )}
                            >
                              {exTerm ? 'Ex' : 'FOR'}
                              {invDue > 0 && <AlertTriangle className="h-2.5 w-2.5" />}
                            </span>
                          )
                          // The vehicle that carried it out, from the gate register.
                          const tankerNote = inv.first.gate_vehicle_no ? ` · Tanker ${String(inv.first.gate_vehicle_no)}` : ' · Tanker not through the gate yet'
                          if (exTerm || !shortLines.length) {
                            // A HOVER CARD, NOT THE BROWSER'S TITLE — which took a
                            // second to appear and was easy to miss. The vehicle
                            // that carried the load, from the gate register.
                            const veh = String(inv.first.gate_vehicle_no || '').trim()
                            const kv = (k: string, v: React.ReactNode): React.JSX.Element => (
                              <div className="flex items-baseline justify-between gap-4">
                                <span className="text-[10px] font-bold uppercase tracking-[.08em] text-[#8FBFA8]">{k}</span>
                                <span className="text-right text-[12.5px] font-bold text-white">{v}</span>
                              </div>
                            )
                            return (
                              <Tooltip delayDuration={80}>
                                <TooltipTrigger asChild>
                                  <span className="cursor-help">
                                    {tag}
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="left" className="w-[260px] max-w-none !rounded-[8px] !bg-[#0B3D2E] !px-3.5 !py-3 shadow-xl">
                                  <div className="mb-2 flex items-center gap-2 border-b border-white/10 pb-2">
                                    <Truck className="h-4 w-4 flex-none text-[#C7F03F]" />
                                    <div className="min-w-0">
                                      <div className="text-[12.5px] font-extrabold text-white">{exTerm ? 'Ex — customer lifts' : 'FOR — we deliver'}</div>
                                      <div className="text-[10.5px] font-semibold text-[#8FBFA8]">
                                        {exTerm ? 'No freight of ours on this bill' : 'We pay the transporter'}
                                      </div>
                                    </div>
                                  </div>
                                  <div className="grid gap-1.5">
                                    {kv('Tanker', veh ? <span className="tabular-nums tracking-[.02em] text-[#C7F03F]">{veh}</span> : <span className="font-semibold text-[#8FBFA8]">Not through the gate yet</span>)}
                                    {!!inv.first.gate_entry_no && kv('Gate entry', String(inv.first.gate_entry_no))}
                                    {!exTerm && !!inv.first.transporter_name && kv('Transporter', String(inv.first.transporter_name))}
                                  </div>
                                </TooltipContent>
                              </Tooltip>
                            )
                          }
                          // THE CREDIT NOTE THAT SETTLED IT: linked notes in green,
                          // or "Link CN" while any shortage stands — the customer
                          // is credited all of it, tolerance or not.
                          const custDue = Math.round(shortLines.reduce((t, l) => t + l.s.shortage * l.s.rate, 0) * 100) / 100
                          const cns = shortNotesOf(inv.first)
                          const cnTotal = cns.reduce((t, x) => t + (Number(x.amount) || 0), 0)
                          const openCn = (e: React.MouseEvent): void => {
                            e.stopPropagation()
                            setShortAsk({
                              saleId: Number(inv.first.id),
                              invoiceNo: String(inv.first.invoice_no || ''),
                              customer: String(inv.first.customer_master || inv.first.customer || ''),
                              due: custDue,
                              cn: shortageAskFor(inv)?.cn,
                              others: shortageAskFor(inv)?.others
                            })
                          }
                          return (
                            <div className="flex flex-col items-start gap-1">
                              <ShortageWorkings lines={shortLines}>
                                <span
                                  title={
                                    invDue > 0
                                      ? `Short beyond the agreed tolerance — ${formatINR(invDue)} deductible. Hover or click for the workings.${tankerNote}`
                                      : `Delivered short but within tolerance — hover or click for the workings${tankerNote}`
                                  }
                                >
                                  {tag}
                                </span>
                              </ShortageWorkings>
                              {cns.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={openCn}
                                  title={`Shortage settled by ${cns.map((x) => `${String(x.code || x.vch_no)} ${formatINR(Number(x.amount))}`).join(', ')} — click to change`}
                                  className="whitespace-nowrap rounded-[3px] border border-emerald-300 bg-emerald-50 px-1 text-[10px] font-semibold text-emerald-800"
                                >
                                  {cns.length === 1 ? String(cns[0].code || cns[0].vch_no) : `${cns.length} CNs`} {formatINR(cnTotal)}
                                </button>
                              ) : custDue > 0 ? (
                                <button
                                  type="button"
                                  onClick={openCn}
                                  title={`Credit the customer for the ${formatINR(custDue)} shortage — the customer has no tolerance`}
                                  className="whitespace-nowrap rounded-[3px] border border-rose-300 bg-white px-1 text-[10px] font-semibold text-rose-700 hover:bg-rose-50"
                                >
                                  Link CN
                                </button>
                              ) : null}
                            </div>
                          )
                        })()}
                        {(() => {
                          const why = [...new Set(inv.lines.map((l) => String(l.freight_rejected || '')).filter(Boolean))].join(', ')
                          return why ? (
                            <span
                              className="mt-1.5 flex w-fit cursor-help items-center gap-1 whitespace-nowrap rounded-full border border-[#F0D6D4] bg-[#FDF3F2] px-2 py-[2px] text-[10px] font-extrabold uppercase tracking-[.05em] text-[#B3261E]"
                              title={`Transporter freight rejected in Accounting → Fr. outward working — never to be billed\nReason: ${String(why)}`}
                            >
                              <Ban className="h-3 w-3" /> Fr. rejected
                            </span>
                          ) : null
                        })()}
                      </TableCell>
                        </>
                      )}
                      {!tdsOnly && (
                      <TableCell className="align-top" onClick={(e) => e.stopPropagation()}>
                        {/* A refused consignment has no next stage.
                            The stepper was still offered on one — In transit,
                            then Unloaded — so a load the customer had sent
                            back could be walked forward to "delivered", and
                            the register would then hold an invoice that was
                            both Rejected and Unloaded. Whatever stage it had
                            reached when it was refused is where it stops; the
                            way out is Restore, on the row menu, which is
                            deliberate rather than one tap away. */}
                        {inv.first.rejected_at ? (
                          <div className="flex items-center justify-end gap-2">
                            <Badge
                              variant="destructive"
                              className={cn('min-w-[76px] justify-center gap-1', __WEB__ && '!rounded-[3px] !border !border-[#F0D6D4] !bg-[#FDF3F2] !px-2 !py-1 !text-[11px] !font-extrabold !text-[#B3261E]')}
                              title={String(inv.first.rejected_reason || 'Rejected by the customer')}
                            >
                              <Ban className="h-3 w-3" /> Rejected
                            </Badge>
                            {/* Where it had got to when it was refused — the
                                fact does not stop being true, it just stops
                                moving. */}
                            {!exTerm && stg.value !== 'pending' ? (
                              <span className="whitespace-nowrap text-[11px] font-semibold text-[#8FA79B]">
                                stopped at {stg.label.toLowerCase()}
                              </span>
                            ) : null}
                          </div>
                        ) : unloadOnly ? (
                          // One action, and only once the load has actually left:
                          // an invoice still Pending has not been dispatched, so
                          // there is nothing to receive against it yet.
                          <div className="flex items-center justify-end gap-2">
                            <Badge variant={stg.badge} className="min-w-[76px] justify-center">{stg.label}</Badge>
                            {stg.value === 'unloaded' ? (
                              // Arrived short: the desk maps the credit note
                              // raised for it. Link only — no amounts here.
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 border-rose-300 px-2 text-xs text-rose-700"
                                onClick={async () => {
                                  // The same window as the full desk: the shortage, Create, and the
                                  // customer's other invoices. This desk's rows carry no rates, so the
                                  // server works the figures out (only for a login allowed to raise it);
                                  // otherwise the window opens to link only.
                                  const base = {
                                    saleId: Number(inv.first.id),
                                    invoiceNo: String(inv.first.invoice_no || ''),
                                    customer: String(inv.first.customer_master || inv.first.customer || ''),
                                    due: 0
                                  }
                                  const got = await window.api.sales.shortageCnInfo(Number(inv.first.id)).catch(() => null)
                                  setShortAsk(got ? ({ ...base, ...got, customer: base.customer } as ShortageAsk) : base)
                                }}
                              >
                                Link CN
                              </Button>
                            ) : stg.value === 'pending' ? (
                              <span className="text-[11px] text-muted-foreground">Not dispatched yet</span>
                            ) : (
                              <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => openUnload(inv)}>
                                <Truck className="h-3.5 w-3.5" /> Record received
                              </Button>
                            )}
                          </div>
                        ) : exTerm ? (
                          <span className="flex h-7 items-center gap-1 text-xs font-medium text-emerald-600" title="Customer lifts — no dispatch tracking">
                            <Check className="h-3.5 w-3.5" /> Done
                          </span>
                        ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={!prevStage}
                            onClick={() => prevStage && changeInvoiceStage(inv.group, prevStage.value)}
                            title={prevStage ? `Back to ${prevStage.label}` : 'At the first stage'}
                            className="flex h-7 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted disabled:opacity-30"
                          >
                            <ChevronLeft className="h-4 w-4" />
                          </button>
                          <Badge variant={stg.badge} className="min-w-[76px] justify-center">{stg.label}</Badge>
                          {nextStage ? (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-7 gap-1 px-2 text-xs"
                              title={`Mark ${nextStage.label}`}
                              onClick={() =>
                                nextStage.value === 'unloaded'
                                  ? openUnload(inv)
                                  : void changeInvoiceStage(inv.group, nextStage.value)
                              }
                            >
                              {nextStage.label}<ChevronRight className="h-3.5 w-3.5" />
                            </Button>
                          ) : (
                            <span className="flex items-center gap-0.5 pl-1 text-xs font-medium text-emerald-600" title="Delivered"><Check className="h-3.5 w-3.5" /> Done</span>
                          )}
                        </div>
                        )}
                        {untracked && !unloadOnly && <div className="mt-1 text-[10px] font-medium uppercase tracking-wide text-orange-600">Off-stock</div>}
                      </TableCell>
                      )}
                      {/* The TDS desk's one action: what is due under the
                          customer's slab, and Book TDS. */}
                      {tdsOnly && (
                        <TableCell className="align-top text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-2">
                            <span className={cn('tabular-nums', __WEB__ && 'text-[14px] font-bold')}>{formatINR(Number(inv.first.tds_due) || 0)}</span>
                            <Button size="sm" className="h-7 gap-1 px-2 text-xs" onClick={() => setTdsAsk({ id: Number(inv.first.id), afterSave: false })}>
                              <Percent className="h-3.5 w-3.5" /> Book TDS
                            </Button>
                          </div>
                        </TableCell>
                      )}
                      {!unloadOnly && !tdsOnly && (
                      <TableCell className="align-top text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-end gap-1">
                          {__WEB__ && (
                            <button
                              type="button"
                              title="Open full invoice"
                              onClick={() => openDrawer(inv)}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[3px] border border-[#D6E2D6] text-[#33473E] transition-colors hover:bg-[#EAF0E9]"
                            >
                              <Maximize2 className="h-4 w-4" />
                            </button>
                          )}
                          <RowActions
                            actions={[
                              ...(inv.first.rejected_at
                                ? [
                                    {
                                      label: 'Restore — back to the active list',
                                      icon: RotateCcw,
                                      onClick: () => void restoreInvoice(inv)
                                    }
                                  ]
                                : [
                                    // Only a FOR delivery still on the road has a
                                    // journey to call off; an Ex sale leaves with
                                    // the customer at invoicing.
                                    ...(exTerm || stg.value === 'unloaded'
                                      ? []
                                      : [
                                          {
                                            label: 'Cancel delivery — called off in transit',
                                            icon: Truck,
                                            onClick: () => openCancel(inv)
                                          }
                                        ]),
                                    // At any stage — a load can be refused at the
                                    // customer's gate after it was weighed in.
                                    {
                                      label: 'Reject — customer refused it',
                                      icon: Ban,
                                      onClick: () => { setRejectInv(inv); setRejectReason('') }
                                    },
                                    {
                                      label: `Comments — notes on this invoice${commentsOf.get(String(inv.group))?.length ? ` (${commentsOf.get(String(inv.group))!.length})` : ''}`,
                                      icon: MessageSquare,
                                      onClick: () => { setCommentInv({ group: String(inv.group), first: inv.first }); setCommentText('') }
                                    },
                                    // The oil came from our own other company: the transfer behind this sale.
                                    ...(Number(inv.first.is_interco) !== 1 && !inv.first.return_supplier_id
                                      ? [
                                          {
                                            label: supplyOf(inv.first)
                                              ? `Inter-company transfer — ${String(supplyOf(inv.first)?.supply_invoice_no || 'view')}`
                                              : 'Inter-company transfer — bought from our own company',
                                            icon: Truck,
                                            onClick: () => setSupplyAsk(Number(inv.first.id))
                                          }
                                        ]
                                      : [])
                                  ]),
                              // Only on a delivered load that has actually left:
                              // there is nothing weighed in at the far end of an
                              // Ex sale, and nothing at all on one still pending.
                              ...(!exTerm && stg.value !== 'pending'
                                ? [
                                    {
                                      label:
                                        stg.value === 'unloaded'
                                          ? 'Received qty — correct what was weighed in'
                                          : 'Record received — mark it unloaded',
                                      icon: Truck,
                                      onClick: () => openUnload(inv)
                                    }
                                  ]
                                : []),
                              { label: 'Gate entries — what left the barrier', icon: DoorOpen, onClick: () => setGateInv(inv) },
                              { label: 'Edit invoice', icon: Pencil, onClick: () => openEditInvoice(inv) },
                              {
                                label: tdsOf(inv.first) ? 'Customer TDS — posted, view or change' : 'Customer TDS — post what they deducted',
                                icon: Percent,
                                onClick: () => setTdsAsk({ id: Number(inv.first.id), afterSave: false })
                              },
                              { label: 'History — who did what', icon: History, onClick: () => openHistory(inv) },
                              ...(__WEB__ && canSeeLedgers
                                ? [
                                    {
                                      label: 'Ledger posting — what it put in the books',
                                      icon: BookOpen,
                                      onClick: () => openPostings(inv)
                                    }
                                  ]
                                : []),
                              { label: 'Delete invoice', icon: Trash2, danger: true, onClick: () => delInvoice(inv) }
                            ]}
                          />
                        </div>
                      </TableCell>
                      )}
                    </TableRow>
                    {/* Website: the handoff's expanded panel — one full-width
                        row holding a line-items card and a side column, rather
                        than the desktop app's line-per-row breakdown (which
                        stays exactly as it was, below). */}
                    {__WEB__ && !unloadOnly && !tdsOnly && isOpen && (() => {
                      return (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={colCount} className="border-b border-[#E4ECE3] bg-[#F7FAF6] p-0">
                            <div className="flex flex-wrap gap-5 px-8 py-4">
                              <div className="min-w-[320px] flex-1">
                                <div className="mb-2 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#7C9188]">
                                  Line items
                                </div>
                                <div className="overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
                                  <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_90px_120px_140px_150px] items-center bg-[#EAF0E9] text-[11px] font-extrabold uppercase tracking-[.08em] text-[#33473E]">
                                    <div className="px-3 py-2.5">Product</div>
                                    <div className="px-3 py-2.5">Bargain no</div>
                                    <div className="px-3 py-2.5 text-right">Qty</div>
                                    <div className="px-3 py-2.5 text-right">Rate</div>
                                    <div className="px-3 py-2.5 text-right">Taxable</div>
                                    <div className="px-3 py-2.5 text-right">Amount</div>
                                  </div>
                                  {inv.lines.map((r) => (
                                    <div
                                      key={r.id as number}
                                      className={cn('grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_90px_120px_140px_150px] items-center border-b border-[#EAF0E9] text-[13.5px] last:border-0')}
                                    >
                                      <div className="truncate px-3 py-2.5 font-bold" title={String(r.packaging_name || r.product_name || '')}>
                                        {String(r.packaging_name || r.product_name || '—')}
                                      </div>
                                      {/* Long enough to run past its column on
                                          most bargains, so it truncates and
                                          carries the whole thing on hover. */}
                                      <div
                                        className={cn('truncate px-3 py-2.5 font-semibold', !r.sales_bargain_no && 'text-[#A8B8AE]')}
                                        title={String(r.sales_bargain_no || '')}
                                      >
                                        {String(r.sales_bargain_no || '—')}
                                      </div>
                                      <div className="px-3 py-2.5 text-right tabular-nums">{formatNum(r.qty)}</div>
                                      <div className="px-3 py-2.5 text-right tabular-nums text-[#5A6B62]">{formatINR(r.rate)}</div>
                                      {/* Before GST — the Amount beside it carries the GST. */}
                                      <div className="px-3 py-2.5 text-right tabular-nums">{formatINR(Number(r.amount) || 0)}</div>
                                      <div className="px-3 py-2.5 text-right font-bold tabular-nums">
                                        {formatINR(Number(r.amount) + Number(r.gst_amount || 0))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>

                              {/* All that is left of the side column: the
                                  bargain went into the table beside the line
                                  it belongs to, and the off-stock note only
                                  repeated the tag on the row above. */}
                              <div className="flex w-[300px] flex-none flex-col">
                                {/* An empty copy of the "Line items" caption,
                                    so the button starts level with the top of
                                    the table rather than with the caption above
                                    it — and stays level if the caption ever
                                    changes size. */}
                                <div
                                  aria-hidden
                                  className="mb-2 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-transparent"
                                >
                                  &nbsp;
                                </div>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openDrawer(inv)
                                  }}
                                  className="flex h-[42px] items-center justify-center gap-2 rounded-[4px] bg-[#0B3D2E] text-[13px] font-extrabold tracking-[.03em] text-[#C7F03F] transition-colors hover:bg-[#0f4f3b]"
                                >
                                  <Maximize2 className="h-[18px] w-[18px]" />
                                  OPEN FULL INVOICE
                                </button>
                              </div>
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })()}

                    {!__WEB__ && !unloadOnly && !tdsOnly && isOpen && inv.lines.map((r, ri) => {
                      const inStock = stock[r.product_id as number]?.stock ?? 0
                      const sh = invoiceShortages(inv.lines, defaultShortagePct)[ri]
                      return (
                        <TableRow key={r.id as number} className="bg-muted/30">
                          <TableCell />
                          <TableCell className="align-top text-xs text-muted-foreground">{r.sales_bargain_no || 'No bargain'}</TableCell>
                          <TableCell className="align-top">
                            <div className="text-sm font-medium">{r.product_name}</div>
                            <div className="text-xs text-muted-foreground">{r.sale_type === 'PACKED' ? (r.packaging_name || 'Packed') : 'Loose'}</div>
                          </TableCell>
                          <TableCell className="align-top text-right tabular-nums">
                            <div>{formatNum(r.qty)} {r.uom}</div>
                            {r.received_qty != null ? (
                              // Just the weighbridge figures. The judgement on
                              // them — tolerance, excess, what it is worth —
                              // lives behind the FOR tag on the invoice row,
                              // because a numeric column is no place for a
                              // sentence and this one was wrapping four deep.
                              <div
                                className={cn(
                                  'whitespace-nowrap text-[11px]',
                                  sh.applies && !sh.within
                                    ? 'font-medium text-rose-600'
                                    : Number(r.qty) - Number(r.received_qty) > 0.0005
                                      ? 'text-rose-600'
                                      : 'text-emerald-700'
                                )}
                                title={
                                  sh.applies && sh.shortage > 0.0000005
                                    ? `Weighed in at the customer's end. ${
                                        sh.within
                                          ? 'Within the agreed tolerance.'
                                          : `${formatNum(sh.excessQty)} ${r.uom} beyond tolerance.`
                                      } See the FOR tag above for the workings.`
                                    : "Weighed in by the transporter at the customer's end"
                                }
                              >
                                rec {formatNum(r.received_qty)}
                                {Number(r.qty) - Number(r.received_qty) > 0.0005 && (
                                  <> · short {formatNum(Number(r.qty) - Number(r.received_qty))}</>
                                )}
                              </div>
                            ) : null}
                            <div className="text-[11px] text-muted-foreground" title="Finished stock in hand">stk {formatNum(inStock)}</div>
                          </TableCell>
                          <TableCell className="align-top text-right tabular-nums">
                            <div>{formatINR(Number(r.amount) + Number(r.gst_amount || 0))}</div>
                            <div className="text-[11px] text-muted-foreground">@ {formatINR(r.rate)}/{r.uom}</div>
                          </TableCell>
                          <TableCell className="align-top text-[11px] text-muted-foreground" colSpan={2}>
                            GST {formatNum(r.gst_pct)}% ({r.gst_type === 'IGST' ? 'IGST' : 'CGST+SGST'}) · {formatINR(r.gst_amount)}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </Fragment>
                )
              })
            )}
          </TableBody>
        </Table>
      </div>
      {/* Only when there is more than one page — a pager under eleven invoices
          is a control that can do nothing. */}
      {!loading && invPageCount > 1 && (
        <div
          className={cn(
            'flex flex-wrap items-center gap-2 border-t px-4 py-3',
            __WEB__ ? '!border-t-[#E4ECE3] !bg-[#F7FAF6]' : 'border-t-[#e5dfc8]'
          )}
        >
          <span className={cn('text-[12px] text-muted-foreground', __WEB__ && '!text-[12px] !font-semibold !text-[#5A6B62]')}>
            Showing{' '}
            <b className={cn(__WEB__ && '!font-bold !text-[#0A1F17]')}>
              {(Math.min(invPage, invPageCount) - 1) * INV_PAGE + 1}–
              {Math.min(invPage * INV_PAGE, filteredInvoices.length)}
            </b>{' '}
            of <b className={cn(__WEB__ && '!font-bold !text-[#0A1F17]')}>{filteredInvoices.length}</b> invoices
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              disabled={invPage <= 1}
              onClick={() => setInvPage((v) => Math.max(1, v - 1))}
              title="Previous page"
              aria-label="Previous page"
              className={cn(__WEB__ && '!h-[34px] !w-[34px] !rounded-[4px] !border-[#C3D2C6] !bg-white !p-0 !text-[#0A1F17] hover:!bg-[#F7FAF6]')}
            >
              {__WEB__ ? <ChevronLeft className="h-[18px] w-[18px]" /> : 'Previous'}
            </Button>
            {/* Up to seven page buttons, always including the first, the last
                and the ones either side of where the reader is — a register of
                two hundred invoices must not put twenty buttons on the bar. */}
            {(() => {
              const cur = Math.min(invPage, invPageCount)
              const want = new Set([1, invPageCount, cur, cur - 1, cur + 1])
              const pages = [...want].filter((x) => x >= 1 && x <= invPageCount).sort((a, b) => a - b)
              const out: React.ReactNode[] = []
              pages.forEach((n, i) => {
                if (i > 0 && n - pages[i - 1] > 1) {
                  out.push(
                    <span key={`gap-${n}`} className="px-1 text-[12px] font-bold text-[#A8B8AE]">
                      …
                    </span>
                  )
                }
                out.push(
                  <button
                    key={n}
                    type="button"
                    onClick={() => setInvPage(n)}
                    className={cn(
                      'h-[34px] min-w-[34px] rounded-[4px] border px-2 text-[12.5px] font-bold tabular-nums transition-colors',
                      n === cur
                        ? 'border-[#0B3D2E] bg-[#0B3D2E] text-white'
                        : 'border-[#C3D2C6] bg-white text-[#33473E] hover:bg-[#F7FAF6]'
                    )}
                  >
                    {n}
                  </button>
                )
              })
              return out
            })()}
            <Button
              size="sm"
              variant="outline"
              disabled={invPage >= invPageCount}
              onClick={() => setInvPage((v) => Math.min(invPageCount, v + 1))}
              title="Next page"
              aria-label="Next page"
              className={cn(__WEB__ && '!h-[34px] !w-[34px] !rounded-[4px] !border-[#C3D2C6] !bg-white !p-0 !text-[#0A1F17] hover:!bg-[#F7FAF6]')}
            >
              {__WEB__ ? <ChevronRight className="h-[18px] w-[18px]" /> : 'Next'}
            </Button>
          </div>
        </div>
      )}
      </>
      )}

      {formPage && (
      <div
        className={cn(
          'w-full',
          // Website: the "Sales Invoice Edit" handoff — a plain white sheet on
          // the forest/lime palette. The desktop app keeps its Tally-styled
          // cream form exactly as it was.
          __WEB__
            ? 'overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white'
            : 'rounded-md border border-[#d9d2b8] bg-[#fffdf4] shadow-lg'
        )}
      >
        <div
          className={cn(
            'flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2',
            __WEB__ ? 'h-[52px] bg-[#0B3D2E] px-6 text-white' : 'rounded-t-md bg-[#dce6f5] text-[#1a2c56]'
          )}
        >
          <button
            className={cn(
              'inline-flex cursor-pointer items-center gap-1.5 text-[12px] font-medium hover:underline',
              __WEB__ && 'text-[13.5px] font-bold'
            )}
            onClick={() => { if (onBack) { onBack() } else { setFormPage(false) } }}
          >
            <ArrowLeft className={cn('h-3.5 w-3.5', __WEB__ && 'h-5 w-5')} /> {onBack ? `Back to ${backLabel || 'previous page'}` : 'Back'}
          </button>
          <div className={cn('h-4 border-l', __WEB__ ? 'h-[22px] border-white/25' : 'border-[#1a2c56]/30')} />
          <h2 className={cn('text-[13px] font-bold uppercase tracking-widest', __WEB__ && 'text-[14px] font-extrabold tracking-[.1em]')}>
            {editingGroup ? 'Alter sales invoice' : 'Sales invoice'}
          </h2>
          {/* THE SHORTAGE, as the invoice drawer shows it — from the saved lines. */}
          <div className="ml-auto flex items-center gap-3">
          {__WEB__ && editingGroup && (() => {
            const saved = rows.filter((r) => String(r.invoice_group) === String(editingGroup) && r.received_qty != null && String(r.received_qty) !== '')
            if (!saved.length) return null
            const sum = shortageSums(saved, defaultShortagePct)
            if (!(sum.short[0] > 0.0005)) return null
            return (
              <>
                <button
                  type="button"
                  onClick={() => setShortPop(true)}
                  title="Shortage on this invoice — total, allowed and deductible"
                  className="flex items-center gap-1.5 rounded-[3px] border border-[#F0C4BF]/50 bg-[#B3261E]/25 px-2.5 py-1.5 text-[11px] font-extrabold uppercase tracking-[.05em] text-[#FFD9D4] hover:bg-[#B3261E]/40"
                >
                  Shortage {formatNum(sum.short[0])} · ded. {formatINR(sum.ded[2])}
                </button>
                {shortPop && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(10,31,23,.42)]" onClick={() => setShortPop(false)}>
                    <div className="w-[600px] max-w-[95vw] rounded-[6px] bg-[#F2F6F1] p-4 text-[#0A1F17] shadow-2xl" onClick={(e) => e.stopPropagation()}>
                      <div className="mb-3 flex items-center justify-between">
                        <span className="text-[13px] font-extrabold uppercase tracking-[.1em]">Shortage · {header.invoice_no || ''}</span>
                        <button type="button" onClick={() => setShortPop(false)} aria-label="Close" className="flex h-7 w-7 items-center justify-center rounded-[4px] hover:bg-white">
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                      <ShortageTable sum={sum} uom={String(saved[0].uom || 'MT')} />
                      <div className="mt-2 text-[11px] font-semibold text-[#5A6B62]">As saved — dispatched less received; allowed is the transit loss within the shortage %.</div>
                    </div>
                  </div>
                )}
              </>
            )
          })()}
          <span className={cn('text-[11px] font-medium', __WEB__ && 'text-[13px] font-medium text-[#8FBFA8]')}>
            {header.invoice_no ? `No ${header.invoice_no}` : 'No: not yet given'} · {formatDate(header.sale_date)}
          </span>
          </div>
          {__WEB__ && dirty && (
            <span className="flex items-center gap-1.5 rounded-[3px] border border-[#C7F03F]/35 bg-[#C7F03F]/[.14] px-2.5 py-1.5 text-[11px] font-extrabold uppercase tracking-[.05em] text-[#C7F03F]">
              <Pencil className="h-4 w-4" />
              Unsaved changes
            </span>
          )}
        </div>

        {/* Invoice header. The field sizing is set here on the container
            rather than on each control — the handoff's 48px fields and small-
            caps labels are a uniform rule, and applying it as one descendant
            selector keeps every field's own logic untouched. */}
        <div
          className={cn(
            __WEB__
              ? 'border-b border-[#D6E2D6] bg-white px-6 py-[18px] [&_input]:!h-12 [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:bg-white [&_input]:text-[15px] [&_[data-slot=select-trigger]]:!h-12 [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:bg-white [&_[data-slot=select-trigger]]:text-[14.5px] [&_[data-slot=select-trigger]]:font-bold [&_[data-slot=date-picker]]:!h-12 [&_[data-slot=date-picker]]:!rounded-[4px] [&_[data-slot=date-picker]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:bg-white [&_[data-slot=date-picker]]:text-[15px]'
              : 'border-b border-dashed border-[#d9d2b8] px-4 py-3 [&_input]:h-8 [&_input]:bg-white [&_input]:text-[13px] [&_button[role=combobox]]:h-8 [&_button[role=combobox]]:bg-white [&_button[role=combobox]]:text-[12px] [&_[data-slot=date-picker]]:h-8 [&_[data-slot=date-picker]]:bg-white'
          )}
        >
          <div
            className={cn(
              'grid gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 [&>div]:min-w-0 [&>div]:gap-1',
              __WEB__
                ? 'gap-x-[18px] gap-y-3 [&_label]:text-[9.5px] [&_label]:font-extrabold [&_label]:uppercase [&_label]:tracking-[.13em] [&_label]:text-[#5A6B62]'
                : '[&_label]:text-[10px] [&_label]:uppercase [&_label]:tracking-wide [&_label]:text-muted-foreground'
            )}
          >
            <div className="flex flex-col gap-1.5">
              <Label>Date</Label>
              <DatePicker min={minDate} value={header.sale_date} onChange={(v) => setHeaderField('sale_date', v)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Invoice no</Label>
              {(() => {
                const prefix = String(series?.prefix || '')
                const current = String(header.invoice_no ?? '')
                // A value that does NOT begin with the series prefix — a random,
                // out-of-series placeholder — is edited free, with no prefix
                // chrome, so the box shows exactly what is stored. An empty
                // field still gets the composite (it is a series entry waiting
                // to be typed).
                const inSeries = !!prefix && (current === '' || new RegExp(`^${prefix}[/\\-]`, 'i').test(current))
                if (!inSeries) {
                  // No series to go on — a first invoice, a company whose
                  // numbers have never followed one, or a random placeholder
                  // that stands apart from the series. Left free rather than
                  // wearing a prefix that is not part of the value.
                  return (
                    <div className="flex items-center gap-1.5">
                      <Input value={current} onChange={(e) => setHeaderField('invoice_no', e.target.value)} />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        disabled={randomizingSalesInvoice}
                        onClick={() => void randomizeSalesInvoiceNo()}
                        title="Nothing of its own to file this under? Generate a random invoice number that doesn't already exist"
                        className="h-9 w-9 shrink-0"
                      >
                        <Dices className={cn('h-4 w-4', randomizingSalesInvoice && 'animate-spin')} />
                      </Button>
                    </div>
                  )
                }
                // What is stored is the whole reference; the field edits only
                // the number, so the prefix is a fact of the form rather than
                // something to be retyped correctly each time.
                const bare = current.replace(new RegExp(`^${prefix}[/\\-]?`, 'i'), '')
                // An invoice is identified by its GROUP, which is what editingGroup
                // holds. The old test compared header.id — a field the header never
                // carries — so it was NaN against every row and editing any invoice
                // warned that its own number was taken.
                const clash =
                  bare.trim() !== '' &&
                  rows.some(
                    (r) =>
                      String(r.invoice_no || '').trim().toUpperCase() === `${prefix}/${bare}`.toUpperCase() &&
                      String(r.invoice_group || `row:${r.id}`) !== String(editingGroup || '')
                  )
                return (
                  <>
                    <div className="flex items-stretch gap-1.5">
                    {/* Hand-built composite, so it needs the form's height
                        given to it explicitly — the container rules size
                        inputs and selects, and this is neither. */}
                    <div
                      className={cn(
                        'flex h-9 flex-1 items-stretch overflow-hidden rounded-md border bg-background',
                        __WEB__ && 'h-12 rounded-[4px] border-[#C3D2C6]',
                        clash && 'border-rose-400'
                      )}
                    >
                      <span
                        className={cn(
                          'doc-ref flex select-none items-center border-r bg-muted px-2.5 text-[13px] font-semibold text-muted-foreground',
                          __WEB__ && 'border-[#C3D2C6] bg-[#EAF0E9] px-3 text-[13.5px] font-bold text-[#33473E]'
                        )}
                      >
                        {prefix}/
                      </span>
                      <input
                        className={cn(
                          'doc-ref w-full bg-transparent px-2 text-[13px] tabular-nums outline-none',
                          // Not h-12 here: the wrapper owns the height and the
                          // input stretches to it, so forcing one would fight
                          // the container's own !h-12 rule and mis-centre the
                          // text — which is exactly what looked wrong.
                          __WEB__ && '!h-auto px-3 text-[15px] font-semibold'
                        )}
                        inputMode="numeric"
                        placeholder={String(series?.next ?? '')}
                        value={bare}
                        onChange={(e) => {
                          // Digits only. Everything the gap report could not
                          // account for — a stray stop, a party name typed in
                          // here — arrived through this field accepting it.
                          const digits = e.target.value.replace(/[^0-9]/g, '')
                          setHeaderField('invoice_no', digits ? `${prefix}/${digits}` : '')
                        }}
                      />
                      {!bare && Number(series?.next) > 0 && (
                        <button
                          type="button"
                          className="shrink-0 border-l px-2 text-[11px] font-medium text-sky-700 hover:bg-sky-50"
                          title={`Highest used is ${series?.highest}`}
                          onClick={() => setHeaderField('invoice_no', `${prefix}/${series?.next}`)}
                        >
                          next {String(series?.next)}
                        </button>
                      )}
                    </div>
                    {/* OUT OF THE SEQUENCE, ON PURPOSE. A random seven-digit
                        number replaces the prefix entirely rather than
                        filling in the bare part — it stands apart from the
                        customer-facing series precisely because it is not
                        one of those, and mixing the two would let a random
                        pick collide with wherever the series gets to next. */}
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={randomizingSalesInvoice}
                      onClick={() => void randomizeSalesInvoiceNo()}
                      title="Nothing of its own to file this under? Generate a random invoice number that doesn't already exist"
                      className={cn('h-9 w-9 shrink-0', __WEB__ && 'h-12 w-12')}
                    >
                      <Dices className={cn('h-4 w-4', randomizingSalesInvoice && 'animate-spin')} />
                    </Button>
                    </div>
                    {clash && (
                      <span className="text-[11px] font-medium text-rose-600">
                        {prefix}/{bare} is already used on another invoice
                      </span>
                    )}
                  </>
                )
              })()}
            </div>
            {/* SALE TYPE: an ordinary sale to a customer, or goods sent back to a
                supplier as a PURCHASE RETURN — then the party is a supplier and
                the invoice comes off what we owe them. */}
            <div className="flex flex-col gap-1.5">
              <Label>Sale type</Label>
              <Select
                value={header.is_return ? 'return' : 'sale'}
                onValueChange={(v) =>
                  setHeader((p) => ({ ...p, is_return: v === 'return', customer_id: '', customer: '', return_supplier_id: '', return_bargain_id: '', party_gstin: '' }))
                }
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="sale">Sale to a customer</SelectItem>
                  <SelectItem value="return">Purchase return — to a supplier</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {header.is_return ? (
              <div className="flex flex-col gap-1.5">
                <Label>Supplier (returned to)</Label>
                <Select
                  value={header.return_supplier_id ? String(header.return_supplier_id) : ''}
                  onValueChange={(v) => {
                    const sup = returnSuppliers.find((x) => String(x.id) === v)
                    setHeader((p) => ({ ...p, return_supplier_id: v, return_bargain_id: '', customer: sup?.name ?? '' }))
                  }}
                >
                  <SelectTrigger><SelectValue placeholder="Select supplier" /></SelectTrigger>
                  <SelectContent>
                    {returnSuppliers.map((x) => (
                      <SelectItem key={x.id} value={String(x.id)}>
                        {x.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {/* The purchase bargain it goes back against: the returned qty
                comes off what the bargain took, so its balance opens again. */}
            {header.is_return && header.return_supplier_id ? (
              <div className="flex flex-col gap-1.5">
                <Label>Against purchase bargain</Label>
                <Select
                  value={header.return_bargain_id ? String(header.return_bargain_id) : 'none'}
                  onValueChange={(v) => setHeader((p) => ({ ...p, return_bargain_id: v === 'none' ? '' : v }))}
                >
                  <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None — bargain not affected</SelectItem>
                    {returnBargains
                      .filter((b) => String(b.supplier_id) === String(header.return_supplier_id))
                      .map((b) => (
                        <SelectItem key={b.id} value={String(b.id)}>
                          {String(b.bargain_no)} · {formatNum(Number(b.qty) || 0)} {String(b.uom || 'MT')} · bal {formatNum(Number(b.balance_qty) || 0)}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {header.is_return ? null : (
            <div className="flex flex-col gap-1.5">
              <Label>Customer</Label>
              <Select value={header.customer_id ? String(header.customer_id) : ''} onValueChange={chooseCustomer}>
                <SelectTrigger><SelectValue placeholder="Select customer" /></SelectTrigger>
                <SelectContent>
                  {invoiceCustomers.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      <span className="flex items-center gap-2">
                        {c.name}
                        {/* Our own companies stand in this list as ordinary
                            customers. The badge is what stops one being picked
                            by accident for an outside sale — and picked on
                            purpose, it turns the invoice into a pair. */}
                        {Number(c.company_link_id) > 0 && (
                          <span className="rounded-[2px] bg-[#EAF0FA] px-1.5 py-[1px] text-[9.5px] font-extrabold uppercase tracking-[.06em] text-[#1B4E82]">
                            our company
                          </span>
                        )}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            )}
            {/* THE CUSTOMER'S GST No. this invoice is under, when it has
                several: every line takes its CGST+SGST / IGST (GstRegsPanel). */}
            {(() => {
              const opts = partyGstOptions(customers.find((c) => String(c.id) === String(header.customer_id || '')))
              if (!opts.some((o) => !o.own)) return null
              return (
                <div className="flex flex-col gap-1.5">
                  <Label>GST No.</Label>
                  <Select
                    value={String(header.party_gstin || (opts[0].own ? opts[0].gstin : ''))}
                    onValueChange={(v) => {
                      const reg = opts.find((o) => o.gstin === v)
                      setHeader((p) => ({ ...p, party_gstin: v }))
                      if (reg && !reg.own) setItems((prev) => prev.map((it) => ({ ...it, gst_type: reg.gst_type })))
                    }}
                  >
                    <SelectTrigger><SelectValue placeholder="Choose the GST No." /></SelectTrigger>
                    <SelectContent>
                      {opts.map((o) => (
                        <SelectItem key={o.gstin} value={o.gstin}>
                          <span className="font-mono">{o.gstin}</span>
                          {o.state ? ` · ${o.state}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )
            })()}
            {/* THE OTHER HALF OF AN INTER-COMPANY SALE.
                Shown only when the customer IS one of our companies, because
                only then is there a second set of books to write into. The
                sale is raised here and the purchase is raised there, together,
                from these two answers — the invoice number that company files
                it under, and the rate it buys at, which is not always the rate
                this one sells at. */}
            {interCompany > 0 && (
              <>
                {/* ONE INVOICE, ONE NUMBER.
                    A transfer of three products raises three purchases over
                    there, because a purchase row is one product — but it is
                    still one invoice and they all carry its number. The
                    Purchases form used to read that as three clashing bills;
                    it now knows they are one bill in three rows (see
                    bill_group). */}
                <div className="flex flex-col gap-1.5">
                  <Label>Purchase invoice no</Label>
                  <div
                    className="flex h-full min-h-9 items-center rounded-[4px] border border-dashed border-[#C3D2C6] bg-[#F7FAF6] px-3 text-[12.5px] font-semibold text-[#33473E]"
                    title={`${interCompanyName} books its purchase under this invoice's own number`}
                  >
                    {String(header.invoice_no || '').trim() ? `${String(header.invoice_no)} — same as this invoice` : 'Same as this invoice'}
                  </div>
                </div>
              </>
            )}
            {/* No trading tick here: a trading sale is booked on the Trading
                page, which sets the flag itself on both sides of the deal. The
                header still CARRIES is_trading when an existing invoice is
                loaded (see openEditInvoice), so editing one cannot silently
                turn it into an ordinary sale. */}
            <div className="flex flex-col gap-1.5">
              <Label>Freight term</Label>
              <Select value={header.freight_term || 'FREIGHT_ON_GOODS'} onValueChange={(v) => setHeaderField('freight_term', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="FREIGHT_ON_GOODS">Ex — customer lifts</SelectItem>
                  <SelectItem value="DLD">FOR — we deliver</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>Dispatch stage</Label>
              {isDld ? (
                <Select value={header.dispatch_stage || 'pending'} onValueChange={(v) => setHeaderField('dispatch_stage', v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DISPATCH_STAGES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : (
                <div
                  className="flex h-8 min-w-0 items-center gap-1.5 rounded-md border bg-emerald-50 px-2.5 text-[12px] font-medium text-emerald-700"
                  title="Ex sale — the goods leave with the customer, so the dispatch is complete on invoicing"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Done — customer lifts</span>
                </div>
              )}
            </div>
            {/* NO PURCHASE RATE TO ASK FOR.
                The two companies move oil between themselves at ONE price, so
                the rate on this invoice is the rate the other company books —
                asking twice for the same figure only made a way for them to
                disagree. Each line's own rate carries across; a packed line's
                is worked back from its value, so both sides come to the same
                money.

                A statement, not a field, so it takes a line of its own under
                the fields rather than a column among them — it was standing in
                Freight term's slot and pushing it onto a row by itself. */}
            {interCompany > 0 && (
              <div className="col-span-full flex flex-col gap-1.5">
                <span className="flex items-center gap-1.5 rounded-[4px] border border-[#C6DAF0] bg-[#EAF0FA] px-3 py-2 text-[11.5px] font-semibold leading-[1.45] text-[#1B4E82]">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  {interCompanyName} buys at these same rates — each line&rsquo;s own rate is what it books.
                </span>
              </div>
            )}
          </div>

          {isDld && (
            <div
              className={cn(
                'mt-4 grid grid-cols-2 gap-3 rounded-md border border-sky-200 bg-sky-50 p-3 sm:grid-cols-3',
                // A subordinate panel, so it runs tighter than the invoice's
                // own header: four columns on a wide screen so it is one row
                // rather than three, 40px controls, and captions that don't
                // each claim a line of their own. Every control still shares
                // one height — the important flags are what make that hold
                // across a Select, an Input and a DatePicker.
                // The sky tint also goes: it predates the forest palette.
                __WEB__ &&
                  // items-start plus a fixed caption slot is what actually
                  // lines the row up: every cell is label / 36px control /
                  // caption at the same heights, so the controls share one
                  // baseline instead of each cell centring its own contents.
                  // Fixed, narrow columns: the fields are short, and stretched over a wide screen they read as empty bars.
                  'mt-3 items-start gap-x-3 gap-y-2 rounded-[4px] border-[#DCE7DB] bg-[#F7FAF6] p-3 sm:grid-cols-2 lg:grid-cols-[240px_170px_150px_150px] lg:justify-start [&_input]:!h-9 [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:!text-[13.5px] [&_[data-slot=select-trigger]]:!h-9 [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:!text-[12.5px] [&_[data-slot=date-picker]]:!h-9 [&_[data-slot=date-picker]]:!rounded-[4px] [&_[data-slot=date-picker]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:!text-[13.5px] [&>div]:!gap-1 [&_label]:!mb-0 [&_label]:!text-[11px] [&_label]:!font-semibold [&_label]:!leading-[14px] [&_label]:!text-[#33473E] [&_p]:!text-[#5A6B62]'
              )}
            >
              <div className="flex flex-col gap-1.5">
                <Label>Transporter *</Label>
                <Select value={header.transporter_id ? String(header.transporter_id) : ''} onValueChange={(v) => setHeaderField('transporter_id', v)}>
                  <SelectTrigger className="bg-white"><SelectValue placeholder="Select" /></SelectTrigger>
                  <SelectContent>{transporters.map((t) => <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                {/* Blank label and blank caption: this cell carries neither,
                    but it needs both slots so its control lands on the same
                    baseline as the fields beside it. */}
                <Label>&nbsp;</Label>
                <label
                  className={cn(
                    'flex h-9 items-center gap-2 rounded-md border border-sky-200 bg-white px-2.5 text-[12px] font-medium text-sky-900',
                    __WEB__ && '!h-9 rounded-[4px] border-[#C3D2C6] px-3 text-[12px] font-semibold text-[#33473E]'
                  )}
                >
                  <input
                    type="checkbox"
                    className={cn('h-4 w-4', __WEB__ && '!h-4 !w-4 shrink-0 accent-[#0B3D2E]')}
                    checked={!!header.deduct_freight}
                    onChange={(e) => setHeaderField('deduct_freight', e.target.checked)}
                  />
                  {__WEB__ ? 'Deduct freight' : 'Deduct freight from invoice total'}
                  {__WEB__ && (
                    <InfoTip
                      className="ml-auto"
                      text={
                        header.deduct_freight
                          ? 'Deducted: the freight comes OFF the invoice total (rate × cases, or rate × MT if loose) because the customer settles the transporter directly — so it is not booked as ours to pay and will not appear on Fr. Outward Working.'
                          : 'Not deducted: the invoice total is the goods alone. The freight is ours to carry, posted to the transporter ledger, and shows on Fr. Outward Working until their bill is booked.'
                      }
                    />
                  )}
                </label>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>
                  Freight rate / unit
                  {__WEB__ && <InfoTip className="ml-1 align-middle" text="Per case for a packed item, per MT for a loose one." />}
                </Label>
                <Input type="number" className="bg-white" value={header.transport_rate ?? ''} onChange={(e) => setHeaderField('transport_rate', e.target.value)} />
                {!__WEB__ && <span className="text-[10px] text-muted-foreground">per case for a packed item, per MT for a loose one</span>}
              </div>
              {/* The tolerance this delivery is judged by when it is weighed in
                  at the other end. Left blank it falls back to the sales
                  bargain, and then to the mill-wide default — so it only needs
                  answering when this particular customer was promised
                  something different. */}
              <div className="flex flex-col gap-1.5">
                <Label>
                  Shortage allowed %
                  {__WEB__ && (
                    <InfoTip
                      className="ml-1 align-middle"
                      text={
                        header.allowed_shortage_pct === '' || header.allowed_shortage_pct == null
                          ? bargainShortagePct != null
                            ? `Blank — using ${bargainShortagePct}% from the sales bargain. Anything short beyond the tolerance is deductible from the transporter.`
                            : `Blank — using the mill default of ${defaultShortagePct}%. Anything short beyond the tolerance is deductible from the transporter.`
                          : 'Anything short beyond this is deductible from the transporter.'
                      }
                    />
                  )}
                </Label>
                <Input
                  type="number"
                  step="0.01"
                  className="bg-white"
                  placeholder={`default ${bargainShortagePct ?? defaultShortagePct}`}
                  value={header.allowed_shortage_pct ?? ''}
                  onChange={(e) => setHeaderField('allowed_shortage_pct', e.target.value)}
                />
                {!__WEB__ && (
                  <span className="text-[10px] text-muted-foreground">
                    {header.allowed_shortage_pct === '' || header.allowed_shortage_pct == null
                      ? bargainShortagePct != null
                        ? `Blank — using ${bargainShortagePct}% from the sales bargain`
                        : `Blank — using the mill default of ${defaultShortagePct}%`
                      : 'Anything short beyond this is deductible from the transporter'}
                  </span>
                )}
              </div>
              {/* Which transporter freight bill took this invoice's freight — its own row under the fields. */}
              {editingGroup && (
                <div className="col-span-full">
                  <FreightBillsStrip
                    kind="sale"
                    ids={rows.filter((r) => String(r.invoice_group || `LEGACY-${r.id}`) === editingGroup).map((r) => Number(r.id))}
                    onOpenVoucher={onOpenVoucher}
                  />
                </div>
              )}
              {/* What the checkbox does to the books. On the website this
                  moved into the ? beside the checkbox itself — as a paragraph
                  it was the tallest thing in a panel meant to be glanced at. */}
              {!__WEB__ && (
                <p className="col-span-full text-[11px] text-sky-800">
                  {header.deduct_freight
                    ? 'Deducted: the freight comes OFF the invoice total (rate × cases, or rate × MT if loose) because the customer settles the transporter directly — so it is not booked as ours to pay and will not appear on Fr. Outward Working.'
                    : 'Not deducted: the invoice total is the goods alone. The freight is ours to carry, posted to the transporter ledger, and shows on Fr. Outward Working until their bill is booked.'}
                </p>
              )}
            </div>
          )}

          {isDld && header.dispatch_stage && header.dispatch_stage !== 'pending' && (
            <div
              className={cn(
                'mt-4 grid grid-cols-1 gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-3',
                // Runs at the same tighter scale, and aligned the same way, as
                // the freight panel above.
                __WEB__ &&
                  'mt-3 items-start gap-x-3 gap-y-2 rounded-[4px] border-[#DCE7DB] bg-[#F7FAF6] p-3 sm:grid-cols-2 lg:grid-cols-4 [&_input]:!h-9 [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:!text-[13.5px] [&_[data-slot=select-trigger]]:!h-9 [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:!h-9 [&_[data-slot=date-picker]]:!rounded-[4px] [&_[data-slot=date-picker]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:!text-[13.5px] [&>div]:!gap-1 [&_label]:!mb-0 [&_label]:!text-[11px] [&_label]:!font-semibold [&_label]:!leading-[14px] [&_label]:!text-[#33473E] [&_p]:!text-[10.5px] [&_p]:!leading-snug [&_p]:!text-[#5A6B62]'
              )}
            >
              <div className="flex flex-col gap-1.5">
                <Label>Loaded date</Label>
                <DatePicker value={header.loaded_date ?? ''} onChange={(v) => setHeaderField('loaded_date', v)} />
              </div>
              {(header.dispatch_stage === 'transit' || header.dispatch_stage === 'unloaded') && (
                <div className="flex flex-col gap-1.5"><Label>In-transit date</Label><DatePicker value={header.transit_date ?? ''} onChange={(v) => setHeaderField('transit_date', v)} /></div>
              )}
              {header.dispatch_stage === 'unloaded' && (
                <div className="flex flex-col gap-1.5"><Label>Unloaded date</Label><DatePicker value={header.unloaded_date ?? ''} onChange={(v) => setHeaderField('unloaded_date', v)} /></div>
              )}
              <p className="text-[11px] text-muted-foreground sm:col-span-3">Blank stages are stamped with today&apos;s date. Dispatching draws finished stock (checked against availability).</p>
            </div>
          )}
        </div>

        {/* Line items */}
        <div className={cn('px-4 py-3', __WEB__ && 'px-6 py-[18px]')}>
          {__WEB__ ? (
            <div className="flex h-11 items-center justify-between rounded-t-[4px] bg-[#0B3D2E] px-4 text-white">
              <span className="text-[11.5px] font-extrabold uppercase tracking-[.14em]">Particulars</span>
              <span className="flex items-center gap-3.5">
                <span className="text-[12.5px] font-semibold text-[#8FBFA8]">
                  {items.length} item{items.length === 1 ? '' : 's'} · {totalQtyLabel}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const allOpen = items.every((_, i) => openItems[i] !== false)
                    const next: Record<number, boolean> = {}
                    items.forEach((_, i) => (next[i] = !allOpen))
                    setOpenItems(next)
                  }}
                  className="flex items-center gap-1.5 text-[11.5px] font-extrabold uppercase tracking-[.04em] text-[#C7F03F]"
                >
                  <ChevronDown className={cn('h-4 w-4 transition-transform', items.every((_, i) => openItems[i] !== false) && 'rotate-180')} />
                  {items.every((_, i) => openItems[i] !== false) ? 'Collapse all' : 'Expand all'}
                </button>
              </span>
            </div>
          ) : (
            <div className="mb-2 flex items-center gap-2 rounded bg-[#f1ecd9] px-3 py-1.5">
              <span className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Particulars</span>
              <span className="ml-auto text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                {items.length} item{items.length === 1 ? '' : 's'} · {totalQtyLabel}
              </span>
            </div>
          )}
          <div className={cn('space-y-2', __WEB__ && 'space-y-3 pt-3')}>
          {items.map((item, i) => {
            const c = calc(item)
            const prodBargains = bargainsFor(item)
            // Selling against a bargain whose rate expired before this
            // invoice's date — the handoff marks the whole line for it.
            // notExpired (not rateExpired) is the right test: it judges the
            // rate against THIS invoice's date, which is what the warning
            // under the bargain field already says.
            const itemBargain = bargains.find((b) => String(b.id) === String(item.sales_bargain_id))
            const itemExpired = !!itemBargain && !notExpired(itemBargain)
            // A rate typed over the bargain's own card rate.
            const rateOverridden = cardRateFor(item) != null && !item.rate_from_card
            return (
              <div
                key={i}
                className={cn(
                  __WEB__
                    ? 'overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white [&_label]:text-[9.5px] [&_label]:font-extrabold [&_label]:uppercase [&_label]:tracking-[.13em] [&_label]:text-[#5A6B62] [&_input]:!h-10 [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:bg-white [&_input]:text-[13.5px] [&_input]:font-semibold [&_[data-slot=select-trigger]]:!h-10 [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:bg-white [&_[data-slot=select-trigger]]:text-[13px] [&_[data-slot=select-trigger]]:font-bold [&_[data-slot=date-picker]]:!h-10 [&_[data-slot=date-picker]]:!text-[13.5px] [&_[data-slot=date-picker]]:bg-white'
                    : 'rounded border border-[#e5dfc8] bg-white p-3 [&_label]:text-[10px] [&_label]:uppercase [&_label]:tracking-wide [&_label]:text-muted-foreground [&_input]:h-8 [&_input]:bg-white [&_input]:text-[13px] [&_button[role=combobox]]:h-8 [&_button[role=combobox]]:bg-white [&_button[role=combobox]]:text-[12px] [&_[data-slot=date-picker]]:h-8 [&_[data-slot=date-picker]]:bg-white'
                )}
                // The left edge carries the line's state at a glance: amber
                // when it sells against a bargain whose rate has expired,
                // green otherwise.
                style={__WEB__ ? { borderLeft: `4px solid ${itemExpired ? '#C2700A' : '#12855A'}` } : undefined}
              >
                {__WEB__ ? (
                  <div
                    onClick={() => setOpenItems((p) => ({ ...p, [i]: p[i] === false }))}
                    className={cn(
                      'flex h-[52px] cursor-pointer items-center justify-between gap-4 px-4',
                      openItems[i] !== false ? 'border-b border-[#DCE7DB] bg-[#F7FAF6]' : 'bg-white'
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <ChevronRight className={cn('h-5 w-5 shrink-0 text-[#8AA096] transition-transform', openItems[i] !== false && 'rotate-90')} />
                      <span className="shrink-0 text-[12px] font-extrabold uppercase tracking-[.12em] text-[#33473E]">Item {i + 1}</span>
                      <span className="truncate text-[14px] font-bold">
                        {String(products.find((p) => String(p.id) === String(item.product_id))?.name || '—')}
                      </span>
                      <span className="shrink-0 rounded-[2px] bg-[#EAF0E9] px-2 py-1 text-[11px] font-extrabold tracking-[.05em] text-[#33473E]">
                        {String(item.sale_type) === 'PACKED' ? 'PACKED' : 'LOOSE'}
                      </span>
                      {!!item.is_rate_adj && (
                        <span className="flex shrink-0 items-center gap-1 rounded-[2px] bg-[#EAF0FA] px-2 py-1 text-[10.5px] font-extrabold tracking-[.05em] text-[#1B4E82]">
                          RATE ADJUSTMENT · NO STOCK
                        </span>
                      )}
                      {itemExpired && (
                        <span className="flex shrink-0 items-center gap-1 rounded-[2px] bg-[#FFEDD0] px-2 py-1 text-[10.5px] font-extrabold tracking-[.05em] text-[#8A5300]">
                          <AlertTriangle className="h-3.5 w-3.5" /> EXPIRED RATE
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-4">
                      {/* c.saleUom, not item.uom: a line being entered has no
                          unit stamped on it yet, so item.uom read MT for a
                          product sold in KG. */}
                      <span className="text-[11.5px] font-semibold text-[#7C9188]">{formatNum(c.effQty)} {c.saleUom}</span>
                      <span className="text-[15.5px] font-bold tracking-[-0.02em] tabular-nums">{formatINR(c.net)}</span>
                      {items.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            removeItem(i)
                          }}
                          className="flex items-center gap-1.5 text-[12.5px] font-extrabold text-[#B3261E]"
                        >
                          <Trash2 className="h-4 w-4" /> Remove
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mb-2 flex items-center justify-between border-b border-dotted border-[#e5dfc8] pb-1.5">
                    <span className="text-[11px] font-bold uppercase tracking-widest text-[#1a2c56]">Item {i + 1}</span>
                    <span className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold tabular-nums text-muted-foreground">{formatINR(c.net)}</span>
                      {items.length > 1 && (
                        <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px] text-destructive" onClick={() => removeItem(i)}>
                          <Trash2 className="h-3.5 w-3.5" /> Remove
                        </Button>
                      )}
                    </span>
                  </div>
                )}
                {/* Body — hidden when this item is collapsed on the website. */}
                <div className={cn(__WEB__ && 'p-4', __WEB__ && openItems[i] === false && 'hidden')}>
                {/* Product / bargain / sale type. The website uses the
                    handoff's own column template; the desktop app keeps its
                    responsive one. */}
                <div
                  className={cn(
                    'grid gap-x-3 gap-y-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] [&>div]:min-w-0 [&>div]:gap-1',
                    __WEB__ && 'gap-4 sm:grid-cols-2 lg:grid-cols-[240px_300px_minmax(0,1fr)_260px]'
                  )}
                >
                  <div className="flex flex-col gap-1.5">
                    <Label>Category *</Label>
                    <Select
                      value={itemCatOf(item) || undefined}
                      onValueChange={(v) => {
                        // A product from another category is dropped with its
                        // bargain, so the item never carries a mismatched pair.
                        const keep = prodCatOf(products.find((p) => String(p.id) === String(item.product_id))) === v
                        setItem(i, keep ? { product_cat: v } : { product_cat: v, product_id: '', sales_bargain_id: '' })
                      }}
                    >
                      <SelectTrigger><SelectValue placeholder="Select category" /></SelectTrigger>
                      <SelectContent>{itemCats.map((c) => <SelectItem key={c.v} value={c.v}>{c.label}</SelectItem>)}</SelectContent>
                    </Select>
                    <span className="block h-[15px]" />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label>Product *</Label>
                    <Select value={String(item.product_id)} onValueChange={(v) => setItem(i, { product_id: v, sales_bargain_id: '' })} disabled={!itemCatOf(item)}>
                      <SelectTrigger><SelectValue placeholder={itemCatOf(item) ? 'Select product' : 'Pick a category first'} /></SelectTrigger>
                      <SelectContent>
                        {products
                          .filter((p) => prodCatOf(p) === itemCatOf(item))
                          .map((p) => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {/* A fixed-height caption slot, empty here — Sales bargain's
                        expiry note is the only one of these three that ever has
                        text, so without this the row would tilt toward it. */}
                    <span className="block h-[15px]" />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label>Sales bargain (optional)</Label>
                    <Select value={item.sales_bargain_id ? String(item.sales_bargain_id) : 'none'} onValueChange={(v) => selectItemBargain(i, v)} disabled={!item.product_id}>
                      {/* Amber rim when the chosen bargain's rate had already
                          expired by this invoice's date — the same signal the
                          card's left edge and its warning line carry. */}
                      <SelectTrigger className={cn(__WEB__ && itemExpired && '!border-[#E3C58C]')}>
                        {/* The list carries the detail; the closed field shows
                            the bargain number and a short balance, so it never
                            outgrows its box. */}
                        <SelectValue placeholder="No bargain">
                          {(() => {
                            const b = bargains.find((x) => String(x.id) === String(item.sales_bargain_id))
                            if (!b) return 'No bargain'
                            return (
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate font-medium normal-case">{b.bargain_no}</span>
                                {/* THE NUMBER THEY WROTE ON IT.
                                    The app's own bargain number is generated;
                                    the one typed at booking is the one on the
                                    paper and the one a customer quotes back. A
                                    picker that shows only the generated one
                                    makes them look it up elsewhere. */}
                                {!!String(b.manual_bargain_no || '').trim() && (
                                  <span className="shrink-0 rounded-[2px] border border-[#C6DAF0] bg-[#EAF0FA] px-1.5 text-[10px] font-bold normal-case text-[#1B4E82]">
                                    {String(b.manual_bargain_no)}
                                  </span>
                                )}
                                <span className="shrink-0 text-[11px] normal-case text-muted-foreground">
                                  bal {formatNum(b.balance_qty)}
                                </span>
                                {!notExpired(b) && (
                                  <span className="shrink-0 rounded bg-amber-100 px-1 text-[9px] font-bold uppercase text-amber-800">
                                    expired
                                  </span>
                                )}
                              </span>
                            )
                          })()}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No bargain</SelectItem>
                        {prodBargains.map((b) => (
                          <SelectItem key={b.id} value={String(b.id)}>
                            <span className="font-medium">{b.bargain_no}</span>
                            {!!String(b.manual_bargain_no || '').trim() && (
                              <span className="ml-1.5 rounded-[2px] border border-[#C6DAF0] bg-[#EAF0FA] px-1.5 text-[10px] font-bold text-[#1B4E82]">
                                {String(b.manual_bargain_no)}
                              </span>
                            )}
                            <span className="text-muted-foreground"> · Bal {formatNum(b.balance_qty)} · {formatINR(b.rate)}</span>
                            {!notExpired(b) && (
                              <span className="font-medium text-amber-700"> · rate expired {formatDate(b.rate_expiry_date)}</span>
                            )}
                            {notExpired(b) && rateExpired(b) && (
                              <span className="text-emerald-700"> · valid on {formatDate(asOfDate)}</span>
                            )}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {__WEB__ ? (
                      <span className="flex min-h-[17px] items-center gap-1.5 text-[12.5px] font-semibold leading-[17px] text-[#8A5300]">
                        {itemExpired && itemBargain && (
                          <>
                            <AlertTriangle className="h-4 w-4 shrink-0 text-[#C2700A]" />
                            Rate expired {formatDate(itemBargain.rate_expiry_date)}, before this invoice&apos;s date (
                            {formatDate(asOfDate)}) — selling against it anyway
                          </>
                        )}
                      </span>
                    ) : (
                      <span className="block min-h-[15px] text-[10px] font-medium leading-[15px] text-amber-700">
                        {(() => {
                          const chosen = bargains.find((b) => String(b.id) === String(item.sales_bargain_id))
                          return chosen && !notExpired(chosen)
                            ? `Rate expired ${formatDate(chosen.rate_expiry_date)}, before this invoice's date (${formatDate(asOfDate)}) — selling against it anyway`
                            : ''
                        })()}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label>Sale type</Label>
                    <Select value={item.sale_type || 'LOOSE'} onValueChange={(v) => setItem(i, { sale_type: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="LOOSE">Loose (bulk)</SelectItem>
                        <SelectItem value="PACKED">Packed (box / pouch)</SelectItem>
                      </SelectContent>
                    </Select>
                    <span className="block h-[15px]" />
                  </div>

                </div>

                {/* The SKU is still named on a rate adjustment — which SKU the
                    money concerns is the whole point of the line — but the
                    cases and pouches are not, because there are none. */}
                {c.isPacked && (
                  <div className="mt-2 grid grid-cols-2 items-start gap-x-3 gap-y-2 rounded-md border border-violet-200 bg-violet-50/60 p-2.5 sm:grid-cols-3 [&>div]:min-w-0 [&>div]:gap-1">
                    <div className={cn('flex flex-col gap-1 sm:col-span-2', item.is_rate_adj && 'sm:col-span-3')}>
                      <Label>Packed SKU *</Label>
                      <Select value={item.packaging_id ? String(item.packaging_id) : ''} onValueChange={(v) => {
                        setItem(i, { packaging_id: v })
                        // Changing the SKU re-prices from the bargain's rate card.
                        const bid = String(items[i]?.sales_bargain_id || '')
                        if (bid) {
                          void loadCard(bid).then((card) => {
                            const hit = card[v]
                            if (!hit) return
                            const nc = calc({ ...items[i], packaging_id: v })
                            const rate = cardRateInUnit(hit, nc.saleUom, mtPerCase(nc))
                            if (rate != null) {
                              setItem(i, {
                                rate: String(rate),
                                rate_case: hit.rate_per_case != null ? String(hit.rate_per_case) : '',
                                rate_from_card: true
                              })
                            }
                          })
                        }
                      }}>
                        <SelectTrigger className="bg-white"><SelectValue placeholder="Select packaging" /></SelectTrigger>
                        <SelectContent>{packagings.map((p) => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)}</SelectContent>
                      </Select>
                      {/* A fixed-height caption slot — present or not, every
                          column in this row reserves the same space below its
                          box, so the boxes above line up instead of drifting
                          up/down with however much hint text each one has. */}
                      <span className="block h-[15px] text-[11px] leading-[15px] text-muted-foreground">
                        {c.selPack &&
                          `1 ${c.selPack.box_label} = ${formatNum(c.selPack.pouches_per_box)} ${c.selPack.pouch_label} = ${formatNum(Number(c.selPack.pouches_per_box) * Number(c.selPack.base_per_pouch))} ${c.selPack.base_uom}`}
                      </span>
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label>{c.selPack?.box_label || 'Cases'}</Label>
                      <Input type="number" className="bg-white" value={item.boxes ?? ''} onChange={(e) => setItem(i, { boxes: e.target.value })} />
                      <span className="block h-[15px]" />
                    </div>
                  </div>
                )}

                <div className="mt-2 grid grid-cols-2 items-start gap-x-3 gap-y-2 sm:grid-cols-4 [&>div]:min-w-0 [&>div]:gap-1">
                  <div className="flex flex-col gap-1.5">
                    <Label>Qty ({c.saleUom})</Label>
                    {item.is_rate_adj ? (
                      <div
                        title="A rate adjustment has no quantity — that is what keeps it out of book stock."
                        className="flex h-9 items-center rounded-md bg-muted px-3 text-sm font-semibold text-muted-foreground"
                      >
                        — none
                      </div>
                    ) : c.isPacked ? (
                      <div className="flex h-9 items-center rounded-md bg-muted px-3 text-sm font-medium tabular-nums">{formatNum(c.effQty)}</div>
                    ) : (
                      <Input type="number" value={item.qty ?? ''} onChange={(e) => setItem(i, { qty: e.target.value })} />
                    )}
                    {/* A fixed-height caption slot — present or not, every column
                        in this row reserves the same space below its box, so
                        the boxes above stay level instead of drifting up/down
                        with however much hint text each one has. */}
                    <span className="block h-[15px] text-[11px] leading-[15px] text-muted-foreground">
                      {c.isPacked && c.selPack && c.packBaseUom !== c.saleUom ? `= ${formatNum(c.packBaseQty)} ${c.packBaseUom}` : ''}
                    </span>
                  </div>
                  {/* Packed goods are quoted per case — that is the only rate
                      box a packed line needs. The per-MT figure it implies is
                      still computed and billed (see calc/cardRateInUnit), it is
                      just never shown: a second, read-only, unchangeable box
                      next to the one the user actually fills in had nothing to
                      offer but clutter. Loose sales have no case to price by,
                      so they get the per-unit rate box instead. */}
                  {item.is_rate_adj ? (
                    <div className="flex flex-col gap-1.5">
                      <Label>Adjustment amount</Label>
                      <Input
                        type="number"
                        placeholder="0.00"
                        value={item.rate ?? ''}
                        onChange={(e) => setItem(i, { rate: e.target.value })}
                        className={cn(__WEB__ && '!border-[#B6CBE4]')}
                      />
                      <span className="block h-[15px] text-[11px] leading-[15px] text-[#1B4E82]">
                        {Number(item.rate) < 0 ? 'a credit to the customer' : 'charged as it stands'}
                      </span>
                    </div>
                  ) : c.isPacked ? (
                    <div className="flex flex-col gap-1.5">
                      <Label>Rate / {c.selPack?.box_label || 'case'}</Label>
                      <Input
                        type="number"
                        placeholder="0.00"
                        // Amber rim when the rate typed here departs from the
                        // bargain's own card rate — the note below says so too.
                        className={cn(__WEB__ && rateOverridden && '!border-[#E3C58C]')}
                        // Only what the card gave or the user typed. It used to
                        // fall back to rate/MT x MT-per-case, which is a DERIVED
                        // figure — and one that changed with the conversion
                        // factor, so the same saved line could read 1979.78 on
                        // one build and 1980.52 on another.
                        value={item.rate_case ?? ''}
                        onChange={(e) => {
                          const per = mtPerCase(c)
                          const v = e.target.value
                          setItem(i, {
                            rate_case: v,
                            // Six decimals, not two: the amount is qty(MT) x this
                            // rate, so a rate rounded to paise cannot reproduce
                            // cases x rate-per-case on a fractional case weight.
                            rate: per > 0 && v !== '' ? String(Math.round((Number(v) / per) * 1e6) / 1e6) : item.rate,
                            rate_from_card: false
                          })
                        }}
                      />
                      <span className="block min-h-[15px] text-[10px] leading-[15px]">
                        {(() => {
                          const card = cards[String(item.sales_bargain_id || '')]
                          const hit = card?.[String(item.packaging_id || '')]
                          const cardRate = cardRateFor(item)
                          if (cardRate != null) {
                            return (
                              <span className={cn(item.rate_from_card ? 'font-medium text-emerald-700' : 'text-amber-700')}>
                                {item.rate_from_card ? 'from the bargain rate card' : `card rate ${formatINR(hit?.rate_per_case ?? cardRate)} — overridden`}
                              </span>
                            )
                          }
                          // An older line carries no stated per-case rate, so the
                          // box is empty. Show what it was actually billed at so
                          // the figure is not simply missing — labelled as
                          // history, not offered as the agreed rate.
                          if (!item.rate_case && mtPerCase(c) > 0 && Number(item.rate) > 0) {
                            return (
                              <span className="text-muted-foreground">
                                billed at {formatINR(Math.round(Number(item.rate) * mtPerCase(c) * 100) / 100)}/
                                {c.selPack?.box_label || 'case'} — retype to restate it
                              </span>
                            )
                          }
                          // Say why nothing was filled: no card at all, or this
                          // SKU is not on it. Silence here is what looked like a bug.
                          if (item.sales_bargain_id && item.packaging_id) {
                            const hasCard = card && Object.keys(card).length > 0
                            return (
                              <span className="text-muted-foreground">
                                {hasCard
                                  ? 'this SKU is not priced on the bargain’s rate card'
                                  : 'no rate card on this bargain — add one from the Sales Bargain page'}
                              </span>
                            )
                          }
                          return mtPerCase(c) > 0 ? (
                            <span className="text-muted-foreground">
                              1 {c.selPack?.box_label || 'case'} = {formatNum(mtPerCase(c))} {c.saleUom}
                            </span>
                          ) : null
                        })()}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      <Label>Rate /{c.saleUom}</Label>
                      <Input
                        type="number"
                        value={item.rate ?? ''}
                        onChange={(e) => setItem(i, { rate: e.target.value, rate_from_card: false })}
                      />
                      <span className="block h-[15px]" />
                    </div>
                  )}
                  <div className="flex flex-col gap-1.5">
                    <Label>GST %</Label>
                    <Input type="number" value={item.gst_pct ?? ''} onChange={(e) => setItem(i, { gst_pct: e.target.value })} />
                    <GstRateChips
                      rates={(() => {
                        const cust = customers.find((c) => String(c.id) === String(header.customer_id || ''))
                        const reg = partyGstOptions(cust).find((o) => o.gstin === String(header.party_gstin || ''))
                        return reg?.gst_rates || cust?.gst_rates
                      })()}
                      value={item.gst_pct}
                      onPick={(v) => setItem(i, { gst_pct: v })}
                    />
                    <span className="block h-[15px]" />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label>GST type</Label>
                    <Select value={item.gst_type || 'CGST_SGST'} onValueChange={(v) => setItem(i, { gst_type: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="CGST_SGST">CGST + SGST</SelectItem>
                        <SelectItem value="IGST">IGST</SelectItem>
                      </SelectContent>
                    </Select>
                    <span className="block h-[15px]" />
                  </div>
                </div>
                <div
                  className={cn(
                    'mt-2 text-right text-xs text-muted-foreground',
                    __WEB__ && 'mt-3.5 border-t border-[#EAF0E9] pt-3 text-[13px] font-medium text-[#5A6B62]'
                  )}
                >
                  Line: taxable {formatINR(c.amount)} ·{' '}
                  {String(item.gst_type || 'CGST_SGST') === 'IGST' ? (
                    <>IGST{c.gstPct ? ` @ ${c.gstPct}%` : ''} {formatINR(c.gstAmt)}</>
                  ) : (
                    <>
                      CGST{c.gstPct ? ` @ ${c.gstPct / 2}%` : ''} {formatINR(c.gstAmt / 2)} · SGST
                      {c.gstPct ? ` @ ${c.gstPct / 2}%` : ''} {formatINR(c.gstAmt / 2)}
                    </>
                  )}{' '}
                  · <span className={cn('font-semibold text-foreground', __WEB__ && 'text-[15.5px] font-bold tracking-[-0.02em]')}>{formatINR(c.net)}</span>
                </div>
                </div>
              </div>
            )
          })}
          </div>
          {__WEB__ ? (
            <div className="mt-4 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={addItem}
                className="flex h-12 items-center gap-2 rounded-[4px] border-[1.5px] border-dashed border-[#A8C0B2] bg-white px-[18px] text-[14px] font-extrabold tracking-[.02em] text-[#0B3D2E] transition-colors hover:bg-[#F7FAF6]"
              >
                <Plus className="h-5 w-5" /> Add item
              </button>
              {/* Its own button rather than a tick box on an ordinary line: it
                  is a different kind of line, and one the reader should be
                  able to see was chosen deliberately. */}
              <button
                type="button"
                onClick={addRateAdj}
                title="A figure with no quantity — a rate settled later, an allowance, a discount. It never touches book stock."
                className="flex h-12 items-center gap-2 rounded-[4px] border-[1.5px] border-dashed border-[#B6CBE4] bg-white px-[18px] text-[14px] font-extrabold tracking-[.02em] text-[#1B4E82] transition-colors hover:bg-[#EAF0FA]"
              >
                <Plus className="h-5 w-5" /> Add rate adjustment
              </button>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className="bg-white" onClick={addItem}><Plus className="h-4 w-4" /> Add item</Button>
              <Button variant="outline" size="sm" className="bg-white" onClick={addRateAdj}><Plus className="h-4 w-4" /> Add rate adjustment</Button>
            </div>
          )}
        </div>

        {/* Invoice summary */}
        <div className={cn('ml-auto w-full max-w-md px-4 pb-4 text-sm', __WEB__ && 'max-w-[520px] px-6 pb-6')}>
          <div
            className={cn(
              'rounded border border-[#d9d2b8] bg-[#f7f2e2] p-3',
              __WEB__ &&
                // One rhythm down the whole card: every row the same 34px
                // regardless of whether it holds text or an input, and the
                // inputs kept at 32px so they can't inflate their own row —
                // which is what made Round off and TDS % sit taller than the
                // lines around them. Labels and figures get one weight each.
                cn(
                  'overflow-hidden rounded-[4px] border-[#D6E2D6] bg-white p-0 pb-1.5 [&>div]:!min-h-[34px] [&>div]:!items-center [&>div]:!py-0 [&>div]:px-[18px] [&>div:not(.tot-emph)>span:first-child]:!text-[13.5px] [&>div:not(.tot-emph)>span:first-child]:!font-semibold [&>div:not(.tot-emph)>span:first-child]:!text-[#33473E] [&>div:not(.tot-emph)>span:last-child]:!text-[14.5px] [&>div:not(.tot-emph)>span:last-child]:!font-semibold [&>div:not(.tot-emph)>span:last-child]:!text-[#0A1F17] [&_input]:!h-8 [&_input]:!w-[130px] [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:bg-white [&_input]:text-right [&_input]:!text-[14px]',
                  // Reads as a calculation rather than a flat list: the GST
                  // heads are indented and lightened as components, Total GST
                  // closes them off above a hairline, and Round off starts the
                  // next group. Without this every line looked equally
                  // important and the total appeared out of nowhere.
                  '[&>div.tot-sub>span:first-child]:!font-medium [&>div.tot-sub>span:first-child]:!text-[#7C9188] [&>div.tot-sub>span:last-child]:!font-medium [&>div.tot-sub>span:last-child]:!text-[#5A6B62] [&>div.tot-mid]:!mt-2 [&>div.tot-mid]:!border-t [&>div.tot-mid]:!border-[#EAF0E9] [&>div.tot-mid>span:first-child]:!font-bold [&>div.tot-mid>span:last-child]:!font-bold [&>div.tot-rule]:!mt-2 [&>div.tot-rule]:!border-t [&>div.tot-rule]:!border-[#EAF0E9]'
                )
            )}
          >
          <div className="flex items-center justify-between py-0.5"><span className="text-muted-foreground">Taxable value</span><span className="tabular-nums">{formatINR(totals.amount)}</span></div>
          {/* GST split by head, the way it must appear on the invoice: an
              intra-state line is half CGST and half SGST, inter-state is IGST.
              An invoice may legitimately mix the two, so both are summed. */}
          {(() => {
            let cgst = 0
            let igst = 0
            for (const it of items) {
              const g = calc(it).gstAmt
              if (String(it.gst_type || 'CGST_SGST') === 'IGST') igst += g
              else cgst += g / 2
            }
            const round2 = (v: number): number => Math.round(v * 100) / 100
            // The rate to name in brackets. Only when every line carries the
            // same one — an invoice may legitimately mix 5% and 12%, and a
            // single number against a mixed total would be a lie.
            const rates = new Set(items.map((it) => calc(it).gstPct).filter((p) => p > 0))
            const pct = rates.size === 1 ? [...rates][0] : null
            const half = pct == null ? null : Math.round((pct / 2) * 100) / 100
            const rate = (v: number | null): string => (v == null ? '' : ` (${v}%)`)
            return (
              <>
                {cgst > 0.004 && (
                  <>
                    <div className={cn("flex items-center justify-between py-0.5", __WEB__ && "tot-sub")}>
                      <span className="text-muted-foreground">CGST{rate(half)}</span>
                      <span className="tabular-nums">{formatINR(round2(cgst))}</span>
                    </div>
                    <div className={cn("flex items-center justify-between py-0.5", __WEB__ && "tot-sub")}>
                      <span className="text-muted-foreground">SGST{rate(half)}</span>
                      <span className="tabular-nums">{formatINR(round2(cgst))}</span>
                    </div>
                  </>
                )}
                {igst > 0.004 && (
                  <div className={cn("flex items-center justify-between py-0.5", __WEB__ && "tot-sub")}>
                    <span className="text-muted-foreground">IGST{rate(pct)}</span>
                    <span className="tabular-nums">{formatINR(round2(igst))}</span>
                  </div>
                )}
                <div className={cn("flex items-center justify-between py-0.5", __WEB__ && "tot-mid")}>
                  <span className="text-muted-foreground">Total GST{rate(pct)}</span>
                  <span className="tabular-nums">{formatINR(totals.gst)}</span>
                </div>
              </>
            )
          })()}
          <div className={cn('flex items-center justify-between py-0.5', __WEB__ && 'tot-rule')}>
            <span className="text-muted-foreground">
              Round off {header.round_off_manual ? '(manual)' : '(auto)'}
            </span>
            <span className="flex items-center gap-1.5">
              {header.round_off_manual ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  title="Go back to rounding the invoice total to the nearest rupee automatically"
                  onClick={() => setHeader((p) => ({ ...p, round_off_manual: false }))}
                >
                  Auto
                </Button>
              ) : null}
              <Input
                type="number"
                step="0.01"
                className="h-7 w-24 bg-white text-right"
                placeholder="0.00"
                value={header.round_off ?? ''}
                onChange={(e) =>
                  setHeader((p) => ({ ...p, round_off: e.target.value, round_off_manual: e.target.value !== '' }))
                }
              />
            </span>
          </div>
          {freightOnInvoice !== 0 && (
            <div className="flex items-center justify-between py-0.5">
              <span className="text-muted-foreground">
                Less freight
                <span className="ml-1 text-[10px] uppercase tracking-wide">(customer pays the transporter)</span>
              </span>
              <span className="tabular-nums text-rose-700">−{formatINR(Math.abs(freightOnInvoice))}</span>
            </div>
          )}
          <div
            className={cn(
              'mt-1 flex items-center justify-between border-t-2 border-[#1a2c56] pt-1.5 text-[15px] font-bold text-[#1a2c56]',
              // The handoff's lime band — the one figure the eye should land
              // on, spanning the full width of the card. tot-emph opts it out
              // of the card's uniform row type, which would otherwise flatten
              // its 22px figure to the same size as every other line.
              // Equal air above and below. It had mt-3 and nothing under it,
              // so the band hung off the round-off row and sat flush against
              // the line below — which is the lopsidedness that showed.
              __WEB__ && 'tot-emph !mx-0 !my-2 items-baseline border-0 bg-[#C7F03F] !px-[18px] !py-3.5 text-[#12280B]'
            )}
          >
            <span className={cn(__WEB__ && 'text-[11px] font-extrabold uppercase tracking-[.1em] text-[#2E4A0B]')}>Invoice total</span>
            <span className={cn('tabular-nums', __WEB__ && 'text-[22px] font-bold tracking-[-0.03em]')}>{formatINR(invoiceTotal)}</span>
          </div>
          {/* THE TDS ON THIS INVOICE, when it is booked (Customer TDS — its own
              journal, Agst Ref the invoice): what comes off, and what is left
              on the party. Shown here so the invoice says what its ledger says. */}
          {editingGroup &&
            (() => {
              const t = Object.values(tdsByInv).find((x) => String(x.invoice_key) === editingGroup)
              if (!t || !(Number(t.amount) > 0)) return null
              return (
                <>
                  <div className="flex items-center justify-between py-0.5">
                    <span className="text-muted-foreground">
                      Less TDS
                      <span className="ml-1 text-[10px] uppercase tracking-wide">
                        ({String(t.vch_no || 'journal')} · {String(t.ledger || '')})
                      </span>
                    </span>
                    <span className="tabular-nums text-rose-700">−{formatINR(Number(t.amount))}</span>
                  </div>
                  <div className="flex items-center justify-between border-t border-[#D6E2D6] py-1.5 font-bold">
                    <span className="text-[11px] font-extrabold uppercase tracking-[.1em] text-[#33473E]">Net on the party</span>
                    <span className="tabular-nums">{formatINR(Math.round((invoiceTotal - Number(t.amount)) * 100) / 100)}</span>
                  </div>
                </>
              )
            })()}
          </div>
        </div>

        <Dialog open={!!excess} onOpenChange={(o) => !o && !excessBusy && setExcess(null)}>
          <DialogContent className="max-w-[600px] gap-0 overflow-hidden !rounded-[10px] !p-0">
            {/* OVER THE BARGAIN: a forest band, the three figures with the bar
                that splits the item, then the three ways out as cards. */}
            <div className="bg-[#0B3D2E] px-6 py-4 pr-12 text-white">
              <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[.14em] text-[#F2C94C]">
                <AlertTriangle className="h-3.5 w-3.5" /> Bargain short
              </div>
              <DialogTitle className="mt-1 text-[17px] font-extrabold text-white">More than the bargain has left</DialogTitle>
            </div>
            {excess && (() => {
              const it = items[excess.idx] || {}
              const cur = bargains.find((x) => String(x.id) === String(it.sales_bargain_id))
              // Other open bargains of the same customer + product that can take it.
              const nextBargains = bargains.filter(
                (b) =>
                  String(b.id) !== String(it.sales_bargain_id) &&
                  String(b.product_id) === String(it.product_id) &&
                  matchesCustomer(b) &&
                  notExpired(b) &&
                  bargainRoom(String(b.id), -1, items) >= excess.qty - 1e-6
              )
              const sells = calc(it).effQty
              const leftPct = sells > 0 ? Math.max(0, Math.min(100, (excess.balance / sells) * 100)) : 0
              const opts: { key: 'expand' | 'new' | 'existing'; title: string; sub: string; icon: LucideIcon }[] = [
                { key: 'expand', title: 'Add to this bargain', sub: `Top ${cur?.bargain_no || 'it'} up by ${formatNum(excess.qty)} ${excess.uom}`, icon: Plus },
                { key: 'new', title: 'Book a new bargain', sub: `A fresh bargain carries the ${formatNum(excess.qty)} ${excess.uom}`, icon: Receipt },
                { key: 'existing', title: 'Next available bargain', sub: nextBargains.length ? `${nextBargains.length} open bargain${nextBargains.length === 1 ? '' : 's'} can take it` : 'None has room for it', icon: Shuffle }
              ]
              return (
                <div className="space-y-4 px-6 py-5">
                  <p className="text-[13px] font-semibold leading-[1.55] text-[#33473E]">
                    Item {excess.idx + 1} is more than <b className="text-[#0A1F17]">{cur?.bargain_no || 'this bargain'}</b> has left. Choose where the extra goes.
                  </p>
                  <div className="grid grid-cols-3 overflow-hidden rounded-[8px] border border-[#E4ECE3]">
                    {[
                      { k: 'Item sells', v: sells, c: '#0A1F17', bg: '#FFFFFF' },
                      { k: 'Bargain has left', v: excess.balance, c: '#0B6B45', bg: '#F0F8F3' },
                      { k: 'Extra to place', v: excess.qty, c: '#9A5B00', bg: '#FFF8E6' }
                    ].map((t, i) => (
                      <div key={t.k} className={cn('px-4 py-3', i > 0 && 'border-l border-[#E4ECE3]')} style={{ background: t.bg }}>
                        <div className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">{t.k}</div>
                        <div className="mt-1 text-[19px] font-extrabold tabular-nums tracking-[-0.02em]" style={{ color: t.c }}>
                          {formatNum(t.v)} <span className="text-[11px] font-bold text-[#8CA396]">{excess.uom}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div className="flex h-2.5 overflow-hidden rounded-full bg-[#F2C94C]">
                      <div className="h-full bg-[#0B6B45]" style={{ width: `${leftPct}%` }} />
                    </div>
                    <div className="mt-1.5 flex justify-between text-[10.5px] font-semibold text-[#5A6B62]">
                      <span>on {cur?.bargain_no || 'this bargain'}</span>
                      <span>extra</span>
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-3">
                    {opts.map((o) => {
                      const on = excess.mode === o.key
                      const Icon = o.icon
                      return (
                        <button
                          key={o.key}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setExcess((p) => (p ? { ...p, mode: o.key } : p))}
                          className={cn(
                            'relative rounded-[8px] border-[1.5px] px-3 py-3 text-left transition-colors',
                            on ? 'border-[#0B6B45] bg-[#F0F8F3] shadow-[0_0_0_3px_rgba(11,107,69,.12)]' : 'border-[#D6E2D6] bg-white hover:border-[#8CA396]'
                          )}
                        >
                          <span
                            className={cn('flex h-7 w-7 items-center justify-center rounded-[6px]', on ? 'bg-[#0B6B45] text-white' : 'bg-[#EAF0E9] text-[#33473E]')}
                          >
                            <Icon className="h-4 w-4" />
                          </span>
                          {on && <Check className="absolute right-2.5 top-2.5 h-4 w-4 text-[#0B6B45]" />}
                          <div className="mt-2 text-[12.5px] font-extrabold leading-tight text-[#0A1F17]">{o.title}</div>
                          <div className="mt-0.5 text-[11px] font-semibold leading-snug text-[#5A6B62]">{o.sub}</div>
                        </button>
                      )
                    })}
                  </div>

                  <div className="space-y-2.5 rounded-[8px] border border-[#E4ECE3] bg-[#FBFCFA] px-4 py-3 text-[12.5px] text-[#33473E]">
                  {excess.mode === 'expand' ? (
                    <p className="text-[12px] leading-[1.55] text-[#33473E]">
                      {cur?.bargain_no || 'This bargain'} will be increased by{' '}
                      <b>{formatNum(excess.qty)} {excess.uom}</b> (at its own rate) so the whole item stays on it. The
                      top-up is logged as an Addition on the bargain register.
                    </p>
                  ) : excess.mode === 'new' ? (
                    <>
                      <p className="text-[12px] leading-[1.55] text-[#33473E]">
                        The item is split in two: <b>{formatNum(excess.balance)} {excess.uom}</b> stays on{' '}
                        {cur?.bargain_no || 'this bargain'} and a new bargain is created for{' '}
                        {String(header.customer || 'the customer')} carrying the extra{' '}
                        <b>{formatNum(excess.qty)} {excess.uom}</b>.
                      </p>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={excess.diffRate}
                          onCheckedChange={(v) => setExcess((p) => (p ? { ...p, diffRate: v } : p))}
                        />
                        <span>A different rate applies to the extra quantity</span>
                      </div>
                      {excess.diffRate && (
                        <div className="flex flex-col gap-1.5">
                          <Label className="text-[#33473E]">Rate for the extra qty (per {excess.uom})</Label>
                          <Input
                            type="number"
                            className="bg-white"
                            value={excess.rate}
                            onChange={(e) => setExcess((p) => (p ? { ...p, rate: e.target.value } : p))}
                          />
                          <p className="text-[12px] leading-[1.55] text-[#33473E]">The new line is invoiced at this rate.</p>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      <Label className="text-[#33473E]">Next bargain for the extra qty</Label>
                      {nextBargains.length === 0 ? (
                        <p className="text-[12px] leading-[1.55] text-[#33473E]">
                          No other open bargain for {String(header.customer || 'this customer')} has{' '}
                          {formatNum(excess.qty)} {excess.uom} free — book it as a new bargain, or add it to this one.
                        </p>
                      ) : (
                        <>
                          <Select
                            value={excess.targetBargainId}
                            onValueChange={(v) => setExcess((p) => (p ? { ...p, targetBargainId: v } : p))}
                          >
                            <SelectTrigger className="bg-white"><SelectValue placeholder="Select bargain" /></SelectTrigger>
                            <SelectContent>
                              {nextBargains
                                .slice()
                                .sort((a, b) => String(a.bargain_date || '').localeCompare(String(b.bargain_date || '')))
                                .map((b) => (
                                  <SelectItem key={b.id} value={String(b.id)}>
                                    {b.bargain_no} · BAL {formatNum(bargainRoom(String(b.id), -1, items))} · {formatINR(b.rate)}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                          <p className="text-[12px] leading-[1.55] text-[#33473E]">
                            The item is split in two and the extra line keeps the rate you typed — the chosen bargain&apos;s
                            own rate is not applied, so change it on the line if it should differ.
                          </p>
                        </>
                      )}
                    </div>
                  )}
                  </div>
                </div>
              )
            })()}
            <div className="flex items-center justify-end gap-2 border-t border-[#E4ECE3] bg-white px-6 py-3.5">
              <Button variant="outline" onClick={() => setExcess(null)} disabled={excessBusy}>Cancel</Button>
              <Button className="bg-[#0B3D2E] hover:bg-[#0B6B45]" onClick={() => void resolveExcess()} disabled={excessBusy}>
                {excessBusy
                  ? 'Saving…'
                  : excess?.mode === 'expand'
                    ? 'Top up & save'
                    : excess?.mode === 'existing'
                      ? 'Allocate & save'
                      : 'Add bargain & save'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <div
          className={cn(
            'flex items-center justify-end gap-2 border-t px-4 py-2.5',
            __WEB__ ? 'border-[#D6E2D6] bg-white px-6 py-3.5' : 'rounded-b-md border-[#d9d2b8] bg-[#f1ecd9]'
          )}
        >
          {__WEB__ ? (
            <span className="mr-auto flex items-center gap-2 text-[12.5px] font-semibold text-[#5A6B62]">
              <span className="rounded-[2px] bg-[#EAF0E9] px-1.5 py-1 text-[11.5px] font-bold text-[#33473E]">Ctrl+A</span>
              accepts, like Tally — or use the button.
            </span>
          ) : (
            <span className="mr-auto text-[11px] text-muted-foreground">
              Ctrl+A accepts, like Tally — or use the button.
            </span>
          )}
          <Button
            variant="outline"
            className={cn('bg-white', __WEB__ && 'h-12 rounded-[4px] border-[1.5px] border-[#C3D2C6] px-6 text-[14px] font-extrabold tracking-[.03em] text-[#33473E]')}
            onClick={() => (onBack ? onBack() : setFormPage(false))}
            disabled={saving}
          >
            {__WEB__ ? 'CANCEL' : 'Cancel'}
          </Button>
          <Button
            className={cn(
              'bg-[#1a2c56] hover:bg-[#24407e]',
              __WEB__ && 'h-12 rounded-[4px] bg-[#0B3D2E] px-7 text-[14px] font-extrabold tracking-[.03em] text-[#C7F03F] hover:bg-[#0f4f3b]'
            )}
            onClick={() => void save()}
            disabled={saving}
          >
            {__WEB__ && !saving && <Check className="h-5 w-5" />}
            {saving ? 'Saving…' : editingGroup ? (__WEB__ ? 'SAVE CHANGES' : 'Save changes') : (__WEB__ ? 'ACCEPT INVOICE' : 'Accept invoice')}
          </Button>
        </div>
      </div>
      )}

      <HistoryDialog target={hist.target} onClose={hist.close} />

      {/* Reject — the customer refused the consignment before it was fully delivered */}
      {/* Marking Unloaded: capture what the transporter actually delivered. */}
      <Dialog open={gapsOpen} onOpenChange={setGapsOpen}>
        <DialogContent
          // Capped to the window and scrolled INSIDE, because this list is as
          // long as the books are wrong — 38 numbers across two series here.
          // Uncapped, the panel grew taller than the screen; being centred, it
          // overflowed equally off the top and the bottom, which carried the
          // ✕ (pinned to the panel's own top corner) clean off the display.
          // There was nothing to scroll either: the panel WAS the overflow.
          //
          // dvh, not vh, so a phone's address bar shrinking the viewport
          // doesn't leave the last row under it.
          className="flex max-h-[88dvh] w-[min(96vw,46rem)] max-w-none flex-col gap-0 p-0"
          // Escape and click-outside close this one. The shared dialog refuses
          // both to stop a half-filled form being thrown away by accident —
          // sound for a form, wrong for a report, where there is nothing to
          // lose and every instinct for getting out of a window is disabled.
          onEscapeKeyDown={() => {}}
          onInteractOutside={() => {}}
        >
          {/* Fixed head. pr-14 keeps the title clear of the ✕ sitting in the
              corner, which the old padding had it running under. */}
          <DialogHeader className="shrink-0 border-b px-5 py-4 pr-14">
            <DialogTitle>Missing invoice numbers</DialogTitle>
            <p className="text-[11.5px] leading-snug text-muted-foreground">
              Numbers with no invoice against them, counted from the lowest to the highest you have actually used.
              {(dateFrom || dateTo) && ' Limited to the dates set on the register.'}
            </p>
          </DialogHeader>

          {/* min-h-0 is what makes the scroll work: without it a flex child
              refuses to shrink below its content and the cap does nothing. */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {gapsBusy && <div className="py-8 text-center text-muted-foreground">Checking…</div>}

            {!gapsBusy &&
              ((gaps?.series as Row[]) || []).map((sr) => (
                <div key={String(sr.prefix)} className="overflow-hidden rounded-lg border">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-muted/40 px-3.5 py-2.5">
                    <span className="doc-ref text-[13.5px] font-bold">{String(sr.prefix)}</span>
                    <span className="text-[11.5px] tabular-nums text-muted-foreground">
                      {String(sr.used)} used · {String(sr.from)}–{String(sr.to)}
                    </span>
                    <span className="ml-auto flex items-center gap-1.5">
                      {Number(sr.voucher_only_count) > 0 && (
                        <span className="rounded bg-sky-100 px-2 py-0.5 text-[11.5px] font-semibold tabular-nums text-sky-900">
                          {String(sr.voucher_only_count)} voucher only
                        </span>
                      )}
                      {Number(sr.trading_count) > 0 && (
                        <span className="rounded bg-[#EAF2FC] px-2 py-0.5 text-[11.5px] font-semibold tabular-nums text-[#1B4E82]">
                          {String(sr.trading_count)} trading
                        </span>
                      )}
                      {Number(sr.cancelled_count) > 0 && (
                        <span className="rounded px-2 py-0.5 text-[11.5px] font-semibold tabular-nums text-amber-900 bg-amber-100">
                          {String(sr.cancelled_count)} cancelled
                        </span>
                      )}
                      <span
                        className={cn(
                          'rounded px-2 py-0.5 text-[11.5px] font-semibold tabular-nums',
                          sr.range_too_wide
                            ? 'bg-amber-100 text-amber-900'
                            : Number(sr.missing_count)
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-emerald-100 text-emerald-800'
                        )}
                        title={
                          sr.range_too_wide
                            ? 'This series spans an implausibly wide range — usually a random-placeholder or a mistyped number — so it is not checked for gaps.'
                            : undefined
                        }
                      >
                        {sr.range_too_wide
                          ? 'range too wide to check'
                          : Number(sr.missing_count)
                            ? `${sr.missing_count} missing`
                            : 'none missing'}
                      </span>
                    </span>
                  </div>

                  {Number(sr.missing_count) > 0 && (
                    <>
                      {/* One row per NUMBER.
                          
                          These get read out, ticked off against a bill book and
                          copied into a note to the auditor, and every one of
                          those jobs works down a list one number at a time. A
                          collapsed range reads well but has to be expanded by
                          hand before it can be used.
                          
                          With one number per row the count column is always 1,
                          so it is gone — and so is the wording that used to
                          explain the grouping. */}
                      <table className="w-full text-[12px]">
                        <thead className="bg-muted/60 text-[10px] uppercase tracking-widest text-muted-foreground">
                          <tr>
                            <th className="w-10 px-3 py-2 text-right font-semibold">Sl.</th>
                            <th className="px-3 py-2 text-left font-semibold">Invoice no</th>
                            <th className="w-[310px] px-3 py-2 text-right font-semibold">Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {((sr.missing as number[]) || [])
                            .slice()
                            .sort((a, b) => a - b)
                            .map((num, i) => (
                              <tr key={num} className="border-t transition-colors hover:bg-muted/30">
                                <td className="px-3 py-1.5 text-right text-[11px] tabular-nums text-muted-foreground">{i + 1}</td>
                                <td className="doc-ref px-3 py-1.5 font-semibold tabular-nums text-rose-800">
                                  {String(sr.prefix)}/{num}
                                </td>
                                {/* The two things anybody does about a gap: book
                                    the bill that belongs to it, or record that the
                                    number was voided. Both stay on one line —
                                    wrapped labels made the list twice as tall
                                    and much harder to read down. */}
                                <td className="px-3 py-1.5">
                                  <div className="flex justify-end gap-1.5">
                                    <button
                                      type="button"
                                      className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
                                      title={`Open a new invoice numbered ${sr.prefix}/${num}`}
                                      onClick={() => bookGap(String(sr.prefix), num)}
                                    >
                                      <Plus className="h-3.5 w-3.5 shrink-0" />
                                      Book
                                    </button>
                                    <button
                                      type="button"
                                      className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-amber-200 bg-amber-50 px-2.5 text-[11px] font-semibold text-amber-900 transition-colors hover:bg-amber-100"
                                      title={`Record ${sr.prefix}/${num} as cancelled, so it stops reading as missing`}
                                      onClick={() => {
                                        setVoidTarget({ prefix: String(sr.prefix), number: num })
                                        setVoidReason('')
                                      }}
                                    >
                                      <Ban className="h-3.5 w-3.5 shrink-0" />
                                      Cancelled
                                    </button>
                                    <button
                                      type="button"
                                      className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border border-[#B9D3F0] bg-[#EAF2FC] px-2.5 text-[11px] font-semibold text-[#1B4E82] transition-colors hover:bg-[#DCEAFB]"
                                      title={`Record ${sr.prefix}/${num} as used on a trading sale, so it stops reading as missing`}
                                      onClick={() => {
                                        setVoidTarget({ prefix: String(sr.prefix), number: num, kind: 'trading' })
                                        setVoidReason('')
                                      }}
                                    >
                                      <Tag className="h-3.5 w-3.5 shrink-0" />
                                      Trading
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </>
                  )}

                  {/* Numbers used by a sales voucher with no sales entry
                      behind it (booked from Tally's register, or by hand) —
                      in the books, so not missing. */}
                  {((sr.voucher_only as Row[]) || []).length > 0 && (
                    <div className="border-t bg-sky-50/60 px-3 py-2">
                      <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-sky-900/70">
                        In the books as a sales voucher — accounted for, not missing
                      </div>
                      <div className="space-y-1">
                        {((sr.voucher_only as Row[]) || []).map((vv) => (
                          <div key={String(vv.number)} className="flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
                            <span className="doc-ref font-semibold tabular-nums">
                              {String(sr.prefix)}/{String(vv.number)}
                            </span>
                            <span className="text-muted-foreground">
                              {String(vv.party || '—')} · {formatINR(Number(vv.amount))}
                            </span>
                            <span className="text-muted-foreground/70">· {formatDate(String(vv.date))}</span>
                            <span className="rounded bg-white px-1.5 text-[10.5px] font-semibold text-sky-800">
                              {vv.code ? String(vv.code) : 'voucher'}
                              {vv.from_tally ? ' · from Tally' : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {((sr.trading as Row[]) || []).length > 0 && (
                    <div className="border-t bg-[#F3F7FD] px-3 py-2">
                      <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-[#1B4E82]/80">
                        Trading sale — accounted for, not missing
                      </div>
                      <div className="space-y-1">
                        {((sr.trading as Row[]) || []).map((tv) => (
                          <div key={String(tv.number)} className="flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
                            <span className="doc-ref font-semibold tabular-nums">
                              {String(sr.prefix)}/{String(tv.number)}
                            </span>
                            <span className="rounded bg-[#EAF2FC] px-1.5 text-[10.5px] font-bold text-[#1B4E82]">Trading</span>
                            {tv.reason ? <span className="text-muted-foreground">{String(tv.reason)}</span> : null}
                            {tv.cancelled_on && <span className="text-muted-foreground/70">· {formatDate(String(tv.cancelled_on))}</span>}
                            <button
                              type="button"
                              className="text-[11px] font-medium text-sky-700 hover:underline"
                              onClick={() => void undoVoid(String(sr.prefix), Number(tv.number))}
                            >
                              Undo
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Voided numbers, kept in view. Leaving them out entirely
                      would answer the auditor's question by hiding it. */}
                  {((sr.cancelled as Row[]) || []).length > 0 && (
                    <div className="border-t bg-muted/30 px-3 py-2">
                      <div className="mb-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                        Cancelled — accounted for, not missing
                      </div>
                      <div className="space-y-1">
                        {((sr.cancelled as Row[]) || []).map((cv) => (
                          <div key={String(cv.number)} className="flex flex-wrap items-baseline gap-x-2 text-[11.5px]">
                            <span className="doc-ref font-medium tabular-nums line-through decoration-muted-foreground/50">
                              {String(sr.prefix)}/{String(cv.number)}
                            </span>
                            <span className="text-muted-foreground">{String(cv.reason || 'no reason recorded')}</span>
                            {cv.cancelled_on && (
                              <span className="text-muted-foreground/70">· {formatDate(String(cv.cancelled_on))}</span>
                            )}
                            <button
                              type="button"
                              className="text-[11px] font-medium text-sky-700 hover:underline"
                              onClick={() => void undoVoid(String(sr.prefix), Number(cv.number))}
                            >
                              Undo
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* A number keyed under a misspelt prefix is a typo, not a
                      lost bill. It would otherwise read as missing from one
                      series and invisible in another. */}
                  {((sr.strays as Row[]) || []).length > 0 && (
                    <div className="border-t bg-amber-50 px-3 py-2 text-[11.5px] leading-snug text-amber-900">
                      <b>Not missing</b> — these were keyed with the prefix spelt differently:{' '}
                      {((sr.strays as Row[]) || []).map((x) => String(x.as)).join(', ')}. Worth correcting the invoice
                      number itself.
                    </div>
                  )}
                </div>
              ))}

            {!gapsBusy && ((gaps?.unparsed as string[]) || []).length > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[11.5px] leading-snug text-amber-900">
                <b>No number in these invoice fields</b>, so they count towards no series:{' '}
                {((gaps?.unparsed as string[]) || []).join(' · ')}
              </div>
            )}

            {!gapsBusy && !((gaps?.series as Row[]) || []).length && (
              <div className="py-8 text-center text-muted-foreground">No numbered invoices in this range.</div>
            )}
          </div>

          {/* A named way out, not only the ✕. The corner glyph is faint, and on
              a panel that had overflowed the screen it was not there at all —
              so a button that says what it does earns its row. */}
          <DialogFooter className="shrink-0 border-t px-5 py-3">
            <Button variant="outline" onClick={() => setGapsOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Voiding a number asks why, because that reason is the whole value of the
          record: "spoiled in the printer" closes the question, a blank does not.
          Kept as its own small dialog rather than a prompt, so the number being
          voided is visible while the reason is typed. */}
      <Dialog open={!!voidTarget} onOpenChange={(o) => !o && !voidBusy && setVoidTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {voidTarget?.kind === 'trading' ? 'Trading sale' : 'Cancel'} {voidTarget ? `${voidTarget.prefix}/${voidTarget.number}` : 'invoice number'}
            </DialogTitle>
          </DialogHeader>
          {voidTarget?.kind === 'trading' ? (
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              This records the number as used on a trading sale. It stops reading as missing and is listed under
              Trading sale. Nothing is posted. A note (party, amount) is optional.
            </p>
          ) : (
          <p className="text-[12px] leading-relaxed text-muted-foreground">
            This records the number as deliberately voided — a spoiled form, a bill cancelled before
            it went out. It stops reading as missing and starts reading as accounted for. Nothing is
            posted: no stock moves and no ledger entry is made, because no invoice ever existed.
          </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label className="text-[10px] uppercase tracking-wide text-muted-foreground">{voidTarget?.kind === 'trading' ? 'Note (optional)' : 'Reason'}</Label>
            <Input
              autoFocus
              placeholder={voidTarget?.kind === 'trading' ? 'e.g. party, amount' : 'e.g. spoiled in the printer'}
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (voidReason.trim() || voidTarget?.kind === 'trading')) void confirmVoid()
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoidTarget(null)} disabled={voidBusy}>
              Keep it
            </Button>
            <Button onClick={confirmVoid} disabled={voidBusy || (!voidReason.trim() && voidTarget?.kind !== 'trading')}>
              {voidBusy ? 'Recording…' : voidTarget?.kind === 'trading' ? 'Record as trading sale' : 'Record as cancelled'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!cancelInv} onOpenChange={(o) => !o && !cancelling && setCancelInv(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Cancel delivery {cancelInv?.first.invoice_no || ''}</DialogTitle>
          </DialogHeader>
          <p className="text-[12px] text-muted-foreground">
            The customer called this load off before it was unloaded, so there is no received quantity to record and
            the invoice is marked <b>Cancelled</b> rather than delivered. The transporter still carried it, so the
            freight is charged on the quantity below — the dispatched figure, which you can change if only part of the
            load actually travelled. Stock, the journal and the credit note are untouched, exactly as with a rejection.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label className="text-[10px] uppercase tracking-wide text-muted-foreground">Reason</Label>
            <Input
              autoFocus
              placeholder="e.g. customer cancelled the order while in transit"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </div>
          <div className="overflow-hidden rounded-md border">
            <div className="grid grid-cols-[minmax(0,1fr)_84px_96px] items-center gap-2 border-b bg-muted/60 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              <span>Product</span>
              <span className="text-right">Dispatched</span>
              <span className="text-right">Freight on</span>
            </div>
            {(cancelInv?.lines || []).map((l) => (
              <div key={String(l.id)} className="grid grid-cols-[minmax(0,1fr)_84px_96px] items-center gap-2 border-b px-3 py-1.5 last:border-0">
                <span className="min-w-0 truncate text-[13px]">{l.product_name}</span>
                <span className="text-right text-[12px] tabular-nums text-muted-foreground">{formatNum(l.qty)}</span>
                <Input
                  type="number"
                  className="h-8 text-right tabular-nums"
                  value={cancelQty[String(l.id)] ?? ''}
                  onChange={(e) => setCancelQty((p) => ({ ...p, [String(l.id)]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Freight will be billed on <b>{formatNum(cancelFreightQty)} {cancelInv?.first.uom || 'MT'}</b> in total.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelInv(null)} disabled={cancelling}>Keep the delivery</Button>
            <Button variant="destructive" onClick={() => void confirmCancel()} disabled={cancelling || !cancelReason.trim()}>
              {cancelling ? 'Cancelling…' : 'Cancel delivery'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!unloadInv} onOpenChange={(o) => !o && !unloadSaving && setUnloadInv(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {String(unloadInv?.first.dispatch_stage) === 'unloaded' ? 'Received qty — ' : 'Unload '}
              {unloadInv?.first.invoice_no || 'this invoice'}
            </DialogTitle>
          </DialogHeader>
          <p className="text-[12px] text-muted-foreground">
            Enter the quantity the transporter actually delivered. It is recorded against the invoice, shown in its details,
            feeds the dispatch register, and prices the freight — so every line has to be filled in.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label className="text-[10px] uppercase tracking-wide text-muted-foreground">Unloaded date</Label>
            <div className="w-44"><DatePicker value={unloadDate} onChange={(v) => setUnloadDate(v || todayISO())} /></div>
          </div>
          <div className="overflow-hidden rounded-md border">
            <div className="grid grid-cols-[minmax(0,1fr)_78px_92px_72px_72px] items-center gap-2 border-b bg-muted/60 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              <span>Product</span>
              <span className="text-right">Dispatched</span>
              <span className="text-right">Received</span>
              <span className="text-right">Total shortage</span>
              <span className="text-right">Deductible</span>
            </div>
            {(unloadInv?.lines || []).map((l, li) => {
              const raw = unloadQty[String(l.id)]
              const short = raw === '' || raw == null ? null : Number(l.qty) - Number(raw)
              // Judged as it is typed, so the desk knows at the keyboard whether
              // the delivery it is recording is a normal one or one somebody
              // will have to make a claim about. Quantities only — this desk is
              // shown no rates and no values, and that does not change here.
              // The allowance is the whole invoice's, judged on every line as typed.
              const sh = invoiceShortages(
                (unloadInv?.lines || []).map((x) => {
                  const v = unloadQty[String(x.id)]
                  return { ...x, received_qty: v === '' || v == null ? null : Number(v) }
                }),
                defaultShortagePct
              )[li]
              return (
                <div key={String(l.id)} className="grid grid-cols-[minmax(0,1fr)_78px_92px_72px_72px] items-center gap-2 border-b px-3 py-1.5 last:border-0">
                  <span className="min-w-0 truncate text-[13px]">{l.product_name}</span>
                  <span className="text-right text-[12px] tabular-nums text-muted-foreground">{formatNum(l.qty)}</span>
                  <Input
                    type="number"
                    className={cn('h-8 text-right tabular-nums', (raw ?? '') === '' && 'border-rose-400')}
                    placeholder="Required"
                    // The cursor starts in the first line's received qty, selected so typing replaces it.
                    autoFocus={li === 0}
                    onFocus={(e) => e.currentTarget.select()}
                    value={raw ?? ''}
                    onChange={(e) => setUnloadQty((p) => ({ ...p, [String(l.id)]: e.target.value }))}
                  />
                  <span
                    className={cn(
                      'text-right text-[12px] tabular-nums',
                      short != null && short > 0.0005 ? 'text-rose-600' : 'text-muted-foreground'
                    )}
                  >
                    {short == null ? '—' : formatNum(short)}
                  </span>
                  <span
                    className="text-right text-[11px] tabular-nums"
                    title={`${sh.pct}% of ${formatNum(l.qty)} — ${BASIS_LABEL[sh.basis]}`}
                  >
                    {!sh.applies || short == null ? (
                      <span className="text-muted-foreground" title={`Allowed transit loss ${formatNum(sh.allowedQty)}`}>—</span>
                    ) : sh.within ? (
                      <span className="font-medium text-emerald-700" title={`Inside the allowed ${formatNum(sh.allowedQty)}`}>nil · within</span>
                    ) : (
                      <span className="font-semibold text-rose-700">+{formatNum(sh.excessQty)}</span>
                    )}
                  </span>
                </div>
              )
            })}
            <div className="border-t bg-muted/40 px-3 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
              <span className="font-medium">Total shortage</span> is dispatched less received.{' '}
              <span className="font-medium">Deductible</span> is the part beyond the transit loss agreed for this delivery —
              inside it, nothing is deducted (<span className="font-medium text-emerald-700">nil · within</span>).
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUnloadInv(null)} disabled={unloadSaving}>Cancel</Button>
            <Button
              onClick={() => void confirmUnload()}
              disabled={unloadSaving || (unloadInv?.lines || []).some((l) => (unloadQty[String(l.id)] ?? '') === '')}
              title={
                (unloadInv?.lines || []).some((l) => (unloadQty[String(l.id)] ?? '') === '')
                  ? 'Fill in the received qty on every line first'
                  : undefined
              }
            >
              {unloadSaving ? 'Saving…' : 'Mark unloaded'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <GateEntriesDialog
        open={!!gateInv}
        onClose={() => setGateInv(null)}
        heading={`Invoice ${String(gateInv?.first?.invoice_no || '')}`}
        subheading={String(gateInv?.first?.customer_name || gateInv?.first?.customer || '') || undefined}
        query={{
          saleIds: (gateInv?.lines || []).map((l) => Number(l.id)).filter((x) => x > 0),
          invoiceGroup: String(gateInv?.first?.invoice_group || '') || undefined
        }}
      />

      <ShortageNoteDialog
        ask={shortAsk}
        onClose={() => setShortAsk(null)}
        onDone={() => {
          void loadShortNotes()
          // On the desk a mapped delivery leaves the list.
          if (unloadOnly) void load(true)
        }}
      />

      <SupplyTransferDialog
        saleId={supplyAsk}
        onClose={() => setSupplyAsk(null)}
        onDone={() => {
          void loadTds()
          void load(true)
        }}
      />
      <SaleTdsDialog
        saleId={tdsAsk?.id ?? null}
        afterSave={tdsAsk?.afterSave}
        onClose={() => setTdsAsk(null)}
        onDone={() => {
          void loadTds()
          // On the TDS desk a booked invoice leaves the list.
          if (TDS_DESK()) void load(true)
        }}
      />

      <Dialog open={!!commentInv} onOpenChange={(o) => !o && setCommentInv(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Comments · {commentInv?.first.invoice_no || 'this invoice'}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {!(commentsOf.get(String(commentInv?.group))?.length) && <p className="py-3 text-center text-[12px] text-muted-foreground">No comment yet.</p>}
            {(commentsOf.get(String(commentInv?.group)) || []).map((c) => (
              <div key={String(c.id)} className="rounded-md border border-[#DCE7DB] bg-[#F7FAF6] px-3 py-2">
                <div className="flex items-center gap-2 text-[11px] font-semibold text-[#5A6B62]">
                  <span className="font-bold text-[#0A1F17]">{String(c.created_by || '—')}</span>
                  <span>{String(c.created_at || '').replace('T', ' ').slice(0, 16)}</span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    title="Delete this comment"
                    onClick={() =>
                      void window.api.sales
                        .commentDelete(Number(c.id))
                        .then(loadComments)
                        .catch((e) => toast.error(errText(e)))
                    }
                    className="text-[#8CA396] hover:text-[#B3261E]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="mt-1 whitespace-pre-wrap text-[13px] text-[#0A1F17]">{String(c.body)}</div>
              </div>
            ))}
          </div>
          <textarea
            className="min-h-[4rem] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring"
            placeholder="Write a comment… (Ctrl Enter adds it)"
            value={commentText}
            onChange={(e) => setCommentText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) {
                e.preventDefault()
                void addComment()
              }
            }}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCommentInv(null)}>Close</Button>
            <Button onClick={() => void addComment()} disabled={commentBusy || !commentText.trim()}>
              {commentBusy ? 'Saving…' : 'Add comment'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!rejectInv} onOpenChange={(o) => !o && !rejecting && setRejectInv(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Reject {rejectInv?.first.invoice_no || 'this invoice'}</DialogTitle>
          </DialogHeader>
          <p className="text-[12px] text-muted-foreground">
            Marks this invoice Rejected — it drops out of the Gate Out picker and the "Produce more" demand calc but
            stays on record. This does not touch stock or the journal; if it needs correcting (e.g. a Credit Note),
            do that separately.
          </p>
          <div className="flex flex-col gap-1.5">
            <Label>Reason <span className="text-red-600">*</span></Label>
            {rejectFavs.length > 0 && (
              <select
                value=""
                onChange={(e) => e.target.value && setRejectReason(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm"
                title="Pick one of the reasons saved with ★"
              >
                <option value="">★ Pick a favourite reason…</option>
                {rejectFavs.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            )}
            <div className="relative">
              <textarea
                className="min-h-[5rem] w-full rounded-md border border-input bg-transparent px-3 py-2 pr-9 text-sm shadow-sm placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                placeholder="e.g. Customer refused the consignment — diverted to another party"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                autoFocus
              />
              <button
                type="button"
                disabled={!rejectReason.trim()}
                onClick={() => void starReject()}
                title={rejectStarred ? 'Take this reason off the favourites' : 'Save this reason as a favourite — pick it from the list next time'}
                className="absolute right-2 top-2 rounded p-0.5 disabled:opacity-30"
              >
                <Star className={cn('h-4 w-4', rejectStarred ? 'fill-[#E0A100] text-[#E0A100]' : 'text-[#8CA396]')} />
              </button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectInv(null)} disabled={rejecting}>Cancel</Button>
            <Button className="bg-rose-600 hover:bg-rose-700" onClick={() => void saveReject()} disabled={rejecting}>
              {rejecting ? 'Saving…' : 'Reject invoice'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Full-invoice drawer — the design handoff's right-side panel. Website
          only; read-only, so nothing in here can change the invoice. */}
      {__WEB__ && drawer && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[rgba(10,31,23,.42)]" onClick={() => setDrawer(null)}>
          <div
            className="flex h-full w-[760px] max-w-full flex-col bg-[#F1F5EF] shadow-[-16px_0_40px_rgba(10,31,23,.22)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex-none bg-[#0B3D2E] px-6 py-4 text-white">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2.5">
                    <div className="text-2xl font-bold tracking-[-0.02em]">{String(drawer.first.invoice_no || '—')}</div>
                    <span className="inline-flex items-center gap-1 rounded-[3px] bg-[#C7F03F] px-2 py-1 text-[10.5px] font-extrabold uppercase tracking-[.05em] text-[#12280B]">
                      <Truck className="h-3.5 w-3.5" />
                      {stageInfo(drawer.first).label}
                    </span>
                  </div>
                  <div className="mt-1.5 text-[13.5px] font-semibold text-[#8FBFA8]">
                    {formatDate(drawer.first.sale_date)} · {String(drawer.first.customer || '—')}
                  </div>
                </div>
                <button
                  onClick={() => setDrawer(null)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[3px] bg-white/10 hover:bg-white/20"
                  title="Close"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {(() => {
                // WHAT THE CUSTOMER RECEIVED — once unloaded, beside what was dispatched.
                const recLines = drawer.lines.filter((l) => l.received_qty != null && String(l.received_qty) !== '')
                const rec = recLines.length ? recLines.reduce((t, l) => t + (Number(l.received_qty) || 0), 0) : null
                const short = rec != null ? Math.round((Number(drawer.qty) - rec) * 1000) / 1000 : 0
                const tiles: { k: string; v: string; sub?: string; warn?: boolean }[] = [
                  { k: 'Qty', v: formatNum(drawer.qty) },
                  { k: 'Received', v: rec != null ? formatNum(rec) : '—', sub: rec == null ? 'not received yet' : short > 0.0005 ? `short ${formatNum(short)}` : short < -0.0005 ? `over ${formatNum(-short)}` : 'in full', warn: short > 0.0005 },
                  { k: 'Freight', v: String(drawer.first.freight_term || 'FREIGHT_ON_GOODS') === 'DLD' ? 'FOR' : 'Ex' },
                  { k: 'Items', v: `${drawer.lines.length} item${drawer.lines.length > 1 ? 's' : ''}` }
                ]
                // THE SHORTAGE IN QTY AND RUPEES — total, allowed transit loss, deductible;
                // each at the line's rate, without and with its GST.
                const sum = shortageSums(recLines, defaultShortagePct)
                const uom = String(drawer.first.uom || 'MT')
                return (
                  <>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {tiles.map((st) => (
                        <div key={st.k} className="rounded-[4px] border border-[#D6E2D6] bg-white p-3">
                          <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#7C9188]">{st.k}</div>
                          <div className="mt-1 text-[19px] font-bold">{st.v}</div>
                          {st.sub && <div className={cn('text-[10.5px] font-bold', st.warn ? 'text-[#B3261E]' : 'text-[#7C9188]')}>{st.sub}</div>}
                        </div>
                      ))}
                    </div>
                    {rec != null && sum.short[0] > 0.0005 && (
                      <div className="mt-3">
                        <ShortageTable sum={sum} uom={uom} />
                      </div>
                    )}
                  </>
                )
              })()}

              <div className="mb-2 mt-5 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#7C9188]">Line items</div>
              <div className="overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
                {drawer.lines.map((l, i) => (
                  <div key={i} className="flex justify-between gap-3 border-b border-[#EAF0E9] p-3 last:border-0">
                    <div className="min-w-0">
                      {/* A packed line is sold as its SKU, not as the bulk oil
                          behind it — name it that way when there is one. */}
                      <div className="text-[13.5px] font-bold">{String(l.packaging_name || l.product_name || '—')}</div>
                      <div className="mt-0.5 text-[11.5px] text-[#5A6B62]">
                        {formatNum(l.qty)} × {formatINR(l.rate)}
                      </div>
                    </div>
                    <div className="flex-none text-[14px] font-bold">
                      {formatINR(Number(l.amount) || Number(l.qty) * Number(l.rate))}
                    </div>
                  </div>
                ))}
                <div className="flex items-baseline justify-between bg-[#C7F03F] px-3 py-3.5">
                  <span className="text-[10.5px] font-extrabold uppercase tracking-[.08em] text-[#2E4A0B]">Invoice total</span>
                  <span className="text-[19px] font-bold tracking-[-0.02em] text-[#12280B]">{formatINR(drawer.net)}</span>
                </div>
              </div>

              {/* Where the dispatch has got to, above the audit trail. The
                  trail records the gate movements as they happen; this says
                  the three dates in the order they occur, so "when did it
                  leave and when did it land" needs no reading of events. A
                  stage with no date yet is shown greyed rather than hidden —
                  the gap IS the answer to where it has got to. */}
              {(() => {
                const f = drawer.first
                const stage = String(f.dispatch_stage || (f.status === 'done' ? 'unloaded' : 'pending'))
                const rank = { pending: 0, loaded: 1, transit: 2, unloaded: 3 }[stage] ?? 0
                const steps = [
                  { key: 'Loaded', date: f.loaded_date, at: 1 },
                  { key: 'In transit', date: f.transit_date, at: 2 },
                  { key: 'Unloaded', date: f.unloaded_date, at: 3 }
                ]
                if (rank === 0 && !steps.some((x) => x.date)) return null
                return (
                  <>
                    <div className="mb-2 mt-5 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#7C9188]">
                      Dispatch
                    </div>
                    <div className="grid grid-cols-3 gap-px overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-[#E4ECE3]">
                      {steps.map((x) => {
                        const done = rank >= x.at
                        return (
                          <div key={x.key} className={cn('bg-white px-3 py-2.5', done && 'bg-[#F4FBF6]')}>
                            <div
                              className={cn(
                                'flex items-center gap-1.5 text-[9px] font-extrabold uppercase tracking-[.12em]',
                                done ? 'text-[#0B6B45]' : 'text-[#A8B8AE]'
                              )}
                            >
                              {done && <Check className="h-3 w-3 shrink-0" />}
                              {x.key}
                            </div>
                            <div
                              className={cn(
                                'doc-ref mt-1 whitespace-nowrap text-[13px] font-bold tabular-nums',
                                x.date ? 'text-[#0A1F17]' : 'text-[#C3D2C6]'
                              )}
                            >
                              {x.date ? formatDate(x.date) : '—'}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </>
                )
              })()}

              {/* Collapsible — the trail grows with every edit and gate
                  movement, and a long one pushes the invoice out of view. */}
              <button
                type="button"
                onClick={() => setActivityOpen((v) => !v)}
                className="mb-2 mt-5 flex w-full items-center gap-1.5 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#7C9188]"
              >
                Activity
                {activity.length > 0 && (
                  <span className="rounded-[2px] bg-[#EAF0E9] px-1.5 py-0.5 text-[9.5px] font-extrabold text-[#7C9188]">
                    {activity.length}
                  </span>
                )}
                <ChevronRight className={cn('ml-auto h-4 w-4 transition-transform', activityOpen && 'rotate-90')} />
              </button>
              {activityOpen && (
              <div className="rounded-[4px] border border-[#D6E2D6] bg-white px-3.5 py-1.5">
                {activityLoading ? (
                  <div className="py-6 text-center text-[12.5px] text-[#7C9188]">Loading…</div>
                ) : activity.length === 0 ? (
                  <div className="py-6 text-center text-[12.5px] text-[#7C9188]">Nothing recorded against this invoice yet.</div>
                ) : (
                  activity.map((a, i) => {
                    const Ico = a.kind === 'created' ? CheckCircle2 : a.kind === 'in' ? LogIn : a.kind === 'out' ? LogOut : Pencil
                    return (
                      <div key={i} className="flex gap-3 border-b border-[#EAF0E9] py-2.5 last:border-0">
                        <Ico className="mt-0.5 h-[19px] w-[19px] shrink-0 text-[#12855A]" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-bold">{a.what}</div>
                          <div className="mt-0.5 text-[11.5px] font-semibold text-[#7C9188]">{activityStamp(a.when) || '—'}</div>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* WHAT THIS INVOICE PUT IN THE LEDGERS — see LedgerPostings. */}
      <LedgerPostings target={postings} onClose={() => setPostings(null)} />
    </div>
  )
}

// ---------------- Sales bargains tab ----------------

// What has been drawn against one sales bargain, as one dated list.
// -----------------------------------------------------------------------------
// Lifted out of the desktop expand row so the phone can build the same thing.
// Four parts, each of which is easy to get subtly wrong:
//
//   ONE ROW PER INVOICE, not per line. A split invoice draws the bargain down
//   over several sale rows; showing each was showing the same invoice three
//   times. Qty and amount sum across the invoice's lines and the rate is the
//   QTY-WEIGHTED average (taxable / qty), never the first line's rate.
//
//   RETURNS ARE NEGATIVE LINES in the same list. A credit note is the same
//   story told backwards, so it belongs in date order beside the dispatch it
//   reverses rather than in a table of its own.
//
//   AMOUNTS INCLUDE GST on both sides, because the desktop column already
//   states them that way and two columns of the same name meaning different
//   things is worse than either choice.
//
//   THE TOTAL IS NET — what the bargain actually kept, not the gross it
//   shipped.
//
// The desktop still carries its own inline copy; the two are checked against
// each other on real data rather than assumed equal. Converging the desktop
// onto this is worth doing and is deliberately not done here, because the ask
// was that the desktop stay as it is.
export type BargainDrawLine = {
  key: string
  id: number
  kind: 'out' | 'ret'
  label: string
  sub: string
  date: string
  qty: number
  rate: number
  amount: number
  uom: string
  company: string
  companyColour: string
  companyId: number
  // A return's credit note voucher — opens the note in Accounting.
  entryId?: number
}

export function salesBargainDraws(
  row: Row,
  disp: Row[],
  retLines: Row[],
  coNameOf: (id: unknown) => string,
  coColourOf: (id: unknown) => string
): { lines: BargainDrawLine[]; net: { qty: number; amount: number; out: number; ret: number } } {
  const byInvoice = new Map<
    string,
    { id: number; invoice_no: string; sale_date: string; sample: Row; qty: number; taxable: number; total: number }
  >()
  for (const d of disp) {
    const key = String(d.invoice_group || d.invoice_no || d.id)
    if (!byInvoice.has(key)) {
      byInvoice.set(key, {
        id: Number(d.id),
        invoice_no: d.invoice_no,
        sale_date: d.sale_date,
        sample: d,
        qty: 0,
        taxable: 0,
        total: 0
      })
    }
    const g = byInvoice.get(key)!
    g.qty += Number(d.qty) || 0
    g.taxable += Number(d.amount) || 0
    g.total += (Number(d.amount) || 0) + (Number(d.gst_amount) || 0)
  }

  const lines: BargainDrawLine[] = [
    ...Array.from(byInvoice.values()).map((g): BargainDrawLine => ({
      key: `d${g.id}`,
      id: g.id,
      kind: 'out',
      label: String(g.invoice_no || '—'),
      sub: stageInfo(g.sample).label,
      date: String(g.sale_date || ''),
      qty: g.qty,
      rate: g.qty > 0 ? g.taxable / g.qty : 0,
      amount: g.total,
      uom: String(g.sample.uom || row.uom || 'MT'),
      company: coNameOf(g.sample.company_id),
      companyColour: coColourOf(g.sample.company_id),
      companyId: Number(g.sample.company_id) || 0
    })),
    ...retLines.map((rl, ri): BargainDrawLine => ({
      key: `r${rl.note_id}-${ri}`,
      id: 0,
      kind: 'ret',
      label: String(rl.note_no || 'CN'),
      sub: rl.explicit_bargain_id
        ? 'Return · named on the note'
        : `Return vs ${String(rl.against_ref || '—')}`,
      date: String(rl.note_date || ''),
      qty: -(Number(rl.qty) || 0),
      rate: Number(rl.rate) || 0,
      amount: -(Number(rl.amount_incl ?? rl.amount) || 0),
      uom: String(row.uom || 'MT'),
      company: coNameOf(rl.company_id),
      companyColour: coColourOf(rl.company_id),
      companyId: Number(rl.company_id) || 0,
      entryId: Number(rl.entry_id) || 0
    }))
  ].sort((x, y) => x.date.localeCompare(y.date) || x.key.localeCompare(y.key))

  const net = lines.reduce(
    (acc, l) => {
      acc.qty += l.qty
      acc.amount += l.amount
      if (l.kind === 'ret') acc.ret += -l.qty
      else acc.out += l.qty
      return acc
    },
    { qty: 0, amount: 0, out: 0, ret: 0 }
  )
  return { lines, net }
}

function SalesBargainsTab({ onOpenSale, onOpenVoucher }: { onOpenSale?: (id: number, companyId?: number) => void; onOpenVoucher?: (entryId: number, companyId?: number) => void } = {}): React.JSX.Element {
  const isMobile = useIsMobile()
  // EVERYTHING THAT HAS HAPPENED TO ONE BARGAIN.
  //
  // The field trail and the activity trail read as one story — the same panel
  // the purchase bargain has. Behind the ⋮, because it is asked for when a
  // figure is being questioned rather than while the bargain is being struck.
  const sbHist = useRecordHistory()
  const openSbHistory = (row: Row): void =>
    sbHist.open({
      changes: { entity: 'sales_bargains', id: Number(row.id) },
      activity: { entity: ['SalesBargain', 'Sales bargain'], id: Number(row.id) },
      kicker: 'Sales bargain',
      title: String(row.bargain_no || 'this bargain'),
      subtitle: `${row.customer_name || row.customer || '—'} · ${formatDate(row.bargain_date)} · ${formatNum(Number(row.qty) || 0)} ${row.uom || 'MT'}`
    })
  // How far back this user may date a new entry. The save is refused either
  // way; greying the days out just stops the form offering one it will reject.
  const minDate = useEntryWindow('salesBargains')
  const [rows, setRows] = useState<Row[]>([])
  const [sales, setSales] = useState<Row[]>([])
  const [products, setProducts] = useState<Row[]>([])
  const [customers, setCustomers] = useState<Row[]>([])
  const [packagings, setPackagings] = useState<Row[]>([])
  // Type classification tab (Finished Oil / Fatty / …), Loose / Packed section,
  // and whether to also show fully-settled (0-balance) bargains.
  const [sectionCategory, setSectionCategory] = useState<string>('ALL')
  // Loose unless opened for Packed — the dashboard's open-bargains card opens
  // the tab its figure came from.
  const [sectionType, setSectionType] = useState<'ALL' | 'LOOSE' | 'PACKED'>(() =>
    takePageIntent('salesBargains')?.saleType === 'PACKED' ? 'PACKED' : 'LOOSE'
  )
  // Remembered, like the purchase register's own. This is a way of LOOKING at
  // the book, not a one-off action: somebody who turns settled bargains on is
  // reconciling and wants them there until they say otherwise. The page
  // reloads on a timer and on every company switch, and each of those put the
  // switch back to off underneath whoever was working.
  const [showZero, setShowZero] = useState(() => {
    try {
      return localStorage.getItem(SALES_SHOW_SETTLED_KEY) === '1'
    } catch {
      // Private windows and locked-down browsers throw on the accessor itself.
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(SALES_SHOW_SETTLED_KEY, showZero ? '1' : '0')
    } catch {
      // Nothing to do — the switch simply stops being remembered.
    }
  }, [showZero])
  const [search, setSearch] = useState('')
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  // What the register is banded by: the customer (the default, and what the
  // desk reads it by) or the product — "how much SPENT EARTH is still open,
  // across everyone". Only the banding changes; every figure is the same
  // bargainRegister either way. Not remembered: it opens by party each time.
  const [groupBy, setGroupBy] = useState<'party' | 'product'>('party')
  const grpOf = useCallback(
    (r: Row): string => (groupBy === 'product' ? String(r.product_name || '—') : String(r.customer || '—')),
    [groupBy]
  )
  // The other of the two, shown on each row where the band's own name would be.
  const rowOther = (r: Row): string => (groupBy === 'product' ? String(r.customer || '—') : String(r.product_name || '—'))
  const groupNoun = (count: number): string =>
    groupBy === 'product' ? (count === 1 ? 'product' : 'products') : count === 1 ? 'customer' : 'customers'
  // THE SECOND LEVEL. Inside each band the bargains fall into sub-groups by
  // the other of the two — under a customer, each product; under a product,
  // each customer — each with its own totals, opening and closing on its own.
  // OPEN by default (opening a band shows its bargains as it always did), so
  // what is tracked is the ones a person has closed. Keyed band + sub-group.
  const [closedSubs, setClosedSubs] = useState<Set<string>>(new Set())
  const subKeyOf = (r: Row): string => `${grpOf(r)}\u0001${rowOther(r)}`
  function toggleSub(key: string): void {
    setClosedSubs((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  function switchGroupBy(v: 'party' | 'product'): void {
    if (v === groupBy) return
    setGroupBy(v)
    // The open bands and the phone's open screen were named for the old
    // banding; none of them means anything under the new one.
    setOpenGroups(new Set())
    setClosedSubs(new Set())
    setMobileParty(null)
  }
  // Summary tiles start closed: the register underneath carries the same
  // figures per customer, so these are a glance, not the page.
  const [kpiOpen, setKpiOpen] = useState(false)
  const [expandedBg, setExpandedBg] = useState<Set<number>>(new Set())
  // The phone drills down instead of nesting: the register is a list of
  // customer cards, and tapping one opens that customer's own screen of
  // bargains. This holds whose screen is open (its name), or null on the list.
  const [mobileParty, setMobileParty] = useState<string | null>(null)
  // Period register range — defaults to the current month. Opening / Addition /
  // Dispatch / Balance are computed relative to this range.
  // Alt+F2 broadcasts a period from anywhere — started on, not switched to
  // after a first load on this month (which loaded the page twice).
  const globalRange = useGlobalDateRange()
  const startRange = globalRangeAppliesTo(globalRange, 'salesBargains')
  const [dateFrom, setDateFrom] = useState(startRange ? globalRange.from : monthStartISO())
  const [dateTo, setDateTo] = useState(startRange ? globalRange.to : todayISO())
  const F = dateFrom || '0000-01-01'
  const T = dateTo || todayISO()
  useEffect(() => {
    if (globalRangeAppliesTo(globalRange, 'salesBargains')) { setDateFrom(globalRange.from); setDateTo(globalRange.to) }
  }, [globalRange.version]) // eslint-disable-line react-hooks/exhaustive-deps

  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Row | null>(null)
  // What a rate correction touches. Held after the save so the dialog can
  // name the invoices and let the user pick which come onto the new rate.
  const [rateChange, setRateChange] = useState<{
    id: number
    bargain_no: string
    from: number
    to: number
    uom: string
    invoices: Row[]
  } | null>(null)
  const [rerate, setRerate] = useState<Record<number, boolean>>({})
  const [rerateBusy, setRerateBusy] = useState(false)
  const [form, setForm] = useState<Row>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // add/remove balance qty
  const [adjustRow, setAdjustRow] = useState<Row | null>(null)
  // The bargain whose hand-linked vouchers are open — see BargainVouchers.
  const [vchLinkRow, setVchLinkRow] = useState<Row | null>(null)
  // The bargain whose open balance is being moved to another product, with
  // the balance the register shows for it.
  const [moveRow, setMoveRow] = useState<Row | null>(null)
  const [adjustForm, setAdjustForm] = useState<{ mode: 'add' | 'remove'; amount: string; note: string; date: string }>({
    mode: 'add',
    amount: '',
    note: '',
    date: todayISO()
  })
  const [adjustSaving, setAdjustSaving] = useState(false)
  const [adjustError, setAdjustError] = useState<string | null>(null)
  // Sales bargains are general: the balance already counts every company's
  // dispatch, so the register reads as ONE book by default (empty = all) and
  // the invoice list underneath has to span the same companies. Picking one
  // narrows both together.
  const [companies, setCompanies] = useState<Row[]>([])
  // A bargain is general — either company can dispatch against it — so the
  // line is where the company is actually decided, not the bargain.
  const coNameOf = (id: unknown): string =>
    String(companies.find((c) => Number(c.id) === Number(id))?.name || '')
  // And the colour it was given, so the two companies' dispatches read apart
  // in a bargain that both have drawn on.
  const coColourOf = (id: unknown): string =>
    String(companies.find((c) => Number(c.id) === Number(id))?.colour || '')
  const [coIds, setCoIds] = useState<number[]>([])
  // The credit-note lines behind each bargain's Return figure.
  const [returns, setReturns] = useState<Row[]>([])
  // The Category master, so an inactive category drops out of these dropdowns.
  const { rows: catRows } = useCategories([], 'sales')
  const saleCats = useMemo(
    () =>
      saleCatsFrom(
        catRows,
        rows.map((r) => r.sale_category),
        products.filter((p) => Number(p.use_both) === 1).map((p) => p.material_type)
      ),
    // `products` belongs here: it arrives asynchronously, so without it the
    // list is computed once against an empty catalogue and a both-flagged
    // product's category never makes it into the dropdown.
    [catRows, rows, products]
  )
  // listSales defaults to the ACTIVE company when given nothing, so "all" has
  // to be spelled out as every id. Known only after the first load; until then
  // the active company's invoices show, and the list fills in on the refresh.
  // Keyed off a string, not the array — every load hands back a fresh array,
  // and a fresh identity in load's deps would re-trigger load forever.
  const companyKey = companies
    .map((c) => Number(c.id))
    .sort((a, b) => a - b)
    .join(',')
  const companyAll = useMemo(
    () => (companyKey ? companyKey.split(',').map(Number) : []),
    [companyKey]
  )

  // Only the newest load's answer is shown — an older one landing late would
  // put the previous period / companies back on screen.
  const loadSeq = useRef(0)
  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    const sel = coIds.length ? coIds : undefined
    // Every company's id is needed for "all" — fetched first, so the page loads
    // once instead of again when the company list arrives.
    const cos = await window.api.company.list().catch(() => [] as Row[])
    const all = cos.map((c) => Number(c.id))
    const [b, s, pr, cu, pk, ret] = await Promise.all([
      window.api.salesBargains.list(F, T, sel),
      window.api.sales.list(sel ?? (all.length ? all : companyAll)),
      window.api.data.list('products'),
      window.api.data.list('customers'),
      window.api.data.list('packagings'),
      window.api.salesBargains.returns(sel).catch(() => [] as Row[])
    ])
    if (seq !== loadSeq.current) return
    setRows(b)
    setSales(s)
    setCompanies(cos)
    setReturns(ret)
    // All active products (not just finished) so byproducts — fatty, scrap,
    // spent earth, misc — can be sold under their sale-type bargains too.
    setProducts(pr.filter((x) => x.active))
    setCustomers(cu.filter((x) => x.active))
    setPackagings(pk.filter((x) => x.active))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [F, T, coIds])

  // Same rule as the Sales invoice form: a bargain is a manufacturing rate
  // contract, so Trading customers are left out — but the bargain's own
  // customer stays listed so an existing one still opens and edits.
  const bargainCustomers = useMemo(
    () =>
      customers.filter(
        (c) => isManufacturingParty(c) || String(c.id) === String(form.customer_id || '')
      ),
    [customers, form.customer_id]
  )

  const returnsByBargain = useMemo(() => {
    const m = new Map<number, Row[]>()
    for (const r of returns) {
      const id = Number(r.bargain_id)
      if (!id) continue
      if (!m.has(id)) m.set(id, [])
      m.get(id)!.push(r)
    }
    return m
  }, [returns])

  // Dispatches (sales) grouped by the bargain they drew down, for the expand row.
  const dispatchesByBargain = useMemo(() => {
    const m = new Map<number, Row[]>()
    for (const s of sales) {
      const bid = Number(s.sales_bargain_id)
      if (!bid) continue
      if (!m.has(bid)) m.set(bid, [])
      m.get(bid)!.push(s)
    }
    for (const arr of m.values()) arr.sort((a, b) => String(a.sale_date).localeCompare(String(b.sale_date)))
    return m
  }, [sales])
  // SPLIT: an invoice whose lines draw on more than one bargain (KRFL/703 on
  // PANGHAT …/07 and …/06). Per invoice, each bargain it draws on and how much.
  const bargainsOfInvoice = useMemo(() => {
    const m = new Map<string, Map<number, { no: string; qty: number }>>()
    for (const s of sales) {
      const bid = Number(s.sales_bargain_id)
      if (!bid) continue
      const k = String(s.invoice_group || s.invoice_no || s.id)
      if (!m.has(k)) m.set(k, new Map())
      const g = m.get(k)!
      const cur = g.get(bid) || { no: String(s.sales_bargain_no || `#${bid}`), qty: 0 }
      cur.qty += Number(s.qty) || 0
      g.set(bid, cur)
    }
    return m
  }, [sales])

  useEffect(() => {
    load()
  }, [load])
  useLiveRefresh(load)

  function toggleGroup(name: string): void {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  function toggleBg(id: number): void {
    setExpandedBg((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const q = search.trim().toLowerCase()
  // Everything except the settled switch, so the number on the switch is
  // counted from the same rows the register draws.
  const matchedRows = rows.filter(
    (r) =>
      (sectionCategory === 'ALL' || String(r.sale_category || 'FINISHED_OIL') === sectionCategory) &&
      (sectionType === 'ALL' || (String(r.sale_type || 'LOOSE') === 'PACKED' ? 'PACKED' : 'LOOSE') === sectionType) &&
      (!q ||
        [r.bargain_no, r.customer, r.product_name, r.note].some((f) =>
          String(f || '').toLowerCase().includes(q)
        ))
  )
  const visibleRows = matchedRows.filter((r) => inRegister(r, F, T, showZero))
  const settledCount = matchedRows.filter(
    (r) => inRegister(r, F, T, true) && !inRegister(r, F, T, false)
  ).length
  const sortedRows = useMemo(
    () =>
      [...visibleRows].sort(
        (a, b) =>
          grpOf(a).localeCompare(grpOf(b)) ||
          rowOther(a).localeCompare(rowOther(b)) ||
          String(a.bargain_date || '').localeCompare(String(b.bargain_date || ''))
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleRows, grpOf]
  )

  const groupStats = useMemo(() => {
    const m = new Map<string, { count: number; opening: number; addition: number; adjusted: number; dispatch: number; ret: number; closing: number; uom: string }>()
    for (const r of visibleRows) {
      const k = grpOf(r)
      if (!m.has(k)) m.set(k, { count: 0, opening: 0, addition: 0, adjusted: 0, dispatch: 0, ret: 0, closing: 0, uom: String(r.uom || 'MT') })
      const g = m.get(k)!
      const reg = bargainRegister(r, F, T)
      g.count += 1
      g.opening += reg.opening
      g.addition += reg.addition
      g.adjusted += reg.adjusted
      g.dispatch += reg.dispatch
      g.ret += reg.ret
      g.closing += reg.closing
    }
    return m
  }, [visibleRows, F, T, grpOf])

  // The same totals per sub-group, for the second-level bands.
  const subStats = useMemo(() => {
    const m = new Map<string, { count: number; opening: number; addition: number; adjusted: number; dispatch: number; ret: number; closing: number; uom: string }>()
    for (const r of visibleRows) {
      const k = subKeyOf(r)
      if (!m.has(k)) m.set(k, { count: 0, opening: 0, addition: 0, adjusted: 0, dispatch: 0, ret: 0, closing: 0, uom: String(r.uom || 'MT') })
      const g = m.get(k)!
      const reg = bargainRegister(r, F, T)
      g.count += 1
      g.opening += reg.opening
      g.addition += reg.addition
      g.adjusted += reg.adjusted
      g.dispatch += reg.dispatch
      g.ret += reg.ret
      g.closing += reg.closing
    }
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleRows, F, T, grpOf])

  const grand = useMemo(() => {
    let count = 0, opening = 0, addition = 0, adjusted = 0, dispatch = 0, ret = 0, closing = 0
    for (const g of groupStats.values()) {
      count += g.count
      opening += g.opening
      addition += g.addition
      adjusted += g.adjusted
      dispatch += g.dispatch
      ret += g.ret
      closing += g.closing
    }
    return { count, opening, addition, adjusted, dispatch, ret, closing }
  }, [groupStats])

  function blank(): Row {
    return {
      bargain_date: todayISO(),
      customer: '',
      customer_id: '',
      product_id: '',
      qty: '',
      uom: 'MT',
      rate: '',
      gst_pct: '',
      gst_type: 'CGST_SGST',
      rate_expiry_date: '',
      note: '',
      sale_type: 'LOOSE',
      sale_category: sectionCategory === 'ALL' ? 'FINISHED_OIL' : sectionCategory,
      packaging_id: '',
      freight_term: 'FREIGHT_ON_GOODS',
      allowed_shortage_pct: '',
      manual_bargain_no: ''
    }
  }
  function openAdd(): void {
    setEditing(null)
    setForm(blank())
    setError(null)
    setOpen(true)
  }
  function openEdit(row: Row): void {
    setEditing(row)
    setForm({
      bargain_date: row.bargain_date ?? todayISO(),
      customer: row.customer ?? '',
      customer_id: row.customer_id ? String(row.customer_id) : '',
      product_id: String(row.product_id ?? ''),
      qty: row.qty ?? '',
      uom: row.uom ?? 'MT',
      rate: row.rate ?? '',
      gst_pct: row.gst_pct ?? '',
      gst_type: row.gst_type ?? 'CGST_SGST',
      rate_expiry_date: row.rate_expiry_date ?? '',
      note: row.note ?? '',
      sale_type: row.sale_type ?? 'LOOSE',
      sale_category: row.sale_category ?? 'FINISHED_OIL',
      packaging_id: row.packaging_id ? String(row.packaging_id) : '',
      freight_term: row.freight_term ?? 'FREIGHT_ON_GOODS',
      allowed_shortage_pct: row.allowed_shortage_pct ?? '',
      manual_bargain_no: row.manual_bargain_no ?? ''
    })
    setError(null)
    setOpen(true)
  }
  // The products belonging to the chosen category. A sale category's code is
  // the Category master's own name normalised, and a product carries that same
  // name in material_type, so the two match once OIL / FINISHED_OIL are folded
  // together (see catAlias).
  const formProducts = useMemo(
    () => products.filter((p) => catAlias(p.material_type || 'OIL') === catAlias(form.sale_category || 'FINISHED_OIL')),
    [products, form.sale_category]
  )

  function setField(key: string, value: unknown): void {
    setForm((prev) => {
      const next = { ...prev, [key]: value }
      // Changing the category drops a product that does not belong to it, so a
      // bargain can never be saved against a product from another category.
      if (key === 'sale_category') {
        const want = catAlias(value)
        const fits = products.some(
          (p) => String(p.id) === String(prev.product_id) && catAlias(p.material_type || 'OIL') === want
        )
        if (!fits) next.product_id = ''
      }
      return next
    })
  }

  // How much of the bargain being edited is already sold — locks customer/product
  // and floors the quantity.
  const editSold = editing ? Math.max(0, (Number(editing.qty) || 0) - (Number(editing.balance_qty) || 0)) : 0
  const editLocked = editSold > 1e-4

  // Shown the moment the pair stops making sense — which happens when the
  // bargain date is moved past an expiry already set, not only when the expiry
  // itself is picked.
  const expiryProblem = ((): string | null => {
    const struck = String(form.bargain_date || '').slice(0, 10)
    const expires = String(form.rate_expiry_date || '').slice(0, 10)
    if (!struck || !expires || expires > struck) return null
    return expires === struck
      ? 'Expiry cannot be the same day as the bargain'
      : `Expiry is before the bargain date (${formatDate(struck)})`
  })()

  async function save(): Promise<void> {
    if (!form.customer || !String(form.customer).trim()) return setError('Customer is required')
    if (!form.product_id) return setError('Select a product')
    if (!form.qty || Number(form.qty) <= 0) return setError('Quantity must be greater than 0')
    if (!form.rate || Number(form.rate) <= 0) return setError('Rate must be greater than 0')
    if (expiryProblem) return setError(`Rate expiry must be after the bargain date — ${expiryProblem.toLowerCase()}`)
    if (editLocked && Number(form.qty) < editSold - 1e-4) {
      return setError(`Quantity cannot be below the ${formatNum(editSold)} already sold`)
    }
    setSaving(true)
    setError(null)
    try {
      const payload = { ...form, product_id: Number(form.product_id) }
      let moved: { id: number; bargain_no: string; rate_changed_from: number | null; rate: number } | null = null
      if (editing) moved = await window.api.salesBargains.update(editing.id as number, payload)
      else await window.api.salesBargains.create(payload)
      toast.success('Sales bargain saved')
      setOpen(false)
      await load()
      // A RATE CORRECTION IS NOT SILENT.
      //
      // Nothing above re-prices anything: every invoice keeps the rate it was
      // billed at, which is what was invoiced and what is posted. But the
      // correction is often MEANT to reach them, so the invoices sitting on
      // the old rate are named at the moment it is made, for a person to pick
      // from. Same as the purchase side.
      if (moved && moved.rate_changed_from != null && editing) {
        const linked = await window.api.salesBargains
          .linkedInvoices(Number(editing.id))
          .catch(() => [] as Row[])
        if (linked.length) {
          setRateChange({
            id: Number(editing.id),
            bargain_no: String(moved.bargain_no || editing.bargain_no || ''),
            from: Number(moved.rate_changed_from),
            to: Number(moved.rate),
            uom: String(editing.uom || 'MT'),
            invoices: linked
          })
          setRerate({})
        }
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setSaving(false)
    }
  }

  async function del(row: Row): Promise<void> {
    if (!window.confirm(`Delete sales bargain ${row.bargain_no}?`)) return
    try {
      await window.api.salesBargains.remove(row.id as number)
      toast.success('Deleted')
      await load()
    } catch (e) {
      toast.error(errText(e))
    }
  }

  // Flatten the expandable second level for Excel: each bargain followed by the
  // dispatches booked against it. Bargains with none still get their row.
  function dispatchDetailRows(): Row[] {
    const out: Row[] = []
    for (const b of sortedRows) {
      const reg = bargainRegister(b, F, T)
      out.push({
        bargain_no: b.bargain_no || '',
        bargain_date: formatDate(b.bargain_date),
        customer: b.customer || '',
        product: b.product_name || '',
        rate: Number(b.rate) || 0,
        // The parent row states the bargain's period register, so the grouped
        // sheet reads on its own without cross-checking the summary tab.
        opening: reg.opening,
        addition: reg.addition,
        adjusted: reg.adjusted,
        balance: reg.closing,
        qty: reg.dispatch,
        ret: reg.ret
      })
      // One row per invoice, same as the on-screen drilldown — a split
      // invoice's lines are summed rather than listed separately, with a
      // qty-weighted average sale rate.
      const byInvoice = new Map<string, { invoice_no: string; sale_date: string; sample: Row; qty: number; taxable: number; total: number }>()
      for (const d of dispatchesByBargain.get(Number(b.id)) || []) {
        const key = String(d.invoice_group || d.invoice_no || d.id)
        if (!byInvoice.has(key)) {
          byInvoice.set(key, { invoice_no: d.invoice_no, sale_date: d.sale_date, sample: d, qty: 0, taxable: 0, total: 0 })
        }
        const g = byInvoice.get(key)!
        g.qty += Number(d.qty) || 0
        g.taxable += Number(d.amount) || 0
        g.total += (Number(d.amount) || 0) + (Number(d.gst_amount) || 0)
      }
      for (const rl of returnsByBargain.get(Number(b.id)) || []) {
        out.push({
          bargain_no: b.bargain_no || '',
          bargain_date: '',
          customer: '',
          product: String(rl.product_name || ''),
          rate: Number(rl.rate) || 0,
          invoice_no: `${String(rl.note_no || 'CN')} (return)`,
          company_name: String(rl.company_name || ''),
          sale_date: formatDate(rl.note_date),
          stage: rl.explicit_bargain_id ? 'return — named on note' : `return vs ${String(rl.against_ref || '—')}`,
          ret: Number(rl.qty) || 0,
          sale_rate: Number(rl.rate) || 0,
          amount: -(Number(rl.amount_incl ?? rl.amount) || 0)
        })
      }
      for (const g of byInvoice.values()) {
        out.push({
          bargain_no: b.bargain_no || '',
          bargain_date: '',
          customer: '',
          product: '',
          rate: Number(b.rate) || 0,
          invoice_no: g.invoice_no || '—',
          company_name: String(g.sample.company_name || ''),
          sale_date: formatDate(g.sale_date),
          stage: String(g.sample.stage || g.sample.status || ''),
          qty: g.qty,
          sale_rate: g.qty > 0 ? g.taxable / g.qty : 0,
          amount: g.total
        })
      }
    }
    return out
  }

  // --- SKU rate card for one sales bargain ----------------------------------
  const [rateRow, setRateRow] = useState<Row | null>(null)
  const [rateRows, setRateRows] = useState<Row[]>([])
  const [rateBusy, setRateBusy] = useState(false)
  // Website-only view state over the already-loaded SKU list — a search and an
  // "unpriced only" filter. Neither changes what is stored or saved.
  const [rateQuery, setRateQuery] = useState('')
  const [rateUnpricedOnly, setRateUnpricedOnly] = useState(false)
  // Rates typed straight into the card, keyed by packaging_id. Held here until
  // Save, so a half-typed number never reaches the database and one Save is one
  // write — the same shape the uploaded card already sends.
  const [rateEdits, setRateEdits] = useState<Record<number, string>>({})
  const rateFile = useRef<HTMLInputElement | null>(null)
  const rateDirty = Object.values(rateEdits).some((v) => v.trim() !== '')

  function closeRateCard(): void {
    if (rateDirty && !window.confirm('Discard the rates you typed?')) return
    setRateRow(null)
    setRateQuery('')
    setRateUnpricedOnly(false)
    setRateEdits({})
  }

  // The per-MT rate a typed per-case rate implies. Deliberately the same
  // formula and the same 2-decimal rounding parseSkuRateExcel uses, so a rate
  // typed here and the same rate uploaded on the card land identically.
  function derivedPerMt(r: Row, perCase: number): number | null {
    const mt = caseMT(r)
    return mt > 0 ? Math.round((perCase / mt) * 100) / 100 : null
  }

  async function saveInlineRates(): Promise<void> {
    if (!rateRow) return
    const payload: { packaging_id: number; rate_per_case: number; rate_per_mt: number | null }[] = []
    for (const r of rateRows) {
      const pid = Number(r.packaging_id)
      const raw = String(rateEdits[pid] ?? '').trim().replace(/,/g, '')
      if (!raw) continue
      const perCase = Number(raw)
      if (!Number.isFinite(perCase) || perCase <= 0) {
        toast.error(`${String(r.name || 'SKU')}: enter a rate greater than zero`)
        return
      }
      payload.push({ packaging_id: pid, rate_per_case: perCase, rate_per_mt: derivedPerMt(r, perCase) })
    }
    if (!payload.length) return
    setRateBusy(true)
    try {
      const res = await window.api.skuRates.save(Number(rateRow.id), payload)
      setRateRows(await window.api.skuRates.list(Number(rateRow.id)))
      setRateEdits({})
      toast.success(`${res.saved} SKU rate${res.saved === 1 ? '' : 's'} saved`)
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRateBusy(false)
    }
  }

  async function openRates(row: Row): Promise<void> {
    setRateRow(row)
    setRateRows([])
    // Never carry a typed rate from one bargain onto the next.
    setRateEdits({})
    try {
      setRateRows(await window.api.skuRates.list(Number(row.id)))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  async function downloadRateCard(): Promise<void> {
    if (!rateRow) return
    try {
      await downloadSkuRateExcel(rateRows, {
        bargainNo: String(rateRow.bargain_no || ''),
        qty: Number(rateRow.qty) || 0,
        uom: String(rateRow.uom || 'MT'),
        customer: String(rateRow.customer || '')
      })
      toast.success('Rate card downloaded — only the rate columns are editable')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  async function uploadRateCard(file: File): Promise<void> {
    if (!rateRow) return
    setRateBusy(true)
    try {
      const parsed = await parseSkuRateExcel(file)
      if (!parsed.rows.length) {
        toast.error('No SKU rows found — use the downloaded rate card')
        return
      }
      // The card carries the bargain it was generated for, so one bargain's
      // rates cannot be uploaded onto another by mistake.
      const want = String(rateRow.bargain_no || '').trim()
      if (parsed.bargainNo && want && parsed.bargainNo !== want) {
        toast.error(`That card belongs to bargain ${parsed.bargainNo}, not ${want}`)
        return
      }
      const res = await window.api.skuRates.save(Number(rateRow.id), parsed.rows)
      setRateRows(await window.api.skuRates.list(Number(rateRow.id)))
      toast.success(
        `${res.saved} SKU rate${res.saved === 1 ? '' : 's'} saved` +
          (res.cleared ? `, ${res.cleared} cleared` : '')
      )
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRateBusy(false)
      if (rateFile.current) rateFile.current.value = ''
    }
  }

  // SQUARE OFF SEVERAL BARGAINS: tick them, and each one's whole balance is
  // adjusted away (the same dated adjustment as Add / remove balance qty), so it settles at 0.
  const [sqPick, setSqPick] = useState<Set<number> | null>(null)
  const [sqAsk, setSqAsk] = useState(false)
  const [sqNote, setSqNote] = useState('Squared off')
  const [sqDate, setSqDate] = useState(todayISO())
  const [sqBusy, setSqBusy] = useState(false)
  const sqBal = (r: Row): number => round3(Number(r.balance_qty) || 0)
  async function runSquare(list: Row[]): Promise<void> {
    setSqBusy(true)
    let done = 0
    const failed: string[] = []
    for (const r of list) {
      const bal = sqBal(r)
      if (Math.abs(bal) < 0.0005) continue
      try {
        await window.api.salesBargains.adjust(Number(r.id), -bal, sqNote.trim() || 'Squared off', sqDate || undefined)
        done++
      } catch (e) {
        failed.push(`${String(r.bargain_no)}: ${errText(e)}`)
      }
    }
    setSqBusy(false)
    setSqAsk(false)
    setSqPick(null)
    if (done) toast.success(`${done} bargain${done === 1 ? '' : 's'} squared off`)
    if (failed.length) toast.error(`${failed.length} not squared — ${failed.slice(0, 3).join(' · ')}`, { duration: 12000 })
    await load()
  }

  function openAdjust(row: Row): void {
    setAdjustRow(row)
    setAdjustForm({ mode: 'add', amount: '', note: '', date: todayISO() })
    setAdjustError(null)
  }
  // Adding is the whole grant, so this desk never sees the other half of the
  // dialog — and could not save it if it did.
  const topUpDesk = TOPUP_DESK()
  async function saveAdjust(): Promise<void> {
    if (!adjustRow) return
    const amt = Number(adjustForm.amount)
    if (!amt || amt <= 0) {
      setAdjustError('Enter a quantity greater than zero')
      return
    }
    // Belt and braces on the one rule this desk has. The server says the same
    // thing; this says it before a wasted round trip.
    if (topUpDesk && adjustForm.mode !== 'add') {
      setAdjustError('This login can add to a bargain quantity, but not take any back off it.')
      return
    }
    const delta = adjustForm.mode === 'add' ? amt : -amt
    setAdjustSaving(true)
    setAdjustError(null)
    try {
      await window.api.salesBargains.adjust(Number(adjustRow.id), delta, adjustForm.note || undefined, adjustForm.date || undefined)
      toast.success(
        adjustForm.mode === 'add'
          ? `Added ${amt} ${adjustRow.uom || 'MT'} to ${adjustRow.bargain_no}`
          : `Removed ${amt} ${adjustRow.uom || 'MT'} from ${adjustRow.bargain_no}`
      )
      setAdjustRow(null)
      await load()
    } catch (e) {
      setAdjustError(errText(e))
    } finally {
      setAdjustSaving(false)
    }
  }

  // Display-only helpers for the website's rate card. None of these touch what
  // is stored — the rates still arrive the one way they always have, by
  // downloading the card and uploading it filled in.
  const ratePriced = rateRows.filter((r) => r.rate_per_case != null || r.rate_per_mt != null)
  const ratePct = rateRows.length ? Math.round((ratePriced.length / rateRows.length) * 100) : 0
  // A pack priced far off its siblings on rate per MT is nearly always a rate
  // per case typed against the wrong pack size. Advisory only, and measured
  // against the median so one bad row cannot drag the yardstick to itself.
  // RATE PER MT AS AN INVOICE WOULD CHARGE IT: from the rate per case and the
  // pack's MT per case whenever a rate per case is set (cardRateInUnit). The
  // per-MT figure stored beside it was worked out when the rate was saved —
  // and for the 500 ML pouches, with "446.5 GM" then read as kg, it was ₹155.
  const ratePerMt = (r: Row): number | null =>
    r.rate_per_case != null ? derivedPerMt(r, Number(r.rate_per_case)) ?? (r.rate_per_mt != null ? Number(r.rate_per_mt) : null) : r.rate_per_mt != null ? Number(r.rate_per_mt) : null
  const rateMedianMt = (() => {
    const v = ratePriced.map((r) => Number(ratePerMt(r)) || 0).filter((n) => n > 1000).sort((a, b) => a - b)
    return v.length ? v[Math.floor(v.length / 2)] : 0
  })()
  const rateIsOff = (r: Row): boolean => {
    const mt = Number(ratePerMt(r)) || 0
    const priced = r.rate_per_case != null || r.rate_per_mt != null
    return priced && rateMedianMt > 0 && mt > 0 && Math.abs(mt - rateMedianMt) / rateMedianMt > 0.5
  }
  const rateFlagged = rateRows.filter(rateIsOff).length
  const shownRateRows = (() => {
    const rq = rateQuery.trim().toLowerCase()
    return rateRows
      .filter((r) => !rateUnpricedOnly || (r.rate_per_case == null && r.rate_per_mt == null))
      .filter((r) => !rq || String(r.name || '').toLowerCase().includes(rq))
  })()
  const rateScopeNote = rateRows.some((r) => Number(r.party_linked) === 1)
    ? 'All SKUs linked to this party'
    : rateRows.length && rateRows.every((r) => Number(r.free) === 1)
      ? 'Free SKUs — not claimed by any party'
      : "Every SKU for this bargain's product"

  const rateCard = __WEB__ ? (
    <Dialog open={!!rateRow} onOpenChange={(o) => { if (!o) closeRateCard() }}>
      <DialogContent className="grid !max-w-[1020px] !grid-rows-[auto_auto_auto_minmax(0,1fr)_auto] !gap-0 !overflow-hidden !rounded-[4px] !border-0 !bg-[#F1F5EF] !p-0 h-[88vh] w-[calc(100vw-1rem)] sm:w-[calc(100vw-3rem)] [&>button]:!right-5 [&>button]:!top-5 [&>button]:!text-white [&>button]:!opacity-70 [&>button]:hover:!opacity-100">
        <DialogHeader className="!block !space-y-0 !bg-[#0B3D2E] !px-4 !py-4 !text-left sm:!px-[22px]">
          <div className="text-[11.5px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">SKU rate card</div>
          <DialogTitle className="!mt-1.5 !break-all !pr-8 !text-[17px] !font-bold !tracking-[-0.02em] !text-white sm:!truncate sm:!text-[19px]">
            {rateRow?.bargain_no}
          </DialogTitle>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 rounded-[2px] bg-white/10 px-2.5 py-1 text-[11.5px] font-bold text-white">
              <Building2 className="h-3.5 w-3.5 text-[#8FBFA8]" />
              {String(rateRow?.customer || '—')}
            </span>
            {/* Why these SKUs and not others — a party with its own linked SKUs
                gets those, one with none gets the unclaimed FREE packs rather
                than somebody else's exclusives. Saying so stops a shorter list
                looking like SKUs have gone missing. */}
            <span className="flex items-center gap-1.5 rounded-[2px] bg-white/10 px-2.5 py-1 text-[11.5px] font-bold text-white">
              <ListChecks className="h-3.5 w-3.5 text-[#8FBFA8]" />
              {rateScopeNote}
            </span>
          </div>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-3 border-b border-[#D6E2D6] bg-white px-4 py-3.5 sm:gap-4 sm:px-[22px]">
          <div className="min-w-0 basis-full sm:min-w-[240px] sm:basis-0 sm:flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <span className="text-[13.5px] font-extrabold">{ratePriced.length} of {rateRows.length} SKUs priced</span>
              <div className="flex items-center gap-2">
                {rateRows.length > ratePriced.length && (
                  <span className="rounded-[2px] bg-[#FFEDD0] px-2 py-1 text-[11.5px] font-extrabold text-[#8A5300]">
                    {rateRows.length - ratePriced.length} missing
                  </span>
                )}
                {rateFlagged > 0 && (
                  <span className="flex items-center gap-1.5 rounded-[2px] bg-[#FDF3F2] px-2 py-1 text-[11.5px] font-extrabold text-[#B3261E]">
                    <AlertTriangle className="h-3.5 w-3.5" /> {rateFlagged} to check
                  </span>
                )}
                <span className="text-[12.5px] font-bold tabular-nums text-[#5A6B62]">{ratePct}%</span>
              </div>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-[2px] bg-[#EAF0E9]">
              <div className="h-full" style={{ width: `${ratePct}%`, background: ratePct === 100 ? '#12855A' : '#C2700A' }} />
            </div>
          </div>
          <div className="flex w-full items-center gap-2.5 sm:w-auto sm:shrink-0">
            <input
              ref={rateFile}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void uploadRateCard(f)
              }}
            />
            <button
              type="button"
              onClick={downloadRateCard}
              disabled={!rateRows.length}
              className="flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[4px] border-[1.5px] border-[#0B3D2E] px-3.5 text-[13px] font-extrabold tracking-[.02em] text-[#0B3D2E] transition-colors hover:bg-[#EAF0E9] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            >
              <Download className="h-[18px] w-[18px]" /> Download card
            </button>
            <button
              type="button"
              onClick={() => rateFile.current?.click()}
              disabled={rateBusy}
              className="flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[4px] bg-[#0B3D2E] px-3.5 text-[13px] font-extrabold tracking-[.02em] text-[#C7F03F] transition-colors hover:bg-[#0F4A38] disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
            >
              <Upload className="h-[18px] w-[18px]" /> {rateBusy ? 'Uploading…' : isMobile ? 'Upload card' : 'Upload filled card'}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2.5 border-b border-[#D6E2D6] bg-white px-4 py-3 sm:px-[22px]">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8AA096]" />
            <input
              value={rateQuery}
              onChange={(e) => setRateQuery(e.target.value)}
              placeholder="Search SKU"
              className="h-10 w-full rounded-[4px] border border-[#C3D2C6] pl-9 pr-3 text-[13px] font-medium text-[#0A1F17] outline-none placeholder:text-[#8AA096] focus:border-[#0B3D2E]"
            />
          </div>
          <button
            type="button"
            onClick={() => setRateUnpricedOnly((v) => !v)}
            className={cn(
              'flex h-10 shrink-0 items-center gap-2 rounded-[4px] border px-3.5 text-[12.5px] font-extrabold transition-colors',
              rateUnpricedOnly ? 'border-[#0B3D2E] bg-[#0B3D2E] text-[#C7F03F]' : 'border-[#C3D2C6] bg-white text-[#33473E] hover:bg-[#F7FAF6]'
            )}
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span className="hidden sm:inline">Unpriced only</span>
          </button>
        </div>

        <div className="flex min-h-0 flex-col px-3 pt-3 sm:px-[22px] sm:pt-4">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
            <div
              className="hidden h-10 shrink-0 items-center bg-[#0B3D2E] text-[11px] font-extrabold uppercase tracking-[.1em] text-white sm:grid"
              style={{ gridTemplateColumns: 'minmax(280px,1.6fr) 140px 160px 170px 44px' }}
            >
              <div className="px-3.5">SKU</div>
              <div className="px-3 text-right">MT / case</div>
              <div className="px-3 text-right">Rate / case</div>
              <div className="px-3 text-right">Rate / MT</div>
              <div />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {rateRows.length === 0 ? (
                <div className="px-4 py-12 text-center text-[13px] font-semibold text-[#7C9188]">
                  No packed SKUs for this bargain&apos;s product. Add them under Masters → Packed SKU.
                </div>
              ) : shownRateRows.length === 0 ? (
                <div className="px-4 py-12 text-center text-[13px] font-semibold text-[#7C9188]">No SKU matches.</div>
              ) : (
                shownRateRows.map((r) => {
                  const priced = r.rate_per_case != null || r.rate_per_mt != null
                  const off = rateIsOff(r)
                  return (
                    <div
                      key={String(r.packaging_id)}
                      className={cn(
                        'grid min-h-[50px] items-center border-b border-[#EAF0E9] border-l-[3px]',
                        isMobile && 'gap-y-1.5 py-2.5 [&>div]:!px-3 [&>div:nth-child(n+2)]:text-left',
                        priced ? 'bg-white' : 'bg-[#FFFBF2]',
                        off ? 'border-l-[#B3261E]' : priced ? 'border-l-transparent' : 'border-l-[#C2700A]'
                      )}
                      style={{ gridTemplateColumns: isMobile ? '1fr 1fr 1fr' : 'minmax(280px,1.6fr) 140px 160px 170px 44px' }}
                    >
                      <div className={cn('flex min-w-0 items-center gap-2 px-3.5', isMobile && 'col-span-3 flex-wrap')}>
                        {isMobile && off && <AlertTriangle className="h-4 w-4 shrink-0 text-[#B3261E]" />}
                        <span className={cn('text-[13.5px] font-bold tracking-[-0.01em]', isMobile ? 'break-words' : 'truncate')} title={String(r.name || '')}>{String(r.name || '')}</span>
                        {Number(r.party_linked) === 1 ? (
                          <span className="shrink-0 rounded-[2px] bg-[#E9F5EE] px-1.5 py-[3px] text-[10px] font-extrabold uppercase tracking-[.05em] text-[#0B6B45]">Linked</span>
                        ) : Number(r.free) === 1 ? (
                          <span className="shrink-0 rounded-[2px] bg-[#EAF0E9] px-1.5 py-[3px] text-[10px] font-extrabold uppercase tracking-[.05em] text-[#5A6B62]">Free</span>
                        ) : (
                          <span
                            className="shrink-0 rounded-[2px] bg-[#FFEDD0] px-1.5 py-[3px] text-[10px] font-extrabold uppercase tracking-[.05em] text-[#8A5300]"
                            title={`Claimed by ${Number(r.claimed_by)} other part${Number(r.claimed_by) === 1 ? 'y' : 'ies'}`}
                          >
                            Other party
                          </span>
                        )}
                      </div>
                      <div className="px-3 text-right text-[13px] font-medium tabular-nums text-[#5A6B62]">
                        {isMobile && <span className="block text-[9.5px] font-extrabold uppercase tracking-[.08em] text-[#8AA096]">MT / case</span>}
                        {caseMT(r).toFixed(5)}
                      </div>
                      {priced ? (
                        <>
                          <div className={cn('px-3 text-right text-[14px] font-bold tabular-nums', off && 'text-[#B3261E]')}>
                            {isMobile && <span className="block text-[9.5px] font-extrabold uppercase tracking-[.08em] text-[#8AA096]">Rate / case</span>}
                            {r.rate_per_case != null ? formatINR(r.rate_per_case) : '—'}
                          </div>
                          <div className={cn('px-3 text-right text-[14px] font-bold tabular-nums', off && 'text-[#B3261E]')}>
                            {isMobile && <span className="block text-[9.5px] font-extrabold uppercase tracking-[.08em] text-[#8AA096]">Rate / MT</span>}
                            {ratePerMt(r) != null ? formatINR(Number(ratePerMt(r))) : '—'}
                          </div>
                        </>
                      ) : (
                        (() => {
                          // Typed straight into the card. Only unpriced rows
                          // take an input — an existing rate is changed on the
                          // downloaded card, where the change is reviewable
                          // before it lands, rather than by a stray click here.
                          const pid = Number(r.packaging_id)
                          const typed = String(rateEdits[pid] ?? '')
                          const n = Number(typed.trim().replace(/,/g, ''))
                          const preview = typed.trim() && Number.isFinite(n) && n > 0 ? derivedPerMt(r, n) : null
                          return (
                            <>
                              <div className={cn('flex justify-end px-3', isMobile && 'flex-col items-start')}>
                                {isMobile && <span className="block text-[9.5px] font-extrabold uppercase tracking-[.08em] text-[#8AA096]">Rate / case</span>}
                                <input
                                  value={typed}
                                  inputMode="decimal"
                                  placeholder="Not set"
                                  onChange={(e) => setRateEdits((p) => ({ ...p, [pid]: e.target.value }))}
                                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveInlineRates() } }}
                                  className={cn(
                                    'h-8 w-[110px] max-w-full rounded-[3px] border bg-white px-2.5 text-right text-[13px] font-bold tabular-nums text-[#0A1F17] outline-none placeholder:font-semibold placeholder:text-[#A8B8AE]',
                                    typed.trim() ? 'border-[#0B3D2E] ring-1 ring-[#0B3D2E]/20' : 'border-[#E3C58C] focus:border-[#0B3D2E]'
                                  )}
                                />
                              </div>
                              <div className={cn('px-3 text-right text-[11.5px] font-bold', preview != null ? 'text-[#0B6B45] tabular-nums' : 'text-[#8A5300]')}>
                                {isMobile && <span className="block text-[9.5px] font-extrabold uppercase tracking-[.08em] text-[#8AA096]">Rate / MT</span>}
                                {preview != null ? formatINR(preview) : 'from MT / case'}
                              </div>
                            </>
                          )
                        })()
                      )}
                      <div className={cn('flex items-center justify-center', isMobile && 'hidden')}>
                        {off && <span title="Rate per MT is far off the other SKUs"><AlertTriangle className="h-[18px] w-[18px] text-[#B3261E]" /></span>}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
          {/* Both notes are one line with the long form behind a "?" — a panel
              this dense should not spend six lines on prose the reader has
              already understood by the third time they open it. */}
          {rateFlagged > 0 && (
            <div className="mt-2.5 flex shrink-0 items-center gap-2 rounded-[4px] border border-[#F0D6D4] border-l-4 border-l-[#B3261E] bg-[#FDF3F2] px-3 py-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-[#B3261E]" />
              <span className="text-[12px] font-bold text-[#8C2F26]">
                {rateFlagged} SKU{rateFlagged === 1 ? '' : 's'} priced far off the others
              </span>
              <HelpTip
                className="!text-[#B3261E]/70 hover:!text-[#B3261E]"
                text="Rate per MT is more than 50% away from the median of the other priced SKUs — usually a rate per case entered against the wrong pack size. Check it before this card is used on a sale line."
              />
            </div>
          )}
          <div className="flex shrink-0 items-center gap-2 py-2.5">
            <span className="text-[12px] font-semibold text-[#5A6B62]">Leave a rate blank and it is worked out from MT per case.</span>
            <HelpTip text="Download the card, fill the rate per case or per MT for each SKU, and upload it back. Whichever rate you leave blank is worked out from MT per case. These rates are then offered on a sale line booked against this bargain. Link more SKUs under Masters → Packed SKU." />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#D6E2D6] bg-white px-4 py-3.5 sm:px-[22px]">
          <div className="text-[12.5px] font-semibold text-[#5A6B62]">
            Showing <b className="font-extrabold text-[#0A1F17]">{shownRateRows.length}</b> SKU{shownRateRows.length === 1 ? '' : 's'} ·{' '}
            {ratePriced.length} of {rateRows.length} priced
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={closeRateCard}
              className="h-10 rounded-[4px] border-[1.5px] border-[#C3D2C6] px-5 text-[13px] font-extrabold uppercase tracking-[.03em] text-[#33473E] transition-colors hover:bg-[#F7FAF6]"
            >
              Close
            </button>
            {/* Only there once something is typed — a Save that is always
                present invites a click that does nothing. */}
            {rateDirty && (
              <button
                type="button"
                onClick={() => void saveInlineRates()}
                disabled={rateBusy}
                className="flex h-10 items-center gap-2 rounded-[4px] bg-[#0B3D2E] px-5 text-[13px] font-extrabold uppercase tracking-[.03em] text-[#C7F03F] transition-colors hover:bg-[#0F4A38] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <Check className="h-5 w-5" /> {rateBusy ? 'Saving…' : 'Save rates'}
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  ) : (
    <Dialog open={!!rateRow} onOpenChange={(o) => !o && setRateRow(null)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>SKU rates — {rateRow?.bargain_no}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            Download the card, fill the rate per case or per MT for each SKU, and upload it back. Whichever rate you
            leave blank is worked out from MT per case. These rates are then offered on a sale line booked against this
            bargain.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={rateFile}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void uploadRateCard(f)
              }}
            />
            <Button variant="outline" size="sm" onClick={downloadRateCard} disabled={!rateRows.length}>
              <Download className="h-4 w-4" /> Download rate card
            </Button>
            <Button
              size="sm"
              className="bg-emerald-600 hover:bg-emerald-700"
              onClick={() => rateFile.current?.click()}
              disabled={rateBusy}
            >
              <Upload className="h-4 w-4" /> {rateBusy ? 'Uploading…' : 'Upload filled card'}
            </Button>
            <span className="ml-auto text-[11px] text-muted-foreground">
              {rateRows.filter((r) => r.rate_per_case != null || r.rate_per_mt != null).length} of {rateRows.length}{' '}
              SKUs priced
            </span>
          </div>
          {/* Why these SKUs and not others. A party with its own linked SKUs
              gets those; a party with none gets the FREE ones — the SKUs no
              party has claimed — rather than being offered somebody else's
              exclusive packs. Saying so stops the shorter list looking like
              SKUs have gone missing. */}
          <div className="text-[11px] text-muted-foreground">
            {rateRows.some((r) => Number(r.party_linked) === 1) ? (
              <>
                Showing the SKUs linked to this party.{' '}
                <span className="text-muted-foreground/70">Link more under Masters → Packed SKU.</span>
              </>
            ) : rateRows.length && rateRows.every((r) => Number(r.free) === 1) ? (
              <>
                No SKU is linked to this party yet, so these are the{' '}
                <b className="font-semibold text-emerald-700">free SKUs</b> — not claimed by any party, so anyone can
                be sold them.
              </>
            ) : (
              <>Every SKU for this bargain&apos;s product.</>
            )}
          </div>
          <div className="max-h-[45vh] overflow-auto rounded-lg border">
            <table className="w-full text-[12px]">
              <thead className="sticky top-0 bg-muted/70">
                <tr className="text-left">
                  <th className="px-3 py-1.5 font-semibold">SKU</th>
                  <th className="px-3 py-1.5 font-semibold">Party</th>
                  <th className="px-3 py-1.5 text-right font-semibold">MT / case</th>
                  <th className="px-3 py-1.5 text-right font-semibold">Rate / case</th>
                  <th className="px-3 py-1.5 text-right font-semibold">Rate / MT</th>
                </tr>
              </thead>
              <tbody>
                {rateRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-muted-foreground">
                      No packed SKUs for this bargain&apos;s product. Add them under Masters → Packed SKU.
                    </td>
                  </tr>
                ) : (
                  rateRows.map((r, i) => {
                    const priced = r.rate_per_case != null || r.rate_per_mt != null
                    return (
                      <tr
                        key={String(r.packaging_id)}
                        className={cn('border-b last:border-0', i % 2 === 1 && 'bg-muted/30', priced && 'bg-emerald-50/60')}
                      >
                        <td className="px-3 py-1.5 font-medium">{r.name}</td>
                        <td className="px-3 py-1.5">
                          {Number(r.party_linked) === 1 ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Linked
                            </span>
                          ) : Number(r.free) === 1 ? (
                            <span className="text-[11px] text-muted-foreground">Free</span>
                          ) : (
                            <span
                              className="text-[11px] text-amber-700"
                              title={`Claimed by ${Number(r.claimed_by)} other part${Number(r.claimed_by) === 1 ? 'y' : 'ies'}`}
                            >
                              Other party
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                          {caseMT(r).toFixed(5)}
                        </td>
                        <td className="px-3 py-1.5 text-right font-semibold tabular-nums">
                          {r.rate_per_case != null ? formatINR(r.rate_per_case) : '—'}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums">
                          {ratePerMt(r) != null ? formatINR(Number(ratePerMt(r))) : '—'}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setRateRow(null)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )


  // ------------------------------------------------------------ the phone --
  // The register is eight numeric columns grouped by customer. On a phone it
  // becomes two levels of card: a customer band that opens into its bargains,
  // and a bargain that opens into the invoices drawn against it. Same figures,
  // same grouping, collapsed by default — a phone reading of the page.
  //
  // Built as a value rather than an early return so the dialogs below stay
  // mounted for both: New bargain, Adjust and the SKU rate card all work here.
  const mobileBody = ((): React.JSX.Element => {
    const contracted = grand.opening + grand.addition + grand.adjusted
    const kpis = [
      { k: 'Bargains', v: String(grand.count), unit: '' },
      { k: 'Contracted', v: formatNum(contracted), unit: 'MT' },
      { k: 'Net drawn', v: formatNum(grand.dispatch - grand.ret), unit: 'MT' },
      { k: 'Balance', v: formatNum(grand.closing), unit: 'MT' }
    ]
    const parties = [...groupStats.entries()].sort((a, b) => a[0].localeCompare(b[0]))
    const bar = (drawn: number, total: number): { pct: string; label: string; colour: string } => {
      const pc = total > 0 ? Math.min(100, Math.max(0, (drawn / total) * 100)) : 0
      return {
        pct: `${pc}%`,
        label: `${Math.round(pc)}%`,
        colour: pc >= 99.5 ? '#12855A' : pc > 0 ? '#C2700A' : '#C3D2C6'
      }
    }

    // One bargain, as a card — the same card whether it is drawn against or
    // not. It lives on the customer's own screen now, so the list screen only
    // has to carry the customer bands and this stays out of its way.
    const renderBargainCard = (row: Row, sno: number): React.JSX.Element => {
      const reg = bargainRegister(row, F, T)
      const rowOpen = expandedBg.has(Number(row.id))
      const rContracted = reg.opening + reg.addition + reg.adjusted
      const rNet = reg.dispatch - reg.ret
      const rb = bar(rNet, rContracted)
      const disp = dispatchesByBargain.get(Number(row.id)) || []
      const retLines = returnsByBargain.get(Number(row.id)) || []
      const { lines, net } = salesBargainDraws(row, disp, retLines, coNameOf, coColourOf)
      // A sales bargain keeps its rate as `rate` — the desktop row reads the
      // same. (`rate_per_uom` is the PURCHASE bargain's column; reading it
      // here showed every card at ₹0.00.)
      const rate = Number(row.rate) || 0
      const packed = String(row.sale_type || 'LOOSE') === 'PACKED'
      return (
        <div
          key={String(row.id)}
          className="flex-none overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white"
          style={{ borderLeft: `3px solid ${reg.closing > 0.0005 ? '#12855A' : '#C3D2C6'}` }}
        >
          <div className="flex flex-col gap-[9px] px-[13px] py-3">
            <div className="flex items-start gap-[9px]">
              <div className="min-w-0 flex-1">
                <div className="flex items-start gap-[7px]">
                  <SerialNo n={sno} />
                  <div className="doc-ref min-w-0 pt-px text-[12px] font-bold leading-[1.35] tracking-[-0.01em] [overflow-wrap:anywhere]">
                    {String(row.bargain_no || '—')}
                    {/* The desktop row's flag, for the same rule. */}
                    {rateExpired(row) && Number(row.balance_qty) > 0 && (
                      <span
                        className="ml-1.5 inline-block whitespace-nowrap rounded-[2px] bg-[#FFEDD0] px-1.5 py-[2px] align-middle font-sans text-[9.5px] font-extrabold uppercase tracking-[.05em] text-[#8A5300]"
                        title={`The rate expired on ${formatDate(row.rate_expiry_date)}`}
                      >
                        Rate expired
                      </span>
                    )}
                  </div>
                </div>
                <div className="mt-[5px] text-[12px] font-bold leading-[1.4] text-[#33473E]">
                  {rowOther(row)}
                </div>
              </div>
              <div className="flex-none text-right">
                <div className="doc-ref whitespace-nowrap text-[11.5px] font-semibold text-[#5A6B62]">
                  {formatDate(row.bargain_date)}
                </div>
                <div className="doc-ref mt-[5px] whitespace-nowrap text-[12.5px] font-bold">
                  {packed ? 'per SKU' : `${formatINR(rate)}/${String(row.uom || 'MT')}`}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-[9px] rounded-[4px] border border-[#EAF0E9] bg-[#F7FAF6] px-[11px] py-2.5">
              <div>
                <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Contracted</div>
                <div className="doc-ref mt-1 text-[13px] font-bold">{formatNum(rContracted)}</div>
                {Math.abs(reg.adjusted) > 0.0005 && (
                  <div className="doc-ref mt-[3px] whitespace-nowrap text-[10px] font-bold text-[#8A5300]">
                    {reg.adjusted > 0 ? '+' : ''}
                    {formatNum(reg.adjusted)} adj
                  </div>
                )}
              </div>
              <div>
                <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Net drawn</div>
                <div className="doc-ref mt-1 text-[13px] font-bold">{rNet ? formatNum(rNet) : '—'}</div>
              </div>
              <div>
                <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Balance</div>
                <div
                  className="doc-ref mt-1 text-[13px] font-bold"
                  style={{ color: reg.closing > 0.0005 ? '#0B6B45' : '#5A6B62' }}
                >
                  {formatNum(reg.closing)}
                </div>
              </div>
            </div>

            {Math.abs(reg.futureAdjusted) > 0.0005 && (
              <div className="flex items-start gap-[9px] rounded-[4px] border border-[#F0E4CB] bg-[#FFF4E0] px-[11px] py-2.5">
                <Clock className="h-[17px] w-[17px] flex-none text-[#C2700A]" />
                <div className="min-w-0">
                  <div className="doc-ref text-[12px] font-extrabold text-[#8A5300]">
                    {reg.futureAdjusted > 0 ? '+' : ''}
                    {formatNum(reg.futureAdjusted)} {String(row.uom || 'MT')} later
                  </div>
                  <div className="mt-[3px] text-[11px] font-semibold leading-[1.45] text-[#8A5300]">
                    Adjusted after {formatDate(T)}, so it is not in this period&rsquo;s balance.
                  </div>
                </div>
              </div>
            )}

            {reg.ret > 0.0005 && (
              <div className="flex items-center gap-[9px] rounded-[4px] border border-[#BFE3CB] bg-[#F4FBF6] px-[11px] py-2.5">
                <Undo2 className="h-[17px] w-[17px] flex-none text-[#0B6B45]" />
                <span className="min-w-0 flex-1 text-[11.5px] font-bold text-[#0B6B45]">
                  Dispatched {formatNum(reg.dispatch)} · returned {formatNum(reg.ret)}
                </span>
              </div>
            )}

            <div>
              <div className="h-1.5 overflow-hidden rounded-[2px] bg-[#EAF0E9]">
                <div className="h-full" style={{ width: rb.pct, background: rb.colour }} />
              </div>
              <div className="mt-[7px] flex items-center justify-between gap-2.5">
                <span className="text-[11px] font-bold text-[#5A6B62]">{rb.label} drawn</span>
                <span className="doc-ref whitespace-nowrap text-[11.5px] font-bold text-[#33473E]">
                  {formatINR(net.amount)}
                </span>
              </div>
            </div>

            {/* Labelled and on its own lines, the same block as the purchase
                card — it used to run as grey text under the bar, easy to take
                for part of the figures above it. */}
            <BargainNote text={row.note} />

            {packed && (
              <button
                type="button"
                onClick={() => void openRates(row)}
                className="flex h-11 items-center justify-center gap-2 rounded-[4px] border border-[#C3D2C6] text-[12px] font-extrabold text-[#33473E]"
              >
                <Tag className="h-4 w-4" />
                SKU rate card
              </button>
            )}
            {!topUpDesk && (
              <button
                type="button"
                onClick={() => setVchLinkRow(row)}
                className="flex h-11 items-center justify-center gap-2 rounded-[4px] border border-[#C3D2C6] text-[12px] font-extrabold text-[#33473E]"
              >
                <Link2 className="h-4 w-4 text-[#0B6B45]" />
                Link vouchers
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => toggleBg(Number(row.id))}
            className="flex min-h-12 w-full items-center gap-[9px] border-t border-t-[#EAF0E9] bg-[#F7FAF6] px-[13px] py-2.5 text-left"
          >
            <Receipt className="h-[18px] w-[18px] flex-none text-[#33473E]" />
            <span className="min-w-0 flex-1 text-[11.5px] font-extrabold text-[#33473E]">
              {lines.length
                ? `${lines.length} ${lines.length === 1 ? 'draw' : 'draws'} · ${formatNum(net.qty)} net`
                : 'Nothing drawn yet'}
            </span>
            <ChevronRight
              className="h-[19px] w-[19px] flex-none text-[#5A6B62] transition-transform"
              style={{ transform: rowOpen ? 'rotate(90deg)' : 'none' }}
            />
          </button>

          {rowOpen &&
            (lines.length === 0 ? (
              <div className="flex flex-col items-center gap-2 border-t border-t-[#EAF0E9] px-[13px] py-5">
                <Receipt className="h-[26px] w-[26px] text-[#C3D2C6]" />
                <span className="text-center text-[11.5px] font-semibold leading-[1.45] text-[#5A6B62]">
                  Nothing drawn yet — the full {formatNum(reg.closing)} {String(row.uom || 'MT')} is still open.
                </span>
              </div>
            ) : (
              <>
                {lines.map((l) => {
                  const ret = l.kind === 'ret'
                  return (
                    <button
                      key={l.key}
                      type="button"
                      disabled={ret ? !onOpenVoucher || !l.entryId : !onOpenSale}
                      onClick={() => (ret ? l.entryId && onOpenVoucher?.(l.entryId, l.companyId || undefined) : onOpenSale?.(l.id, l.companyId || undefined))}
                      className="w-full border-t border-t-[#EAF0E9] px-[13px] py-2.5 text-left"
                      style={{
                        background: ret ? '#F4FBF6' : '#fff',
                        borderLeft: `3px solid ${ret ? '#0B6B45' : '#C3D2C6'}`
                      }}
                    >
                      <div className="flex items-center gap-[9px]">
                        <span className="doc-ref min-w-0 flex-1 truncate text-[12px] font-bold">{l.label}</span>
                        <span
                          className="inline-flex flex-none items-center gap-[5px] whitespace-nowrap rounded-[2px] px-[7px] py-[3px] text-[9.5px] font-extrabold"
                          style={ret ? { background: '#E9F5EE', color: '#0B6B45' } : { background: '#EAF0E9', color: '#33473E' }}
                        >
                          {ret ? <Undo2 className="h-3 w-3" /> : <Receipt className="h-3 w-3" />}
                          {l.sub}
                        </span>
                      </div>
                      <div className="mt-[9px] flex items-center gap-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">
                            Qty @ rate
                          </div>
                          <div
                            className="doc-ref mt-1 text-[12.5px] font-bold"
                            style={{ color: ret ? '#0B6B45' : '#0A1F17' }}
                          >
                            {formatNum(l.qty)} @ {formatINR(l.rate)}
                          </div>
                        </div>
                        <div className="flex-none text-right">
                          <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Value</div>
                          <div
                            className="doc-ref mt-1 whitespace-nowrap text-[12.5px] font-bold"
                            style={{ color: ret ? '#0B6B45' : '#0A1F17' }}
                          >
                            {formatINR(l.amount)}
                          </div>
                        </div>
                      </div>
                      <div className="doc-ref mt-[7px] text-[10.5px] font-semibold text-[#5A6B62]">
                        {formatDate(l.date)}
                        {l.company ? ` · ${l.company}` : ''}
                      </div>
                    </button>
                  )
                })}
                <div className="flex flex-col gap-2 bg-[#C7F03F] px-[13px] py-3">
                  <div className="flex items-center gap-[9px]">
                    <span className="min-w-0 flex-1 text-[10px] font-extrabold uppercase tracking-[.09em] text-[#2E4A0B]">
                      Net drawn
                    </span>
                    <span className="doc-ref whitespace-nowrap text-[13px] font-bold text-[#12280B]">
                      {formatNum(net.qty)} {String(row.uom || 'MT')}
                    </span>
                  </div>
                  {net.ret > 0.0005 && (
                    <div className="text-[11px] font-bold leading-[1.45] text-[#2E4A0B]">
                      {formatNum(net.out)} dispatched less {formatNum(net.ret)} returned — the net is what the bargain
                      kept.
                    </div>
                  )}
                </div>
              </>
            ))}
        </div>
      )
    }

    // No negative margins here: the wrapper no longer pads on a phone, so
    // pulling back out of it would drag the layout off the screen edge.
    return (
      <div className="relative flex min-h-[100dvh] flex-col bg-[#F1F5EF]">
        <div className="flex-none bg-[#0B3D2E] px-4 pb-3.5 pt-2.5 text-white">
          <MobileBar onRefresh={() => load()} />
          <div className="min-w-0">
            <div className="text-[19px] font-extrabold tracking-[-0.02em]">Sales Bargain</div>
            <div className="mt-[3px] text-[11.5px] font-bold text-[#8FBFA8]">
              {grand.count} {grand.count === 1 ? 'bargain' : 'bargains'} · {parties.length} {groupNoun(parties.length)} ·{' '}
              {formatDate(F)} to {formatDate(T)}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setKpiOpen((v) => !v)}
            className="mt-2.5 flex min-h-11 w-full items-center gap-2 rounded-[4px] bg-white/10 px-[11px]"
          >
            <ChevronDown
              className="h-[19px] w-[19px] flex-none text-[#C7F03F] transition-transform"
              style={{ transform: kpiOpen ? 'none' : 'rotate(-90deg)' }}
            />
            <span className="min-w-0 flex-1 text-left text-[10.5px] font-extrabold uppercase tracking-[.11em] text-[#8FBFA8]">
              Summary
            </span>
            <span className="doc-ref whitespace-nowrap text-[11.5px] font-extrabold text-[#C7F03F]">
              {formatNum(grand.closing)} MT open
            </span>
          </button>
          {kpiOpen && (
            <div className="mt-[9px] grid grid-cols-2 gap-2">
              {kpis.map((k) => (
                <div key={k.k} className="min-w-0 rounded-[4px] bg-white/10 px-[11px] py-[9px]">
                  <div className="text-[9px] font-extrabold uppercase tracking-[.1em] text-[#8FBFA8]">{k.k}</div>
                  <div className="doc-ref mt-[5px] text-[14px] font-bold tracking-[-0.02em] text-white">
                    {k.v}
                    {k.unit && <span className="text-[10px] text-[#8FBFA8]"> {k.unit}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-none flex-col gap-[9px] border-b border-b-[#D6E2D6] bg-white px-4 py-2.5">
          <div className="flex h-11 items-center gap-[9px] rounded-[4px] border border-[#C3D2C6] px-3">
            <Search className="h-[19px] w-[19px] flex-none text-[#5A6B62]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Bargain, customer or product"
              className="min-w-0 flex-1 border-0 bg-transparent text-[13px] font-medium outline-none"
            />
          </div>
          {/* Loose and Packed are not a filter, they are two different
              registers — a packed bargain is priced per SKU. So they stay a
              hard switch here as on the desktop, with the category chips
              beside them. */}
          <div className="flex gap-[7px] overflow-x-auto pb-0.5">
            {(['ALL', 'LOOSE', 'PACKED'] as const).map((t) => {
              const on = sectionType === t
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setSectionType(t)}
                  className="flex h-11 flex-none items-center whitespace-nowrap rounded-[4px] border border-[#DCE7DB] px-[15px] text-[12.5px] font-extrabold"
                  style={on ? { background: '#0B3D2E', color: '#fff' } : { background: '#fff', color: '#33473E' }}
                >
                  {t === 'ALL' ? 'All' : t === 'LOOSE' ? 'Loose' : 'Packed'}
                </button>
              )
            })}
            {[{ v: 'ALL', label: 'All' }, ...saleCats].map((t) => {
              const on = sectionCategory === t.v
              return (
                <button
                  key={t.v}
                  type="button"
                  onClick={() => setSectionCategory(t.v)}
                  className="flex h-11 flex-none items-center whitespace-nowrap rounded-[4px] border border-[#DCE7DB] px-[15px] text-[12.5px] font-extrabold"
                  style={on ? { background: '#EFF5EC', color: '#0B3D2E', borderColor: '#0B3D2E' } : { background: '#fff', color: '#5A6B62' }}
                >
                  {t.label}
                </button>
              )
            })}
          </div>
          <div className="flex items-center gap-[9px]">
            <span className="flex-none text-[10px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">Group by</span>
            <div className="flex flex-1 gap-[3px] rounded-[4px] bg-[#EAF0E9] p-[3px]">
              {(['party', 'product'] as const).map((v) => {
                const on = groupBy === v
                return (
                  <button
                    key={v}
                    type="button"
                    onClick={() => switchGroupBy(v)}
                    className="flex h-[38px] flex-1 items-center justify-center rounded-[3px] text-[12.5px] font-extrabold"
                    style={on ? { background: '#0B3D2E', color: '#C7F03F' } : { background: 'transparent', color: '#33473E' }}
                  >
                    {v === 'party' ? 'Party' : 'Product'}
                  </button>
                )
              })}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowZero((v) => !v)}
            className="flex min-h-11 items-center gap-[9px] text-left"
          >
            <span
              className="flex h-[26px] w-11 flex-none rounded-[3px] p-[3px]"
              style={{ background: showZero ? '#0B3D2E' : '#C3D2C6', justifyContent: showZero ? 'flex-end' : 'flex-start' }}
            >
              <span className="h-5 w-5 rounded-[2px] bg-white" />
            </span>
            <span className="inline-flex flex-wrap items-center gap-[7px] text-[12px] font-bold text-[#33473E]">
              Show settled <span className="text-[#5A6B62]">(0 balance)</span>
              <span
                className="doc-ref rounded-[9px] px-2 py-[2px] text-[11px] font-extrabold"
                style={showZero ? { background: '#0B3D2E', color: '#C7F03F' } : { background: '#EAF0E9', color: '#33473E' }}
              >
                {settledCount}
              </span>
            </span>
          </button>
        </div>

        <div className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-4 pb-[96px] pt-3">
          {parties.map(([party, g]) => {
            const gContracted = g.opening + g.addition + g.adjusted
            const gNet = g.dispatch - g.ret
            const gb = bar(gNet, gContracted)
            return (
              <div key={party} className="flex flex-none flex-col gap-[9px]">
                <button
                  type="button"
                  onClick={() => setMobileParty(party)}
                  className="flex-none rounded-[4px] border border-[#D6E2D6] bg-white px-[13px] py-3 text-left"
                  style={{ borderLeft: `3px solid ${g.closing > 0.0005 ? '#12855A' : '#C3D2C6'}` }}
                >
                  <div className="flex items-start gap-[9px]">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-extrabold leading-[1.35] tracking-[-0.01em]">{party}</div>
                      <div className="mt-1 text-[11px] font-bold text-[#5A6B62]">
                        {g.count} {g.count === 1 ? 'bargain' : 'bargains'}
                      </div>
                    </div>
                    <ChevronRight className="h-5 w-5 flex-none text-[#5A6B62]" />
                  </div>
                  <div className="mt-[11px] grid grid-cols-3 gap-[9px]">
                    <div>
                      <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Contracted</div>
                      <div className="doc-ref mt-1 text-[12.5px] font-bold">{formatNum(gContracted)}</div>
                      {Math.abs(g.adjusted) > 0.0005 && (
                        <div className="doc-ref mt-[3px] whitespace-nowrap text-[10px] font-bold text-[#8A5300]">
                          {g.adjusted > 0 ? '+' : ''}
                          {formatNum(g.adjusted)} adj
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Net drawn</div>
                      <div className="doc-ref mt-1 text-[12.5px] font-bold">{gNet ? formatNum(gNet) : '—'}</div>
                    </div>
                    <div>
                      <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#5A6B62]">Balance</div>
                      <div className="doc-ref mt-1 text-[12.5px] font-bold">{formatNum(g.closing)}</div>
                    </div>
                  </div>
                  <div className="mt-2.5 h-1.5 overflow-hidden rounded-[2px] bg-[#EAF0E9]">
                    <div className="h-full" style={{ width: gb.pct, background: gb.colour }} />
                  </div>
                </button>

              </div>
            )
          })}

          {parties.length === 0 && (
            <div className="flex flex-none flex-col items-center gap-2 rounded-[4px] border border-[#D6E2D6] bg-white px-4 py-10">
              <Receipt className="h-7 w-7 text-[#C3D2C6]" />
              <span className="text-center text-[12.5px] font-bold text-[#5A6B62]">
                No {sectionType === 'PACKED' ? 'packed ' : sectionType === 'LOOSE' ? 'loose ' : ''}bargain in this period.
              </span>
            </div>
          )}
        </div>

        {!topUpDesk && (
          <div className="sticky bottom-0 flex flex-none gap-2.5 border-t border-t-[#D6E2D6] bg-white px-4 pb-6 pt-[11px]">
            <button
              type="button"
              onClick={openAdd}
              className="flex h-[50px] flex-1 items-center justify-center gap-2 rounded-[4px] bg-[#0B3D2E] text-[13.5px] font-extrabold text-[#C7F03F]"
            >
              <Plus className="h-5 w-5" />
              New bargain
            </button>
          </div>
        )}

        {/* THE DRILL-DOWN. A customer's own screen, laid over the list: the
            list stays mounted underneath so going back is instant and keeps
            its scroll. Every bargain card here is the shared renderer, so the
            draws, returns and net figures read exactly as the register does. */}
        {mobileParty &&
          (() => {
            const g = groupStats.get(mobileParty)
            const gRows = sortedRows.filter((r) => grpOf(r) === mobileParty)
            const gContracted = g ? g.opening + g.addition + g.adjusted : 0
            const gNet = g ? g.dispatch - g.ret : 0
            const gClosing = g ? g.closing : 0
            const gb = bar(gNet, gContracted)
            const partyRowIds = gRows.map((r) => Number(r.id))
            const allDrawsOpen = partyRowIds.length > 0 && partyRowIds.every((id) => expandedBg.has(id))
            const strip = [
              { k: 'Contracted', v: formatNum(gContracted), fg: '#fff' },
              { k: 'Net drawn', v: gNet ? formatNum(gNet) : '—', fg: '#fff' },
              { k: 'Balance', v: formatNum(gClosing), fg: gClosing > 0.0005 ? '#C7F03F' : '#fff' }
            ]
            return (
              <div className="absolute inset-0 z-30 flex flex-col bg-[#F1F5EF]">
                <div className="flex-none bg-[#0B3D2E] px-3 pb-3.5 text-white">
                  <MobileBar onRefresh={() => load()} />
                  <div className="flex items-start gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMobileParty(null)}
                      className="flex h-11 w-11 flex-none items-center justify-center"
                    >
                      <ArrowLeft className="h-6 w-6" />
                    </button>
                    <div className="min-w-0 flex-1 pt-1.5">
                      <div className="text-[10px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">
                        Sales bargains
                      </div>
                      <div className="mt-[3px] text-[16px] font-extrabold leading-[1.3] tracking-[-0.02em] [text-wrap:pretty]">
                        {mobileParty}
                      </div>
                      <div className="mt-1 text-[11.5px] font-bold text-[#8FBFA8]">
                        {gRows.length} {gRows.length === 1 ? 'bargain' : 'bargains'}
                      </div>
                    </div>
                  </div>
                  <div className="mt-[11px] grid grid-cols-3 gap-2 px-1">
                    {strip.map((s) => (
                      <div key={s.k} className="min-w-0 rounded-[4px] bg-white/10 px-2.5 py-[9px]">
                        <div className="text-[9px] font-extrabold uppercase tracking-[.09em] text-[#8FBFA8]">{s.k}</div>
                        <div
                          className="doc-ref mt-1 text-[13.5px] font-bold tracking-[-0.02em]"
                          style={{ color: s.fg }}
                        >
                          {s.v}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mx-1 mt-2.5 h-1.5 overflow-hidden rounded-[2px] bg-white/[.16]">
                    <div className="h-full" style={{ width: gb.pct, background: '#C7F03F' }} />
                  </div>
                  <div className="mx-1 mt-[7px] text-[11px] font-bold text-[#8FBFA8] [text-wrap:pretty]">
                    {gb.label} drawn · {formatNum(gClosing)} MT open
                  </div>
                </div>

                <div className="flex flex-1 flex-col gap-[11px] overflow-y-auto px-4 pb-6 pt-3">
                  <div className="flex flex-none items-center gap-[9px]">
                    <span className="text-[10px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">Bargains</span>
                    {gRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedBg((prev) => {
                            const next = new Set(prev)
                            if (allDrawsOpen) partyRowIds.forEach((id) => next.delete(id))
                            else partyRowIds.forEach((id) => next.add(id))
                            return next
                          })
                        }
                        className="ml-auto flex min-h-11 flex-none items-center whitespace-nowrap pl-2.5 text-[10.5px] font-extrabold tracking-[.05em] text-[#0B6B45]"
                      >
                        {allDrawsOpen ? 'Collapse all' : 'Expand all'}
                      </button>
                    )}
                  </div>
                  {gRows.length === 0 ? (
                    <div className="flex flex-none flex-col items-center gap-2 rounded-[4px] border border-[#E4ECE3] bg-white px-3.5 py-6">
                      <Receipt className="h-[26px] w-[26px] text-[#C3D2C6]" />
                      <span className="text-center text-[12px] font-semibold leading-[1.5] text-[#5A6B62] [text-wrap:pretty]">
                        No bargain for this customer in this period.
                      </span>
                    </div>
                  ) : (
                    gRows.map((row, ri) => {
                      // The sub-group this bargain sits in — its heading goes
                      // above the first of them, and closes them all.
                      const subKey = subKeyOf(row)
                      const newSub = ri === 0 || subKey !== subKeyOf(gRows[ri - 1])
                      const subClosed = closedSubs.has(subKey)
                      const sg = subStats.get(subKey)
                      const subSeq = gRows.slice(0, ri + 1).filter((r) => subKeyOf(r) === subKey).length
                      return (
                        <Fragment key={String(row.id)}>
                          {newSub && (
                            <button
                              type="button"
                              onClick={() => toggleSub(subKey)}
                              className="flex min-h-11 flex-none items-center gap-2 rounded-[4px] border border-[#DCE7DB] bg-[#EFF5EC] px-3 text-left"
                            >
                              <ChevronDown
                                className="h-[18px] w-[18px] flex-none text-[#33473E] transition-transform"
                                style={{ transform: subClosed ? 'rotate(-90deg)' : 'none' }}
                              />
                              <span className="min-w-0 flex-1 truncate text-[13px] font-extrabold text-[#0A1F17]">{rowOther(row)}</span>
                              <span className="whitespace-nowrap text-[11px] font-bold text-[#5A6B62]">
                                {sg?.count ?? 0} · {formatNum(sg?.closing ?? 0)} {sg?.uom || 'MT'} open
                              </span>
                            </button>
                          )}
                          {!subClosed && renderBargainCard(row, subSeq)}
                        </Fragment>
                      )
                    })
                  )}
                </div>
              </div>
            )
          })()}
      </div>
    )
  })()

  return (
    <div>
      {rateCard}
      {/* THE DESKTOP BODY IS UNTOUCHED — not one line of it is edited. It is
          only given a mounting condition, so the phone can put its own body
          in its place while every dialog below stays shared: the bargain
          drawer, the adjust dialog and the SKU rate card are mounted once
          for both. Forking the whole return would have meant a second copy
          of four hundred lines of dialog, or a New bargain button that set
          state nothing was listening to. */}
      {!(__WEB__ && isMobile) && (
        <>
      <div className={cn('mb-2 flex flex-wrap items-center gap-x-2 gap-y-2', __WEB__ && '!mb-3 !gap-x-3')}>
      <div className={cn('inline-flex flex-wrap gap-1 rounded-lg border bg-muted/40 p-1', __WEB__ && '!gap-0.5 !rounded-[4px] !border-[#DCE7DB] !bg-[#F1F5EF] !p-[3px]')}>
        {[{ v: 'ALL', label: 'All' }, ...saleCats].map((t) => (
          <button
            key={t.v}
            type="button"
            onClick={() => setSectionCategory(t.v)}
            className={cn(
              'whitespace-nowrap rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors',
              sectionCategory === t.v ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
              __WEB__ && '!h-8 !rounded-[2px] !px-3 !text-[12.5px]',
              __WEB__ && (sectionCategory === t.v ? '!bg-white !font-extrabold !text-[#0A1F17] !shadow-none' : '!font-semibold !text-[#5A6B62] hover:!text-[#0A1F17]')
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
        {/* Loose vs Packed is a different kind of switch from the category
            chips beside it — it changes which register you are in, not which
            slice of one. The forest ground says so without a label. */}
        <div className={cn('inline-flex rounded-lg border p-0.5', __WEB__ && '!gap-0.5 !rounded-[4px] !border-0 !bg-[#0B3D2E] !p-[3px]')}>
          {(['ALL', 'LOOSE', 'PACKED'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setSectionType(t)}
              className={cn(
                'whitespace-nowrap rounded-md px-3 py-1 text-[13px] font-medium transition-colors',
                sectionType === t ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                __WEB__ && '!h-8 !rounded-[2px] !px-4 !text-[12.5px] !font-extrabold',
                __WEB__ && (sectionType === t ? '!bg-[#C7F03F] !text-[#12280B]' : '!bg-transparent !text-[#8FBFA8] hover:!text-white')
              )}
            >
              {t === 'ALL' ? 'All' : t === 'LOOSE' ? 'Loose' : 'Packed'}
            </button>
          ))}
        </div>
        {/* How the register is banded — by customer (default) or by product. */}
        <div
          className={cn('inline-flex items-center rounded-lg border p-0.5', __WEB__ && '!h-[38px] !gap-0.5 !rounded-[4px] !border-[#C3D2C6] !bg-white !p-[3px]')}
          title="Band the register by customer or by product"
        >
          <span className={cn('px-2 text-[11px] font-medium text-muted-foreground', __WEB__ && '!px-2 !text-[10px] !font-extrabold !uppercase !tracking-[.1em] !text-[#7C9188]')}>
            Group by
          </span>
          {(['party', 'product'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => switchGroupBy(v)}
              className={cn(
                'whitespace-nowrap rounded-md px-3 py-1 text-[13px] font-medium transition-colors',
                groupBy === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                __WEB__ && '!h-[30px] !rounded-[2px] !px-3.5 !text-[12.5px] !font-extrabold',
                __WEB__ && (groupBy === v ? '!bg-[#0B3D2E] !text-[#C7F03F]' : '!bg-transparent !text-[#5A6B62] hover:!text-[#0B3D2E]')
              )}
            >
              {v === 'party' ? 'Party' : 'Product'}
            </button>
          ))}
        </div>
        {!topUpDesk && (
          <button
            type="button"
            onClick={() => setSqPick((p) => (p ? null : new Set()))}
            title="Tick several bargains and take their remaining balance off, so they settle at 0"
            className={cn(
              'ml-auto flex h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-[4px] border px-3 text-[12.5px] font-bold',
              sqPick ? 'border-[#0B3D2E] bg-[#0B3D2E] text-[#C7F03F]' : 'border-[#C3D2C6] bg-white text-[#33473E] hover:bg-[#F7FAF6]'
            )}
          >
            <ListChecks className="h-4 w-4" /> {sqPick ? 'Cancel square off' : 'Square off'}
          </button>
        )}
        <label className={cn(topUpDesk && 'ml-auto', 'flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-[12px] text-muted-foreground', __WEB__ && '!h-[38px] !gap-2.5 !rounded-[4px] !border !border-[#C3D2C6] !bg-white !px-3 !text-[12.5px] !font-bold !text-[#33473E] hover:!bg-[#F7FAF6]')}>
          <Switch checked={showZero} onCheckedChange={setShowZero} />
          Show settled {__WEB__ ? <span className="font-semibold text-[#7C9188]">(0 balance)</span> : '(0 balance)'}
          <span
            className={cn(
              'rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums',
              settledCount === 0 ? 'bg-muted text-muted-foreground' : 'bg-[#EAF0E9] text-[#33473E]'
            )}
          >
            {settledCount}
          </span>
        </label>
      </div>
      <div
        className={cn(
          'mb-4 flex flex-wrap items-center gap-x-2 gap-y-2',
          // The handoff's filter row: one white card, one height for every
          // control on it. The Switch above is outside this block, so no
          // :not() guard is needed here.
          __WEB__ &&
            '!mb-3.5 !gap-x-2.5 !rounded-[4px] !border !border-[#D6E2D6] !bg-white !px-3.5 !py-3 [&_input]:!h-9 [&_input]:!rounded-[4px] [&_input]:!border-[#C3D2C6] [&_input]:!text-[12.5px] [&_button]:!h-9 [&_button]:!rounded-[4px] [&_button]:!text-[12.5px] [&_[data-slot=date-picker]]:!h-9 [&_[data-slot=date-picker]]:!rounded-[4px] [&_[data-slot=date-picker]]:!border-[#C3D2C6] [&_[data-slot=date-picker]]:!text-[12.5px] [&_[data-slot=select-trigger]]:!h-9 [&_[data-slot=select-trigger]]:!rounded-[4px] [&_[data-slot=select-trigger]]:!border-[#C3D2C6] [&_[data-slot=select-trigger]]:!text-[12.5px]'
        )}
      >
        <div className="relative min-w-[180px] flex-1 basis-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            className={cn('h-8 pl-8 text-[12px]', __WEB__ && '!text-[12.5px] !font-semibold')}
            placeholder="Search bargain no, customer, product…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className={cn('flex items-center gap-1.5 text-[12px]', __WEB__ && '!gap-2')}>
          <span className={cn('shrink-0 text-muted-foreground', __WEB__ && '!text-[10.5px] !font-extrabold !uppercase !tracking-[.13em] !text-[#5A6B62]')}>Date</span>
          <FyPicker
            from={dateFrom}
            to={dateTo}
            onRange={(f, t) => { setDateFrom(f); setDateTo(t) }}
            className={cn('h-8 w-36 shrink-0 text-[11px]', __WEB__ && '!text-[12.5px] !font-semibold !text-[#33473E]')}
          />
          <DatePicker
            value={dateFrom}
            onChange={(v) => setDateFrom(v || '')}
            max={dateTo || undefined}
            className={cn('h-8 w-40 shrink-0 text-[11px]', __WEB__ && '!text-[12.5px] !font-semibold !tabular-nums !text-[#33473E]')}
          />
          <span className={cn('shrink-0 text-muted-foreground', __WEB__ && '!text-[12px] !font-semibold !text-[#5A6B62]')}>to</span>
          <DatePicker
            value={dateTo}
            onChange={(v) => setDateTo(v || '')}
            min={dateFrom || undefined}
            className={cn('h-8 w-40 shrink-0 text-[11px]', __WEB__ && '!text-[12.5px] !font-semibold !tabular-nums !text-[#33473E]')}
          />
          {(dateFrom || dateTo) && (
            <Button
              variant="ghost"
              size="sm"
              className={cn('h-8 text-muted-foreground', __WEB__ && '!px-2.5 !font-extrabold !uppercase !tracking-[.05em] !text-[#0B6B45]')}
              onClick={() => { setDateFrom(''); setDateTo('') }}
            >
              Clear
            </Button>
          )}
        </div>
        {companies.length > 1 && (
          <Select
            value={coIds.length === 1 ? String(coIds[0]) : 'all'}
            onValueChange={(v) => setCoIds(v === 'all' ? [] : [Number(v)])}
          >
            <SelectTrigger className={cn('h-8 w-[12rem] shrink-0 text-[12px]', __WEB__ && '!text-[12.5px] !font-semibold !text-[#33473E]')}>
              <span className="flex min-w-0 items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value="all" className="text-[12px]">All companies</SelectItem>
              {companies.map((c) => (
                <SelectItem key={String(c.id)} value={String(c.id)} className="text-[12px]">
                  {String(c.name)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="ml-auto flex items-center gap-2">
          <ExcelButton
            filename={`sales-bargains-${todayISO()}`}
            sheetName="Sales bargains"
            title="Sales bargains"
            columns={[
              { header: 'Bargain no', key: 'bargain_no', value: (r) => r.bargain_no || '' },
              { header: 'Manual no', key: 'manual_bargain_no', value: (r) => r.manual_bargain_no || '' },
              { header: 'Date', key: 'date', value: (r) => formatDate(r.bargain_date) },
              { header: 'Type', key: 'sale_category', value: (r) => saleCatLabel(r.sale_category) },
              { header: 'Customer', key: 'customer', value: (r) => r.customer || '' },
              { header: 'Product', key: 'product', value: (r) => r.product_name || '' },
              ...(companies.length > 1
                ? [{ header: 'Company', key: 'company_name', value: (r: Row) => String(r.company_name || '') }]
                : []),
              { header: 'Opening', key: 'opening', align: 'right', numFmt: '#,##0.000', value: (r) => bargainRegister(r, F, T).opening },
              { header: 'Addition', key: 'addition', align: 'right', numFmt: '#,##0.000', value: (r) => bargainRegister(r, F, T).addition },
              { header: 'Adjusted', key: 'adjusted', align: 'right', numFmt: '#,##0.000', value: (r) => bargainRegister(r, F, T).adjusted },
              { header: 'Rate', key: 'rate', align: 'right', numFmt: '#,##0.00', value: (r) => Number(r.rate) || 0 },
              { header: 'Dispatch', key: 'dispatch', align: 'right', numFmt: '#,##0.000', value: (r) => bargainRegister(r, F, T).dispatch },
              { header: 'Return', key: 'ret', align: 'right', numFmt: '#,##0.000', value: (r) => bargainRegister(r, F, T).ret },
              { header: 'Balance', key: 'balance', align: 'right', numFmt: '#,##0.000', value: (r) => bargainRegister(r, F, T).closing }
            ]}
            rows={sortedRows}
            extraSheets={[
              {
                sheetName: 'Dispatches',
                title: 'Sales bargains — dispatch detail',
                columns: [
                  { header: 'Bargain no', key: 'bargain_no' },
                  { header: 'BG date', key: 'bargain_date' },
                  { header: 'Customer', key: 'customer' },
                  { header: 'Product', key: 'product' },
                  { header: 'BG rate', key: 'rate', align: 'right', numFmt: '#,##0.00' },
                  { header: 'Opening', key: 'opening', align: 'right', numFmt: '#,##0.000' },
                  { header: 'Addition', key: 'addition', align: 'right', numFmt: '#,##0.000' },
                  { header: 'Adjusted', key: 'adjusted', align: 'right', numFmt: '#,##0.000' },
                  { header: 'Invoice', key: 'invoice_no' },
                  { header: 'Company', key: 'company_name' },
                  { header: 'Dispatched on', key: 'sale_date' },
                  { header: 'Stage', key: 'stage' },
                  { header: 'Dis qty', key: 'qty', align: 'right', numFmt: '#,##0.000' },
                  { header: 'Return', key: 'ret', align: 'right', numFmt: '#,##0.000' },
                  { header: 'Sale rate', key: 'sale_rate', align: 'right', numFmt: '#,##0.00' },
                  { header: 'Value incl. GST', key: 'amount', align: 'right', numFmt: '#,##0.00' },
                  { header: 'Balance', key: 'balance', align: 'right', numFmt: '#,##0.000' }
                ],
                rows: dispatchDetailRows(),
                isGroup: (r) => !r.invoice_no,
                outlineDetail: true
              }
            ]}
          />
          {!topUpDesk && (
            <Button size="sm" onClick={openAdd} disabled={products.length === 0}>
              <Plus className="h-4 w-4" /> New sales bargain
            </Button>
          )}
        </div>
      </div>

      {/* Summary tiles. Every figure comes off `grand`, which is the sum of
          the same groupStats the rows below are drawn from — so a tile can
          never state something the table contradicts. */}
      {__WEB__ && sortedRows.length > 0 && (
        <div className="mb-3.5 overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
          <button
            type="button"
            aria-expanded={kpiOpen}
            onClick={() => setKpiOpen((o) => !o)}
            className="flex w-full items-center gap-1.5 px-3.5 py-2 text-[11px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62] transition-colors hover:bg-[#F7FAF6]"
          >
            <ChevronDown className={cn('h-4 w-4 shrink-0 text-[#12855A] transition-transform', !kpiOpen && '-rotate-90')} />
            Summary
            <span className="ml-1 rounded-[2px] bg-[#EAF0E9] px-1.5 py-[2px] text-[11px] font-extrabold tracking-normal tabular-nums text-[#33473E]">
              {formatNum(grand.closing)} MT open
            </span>
          </button>
          {kpiOpen && (
        <div className="grid gap-2.5 px-3.5 pb-3.5 pt-1 sm:grid-cols-2 xl:grid-cols-4">
          {[
            {
              k: 'Bargains open',
              v: String(grand.count),
              unit: '',
              sub: `across ${groupStats.size} ${groupNoun(groupStats.size)}`,
              accent: '#0B3D2E'
            },
            {
              k: 'Contracted',
              v: formatNum(grand.opening + grand.addition),
              unit: 'MT',
              sub: grand.adjusted ? `${formatNum(grand.adjusted)} MT adjusted` : 'no adjustments in range',
              accent: '#12855A'
            },
            {
              k: 'Net drawn',
              v: formatNum(grand.dispatch - grand.ret),
              unit: 'MT',
              sub: grand.ret > 0.0005
                ? `${formatNum(grand.dispatch)} dispatched · ${formatNum(grand.ret)} returned`
                : `${formatNum(grand.dispatch)} dispatched`,
              accent: '#C2700A'
            },
            {
              k: 'Balance remaining',
              v: formatNum(grand.closing),
              unit: 'MT',
              sub: (() => {
                const contracted = grand.opening + grand.addition + grand.adjusted
                if (contracted <= 0) return 'nothing contracted in range'
                return `${Math.round((grand.closing / contracted) * 100)}% of ${formatNum(contracted)} MT still open`
              })(),
              accent: '#C7F03F'
            }
          ].map((k) => (
            <div
              key={k.k}
              className="rounded-[4px] border border-[#D6E2D6] bg-white px-4 py-3.5"
              style={{ borderTop: `3px solid ${k.accent}` }}
            >
              <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">{k.k}</div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-[24px] font-bold leading-none tracking-[-0.035em] tabular-nums">{k.v}</span>
                {k.unit && <span className="text-[11.5px] font-bold text-[#7C9188]">{k.unit}</span>}
              </div>
              <div className="mt-1 text-[12px] font-semibold text-[#7C9188]">{k.sub}</div>
            </div>
          ))}
        </div>
          )}
        </div>
      )}

      {/* Same twelve columns the team reads every day — the website restyles
          them, it does not re-cut them. Anything the handoff folded together
          (Opening+Addition, Dispatch/Return) stays as its own column here. */}
      <div className={cn('rounded-lg border bg-card', __WEB__ && '!rounded-[4px] !border-[#D6E2D6] !bg-white')}>
        {/* Nothing wraps: a bargain number broken over three lines and a date
            stacked day/month/year are unreadable, and they made every row in
            the register three times as tall. The wrapper already scrolls, so
            the table slides sideways instead when it does not fit. */}
        <Table
          wrapperClassName={cn('rounded-lg', __WEB__ && '!rounded-[4px]')}
          className={cn(
            'min-w-[1180px] text-[13px]',
            __WEB__ && cn(SB_CELLS, !q && openGroups.size === 0 && SB_FIT)
          )}
        >
          {/* Fixed widths, because table-fixed reads the first row and this
              header's first row is the band, whose cells span several columns
              at a time — so a colgroup is the only place they can live. They
              add to 1074, the table's floor, so a 13" screen fits without
              zooming out and anything narrower slides. */}
          {__WEB__ && !q && openGroups.size === 0 && (
            <colgroup>
              {[110, 80, 96, 116, 78, 80, 80, 104, 84, 76, 96, 74].map((w, i) => (
                <col key={i} style={{ width: `${w}px` }} />
              ))}
            </colgroup>
          )}
          <TableHeader className={cn(__WEB__ && '!bg-[#0B3D2E] [&_th]:!h-10 [&_th]:!text-[10.5px] [&_th]:!font-semibold [&_th]:!uppercase [&_th]:!tracking-[.04em] [&_th]:!text-[#DCEFE4]')}>
            {/* A band naming what the column sets below mean, so Opening /
                Addition / Adjusted read as one idea and Dispatch / Return as
                another — without renaming or merging any column. */}
            {__WEB__ && (
              <TableRow className="!border-b-0 !bg-[#072B20] hover:!bg-[#072B20] [&>th]:!h-[30px] [&>th]:!text-[9.5px] [&>th]:!tracking-[.16em] [&>th]:!text-white">
                <TableHead colSpan={4} />
                <TableHead colSpan={3} className={cn('!text-center', SB_HGL, '!border-r !border-r-[#C7F03F]/20')}>Contracted qty</TableHead>
                <TableHead />
                <TableHead colSpan={2} className={cn('!text-center', SB_HGL, '!border-r !border-r-[#C7F03F]/20')}>Movement</TableHead>
                <TableHead className="!bg-[#C7F03F]/10 !text-center !text-[#C7F03F]">Open</TableHead>
                <TableHead />
              </TableRow>
            )}
            <TableRow className={cn(__WEB__ && '!border-b-0 hover:!bg-[#0B3D2E]')}>
              <TableHead>Bargain no</TableHead>
              <TableHead>Manual no</TableHead>
              <TableHead>Date</TableHead>
              <TableHead>{groupBy === 'product' ? 'Customer' : 'Product'}</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SB_HGL)}>Opening</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SB_HG)}>Addition</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SB_HGR)}>Adjusted</TableHead>
              <TableHead className="text-right">Rate</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SB_HGL)}>Dispatch</TableHead>
              <TableHead className={cn('text-right', __WEB__ && SB_HGR)}>Return</TableHead>
              <TableHead className={cn('text-right', __WEB__ && '!bg-[#C7F03F]/10 !text-[#C7F03F]')}>Balance</TableHead>
              <TableHead className={cn('w-[110px] text-right', __WEB__ && '!w-auto')}>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortedRows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={12} className="py-10 text-center text-muted-foreground">
                  {rows.length === 0 ? 'No sales bargains yet.' : 'No sales bargains in this period.'}
                </TableCell>
              </TableRow>
            ) : (
              <>
                <TableRow
                  className={cn(
                    'border-y-2 border-amber-500 bg-amber-100 hover:bg-amber-100',
                    __WEB__ && '!border-y-0 !border-b-2 !border-b-[#0B3D2E] !bg-[#EDF7D4] hover:!bg-[#EDF7D4] [&>td]:!h-[42px] [&>td]:!text-[13px] [&>td]:!text-[#2E4A0B]'
                  )}
                >
                  <TableCell colSpan={4} className={cn('py-2 text-xs font-bold uppercase tracking-wide text-amber-900', __WEB__ && '!text-[11px] !font-extrabold !tracking-[.1em] !text-[#2E4A0B]')}>
                    Grand total
                    <span className={cn('ml-1 font-medium normal-case tracking-normal text-amber-700', __WEB__ && '!ml-1.5 !font-semibold !text-[12px] !text-[#5B7226]')}>
                      · {grand.count} bargain{grand.count === 1 ? '' : 's'}
                    </span>
                  </TableCell>
                  <TableCell className={cn('py-2 text-right text-xs font-bold tabular-nums text-amber-900', __WEB__ && '!bg-[#E4F2C3] !border-l !border-l-[#CBE0A0] !text-[13px] !text-[#7E9450]')}>{formatNum(grand.opening)}</TableCell>
                  <TableCell className={cn('py-2 text-right text-xs font-bold tabular-nums text-amber-900', __WEB__ && '!bg-[#E4F2C3] !text-[13.5px] !text-[#2E4A0B]')}>{formatNum(grand.addition)}</TableCell>
                  <TableCell className={cn('py-2 text-right text-xs font-bold tabular-nums text-amber-900', __WEB__ && '!bg-[#E4F2C3] !border-r !border-r-[#CBE0A0] !text-[13.5px]', __WEB__ && (grand.adjusted ? '!text-[#8A5300]' : '!text-[#7E9450]'))}>{formatNum(grand.adjusted)}</TableCell>
                  <TableCell className="py-2" />
                  <TableCell className={cn('py-2 text-right text-xs font-bold tabular-nums text-amber-900', __WEB__ && '!bg-[#E4F2C3] !border-l !border-l-[#CBE0A0] !text-[13.5px] !text-[#2E4A0B]')}>{formatNum(grand.dispatch)}</TableCell>
                  <TableCell className={cn('py-2 text-right text-xs font-bold tabular-nums text-emerald-800', __WEB__ && '!bg-[#E4F2C3] !border-r !border-r-[#CBE0A0] !text-[13.5px]', __WEB__ && (grand.ret > 0.0005 ? '!text-[#8A5300]' : '!text-[#7E9450]'))}>
                    {grand.ret > 0.0005 ? formatNum(grand.ret) : '0'}
                  </TableCell>
                  <TableCell className={cn('py-2 text-right text-xs font-bold tabular-nums text-amber-900', __WEB__ && '!bg-[#C7F03F] !text-[14.5px] !tracking-[-0.02em] !text-[#12280B]')}>
                    {formatNum(grand.closing)} {__WEB__ ? <span className="text-[10.5px] font-semibold text-[#5A6B62]">MT</span> : 'MT'}
                  </TableCell>
                  <TableCell className="py-2" />
                </TableRow>
                {sortedRows.map((row, i) => {
                  const grp = grpOf(row)
                  const newGroup = i === 0 || grp !== grpOf(sortedRows[i - 1])
                  const isCollapsed = !q && !openGroups.has(grp)
                  const g = groupStats.get(grp)
                  const sub = rowOther(row)
                  const subKey = subKeyOf(row)
                  const newSub = newGroup || sub !== rowOther(sortedRows[i - 1])
                  const subClosed = !q && closedSubs.has(subKey)
                  const sg = subStats.get(subKey)
                  // Serial number within the sub-group (1-based).
                  const seq = sortedRows.slice(0, i + 1).filter((r) => subKeyOf(r) === subKey).length
                  const bgOpen = expandedBg.has(Number(row.id))
                  return (
                    <Fragment key={row.id as number}>
                      {newGroup && (
                        <TableRow
                          className={cn(
                            'cursor-pointer border-y-2 border-slate-300 bg-slate-100 hover:bg-slate-200/70',
                            // A customer band, not a second header: a forest
                            // left edge when open marks which rows below
                            // belong to it, the way the group cards on
                            // Purchases do.
                            __WEB__ && '!border-y-0 !border-b !border-b-[#DCE7DB] !border-l-[3px] [&>td]:!h-[42px]',
                            __WEB__ && (isCollapsed ? '!border-l-transparent !bg-[#F7FAF6] hover:!bg-[#F1F5EF]' : '!border-l-[#0B3D2E] !bg-[#F1F5EF] hover:!bg-[#F1F5EF]')
                          )}
                          onClick={() => toggleGroup(grp)}
                        >
                          <TableCell colSpan={4} className="py-1.5">
                            <span className={cn('inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-slate-700', __WEB__ && '!gap-2.5 !text-[13px] !font-extrabold !normal-case !tracking-[-0.01em] !text-[#0A1F17]')}>
                              {isCollapsed ? <ChevronRight className={cn('h-3.5 w-3.5', __WEB__ && '!h-[18px] !w-[18px] !text-[#7C9188]')} /> : <ChevronDown className={cn('h-3.5 w-3.5', __WEB__ && '!h-[18px] !w-[18px] !text-[#7C9188]')} />}
                              {grp}
                              <span className={cn('font-medium normal-case tracking-normal text-slate-500', __WEB__ && '!text-[11.5px] !font-semibold !text-[#5A6B62]')}>
                                · {g?.count ?? 0} bargain{(g?.count ?? 0) === 1 ? '' : 's'}
                              </span>
                            </span>
                          </TableCell>
                          <TableCell className={cn('py-1.5 text-right text-xs font-bold tabular-nums text-slate-700', __WEB__ && '!border-l !border-l-[#DCE7DB] !text-[12.5px] !text-[#8AA096]')}>{formatNum(g?.opening ?? 0)}</TableCell>
                          <TableCell className={cn('py-1.5 text-right text-xs font-bold tabular-nums text-slate-700', __WEB__ && '!text-[13px] !text-[#0A1F17]')}>{formatNum(g?.addition ?? 0)}</TableCell>
                          <TableCell className={cn('py-1.5 text-right text-xs font-bold tabular-nums text-slate-700', __WEB__ && '!border-r !border-r-[#DCE7DB] !text-[13px]', __WEB__ && ((g?.adjusted ?? 0) ? '!text-[#8A5300]' : '!text-[#8AA096]'))}>{formatNum(g?.adjusted ?? 0)}</TableCell>
                          <TableCell className="py-1.5" />
                          <TableCell className={cn('py-1.5 text-right text-xs font-bold tabular-nums text-slate-700', __WEB__ && '!border-l !border-l-[#DCE7DB] !text-[13px] !text-[#0A1F17]')}>{formatNum(g?.dispatch ?? 0)}</TableCell>
                          <TableCell className={cn('py-1.5 text-right text-xs font-bold tabular-nums text-emerald-800', __WEB__ && '!border-r !border-r-[#DCE7DB] !text-[13px]', __WEB__ && ((g?.ret ?? 0) > 0.0005 ? '!text-[#8A5300]' : '!text-[#8AA096]'))}>
                            {(g?.ret ?? 0) > 0.0005 ? formatNum(g?.ret ?? 0) : '0'}
                          </TableCell>
                          <TableCell className={cn('py-1.5 text-right text-xs font-bold tabular-nums text-slate-700', __WEB__ && SB_BAL, __WEB__ && '!text-[13.5px] !text-[#0A1F17]')}>
                            {__WEB__ ? (
                              <div>{formatNum(g?.closing ?? 0)} <span className="text-[10.5px] font-semibold text-[#5A6B62]">{g?.uom || 'MT'}</span></div>
                            ) : <>{formatNum(g?.closing ?? 0)} {g?.uom || 'MT'}</>}
                          </TableCell>
                          <TableCell className="py-1.5" />
                        </TableRow>
                      )}
                      {/* The sub-group band: a lighter, indented copy of the
                          band above it, with its own totals. */}
                      {newSub && !isCollapsed && (
                        <TableRow
                          className={cn(
                            'cursor-pointer bg-slate-50 hover:bg-slate-100',
                            __WEB__ && '!border-b !border-b-[#EAF0E9] !border-l-[3px] !border-l-[#9DC4AE] !bg-[#FBFDFA] hover:!bg-[#EFF5EC] [&>td]:!h-[38px]'
                          )}
                          onClick={() => toggleSub(subKey)}
                        >
                          <TableCell colSpan={4} className="py-1 pl-6">
                            <span className={cn('inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700', __WEB__ && '!gap-2 !pl-4 !text-[12.5px] !font-extrabold !text-[#33473E]')}>
                              {subClosed ? <ChevronRight className={cn('h-3.5 w-3.5', __WEB__ && '!h-4 !w-4 !text-[#7C9188]')} /> : <ChevronDown className={cn('h-3.5 w-3.5', __WEB__ && '!h-4 !w-4 !text-[#7C9188]')} />}
                              {sub}
                              <span className={cn('font-medium text-slate-500', __WEB__ && '!text-[11px] !font-semibold !text-[#7C9188]')}>
                                · {sg?.count ?? 0} bargain{(sg?.count ?? 0) === 1 ? '' : 's'}
                              </span>
                            </span>
                          </TableCell>
                          {[sg?.opening ?? 0, sg?.addition ?? 0, sg?.adjusted ?? 0].map((v, k) => (
                            <TableCell
                              key={k}
                              className={cn('py-1 text-right text-xs font-semibold tabular-nums text-slate-600', __WEB__ && '!text-[12px]', __WEB__ && (v ? '!text-[#33473E]' : '!text-[#A8B8AE]'), __WEB__ && k === 0 && '!border-l !border-l-[#EAF0E9]', __WEB__ && k === 2 && '!border-r !border-r-[#EAF0E9]')}
                            >
                              {formatNum(v)}
                            </TableCell>
                          ))}
                          <TableCell className="py-1" />
                          <TableCell className={cn('py-1 text-right text-xs font-semibold tabular-nums text-slate-600', __WEB__ && '!border-l !border-l-[#EAF0E9] !text-[12px]', __WEB__ && ((sg?.dispatch ?? 0) ? '!text-[#33473E]' : '!text-[#A8B8AE]'))}>
                            {formatNum(sg?.dispatch ?? 0)}
                          </TableCell>
                          <TableCell className={cn('py-1 text-right text-xs font-semibold tabular-nums text-slate-600', __WEB__ && '!border-r !border-r-[#EAF0E9] !text-[12px]', __WEB__ && ((sg?.ret ?? 0) > 0.0005 ? '!text-[#8A5300]' : '!text-[#A8B8AE]'))}>
                            {(sg?.ret ?? 0) > 0.0005 ? formatNum(sg?.ret ?? 0) : '0'}
                          </TableCell>
                          <TableCell className={cn('py-1 text-right text-xs font-bold tabular-nums text-slate-700', __WEB__ && '!text-[12.5px] !text-[#0A1F17]')}>
                            {formatNum(sg?.closing ?? 0)} <span className={cn('text-[10px] font-semibold text-muted-foreground', __WEB__ && '!text-[#7C9188]')}>{sg?.uom || 'MT'}</span>
                          </TableCell>
                          <TableCell className="py-1" />
                        </TableRow>
                      )}
                      {!isCollapsed && !subClosed && (() => {
                        const reg = bargainRegister(row, F, T)
                        return (
                        <TableRow
                          className={cn(
                            'cursor-pointer',
                            bgOpen && 'bg-slate-100 hover:bg-slate-100',
                            __WEB__ && '!border-b-[#EAF0E9] [&>td]:!py-2.5',
                            __WEB__ && (bgOpen ? '!bg-[#F7FAF6] hover:!bg-[#F7FAF6]' : 'hover:!bg-[#F7FAF6]')
                          )}
                          onClick={() => toggleBg(Number(row.id))}
                        >
                          <TableCell className={cn('font-medium', __WEB__ && '!min-w-[300px] !text-[13.5px] !font-bold')}>
                            <span className="inline-flex items-center gap-1.5">
                              {sqPick && (
                                <input
                                  type="checkbox"
                                  disabled={Math.abs(sqBal(row)) < 0.0005}
                                  checked={sqPick.has(Number(row.id))}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={() =>
                                    setSqPick((p) => {
                                      const x = new Set(p || [])
                                      if (x.has(Number(row.id))) x.delete(Number(row.id))
                                      else x.add(Number(row.id))
                                      return x
                                    })
                                  }
                                  title={Math.abs(sqBal(row)) < 0.0005 ? 'Already at 0' : `Square off ${formatNum(sqBal(row))} ${String(row.uom || 'MT')}`}
                                  className="h-4 w-4 cursor-pointer accent-[#0B3D2E] disabled:cursor-not-allowed disabled:opacity-30"
                                />
                              )}
                              {bgOpen ? <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground', __WEB__ && '!h-4 !w-4 !text-[#A8B8AE]')} /> : <ChevronRight className={cn('h-3.5 w-3.5 text-muted-foreground', __WEB__ && '!h-4 !w-4 !text-[#A8B8AE]')} />}
                              <span className={cn('tabular-nums text-muted-foreground', __WEB__ && '!text-[11.5px] !font-bold !text-[#A8B8AE]')}>{seq}.</span>
                              {row.bargain_no}
                              {rateExpired(row) && Number(row.balance_qty) > 0 && (
                                <span
                                  className={cn(
                                    'rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800',
                                    __WEB__ && '!rounded-[2px] !bg-[#FFEDD0] !px-1.5 !py-[3px] !text-[10.5px] !font-extrabold !tracking-[.05em] !text-[#8A5300]'
                                  )}
                                  title={`The rate expired on ${formatDate(row.rate_expiry_date)} — it is still offered on a sale, marked as expired`}
                                >
                                  Rate expired
                                </span>
                              )}
                              {/* How far this contract is drawn, only once it
                                  is close — a percentage on every row is noise,
                                  on the nearly-finished ones it is the point. */}
                              {__WEB__ && (() => {
                                const b = sbBar(reg.opening, reg.addition, reg.adjusted, reg.dispatch, reg.ret)
                                if (b.pct < 90 || reg.closing <= 1e-9) return null
                                return (
                                  <span
                                    className="shrink-0 rounded-[2px] bg-[#FFEDD0] px-1.5 py-[3px] text-[9.5px] font-extrabold tracking-[.05em] text-[#8A5300]"
                                    title="Nearly drawn"
                                  >
                                    {Math.round(b.pct)}%
                                  </span>
                                )
                              })()}
                            </span>
                          </TableCell>
                          <TableCell className={cn('text-muted-foreground', __WEB__ && '!text-inherit')}>
                            {__WEB__ && row.manual_bargain_no ? (
                              <span className="rounded-[2px] bg-[#EAF0E9] px-2 py-1 text-[12px] font-bold tabular-nums text-[#33473E]">
                                {String(row.manual_bargain_no)}
                              </span>
                            ) : (row.manual_bargain_no || '—')}
                          </TableCell>
                          <TableCell className={cn(__WEB__ && '!text-[12.5px] !font-semibold !tabular-nums')}>{formatDate(row.bargain_date)}</TableCell>
                          <TableCell>
                            {__WEB__ ? (
                              <span className="rounded-[2px] bg-[#EAF0E9] px-1.5 py-1 text-[11px] font-extrabold tracking-[.05em] text-[#33473E]">
                                {rowOther(row)}
                              </span>
                            ) : rowOther(row)}
                          </TableCell>
                          <TableCell className={cn('text-right tabular-nums text-muted-foreground', __WEB__ && SB_GL, __WEB__ && (reg.opening ? '!text-[13px] !font-bold !text-[#0A1F17]' : '!text-[13px] !font-medium !text-[#C3D2C6]'))}>{reg.opening ? formatNum(reg.opening) : '—'}</TableCell>
                          <TableCell className={cn('text-right tabular-nums', __WEB__ && SB_G, __WEB__ && '!text-[13.5px] !font-bold')}>{reg.addition ? formatNum(reg.addition) : '—'}</TableCell>
                          <TableCell className={cn('text-right tabular-nums', __WEB__ && SB_GR, __WEB__ && (reg.adjusted ? '!text-[13px] !font-bold' : '!text-[13px] !font-medium !text-[#C3D2C6]'))}>
                            <span className={cn(reg.adjusted < -1e-9 ? 'text-red-600' : reg.adjusted > 0 ? 'text-emerald-700' : '', __WEB__ && reg.adjusted !== 0 && '!text-[#8A5300]')}>
                              {reg.adjusted ? formatNum(reg.adjusted) : '—'}
                            </span>
                            {Math.abs(reg.futureAdjusted) > 1e-9 && (
                              <span
                                className="ml-1 text-[10px] font-medium text-amber-600"
                                title={`Adjustment of ${formatNum(reg.futureAdjusted)} dated after ${formatDate(T)} — widen the date range to include it`}
                              >
                                ({reg.futureAdjusted > 0 ? '+' : ''}{formatNum(reg.futureAdjusted)} later)
                              </span>
                            )}
                          </TableCell>
                          <TableCell className={cn('text-right tabular-nums', __WEB__ && '!text-[13px] !font-bold')}>{formatINR(row.rate)}</TableCell>
                          <TableCell className={cn('text-right tabular-nums', reg.dispatch && 'font-bold text-red-600', __WEB__ && SB_GL, __WEB__ && (reg.dispatch ? '!text-[13.5px] !font-bold !text-[#0A1F17]' : '!text-[13px] !font-medium !text-[#C3D2C6]'))}>{reg.dispatch ? formatNum(reg.dispatch) : '—'}</TableCell>
                          <TableCell
                            className={cn('text-right tabular-nums', reg.ret && 'font-bold text-emerald-700', __WEB__ && SB_GR, __WEB__ && (reg.ret ? '!text-[13px] !font-bold !text-[#8A5300]' : '!text-[13px] !font-medium !text-[#C3D2C6]'))}
                            title={reg.ret ? 'Came back on a customer credit note — added back to the balance' : undefined}
                          >
                            {reg.ret ? formatNum(reg.ret) : '—'}
                          </TableCell>
                          <TableCell className={cn('text-right font-medium tabular-nums', __WEB__ && SB_BAL)}>
                            {__WEB__ ? (() => {
                              const b = sbBar(reg.opening, reg.addition, reg.adjusted, reg.dispatch, reg.ret)
                              return (
                                <>
                                  <div className={cn('text-[14px] font-bold tracking-[-0.01em]', reg.closing < -1e-9 ? 'text-[#B3261E]' : b.pct >= 90 ? 'text-[#8A5300]' : 'text-[#0A1F17]')}>
                                    {formatNum(reg.closing)}
                                  </div>
                                </>
                              )
                            })() : <span className={reg.closing < -1e-9 ? 'text-red-600' : ''}>{formatNum(reg.closing)}</span>}
                          </TableCell>
                          <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="flex justify-end">
                              <RowActions
                                actions={
                                  topUpDesk
                                    ? [
                                        // The one thing this desk does, and the
                                        // record of what has been done to the
                                        // bargain — which is read-only.
                                        { label: 'Add to balance qty', icon: SlidersHorizontal, onClick: () => openAdjust(row) },
                                        { label: 'History — who changed what', icon: History, onClick: () => openSbHistory(row) }
                                      ]
                                    : [
                                        { label: 'SKU rate card', icon: Tags, onClick: () => void openRates(row) },
                                        { label: 'Add / remove balance qty', icon: SlidersHorizontal, onClick: () => openAdjust(row) },
                                        { label: 'Link vouchers', icon: Link2, onClick: () => setVchLinkRow(row) },
                                        {
                                          label: 'Move balance to another product',
                                          icon: Shuffle,
                                          onClick: () => setMoveRow({ ...row, _balance: reg.closing }),
                                          disabled: String(row.sale_type || 'LOOSE') === 'PACKED' || !(reg.closing > 0.0005),
                                          disabledReason:
                                            String(row.sale_type || 'LOOSE') === 'PACKED'
                                              ? 'A packed bargain is priced on its own SKU rate card — reduce it and strike a new bargain instead'
                                              : 'Nothing is open on this bargain'
                                        },
                                        { label: 'Edit bargain', icon: Pencil, onClick: () => openEdit(row) },
                                        { label: 'History — who changed what', icon: History, onClick: () => openSbHistory(row) },
                                        { label: 'Delete bargain', icon: Trash2, danger: true, onClick: () => del(row) }
                                      ]
                                }
                              />
                            </div>
                          </TableCell>
                        </TableRow>
                        )
                      })()}
                      {!isCollapsed && !subClosed && bgOpen && (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={12} className="p-0">
                            {(() => {
                              const disp = dispatchesByBargain.get(Number(row.id)) || []
                              const tot = disp.reduce(
                                (s, d) => {
                                  s.qty += Number(d.qty) || 0
                                  s.amount += (Number(d.amount) || 0) + (Number(d.gst_amount) || 0)
                                  return s
                                },
                                { qty: 0, amount: 0 }
                              )
                              // One row per invoice — a split invoice draws the
                              // bargain down over several lines, which used to
                              // show as that many rows here. Qty and amount sum
                              // across the invoice's lines; rate is the
                              // qty-weighted average (taxable amount / qty), not
                              // just the first line's rate.
                              const byInvoice = new Map<string, { id: number; invoice_no: string; sale_date: string; sample: Row; qty: number; taxable: number; total: number }>()
                              for (const d of disp) {
                                const key = String(d.invoice_group || d.invoice_no || d.id)
                                if (!byInvoice.has(key)) {
                                  byInvoice.set(key, { id: Number(d.id), invoice_no: d.invoice_no, sale_date: d.sale_date, sample: d, qty: 0, taxable: 0, total: 0 })
                                }
                                const g = byInvoice.get(key)!
                                g.qty += Number(d.qty) || 0
                                g.taxable += Number(d.amount) || 0
                                g.total += (Number(d.amount) || 0) + (Number(d.gst_amount) || 0)
                              }
                              const retLines = returnsByBargain.get(Number(row.id)) || []
                              // Dispatches and returns are the same story told in
                              // date order, so they share one table: a return is a
                              // negative line, and the total is what the bargain
                              // actually kept rather than the gross it shipped.
                              type Line = {
                                key: string
                                id: number
                                kind: 'out' | 'ret'
                                label: string
                                sub: string
                                date: string
                                qty: number
                                rate: number
                                amount: number
                                uom: string
                                company: string
                                companyColour: string
                                companyId: number
                                entryId?: number
                                // The other bargains this invoice also draws on.
                                splitWith?: { no: string; qty: number }[]
                              }
                              const lines: Line[] = [
                                ...Array.from(byInvoice.values()).map((g): Line => ({
                                  key: `d${g.id}`,
                                  id: g.id,
                                  kind: 'out',
                                  label: String(g.invoice_no || '—'),
                                  sub: stageInfo(g.sample).label,
                                  date: String(g.sale_date || ''),
                                  qty: g.qty,
                                  rate: g.qty > 0 ? g.taxable / g.qty : 0,
                                  amount: g.total,
                                  uom: String(g.sample.uom || row.uom || 'MT'),
                                  company: coNameOf(g.sample.company_id),
                                  companyColour: coColourOf(g.sample.company_id),
                                  companyId: Number(g.sample.company_id) || 0,
                                  splitWith: [...(bargainsOfInvoice.get(String(g.sample.invoice_group || g.invoice_no || g.id))?.entries() || [])]
                                    .filter(([bid]) => bid !== Number(row.id))
                                    .map(([, b]) => b)
                                })),
                                ...retLines.map((rl, ri): Line => ({
                                  key: `r${rl.note_id}-${ri}`,
                                  id: 0,
                                  kind: 'ret',
                                  label: String(rl.note_no || 'CN'),
                                  sub: rl.explicit_bargain_id
                                    ? 'Return · named on the note'
                                    : `Return vs ${String(rl.against_ref || '—')}`,
                                  date: String(rl.note_date || ''),
                                  qty: -(Number(rl.qty) || 0),
                                  rate: Number(rl.rate) || 0,
                                  // Inclusive of GST, matching the dispatch rows
                                  // this column already states that way.
                                  amount: -(Number(rl.amount_incl ?? rl.amount) || 0),
                                  uom: String(row.uom || 'MT'),
                                  company: coNameOf(rl.company_id),
                                  companyColour: coColourOf(rl.company_id),
                                  companyId: Number(rl.company_id) || 0,
                                  entryId: Number(rl.entry_id) || 0
                                }))
                              ].sort((x, y) => x.date.localeCompare(y.date) || x.key.localeCompare(y.key))
                              const net = lines.reduce(
                                (acc, l) => {
                                  acc.qty += l.qty
                                  acc.amount += l.amount
                                  if (l.kind === 'ret') acc.ret += -l.qty
                                  else acc.out += l.qty
                                  return acc
                                },
                                { qty: 0, amount: 0, out: 0, ret: 0 }
                              )
                              return (
                                <div className={cn('bg-muted/20 px-6 py-3', __WEB__ && '!border-b !border-b-[#E4ECE3] !bg-[#F7FAF6] !py-3.5 !pl-10 !pr-4')}>
                                  {row.note && <p className={cn('pb-2 text-xs text-muted-foreground', __WEB__ && '!pb-2.5 !text-[12.5px] !font-semibold !text-[#5A6B62]')}><span className={cn('font-semibold', __WEB__ && '!font-extrabold !text-[#33473E]')}>Note:</span> {row.note}</p>}
                                  {lines.length === 0 ? (
                                    <p className={cn('text-xs text-muted-foreground', __WEB__ && '!rounded-[4px] !border !border-[#D6E2D6] !bg-white !px-4 !py-5 !text-center !text-[13px] !font-semibold !text-[#7C9188]')}>No dispatches on this bargain yet.</p>
                                  ) : (
                                    <div className={cn(__WEB__ && 'overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white')}>
                                    <table className="w-full text-xs">
                                      <thead>
                                        <tr className={cn('border-b text-left text-muted-foreground', __WEB__ && '!border-b-[#D6E2D6] !bg-[#EAF0E9] [&>th]:!h-[34px] [&>th]:!py-0 [&>th]:!text-[10px] [&>th]:!font-extrabold [&>th]:!uppercase [&>th]:!tracking-[.1em] [&>th]:!text-[#33473E]')}>
                                          <th className={cn('w-8 py-1.5 pr-3 font-semibold', __WEB__ && '!pl-3')}>#</th>
                                          <th className="py-1.5 pr-3 font-semibold">Invoice / Note</th>
                                          <th className="py-1.5 pr-3 font-semibold">Date</th>
                                          <th className="py-1.5 pr-3 font-semibold">Stage</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Qty</th>
                                          <th className="py-1.5 pr-3 text-right font-semibold">Rate</th>
                                          <th className={cn('py-1.5 text-right font-semibold', __WEB__ && '!pr-3')}>Amount</th>
                                          <th className={cn('py-1.5 pr-3 font-semibold', __WEB__ && '!pr-3')}>Company</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {lines.map((l, di) => {
                                          const isRet = l.kind === 'ret'
                                          return (
                                            <tr
                                              key={l.key}
                                              className={cn(
                                                'border-b last:border-0',
                                                isRet && 'bg-emerald-50/60',
                                                (isRet ? !!onOpenVoucher && !!l.entryId : !!onOpenSale) && 'cursor-pointer hover:bg-muted/40',
                                                __WEB__ && '!border-b-[#EAF0E9] [&>td]:!h-[42px] [&>td]:!py-0',
                                                __WEB__ && (isRet ? '!bg-[#E9F5EE]/50 hover:!bg-[#DDF0E4]' : onOpenSale && 'hover:!bg-[#F7FAF6]')
                                              )}
                                              title={isRet ? `Open credit note ${l.label} — returned, added back to the balance` : onOpenSale ? 'Open this sale invoice' : undefined}
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                if (isRet) {
                                                  if (l.entryId) onOpenVoucher?.(l.entryId, l.companyId || undefined)
                                                } else onOpenSale?.(l.id, l.companyId || undefined)
                                              }}
                                            >
                                              <td className={cn('py-1.5 pr-3 tabular-nums text-muted-foreground', __WEB__ && '!pl-3 !text-[10px] !font-bold !text-[#A8B8AE]')}>{di + 1}</td>
                                              <td className={cn('py-1.5 pr-3 font-medium', __WEB__ && '!text-[13px] !font-bold')}>
                                                <span className="inline-flex items-center gap-1.5">
                                                  {l.label}
                                                  {!!l.splitWith?.length && (
                                                    <span
                                                      className="rounded-[2px] border border-[#C6DAF0] bg-[#EAF0FA] px-1.5 py-[2px] text-[9.5px] font-extrabold uppercase tracking-[.05em] text-[#1B4E82]"
                                                      title={`Split — this invoice also draws on ${l.splitWith.map((b) => `${b.no} (${formatNum(b.qty)} ${l.uom})`).join(', ')}. Only its ${formatNum(l.qty)} ${l.uom} on this bargain is counted here.`}
                                                    >
                                                      Split {l.splitWith.length + 1}
                                                    </span>
                                                  )}
                                                  {isRet && (
                                                    <span className={cn('rounded bg-emerald-100 px-1 py-px text-[9px] font-bold uppercase tracking-wide text-emerald-800', __WEB__ && '!rounded-[2px] !bg-[#BFE3CB] !px-1.5 !py-[2px] !text-[9.5px] !font-extrabold !tracking-[.05em] !text-[#0B6B45]')}>
                                                      return
                                                    </span>
                                                  )}
                                                </span>
                                              </td>
                                              <td className={cn('whitespace-nowrap py-1.5 pr-3', __WEB__ && '!text-[12px] !font-medium !tabular-nums !text-[#5A6B62]')}>{formatDate(l.date)}</td>
                                              <td className={cn('py-1.5 pr-3', isRet && 'text-emerald-800')}>
                                                {__WEB__ ? (
                                                  <span
                                                    className={cn(
                                                      'inline-block rounded-[2px] px-2 py-1 text-[10.5px] font-extrabold tracking-[.04em]',
                                                      isRet ? 'bg-[#E9F5EE] text-[#0B6B45]' : 'bg-[#FFEDD0] text-[#8A5300]'
                                                    )}
                                                  >
                                                    {l.sub}
                                                  </span>
                                                ) : l.sub}
                                              </td>
                                              <td
                                                className={cn(
                                                  'py-1.5 pr-3 text-right font-medium tabular-nums',
                                                  isRet ? 'text-emerald-700' : 'text-red-600',
                                                  __WEB__ && '!text-[13px] !font-bold',
                                                  __WEB__ && (isRet ? '!text-[#0B6B45]' : '!text-[#0A1F17]')
                                                )}
                                              >
                                                {isRet ? '+' : ''}{formatNum(Math.abs(l.qty))}{' '}
                                                <span className={cn(__WEB__ && '!text-[10.5px] !font-semibold !text-[#7C9188]')}>{l.uom}</span>
                                              </td>
                                              <td className={cn('py-1.5 pr-3 text-right tabular-nums', __WEB__ && '!text-[12.5px] !font-semibold !text-[#5A6B62]')}>{formatINR(l.rate)}</td>
                                              <td className={cn('py-1.5 pr-3 text-right tabular-nums', isRet && 'text-emerald-700', __WEB__ && '!text-[13px] !font-bold', __WEB__ && isRet && '!text-[#0B6B45]')}>
                                                {isRet ? '−' : ''}{formatINR(Math.abs(l.amount))}
                                              </td>
                                              {/* Whose book this dispatch landed in. A blank means
                                                  the line predates multi-company, not that nobody
                                                  owns it. */}
                                              <td className={cn('py-1.5 pr-3 whitespace-nowrap', __WEB__ && '!text-[12px] !font-bold !text-[#33473E]')}>
                                                {!l.company ? (
                                                  <span className={cn(__WEB__ && '!font-semibold !text-[#A8B8AE]')}>—</span>
                                                ) : __WEB__ && l.companyColour ? (
                                                  // Filled chip, see Bargains for why the colour is
                                                  // the ground and not the ink.
                                                  <span
                                                    className="inline-block whitespace-nowrap rounded-[2px] px-2 py-[3px] text-[11px] font-bold"
                                                    style={{ background: l.companyColour, color: inkOn(l.companyColour) }}
                                                  >
                                                    {l.company}
                                                  </span>
                                                ) : (
                                                  l.company
                                                )}
                                              </td>
                                            </tr>
                                          )
                                        })}
                                        {/* The lime band the handoff closes this table with: what the
                                            bargain actually kept, not the gross it shipped. */}
                                        <tr className={cn('border-t-2 font-semibold', __WEB__ && '!border-t-0 !bg-[#C7F03F] [&>td]:!h-[44px] [&>td]:!py-0 [&>td]:!text-[#12280B]')}>
                                          <td className={cn('py-1.5 pr-3', __WEB__ && '!pl-3 !text-[10.5px] !font-extrabold !uppercase !tracking-[.09em] !text-[#2E4A0B]')} colSpan={4}>
                                            Net drawn
                                            {net.ret > 0.0005 && (
                                              <span className={cn('ml-1.5 font-normal text-muted-foreground', __WEB__ && '!ml-2 !font-bold !normal-case !tracking-normal !text-[11px] !text-[#3F5C13]')}>
                                                · {formatNum(net.out)} dispatched less {formatNum(net.ret)} returned
                                              </span>
                                            )}
                                          </td>
                                          <td className={cn('py-1.5 pr-3 text-right tabular-nums text-red-600', __WEB__ && '!text-[14px] !font-bold !text-[#12280B]')}>
                                            {formatNum(net.qty)} <span className={cn(__WEB__ && '!text-[10.5px]')}>{row.uom}</span>
                                          </td>
                                          <td className="py-1.5" />
                                          <td className={cn('py-1.5 pr-3 text-right tabular-nums', __WEB__ && '!text-[14.5px] !font-bold !tracking-[-0.02em] !text-[#12280B]')}>{formatINR(net.amount)}</td>
                                          <td className="py-1.5 pr-3" />
                                        </tr>
                                      </tbody>
                                    </table>
                                    </div>
                                  )}
                                </div>
                              )
                            })()}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  )
                })}
              </>
            )}
          </TableBody>
        </Table>
        {/* Footer strip: what the register adds up to, and one control for the
            carets. Expand all writes the same openGroups set the caret clicks
            already write — no second piece of state to fall out of step. */}
        {__WEB__ && sortedRows.length > 0 && (
          <div className="flex items-center justify-between gap-3 border-t border-[#EAF0E9] px-4 py-3">
            <div className="text-[12px] font-semibold text-[#5A6B62]">
              {grand.count} bargain{grand.count === 1 ? '' : 's'} · {formatNum(grand.opening + grand.addition + grand.adjusted)} MT contracted ·{' '}
              {formatNum(grand.closing)} MT balance
            </div>
            {(() => {
              const parties = Array.from(new Set(sortedRows.map((r) => grpOf(r))))
              const allOpen = parties.length > 0 && parties.every((p) => openGroups.has(p))
              return (
                <button
                  type="button"
                  onClick={() => {
                    setOpenGroups(allOpen ? new Set<string>() : new Set(parties))
                    if (!allOpen) setClosedSubs(new Set())
                  }}
                  className="flex items-center gap-1.5 text-[11.5px] font-extrabold uppercase tracking-[.05em] text-[#0B6B45] transition-colors hover:text-[#0B3D2E]"
                >
                  <ChevronDown className={cn('h-[18px] w-[18px] transition-transform', allOpen && 'rotate-180')} />
                  {allOpen ? 'Collapse all' : 'Expand all'}
                </button>
              )
            })()}
          </div>
        )}
      </div>
        </>
      )}
      {__WEB__ && isMobile && mobileBody}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className={cn(
            'max-h-[90vh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto',
            // A right-hand drawer on the website: four section cards read
            // better in a tall column than as a wide box over the register,
            // and the footer can then stay in view while the form scrolls.
            __WEB__ &&
              '!bottom-0 !left-auto !right-0 !top-0 !h-screen !max-h-screen !w-[620px] !max-w-[95vw] !translate-x-0 !translate-y-0 !grid-rows-[auto_minmax(0,1fr)_auto] !gap-0 !overflow-hidden !rounded-none !border-0 !bg-[#F1F5EF] !p-0 sm:!rounded-none [&>button]:!right-5 [&>button]:!top-5 [&>button]:!text-white [&>button]:!opacity-70 [&>button]:hover:!opacity-100'
          )}
        >
          <DialogHeader className={cn(__WEB__ && '!block !space-y-0 !bg-[#0B3D2E] !px-[22px] !py-4 !text-left')}>
            {__WEB__ && (
              <div className="text-[11.5px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">Sales bargain</div>
            )}
            <DialogTitle className={cn(__WEB__ && '!mt-1.5 !text-[20px] !font-extrabold !tracking-[-0.02em] !text-white')}>
              {editing ? `Edit ${editing.bargain_no}` : 'New sales bargain'}
            </DialogTitle>
          </DialogHeader>
          {editLocked && !__WEB__ && (
            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {formatNum(editSold)} {editing?.uom || 'MT'} is already sold on this bargain — customer and product are locked, and the quantity can&apos;t go below {formatNum(editSold)}.
            </div>
          )}
          {/* One field tree, two layouts. Each field is built once below and
              then placed either in the desktop's flat two-column grid or in
              the website's section cards — so the two can never drift on
              which fields exist, what they are bound to, or when they show. */}
          {(() => {
          const fDate = (
            <div className="flex flex-col gap-1.5">
              <Label>Date</Label>
              <DatePicker min={minDate} value={form.bargain_date} onChange={(v) => setField('bargain_date', v)} />
            </div>
          )
          const fCustomer = (
            <div className="flex flex-col gap-1.5">
              <Label>Customer *</Label>
              <Select
                value={form.customer_id ? String(form.customer_id) : (form.customer ? 'legacy' : '')}
                onValueChange={(v) => {
                  if (v === 'legacy') return
                  const cust = customers.find((c) => String(c.id) === v)
                  setForm((p) => ({
                    ...p,
                    customer_id: v,
                    customer: cust?.name ?? p.customer,
                    gst_pct: p.gst_pct || (cust && Number(cust.gst_pct) > 0 ? cust.gst_pct : p.gst_pct)
                  }))
                }}
                disabled={editLocked}
              >
                <SelectTrigger><SelectValue placeholder="Select customer" /></SelectTrigger>
                <SelectContent>
                  {!form.customer_id && form.customer && (
                    <SelectItem value="legacy">{String(form.customer)} (unlinked — re-select to link)</SelectItem>
                  )}
                  {bargainCustomers.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )
          const fType = (
            <div className="flex flex-col gap-1.5">
              <Label>Type</Label>
              <Select value={form.sale_category || 'FINISHED_OIL'} onValueChange={(v) => setField('sale_category', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {saleCats.map((c) => <SelectItem key={c.v} value={c.v}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )
          const fProduct = (
            <div className="flex flex-col gap-1.5">
              <Label>Product *</Label>
              <Select value={String(form.product_id)} onValueChange={(v) => setField('product_id', v)} disabled={editLocked}>
                <SelectTrigger><SelectValue placeholder="Product" /></SelectTrigger>
                <SelectContent>
                  {/* Says why the list is empty rather than opening a blank
                      panel that reads as the dropdown being broken. */}
                  {formProducts.length === 0 ? (
                    <div className="px-2 py-3 text-center text-[12px] text-muted-foreground">
                      No product in {saleCatLabel(form.sale_category || 'FINISHED_OIL')}. Add one under Masters → Products.
                    </div>
                  ) : (
                    formProducts.map((p) => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)
                  )}
                </SelectContent>
              </Select>
            </div>
          )
          const fQty = (
            <div className="flex flex-col gap-1.5">
              <Label>Qty *</Label>
              <Input type="number" min={editLocked ? editSold : 0} value={form.qty ?? ''} onChange={(e) => setField('qty', e.target.value)} />
              {editLocked && Number(form.qty) < editSold - 1e-4 && (
                <span className="text-[11px] text-red-600">Cannot be below {formatNum(editSold)} already sold.</span>
              )}
            </div>
          )
          const fUom = (
            <div className="flex flex-col gap-1.5">
              <Label>UOM</Label>
              <UomSelect value={form.uom || 'MT'} onChange={(v) => setField('uom', v)} allowAdd={false} />
            </div>
          )
          const fRate = (
            <div className="flex flex-col gap-1.5">
              <Label>Rate *</Label>
              <Input type="number" value={form.rate ?? ''} onChange={(e) => setField('rate', e.target.value)} />
            </div>
          )
          const fGstPct = (
            <div className="flex flex-col gap-1.5">
              <Label>GST %</Label>
              <Input type="number" value={form.gst_pct ?? ''} onChange={(e) => setField('gst_pct', e.target.value)} />
            </div>
          )
          const fGstType = (
            <div className="flex flex-col gap-1.5">
              <Label>GST type</Label>
              <Select value={form.gst_type || 'CGST_SGST'} onValueChange={(v) => setField('gst_type', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="CGST_SGST">CGST + SGST</SelectItem>
                  <SelectItem value="IGST">IGST</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )
          const fExpiry = (
            <div className="flex flex-col gap-1.5">
              <Label>Rate expiry</Label>
              {/* Nothing on or before the bargain date is selectable, and an
                  expiry already set that a later change to the bargain date has
                  invalidated is called out rather than silently discarded. */}
              <DatePicker
                value={form.rate_expiry_date ?? ''}
                min={dayAfter(form.bargain_date)}
                onChange={(v) => setField('rate_expiry_date', v)}
              />
              {expiryProblem && <div className="text-[11px] font-medium text-destructive">{expiryProblem}</div>}
            </div>
          )
          const fManual = (
            <div className="flex flex-col gap-1.5">
              <Label>Manual bargain no <span className="text-[10px] font-normal text-muted-foreground">(optional)</span></Label>
              <Input
                value={form.manual_bargain_no ?? ''}
                onChange={(e) => setField('manual_bargain_no', e.target.value)}
                placeholder="e.g. the party's own reference"
              />
            </div>
          )
          const fSaleType = (
            <div className="flex flex-col gap-1.5">
              <Label>Sale type</Label>
              <Select value={form.sale_type || 'LOOSE'} onValueChange={(v) => setField('sale_type', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="LOOSE">Loose (bulk)</SelectItem>
                  <SelectItem value="PACKED">Packed (box / pouch)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )
          const fFreight = (
            <div className="flex flex-col gap-1.5">
              <Label>Freight term</Label>
              <Select value={form.freight_term || 'FREIGHT_ON_GOODS'} onValueChange={(v) => setField('freight_term', v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="FREIGHT_ON_GOODS">Ex (customer lifts)</SelectItem>
                  <SelectItem value="DLD">FOR (we deliver)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )
          {/* Agreed once here rather than retyped on every invoice drawn
              against the contract. Only a delivered sale is weighed again at
              the far end, so only FOR has anything to allow. */}
          const fShortage = form.freight_term === 'DLD' ? (
            <div className="flex flex-col gap-1.5">
              <Label>Shortage allowed %</Label>
              <Input
                type="number"
                step="0.01"
                value={form.allowed_shortage_pct ?? ''}
                onChange={(e) => setField('allowed_shortage_pct', e.target.value)}
                placeholder="blank — use the mill default"
              />
              <span className="text-[10px] text-muted-foreground">
                Transit loss this customer accepts. Anything short beyond it is deductible.
              </span>
            </div>
          ) : null
          const fPackaging = form.sale_type === 'PACKED' ? (
            <div className={cn('flex flex-col gap-1.5', !__WEB__ && 'sm:col-span-2', __WEB__ && 'col-span-2')}>
              <Label>Default packaging</Label>
              <Select value={form.packaging_id ? String(form.packaging_id) : ''} onValueChange={(v) => setField('packaging_id', v)}>
                <SelectTrigger><SelectValue placeholder="Select packaging" /></SelectTrigger>
                <SelectContent>
                  {packagings.map((p) => <SelectItem key={p.id} value={String(p.id)}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          ) : null
          const fNote = (
            <div className={cn('flex flex-col gap-1.5', !__WEB__ && 'sm:col-span-2')}>
              <Label>Note</Label>
              <Input value={form.note ?? ''} onChange={(e) => setField('note', e.target.value)} />
            </div>
          )
          const termsHint = (
            <p className="text-[11px] text-muted-foreground">Sale type and freight term default onto each dispatch under this bargain — you can still override them per sale.</p>
          )

          if (!__WEB__) {
            return (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {fDate}{fCustomer}{fType}{fProduct}{fQty}{fUom}{fRate}{fGstPct}{fGstType}{fExpiry}
                  {fManual}{fSaleType}{fFreight}{fShortage}{fPackaging}{fNote}
                </div>
                {termsHint}
                {error && <p className="text-sm text-destructive">{error}</p>}
                <DialogFooter>
                  <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>Cancel</Button>
                  <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
                </DialogFooter>
              </>
            )
          }

          // What the contract is worth as typed. Display only — nothing here is
          // saved; the bargain stores qty, rate and GST% and every invoice
          // recomputes its own value from them.
          const cQty = Number(form.qty) || 0
          const cRate = Number(form.rate) || 0
          const cGst = Number(form.gst_pct) || 0
          const cTaxable = cQty * cRate
          const cGstAmt = (cTaxable * cGst) / 100
          const missing = [
            !form.customer_id && !form.customer ? 'customer' : '',
            !form.product_id ? 'product' : '',
            cQty > 0 ? '' : 'qty',
            cRate > 0 ? '' : 'rate'
          ].filter(Boolean)

          return (
            <>
              <div className="min-h-0 overflow-y-auto px-[22px] py-5">
                <div className="flex flex-col gap-[18px]">
                  {editLocked && (
                    <div className="rounded-[4px] border border-[#F0D9AE] bg-[#FFFBF2] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#8A5300]">
                      {formatNum(editSold)} {editing?.uom || 'MT'} is already sold on this bargain — customer and product are locked, and the quantity can&apos;t go below {formatNum(editSold)}.
                    </div>
                  )}
                  <BargainSection title="Who and what">
                    {fDate}{fCustomer}{fType}{fProduct}
                  </BargainSection>
                  <BargainSection title="Quantity and rate">
                    {fQty}{fUom}{fRate}{fGstPct}{fGstType}{fExpiry}
                    <div className={cn('col-span-2 rounded-[4px] border border-[#DCE7DB] px-3.5 py-3', cTaxable > 0 ? 'bg-[#F4FBF6]' : 'bg-[#F7FAF6]')}>
                      <div className="text-[11.5px] font-bold tabular-nums text-[#5A6B62]">
                        {cQty > 0 && cRate > 0
                          ? `${formatNum(cQty)} ${String(form.uom || 'MT')} × ${formatINR(cRate)}`
                          : 'Enter qty and rate to value this bargain'}
                      </div>
                      {cTaxable > 0 && (
                        <>
                          <div className="mt-2 flex items-baseline justify-between gap-3">
                            <span className="text-[12.5px] font-semibold text-[#33473E]">Taxable</span>
                            <span className="text-[14px] font-bold tabular-nums">{formatINR(cTaxable)}</span>
                          </div>
                          <div className="mt-2 flex items-baseline justify-between gap-3">
                            <span className="text-[12.5px] font-semibold text-[#33473E]">
                              GST {cGst > 0 ? `(${formatNum(cGst)}%)` : ''}
                            </span>
                            <span className="text-[14px] font-bold tabular-nums">{formatINR(cGstAmt)}</span>
                          </div>
                          <div className="mt-2.5 flex items-baseline justify-between gap-3 border-t-2 border-t-[#0B3D2E] pt-2.5">
                            <span className="text-[11px] font-extrabold uppercase tracking-[.09em] text-[#2E4A0B]">Bargain value</span>
                            <span className="text-[18px] font-bold tracking-[-0.025em] tabular-nums">{formatINR(cTaxable + cGstAmt)}</span>
                          </div>
                        </>
                      )}
                    </div>
                  </BargainSection>
                  <BargainSection title="Terms carried to each dispatch">
                    {fSaleType}{fFreight}{fShortage}{fPackaging}
                    <div className="col-span-2 flex items-start gap-2 rounded-[3px] border border-[#DCE7DB] bg-[#F7FAF6] px-3 py-2.5">
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#8AA096]" />
                      <span className="text-[12px] font-semibold leading-relaxed text-[#5A6B62]">
                        Sale type and freight term default onto each dispatch under this bargain — you can still override them per sale.
                      </span>
                    </div>
                  </BargainSection>
                  <BargainSection title="Reference">
                    <div className="col-span-2">{fManual}</div>
                    <div className="col-span-2">{fNote}</div>
                  </BargainSection>
                  {error && (
                    <div className="rounded-[4px] border border-[#F0D6D4] border-l-4 border-l-[#B3261E] bg-[#FDF3F2] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#8C2F26]">
                      {error}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-[#D6E2D6] bg-white px-[22px] py-3.5">
                {/* What is still needed, named — a disabled Save that will not
                    say why is the commonest way a form wastes someone's time.
                    Save itself stays enabled: the real validation lives in
                    save(), and this is a hint, not a gate. */}
                <div className="min-w-0 text-[12px] font-bold">
                  {missing.length ? (
                    <span className="flex items-center gap-1.5 text-[#8A5300]">
                      <AlertTriangle className="h-4 w-4 shrink-0 text-[#C2700A]" />
                      Still needed: {missing.join(', ')}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-[#0B6B45]">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[#12855A]" /> Ready to save
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    disabled={saving}
                    className="h-10 rounded-[4px] border-[1.5px] border-[#C3D2C6] px-5 text-[13px] font-extrabold uppercase tracking-[.03em] text-[#33473E] transition-colors hover:bg-[#F7FAF6] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={save}
                    disabled={saving}
                    className={cn(
                      'flex h-10 items-center gap-2 rounded-[4px] px-5 text-[13px] font-extrabold uppercase tracking-[.03em] transition-colors disabled:opacity-60',
                      missing.length ? 'bg-[#33473E] text-white hover:bg-[#0B3D2E]' : 'bg-[#0B3D2E] text-[#C7F03F] hover:bg-[#0F4A38]'
                    )}
                  >
                    <Check className="h-5 w-5" /> {saving ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </>
          )
          })()}
        </DialogContent>
      </Dialog>

      <BargainVouchersDialog kind="sales" bargain={vchLinkRow} onClose={() => setVchLinkRow(null)} />
      <BargainMoveBalanceDialog
        kind="sales"
        bargain={
          moveRow && {
            id: moveRow.id,
            bargain_no: moveRow.bargain_no,
            uom: moveRow.uom,
            rate: moveRow.rate,
            productId: moveRow.product_id,
            productName: moveRow.product_name,
            party: moveRow.customer_master || moveRow.customer,
            balance: moveRow._balance
          }
        }
        products={products}
        onClose={() => setMoveRow(null)}
        onDone={() => void load()}
      />

      <Dialog open={!!adjustRow} onOpenChange={(o) => !o && setAdjustRow(null)}>
        <DialogContent
          className={cn(
            'max-w-md',
            // A right-hand drawer on the website, wide enough for the before /
            // after pair to sit side by side — the whole point of this panel is
            // seeing what the balance becomes before you commit to it.
            __WEB__ &&
              '!bottom-0 !left-auto !right-0 !top-0 !h-screen !max-h-screen !w-[560px] !max-w-[95vw] !translate-x-0 !translate-y-0 !grid !grid-rows-[auto_minmax(0,1fr)_auto] !gap-0 !overflow-hidden !rounded-none !border-0 !bg-[#F1F5EF] !p-0 sm:!rounded-none [&>button]:!right-5 [&>button]:!top-5 [&>button]:!text-white [&>button]:!opacity-70 [&>button]:hover:!opacity-100'
          )}
        >
          <DialogHeader className={cn(__WEB__ && '!block !space-y-0 !bg-[#0B3D2E] !px-[22px] !py-4 !text-left')}>
            {__WEB__ && (
              <div className="text-[11.5px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">Adjust balance</div>
            )}
            <DialogTitle className={cn(__WEB__ && '!mt-1.5 !break-all !text-[15px] !font-bold !leading-[1.35] !tracking-[-0.01em] !text-white')}>
              {__WEB__ ? adjustRow?.bargain_no : `Adjust balance — ${adjustRow?.bargain_no}`}
            </DialogTitle>
          </DialogHeader>
          {adjustRow && (() => {
            const qty = Number(adjustRow.qty) || 0
            // Rounded to the 3 decimals MT is tracked at — balance_qty is a
            // running total that can carry float residue past that (0.0019996
            // reading as "0.002"), which made squaring off to what the screen
            // already shows as the full balance look like an over-removal.
            const bal = Math.round((Number(adjustRow.balance_qty) || 0) * 1000) / 1000
            const sold = qty - bal
            const amt = Number(adjustForm.amount) || 0
            const delta = adjustForm.mode === 'add' ? amt : -amt
            const newBal = bal + delta
            const uom = adjustRow.uom || 'MT'
            if (__WEB__) {
              // Display only — every figure below is the same arithmetic the
              // desktop panel shows, drawn as before / after instead of on one
              // line. Nothing new is computed and nothing new is saved.
              const entered = amt > 0
              const over = adjustForm.mode === 'remove' && entered && newBal < -1e-9
              const newQty = qty + delta
              const pct = (v: number, of: number): number => (of > 0 ? Math.min(100, Math.max(0, (v / of) * 100)) : 0)
              const drawnOld = pct(sold, qty)
              const drawnNew = pct(sold, newQty)
              return (
                <>
                  <div className="min-h-0 overflow-y-auto px-[22px] py-4">
                    <div className="flex flex-col gap-4">
                      <div className="overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
                        <div className="grid grid-cols-3">
                          {[
                            { k: 'Bargain qty', v: formatNum(qty) },
                            { k: 'Sold', v: formatNum(sold) },
                            { k: 'Balance', v: formatNum(bal) }
                          ].map((st, i) => (
                            <div key={st.k} className={cn('px-3.5 py-3', i < 2 && 'border-r border-[#EAF0E9]')}>
                              <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">{st.k}</div>
                              <div className="mt-1 flex items-baseline gap-1">
                                <span className="text-[19px] font-bold tracking-[-0.02em] tabular-nums">{st.v}</span>
                                <span className="text-[10.5px] font-bold text-[#5A6B62]">{uom}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                        <div className="px-3.5 pb-3.5">
                          <div className="h-[7px] overflow-hidden rounded-[2px] bg-[#EAF0E9]">
                            <div className="h-full bg-[#12855A]" style={{ width: `${drawnOld}%` }} />
                          </div>
                          <div className="mt-1.5 text-[11px] font-bold text-[#5A6B62]">
                            {Math.round(drawnOld)}% drawn · {formatNum(bal)} {uom} open today
                          </div>
                        </div>
                      </div>

                      <div className={cn('grid gap-2.5', topUpDesk ? 'grid-cols-1' : 'grid-cols-2')}>
                        {([
                          { m: 'add' as const, label: '+ Add to balance', on: 'border-[#12855A] bg-[#E9F5EE] text-[#0B6B45]' },
                          { m: 'remove' as const, label: '− Remove from balance', on: 'border-[#C2700A] bg-[#FFEDD0] text-[#8A5300]' }
                        ]).filter((b) => !topUpDesk || b.m === 'add').map((b) => (
                          <button
                            key={b.m}
                            type="button"
                            onClick={() => setAdjustForm((prev) => ({ ...prev, mode: b.m }))}
                            className={cn(
                              'flex h-[50px] items-center justify-center gap-1.5 rounded-[4px] border-[1.5px] text-[13px] transition-colors',
                              adjustForm.mode === b.m
                                ? `${b.on} font-extrabold`
                                : 'border-[#C3D2C6] bg-white font-bold text-[#5A6B62] hover:bg-[#F7FAF6]'
                            )}
                          >
                            {b.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-col gap-4 rounded-[4px] border border-[#D6E2D6] bg-white p-4">
                        <div>
                          <div className="mb-1.5 text-[12px] font-extrabold text-[#33473E]">
                            Quantity to {adjustForm.mode === 'add' ? 'add' : 'remove'} ({uom})
                          </div>
                          <Input
                            type="number"
                            autoFocus
                            value={adjustForm.amount}
                            onChange={(e) => setAdjustForm((prev) => ({ ...prev, amount: e.target.value }))}
                            className={cn(
                              '!h-[50px] !rounded-[4px] !text-[17px] !font-bold !tabular-nums',
                              over ? '!border-[#B3261E]' : entered ? '!border-[#C3D2C6]' : '!border-[#E3C58C]'
                            )}
                          />
                        </div>
                        <div>
                          <div className="mb-1.5 text-[12px] font-extrabold text-[#33473E]">Date</div>
                          <DatePicker
                            value={adjustForm.date}
                            onChange={(v) => setAdjustForm((prev) => ({ ...prev, date: v || '' }))}
                            className="!h-[50px] !rounded-[4px]"
                          />
                          <p className="mt-1.5 text-[12px] font-semibold text-[#5A6B62]">
                            Shown under &ldquo;Addition&rdquo; for this date&rsquo;s month in the register.
                          </p>
                        </div>
                        <div>
                          <div className="mb-1.5 text-[12px] font-extrabold text-[#33473E]">
                            Note <span className="font-semibold text-[#5A6B62]">(optional)</span>
                          </div>
                          <Input
                            value={adjustForm.note}
                            onChange={(e) => setAdjustForm((prev) => ({ ...prev, note: e.target.value }))}
                            placeholder="Reason for the adjustment"
                            className="!h-[50px] !rounded-[4px] !text-[13.5px]"
                          />
                        </div>
                      </div>

                      {over && (
                        <div className="flex gap-2.5 rounded-[4px] border border-[#F0D6D4] border-l-4 border-l-[#B3261E] bg-[#FDF3F2] px-3.5 py-3">
                          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#B3261E]" />
                          <div className="text-[12.5px] font-semibold leading-relaxed text-[#8C2F26]">
                            Only {formatNum(bal)} {uom} is left on this bargain. Removing {formatNum(amt)} {uom} would take the balance below zero.
                          </div>
                        </div>
                      )}

                      <div className="overflow-hidden rounded-[4px] border border-[#D6E2D6] bg-white">
                        <div className="flex items-center justify-between gap-2.5 border-b border-[#E4ECE3] bg-[#F7FAF6] px-3.5 py-2.5">
                          <span className="text-[10.5px] font-extrabold uppercase tracking-[.12em] text-[#33473E]">After this adjustment</span>
                          {entered && !over && (
                            <span className={cn('text-[12.5px] font-extrabold tabular-nums', delta >= 0 ? 'text-[#0B6B45]' : 'text-[#8A5300]')}>
                              {delta >= 0 ? '+' : '−'}{formatNum(Math.abs(delta))} {uom}
                            </span>
                          )}
                        </div>
                        <div className="grid grid-cols-2 gap-3 p-3.5">
                          <div>
                            <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">Bargain qty</div>
                            <div className="mt-1 text-[18px] font-bold tabular-nums">
                              {over ? '—' : formatNum(entered ? newQty : qty)}{' '}
                              <span className="text-[11px] font-semibold text-[#5A6B62]">{uom}</span>
                            </div>
                          </div>
                          <div>
                            <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">New balance</div>
                            <div className={cn('mt-1 text-[18px] font-bold tabular-nums', !over && entered && newBal < -1e-9 && 'text-[#B3261E]')}>
                              {over ? '—' : formatNum(entered ? newBal : bal)}{' '}
                              <span className="text-[11px] font-semibold text-[#5A6B62]">{uom}</span>
                            </div>
                          </div>
                        </div>
                        <div className="px-3.5 pb-3.5">
                          <div className="h-[7px] overflow-hidden rounded-[2px] bg-[#EAF0E9]">
                            <div
                              className="h-full"
                              style={{
                                width: `${over ? 0 : entered ? drawnNew : drawnOld}%`,
                                background: drawnNew >= 95 ? '#C2700A' : '#12855A'
                              }}
                            />
                          </div>
                          {!entered && !over && (
                            <div className="mt-2 text-[12px] font-semibold text-[#5A6B62]">Enter a quantity to see the new balance.</div>
                          )}
                          {over && (
                            <div className="mt-2 text-[12px] font-semibold text-[#5A6B62]">Reduce the quantity to see the new balance.</div>
                          )}
                        </div>
                      </div>

                      {adjustError && (
                        <div className="rounded-[4px] border border-[#F0D6D4] border-l-4 border-l-[#B3261E] bg-[#FDF3F2] px-3.5 py-2.5 text-[12.5px] font-semibold text-[#8C2F26]">
                          {adjustError}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-2.5 border-t border-[#D6E2D6] bg-white px-[22px] py-3.5">
                    <button
                      type="button"
                      onClick={() => setAdjustRow(null)}
                      disabled={adjustSaving}
                      className="h-12 rounded-[4px] border-[1.5px] border-[#C3D2C6] px-6 text-[13.5px] font-extrabold uppercase tracking-[.03em] text-[#33473E] transition-colors hover:bg-[#F7FAF6] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={saveAdjust}
                      disabled={adjustSaving}
                      className={cn(
                        'flex h-12 items-center gap-2 rounded-[4px] px-7 text-[13.5px] font-extrabold uppercase tracking-[.03em] transition-colors disabled:opacity-60',
                        entered && !over ? 'bg-[#0B3D2E] text-[#C7F03F] hover:bg-[#0F4A38]' : 'bg-[#33473E] text-white hover:bg-[#0B3D2E]'
                      )}
                    >
                      <Check className="h-5 w-5" /> {adjustSaving ? 'Saving…' : 'Apply'}
                    </button>
                  </div>
                </>
              )
            }
            return (
              <div className="grid gap-4">
                <div className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/30 p-3 text-center text-sm">
                  <div><div className="text-[11px] text-muted-foreground">Bargain qty</div><div className="font-semibold tabular-nums">{formatNum(qty)}</div></div>
                  <div><div className="text-[11px] text-muted-foreground">Sold</div><div className="font-semibold tabular-nums">{formatNum(sold)}</div></div>
                  <div><div className="text-[11px] text-muted-foreground">Balance</div><div className="font-semibold tabular-nums">{formatNum(bal)} {uom}</div></div>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => setAdjustForm((p) => ({ ...p, mode: 'add' }))} className={cn('flex-1 rounded-md border px-3 py-2 text-sm font-medium', adjustForm.mode === 'add' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'hover:bg-muted/40')}>+ Add to balance</button>
                  {!topUpDesk && (
                  <button type="button" onClick={() => setAdjustForm((p) => ({ ...p, mode: 'remove' }))} className={cn('flex-1 rounded-md border px-3 py-2 text-sm font-medium', adjustForm.mode === 'remove' ? 'border-red-500 bg-red-50 text-red-700' : 'hover:bg-muted/40')}>− Remove from balance</button>
                  )}
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Quantity to {adjustForm.mode === 'add' ? 'add' : 'remove'} ({uom})</Label>
                  <Input type="number" autoFocus value={adjustForm.amount} onChange={(e) => setAdjustForm((p) => ({ ...p, amount: e.target.value }))} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Date</Label>
                  <DatePicker value={adjustForm.date} onChange={(v) => setAdjustForm((p) => ({ ...p, date: v || '' }))} />
                  <p className="text-xs text-muted-foreground">Shown under "Addition" for this date's month in the register.</p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Note (optional)</Label>
                  <Input value={adjustForm.note} onChange={(e) => setAdjustForm((p) => ({ ...p, note: e.target.value }))} placeholder="Reason for the adjustment" />
                </div>
                <div className="rounded-md bg-muted px-3 py-2 text-sm">
                  New balance:{' '}
                  <span className={cn('font-semibold tabular-nums', newBal < -1e-9 && 'text-red-600')}>{formatNum(newBal)} {uom}</span>
                  {amt > 0 && adjustForm.mode === 'remove' && newBal < -1e-9 && (
                    <span className="ml-2 text-red-600">— more than the available balance</span>
                  )}
                </div>
                {adjustError && <p className="text-sm text-destructive">{adjustError}</p>}
              </div>
            )
          })()}
          {/* The website's drawer draws its own pinned footer inside the body
              above, so this one is desktop's alone. */}
          {!__WEB__ && (
            <DialogFooter>
              <Button variant="outline" onClick={() => setAdjustRow(null)} disabled={adjustSaving}>Cancel</Button>
              <Button onClick={saveAdjust} disabled={adjustSaving}>{adjustSaving ? 'Saving…' : 'Apply'}</Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      {/* WHAT A RATE CORRECTION TOUCHES.
          Nothing here changes a figure on its own — every invoice keeps the
          rate it was billed at. This exists so the change is not silent: the
          person who made it sees, at that moment, every invoice sitting on the
          old rate, ticks the ones that should follow, and they are re-rated
          and re-posted together. The purchase side works exactly this way. */}
      <Dialog open={!!rateChange} onOpenChange={(o) => !o && setRateChange(null)}>
        <DialogContent className={cn('max-w-[640px]', __WEB__ && '!max-w-[680px]')}>
          <DialogHeader>
            <DialogTitle>Rate changed on {rateChange?.bargain_no}</DialogTitle>
          </DialogHeader>
          {!!rateChange && (() => {
            // An invoice already on the new rate has nothing to rectify.
            const stale = (iv: Row): boolean => Math.abs((Number(iv.billed_rate) || 0) - rateChange.to) > 0.005
            const picked = rateChange.invoices.filter((iv) => rerate[Number(iv.id)] && stale(iv))
            return (
              <div className="grid gap-3">
                <div
                  className={cn(
                    'flex flex-wrap items-center gap-2.5 rounded-[4px] border px-3.5 py-3',
                    __WEB__ ? 'border-[#DCE7DB] bg-[#F7FAF6]' : 'border-[#e5dfc8] bg-[#f7f4e8]'
                  )}
                >
                  <span className="doc-ref text-[14px] font-bold text-[#8A9690] line-through">
                    {formatINR(rateChange.from)}
                  </span>
                  <span className="text-[#B3C0B8]">→</span>
                  <span className="doc-ref text-[16px] font-bold tracking-[-0.02em] text-[#0B6B45]">
                    {formatINR(rateChange.to)}
                  </span>
                  <span className="text-[12px] font-bold text-[#5A6B62]">per {rateChange.uom}</span>
                </div>
                <p className="text-[12.5px] font-semibold leading-[1.5] text-[#33473E] [text-wrap:pretty]">
                  {rateChange.invoices.length} invoice{rateChange.invoices.length === 1 ? '' : 's'} already raised
                  against this bargain. None of them has changed — each keeps the rate it was billed at. Tick the ones
                  that should come onto the new rate and they are re-rated and re-posted together.
                </p>
                <div className="max-h-[320px] overflow-y-auto rounded-[4px] border border-[#DCE7DB]">
                  <table className="w-full text-[12.5px]">
                    <thead className="bg-[#F7FAF6] text-[10px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">
                      <tr>
                        <th className="w-9 px-3 py-2">
                          {/* All or none. The commonest answer to "which of
                              these five" is "all of them". */}
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-[#0B3D2E]"
                            checked={
                              rateChange.invoices.filter(stale).length > 0 &&
                              rateChange.invoices.filter(stale).every((iv) => rerate[Number(iv.id)])
                            }
                            onChange={(e) => {
                              const on = e.target.checked
                              const next: Record<number, boolean> = {}
                              for (const iv of rateChange.invoices) if (stale(iv)) next[Number(iv.id)] = on
                              setRerate(next)
                            }}
                          />
                        </th>
                        <th className="px-3 py-2 text-left">Invoice</th>
                        <th className="px-3 py-2 text-left">Date</th>
                        <th className="px-3 py-2 text-right">Qty</th>
                        <th className="px-3 py-2 text-right">Billed at</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rateChange.invoices.map((iv) => {
                        const off = stale(iv)
                        return (
                          <tr key={String(iv.id)} className="border-t border-t-[#EAF0E9]">
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-[#0B3D2E] disabled:opacity-30"
                                disabled={!off}
                                checked={!!rerate[Number(iv.id)]}
                                onChange={(e) => setRerate((p) => ({ ...p, [Number(iv.id)]: e.target.checked }))}
                              />
                            </td>
                            <td className="px-3 py-2 font-bold">{String(iv.invoice_no || '—')}</td>
                            <td className="px-3 py-2 text-[#5A6B62]">{formatDate(iv.sale_date)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{formatNum(Number(iv.qty) || 0)}</td>
                            <td
                              className={cn(
                                'px-3 py-2 text-right font-bold tabular-nums',
                                off ? 'text-[#8A5300]' : 'text-[#5A6B62]'
                              )}
                            >
                              {formatINR(Number(iv.billed_rate) || 0)}
                              {!off && <span className="ml-1.5 text-[10px] font-bold uppercase">on rate</span>}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <DialogFooter className={cn(__WEB__ && '!flex !items-center !gap-3 sm:!justify-start')}>
                  <span className="text-[12.5px] font-bold text-[#5A6B62]">
                    {picked.length
                      ? `${picked.length} invoice${picked.length === 1 ? '' : 's'} will be re-rated and re-posted`
                      : 'Nothing selected — the invoices keep the rate they were billed at'}
                  </span>
                  <div className={cn(__WEB__ && 'ml-auto flex gap-2.5')}>
                    <Button variant="outline" onClick={() => setRateChange(null)} disabled={rerateBusy}>
                      {picked.length ? 'Not now' : 'Got it'}
                    </Button>
                    {picked.length > 0 && (
                      <Button
                        disabled={rerateBusy}
                        className={cn(__WEB__ && '!bg-[#0B3D2E] !font-extrabold !text-[#C7F03F] hover:!bg-[#0F4A38]')}
                        onClick={async () => {
                          setRerateBusy(true)
                          try {
                            const res = await window.api.salesBargains.rerateInvoices(
                              rateChange.id,
                              rateChange.to,
                              picked.map((iv) => Number(iv.id))
                            )
                            if (res.updated.length) {
                              toast.success(
                                `${res.updated.length} invoice${res.updated.length === 1 ? '' : 's'} brought onto ${formatINR(rateChange.to)}`
                              )
                            }
                            // A bulk action that half-worked has to say so, by
                            // name — silence would read as success.
                            for (const f of res.failed) {
                              toast.error(`${String(f.invoice_no || f.id)} — ${String(f.reason)}`)
                            }
                            setRateChange(null)
                            setRerate({})
                            await load()
                          } catch (e) {
                            toast.error(errText(e))
                          } finally {
                            setRerateBusy(false)
                          }
                        }}
                      >
                        {rerateBusy ? 'Re-rating…' : `Re-rate ${picked.length}`}
                      </Button>
                    )}
                  </div>
                </DialogFooter>
              </div>
            )
          })()}
        </DialogContent>
      </Dialog>

      {/* The bargain's own story — opened from the ⋮ on its row. */}
      {sqPick && (() => {
        const live = sortedRows.filter((r) => Math.abs(sqBal(r)) >= 0.0005)
        const picked = live.filter((r) => sqPick.has(Number(r.id)))
        const small = live.filter((r) => Math.abs(sqBal(r)) <= 1)
        return (
          <div className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-3 rounded-[10px] border border-[#0B3D2E] bg-[#0B3D2E] px-4 py-3 text-white shadow-[0_18px_40px_-12px_rgba(7,43,32,.7)]">
            <span className="text-[13px] font-extrabold">
              {picked.length} selected
              {picked.length > 0 && <span className="ml-2 font-semibold text-[#A9CDBB]">· {formatNum(round3(picked.reduce((t, r) => t + sqBal(r), 0)))} balance</span>}
            </span>
            <button type="button" onClick={() => setSqPick(new Set(small.map((r) => Number(r.id))))} className="h-8 rounded-[6px] border border-white/20 px-3 text-[12px] font-bold hover:bg-white/10" title="Tick every bargain shown whose balance is 1 or less">
              Tick small balances (≤ 1) · {small.length}
            </button>
            <button type="button" onClick={() => setSqPick(new Set(live.map((r) => Number(r.id))))} className="h-8 rounded-[6px] border border-white/20 px-3 text-[12px] font-bold hover:bg-white/10">
              All shown · {live.length}
            </button>
            <button type="button" onClick={() => setSqPick(new Set())} className="h-8 rounded-[6px] px-2 text-[12px] font-bold text-[#A9CDBB] hover:text-white">
              Clear
            </button>
            <button
              type="button"
              disabled={!picked.length}
              onClick={() => {
                setSqNote('Squared off')
                setSqDate(todayISO())
                setSqAsk(true)
              }}
              className="h-9 rounded-[6px] bg-[#C7F03F] px-4 text-[12.5px] font-extrabold text-[#0B3D2E] disabled:opacity-40"
            >
              Square {picked.length || ''} off
            </button>
          </div>
        )
      })()}
      <Dialog open={sqAsk} onOpenChange={(o) => !o && !sqBusy && setSqAsk(false)}>
        <DialogContent className="max-w-[560px]">
          {(() => {
            const picked = sortedRows.filter((r) => sqPick?.has(Number(r.id)) && Math.abs(sqBal(r)) >= 0.0005)
            return (
              <>
                <DialogHeader>
                  <DialogTitle>Square off {picked.length} bargain{picked.length === 1 ? '' : 's'}?</DialogTitle>
                </DialogHeader>
                <p className="text-[12.5px] text-[#5A6B62]">Each bargain's remaining balance is adjusted away so it settles at 0. It shows as an adjustment, and Add / remove balance qty can put it back.</p>
                <div className="max-h-[280px] overflow-y-auto rounded-[6px] border border-[#DCE7DB]">
                  <table className="w-full text-[12.5px]">
                    <thead className="sticky top-0 bg-[#EAF0E9] text-[10px] font-extrabold uppercase tracking-[.08em] text-[#33473E]">
                      <tr>
                        <th className="px-3 py-2 text-left">Bargain</th>
                        <th className="px-3 py-2 text-right">Balance</th>
                        <th className="px-3 py-2 text-right">Adjusted</th>
                      </tr>
                    </thead>
                    <tbody>
                      {picked.map((r) => (
                        <tr key={String(r.id)} className="border-t border-[#EEF3EC]">
                          <td className="px-3 py-1.5 font-bold text-[#0A1F17]">{String(r.bargain_no)}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums">{formatNum(sqBal(r))} {String(r.uom || 'MT')}</td>
                          <td className="px-3 py-1.5 text-right font-bold tabular-nums text-[#8A5300]">{sqBal(r) > 0 ? '−' : '+'}{formatNum(Math.abs(sqBal(r)))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="grid grid-cols-[1fr_170px] gap-3">
                  <label className="text-[11.5px] font-bold text-[#33473E]">
                    Note
                    <Input value={sqNote} onChange={(e) => setSqNote(e.target.value)} className="mt-1" />
                  </label>
                  <label className="text-[11.5px] font-bold text-[#33473E]">
                    Date
                    <Input type="date" value={sqDate} onChange={(e) => setSqDate(e.target.value)} className="mt-1" />
                  </label>
                </div>
                <DialogFooter>
                  <Button variant="outline" disabled={sqBusy} onClick={() => setSqAsk(false)}>Cancel</Button>
                  <Button data-ctrl-a disabled={sqBusy || !picked.length} onClick={() => void runSquare(picked)}>
                    {sqBusy ? 'Squaring…' : `Square ${picked.length} off`}
                  </Button>
                </DialogFooter>
              </>
            )
          })()}
        </DialogContent>
      </Dialog>
      <RecordHistory target={sbHist.target} onClose={sbHist.close} />
    </div>
  )
}

// ---------------- page ----------------

type SalesProps = {
  focusId?: number | null
  onFocusHandled?: () => void
  onBack?: () => void
  backLabel?: string
  /** Open a purchase on the Purchases page, in its own company (the tanker chip). */
  onOpenOrder?: (orderId: number, companyId?: number) => void
  /** Open a voucher in Accounting (the freight bill on an invoice). */
  onOpenVoucher?: (entryId: number, companyId?: number) => void
}

// The two lists of a login holding both desks — remounted on a switch, so each
// list loads as its own desk would.
export function Sales(props: SalesProps = {}): React.JSX.Element {
  const [tds, setTds] = useState(false)
  tdsView = tds
  const both = ALSO_TDS()
  return (
    <SalesPage
      key={tds ? 'tds' : 'main'}
      {...props}
      deskSwitch={
        both ? (
          <div className="mb-3 inline-flex overflow-hidden rounded-[6px] border border-[#D6E2D6] bg-white p-1">
            {(
              [
                [false, moduleScope(loadUser(), 'sales') === 'unload' ? 'Unloading desk' : 'Inter-company transfers'],
                [true, 'Customer TDS']
              ] as const
            ).map(([v, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => setTds(v)}
                className={cn('h-8 rounded-[4px] px-3.5 text-[12.5px] font-extrabold', tds === v ? 'bg-[#0B3D2E] text-white' : 'text-[#5A6B62] hover:bg-[#F4F7F3]')}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null
      }
    />
  )
}

function SalesPage({ focusId, onFocusHandled, onBack, backLabel, deskSwitch, onOpenOrder, onOpenVoucher }: SalesProps & { deskSwitch?: React.ReactNode }): React.JSX.Element {
  const isMobile = useIsMobile()
  const [needs, setNeeds] = useState<Row[]>([])
  const [needsOpen, setNeedsOpen] = useState(false)
  const [salesAdd, setSalesAdd] = useState<{ open: () => void; canAdd: boolean; formOpen: boolean } | null>(null)
  const loadNeeds = useCallback(async () => {
    // Hidden for the unloading desk, so it is not fetched either.
    if (UNLOAD_DESK() || TDS_DESK()) return
    setNeeds(await window.api.stock.needs())
  }, [])
  useEffect(() => {
    loadNeeds()
  }, [loadNeeds])
  useLiveRefresh(loadNeeds)

  const rawShort = needs.filter((n) => n.raw_short).length
  const totalProduce = needs.reduce((s, n) => s + (Number(n.shortfall) || 0), 0)
  const unloadOnly = UNLOAD_DESK()
  const tdsOnly = TDS_DESK()

  // Website, phone width, the normal Sales role — the design_handoff_erp_sales_mobile
  // build. False on the desktop app (__WEB__ is a build-time constant, compiled
  // out entirely there — see electron.vite.config.ts) and on the restricted
  // unloading desk, which keeps its own simplified view.
  if (__WEB__ && isMobile && !unloadOnly && !tdsOnly)
    return deskSwitch ? (
      <>
        {deskSwitch}
        <SalesMobile />
      </>
    ) : (
      <SalesMobile />
    )

  return (
    <>
      {deskSwitch}
      <PageHeader
        allowAllCompanies={!unloadOnly && !tdsOnly}
        title={unloadOnly ? 'Unloading desk' : 'Sales'}
        subtitle={unloadOnly ? 'FOR deliveries still out — record the quantity received' : undefined}
        hint={
          unloadOnly
            ? 'Each delivery listed here has left the factory and is not yet unloaded. Open one, enter what the transporter actually delivered on every line, and it is marked unloaded.'
            : 'Each dispatch draws down a sales bargain and reduces finished-goods stock. Short stock can be produced on the spot. Book the rate contracts under Sales Bargain.'
        }
        actions={
          salesAdd?.formOpen || unloadOnly || tdsOnly ? undefined : (
            <>
              {/* Production needs is off the website's header — the desk asked
                  for it gone from both widths there. The desktop app keeps it. */}
              {!__WEB__ && (
                <Button
                  size="sm"
                  variant={needs.length === 0 ? 'outline' : rawShort > 0 ? 'destructive' : 'default'}
                  onClick={() => setNeedsOpen(true)}
                  className={cn(needs.length > 0 && rawShort > 0 && 'animate-pulse')}
                >
                  <AlertTriangle className="h-4 w-4" />
                  Production needs
                  {needs.length > 0 && (
                    <span className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-white/25 px-1.5 text-xs font-bold">
                      {needs.length}
                    </span>
                  )}
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => salesAdd?.open()}
                disabled={!salesAdd?.canAdd}
                // The default button is near-black, same as the forest header
                // it'd sit on — no contrast. Lime is the theme's own accent
                // for the one action that matters most (see SalesMobile).
                className={cn(__WEB__ && !unloadOnly && 'bg-[#C7F03F] text-[#12280B] hover:bg-[#b3d936]')}
              >
                <Plus className="h-4 w-4" /> New sale
              </Button>
            </>
          )
        }
      />
      {/* Website runs the register full-bleed — no side gutter, so the table
          gets the whole width. The desktop app keeps its padded page. */}
      <div className={__WEB__ ? 'py-4 pl-4' : 'px-4 py-4'}>
        <SalesTab focusId={focusId} onFocusHandled={onFocusHandled} onRegister={setSalesAdd} onBack={onBack} backLabel={backLabel} onOpenOrder={onOpenOrder} onOpenVoucher={onOpenVoucher} />
      </div>

      <Dialog open={needsOpen} onOpenChange={setNeedsOpen}>
        <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600" />
              Production needs — demand vs stock
            </DialogTitle>
          </DialogHeader>

          {needs.length === 0 ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 py-10 text-center text-sm font-medium text-emerald-800">
              All committed sales are covered by current finished-goods stock. Nothing to produce.
            </div>
          ) : (
            <>
              <div className="mb-3 grid grid-cols-3 gap-3">
                <div className="rounded-lg border bg-card p-3 text-center">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Products short</div>
                  <div className="mt-0.5 text-xl font-semibold tabular-nums">{needs.length}</div>
                </div>
                <div className="rounded-lg border bg-card p-3 text-center">
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Total to produce</div>
                  <div className="mt-0.5 text-xl font-semibold tabular-nums">{formatNum(totalProduce)}</div>
                </div>
                <div className={cn('rounded-lg border p-3 text-center', rawShort > 0 ? 'border-red-200 bg-red-50' : 'border-emerald-200 bg-emerald-50')}>
                  <div className="text-[11px] uppercase tracking-wide text-muted-foreground">Raw short</div>
                  <div className={cn('mt-0.5 text-xl font-semibold tabular-nums', rawShort > 0 ? 'text-red-600' : 'text-emerald-700')}>{rawShort}</div>
                </div>
              </div>

              <div className="overflow-hidden rounded-lg border">
                <Table className="text-[13px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead className="text-right">Committed</TableHead>
                      <TableHead className="text-right">In stock</TableHead>
                      <TableHead className="text-right">To produce</TableHead>
                      <TableHead className="text-right">Raw material</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {needs.map((nd) => (
                      <TableRow key={nd.id as number}>
                        <TableCell className="font-medium">{nd.name}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatNum(nd.demand)}</TableCell>
                        <TableCell className={cn('text-right tabular-nums', Number(nd.stock) < -1e-9 ? 'text-red-600' : 'text-muted-foreground')}>
                          {formatNum(nd.stock)}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums text-amber-700">{formatNum(nd.shortfall)}</TableCell>
                        <TableCell className="text-right">
                          <Badge variant={nd.raw_short ? 'destructive' : 'warning'}>
                            {nd.raw_short ? 'Raw short — buy raw' : 'Raw available'}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                Committed = pending dispatches + remaining sales-bargain quantity. To produce = committed − stock. &ldquo;Raw
                short&rdquo; means even producing the shortfall, some formula input is below stock — buy raw first.
              </p>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setNeedsOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function SalesBargains({ onOpenSale, onOpenVoucher }: { onOpenSale?: (id: number, companyId?: number) => void; onOpenVoucher?: (entryId: number, companyId?: number) => void } = {}): React.JSX.Element {
  // ONE HEADER ON A PHONE, not two.
  //
  // The page header and the phone layout's own forest bar were both rendering:
  // the title "Sales Bargain" twice, the company picker twice, one above the
  // other. Every other mobile page returns its phone layout INSTEAD of the
  // desktop one (see Bargains), and this is the same rule — the page header and
  // the desktop padding both belong to the desktop reading.
  const isMobile = useIsMobile()
  const mobile = __WEB__ && isMobile
  return (
    <>
      {!mobile && (
        <PageHeader title="Sales Bargain" subtitle="Rate contracts with customers — drawn down as sales are dispatched" hint="Each sales bargain locks a rate and quantity with a customer; dispatches under Sales draw it down. The bargain number is FGCODE/DD-MM/CUSTOMER/SERIAL, resetting monthly." />
      )}
      <div className={cn(!mobile && 'px-4 py-4')}>
        <SalesBargainsTab onOpenSale={onOpenSale} onOpenVoucher={onOpenVoucher} />
      </div>
    </>
  )
}

