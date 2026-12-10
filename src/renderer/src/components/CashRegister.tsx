import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, CheckCircle2, ChevronRight, FileSpreadsheet, Landmark, Link2, Pencil, Plus, Scale, Search, Split, Trash2, Wallet, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DatePicker } from '@/components/ui/date-picker'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SplitPartTools, splitBox } from '@/components/SplitPartTools'
import { colFilter, useColFilterStore } from '@/lib/colFilters'
import { formatDate, formatINR, todayISO } from '@/lib/format'
import { exportRowsToExcel, NUM_MONEY } from '@/lib/excel'
import { cn } from '@/lib/utils'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0)
const r2 = (v: number): number => Math.round(v * 100) / 100
const BRANCHES = ['LUDHIANA', 'GHAZIABAD', 'OTHERS', 'BOTH']
const cap = 'text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]'
const vchCode = (v: Row): string => `${String(v.vch_type || '').replace(/\b\w/g, (m) => m.toUpperCase())} ${String(v.vch_no || '')}`.trim()
const plusDays = (iso: string, d: number): string => {
  const t = new Date(`${iso}T00:00:00`)
  t.setDate(t.getDate() + d)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}

const iso = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
// The quick periods on the toolbar.
const QUICK: { k: string; label: string; range: () => [string, string] }[] = [
  { k: 'today', label: 'Today', range: () => [todayISO(), todayISO()] },
  {
    k: 'month',
    label: 'This month',
    range: () => {
      const d = new Date()
      return [iso(new Date(d.getFullYear(), d.getMonth(), 1)), iso(new Date(d.getFullYear(), d.getMonth() + 1, 0))]
    }
  },
  {
    k: 'last',
    label: 'Last month',
    range: () => {
      const d = new Date()
      return [iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), iso(new Date(d.getFullYear(), d.getMonth(), 0))]
    }
  },
  {
    k: 'fy',
    label: 'This FY',
    range: () => {
      const d = new Date()
      const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1
      return [`${y}-04-01`, `${y + 1}-03-31`]
    }
  }
]

interface SplitRow {
  key?: string
  name: string
  amount: string
  branch?: string
  color?: string
  remark?: string
}
interface Form {
  id?: number
  entry_date: string
  party: string
  party_name: string
  side: 'dr' | 'cr'
  amount: string
  narration: string
  splits: SplitRow[]
  // A cash-out paid against one party's part of a receipt: "<cash id>|<part key>", or ''.
  against: string
}
const blankForm = (): Form => ({ entry_date: todayISO(), party: '', party_name: '', side: 'cr', amount: '', narration: '', splits: [], against: '' })

// THE CASH REGISTER. A hand-kept cash book: date, party, Dr (cash in) or Cr
// (cash out), amount — each entry broken into parts if wanted, and linked to
// the vouchers that book it. A funnel and a sort on every column; the running
// balance always runs in date order over the whole period.
export function CashRegister({
  companyId,
  companyName,
  period,
  rights,
  partyNames,
  onOpen
}: {
  companyId?: number
  companyName: string
  period: { from?: string; to?: string }
  rights: { create: boolean; edit: boolean; delete: boolean }
  partyNames: string[]
  onOpen: (v: Row) => void
}): React.JSX.Element {
  const [from, setFrom] = useState(period.from || '')
  const [to, setTo] = useState(period.to || '')
  const [data, setData] = useState<{ opening: number; rows: Row[] } | null>(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Set<number>>(() => new Set())
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const [linkFor, setLinkFor] = useState<Row | null>(null)
  // A TOKEN paid right on the receipt's part tile: which part, its date and amount.
  const [pay, setPay] = useState<{ at: string; date: string; amount: string } | null>(null)
  // THE PAYMENTS WINDOW of one receipt: received on one side, paid out of it on the other.
  const [payFor, setPayFor] = useState<number | null>(null)
  // All, or only cash in (Dr) / cash out (Cr).
  const [side, setSide] = useState<'all' | 'dr' | 'cr'>('all')
  // GROUPED: each cash receipt with the payments (tokens) made out of it right
  // under it — one payment or many. Off = plain date order.
  const [grouped, setGrouped] = useState(() => localStorage.getItem('cashreg.grouped') !== '0')
  useEffect(() => localStorage.setItem('cashreg.grouped', grouped ? '1' : '0'), [grouped])
  // WHERE FROM · WHERE TO: cash in and cash out added up by party / area.
  const [whereOpen, setWhereOpen] = useState(false)
  const colF = useColFilterStore()

  const load = useCallback(async () => {
    try {
      setData(await window.api.cashRegister.list({ companyId, from: from || undefined, to: to || undefined }))
    } catch (e) {
      toast.error((e as Error).message)
    }
  }, [companyId, from, to])
  useEffect(() => {
    void load()
  }, [load])

  // Balance after each entry, in date order over the whole period.
  const rows = useMemo(() => data?.rows || [], [data])
  const balAfter = useMemo(() => {
    const m = new Map<number, number>()
    let b = n(data?.opening)
    for (const r of rows) {
      b = r2(b + (r.side === 'dr' ? n(r.amount) : -n(r.amount)))
      m.set(n(r.id), b)
    }
    return m
  }, [rows, data])
  const searched = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return rows
    return rows.filter((r) =>
      [r.party, r.party_name, r.narration, formatINR(n(r.amount)), String(r.amount), ...(r.splits as Row[]).map((p) => p.name), ...(r.links as Row[]).map(vchCode)].some((f) =>
        String(f || '').toLowerCase().includes(s)
      )
    )
  }, [rows, q])
  const sided = useMemo(() => (side === 'all' ? searched : searched.filter((r) => r.side === side)), [searched, side])
  const cf = colFilter(colF, 'cashreg', sided, [
    { key: 'date', get: (r) => formatDate(String(r.entry_date)), sort: 'num' },
    { key: 'party', get: (r) => r.party },
    { key: 'pname', get: (r) => r.party_name || '' },
    { key: 'narration', get: (r) => r.narration || '' },
    { key: 'dr', get: (r) => (r.side === 'dr' ? formatINR(n(r.amount)) : ''), sort: 'num' },
    { key: 'cr', get: (r) => (r.side === 'cr' ? formatINR(n(r.amount)) : ''), sort: 'num' },
    { key: 'split', get: (r) => ((r.splits as Row[]).length ? 'Split' : 'Not split') },
    { key: 'links', get: (r) => ((r.links as Row[]).length ? (r.links as Row[]).map(vchCode) : 'Not linked') },
    { key: 'bal', get: (r) => formatINR(Math.abs(balAfter.get(n(r.id)) || 0)), sort: 'num' }
  ])
  const shown = cf.rows
  // What is left of its receipt after each payment made out of it, in date order over every row.
  const leftAfter = useMemo(() => {
    const m = new Map<number, number>()
    const left = new Map<number, number>()
    for (const r of rows) if (r.side === 'dr') left.set(n(r.id), n(r.amount))
    for (const r of rows) {
      const p = n(r.against_cash_id)
      if (r.side !== 'cr' || !left.has(p)) continue
      left.set(p, r2(left.get(p)! - n(r.amount)))
      m.set(n(r.id), left.get(p)!)
    }
    return m
  }, [rows])
  // The rows as drawn: grouped puts each payment under its receipt when that receipt is shown too.
  // Receipts whose payments are opened out; the rest show folded (one row each).
  const [unfolded, setUnfolded] = useState<Set<number>>(new Set())
  const kidCount = useMemo(() => {
    const ids = new Set(shown.map((r) => n(r.id)))
    const m = new Map<number, number>()
    for (const r of shown) if (r.side === 'cr' && ids.has(n(r.against_cash_id))) m.set(n(r.against_cash_id), (m.get(n(r.against_cash_id)) || 0) + 1)
    return m
  }, [shown])
  const toggleFold = (id: number): void =>
    setUnfolded((p) => {
      const s = new Set(p)
      if (s.has(id)) s.delete(id)
      else s.add(id)
      return s
    })
  const allOpen = kidCount.size > 0 && [...kidCount.keys()].every((k) => unfolded.has(k))
  const view = useMemo((): { r: Row; child: boolean }[] => {
    if (!grouped) return shown.map((r) => ({ r, child: false }))
    const ids = new Set(shown.map((r) => n(r.id)))
    const isKid = (r: Row): boolean => r.side === 'cr' && ids.has(n(r.against_cash_id))
    const kids = new Map<number, Row[]>()
    for (const r of shown) if (isKid(r)) kids.set(n(r.against_cash_id), [...(kids.get(n(r.against_cash_id)) || []), r])
    const out: { r: Row; child: boolean }[] = []
    for (const r of shown) {
      if (isKid(r)) continue
      out.push({ r, child: false })
      if (unfolded.has(n(r.id))) for (const k of kids.get(n(r.id)) || []) out.push({ r: k, child: true })
    }
    return out
  }, [shown, grouped, unfolded])
  const tIn = shown.reduce((t, r) => t + (r.side === 'dr' ? n(r.amount) : 0), 0)
  const tOut = shown.reduce((t, r) => t + (r.side === 'cr' ? n(r.amount) : 0), 0)
  const opening = n(data?.opening)
  const closing = r2(opening + rows.reduce((t, r) => t + (r.side === 'dr' ? n(r.amount) : -n(r.amount)), 0))
  const narrowed = shown.length !== rows.length
  // By party / area: a split entry counts by its parts (each part's name and unit),
  // the rest of it and an unsplit entry by its party (or ledger).
  const where = useMemo(() => {
    const add = (m: Map<string, Row>, name: string, unit: string, amt: number): void => {
      if (Math.abs(amt) < 0.005) return
      const k = `${name.toLowerCase()}|${unit}`
      const x = m.get(k) || { name, unit, amount: 0, count: 0 }
      x.amount = r2(x.amount + amt)
      x.count += 1
      m.set(k, x)
    }
    const inM = new Map<string, Row>()
    const outM = new Map<string, Row>()
    for (const r of shown) {
      const m = r.side === 'dr' ? inM : outM
      const own = String(r.party_name || r.party || '—').trim() || '—'
      const parts = r.splits as Row[]
      for (const p of parts) add(m, String(p.name || own).trim() || own, String(p.branch || ''), n(p.amount))
      add(m, own, '', r2(n(r.amount) - parts.reduce((t, p) => t + n(p.amount), 0)))
    }
    const sorted = (m: Map<string, Row>): Row[] => [...m.values()].sort((a, b) => b.amount - a.amount)
    return { inn: sorted(inM), out: sorted(outM) }
  }, [shown])
  const drcr = (v: number): string => (Math.abs(v) < 0.005 ? 'Nil' : `${formatINR(Math.abs(v))} ${v > 0 ? 'Dr' : 'Cr'}`)
  const countIn = searched.filter((r) => r.side === 'dr').length
  const countOut = searched.length - countIn
  const quickOn = QUICK.find((x) => {
    const [a, b] = x.range()
    return a === from && b === to
  })?.k

  // EXCEL: the entries as shown (search, Dr/Cr and column filters applied),
  // each followed by its split parts, which fold under it in Excel.
  const exportExcel = async (): Promise<void> => {
    if (!shown.length) {
      toast.error('Nothing to export — no entry is shown.')
      return
    }
    const out: Row[] = []
    for (const r of shown) {
      out.push({ ...r, _head: true })
      const parts = r.splits as Row[]
      for (const p of parts) out.push({ _part: true, party: `   ${p.name}`, part_amt: n(p.amount), branch: p.branch || '', narration: p.remark || '' })
      const left = r2(n(r.amount) - parts.reduce((t, p) => t + n(p.amount), 0))
      if (parts.length && left > 0.004) out.push({ _part: true, party: '   Not split', part_amt: left })
    }
    const name = companyName.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()
    try {
      await exportRowsToExcel({
        filename: `cash-register-${name}-${from || 'start'}-to-${to || 'end'}`,
        sheetName: 'Cash register',
        title: `Cash Register — ${companyName}`,
        subtitle: `${from ? formatDate(from) : 'start'} to ${to ? formatDate(to) : 'end'} · ${shown.length} entries · opening ${drcr(opening)} · closing ${drcr(closing)}${narrowed ? ' · filtered' : ''}`,
        columns: [
          { header: 'Date', key: 'date', width: 12, value: (r) => (r._head ? formatDate(String(r.entry_date)) : '') },
          { header: 'Ledger / part', key: 'party', width: 30, value: (r) => r.party },
          { header: 'Party', key: 'pname', width: 24, value: (r) => (r._head ? r.party_name || '' : '') },
          { header: 'Narration / remark', key: 'narration', width: 34, value: (r) => r.narration || '' },
          { header: 'Dr (cash in)', key: 'dr', width: 15, align: 'right', numFmt: NUM_MONEY, total: 'sum', value: (r) => (r._head && r.side === 'dr' ? n(r.amount) : '') },
          { header: 'Cr (cash out)', key: 'cr', width: 15, align: 'right', numFmt: NUM_MONEY, total: 'sum', value: (r) => (r._head && r.side === 'cr' ? n(r.amount) : '') },
          { header: 'Balance', key: 'bal', width: 18, align: 'right', value: (r) => (r._head ? drcr(balAfter.get(n(r.id)) || 0) : '') },
          { header: 'Split part ₹', key: 'part_amt', width: 14, align: 'right', numFmt: NUM_MONEY, value: (r) => (r._part ? r.part_amt : '') },
          { header: 'Unit', key: 'branch', width: 12, value: (r) => r.branch || '' },
          { header: 'Linked vouchers', key: 'links', width: 30, value: (r) => (r._head ? (r.links as Row[]).map((v) => `${vchCode(v)} (${formatDate(String(v.entry_date))})`).join(', ') : '') }
        ],
        rows: out,
        isGroup: (r) => !!r._head,
        outlineDetail: true,
        totalLabel: 'Total'
      })
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  const edit = (r: Row): void =>
    setForm({
      id: n(r.id),
      entry_date: String(r.entry_date),
      party: String(r.party || ''),
      party_name: String(r.party_name || ''),
      side: r.side === 'dr' ? 'dr' : 'cr',
      amount: String(r.amount),
      narration: String(r.narration || ''),
      splits: (r.splits as Row[]).map((p) => ({ key: p.key, name: String(p.name || ''), amount: String(p.amount ?? ''), branch: p.branch, color: p.color, remark: p.remark })),
      against: r.against_cash_id ? `${String(r.against_cash_id)}|${String(r.against_part || '')}` : ''
    })
  const remove = async (r: Row): Promise<void> => {
    if (!window.confirm(`Delete the cash entry of ${formatINR(n(r.amount))} for ${r.party || r.party_name} on ${formatDate(String(r.entry_date))}? Its voucher links go with it.`)) return
    try {
      await window.api.cashRegister.remove(n(r.id))
      toast.success('Cash entry deleted')
      void load()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const unlink = async (r: Row, v: Row): Promise<void> => {
    try {
      await window.api.cashRegister.unlink(n(r.id), n(v.id))
      void load()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  // Pay a token from the part's tile: a cash-out against that part, for that party.
  const payToken = async (r: Row, p: Row): Promise<void> => {
    if (!pay || !n(pay.amount)) return void toast.error('Enter the token amount.')
    setBusy(true)
    try {
      await window.api.cashRegister.create({
        company_id: companyId,
        entry_date: pay.date,
        party: '',
        party_name: String(p.name || ''),
        side: 'cr',
        amount: n(pay.amount),
        narration: '',
        splits: [],
        against_cash_id: n(r.id),
        against_part: String(p.key)
      })
      toast.success(`Token of ${formatINR(n(pay.amount))} paid to ${String(p.name)}`)
      setPay(null)
      void load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const save = async (): Promise<void> => {
    if (!form) return
    const values = {
      company_id: companyId,
      entry_date: form.entry_date,
      party: form.party,
      party_name: form.party_name,
      side: form.side,
      amount: n(form.amount),
      narration: form.narration,
      splits: form.splits.map((p) => ({ ...p, amount: n(p.amount) })),
      against_cash_id: form.side === 'cr' && form.against ? Number(form.against.split('|')[0]) : null,
      against_part: form.side === 'cr' && form.against ? form.against.split('|').slice(1).join('|') : null
    }
    setBusy(true)
    try {
      if (form.id) await window.api.cashRegister.update(form.id, values)
      else await window.api.cashRegister.create(values)
      toast.success(form.id ? 'Cash entry saved' : 'Cash entry added')
      setForm(null)
      void load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const GRID = '28px 100px minmax(180px,1.4fr) minmax(140px,1fr) 136px 132px 70px minmax(96px,.6fr) 170px 112px'
  const tab = (on: boolean): string =>
    cn('flex h-8 items-center gap-1.5 rounded-[6px] px-3 text-[12px] font-extrabold transition-colors', on ? 'bg-[#0B3D2E] text-white shadow-sm' : 'text-[#33473E] hover:bg-[#EEF4EC]')
  const pill = (on: boolean): string => cn('rounded-[5px] px-1.5 text-[10.5px] font-extrabold tabular-nums', on ? 'bg-white/15 text-[#C7F03F]' : 'bg-[#EEF3EC] text-[#5A6B62]')
  return (
    // A light paper panel the height of the screen — the register reads on it
    // the way the other registers do, not floating on the dark backdrop.
    <div className="m-3 flex min-h-[calc(100dvh-150px)] flex-col gap-3 rounded-[14px] bg-[#F3F6F1] p-4 shadow-[inset_0_0_0_1px_#E1EAE0]">
      {/* HEAD: the name and the two actions, then the toolbar. */}
      <div className="rounded-[12px] border border-[#DCE6DC] bg-white shadow-[0_1px_2px_rgba(10,31,23,.04)]">
        <div className="flex flex-wrap items-center gap-3 px-5 py-4">
          <span className="flex h-11 w-11 items-center justify-center rounded-[10px] bg-gradient-to-br from-[#0B3D2E] to-[#12553F] text-[#C7F03F] shadow-[0_6px_14px_-6px_rgba(11,61,46,.6)]">
            <Wallet className="h-5 w-5" />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-[17px] font-extrabold tracking-[-0.01em] text-[#0A1F17]">Cash Register</span>
            <span className="text-[11.5px] font-semibold text-[#5A6B62]">
              {companyName} <span className="text-[#B7CDBF]">·</span> cash kept by hand, split into parts and linked to its vouchers <span className="text-[#B7CDBF]">·</span> posts nothing to the books
            </span>
          </div>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => setWhereOpen((w) => !w)}
            title="Where the cash came from and where it went, added up by party / area"
            className={cn(
              'flex h-9 items-center gap-1.5 rounded-[8px] border px-3.5 text-[12.5px] font-extrabold',
              whereOpen ? 'border-[#0B3D2E] bg-[#0B3D2E] text-white' : 'border-[#DCE6DC] bg-white text-[#0A1F17] hover:border-[#9FC2AC]'
            )}
          >
            <ArrowLeftRight className="h-4 w-4" /> Where from · Where to
          </button>
          <button
            type="button"
            onClick={() => void exportExcel()}
            title="Download the entries shown, with their split parts, as an Excel sheet"
            className="flex h-9 items-center gap-1.5 rounded-[8px] border border-[#BFDCC9] bg-[#F1F9F3] px-3.5 text-[12.5px] font-extrabold text-[#0B6B45] hover:bg-[#E3F3E8]"
          >
            <FileSpreadsheet className="h-4 w-4" /> Excel
          </button>
          {rights.create && (
            <button
              type="button"
              onClick={() => setForm(blankForm())}
              className="flex h-9 items-center gap-1.5 rounded-[8px] bg-[#C7F03F] px-4 text-[12.5px] font-extrabold text-[#0A1F17] shadow-[0_6px_14px_-8px_rgba(120,160,20,.9)] hover:bg-[#B9E22F]"
            >
              <Plus className="h-4 w-4" /> New cash entry
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-[#EEF3EE] bg-[#FBFDFA] px-5 py-2.5">
          {/* Dr / Cr */}
          <div className="flex items-center gap-0.5 rounded-[8px] border border-[#DCE6DC] bg-white p-0.5">
            <button type="button" onClick={() => setSide('all')} className={tab(side === 'all')}>
              All <span className={pill(side === 'all')}>{searched.length}</span>
            </button>
            <button type="button" onClick={() => setSide('dr')} className={tab(side === 'dr')}>
              <ArrowDownLeft className="h-3.5 w-3.5" /> Cash in <span className={pill(side === 'dr')}>{countIn}</span>
            </button>
            <button type="button" onClick={() => setSide('cr')} className={tab(side === 'cr')}>
              <ArrowUpRight className="h-3.5 w-3.5" /> Cash out <span className={pill(side === 'cr')}>{countOut}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => setGrouped((g) => !g)}
            title={grouped ? 'Payments are shown under the receipt they were paid out of — click for plain date order' : 'Show each payment under the receipt it was paid out of'}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-[8px] border px-2.5 text-[11.5px] font-bold',
              grouped ? 'border-[#0B6B45] bg-[#E9F5EE] text-[#0B6B45]' : 'border-[#DCE6DC] bg-white text-[#33473E] hover:border-[#9FC2AC]'
            )}
          >
            <Split className="h-3.5 w-3.5" /> {grouped ? 'Grouped by receipt' : 'Date order'}
          </button>
          {grouped && kidCount.size > 0 && (
            <button
              type="button"
              onClick={() => setUnfolded(allOpen ? new Set() : new Set(kidCount.keys()))}
              className="flex h-8 items-center gap-1 rounded-[8px] border border-[#DCE6DC] bg-white px-2.5 text-[11.5px] font-bold text-[#33473E] hover:border-[#9FC2AC]"
            >
              <ChevronRight className="h-3.5 w-3.5 transition-transform" style={{ transform: allOpen ? 'rotate(90deg)' : undefined }} />
              {allOpen ? 'Collapse all' : 'Expand all'}
            </button>
          )}
          {/* The period */}
          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK.map((x) => (
              <button
                key={x.k}
                type="button"
                onClick={() => {
                  const [a, b] = x.range()
                  setFrom(a)
                  setTo(b)
                }}
                className={cn('h-8 rounded-[6px] border px-2.5 text-[11.5px] font-bold', quickOn === x.k ? 'border-[#0B6B45] bg-[#E9F5EE] text-[#0B6B45]' : 'border-[#DCE6DC] bg-white text-[#33473E] hover:border-[#9FC2AC]')}
              >
                {x.label}
              </button>
            ))}
            <span className="mx-1 h-5 w-px bg-[#DCE6DC]" />
            {/* One From → To pill instead of two loose boxes. */}
            <div className="flex h-8 items-center rounded-[8px] border border-[#DCE6DC] bg-white p-0.5 focus-within:border-[#0B6B45]">
              <DatePicker value={from} onChange={(v) => setFrom(v || '')} className="h-7 w-[124px] rounded-[6px] border-0 bg-transparent px-2 text-[12px] font-bold tabular-nums text-[#0A1F17] shadow-none hover:bg-[#EEF5EE] [&>svg]:mr-1.5 [&>svg]:text-[#0B6B45] [&>svg]:opacity-100" />
              <ArrowRight className="mx-0.5 h-3.5 w-3.5 flex-none text-[#9AAAA0]" />
              <DatePicker value={to} onChange={(v) => setTo(v || '')} className="h-7 w-[124px] rounded-[6px] border-0 bg-transparent px-2 text-[12px] font-bold tabular-nums text-[#0A1F17] shadow-none hover:bg-[#EEF5EE] [&>svg]:mr-1.5 [&>svg]:text-[#0B6B45] [&>svg]:opacity-100" />
            </div>
          </div>
          <span className="flex-1" />
          <label className="flex h-8 w-[280px] items-center gap-2 rounded-[6px] border border-[#DCE6DC] bg-white px-2.5 focus-within:border-[#0B6B45]">
            <Search className="h-3.5 w-3.5 text-[#8FA79B]" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ledger, narration, amount, part, voucher…" className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" />
            {q && (
              <button type="button" onClick={() => setQ('')} aria-label="Clear search">
                <X className="h-3.5 w-3.5 text-[#8FA79B]" />
              </button>
            )}
          </label>
        </div>
      </div>

      {/* THE POSITION: brought forward, in, out, where it stands. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { k: 'Opening balance', sub: from ? `as on ${formatDate(from)}` : 'before the period', v: drcr(opening), icon: Landmark, ring: 'border-[#DCE6DC] bg-white', ic: 'bg-[#EEF3EC] text-[#33473E]', tone: 'text-[#0A1F17]' },
          { k: narrowed ? 'Cash in · shown' : 'Cash in · Dr', sub: `${shown.filter((r) => r.side === 'dr').length} entries`, v: formatINR(tIn), icon: ArrowDownLeft, ring: 'border-[#CFE8D7] bg-[#F5FBF6]', ic: 'bg-[#DDF1E4] text-[#0B6B45]', tone: 'text-[#0B6B45]' },
          { k: narrowed ? 'Cash out · shown' : 'Cash out · Cr', sub: `${shown.filter((r) => r.side === 'cr').length} entries`, v: formatINR(tOut), icon: ArrowUpRight, ring: 'border-[#F2D5D1] bg-[#FDF7F6]', ic: 'bg-[#FBE3E0] text-[#B3261E]', tone: 'text-[#B3261E]' },
          { k: 'Closing balance', sub: to ? `as on ${formatDate(to)}` : 'to date', v: drcr(closing), icon: Scale, ring: 'border-[#0B3D2E] bg-gradient-to-br from-[#0B3D2E] to-[#145A43]', ic: 'bg-white/10 text-[#C7F03F]', tone: 'text-[#C7F03F]' }
        ].map((x) => (
          <div key={x.k} className={cn('flex items-center gap-3 rounded-[12px] border px-4 py-3.5', x.ring)}>
            <span className={cn('flex h-10 w-10 flex-none items-center justify-center rounded-[10px]', x.ic)}>
              <x.icon className="h-[18px] w-[18px]" />
            </span>
            <div className="min-w-0">
              <div className={cn(cap, x.k.startsWith('Closing') && '!text-[#9FC2AC]')}>{x.k}</div>
              <div className={cn('whitespace-nowrap text-[clamp(15px,1.35vw,20px)] font-extrabold tabular-nums tracking-[-0.02em]', x.tone)} title={x.v}>
                {x.v}
              </div>
              <div className={cn('text-[10.5px] font-semibold', x.k.startsWith('Closing') ? 'text-[#9FC2AC]' : 'text-[#7A8C82]')}>{x.sub}</div>
            </div>
          </div>
        ))}
      </div>

      {/* WHERE FROM · WHERE TO: cash in and cash out by party / area, for the entries shown. */}
      {whereOpen && (
        <div className="grid shrink-0 gap-3 lg:grid-cols-2">
          {[
            { title: 'Where from — cash received', list: where.inn, total: tIn, tone: 'text-[#0B6B45]', bar: 'bg-[#0B6B45]', ring: 'border-[#CFE8D7]', head: 'bg-[#F5FBF6]', icon: ArrowDownLeft },
            { title: 'Where to — cash spent', list: where.out, total: tOut, tone: 'text-[#B3261E]', bar: 'bg-[#B3261E]', ring: 'border-[#F2D5D1]', head: 'bg-[#FDF7F6]', icon: ArrowUpRight }
          ].map((b) => (
            <div key={b.title} className={cn('rounded-[12px] border bg-white', b.ring)}>
              <div className={cn('flex items-center gap-2 rounded-t-[12px] border-b px-4 py-2.5', b.ring, b.head)}>
                <b.icon className={cn('h-4 w-4', b.tone)} />
                <span className="text-[12.5px] font-extrabold text-[#0A1F17]">{b.title}</span>
                <span className="text-[11px] font-semibold text-[#7A8C82]">
                  {b.list.length} part{b.list.length === 1 ? 'y' : 'ies'}
                </span>
                <span className={cn('ml-auto text-[14px] font-extrabold tabular-nums', b.tone)}>{formatINR(b.total)}</span>
              </div>
              {b.list.length === 0 ? (
                <div className="px-4 py-5 text-center text-[12px] font-semibold text-[#7A8C82]">Nothing in the entries shown.</div>
              ) : (
                <div className="max-h-[280px] overflow-y-auto">
                  {b.list.map((x) => {
                    const pct = b.total ? (x.amount / b.total) * 100 : 0
                    return (
                      <button
                        key={`${x.name}|${x.unit}`}
                        type="button"
                        onClick={() => setQ(String(x.name))}
                        title={`Show the entries of ${x.name}`}
                        className="flex w-full items-center gap-3 border-b border-[#F2F5F2] px-4 py-2 text-left last:border-0 hover:bg-[#F7FAF6]"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-extrabold text-[#0A1F17]">{x.name}</span>
                            {x.unit && <span className="rounded-[2px] bg-[#EEF3EC] px-1 text-[9px] font-extrabold tracking-[.04em] text-[#5A6B62]">{x.unit}</span>}
                            <span className="text-[10.5px] font-semibold text-[#9AAAA0]">
                              {x.count} entr{x.count === 1 ? 'y' : 'ies'}
                            </span>
                          </span>
                          <span className="mt-1 block h-1 overflow-hidden rounded-full bg-[#EEF3EE]">
                            <span className={cn('block h-full rounded-full', b.bar)} style={{ width: `${Math.max(1, Math.min(100, pct))}%` }} />
                          </span>
                        </span>
                        <span className="w-[42px] text-right text-[11px] font-bold tabular-nums text-[#7A8C82]">{pct.toFixed(0)}%</span>
                        <span className={cn('w-[130px] text-right text-[13px] font-extrabold tabular-nums', b.tone)}>{formatINR(x.amount)}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* THE REGISTER — takes the rest of the panel; the head stays put while it scrolls. */}
      <div className="flex min-h-[320px] flex-1 flex-col overflow-auto rounded-[12px] border border-[#DCE6DC] bg-white">
        <div className="flex flex-1 flex-col" style={{ minWidth: 1160 }}>
          <div className="min-w-max sticky top-0 z-10 grid items-center bg-[#0B3D2E] text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#DCEFE4]" style={{ gridTemplateColumns: GRID, minHeight: 42 }}>
            <span />
            <span className="px-2">{cf.head('date', 'Date', { onDark: true })}</span>
            <span className="flex items-center gap-3 px-2">
              {cf.head('party', 'Ledger', { onDark: true })}
              {cf.head('pname', 'Party', { onDark: true })}
            </span>
            <span className="px-2">{cf.head('narration', 'Narration', { onDark: true })}</span>
            <span className="px-2 text-right">{cf.head('dr', 'Dr · in', { onDark: true, align: 'end' })}</span>
            <span className="px-2 text-right">{cf.head('cr', 'Cr · out', { onDark: true, align: 'end' })}</span>
            <span className="px-2">{cf.head('split', 'Split', { onDark: true })}</span>
            <span className="px-2">{cf.head('links', 'Vouchers', { onDark: true })}</span>
            <span className="px-2 text-right">{cf.head('bal', 'Balance', { onDark: true, align: 'end' })}</span>
            {/* Pinned right, so Edit / Delete show however narrow the window. */}
            <span className="sticky right-0 self-stretch bg-[#0B3D2E]" />
          </div>
          {!data && <div className="py-10 text-center text-[12.5px] font-semibold text-[#5A6B62]">Loading…</div>}
          {data && !rows.length && (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#EEF5EE] text-[#7FA88E]">
                <Wallet className="h-7 w-7" />
              </span>
              <span className="mt-1 text-[14px] font-extrabold text-[#0A1F17]">No cash entry in this period</span>
              <span className="max-w-[420px] text-[12px] text-[#5A6B62]">Record cash received or paid by hand, break it into parts, and link it to the voucher that books it.</span>
              {rights.create && (
                <button
                  type="button"
                  onClick={() => setForm(blankForm())}
                  className="mt-2 flex h-9 items-center gap-1.5 rounded-[8px] bg-[#0B3D2E] px-4 text-[12.5px] font-extrabold text-white hover:bg-[#12553F]"
                >
                  <Plus className="h-4 w-4" /> Add the first entry
                </button>
              )}
            </div>
          )}
          {data && rows.length > 0 && !shown.length && <div className="py-10 text-center text-[12.5px] font-semibold text-[#5A6B62]">No entry matches the search, the Dr / Cr choice or the column filters.</div>}
          {view.map(({ r, child }, i) => {
            const id = n(r.id)
            const parts = r.splits as Row[]
            const links = r.links as Row[]
            const isOpen = open.has(id)
            const splitTot = r2(parts.reduce((t, p) => t + n(p.amount), 0))
            const left = r2(n(r.amount) - splitTot)
            const bal = balAfter.get(id) || 0
            return (
              <Fragment key={id}>
                <div
                  className={cn(
                    'group grid min-w-max items-center border-b border-[#EEF3EE] bg-white text-[12.5px] hover:bg-[#F7FBF4]',
                    !grouped && i % 2 && 'bg-[#FCFDFB]',
                    child && '!bg-[#FBF8F7] shadow-[inset_3px_0_0_#E8B4AE]',
                    grouped && !child && r.side === 'dr' && 'shadow-[inset_3px_0_0_#0B6B45]',
                    isOpen && '!bg-[#F3FBE2]'
                  )}
                  style={{ gridTemplateColumns: GRID, minHeight: 44 }}
                >
                  <button
                    type="button"
                    disabled={!parts.length}
                    onClick={() =>
                      setOpen((p) => {
                        const s = new Set(p)
                        if (s.has(id)) s.delete(id)
                        else s.add(id)
                        return s
                      })
                    }
                    aria-label={isOpen ? 'Fold the split' : 'Open the split'}
                    className="flex h-full items-center justify-center text-[#5A6B62] disabled:opacity-0"
                  >
                    <ChevronRight className="h-3.5 w-3.5 transition-transform" style={{ transform: isOpen ? 'rotate(90deg)' : undefined }} />
                  </button>
                  <span className="px-2 font-bold tabular-nums text-[#0A1F17]">{formatDate(String(r.entry_date))}</span>
                  <span className={cn('flex min-w-0 items-center gap-2 px-2', child && 'pl-6')}>
                    {child && <span className="-ml-3 h-4 w-3 flex-none rounded-bl-[4px] border-b-2 border-l-2 border-[#E8B4AE]" />}
                    <span className={cn('flex h-5 w-5 flex-none items-center justify-center rounded-full', r.side === 'dr' ? 'bg-[#E6F5EC] text-[#0B6B45]' : 'bg-[#FDECEA] text-[#B3261E]')}>
                      {r.side === 'dr' ? <ArrowDownLeft className="h-3 w-3" /> : <ArrowUpRight className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0">
                      {/* No ledger: the party typed by hand leads the row. */}
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-extrabold text-[#0A1F17]" title={String(r.party || r.party_name || '')}>
                          {r.party || r.party_name}
                        </span>
                        {grouped && !child && kidCount.has(id) && (
                          <button
                            type="button"
                            onClick={() => toggleFold(id)}
                            title={unfolded.has(id) ? 'Fold the payments made out of this receipt' : 'Show the payments made out of this receipt'}
                            className={cn(
                              'flex h-5 flex-none items-center gap-0.5 rounded-full border pl-1 pr-1.5 text-[10px] font-extrabold',
                              unfolded.has(id) ? 'border-[#0B6B45] bg-[#0B6B45] text-white' : 'border-[#BFDCC9] bg-[#EEF7F0] text-[#0B6B45] hover:bg-[#E0F0E5]'
                            )}
                          >
                            <ChevronRight className="h-3 w-3 transition-transform" style={{ transform: unfolded.has(id) ? 'rotate(90deg)' : undefined }} />
                            {kidCount.get(id)} payment{kidCount.get(id) === 1 ? '' : 's'}
                          </button>
                        )}
                      </span>
                      {!!r.party && !!r.party_name && (
                        <span className="block truncate text-[11px] font-semibold text-[#5A6B62]" title={`Party: ${String(r.party_name)}`}>
                          {String(r.party_name)}
                        </span>
                      )}
                      {!!r.against && !child && (
                        <span
                          className="mt-0.5 inline-block max-w-full truncate rounded-[3px] border border-[#C6DAF0] bg-[#F4F8FD] px-1.5 text-[10px] font-bold text-[#1B4E82]"
                          title={`Paid ${r.against.part ? `against ${String(r.against.part)}'s part of` : 'out of'} the cash received on ${formatDate(String(r.against.entry_date))} from ${String(r.against.from || '')}`}
                        >
                          Against {String(r.against.from || '')} · {formatDate(String(r.against.entry_date))}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="truncate px-2 text-[12px] text-[#5A6B62]" title={String(r.narration || '')}>
                    {r.narration || <span className="text-[#B7CDBF]">—</span>}
                  </span>
                  <span className="px-2 text-right font-bold tabular-nums text-[#0B6B45]" data-sum={r.side === 'dr' ? n(r.amount) : 0} data-sum-col="cash:dr" data-sum-label="Debit">
                    {r.side === 'dr' ? formatINR(n(r.amount)) : ''}
                    {r.side === 'dr' && n(r.paid_total) > 0.004 && (
                      <span className="mt-1 block" title={`${formatINR(n(r.paid_total))} paid out · ${formatINR(n(r.left_total))} left in hand`}>
                        <span className="ml-auto block h-[3px] w-[104px] overflow-hidden rounded-full bg-[#F3DEDB]">
                          <span
                            className={cn('block h-full rounded-full', n(r.left_total) > 0.004 ? 'bg-[#E0705F]' : 'bg-[#0B6B45]')}
                            style={{ width: `${Math.min(100, (n(r.paid_total) / Math.max(n(r.amount), 1)) * 100)}%` }}
                          />
                        </span>
                        <span className={cn('mt-0.5 block whitespace-nowrap text-[10px] font-bold', n(r.left_total) > 0.004 ? 'text-[#B3261E]' : 'text-[#0B6B45]')}>
                          {n(r.left_total) > 0.004 ? `${formatINR(n(r.left_total))} left` : 'all paid out'}
                        </span>
                      </span>
                    )}
                  </span>
                  <span className="px-2 text-right font-bold tabular-nums text-[#B3261E]" data-sum={r.side === 'cr' ? n(r.amount) : 0} data-sum-col="cash:cr" data-sum-label="Credit">
                    {r.side === 'cr' ? formatINR(n(r.amount)) : ''}
                  </span>
                  <span className="px-2">
                    {parts.length ? (
                      <button
                        type="button"
                        onClick={() => setOpen((p) => new Set(p).add(id))}
                        title={`${parts.length} ${parts.length === 1 ? 'part' : 'parts'}${left > 0.004 ? ` · ${formatINR(left)} not split` : ''}`}
                        className={cn('inline-flex items-center gap-1 rounded-[3px] px-1.5 py-[1px] text-[10px] font-extrabold', left > 0.004 ? 'bg-[#FFF4DC] text-[#7A4B00]' : 'bg-[#EAF1FB] text-[#1B4E82]')}
                      >
                        <Split className="h-3 w-3" /> {parts.length} {parts.length === 1 ? 'part' : 'parts'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-[#B7CDBF]">—</span>
                    )}
                  </span>
                  <span className="flex min-w-0 flex-wrap items-center gap-1 px-2 py-1">
                    {links.map((v) => (
                      <span key={n(v.id)} className="inline-flex items-center overflow-hidden rounded-[3px] border border-[#C6DAF0] bg-[#EAF2FC] text-[10.5px] font-bold text-[#1B4E82]">
                        <button type="button" onClick={() => onOpen(v)} title={`Open ${vchCode(v)} · ${formatDate(String(v.entry_date))} · ${formatINR(n(v.amount))}${v.narration ? ` · ${v.narration}` : ''}`} className="px-1.5 py-[1px] hover:underline">
                          {vchCode(v)}
                        </button>
                        {rights.edit && (
                          <button type="button" onClick={() => void unlink(r, v)} title="Unlink this voucher" aria-label={`Unlink ${vchCode(v)}`} className="border-l border-[#C6DAF0] px-1 hover:bg-[#D3E3F7]">
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    ))}
                    {rights.edit && (
                      <button type="button" onClick={() => setLinkFor(r)} title="Link a voucher" className="inline-flex items-center gap-1 rounded-[3px] border border-dashed border-[#9FC2AC] px-1.5 py-[1px] text-[10.5px] font-bold text-[#33473E] hover:border-[#1B4E82] hover:text-[#1B4E82]">
                        <Link2 className="h-3 w-3" /> Link
                      </button>
                    )}
                    {!links.length && !rights.edit && <span className="text-[11px] text-[#B7CDBF]">—</span>}
                  </span>
                  {child && leftAfter.has(id) ? (
                    <span className="whitespace-nowrap px-2 text-right text-[11.5px] font-bold tabular-nums text-[#8A5300]" title="What is left of the receipt after this payment">
                      {leftAfter.get(id)! > 0.004 ? `${formatINR(leftAfter.get(id)!)} left` : 'receipt cleared'}
                    </span>
                  ) : (
                    <span className={cn('whitespace-nowrap px-2 text-right font-extrabold tabular-nums', bal >= 0 ? 'text-[#0A1F17]' : 'text-[#B3261E]')}>{drcr(bal)}</span>
                  )}
                  <span className="sticky right-0 flex items-center justify-end gap-0.5 self-stretch bg-inherit px-2 shadow-[-6px_0_8px_-6px_rgba(10,31,23,.18)]">
                    {r.side === 'dr' && (
                      <button
                        type="button"
                        onClick={() => setPayFor(id)}
                        title={`Payments out of this receipt · ${formatINR(n(r.paid_total))} paid · ${formatINR(n(r.left_total))} left`}
                        aria-label="Payments out of this receipt"
                        className={cn(
                          'relative mr-1 flex h-7 w-7 items-center justify-center rounded-[6px] border',
                          n(r.left_total) > 0.004 ? 'border-[#F0C2BE] bg-[#FDF3F2] text-[#B3261E] hover:bg-[#FBE5E3]' : 'border-[#BFDCC9] bg-[#EEF7F0] text-[#0B6B45]'
                        )}
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" />
                        {(r.payments as Row[]).length > 0 && (
                          <span
                            className={cn(
                              'absolute -right-1.5 -top-1.5 min-w-[16px] rounded-full px-1 text-center text-[9.5px] font-extrabold leading-[16px] text-white ring-2 ring-white',
                              n(r.left_total) > 0.004 ? 'bg-[#B3261E]' : 'bg-[#0B6B45]'
                            )}
                          >
                            {(r.payments as Row[]).length}
                          </span>
                        )}
                      </button>
                    )}
                    {rights.edit && (
                      <button type="button" onClick={() => edit(r)} title="Edit" aria-label="Edit" className="rounded p-1 text-[#33473E] hover:bg-[#E6F0E8]">
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {rights.delete && (
                      <button type="button" onClick={() => void remove(r)} title="Delete" aria-label="Delete" className="rounded p-1 text-[#B3261E] hover:bg-[#FDECEA]">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </span>
                </div>
                {isOpen && parts.length > 0 && (
                  <div className="border-b border-[#E4ECE3] bg-[#FAFCF8] px-10 py-2.5">
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-2">
                      {parts.map((p, pi) => (
                        <div key={pi} className="rounded-[6px] border border-[#E4ECE3] bg-white px-3 py-2" title={p.remark || undefined}>
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[11.5px] font-extrabold text-[#0A1F17]">{p.name}</span>
                            {p.branch && <span className="rounded-[2px] bg-[#EEF3EC] px-1 text-[9px] font-extrabold tracking-[.04em] text-[#5A6B62]">{p.branch}</span>}
                          </div>
                          <span className={cn('mt-0.5 inline-block rounded-[2px] border border-transparent px-1 text-[13px] font-bold tabular-nums text-[#33473E]', splitBox(p.color))}>{formatINR(n(p.amount))}</span>
                          {p.remark && <div className="mt-0.5 truncate text-[10.5px] italic text-[#7A8C82]">{p.remark}</div>}
                          {/* Paid against this part so far, token by token, and what is left. */}
                          {r.side === 'dr' && (
                            <div className="mt-1.5 border-t border-[#EEF3EE] pt-1 text-[10.5px] font-semibold tabular-nums">
                              <div className="flex justify-between gap-2 whitespace-nowrap">
                                <span className="text-[#B3261E]">Paid {formatINR(n(p.paid))}</span>
                                <span className={n(p.left) > 0.004 ? 'text-[#8A5300]' : 'text-[#0B6B45]'}>{n(p.left) > 0.004 ? `Left ${formatINR(n(p.left))}` : 'Settled'}</span>
                              </div>
                              {((p.tokens as Row[]) || []).map((t) => (
                                <div key={n(t.id)} className="flex justify-between text-[#7A8C82]">
                                  <span>{formatDate(String(t.entry_date))}</span>
                                  <span>{formatINR(n(t.amount))}</span>
                                </div>
                              ))}
                              {rights.create && p.key && n(p.left) > 0.004 && (() => {
                                const at = `${n(r.id)}|${String(p.key)}`
                                if (pay?.at !== at)
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => setPay({ at, date: todayISO(), amount: String(p.left) })}
                                      className="mt-1.5 flex h-6 w-full items-center justify-center gap-1 rounded-[4px] border border-[#F0C2BE] bg-[#FDF3F2] text-[10.5px] font-extrabold text-[#B3261E] hover:bg-[#FBE5E3]"
                                    >
                                      <ArrowUpRight className="h-3 w-3" /> Pay token
                                    </button>
                                  )
                                return (
                                  <div className="mt-1.5 flex flex-col gap-1 rounded-[4px] border border-[#F0C2BE] bg-[#FDF3F2] p-1.5">
                                    <DatePicker value={pay.date} onChange={(v) => setPay({ ...pay, date: v || '' })} className="h-7 text-[11px]" />
                                    <input
                                      autoFocus
                                      inputMode="decimal"
                                      value={pay.amount}
                                      onChange={(e) => setPay({ ...pay, amount: e.target.value.replace(/[^\d.]/g, '') })}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') void payToken(r, p)
                                        if (e.key === 'Escape') setPay(null)
                                      }}
                                      placeholder="Token amount"
                                      className="h-7 w-full rounded-[4px] border border-[#DCE6DC] bg-white px-2 text-right text-[12px] font-bold tabular-nums text-[#0A1F17] outline-none focus:border-[#B3261E]"
                                    />
                                    <div className="flex gap-1">
                                      <button type="button" disabled={busy} onClick={() => void payToken(r, p)} className="h-6 flex-1 rounded-[4px] bg-[#B3261E] text-[10.5px] font-extrabold text-white disabled:opacity-60">
                                        Pay
                                      </button>
                                      <button type="button" onClick={() => setPay(null)} className="h-6 rounded-[4px] border border-[#DCE6DC] bg-white px-2 text-[10.5px] font-bold text-[#5A6B62]">
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                )
                              })()}
                            </div>
                          )}
                        </div>
                      ))}
                      {left > 0.004 && (
                        <div className="rounded-[6px] border border-dashed border-[#E8C27A] bg-[#FFFBF2] px-3 py-2">
                          <div className="text-[11.5px] font-extrabold text-[#7A4B00]">Not split</div>
                          <div className="text-[13px] font-bold tabular-nums text-[#7A4B00]">{formatINR(left)}</div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Fragment>
            )
          })}
          {shown.length > 0 && (
            <div className="min-w-max grid items-center bg-[#F3F8F2] text-[12.5px] font-extrabold" style={{ gridTemplateColumns: GRID, minHeight: 40 }}>
              <span />
              <span className="col-span-3 px-2 text-[#0A1F17]">
                Total · {shown.length} {shown.length === 1 ? 'entry' : 'entries'}
                {narrowed && <span className="ml-1 text-[11px] font-semibold text-[#5A6B62]">(of {rows.length})</span>}
              </span>
              <span className="px-2 text-right tabular-nums text-[#0B6B45]">{formatINR(tIn)}</span>
              <span className="px-2 text-right tabular-nums text-[#B3261E]">{formatINR(tOut)}</span>
              <span />
              <span />
              <span className="whitespace-nowrap px-2 text-right tabular-nums text-[#0A1F17]">{drcr(closing)}</span>
              <span />
            </div>
          )}
        </div>
      </div>

      {payFor !== null && rows.some((x) => n(x.id) === payFor) && (
        <PaymentsWindow
          receipt={rows.find((x) => n(x.id) === payFor) as Row}
          companyId={companyId}
          partyNames={partyNames}
          canAdd={rights.create}
          canDelete={rights.delete}
          reload={load}
          onClose={() => setPayFor(null)}
        />
      )}
      {form && <EntryDialog form={form} setForm={setForm} busy={busy} onSave={save} partyNames={partyNames} companyId={companyId} />}
      {linkFor && (
        <LinkDialog
          entry={linkFor}
          companyId={companyId}
          onClose={() => setLinkFor(null)}
          onDone={() => {
            setLinkFor(null)
            void load()
          }}
        />
      )}
    </div>
  )
}

// New / edit: date, party, Dr or Cr, amount, narration, and the split.
function EntryDialog({
  form,
  setForm,
  busy,
  onSave,
  partyNames,
  companyId
}: {
  form: Form
  setForm: (f: Form | null) => void
  busy: boolean
  onSave: () => Promise<void>
  partyNames: string[]
  companyId?: number
}): React.JSX.Element {
  const set = (patch: Partial<Form>): void => setForm({ ...form, ...patch })
  // The typed parties (a list of their own, not ledgers).
  const [partyList, setPartyList] = useState<string[]>([])
  useEffect(() => {
    let live = true
    window.api.cashRegister
      .parties({ companyId })
      .then((l) => live && setPartyList(l))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [companyId])
  const setPart = (i: number, patch: Partial<SplitRow>): void => set({ splits: form.splits.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
  // Parts of cash received with something still to pay — a cash-out can go against one.
  const [openParts, setOpenParts] = useState<Row[]>([])
  useEffect(() => {
    if (form.side !== 'cr') return
    let live = true
    window.api.cashRegister
      .parts({ companyId, exceptId: form.id })
      .then((l) => live && setOpenParts(l))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [companyId, form.side, form.id])
  const pickAgainst = (v: string): void => {
    if (v === '__none') return set({ against: '' })
    const p = openParts.find((x) => `${String(x.cash_id)}|${String(x.key)}` === v)
    set({
      against: v,
      // The token is for that party: name and (when blank) the amount still left are filled in.
      party_name: form.party_name || String(p?.name || ''),
      amount: form.amount || (p ? String(p.left) : '')
    })
  }
  const amt = n(form.amount)
  const splitTot = r2(form.splits.reduce((t, p) => t + n(p.amount), 0))
  const left = r2(amt - splitTot)
  const over = left < -0.004
  const inp = 'h-9 w-full rounded-[6px] border border-[#DCE6DC] bg-white px-2.5 text-[13px] outline-none focus:border-[#0B6B45] focus:ring-2 focus:ring-[#0B6B45]/15'
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && setForm(null)}>
      <DialogContent className="flex max-h-[94dvh] w-[96vw] max-w-[640px] flex-col gap-0 p-0">
        <DialogHeader className="border-b border-[#EEF3EE] px-5 py-3.5">
          <DialogTitle className="text-[15px] font-extrabold">{form.id ? 'Edit cash entry' : 'New cash entry'}</DialogTitle>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className={cap}>Transaction date</span>
              <DatePicker value={form.entry_date} onChange={(v) => set({ entry_date: v || '' })} className="h-9" />
            </label>
            <div className="flex flex-col gap-1">
              <span className={cap}>Dr / Cr</span>
              <div className="grid h-9 grid-cols-2 overflow-hidden rounded-[6px] border border-[#DCE6DC] text-[12px] font-extrabold">
                <button type="button" onClick={() => set({ side: 'dr' })} className={cn('flex items-center justify-center gap-1', form.side === 'dr' ? 'bg-[#0B6B45] text-white' : 'bg-white text-[#33473E]')}>
                  <ArrowDownLeft className="h-3.5 w-3.5" /> Dr · cash in
                </button>
                <button type="button" onClick={() => set({ side: 'cr' })} className={cn('flex items-center justify-center gap-1 border-l border-[#DCE6DC]', form.side === 'cr' ? 'bg-[#B3261E] text-white' : 'bg-white text-[#33473E]')}>
                  <ArrowUpRight className="h-3.5 w-3.5" /> Cr · cash out
                </button>
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className={cap}>Ledger</span>
              {/* The house searchable dropdown, over the company's ledgers; an older entry's own name stays on the list. */}
              <Select value={form.party || ''} onValueChange={(v) => set({ party: v })}>
                <SelectTrigger className={cn(inp, 'text-left font-semibold normal-case [&>span]:text-left')}>
                  <SelectValue placeholder="Choose the ledger (optional)" />
                </SelectTrigger>
                <SelectContent>
                  {[...new Set([...(form.party && !partyNames.includes(form.party) ? [form.party] : []), ...partyNames])].map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex flex-col gap-1">
              <span className={cap}>Amount (₹)</span>
              <input inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0.00" className={cn(inp, 'text-right font-bold tabular-nums')} />
            </label>
            <div className="flex flex-col gap-1">
              <span className={cap}>Party</span>
              <PartyInput value={form.party_name} onChange={(v) => set({ party_name: v })} names={partyList} className={inp} />
            </div>
            <label className="flex flex-col gap-1">
              <span className={cap}>Narration</span>
              <input value={form.narration} onChange={(e) => set({ narration: e.target.value })} placeholder="optional" className={inp} />
            </label>
          </div>

          {/* A TOKEN: this cash-out paid against one party's part of cash received. */}
          {form.side === 'cr' && (
            <div className="mt-3 flex flex-col gap-1">
              <span className={cap}>Against cash received — party's part (optional)</span>
              <Select value={form.against || '__none'} onValueChange={pickAgainst}>
                <SelectTrigger className={cn(inp, 'text-left font-semibold normal-case [&>span]:text-left')}>
                  <SelectValue placeholder="Not against a received part" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">Not against a received part</SelectItem>
                  {openParts.map((p) => (
                    <SelectItem key={`${String(p.cash_id)}|${String(p.key)}`} value={`${String(p.cash_id)}|${String(p.key)}`}>
                      {`${String(p.name)} · left ${formatINR(n(p.left))} of ${formatINR(n(p.amount))} · from ${String(p.from || '')} ${formatDate(String(p.entry_date))}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* THE SPLIT: what the amount is made of. */}
          <div className="mt-4 rounded-[8px] border border-[#DCE6DC]">
            <div className="flex items-center gap-2 border-b border-[#EEF3EE] bg-[#F7FAF6] px-3 py-2">
              <Split className="h-3.5 w-3.5 text-[#0B6B45]" />
              <span className="text-[12px] font-extrabold text-[#0A1F17]">Split</span>
              <span className="text-[11px] text-[#5A6B62]">what the amount is made of — optional</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => set({ splits: [...form.splits, { name: '', amount: left > 0 ? String(left) : '' }] })}
                className="flex h-7 items-center gap-1 rounded-[5px] border border-[#9FC2AC] bg-white px-2 text-[11px] font-extrabold text-[#0B6B45] hover:bg-[#EEF7F0]"
              >
                <Plus className="h-3.5 w-3.5" /> Add part
              </button>
            </div>
            {form.splits.length === 0 && <div className="px-3 py-3 text-[12px] italic text-[#7A8C82]">Not split — the whole amount is one figure.</div>}
            {form.splits.map((p, i) => (
              <div key={i} className="flex flex-wrap items-center gap-1.5 border-b border-[#F1F5F0] px-3 py-2 last:border-b-0">
                {/* A part can be a party: the same typed-party list as the Party field. */}
                <div className="min-w-[160px] flex-1">
                  <PartyInput value={p.name} onChange={(v) => setPart(i, { name: v })} names={partyList} className={cn(inp, 'h-8')} placeholder="Part / party name" />
                </div>
                <select value={p.branch || ''} onChange={(e) => setPart(i, { branch: e.target.value || undefined })} className={cn(inp, 'h-8 w-[118px] px-1.5 text-[11.5px]')} aria-label="Unit">
                  <option value="">No unit</option>
                  {BRANCHES.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <input
                  inputMode="decimal"
                  value={p.amount}
                  onChange={(e) => setPart(i, { amount: e.target.value.replace(/[^\d.]/g, '') })}
                  placeholder="0.00"
                  className={cn(inp, 'h-8 w-[120px] text-right font-bold tabular-nums', splitBox(p.color))}
                />
                <SplitPartTools color={p.color} remark={p.remark} onColor={(c) => setPart(i, { color: c })} onRemark={(r) => setPart(i, { remark: r })} />
                <button type="button" onClick={() => set({ splits: form.splits.filter((_, j) => j !== i) })} aria-label="Remove part" className="flex h-8 w-8 items-center justify-center rounded-[3px] text-[#B3261E] hover:bg-[#FDECEA]">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {form.splits.length > 0 && (
              <div className={cn('flex items-center justify-between px-3 py-2 text-[12px] font-bold', over ? 'bg-[#FDECEA] text-[#B3261E]' : left > 0.004 ? 'bg-[#FFF8EA] text-[#8A5300]' : 'bg-[#EEF7F0] text-[#0B6B45]')}>
                <span>Parts {formatINR(splitTot)} of {formatINR(amt)}</span>
                <span>{over ? `${formatINR(-left)} over the amount` : left > 0.004 ? `${formatINR(left)} not split` : 'Fully split'}</span>
              </div>
            )}
          </div>
        </div>
        <div data-dialog-footer="" className="flex flex-none items-center justify-end gap-2 border-t border-[#EEF3EE] px-5 py-3">
          <Button variant="outline" onClick={() => setForm(null)} disabled={busy}>
            Cancel
          </Button>
          <Button data-ctrl-a="" onClick={() => void onSave()} disabled={busy || over}>
            {busy ? 'Saving…' : form.id ? 'Save' : 'Add entry'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

// Link vouchers: this company's vouchers around the entry's date, searchable.
function LinkDialog({ entry, companyId, onClose, onDone }: { entry: Row; companyId?: number; onClose: () => void; onDone: () => void }): React.JSX.Element {
  const [from, setFrom] = useState(plusDays(String(entry.entry_date), -15))
  const [to, setTo] = useState(plusDays(String(entry.entry_date), 15))
  const [q, setQ] = useState('')
  const [list, setList] = useState<Row[] | null>(null)
  const [pick, setPick] = useState<Set<number>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const have = useMemo(() => new Set((entry.links as Row[]).map((v) => n(v.id))), [entry])
  useEffect(() => {
    let live = true
    const t = window.setTimeout(() => {
      window.api.cashRegister
        .voucherChoices({ companyId, from, to, q })
        .then((r) => live && setList(r))
        .catch((e) => toast.error((e as Error).message))
    }, 200)
    return () => {
      live = false
      window.clearTimeout(t)
    }
  }, [companyId, from, to, q])
  const go = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.api.cashRegister.link(n(entry.id), [...pick])
      toast.success(`${r.linked} voucher${r.linked === 1 ? '' : 's'} linked`)
      onDone()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[94dvh] w-[96vw] max-w-[760px] flex-col gap-0 p-0">
        <DialogHeader className="border-b border-[#EEF3EE] px-5 py-3.5">
          <DialogTitle className="text-[15px] font-extrabold">Link vouchers</DialogTitle>
          <div className="text-[12px] font-semibold text-[#5A6B62]">
            {entry.party} · {formatDate(String(entry.entry_date))} · <span className={entry.side === 'dr' ? 'text-[#0B6B45]' : 'text-[#B3261E]'}>{formatINR(n(entry.amount))} {entry.side === 'dr' ? 'Dr' : 'Cr'}</span>
          </div>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 border-b border-[#EEF3EE] px-5 py-2.5">
          <DatePicker value={from} onChange={(v) => setFrom(v || '')} className="h-8 w-[136px]" />
          <span className="text-[11px] text-[#5A6B62]">to</span>
          <DatePicker value={to} onChange={(v) => setTo(v || '')} className="h-8 w-[136px]" />
          <label className="flex h-8 min-w-[200px] flex-1 items-center gap-2 rounded-[6px] border border-[#DCE6DC] px-2.5">
            <Search className="h-3.5 w-3.5 text-[#8FA79B]" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Voucher no, ledger, narration or exact amount" className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" />
          </label>
        </div>
        <div className="h-[56dvh] overflow-y-auto">
          {!list && <div className="py-10 text-center text-[12px] text-[#5A6B62]">Loading…</div>}
          {list && !list.length && <div className="py-10 text-center text-[12px] text-[#5A6B62]">No voucher in these dates matches.</div>}
          {list?.map((v) => {
            const id = n(v.id)
            const linked = have.has(id)
            const on = pick.has(id)
            const same = Math.abs(n(v.amount) - n(entry.amount)) < 0.005
            return (
              <label key={id} className={cn('grid cursor-pointer items-center gap-3 border-b border-[#F1F5F0] px-5 py-2 text-[12px] hover:bg-[#F7FBF4]', on && '!bg-[#EAF2FC]', linked && 'cursor-default opacity-55')} style={{ gridTemplateColumns: '18px 86px 130px 1fr 120px' }}>
                <input
                  type="checkbox"
                  disabled={linked}
                  checked={linked || on}
                  onChange={(e) =>
                    setPick((p) => {
                      const s = new Set(p)
                      if (e.target.checked) s.add(id)
                      else s.delete(id)
                      return s
                    })
                  }
                />
                <span className="font-bold tabular-nums text-[#33473E]">{formatDate(String(v.entry_date))}</span>
                <span className="font-extrabold text-[#0A1F17]">
                  {vchCode(v)}
                  {linked && <span className="ml-1 text-[9.5px] font-extrabold text-[#0B6B45]">LINKED</span>}
                </span>
                <span className="min-w-0 truncate text-[#5A6B62]" title={`Dr ${v.dr_accounts || '—'} · Cr ${v.cr_accounts || '—'}${v.narration ? ` · ${v.narration}` : ''}`}>
                  <b className="text-[#0B6B45]">Dr</b> {v.dr_accounts || '—'} <b className="ml-1 text-[#B3261E]">Cr</b> {v.cr_accounts || '—'}
                  {v.narration && <span className="ml-1 italic">· {v.narration}</span>}
                </span>
                <span className={cn('text-right font-bold tabular-nums', same ? 'rounded-[3px] bg-[#E6F5EC] px-1 text-[#0B6B45]' : 'text-[#0A1F17]')} title={same ? 'Same amount as the cash entry' : undefined}>
                  {formatINR(n(v.amount))}
                </span>
              </label>
            )
          })}
        </div>
        <div data-dialog-footer="" className="flex flex-none items-center gap-2 border-t border-[#EEF3EE] px-5 py-3">
          <span className="text-[12px] font-semibold text-[#5A6B62]">{pick.size ? `${pick.size} picked` : 'Tick the vouchers that book this cash'}</span>
          <span className="flex-1" />
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button data-ctrl-a="" onClick={() => void go()} disabled={busy || !pick.size}>
            <Link2 className="mr-1 h-4 w-4" /> {busy ? 'Linking…' : 'Link'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * PARTY: typed freely; names used before are offered as you type (the house
 * dropdown look) — pick one or keep typing a new one. Arrow keys + Enter pick.
 */
function PartyInput({ value, onChange, names, className, placeholder }: { value: string; onChange: (v: string) => void; names: string[]; className: string; placeholder?: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(0)
  const t = value.trim().toLowerCase()
  const matches = names.filter((x) => !t || x.toLowerCase().includes(t)).filter((x) => x.toLowerCase() !== t).slice(0, 50)
  const pick = (v: string): void => {
    onChange(v)
    setOpen(false)
  }
  return (
    <div className="relative">
      <input
        value={value}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setHi(0)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (!open || !matches.length) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setHi((h) => Math.min(matches.length - 1, h + 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setHi((h) => Math.max(0, h - 1))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(matches[hi] ?? value)
          } else if (e.key === 'Escape') {
            e.stopPropagation()
            setOpen(false)
          }
        }}
        placeholder={placeholder || 'Type a name — not a ledger'}
        className={cn(className, 'font-semibold')}
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 max-h-[220px] overflow-y-auto rounded-[6px] border border-[#DCE6DC] bg-white py-1 shadow-[0_10px_30px_rgba(10,31,23,.16)]">
          {matches.map((x, i) => (
            <button
              key={x}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault()
                pick(x)
              }}
              onMouseEnter={() => setHi(i)}
              className={cn('block w-full truncate px-3 py-1.5 text-left text-[13px]', i === hi ? 'bg-[#F0F4FA] text-[#0A1F17]' : 'text-[#33473E]')}
            >
              {x}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * PAYMENTS WINDOW: one receipt of cash. Left — what was received (and its
 * parties' parts, each with paid / left). Right — every payment made out of it,
 * and a form to add the next one. A payment is a cash-out entry against the
 * receipt (or one party's part of it); it can never pass what is left.
 */
function PaymentsWindow({
  receipt: r,
  companyId,
  partyNames,
  canAdd,
  canDelete,
  reload,
  onClose
}: {
  receipt: Row
  companyId?: number
  partyNames: string[]
  canAdd: boolean
  canDelete: boolean
  reload: () => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const parts = r.splits as Row[]
  const pays = (r.payments as Row[]) || []
  const received = n(r.amount)
  const paid = n(r.paid_total)
  const left = n(r.left_total)
  const pct = received > 0 ? Math.min(100, (paid / received) * 100) : 0
  const blank = (): { date: string; party_name: string; party: string; part: string; amount: string; narration: string } => ({
    date: todayISO(),
    party_name: '',
    party: '',
    part: '',
    amount: '',
    narration: ''
  })
  // SEVERAL PAYMENTS AT ONCE: one row each, all paid by one click.
  const [fs, setFs] = useState(() => [blank()])
  const [busy, setBusy] = useState(false)
  const [names, setNames] = useState<string[]>([])
  useEffect(() => {
    window.api.cashRegister
      .parties({ companyId })
      .then(setNames)
      .catch(() => undefined)
  }, [companyId])
  const partOf = (key: string): Row | undefined => parts.find((x) => String(x.key) === key)
  // What row i may still take: its share (or the whole receipt) less the other rows on it.
  const roomOf = (i: number): number => {
    const f = fs[i]
    const others = fs.reduce((t, x, j) => (j !== i && (!f.part || !x.part || x.part === f.part) ? t + n(x.amount) : t), 0)
    const cap = f.part ? Math.min(n(partOf(f.part)?.left), left) : left
    return Math.max(0, Math.round((cap - others) * 100) / 100)
  }
  const setRow = (i: number, patch: Partial<ReturnType<typeof blank>>): void => setFs((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const filled = fs.filter((f) => n(f.amount) > 0 || f.party_name.trim() || f.party)
  const total = Math.round(filled.reduce((t, f) => t + n(f.amount), 0) * 100) / 100
  const add = async (): Promise<void> => {
    if (!filled.length) return void toast.error('Enter the amount paid.')
    for (const [i, f] of filled.entries()) {
      if (!(n(f.amount) > 0)) return void toast.error(`Row ${i + 1}: enter the amount paid.`)
      if (!f.party_name.trim() && !f.party) return void toast.error(`Row ${i + 1}: type who it was paid to, or choose a ledger.`)
    }
    if (total > left + 0.004) return void toast.error(`These come to ${formatINR(total)} — only ${formatINR(left)} is left in hand.`)
    setBusy(true)
    let done = 0
    try {
      // One by one: a refusal stops there and the rows not yet paid stay on the form.
      for (const f of filled) {
        await window.api.cashRegister.create({
          company_id: companyId,
          entry_date: f.date,
          party: f.party,
          party_name: f.party_name,
          side: 'cr',
          amount: n(f.amount),
          narration: f.narration,
          splits: [],
          against_cash_id: n(r.id),
          against_part: f.part || null
        })
        done++
      }
      toast.success(done === 1 ? `Paid ${formatINR(total)} to ${filled[0].party_name || filled[0].party}` : `${done} payments made — ${formatINR(total)}`)
      setFs([{ ...blank(), date: filled[filled.length - 1].date }])
    } catch (e) {
      toast.error(done ? `${done} paid, then: ${(e as Error).message}` : (e as Error).message)
      const paid = new Set(filled.slice(0, done))
      setFs((p) => {
        const rest = p.filter((x) => !paid.has(x))
        return rest.length ? rest : [blank()]
      })
    } finally {
      setBusy(false)
      await reload()
    }
  }
  const del = async (p: Row): Promise<void> => {
    if (!window.confirm(`Delete the payment of ${formatINR(n(p.amount))} to ${p.party_name || p.party} on ${formatDate(String(p.entry_date))}?`)) return
    setBusy(true)
    try {
      await window.api.cashRegister.remove(n(p.id))
      toast.success('Payment deleted')
      await reload()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const inp = 'h-10 w-full rounded-[8px] border border-[#DCE6DC] bg-white px-3 text-[13px] outline-none transition focus:border-[#B3261E] focus:ring-[3px] focus:ring-[#B3261E]/10'
  const lbl = 'mb-1 block text-[10px] font-extrabold uppercase tracking-[.1em] text-[#7A8C82]'
  const enter = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' && !busy) {
      e.preventDefault()
      void add()
    }
  }
  const settled = left <= 0.004
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[94dvh] w-[96vw] max-w-[1180px] flex-col gap-0 overflow-hidden p-0">
        {/* HEAD: who and when, with the three figures and how much is used up. */}
        <DialogHeader className="bg-gradient-to-br from-[#0B3D2E] to-[#145A43] px-6 pb-4 pt-5 text-white">
          <DialogTitle className="flex items-center gap-3 text-white">
            <span className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-white/10 text-[#C7F03F]">
              <ArrowLeftRight className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[17px] font-extrabold tracking-[-0.01em]">{String(r.party_name || r.party)}</span>
              <span className="block text-[11.5px] font-semibold text-[#9FC2AC]">
                Cash received on {formatDate(String(r.entry_date))}
                {r.narration ? ` · ${String(r.narration)}` : ''}
              </span>
            </span>
          </DialogTitle>
          <div className="mt-4 grid grid-cols-3 gap-3">
            {[
              { k: 'Received', v: received, c: 'text-white', icon: ArrowDownLeft },
              { k: 'Paid out', v: paid, c: 'text-[#FFB4AC]', icon: ArrowUpRight },
              { k: settled ? 'Settled' : 'Left in hand', v: left, c: 'text-[#C7F03F]', icon: Wallet }
            ].map((x) => (
              <div key={x.k} className="rounded-[10px] bg-white/[.07] px-4 py-2.5 ring-1 ring-white/10">
                <div className="flex items-center gap-1.5 text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#9FC2AC]">
                  <x.icon className="h-3 w-3" /> {x.k}
                </div>
                <div className={cn('mt-0.5 text-[20px] font-extrabold tabular-nums tracking-[-0.02em]', x.c)}>{formatINR(x.v)}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-3">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full bg-gradient-to-r from-[#FF8A7E] to-[#C7F03F] transition-all" style={{ width: `${pct}%` }} />
            </div>
            <span className="text-[11px] font-bold tabular-nums text-[#9FC2AC]">{pct.toFixed(0)}% paid out</span>
          </div>
        </DialogHeader>

        <div className="grid min-h-[440px] flex-1 overflow-y-auto bg-[#F6F8F5] md:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
          {/* LEFT: RECEIVED */}
          <div className="border-b border-[#E4ECE3] p-5 md:border-b-0 md:border-r">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#DDF1E4] text-[#0B6B45]">
                <ArrowDownLeft className="h-3.5 w-3.5" />
              </span>
              <span className="text-[13px] font-extrabold text-[#0A1F17]">Received</span>
            </div>
            <div className="rounded-[10px] border border-[#CFE8D7] bg-white p-3.5 shadow-[0_1px_2px_rgba(10,31,23,.04)]">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-[13.5px] font-extrabold text-[#0A1F17]">{String(r.party_name || r.party)}</span>
                <span className="text-[15px] font-extrabold tabular-nums text-[#0B6B45]">{formatINR(received)}</span>
              </div>
              <div className="mt-0.5 text-[11px] font-semibold text-[#7A8C82]">
                {formatDate(String(r.entry_date))}
                {r.party && r.party_name ? ` · ${String(r.party)}` : ''}
              </div>
            </div>
            {parts.length > 0 && (
              <>
                <div className="mb-2 mt-5 text-[10px] font-extrabold uppercase tracking-[.12em] text-[#7A8C82]">Parties&apos; shares · click to pay from one</div>
                <div className="flex flex-col gap-2">
                  {parts.map((p) => {
                    const pp = n(p.amount) > 0 ? Math.min(100, (n(p.paid) / n(p.amount)) * 100) : 0
                    const done = n(p.left) <= 0.004
                    // A share click fills the last payment row.
                    const f = fs[fs.length - 1]
                    const on = f.part === String(p.key)
                    return (
                      <button
                        key={String(p.key)}
                        type="button"
                        disabled={done || !canAdd}
                        onClick={() => setRow(fs.length - 1, { part: on ? '' : String(p.key), party_name: f.party_name || (on ? '' : String(p.name)) })}
                        className={cn(
                          'rounded-[10px] border bg-white p-3 text-left transition disabled:cursor-default',
                          on ? 'border-[#B3261E] ring-[3px] ring-[#B3261E]/10' : 'border-[#E4ECE3] enabled:hover:border-[#E8B4AE]'
                        )}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-extrabold text-[#0A1F17]">{p.name}</span>
                            {p.branch && <span className="rounded-[3px] bg-[#EEF3EC] px-1 text-[9px] font-extrabold text-[#5A6B62]">{p.branch}</span>}
                          </span>
                          <span className="text-[13px] font-bold tabular-nums text-[#33473E]">{formatINR(n(p.amount))}</span>
                        </div>
                        <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#EEF3EE]">
                          <div className={cn('h-full rounded-full', done ? 'bg-[#0B6B45]' : 'bg-[#E0705F]')} style={{ width: `${pp}%` }} />
                        </div>
                        <div className="mt-1.5 flex justify-between text-[10.5px] font-semibold tabular-nums">
                          <span className="text-[#B3261E]">Paid {formatINR(n(p.paid))}</span>
                          {done ? (
                            <span className="flex items-center gap-1 text-[#0B6B45]">
                              <CheckCircle2 className="h-3 w-3" /> Settled
                            </span>
                          ) : (
                            <span className="text-[#8A5300]">Left {formatINR(n(p.left))}</span>
                          )}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </div>

          {/* RIGHT: PAID OUT */}
          <div className="flex min-w-0 flex-col gap-4 p-5">
            {canAdd && !settled && (
              <div className="rounded-[12px] border border-[#E4ECE3] bg-white shadow-[0_1px_2px_rgba(10,31,23,.04)]">
                <div className="flex items-center gap-2 border-b border-[#EEF3EE] px-4 py-2.5">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#FBE3E0] text-[#B3261E]">
                    <Plus className="h-3.5 w-3.5" />
                  </span>
                  <span className="text-[13px] font-extrabold text-[#0A1F17]">New payment</span>
                  <span className="ml-auto text-[11px] font-semibold text-[#7A8C82]">
                    Left in hand <b className="tabular-nums text-[#8A5300]">{formatINR(left)}</b>
                    {fs.length > 1 ? (
                      <>
                        {' '}· these rows <b className="tabular-nums text-[#B3261E]">{formatINR(total)}</b>
                      </>
                    ) : null}
                  </span>
                </div>
                {fs.map((f, i) => (
                  <Fragment key={i}>
                    {fs.length > 1 && (
                      <div className="flex items-center justify-between border-t border-[#EEF3EE] px-4 pt-2.5 first:border-t-0">
                        <span className="text-[10.5px] font-extrabold uppercase tracking-[.1em] text-[#B3261E]">Payment {i + 1}</span>
                        <button type="button" onClick={() => setFs((p) => p.filter((_, j) => j !== i))} title="Remove this row" className="rounded p-1 hover:bg-[#FBE3E0]">
                          <X className="h-3.5 w-3.5 text-[#8C2F26]" />
                        </button>
                      </div>
                    )}
                  <div className="grid gap-3 p-4 sm:grid-cols-6">
                    <div className="sm:col-span-2">
                      <span className={lbl}>Date</span>
                      <DatePicker value={f.date} onChange={(v) => setRow(i, { date: v || '' })} className="h-10 w-full" />
                    </div>
                    <div className="sm:col-span-4" onKeyDown={enter}>
                      <span className={lbl}>Paid to — party / place</span>
                      <PartyInput value={f.party_name} onChange={(v) => setRow(i, { party_name: v })} names={names} className={inp} placeholder="Type a name — earlier names are offered" />
                    </div>
                    <div className="sm:col-span-3">
                      <span className={lbl}>Amount (₹)</span>
                      <div className="relative">
                        <input
                          inputMode="decimal"
                          value={f.amount}
                          onChange={(e) => setRow(i, { amount: e.target.value.replace(/[^\d.]/g, '') })}
                          onKeyDown={enter}
                          placeholder="0.00"
                          className={cn(inp, 'pr-[92px] text-right text-[15px] font-extrabold tabular-nums')}
                        />
                        <button
                          type="button"
                          onClick={() => setRow(i, { amount: String(roomOf(i)) })}
                          title="Fill in all that is left"
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-[6px] bg-[#FFF4DC] px-2 py-1 text-[10px] font-extrabold text-[#8A5300] hover:bg-[#FCE9BF]"
                        >
                          All left
                        </button>
                      </div>
                    </div>
                    <div className="sm:col-span-3">
                      <span className={lbl}>{parts.length ? 'From' : 'Ledger (optional)'}</span>
                      {parts.length > 0 ? (
                        <Select value={f.part || '__all'} onValueChange={(v) => setRow(i, { part: v === '__all' ? '' : v })}>
                          <SelectTrigger className={cn(inp, 'text-left font-semibold normal-case [&>span]:text-left')}>
                            <SelectValue placeholder="The whole receipt" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__all">The whole receipt</SelectItem>
                            {parts
                              .filter((p) => n(p.left) > 0.004)
                              .map((p) => (
                                <SelectItem key={String(p.key)} value={String(p.key)}>
                                  {`${String(p.name)}'s share · ${formatINR(n(p.left))} left`}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Select value={f.party || ''} onValueChange={(v) => setRow(i, { party: v })}>
                          <SelectTrigger className={cn(inp, 'text-left font-semibold normal-case [&>span]:text-left')}>
                            <SelectValue placeholder="Choose a ledger" />
                          </SelectTrigger>
                          <SelectContent>
                            {partyNames.map((p) => (
                              <SelectItem key={p} value={p}>
                                {p}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                    <div className="sm:col-span-4">
                      <span className={lbl}>Narration</span>
                      <input value={f.narration} onChange={(e) => setRow(i, { narration: e.target.value })} onKeyDown={enter} placeholder="Optional" className={inp} />
                    </div>
                  </div>
                  </Fragment>
                ))}
                <div className="flex items-center gap-3 border-t border-[#EEF3EE] px-4 py-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setFs((p) => [...p, { ...blank(), date: p[p.length - 1]?.date || todayISO() }])}
                    className="flex h-10 items-center gap-1.5 rounded-[8px] border border-[#DCE6DC] bg-white px-3 text-[12.5px] font-extrabold text-[#33473E] hover:bg-[#F7FAF6]"
                  >
                    <Plus className="h-4 w-4" /> Add another payment
                  </button>
                  <div className="ml-auto w-[240px]">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void add()}
                      className="flex h-10 w-full items-center justify-center gap-1.5 rounded-[8px] bg-[#B3261E] text-[13px] font-extrabold text-white shadow-[0_6px_14px_-8px_rgba(179,38,30,.9)] hover:bg-[#9A1F18] disabled:opacity-60"
                    >
                      <ArrowUpRight className="h-4 w-4" /> {busy ? 'Saving…' : filled.length > 1 ? `Pay ${filled.length} · ${formatINR(total)}` : 'Pay'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex min-h-0 flex-1 flex-col rounded-[12px] border border-[#E4ECE3] bg-white shadow-[0_1px_2px_rgba(10,31,23,.04)]">
              <div className="flex items-center gap-2 border-b border-[#EEF3EE] px-4 py-2.5">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#FBE3E0] text-[#B3261E]">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </span>
                <span className="text-[13px] font-extrabold text-[#0A1F17]">Payments made</span>
                <span className="rounded-full bg-[#F1F4F0] px-2 text-[11px] font-bold text-[#5A6B62]">{pays.length}</span>
                {pays.length > 0 && <span className="ml-auto text-[13px] font-extrabold tabular-nums text-[#B3261E]">{formatINR(paid)}</span>}
              </div>
              {pays.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 py-10 text-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#F1F4F0] text-[#9AAAA0]">
                    <Wallet className="h-6 w-6" />
                  </span>
                  <span className="text-[13px] font-extrabold text-[#33473E]">No payment yet</span>
                  <span className="text-[11.5px] text-[#7A8C82]">Payments made out of this cash show here, newest at the bottom.</span>
                </div>
              ) : (
                <div className="max-h-[340px] overflow-y-auto">
                  {(() => {
                    let run = received
                    return pays.map((p, i) => {
                      run = r2(run - n(p.amount))
                      return (
                        <div key={n(p.id)} className="group flex items-center gap-3 border-b border-[#F2F5F2] px-4 py-2.5 last:border-0 hover:bg-[#FDF9F8]">
                          <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-[#FDF0EE] text-[10.5px] font-extrabold text-[#B3261E]">{i + 1}</span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-[13px] font-extrabold text-[#0A1F17]">{p.party_name || p.party}</span>
                              {p.part && <span className="rounded-[3px] border border-[#C6DAF0] bg-[#F4F8FD] px-1.5 text-[10px] font-bold text-[#1B4E82]">{String(p.part)}&apos;s share</span>}
                            </div>
                            <div className="truncate text-[11px] font-semibold text-[#7A8C82]">
                              {formatDate(String(p.entry_date))}
                              {p.party && p.party_name ? ` · ${String(p.party)}` : ''}
                              {p.narration ? ` · ${String(p.narration)}` : ''}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[13.5px] font-extrabold tabular-nums text-[#B3261E]">{formatINR(n(p.amount))}</div>
                            <div className="text-[10.5px] font-semibold tabular-nums text-[#9AAAA0]">left {formatINR(run)}</div>
                          </div>
                          {canDelete && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void del(p)}
                              title="Delete this payment"
                              aria-label="Delete this payment"
                              className="rounded-[6px] p-1.5 text-[#C9A5A1] opacity-60 hover:bg-[#FDECEA] hover:text-[#B3261E] group-hover:opacity-100"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )
                    })
                  })()}
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
