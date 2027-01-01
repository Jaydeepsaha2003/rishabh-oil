import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ArrowRightLeft, ArrowUpRight, CheckCircle2, ChevronDown, Landmark, Link2, Loader2, Lock, Pencil, PiggyBank, Plus, RefreshCw, RotateCcw, Search, Trash2, Unlock, Wallet, X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DatePicker } from '@/components/ui/date-picker'
import { formatDate, formatINR, todayISO } from '@/lib/format'
import { cn } from '@/lib/utils'
import { RowActions } from '@/components/ui/row-actions'
import { colFilter, useColFilterStore } from '@/lib/colFilters'
import { useCompany } from '@/lib/companyContext'

// FIXED DEPOSITS (fixedDeposits.ts): every FD the company holds, how much of it
// is held as security against LCs, and how much is free. A lien releases by
// hand or when its LC is repaid / preclosed / rejected — read live.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
const n = (v: unknown): number => Number(v) || 0
const r2 = (v: number): number => Math.round(v * 100) / 100
const errText = (e: unknown): string => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const lcOpen = (l: Row): boolean => !l.preclosed_date && String(l.workflow_status || '') !== 'rejected'

const STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: 'Active', cls: 'border-[#BFE3CB] bg-[#E9F5EE] text-[#0B6B45]' },
  maturing: { label: 'Maturing soon', cls: 'border-[#E8C27A] bg-[#FFF4DC] text-[#7A4B00]' },
  matured: { label: 'Matured', cls: 'border-[#F0C9C4] bg-[#FDECEA] text-[#B3261E]' },
  closed: { label: 'Preclosed', cls: 'border-[#D6DDE3] bg-[#EEF2F5] text-[#3E4C57]' }
}
// Which tab an FD sits under: an FD closed BEFORE its maturity is Preclosed,
// one closed on or after it is Matured; maturing soon is still Active.
const tabOf = (f: Row): 'active' | 'matured' | 'closed' => {
  if (f.status === 'closed') {
    const m = String(f.maturity_date || '').slice(0, 10)
    const c = String(f.closed_date || '').slice(0, 10)
    return m && c && c >= m ? 'matured' : 'closed'
  }
  return f.status === 'matured' ? 'matured' : 'active'
}
// The row's own pill: a matured FD closed is 'Matured · closed'.
const pillOf = (f: Row): { label: string; cls: string } =>
  f.status === 'closed' && tabOf(f) === 'matured' ? { label: 'Matured · closed', cls: STATUS.closed.cls } : STATUS[f.status] || STATUS.active
const lbl = 'mb-1 block text-[10px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]'
const inp = 'h-9 w-full rounded-[4px] border border-[#C9DCCF] bg-white px-2.5 text-[13px] font-semibold outline-none focus:border-[#0B6B45] focus:ring-2 focus:ring-[#0B6B45]/15'

const canRenew = (f: Row): boolean => f.status !== 'closed' && f.days_left != null && n(f.days_left) <= 0

function AutoChip({ fd }: { fd: Row }): React.JSX.Element {
  return (
    <span className="mt-1 block whitespace-nowrap text-[10.5px] font-bold text-[#1B4E82]" title={`Renews itself on ${formatDate(String(fd.maturity_date))} for the same days and rate`}>
      <RefreshCw className="mr-0.5 inline h-3 w-3" /> Auto renew{fd.auto_renew === 'principal' ? ' · FD amount only' : ''}
    </span>
  )
}

function DaysChip({ fd }: { fd: Row }): React.JSX.Element | null {
  if (fd.status === 'closed') return null
  const d = n(fd.days_left)
  if (fd.days_left == null) return null
  const cls = d < 0 ? 'bg-[#FDECEA] text-[#B3261E]' : d <= 30 ? 'bg-[#FFF4DC] text-[#7A4B00]' : 'bg-[#EEF3EE] text-[#33473E]'
  return <span className={cn('whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-extrabold tabular-nums', cls)}>{d < 0 ? `${-d}d past` : d === 0 ? 'today' : `${d}d left`}</span>
}

/** The register. `lcs` feeds the LC picker; `onCount` tells the tab how many FDs are held. */
export function FixedDeposits({ lcs, onCount, onOpenLc }: { lcs: Row[]; onCount?: (k: number) => void; onOpenLc?: (lcId: number) => void }): React.JSX.Element {
  const [list, setList] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const [st, setSt] = useState<'all' | 'active' | 'matured' | 'closed'>('all')
  const colF = useColFilterStore()
  const [bank, setBank] = useState('all')
  const [open, setOpen] = useState<Set<number>>(new Set())
  const [form, setForm] = useState<Row | null>(null)
  const [lien, setLien] = useState<Row | null>(null)
  const [closing, setClosing] = useState<{ fd: Row; movement?: Row } | null>(null)
  const [renewing, setRenewing] = useState<Row | null>(null)
  const undoMove = (f: Row, m: Row): void => {
    if (window.confirm(`Undo this ${m.kind === 'renew' ? 'renewal' : 'release'} of ${f.fd_no}?${n(m.auto) ? ' Its auto renewal is switched off too.' : ''}`)) void act(() => window.api.fd.undo(n(m.id)), `${f.fd_no} put back`)
  }
  const [moving, setMoving] = useState<Row | null>(null)

  const load = useCallback(() => {
    window.api.fd
      .list()
      .then((r) => {
        setList(r)
        onCount?.(r.filter((x) => x.status !== 'closed').length)
      })
      .catch((e) => toast.error(errText(e)))
  }, [onCount])
  useEffect(load, [load])

  const all = list || []
  const banks = useMemo(() => [...new Set(all.map((f) => String(f.bank)))].sort(), [all])
  const pre = all.filter((f) => {
    if (st !== 'all' && tabOf(f) !== st) return false
    if (bank !== 'all' && String(f.bank) !== bank) return false
    const t = q.trim().toUpperCase()
    if (!t) return true
    return [f.fd_no, f.bank, f.note, ...(f.liens as Row[]).map((l) => l.lc_no)].some((x) => String(x || '').toUpperCase().includes(t))
  })
  // A funnel on every column, as the LC register has (pick values, sort).
  const fdCf = colFilter<Row>(colF, 'fd:register', pre, [
    { key: 'fd', get: (f) => String(f.fd_no || '') },
    { key: 'bank', get: (f) => String(f.bank || '') },
    { key: 'validity', get: (f) => (f.maturity_date ? formatDate(String(f.maturity_date)) : ''), sort: 'num' },
    { key: 'days', get: (f) => (f.days_left == null ? '' : String(f.days_left)), sort: 'num' },
    { key: 'rate', get: (f) => `${n(f.interest_pct)}%`, sort: 'num' },
    { key: 'amount', get: (f) => formatINR(n(f.amount)), sort: 'num' },
    { key: 'maturity', get: (f) => formatINR(n(f.maturity_value)), sort: 'num' },
    { key: 'lien', get: (f) => ((f.liens as Row[]) || []).filter((l) => l.active).map((l) => String(l.lc_no || '')) },
    { key: 'free', get: (f) => formatINR(n(f.free_amount)), sort: 'num' },
    { key: 'status', get: (f) => pillOf(f).label }
  ])
  const shown = fdCf.rows
  const held = all.filter((f) => f.status !== 'closed')
  const sum = (l: Row[], k: string): number => r2(l.reduce((t, f) => t + n(f[k]), 0))
  const soon = held.filter((f) => f.status === 'maturing')
  const due = held.filter((f) => f.status === 'matured')
  const counts: Record<string, number> = { all: all.length, active: 0, maturing: 0, matured: 0, closed: 0 }
  all.forEach((f) => (counts[tabOf(f)] = (counts[tabOf(f)] || 0) + 1))

  async function act(fn: () => Promise<unknown>, ok: string): Promise<void> {
    try {
      await fn()
      toast.success(ok)
      load()
    } catch (e) {
      toast.error(errText(e))
    }
  }
  const toggle = (id: number): void =>
    setOpen((p) => {
      const x = new Set(p)
      if (x.has(id)) x.delete(id)
      else x.add(id)
      return x
    })

  // Status colour on the row's left edge, as the LC / BD registers mark theirs.
  const EDGE: Record<string, string> = { active: '#12855A', maturing: '#E0A325', matured: '#D9534A', closed: '#A8B4BD' }
  const bandCap = 'text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#5A6B62]'
  const live = (l: Row[]): Row[] => l.filter((f) => f.status !== 'closed')
  return (
    <div className="overflow-hidden rounded-[6px] border border-[#D6E2D6] bg-white">
      {/* TITLE BAR — what this register is, how many, and the way in. */}
      <div className="flex flex-wrap items-center gap-3 border-b border-[#E4ECE3] bg-[#F7FAF6] px-4 py-3">
        <span className="flex h-8 w-8 items-center justify-center rounded-[4px] border border-[#D6E2D6] bg-white">
          <PiggyBank className="h-4 w-4 text-[#0B3D2E]" />
        </span>
        <span className="text-[12.5px] font-extrabold uppercase tracking-[.16em] text-[#0A1F17]">Fixed deposits</span>
        <span className="rounded-[3px] bg-[#EAF0E9] px-2 py-0.5 text-[11px] font-bold text-[#33473E]">
          {held.length} of {all.length} held
        </span>
        {due.length > 0 && (
          <span className="rounded-[3px] border border-[#F0C9C4] bg-[#FDF3F2] px-2 py-0.5 text-[11px] font-bold text-[#B3261E]">
            {due.length} matured · {formatINR(sum(due, 'amount'))}
          </span>
        )}
        {soon.length > 0 && (
          <span className="rounded-[3px] border border-[#E8C27A] bg-[#FFF8EA] px-2 py-0.5 text-[11px] font-bold text-[#7A4B00]">
            {soon.length} maturing in 30 days · {formatINR(sum(soon, 'amount'))}
          </span>
        )}
        <span className="ml-auto">
          <FdTdsRate />
        </span>
        <button
          type="button"
          onClick={() => setForm({ start_date: todayISO(), interest_payout: 'cumulative', bank_kind: 'own' })}
          className="flex h-[34px] items-center gap-1.5 rounded-[3px] bg-[#0B3D2E] px-3.5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38]"
        >
          <Plus className="h-4 w-4" /> New FD
        </button>
      </div>

      {/* FIGURE BAND */}
      <div className="grid grid-cols-2 border-b border-[#E4ECE3] lg:grid-cols-5">
        {[
          { k: 'Held in FDs', v: formatINR(sum(held, 'amount')), sub: `${held.length} FD${held.length === 1 ? '' : 's'}`, tone: 'text-[#0A1F17]' },
          { k: 'Under lien', v: formatINR(sum(held, 'lien_amount')), sub: `of ${formatINR(sum(held, 'amount'))}`, tone: 'text-[#1B4E82]' },
          { k: 'Free', v: formatINR(sum(held, 'free_amount')), sub: `of ${formatINR(sum(held, 'amount'))}`, tone: 'text-[#0B6B45]', band: 'bg-[#F3FAF5]' },
          { k: 'Interest till date', v: formatINR(sum(held, 'accrued')), sub: `${formatINR(sum(held, 'maturity_value'))} at maturity`, tone: 'text-[#8A5300]' },
          { k: 'Matured, not closed', v: formatINR(sum(due, 'amount')), sub: `${due.length} to renew or encash`, tone: due.length ? 'text-[#B3261E]' : 'text-[#9AAFA2]', band: due.length ? 'bg-[#FDF6F5]' : '' }
        ].map((t, i) => (
          <div key={t.k} className={cn('min-w-0 px-4 py-3.5', i > 0 && 'border-l border-[#E4ECE3]', i >= 2 && 'border-t border-[#E4ECE3] lg:border-t-0', t.band)}>
            <div className={bandCap}>{t.k}</div>
            <div className={cn('mt-1 truncate text-[19px] font-bold tabular-nums tracking-[-0.02em]', t.tone)}>{t.v}</div>
            <div className="mt-0.5 truncate text-[11px] font-semibold text-[#5A6B62]">{t.sub}</div>
          </div>
        ))}
      </div>

      {/* FILTERS */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E4ECE3] px-4 py-3">
        <span className="flex rounded-[5px] border border-[#CBDACB] bg-[#EDF2EC] p-[4px] shadow-[inset_0_1px_2px_rgba(10,31,23,.07)]">
          {(['all', 'active', 'matured', 'closed'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setSt(k)}
              className={cn(
                'flex h-[30px] items-center gap-1.5 rounded-[3px] px-[11px] text-[12px] font-extrabold uppercase tracking-[.04em]',
                st === k ? 'bg-[#0B3D2E] text-white shadow-sm' : 'text-[#5A6B62] hover:text-[#0A1F17]'
              )}
            >
              {k === 'all' ? 'All' : STATUS[k].label}
              <span className={cn('rounded-[2px] px-[5px] text-[10.5px] tabular-nums', st === k ? 'bg-[#C7F03F] text-[#0B3D2E]' : 'bg-white text-[#5A6B62]')}>{counts[k] || 0}</span>
            </button>
          ))}
        </span>
        <Select value={bank} onValueChange={setBank}>
          <SelectTrigger className="h-[38px] w-[220px] bg-white text-[12.5px] font-bold">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="max-h-64">
            <SelectItem value="all">All banks</SelectItem>
            {banks.map((b) => (
              <SelectItem key={b} value={b}>
                {b}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label className="flex h-[38px] min-w-[220px] flex-1 items-center gap-2 rounded-[4px] border border-[#C9DCCF] bg-white px-3">
          <Search className="h-4 w-4 text-[#5A6B62]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search FD no, bank, LC no…" className="min-w-0 flex-1 bg-transparent text-[13px] font-semibold outline-none" />
          {q && (
            <button type="button" onClick={() => setQ('')} aria-label="Clear">
              <X className="h-3.5 w-3.5 text-[#8CA396]" />
            </button>
          )}
        </label>
        {(st !== 'all' || bank !== 'all' || !!q.trim() || fdCf.active > 0 || !!fdCf.sorted) && (
          <button
            type="button"
            onClick={() => {
              setSt('all')
              setBank('all')
              setQ('')
              fdCf.clear()
              fdCf.clearSort()
            }}
            className="flex h-[38px] items-center gap-1.5 rounded-[4px] border border-[#C9DCCF] bg-white px-3 text-[12px] font-extrabold uppercase tracking-[.04em] text-[#B3261E] hover:bg-[#FDF3F2]"
          >
            <X className="h-3.5 w-3.5" /> Clear filters
          </button>
        )}
      </div>

      {/* REGISTER */}
      {list == null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-[#8CA396]" />
        </div>
      ) : !pre.length ? (
        <div className="py-14 text-center">
          <PiggyBank className="mx-auto h-9 w-9 text-[#A8B8AE]" />
          <div className="mt-2 text-[13px] font-bold text-[#33473E]">{all.length ? 'No FD in this view.' : 'No FD recorded yet.'}</div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1240px] border-collapse text-[12.5px]">
            <thead>
              {/* Grouped heads, as on the LC and BD registers. */}
              <tr className="bg-[#0A3328] text-[9px] font-extrabold uppercase tracking-[.16em] text-[#9FC7B0]">
                <th className="w-9" />
                <th colSpan={2} className="border-r border-white/10 px-3 py-1.5 text-left">The deposit</th>
                <th colSpan={3} className="border-r border-white/10 px-3 py-1.5 text-center">The term</th>
                <th colSpan={2} className="border-r border-white/10 px-3 py-1.5 text-center">Value</th>
                <th colSpan={2} className="border-r border-white/10 px-3 py-1.5 text-center text-[#C7F03F]">Security</th>
                <th colSpan={2} />
              </tr>
              <tr className="bg-[#0B3D2E] text-[11.5px] font-extrabold text-white">
                <th className="w-9" />
                <th className="px-3 py-2.5 text-left">{fdCf.head('fd', 'FD no', { onDark: true })}</th>
                <th className="border-r border-white/10 px-3 py-2.5 text-left">{fdCf.head('bank', 'Bank', { onDark: true })}</th>
                <th className="px-3 py-2.5 text-left">{fdCf.head('validity', 'Validity', { onDark: true })}</th>
                <th className="px-3 py-2.5 text-left">{fdCf.head('days', 'Days left', { onDark: true })}</th>
                <th className="border-r border-white/10 px-3 py-2.5 text-right">{fdCf.head('rate', 'Rate', { onDark: true, align: 'end' })}</th>
                <th className="px-3 py-2.5 text-right">{fdCf.head('amount', 'Amount', { onDark: true, align: 'end' })}</th>
                <th className="border-r border-white/10 px-3 py-2.5 text-right">{fdCf.head('maturity', 'At maturity', { onDark: true, align: 'end' })}</th>
                <th className="px-3 py-2.5 text-left">{fdCf.head('lien', 'Under lien', { onDark: true })}</th>
                <th className="border-r border-white/10 px-3 py-2.5 text-right text-[#C7F03F]">{fdCf.head('free', 'Free', { onDark: true, align: 'end' })}</th>
                <th className="px-3 py-2.5 text-left">{fdCf.head('status', 'Status', { onDark: true })}</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {/* TOTAL first, as the BD register reads. */}
              <tr className="border-b-2 border-[#C7F03F]/60 bg-[#EEF4EC] font-extrabold">
                <td />
                <td colSpan={5} className="px-3 py-3 text-[12.5px] uppercase tracking-[.08em] text-[#0A1F17]">
                  Total <span className="font-semibold normal-case tracking-normal text-[#5A6B62]">· {shown.length} FD{shown.length === 1 ? '' : 's'}</span>
                </td>
                <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">{formatINR(sum(shown, 'amount'))}</td>
                <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-[#33473E]">{formatINR(sum(live(shown), 'maturity_value'))}</td>
                <td className="whitespace-nowrap px-3 py-3 tabular-nums text-[#1B4E82]">{formatINR(sum(live(shown), 'lien_amount'))}</td>
                <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-[#0B6B45]">{formatINR(sum(live(shown), 'free_amount'))}</td>
                <td colSpan={2} />
              </tr>
              {shown.map((f) => {
                const id = n(f.id)
                const isOpen = open.has(id)
                const pct = n(f.amount) > 0 ? Math.min(100, (n(f.lien_amount) / n(f.amount)) * 100) : 0
                const lienLive = (f.liens as Row[]).filter((l) => l.active)
                const canLien = f.status !== 'closed' && f.status !== 'matured' && n(f.free_amount) > 0.004
                return (
                  <Fragment key={id}>
                    <tr
                      onClick={() => toggle(id)}
                      className={cn('cursor-pointer border-b border-[#EEF3EE] align-middle', isOpen ? 'bg-[#F3F8F2]' : 'hover:bg-[#FAFCF9]', f.status === 'closed' && 'text-[#8CA396]')}
                      style={{ boxShadow: `inset 3px 0 0 ${EDGE[f.status]}` }}
                    >
                      <td className="px-2 py-3.5 text-center">
                        <ChevronDown className={cn('mx-auto h-4 w-4 text-[#8CA396] transition-transform', isOpen && 'rotate-180')} />
                      </td>
                      <td className="px-3 py-3.5">
                        <div className="text-[13.5px] font-extrabold text-[#0A1F17]">{String(f.fd_no)}</div>
                        <span className={cn('mt-1 inline-block rounded-[3px] px-1.5 py-[1px] text-[9.5px] font-extrabold uppercase tracking-[.06em]', f.bank_kind === 'lc' ? 'bg-[#EAF0FA] text-[#1B4E82]' : 'bg-[#EAF0E9] text-[#33473E]')}>
                          {f.bank_kind === 'lc' ? 'LC bank' : 'Own bank'}
                        </span>
                      </td>
                      <td className="max-w-[220px] border-r border-[#EEF3EE] px-3 py-3.5">
                        <BankName bank={f.bank} />
                        {f.note && <div className="truncate text-[11px] text-[#7A8C82]">{String(f.note)}</div>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3.5 tabular-nums">
                        <div className="flex items-baseline gap-2">
                          <span className="w-[30px] text-[9.5px] font-extrabold tracking-[.1em] text-[#8CA396]">OP</span>
                          <span className="text-[#33473E]">{formatDate(String(f.start_date))}</span>
                        </div>
                        <div className="mt-0.5 flex items-baseline gap-2">
                          <span className="w-[30px] text-[9.5px] font-extrabold tracking-[.1em] text-[#8CA396]">MAT</span>
                          <span className="font-bold text-[#0A1F17]">{formatDate(String(f.maturity_date))}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        <DaysChip fd={f} />
                      </td>
                      <td className="border-r border-[#EEF3EE] px-3 py-3.5 text-right tabular-nums">
                        <div className="font-bold">{n(f.interest_pct)}%</div>
                        <div className="text-[10px] font-semibold text-[#8CA396]">{f.interest_payout === 'payout' ? 'paid out' : 'compounded quarterly'}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3.5 text-right text-[13.5px] font-extrabold tabular-nums text-[#0A1F17]">{formatINR(n(f.amount))}</td>
                      <td className="whitespace-nowrap border-r border-[#EEF3EE] px-3 py-3.5 text-right tabular-nums">
                        {f.status === 'closed' ? (
                          <span className="text-[#5A6B62]">{n(f.closed_amount) > 0 ? formatINR(n(f.closed_amount)) : '—'}</span>
                        ) : (
                          <>
                            <div className="font-semibold text-[#33473E]">{formatINR(n(f.maturity_value))}</div>
                            <div className="text-[10px] font-semibold text-[#8A5300]">+{formatINR(r2(n(f.maturity_value) - n(f.amount)))}</div>
                          </>
                        )}
                      </td>
                      <td className="min-w-[210px] px-3 py-3.5">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-[80px] flex-none overflow-hidden rounded-full bg-[#E4F0E6]">
                            <div className="h-full rounded-full bg-[#1B4E82]" style={{ width: `${pct}%` }} />
                          </div>
                          <span className="whitespace-nowrap font-bold tabular-nums text-[#1B4E82]">{n(f.lien_amount) > 0.004 ? formatINR(n(f.lien_amount)) : '—'}</span>
                        </div>
                        {lienLive.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {lienLive.map((l) => (
                              <button
                                key={String(l.id)}
                                type="button"
                                title={`Open ${String(l.lc_no || 'the LC')}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onOpenLc?.(n(l.lc_id))
                                }}
                                className={cn(
                                  'inline-flex items-center gap-0.5 rounded-[3px] border px-1.5 py-[1px] text-[10px] font-bold',
                                  n(l.over) > 0.004 ? 'border-[#F0C9C4] bg-[#FDF3F2] text-[#B3261E]' : 'border-[#C6DAF0] bg-[#F4F8FD] text-[#1B4E82] hover:border-[#1B4E82] hover:bg-[#EAF1FB]'
                                )}
                              >
                                <Lock className="h-2.5 w-2.5" /> {String(l.lc_no || `LC #${l.lc_id}`)} <ArrowUpRight className="h-2.5 w-2.5" />
                              </button>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap border-r border-[#EEF3EE] bg-[#F7FBF8] px-3 py-3.5 text-right text-[13.5px] font-extrabold tabular-nums text-[#0B6B45]">
                        {f.status === 'closed' ? '—' : formatINR(n(f.free_amount))}
                      </td>
                      <td className="px-3 py-3.5">
                        <span className={cn('whitespace-nowrap rounded-[3px] border px-2 py-0.5 text-[10.5px] font-extrabold uppercase tracking-[.04em]', pillOf(f).cls)}>{pillOf(f).label}</span>
                        {f.auto_renew && f.status !== 'closed' && <AutoChip fd={f} />}
                        {canRenew(f) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setRenewing(f)
                            }}
                            className="mt-1.5 flex items-center gap-1 rounded-[3px] bg-[#0B3D2E] px-2 py-1 text-[11px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38]"
                          >
                            <RefreshCw className="h-3 w-3" /> Renew
                          </button>
                        )}
                      </td>
                      <td className="px-3 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                        {/* Every action in the one menu. */}
                        <span className="inline-flex justify-end">
                          <RowActions
                            actions={[
                              {
                                label: 'Lien — put against an LC',
                                icon: Link2,
                                disabled: !canLien,
                                disabledReason: f.status === 'matured' ? 'Matured — cannot secure an LC' : 'Nothing free on it',
                                onClick: () => setLien({ fd_id: id, amount: String(n(f.free_amount)), date: todayISO() })
                              },
                              {
                                label: 'Edit',
                                icon: Pencil,
                                onClick: () => setForm({ ...f, amount: String(f.amount), interest_pct: String(f.interest_pct), maturity_amount: f.maturity_amount ? String(f.maturity_amount) : '' })
                              },
                              {
                                label: 'Move to other company',
                                icon: ArrowRightLeft,
                                disabled: lienLive.length > 0,
                                disabledReason: 'Under lien — release it first',
                                onClick: () => setMoving(f)
                              },
                              f.status === 'closed'
                                ? { label: 'Reopen', icon: RotateCcw, onClick: () => void act(() => window.api.fd.reopen(id), `${f.fd_no} reopened`) }
                                : { label: 'Release part / close', icon: CheckCircle2, onClick: () => setClosing({ fd: f }) },
                              {
                                label: 'Renew',
                                icon: RefreshCw,
                                disabled: !canRenew(f),
                                disabledReason: f.status === 'closed' ? 'Closed' : `From its maturity day, ${formatDate(String(f.maturity_date))}`,
                                onClick: () => setRenewing(f)
                              },
                              {
                                label: 'Delete',
                                icon: Trash2,
                                danger: true,
                                onClick: () => {
                                  if (window.confirm(deleteAsk(f))) void act(() => window.api.fd.remove(id), `${f.fd_no} deleted`)
                                }
                              }
                            ]}
                          />
                        </span>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-[#F3F8F2]">
                        <td />
                        <td colSpan={11} className="px-2 pb-3 pt-0">
                          <div className="grid gap-3 lg:grid-cols-[1fr_2fr]">
                            <div className="rounded-[6px] border border-[#DCE6DC] bg-white px-4 py-3 text-[12px]">
                              <div className="mb-2 text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#7A8C82]">The deposit</div>
                              {[
                                ['Interest', `${n(f.interest_pct)}% · ${f.interest_payout === 'payout' ? 'paid out' : 'compounded quarterly'}`],
                                ['Interest till date', formatINR(n(f.accrued))],
                                ['At maturity', `${formatINR(n(f.maturity_value))}${n(f.maturity_amount) > 0 ? ' (bank figure)' : ''}`],
                                ...(f.closed_date ? [[tabOf(f) === 'closed' ? 'Preclosed' : 'Closed at maturity', `${formatDate(String(f.closed_date))}${n(f.closed_amount) > 0 ? ` · ${formatINR(n(f.closed_amount))} received` : ''}`]] : []),
                                ...(f.note ? [['Note', String(f.note)]] : [])
                              ].map(([k, v]) => (
                                <div key={k} className="flex justify-between gap-3 border-t border-[#F1F5F0] py-1 first:border-t-0">
                                  <span className="text-[#5A6B62]">{k}</span>
                                  <span className="text-right font-bold tabular-nums text-[#0A1F17]">{v}</span>
                                </div>
                              ))}
                            </div>
                            <div className="overflow-hidden rounded-[6px] border border-[#DCE6DC] bg-white">
                              <div className="flex items-center gap-2 border-b border-[#EEF3EE] px-4 py-2">
                                <Lock className="h-3.5 w-3.5 text-[#1B4E82]" />
                                <span className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#1B4E82]">Liens</span>
                                <span className="ml-auto text-[11px] font-semibold text-[#7A8C82]">a lien releases when its LC is repaid, preclosed or rejected</span>
                              </div>
                              {!(f.liens as Row[]).length ? (
                                <div className="px-4 py-4 text-[12px] font-semibold text-[#7A8C82]">Not put against any LC yet.</div>
                              ) : (
                                <table className="w-full text-[12px]">
                                  <thead className="text-[9px] font-extrabold uppercase tracking-[.1em] text-[#7A8C82]">
                                    <tr>
                                      <th className="px-4 py-1.5 text-left">LC</th>
                                      <th className="px-2 py-1.5 text-left">Marked</th>
                                      <th className="px-2 py-1.5 text-right">Amount</th>
                                      <th className="px-2 py-1.5 text-left">State</th>
                                      <th className="px-4 py-1.5" />
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {(f.liens as Row[]).map((l) => (
                                      <tr key={String(l.id)} className="border-t border-[#F1F5F0]">
                                        <td className="px-4 py-1.5">
                                          <button
                                            type="button"
                                            onClick={() => onOpenLc?.(n(l.lc_id))}
                                            title={`Open ${String(l.lc_no || 'the LC')}`}
                                            className="inline-flex items-center gap-1 font-extrabold text-[#1B4E82] hover:underline"
                                          >
                                            {String(l.lc_no || `LC #${l.lc_id}`)} <ArrowUpRight className="h-3 w-3" />
                                          </button>
                                          <div className="text-[10.5px] text-[#7A8C82]">
                                            {String(l.lc_bank || '')}
                                            {l.lc_maturity ? ` · matures ${formatDate(String(l.lc_maturity))}` : ''}
                                          </div>
                                        </td>
                                        <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{l.marked_date ? formatDate(String(l.marked_date)) : '—'}</td>
                                        <td className="whitespace-nowrap px-2 py-1.5 text-right font-bold tabular-nums">
                                          {formatINR(n(l.amount))}
                                          {n(l.over) > 0.004 && <span className="block text-[10px] font-extrabold text-[#B3261E]">{formatINR(n(l.over))} over the margin</span>}
                                        </td>
                                        <td className="px-2 py-1.5">
                                          {l.active ? (
                                            <span className="inline-flex items-center gap-1 rounded-full border border-[#C6DAF0] bg-[#F4F8FD] px-2 py-0.5 text-[10.5px] font-extrabold text-[#1B4E82]">
                                              <Lock className="h-3 w-3" /> In force
                                            </span>
                                          ) : (
                                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#5A6B62]">
                                              <Unlock className="h-3 w-3" /> Released{l.released_on ? ` ${formatDate(String(l.released_on))}` : ''}
                                              {l.why && l.why !== 'released' ? ` · ${l.why}` : ''}
                                            </span>
                                          )}
                                        </td>
                                        <td className="whitespace-nowrap px-4 py-1.5 text-right">
                                          {l.active && n(l.over) > 0.004 && (
                                            <button
                                              type="button"
                                              title={`The LC needs ${formatINR(n(l.lc_margin))} margin — this holds ${formatINR(n(l.over))} more`}
                                              onClick={() => void act(() => window.api.fd.trimLien(n(l.id)), `Lien trimmed to the LC's margin — ${formatINR(n(l.over))} freed`)}
                                              className="mr-1 rounded-[4px] border border-[#F0C9C4] bg-[#FDF3F2] px-2 py-0.5 text-[11px] font-extrabold text-[#B3261E] hover:bg-[#FDECEA]"
                                            >
                                              Trim to margin
                                            </button>
                                          )}
                                          {l.active && (
                                            <button
                                              type="button"
                                              onClick={() => window.confirm(`Release ${formatINR(n(l.amount))} of ${f.fd_no} from ${l.lc_no}?`) && void act(() => window.api.fd.releaseLien(n(l.id)), 'Lien released')}
                                              className="mr-1 rounded-[4px] border border-[#C9DCCF] bg-white px-2 py-0.5 text-[11px] font-bold text-[#33473E] hover:bg-[#F0F8F3]"
                                            >
                                              Release
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            title="Remove — marked by mistake"
                                            aria-label="Remove lien"
                                            onClick={() => window.confirm(`Remove this lien (${l.lc_no}) altogether?`) && void act(() => window.api.fd.deleteLien(n(l.id)), 'Lien removed')}
                                            className="rounded-[4px] border border-[#F0C9C4] bg-white px-1.5 py-0.5 text-[#B3261E] hover:bg-[#FDECEA]"
                                          >
                                            <Trash2 className="inline h-3 w-3" />
                                          </button>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </div>
                            <FdHistory fd={f} onTie={(m) => setClosing({ fd: f, movement: m })} onUndo={(m) => undoMove(f, m)} />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {form && <FdForm init={form} lcs={lcs} onClose={() => setForm(null)} onSaved={() => { setForm(null); load() }} />}
      {lien && <LienDialog init={lien} fds={all} lcs={lcs} onClose={() => setLien(null)} onSaved={() => { setLien(null); load() }} />}
      {moving && <MoveFdDialog fd={moving} onClose={() => setMoving(null)} onMoved={() => { setMoving(null); load() }} />}
      {closing && <FdReleaseDialog fd={closing.fd} movement={closing.movement} onClose={() => setClosing(null)} onDone={() => { setClosing(null); load() }} />}
      {renewing && <RenewFdDialog fd={renewing} onClose={() => setRenewing(null)} onDone={() => { setRenewing(null); load() }} />}
    </div>
  )
}

/** Move an FD to the other company, confirmed with the user's own 4-digit PIN (set here the first time). */
function MoveFdDialog({ fd, onClose, onMoved }: { fd: Row; onClose: () => void; onMoved: () => void }): React.JSX.Element {
  const { companies } = useCompany()
  const others = companies.filter((c) => c.active && Number(c.id) !== n(fd.company_id))
  const [to, setTo] = useState(others.length === 1 ? String(others[0].id) : '')
  const [hasPin, setHasPin] = useState<boolean | null>(null)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    window.api.fd
      .pinStatus()
      .then((r) => setHasPin(r.set))
      .catch(() => setHasPin(true))
  }, [])
  const digits = (v: string): string => v.replace(/\D/g, '').slice(0, 4)
  const ready = !!to && pin.length === 4 && (hasPin || pin2 === pin)
  async function go(): Promise<void> {
    setBusy(true)
    try {
      if (!hasPin) {
        await window.api.fd.setPin({ pin })
        setHasPin(true)
      }
      await window.api.fd.move({ id: n(fd.id), company_id: Number(to), pin })
      toast.success(`${String(fd.fd_no)} moved to ${String(others.find((c) => String(c.id) === to)?.name || 'the other company')}`)
      onMoved()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-[420px] p-0">
        <div className="bg-[#0B3D2E] px-5 py-3.5 text-white">
          <div className="text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#C7F03F]">Fixed deposit</div>
          <DialogTitle className="text-[16px] font-extrabold text-white">Move {String(fd.fd_no)} to another company</DialogTitle>
        </div>
        <div className="space-y-3 px-5 py-4">
          <div>
            <span className={lbl}>Move to</span>
            <Select value={to} onValueChange={setTo}>
              <SelectTrigger className="h-9">
                <SelectValue placeholder="Choose the company" />
              </SelectTrigger>
              <SelectContent>
                {others.map((c) => (
                  <SelectItem key={String(c.id)} value={String(c.id)}>
                    {String(c.name)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {hasPin === false && (
            <div className="rounded-[5px] border border-[#C6DAF0] bg-[#F4F8FD] px-3 py-2 text-[11.5px] font-semibold text-[#1B4E82]">
              First time: choose your own 4-digit PIN. You will type it every time you move an FD.
            </div>
          )}
          <div className={cn('grid gap-3', hasPin === false && 'grid-cols-2')}>
            <div>
              <span className={lbl}>{hasPin === false ? 'New PIN' : 'Your PIN'}</span>
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                aria-label={hasPin === false ? 'New PIN' : 'Your PIN'}
                value={pin}
                onChange={(e) => setPin(digits(e.target.value))}
                placeholder="••••"
                className={cn(inp, 'tracking-[.4em]')}
              />
            </div>
            {hasPin === false && (
              <div>
                <span className={lbl}>Type it again</span>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  aria-label="Type the PIN again"
                  value={pin2}
                  onChange={(e) => setPin2(digits(e.target.value))}
                  placeholder="••••"
                  className={cn(inp, 'tracking-[.4em]')}
                />
              </div>
            )}
          </div>
          <div className="text-[11px] font-semibold text-[#7A8C82]">The FD goes to the other company. A lien must be released first; no voucher is posted.</div>
        </div>
        <div className="flex justify-end gap-2 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
          <button type="button" onClick={onClose} className="h-9 rounded-[5px] border border-[#C9DCCF] bg-white px-4 text-[12px] font-extrabold text-[#33473E]">
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !ready || hasPin == null}
            onClick={() => void go()}
            className="flex h-9 items-center gap-1.5 rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38] disabled:opacity-50"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} <ArrowRightLeft className="h-3.5 w-3.5" /> Move FD
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The bank vouchers an FD's money can be tied to: ticked ones are what the bank credited. */
function CreditPicker({ fdId, liens, date, movementId, picked, onPick }: { fdId: number; liens: Row[]; date: string; movementId?: number; picked: Set<number>; onPick: (ids: Set<number>, all: Row[]) => void }): React.JSX.Element {
  const [list, setList] = useState<Row[] | null>(null)
  const [others, setOthers] = useState(false)
  const [q, setQ] = useState('')
  useEffect(() => {
    let live = true
    window.api.fd
      .voucherChoices({ fd_id: fdId, date, movement_id: movementId })
      .then((r) => live && setList(r))
      .catch((e) => {
        if (!live) return
        setList([])
        toast.error(errText(e))
      })
    return () => {
      live = false
    }
  }, [fdId, date, movementId])
  const t = q.trim().toUpperCase().replace(/,/g, '')
  // An entry for exactly what one LC held of this FD is almost surely that part coming back.
  const heldFor = (e: Row): Row | undefined => (e.same_bank && n(e.principal) > 0 ? liens.find((l) => Math.abs(n(l.amount) - n(e.principal)) < 1) : undefined)
  const shown = (list || [])
    .filter((e) => picked.has(n(e.entry_id)) || ((others || e.is_fd) && (!t || [e.vch_no, e.bank_amount, e.bank, ...(e.against as string[])].some((x) => String(x ?? '').toUpperCase().includes(t)))))
    .sort((a, b) => Number(!!heldFor(b)) - Number(!!heldFor(a)))
  return (
    <div className="overflow-hidden rounded-[5px] border border-[#C9DCCF]">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E4ECE3] bg-[#F7FAF6] px-3 py-2">
        <span className="text-[10px] font-extrabold uppercase tracking-[.1em] text-[#33473E]">Bank entries already in the books</span>
        <label className="ml-auto flex items-center gap-1.5 text-[11px] font-bold text-[#5A6B62]">
          <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} /> show other credits
        </label>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search amount or voucher no" aria-label="Search bank entries" className={cn(inp, 'h-8 text-[12px]')} />
      </div>
      <div className="max-h-[210px] overflow-y-auto">
        {list == null ? (
          <div className="flex justify-center py-5">
            <Loader2 className="h-4 w-4 animate-spin text-[#8CA396]" />
          </div>
        ) : !shown.length ? (
          <div className="px-3 py-4 text-[12px] font-semibold text-[#7A8C82]">No FD entry near this date. Bring in the bank statement as usual — you can save now and tie the entry later.</div>
        ) : (
          shown.map((e) => {
            const id = n(e.entry_id)
            const on = picked.has(id)
            return (
              <label key={id} className={cn('flex cursor-pointer items-center gap-2.5 border-b border-[#F1F5F0] px-3 py-1.5 last:border-b-0', on ? 'bg-[#E9F5EE]' : 'hover:bg-[#FAFCF9]')}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => {
                    const x = new Set(picked)
                    if (on) x.delete(id)
                    else x.add(id)
                    onPick(x, list)
                  }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-bold text-[#0A1F17]">
                    {formatDate(String(e.entry_date))} · <span className="capitalize">{String(e.vch_type).toLowerCase()}</span> {String(e.vch_no || '')}
                  </span>
                  <span className="block truncate text-[10.5px] font-semibold text-[#7A8C82]" title={`${(e.against as string[]).join(', ')} · ${String(e.bank || '')}`}>
                    {(e.against as string[]).join(', ')} · {String(e.bank || '')}
                  </span>
                </span>
                {heldFor(e) && <span className="whitespace-nowrap rounded-[3px] bg-[#E1F0E7] px-1.5 py-0.5 text-[10px] font-extrabold text-[#0B6B45]">Held for LC {String(heldFor(e)?.lc_no || '')}</span>}
                <span className={cn('whitespace-nowrap text-[12.5px] font-extrabold tabular-nums', n(e.bank_amount) < 0 ? 'text-[#B3261E]' : 'text-[#0B6B45]')}>
                  {n(e.bank_amount) < 0 ? '−' : '+'}
                  {formatINR(Math.abs(n(e.bank_amount)))}
                </span>
              </label>
            )
          })
        )}
      </div>
    </div>
  )
}

/** Whether what the bank credited is what the FD should have given. */
function Squared({ expected, credited, any }: { expected: number; credited: number; any: boolean }): React.JSX.Element {
  const diff = r2(credited - expected)
  const ok = any && Math.abs(diff) < 0.5
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 py-0.5 text-[10.5px] font-extrabold', ok ? STATUS.active.cls : any ? STATUS.matured.cls : STATUS.maturing.cls)}>
      {ok ? 'Squared up with bank' : any ? `Bank ${diff > 0 ? 'more' : 'less'} by ${formatINR(Math.abs(diff))}` : 'Bank entry not tied'}
    </span>
  )
}

const dialogTop = (small: string, title: string): React.JSX.Element => (
  <div className="flex-none bg-[#0B3D2E] px-5 py-3.5 text-white">
    <div className="text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#C7F03F]">{small}</div>
    <DialogTitle className="text-[16px] font-extrabold text-white">{title}</DialogTitle>
  </div>
)
const dialogBox = 'flex max-h-[94dvh] w-[96vw] max-w-[600px] flex-col gap-0 overflow-hidden p-0 [&>button]:!text-white'

/** The TDS % on FD interest, for this company: shows it, and changes it in a small window. */
function FdTdsRate({ onRate }: { onRate?: (pct: number) => void }): React.JSX.Element {
  const { companies, companyId } = useCompany()
  const [pct, setPct] = useState<number | null>(null)
  const [edit, setEdit] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const got = useCallback(
    (p: number): void => {
      setPct(p)
      onRate?.(p)
    },
    [onRate]
  )
  useEffect(() => {
    window.api.fd
      .tdsPct()
      .then((r) => got(r.pct))
      .catch((e) => toast.error(errText(e)))
  }, [got, companyId])
  async function save(): Promise<void> {
    setBusy(true)
    try {
      const r = await window.api.fd.setTdsPct(n(edit))
      got(r.pct)
      setEdit(null)
      toast.success(r.pct ? `TDS on FD interest set to ${r.pct}%` : 'TDS on FD interest switched off')
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={pct == null}
        onClick={() => setEdit(pct ? String(pct) : '')}
        title="The TDS % the bank cuts on FD interest — used to work out the TDS when an FD is closed or released"
        className="flex h-[34px] items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[#C9DCCF] bg-white px-3 text-[12px] font-extrabold text-[#33473E] hover:bg-[#F0F8F3] disabled:opacity-50"
      >
        <Pencil className="h-3.5 w-3.5" /> {pct ? `TDS ${pct}%` : 'Set TDS %'}
      </button>
      <Dialog open={edit != null} onOpenChange={(o) => !o && !busy && setEdit(null)}>
        <DialogContent className="max-w-[380px] gap-0 overflow-hidden p-0 [&>button]:!text-white">
          {dialogTop('Fixed deposits', 'TDS on FD interest')}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            <div className="space-y-2 px-5 py-4">
              <label>
                <span className={lbl}>TDS % · {String(companies.find((c) => Number(c.id) === companyId)?.name || 'this company')}</span>
                <input autoFocus inputMode="decimal" value={edit ?? ''} onChange={(e) => setEdit(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" className={cn(inp, 'text-right tabular-nums')} />
              </label>
              <div className="text-[11.5px] font-semibold text-[#5A6B62]">Used when an FD is closed or released: TDS = interest × this %. FDs already closed do not change. Leave it blank or 0 to type the TDS yourself.</div>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
              <button type="button" onClick={() => setEdit(null)} className="h-9 rounded-[5px] border border-[#C9DCCF] bg-white px-4 text-[12px] font-extrabold text-[#33473E]">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="flex h-9 items-center gap-1.5 rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38] disabled:opacity-50">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}

/**
 * Money back from an FD: part of it (the rest carries on) or the whole (closes
 * it), tied to the bank entries already in the books. With `movement`, only
 * ties the entries of a release recorded earlier. Nothing is posted.
 */
function FdReleaseDialog({ fd, movement, onClose, onDone }: { fd: Row; movement?: Row; onClose: () => void; onDone: () => void }): React.JSX.Element {
  // One held against LCs usually comes back LC by LC, so it opens on Part.
  const [part, setPart] = useState((fd.liens as Row[]).length > 0)
  const [date, setDate] = useState(() => String(movement?.move_date || (n(fd.days_left) < 0 && fd.maturity_date) || todayISO()).slice(0, 10))
  // The day the entries are looked up around; ticking one moves the release date, not the list.
  const [near, setNear] = useState(date)
  const [v, setV] = useState(() => (part ? { principal: '', interest: '', tds: '' } : { principal: String(n(fd.amount)), interest: String(r2(n(fd.maturity_value) - n(fd.amount)) || ''), tds: '' }))
  const [picked, setPicked] = useState<Set<number>>(() => new Set(((movement?.entries as Row[]) || []).map((e) => n(e.entry_id))))
  const [bank, setBank] = useState(n(movement?.credited))
  const liens = (fd.liens as Row[]).filter((l) => l.active)
  const [off, setOff] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  const num = (s: string): string => s.replace(/[^0-9.]/g, '')
  // TDS worked out at the company's %, until it is typed or a bank entry says what was cut.
  const [rate, setRate] = useState(0)
  const [auto, setAuto] = useState(true)
  const autoOn = auto && rate > 0
  const tds = autoOn ? String(r2((n(v.interest) * rate) / 100) || '') : v.tds
  const expected = movement ? n(movement.expected) : r2(n(v.principal) + n(v.interest) - n(tds))
  const left = r2(n(fd.amount) - n(v.principal))
  function pick(ids: Set<number>, all: Row[]): void {
    setPicked(ids)
    const on = all.filter((e) => ids.has(n(e.entry_id)))
    const sum = (k: string): number => r2(on.reduce((t, e) => t + n(e[k]), 0))
    setBank(sum('bank_amount'))
    if (movement || !on.length) return
    // The entries say what it was: fill the figures from them.
    const p = sum('principal')
    setDate(String((on.find((e) => n(e.principal) > 0) || on[0]).entry_date))
    setV((x) => ({ principal: p > 0 ? String(p) : x.principal, interest: String(Math.max(0, sum('interest')) || ''), tds: String(Math.max(0, sum('tds')) || '') }))
    if (Math.abs(sum('interest')) + Math.abs(sum('tds')) > 0.004) setAuto(false)
    if (p > 0) setPart(p < n(fd.amount) - 0.004)
    // The bank gave back exactly what one LC held: that is the lien that came off.
    const same = liens.filter((l) => Math.abs(n(l.amount) - p) < 1)
    if (p > n(fd.free_amount) + 0.004 && same.length === 1) setOff(new Set([n(same[0].id)]))
  }
  async function save(): Promise<void> {
    setBusy(true)
    try {
      if (movement) await window.api.fd.linkEntries({ movement_id: n(movement.id), entry_ids: [...picked] })
      else await window.api.fd.release({ id: n(fd.id), date, principal: n(v.principal), interest: n(v.interest), tds: n(tds), entry_ids: [...picked], lien_ids: [...off] })
      toast.success(movement ? 'Bank entries saved' : left > 0.004 ? `${formatINR(n(v.principal))} of ${fd.fd_no} released — ${formatINR(left)} carries on` : `${fd.fd_no} closed`)
      onDone()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={dialogBox}>
        {dialogTop('Fixed deposit', movement ? `Bank entry for ${String(fd.fd_no)}` : `Release / close ${String(fd.fd_no)}`)}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {!movement && (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex h-9 rounded-[4px] border border-[#C9DCCF] p-0.5">
                  {[true, false].map((k) => (
                    <button
                      key={String(k)}
                      type="button"
                      aria-pressed={part === k}
                      onClick={() => {
                        setPart(k)
                        setV((x) => ({ ...x, principal: k ? '' : String(n(fd.amount)), interest: k ? '' : String(r2(n(fd.maturity_value) - n(fd.amount)) || '') }))
                      }}
                      className={cn('rounded-[3px] px-3 text-[12px] font-extrabold', part === k ? 'bg-[#0B3D2E] text-white' : 'text-[#33473E] hover:bg-[#F0F8F3]')}
                    >
                      {k ? 'Part released' : 'Whole FD'}
                    </button>
                  ))}
                </div>
                <div className="min-w-[170px] flex-1">
                  <span className={lbl}>Released on</span>
                  <DatePicker value={date} onChange={(d) => { if (d) { setDate(d); setNear(d) } }} />
                </div>
              </div>
            </>
          )}
          <CreditPicker fdId={n(fd.id)} liens={fd.liens as Row[]} date={near} movementId={n(movement?.id) || undefined} picked={picked} onPick={pick} />
          {!movement && liens.length > 0 && (
            <div className="overflow-hidden rounded-[5px] border border-[#C9DCCF]">
              <div className="border-b border-[#E4ECE3] bg-[#F7FAF6] px-3 py-2 text-[10px] font-extrabold uppercase tracking-[.1em] text-[#33473E]">Held against — tick the LC whose lien the bank released</div>
              {liens.map((l) => {
                const id = n(l.id)
                return (
                  <label key={id} className={cn('flex cursor-pointer items-center gap-2.5 border-b border-[#F1F5F0] px-3 py-1.5 text-[12px] last:border-b-0', off.has(id) ? 'bg-[#E9F5EE]' : 'hover:bg-[#FAFCF9]')}>
                    <input
                      type="checkbox"
                      checked={off.has(id)}
                      onChange={() => {
                        const x = new Set(off)
                        if (!x.delete(id)) x.add(id)
                        setOff(x)
                        // No bank entry said how much: what the ticked liens held is the part that came back.
                        if (part && !picked.size) setV((p) => ({ ...p, principal: String(r2(liens.filter((y) => x.has(n(y.id))).reduce((t, y) => t + n(y.amount), 0)) || '') }))
                      }}
                    />
                    <span className="min-w-0 flex-1 truncate font-bold text-[#0A1F17]">
                      {String(l.lc_no || `LC #${l.lc_id}`)}
                      {l.lc_maturity && <span className="font-semibold text-[#7A8C82]"> · due {formatDate(String(l.lc_maturity))}</span>}
                    </span>
                    <b className="tabular-nums text-[#0A1F17]">{formatINR(n(l.amount))}</b>
                  </label>
                )
              })}
            </div>
          )}
          {!movement && (
            <div className="grid grid-cols-3 gap-3">
              {(
                [
                  ['principal', 'FD amount back *'],
                  ['interest', 'Interest'],
                  ['tds', 'TDS cut']
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  <span className={lbl}>{label}</span>
                  <input inputMode="decimal" readOnly={k === 'principal' && !part} value={k === 'tds' ? tds : v[k]} onChange={(e) => { if (k === 'tds') setAuto(false); setV((x) => ({ ...x, [k]: num(e.target.value) })) }} placeholder="0.00" className={cn(inp, 'text-right tabular-nums read-only:bg-[#F1F5EF]')} />
                </label>
              ))}
            </div>
          )}
          {!movement && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className={cn('flex items-center gap-2 text-[12px] font-bold text-[#33473E]', rate > 0 ? 'cursor-pointer' : 'opacity-60')}>
                <input
                  type="checkbox"
                  disabled={!(rate > 0)}
                  checked={autoOn}
                  onChange={(e) => {
                    // Switched off, the worked-out figure stays in the box to be corrected.
                    if (!e.target.checked) setV((x) => ({ ...x, tds }))
                    setAuto(e.target.checked)
                  }}
                />
                {rate > 0 ? `Work out TDS at ${rate}% of the interest` : 'Work out TDS — set the % first'}
              </label>
              <FdTdsRate onRate={setRate} />
            </div>
          )}
          <div className="space-y-1 rounded-[5px] border border-[#DCE6DC] bg-[#F7FAF6] px-3 py-2 text-[12px] font-semibold text-[#5A6B62]">
            <div className="flex justify-between">
              <span>Should reach the bank</span>
              <b className="tabular-nums text-[#0A1F17]">{formatINR(expected)}</b>
            </div>
            <div className="flex justify-between">
              <span>Bank entries ticked ({picked.size})</span>
              <b className="tabular-nums text-[#0A1F17]">{formatINR(bank)}</b>
            </div>
            <div className="flex items-center justify-between">
              <span>{movement ? '' : `Left in the FD: ${formatINR(Math.max(0, left))}`}</span>
              <Squared expected={expected} credited={bank} any={picked.size > 0} />
            </div>
          </div>
          <div className="text-[11px] font-semibold text-[#7A8C82]">No voucher is posted — the money is already in the books through the bank statement. This ties it to the FD.</div>
        </div>
        <div className="flex flex-none justify-end gap-2 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
          <button type="button" onClick={onClose} className="h-9 rounded-[5px] border border-[#C9DCCF] bg-white px-4 text-[12px] font-extrabold text-[#33473E]">
            Cancel
          </button>
          <button
            type="button"
            data-ctrl-a
            disabled={busy || (!movement && !(n(v.principal) > 0))}
            onClick={() => void save()}
            className="flex h-9 items-center gap-1.5 rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38] disabled:opacity-50"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} {movement ? 'Save' : left > 0.004 ? 'Release part' : 'Close FD'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

const plusDays = (d: string, k: number): string => {
  const x = new Date(`${d}T00:00:00`)
  x.setDate(x.getDate() + k)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}
const dayGap = (a: string, b: string): number => Math.round((new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86400000)

/** Renew an FD by hand on or after its maturity day: same FD, new term. */
function RenewFdDialog({ fd, onClose, onDone }: { fd: Row; onClose: () => void; onDone: () => void }): React.JSX.Element {
  const start0 = String(fd.maturity_date).slice(0, 10)
  const cumulative = fd.interest_payout !== 'payout'
  const [f, setF] = useState<Row>(() => ({
    fd_no: fd.fd_no,
    amount: String(cumulative ? n(fd.maturity_value) : n(fd.amount)),
    start_date: start0,
    maturity_date: plusDays(start0, dayGap(String(fd.start_date).slice(0, 10), start0)),
    interest_pct: String(n(fd.interest_pct)),
    maturity_amount: ''
  }))
  const [busy, setBusy] = useState(false)
  const set = (p: Row): void => setF((x) => ({ ...x, ...p }))
  const num = (s: string): string => s.replace(/[^0-9.]/g, '')
  async function save(): Promise<void> {
    setBusy(true)
    try {
      await window.api.fd.renew({ ...f, id: n(fd.id) })
      toast.success(`${f.fd_no} renewed till ${formatDate(String(f.maturity_date))}`)
      onDone()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className={dialogBox}>
        {dialogTop('Fixed deposit', `Renew ${String(fd.fd_no)}`)}
        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          <div className="rounded-[5px] border border-[#DCE6DC] bg-[#F7FAF6] px-3 py-2 text-[12px] font-semibold text-[#5A6B62]">
            Matured {formatDate(start0)} · {formatINR(n(fd.amount))} became <b className="text-[#0A1F17]">{formatINR(n(fd.maturity_value))}</b>
            {n(fd.maturity_amount) > 0 ? ' (bank figure)' : ' (worked out)'}
          </div>
          <div className="flex w-fit rounded-[4px] border border-[#C9DCCF] p-0.5">
            {(
              [
                ['With interest', n(fd.maturity_value)],
                ['FD amount only', n(fd.amount)]
              ] as const
            ).map(([label, amt]) => (
              <button key={label} type="button" aria-pressed={n(f.amount) === amt} onClick={() => set({ amount: String(amt) })} className={cn('h-8 rounded-[3px] px-3 text-[12px] font-extrabold', n(f.amount) === amt ? 'bg-[#0B3D2E] text-white' : 'text-[#33473E] hover:bg-[#F0F8F3]')}>
                {label}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className={lbl}>FD No</span>
              <input value={String(f.fd_no)} onChange={(e) => set({ fd_no: e.target.value })} className={inp} />
            </label>
            <label>
              <span className={lbl}>Renewed amount *</span>
              <input inputMode="decimal" value={String(f.amount)} onChange={(e) => set({ amount: num(e.target.value) })} className={cn(inp, 'text-right tabular-nums')} />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <span className={lbl}>New start date</span>
              <DatePicker value={String(f.start_date)} min={start0} onChange={(d) => d && set({ start_date: d, maturity_date: plusDays(d, Math.max(1, dayGap(String(f.start_date), String(f.maturity_date)))) })} />
            </div>
            <label>
              <span className={lbl}>Days</span>
              <input inputMode="numeric" value={String(dayGap(String(f.start_date), String(f.maturity_date)))} onChange={(e) => n(e.target.value.replace(/\D/g, '')) > 0 && set({ maturity_date: plusDays(String(f.start_date), n(e.target.value.replace(/\D/g, ''))) })} className={cn(inp, 'text-right tabular-nums')} />
            </label>
            <div>
              <span className={lbl}>New maturity date</span>
              <DatePicker value={String(f.maturity_date)} min={String(f.start_date)} onChange={(d) => d && set({ maturity_date: d })} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              <span className={lbl}>Interest %</span>
              <input inputMode="decimal" value={String(f.interest_pct)} onChange={(e) => set({ interest_pct: num(e.target.value) })} className={cn(inp, 'text-right tabular-nums')} />
            </label>
            <label>
              <span className={lbl}>Maturity value (bank)</span>
              <input inputMode="decimal" value={String(f.maturity_amount)} onChange={(e) => set({ maturity_amount: num(e.target.value) })} placeholder="worked out if blank" className={cn(inp, 'text-right tabular-nums')} />
            </label>
          </div>
          <div className="text-[11px] font-semibold text-[#7A8C82]">If the bank cut TDS, type the amount on its new receipt. Liens stay on the FD. The old term is kept in its history.</div>
        </div>
        <div className="flex flex-none justify-end gap-2 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
          <button type="button" onClick={onClose} className="h-9 rounded-[5px] border border-[#C9DCCF] bg-white px-4 text-[12px] font-extrabold text-[#33473E]">
            Cancel
          </button>
          <button type="button" data-ctrl-a disabled={busy} onClick={() => void save()} className="flex h-9 items-center gap-1.5 rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38] disabled:opacity-50">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Renew FD
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** An FD's releases and renewals, each with its bank entries; the latest can be undone. */
function FdHistory({ fd, onTie, onUndo }: { fd: Row; onTie: (m: Row) => void; onUndo: (m: Row) => void }): React.JSX.Element | null {
  const moves = (fd.movements as Row[]) || []
  if (!moves.length) return null
  return (
    <div className="overflow-hidden rounded-[6px] border border-[#DCE6DC] bg-white text-[12px] lg:col-span-2">
      <div className="border-b border-[#EEF3EE] px-4 py-2 text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#0B3D2E]">Releases and renewals</div>
      {moves.map((m, i) => (
        <div key={String(m.id)} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[#F1F5F0] px-4 py-2 first:border-t-0">
          <span className="w-[82px] tabular-nums text-[#5A6B62]">{formatDate(String(m.move_date))}</span>
          <span className="w-[520px] max-w-full">
            <b className="text-[#0A1F17]">
              {m.kind === 'part' ? `${formatINR(n(m.principal))} released` : m.kind === 'close' ? `Closed — ${formatINR(n(m.principal))} back` : `${n(m.auto) ? 'Auto renewed' : 'Renewed'} at ${formatINR(n(m.principal))}`}
            </b>
            <span className="block text-[11px] font-semibold text-[#7A8C82]">
              {m.kind === 'renew'
                ? `was ${formatINR(n(m.before?.amount))}, ${formatDate(String(m.before?.start_date))} → ${formatDate(String(m.before?.maturity_date))} · now till ${formatDate(String(m.after?.maturity_date))} at ${n(m.after?.interest_pct)}%${n(m.expected) > 0.5 ? ` · ${formatINR(n(m.expected))} not carried over (TDS or paid out)` : ''}`
                : `interest ${formatINR(n(m.interest))} · TDS ${formatINR(n(m.tds))} · to bank ${formatINR(n(m.expected))}`}
              {(m.entries as Row[]).length > 0 && ` · ${(m.entries as Row[]).map((e) => `${String(e.vch_type).toLowerCase()} ${e.vch_no || ''}`.trim()).join(', ')}`}
            </span>
          </span>
          {n(m.expected) > 0.5 && (
            <>
              {(m.kind !== 'renew' || (m.entries as Row[]).length > 0) && <Squared expected={n(m.expected)} credited={n(m.credited)} any={(m.entries as Row[]).length > 0} />}
              <button type="button" onClick={() => onTie(m)} className="rounded-[4px] border border-[#A9C4E6] bg-white px-2 py-0.5 text-[11px] font-extrabold text-[#1B4E82] hover:bg-[#EAF1FB]">
                {(m.entries as Row[]).length ? 'Change bank entry' : 'Tie bank entry'}
              </button>
            </>
          )}
          {i === moves.length - 1 && (
            <button type="button" onClick={() => onUndo(m)} className="rounded-[4px] border border-[#C9DCCF] bg-white px-2 py-0.5 text-[11px] font-bold text-[#33473E] hover:bg-[#F0F8F3]">
              Undo
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

/**
 * THE PHONE VIEW: one card per FD (no wide table), status chips that scroll
 * sideways, a search, and New FD pinned at the bottom. Same windows as the
 * desktop for adding, liens and closing. `onData` hands the list up for the
 * page header's figures.
 */
export function FdMobile({ lcs, onData }: { lcs: Row[]; onData?: (list: Row[]) => void }): React.JSX.Element {
  const [list, setList] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const [st, setSt] = useState<'all' | 'active' | 'matured' | 'closed'>('all')
  const [open, setOpen] = useState<number | null>(null)
  const [form, setForm] = useState<Row | null>(null)
  const [lien, setLien] = useState<Row | null>(null)
  const [closing, setClosing] = useState<{ fd: Row; movement?: Row } | null>(null)
  const [renewing, setRenewing] = useState<Row | null>(null)
  const undoMove = (f: Row, m: Row): void => {
    if (window.confirm(`Undo this ${m.kind === 'renew' ? 'renewal' : 'release'} of ${f.fd_no}?${n(m.auto) ? ' Its auto renewal is switched off too.' : ''}`)) void act(() => window.api.fd.undo(n(m.id)), `${f.fd_no} put back`)
  }
  const load = useCallback(() => {
    window.api.fd
      .list()
      .then((r) => {
        setList(r)
        onData?.(r)
      })
      .catch((e) => toast.error(errText(e)))
  }, [onData])
  useEffect(load, [load])
  async function act(fn: () => Promise<unknown>, ok: string): Promise<void> {
    try {
      await fn()
      toast.success(ok)
      load()
    } catch (e) {
      toast.error(errText(e))
    }
  }
  const all = list || []
  const counts: Record<string, number> = { all: all.length, active: 0, maturing: 0, matured: 0, closed: 0 }
  all.forEach((f) => (counts[tabOf(f)] = (counts[tabOf(f)] || 0) + 1))
  const shown = all.filter((f) => {
    if (st !== 'all' && tabOf(f) !== st) return false
    const t = q.trim().toUpperCase()
    return !t || [f.fd_no, f.bank, ...(f.liens as Row[]).map((l) => l.lc_no)].some((x) => String(x || '').toUpperCase().includes(t))
  })
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none flex-col gap-[9px] border-b border-[#DCE6DC] bg-white px-4 py-2.5">
        <label className="flex h-10 items-center gap-2 rounded-[6px] border border-[#C9DCCF] bg-[#F7FAF6] px-3">
          <Search className="h-4 w-4 text-[#5A6B62]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search FD no, bank, LC no…" className="min-w-0 flex-1 bg-transparent text-[13px] font-semibold outline-none" />
          {q && (
            <button type="button" onClick={() => setQ('')} aria-label="Clear">
              <X className="h-4 w-4 text-[#8CA396]" />
            </button>
          )}
        </label>
        <div className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5">
          {(['all', 'active', 'matured', 'closed'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setSt(k)}
              className={cn('flex h-8 flex-none items-center gap-1.5 rounded-full border px-3 text-[12px] font-extrabold', st === k ? 'border-[#0B3D2E] bg-[#0B3D2E] text-white' : 'border-[#C9DCCF] bg-white text-[#33473E]')}
            >
              {k === 'all' ? 'All' : STATUS[k].label}
              <span className={cn('rounded-full px-1.5 text-[10.5px] tabular-nums', st === k ? 'bg-[#C7F03F] text-[#0B3D2E]' : 'bg-[#EEF3EE] text-[#5A6B62]')}>{counts[k] || 0}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-[#F1F5EF] px-3 py-3">
        {list == null ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-[#8CA396]" />
          </div>
        ) : !shown.length ? (
          <div className="rounded-[8px] border border-dashed border-[#C9DCCF] bg-white px-4 py-10 text-center">
            <PiggyBank className="mx-auto h-8 w-8 text-[#A8B8AE]" />
            <div className="mt-2 text-[13px] font-bold text-[#33473E]">{all.length ? 'No FD in this view.' : 'No FD recorded yet.'}</div>
          </div>
        ) : (
          shown.map((f) => {
            const id = n(f.id)
            const isOpen = open === id
            const pct = n(f.amount) > 0 ? Math.min(100, (n(f.lien_amount) / n(f.amount)) * 100) : 0
            const canLien = f.status !== 'closed' && f.status !== 'matured' && n(f.free_amount) > 0.004
            const live = (f.liens as Row[]).filter((l) => l.active)
            return (
              <div key={id} className={cn('overflow-hidden rounded-[8px] border bg-white', isOpen ? 'border-[#B9CFBE] shadow-[0_2px_10px_rgba(10,31,23,.07)]' : 'border-[#DCE6DC]')}>
                <button type="button" onClick={() => setOpen(isOpen ? null : id)} className="block w-full px-3.5 py-3 text-left" aria-expanded={isOpen}>
                  <div className="flex items-center gap-2">
                    <span className="rounded-[4px] bg-[#0B3D2E] px-1.5 py-0.5 text-[11.5px] font-extrabold text-[#C7F03F]">{String(f.fd_no)}</span>
                    <span className={cn('rounded-full border px-2 py-0.5 text-[10px] font-extrabold', pillOf(f).cls)}>{pillOf(f).label}</span>
                    <ChevronDown className={cn('ml-auto h-4 w-4 text-[#8CA396] transition-transform', isOpen && 'rotate-180')} />
                  </div>
                  <div className="mt-1.5 flex items-end justify-between gap-2">
                    <div className="min-w-0">
                      <BankName bank={f.bank} className="text-[12.5px]" />
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] font-semibold tabular-nums text-[#5A6B62]">
                        matures {formatDate(String(f.maturity_date))} <DaysChip fd={f} />
                      </div>
                    </div>
                    <div className="flex-none text-right">
                      <div className="text-[17px] font-extrabold tabular-nums tracking-[-0.02em] text-[#0A1F17]">{formatINR(n(f.amount))}</div>
                      <div className="text-[10.5px] font-semibold text-[#7A8C82]">@ {n(f.interest_pct)}%</div>
                    </div>
                  </div>
                  {f.status !== 'closed' && (
                    <div className="mt-2.5">
                      <div className="h-1.5 overflow-hidden rounded-full bg-[#E4F0E6]">
                        <div className="h-full rounded-full bg-[#1B4E82]" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="mt-1 flex justify-between text-[11px] font-bold tabular-nums">
                        <span className="text-[#1B4E82]">
                          <Lock className="mr-0.5 inline h-3 w-3" /> {formatINR(n(f.lien_amount))} held{live.length ? ` · ${live.length} LC${live.length === 1 ? '' : 's'}` : ''}
                        </span>
                        <span className="text-[#0B6B45]">{formatINR(n(f.free_amount))} free</span>
                      </div>
                    </div>
                  )}
                </button>

                {isOpen && (
                  <div className="border-t border-[#EEF3EE] bg-[#FAFCF9] px-3.5 py-3 text-[12px]">
                    {[
                      ['Term', `${formatDate(String(f.start_date))} → ${formatDate(String(f.maturity_date))}`],
                      ['Interest', `${n(f.interest_pct)}% · ${f.interest_payout === 'payout' ? 'paid out' : 'compounded quarterly'}`],
                      ['Interest till date', formatINR(n(f.accrued))],
                      ['At maturity', formatINR(n(f.maturity_value))],
                      ...(f.closed_date ? [[tabOf(f) === 'closed' ? 'Preclosed' : 'Closed at maturity', `${formatDate(String(f.closed_date))}${n(f.closed_amount) > 0 ? ` · ${formatINR(n(f.closed_amount))}` : ''}`]] : []),
                      ...(f.note ? [['Note', String(f.note)]] : [])
                    ].map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-3 py-0.5">
                        <span className="text-[#5A6B62]">{k}</span>
                        <span className="text-right font-bold tabular-nums text-[#0A1F17]">{v}</span>
                      </div>
                    ))}
                    {(f.liens as Row[]).length > 0 && (
                      <div className="mt-2.5 overflow-hidden rounded-[6px] border border-[#DCE6DC] bg-white">
                        <div className="border-b border-[#EEF3EE] px-3 py-1.5 text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#1B4E82]">Liens</div>
                        {(f.liens as Row[]).map((l) => (
                          <div key={String(l.id)} className="flex items-center gap-2 border-t border-[#F1F5F0] px-3 py-2 first:border-t-0">
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-extrabold text-[#0A1F17]">{String(l.lc_no || `LC #${l.lc_id}`)}</div>
                              <div className="text-[10.5px] text-[#7A8C82]">
                                {l.active ? 'In force' : `Released${l.released_on ? ` ${formatDate(String(l.released_on))}` : ''}${l.why && l.why !== 'released' ? ` · ${l.why}` : ''}`}
                              </div>
                            </div>
                            <span className={cn('font-extrabold tabular-nums', l.active ? 'text-[#1B4E82]' : 'text-[#8CA396]')}>{formatINR(n(l.amount))}</span>
                            {l.active && n(l.over) > 0.004 && (
                              <button
                                type="button"
                                onClick={() => void act(() => window.api.fd.trimLien(n(l.id)), `Lien trimmed to the LC's margin — ${formatINR(n(l.over))} freed`)}
                                className="rounded-[4px] border border-[#F0C9C4] bg-[#FDF3F2] px-2 py-1 text-[11px] font-extrabold text-[#B3261E]"
                              >
                                Trim
                              </button>
                            )}
                            {l.active && (
                              <button
                                type="button"
                                onClick={() => window.confirm(`Release ${formatINR(n(l.amount))} of ${f.fd_no} from ${l.lc_no}?`) && void act(() => window.api.fd.releaseLien(n(l.id)), 'Lien released')}
                                className="rounded-[4px] border border-[#C9DCCF] bg-white px-2 py-1 text-[11px] font-bold text-[#33473E]"
                              >
                                Release
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {(f.movements as Row[])?.length > 0 && (
                      <div className="mt-2.5">
                        <FdHistory fd={f} onTie={(m) => setClosing({ fd: f, movement: m })} onUndo={(m) => undoMove(f, m)} />
                      </div>
                    )}
                    {f.auto_renew && f.status !== 'closed' && <AutoChip fd={f} />}
                    {canRenew(f) && (
                      <button type="button" onClick={() => setRenewing(f)} className="mt-3 flex h-10 w-full items-center justify-center gap-1.5 rounded-[6px] bg-[#0B3D2E] text-[12.5px] font-extrabold text-[#C7F03F]">
                        <RefreshCw className="h-4 w-4" /> Renew
                      </button>
                    )}
                    <div className="mt-3 grid grid-cols-4 gap-1.5">
                      <button
                        type="button"
                        disabled={!canLien}
                        onClick={() => setLien({ fd_id: id, amount: String(n(f.free_amount)), date: todayISO() })}
                        className="flex h-10 flex-col items-center justify-center rounded-[6px] border border-[#A9C4E6] bg-white text-[10.5px] font-extrabold text-[#1B4E82] disabled:opacity-40"
                      >
                        <Link2 className="h-4 w-4" /> Lien
                      </button>
                      <button
                        type="button"
                        onClick={() => setForm({ ...f, amount: String(f.amount), interest_pct: String(f.interest_pct), maturity_amount: f.maturity_amount ? String(f.maturity_amount) : '' })}
                        className="flex h-10 flex-col items-center justify-center rounded-[6px] border border-[#C9DCCF] bg-white text-[10.5px] font-extrabold text-[#33473E]"
                      >
                        <Pencil className="h-4 w-4" /> Edit
                      </button>
                      {f.status === 'closed' ? (
                        <button type="button" onClick={() => void act(() => window.api.fd.reopen(id), `${f.fd_no} reopened`)} className="flex h-10 flex-col items-center justify-center rounded-[6px] border border-[#C9DCCF] bg-white text-[10.5px] font-extrabold text-[#33473E]">
                          <RotateCcw className="h-4 w-4" /> Reopen
                        </button>
                      ) : (
                        <button type="button" onClick={() => setClosing({ fd: f })} className="flex h-10 flex-col items-center justify-center rounded-[6px] border border-[#C9DCCF] bg-white text-[10.5px] font-extrabold text-[#33473E]">
                          <CheckCircle2 className="h-4 w-4" /> Release
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => window.confirm(deleteAsk(f)) && void act(() => window.api.fd.remove(id), `${f.fd_no} deleted`)}
                        className="flex h-10 flex-col items-center justify-center rounded-[6px] border border-[#F0C9C4] bg-white text-[10.5px] font-extrabold text-[#B3261E]"
                      >
                        <Trash2 className="h-4 w-4" /> Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      <div className="sticky bottom-0 z-10 flex flex-none border-t border-[#DCE6DC] bg-white px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-[11px]">
        <button
          type="button"
          onClick={() => setForm({ start_date: todayISO(), interest_payout: 'cumulative', bank_kind: 'own' })}
          className="flex h-12 flex-1 items-center justify-center gap-2 rounded-[6px] bg-[#0B3D2E] text-[14px] font-extrabold text-[#C7F03F]"
        >
          <Plus className="h-5 w-5" /> New FD
        </button>
      </div>

      {form && (
        <FdForm
          init={form}
          lcs={lcs}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null)
            load()
          }}
        />
      )}
      {lien && (
        <LienDialog
          init={lien}
          fds={all}
          lcs={lcs}
          onClose={() => setLien(null)}
          onSaved={() => {
            setLien(null)
            load()
          }}
        />
      )}
      {closing && <FdReleaseDialog fd={closing.fd} movement={closing.movement} onClose={() => setClosing(null)} onDone={() => { setClosing(null); load() }} />}
      {renewing && <RenewFdDialog fd={renewing} onClose={() => setRenewing(null)} onDone={() => { setRenewing(null); load() }} />}
    </div>
  )
}

/** The FD's bank in full — "YES BANK LTD (0487846...)" read as the bank, then its account no. */
function BankName({ bank, className }: { bank: unknown; className?: string }): JSX.Element {
  const full = String(bank || '')
  const m = full.match(/^(.*?)\s*\(([^()]*)\)\s*$/)
  const name = m ? m[1] : full
  const ac = m ? m[2] : ''
  return (
    <div title={full} className="min-w-0">
      <div className="text-[9.5px] font-extrabold uppercase tracking-[.08em] text-[#8CA396]">FD bank</div>
      <div className={cn('break-words font-bold leading-snug text-[#0A1F17]', className)}>{name}</div>
      {ac && <div className="text-[11px] font-semibold tabular-nums text-[#5A6B62]">A/c {ac}</div>}
    </div>
  )
}

/** Delete confirmation — names the LCs whose liens go with the FD. */
function deleteAsk(f: Row): string {
  const lcs = (f.liens as Row[]).filter((l) => l.active).map((l) => String(l.lc_no || `LC #${l.lc_id}`))
  return lcs.length
    ? `${f.fd_no} is held against ${lcs.join(', ')}. Delete it anyway? Its liens are removed with it.`
    : `Delete ${f.fd_no}? Its lien history goes with it.`
}

/** Add or edit an FD. Banks are offered from the LCs' banks and the company's own bank ledgers. */
function FdForm({ init, lcs, onClose, onSaved }: { init: Row; lcs: Row[]; onClose: () => void; onSaved: () => void }): React.JSX.Element {
  const [f, setF] = useState<Row>(init)
  const [own, setOwn] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    window.api.journal
      .accountNames()
      .then((a) => setOwn(a.filter((x) => ['Bank Accounts', 'Bank OD A/c'].includes(String(x.acc_group || ''))).map((x) => String(x.name))))
      .catch(() => setOwn([]))
  }, [])
  const lcBanks = useMemo(() => [...new Set(lcs.map((l) => String(l.bank || '').trim()).filter(Boolean))].sort(), [lcs])
  const set = (p: Row): void => setF((x) => ({ ...x, ...p }))
  // Tenure in days, both ways: typing days moves the maturity date.
  const days = f.start_date && f.maturity_date ? Math.round((new Date(`${f.maturity_date}T00:00:00`).getTime() - new Date(`${f.start_date}T00:00:00`).getTime()) / 86400000) : ''
  const setDays = (d: string): void => {
    if (!f.start_date || !(Number(d) > 0)) return
    const x = new Date(`${f.start_date}T00:00:00`)
    x.setDate(x.getDate() + Number(d))
    set({ maturity_date: `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}` })
  }
  const choices = f.bank_kind === 'lc' ? lcBanks : own
  async function save(): Promise<void> {
    setBusy(true)
    try {
      await window.api.fd.save(f)
      toast.success(f.id ? `${f.fd_no} saved` : `${f.fd_no} recorded`)
      onSaved()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="flex max-h-[94dvh] w-[96vw] max-w-[640px] flex-col gap-0 overflow-hidden p-0 [&>button]:!text-white">
        <div className="flex-none bg-[#0B3D2E] px-5 py-3.5 text-white">
          <div className="flex items-center gap-1.5 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#C7F03F]">
            <PiggyBank className="h-3.5 w-3.5" /> Fixed deposit
          </div>
          <DialogTitle className="text-[16px] font-extrabold text-white">{f.id ? `Edit ${String(init.fd_no)}` : 'New FD'}</DialogTitle>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <span className={lbl}>Bank</span>
            <div className="mb-2 flex h-9 w-fit rounded-[4px] border border-[#C9DCCF] p-0.5">
              {(
                [
                  ['own', 'Own bank'],
                  ['lc', 'LC bank']
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => set({ bank_kind: k, bank: '' })} className={cn('rounded-[3px] px-3 text-[12px] font-extrabold', f.bank_kind === k ? 'bg-[#0B3D2E] text-white' : 'text-[#33473E] hover:bg-[#F0F8F3]')}>
                  {label}
                </button>
              ))}
            </div>
            <Select searchable value={String(f.bank || '')} onValueChange={(v) => set({ bank: v })}>
              <SelectTrigger className="h-9">
                <SelectValue placeholder={f.bank_kind === 'lc' ? 'Choose the LC bank' : 'Choose your bank'} />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {[...new Set([...choices, ...(f.bank ? [String(f.bank)] : [])])].map((b) => (
                  <SelectItem key={b} value={b}>
                    {b}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className={lbl}>FD No *</span>
              <input value={String(f.fd_no || '')} onChange={(e) => set({ fd_no: e.target.value })} placeholder="e.g. 50300123456789" className={inp} />
            </div>
            <div>
              <span className={lbl}>Amount *</span>
              <input inputMode="decimal" value={String(f.amount ?? '')} onChange={(e) => set({ amount: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="0.00" className={cn(inp, 'text-right tabular-nums')} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <span className={lbl}>Start date *</span>
              <DatePicker value={String(f.start_date || '')} onChange={(v) => v && set({ start_date: v })} />
            </div>
            <div>
              <span className={lbl}>Days</span>
              <input inputMode="numeric" value={String(days)} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} placeholder="365" className={cn(inp, 'text-right tabular-nums')} />
            </div>
            <div>
              <span className={lbl}>Maturity date *</span>
              <DatePicker value={String(f.maturity_date || '')} min={String(f.start_date || '') || undefined} onChange={(v) => v && set({ maturity_date: v })} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <span className={lbl}>Interest %</span>
              <input inputMode="decimal" value={String(f.interest_pct ?? '')} onChange={(e) => set({ interest_pct: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="7.00" className={cn(inp, 'text-right tabular-nums')} />
            </div>
            <div>
              <span className={lbl}>Interest</span>
              <Select value={String(f.interest_payout || 'cumulative')} onValueChange={(v) => set({ interest_payout: v })}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cumulative">Compounded quarterly</SelectItem>
                  <SelectItem value="payout">Paid out</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <span className={lbl}>Maturity value (bank)</span>
              <input inputMode="decimal" value={String(f.maturity_amount ?? '')} onChange={(e) => set({ maturity_amount: e.target.value.replace(/[^0-9.]/g, '') })} placeholder="worked out if blank" className={cn(inp, 'text-right tabular-nums')} />
            </div>
          </div>
          <div>
            <span className={lbl}>On the maturity day</span>
            <Select value={String(f.auto_renew || 'none')} onValueChange={(v) => set({ auto_renew: v === 'none' ? null : v })}>
              <SelectTrigger className="h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">I will renew or close it by hand</SelectItem>
                <SelectItem value="interest">Auto renew — FD amount + interest</SelectItem>
                <SelectItem value="principal">Auto renew — FD amount only</SelectItem>
              </SelectContent>
            </Select>
            {f.auto_renew && (
              <div className="mt-1 text-[11px] font-semibold text-[#7A8C82]">
                It starts again on its maturity day for the same number of days at the same rate. Check the new amount and rate against the bank&apos;s receipt and correct them with Edit.
                {String(f.maturity_date || '9999').slice(0, 10) <= todayISO() && <b className="text-[#B3261E]"> This FD has already matured, so it renews as soon as you save.</b>}
              </div>
            )}
          </div>
          <div>
            <span className={lbl}>Note</span>
            <input value={String(f.note || '')} onChange={(e) => set({ note: e.target.value })} placeholder="Receipt no., nominee, anything worth keeping" className={inp} />
          </div>
        </div>
        <div className="flex flex-none justify-end gap-2 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
          <button type="button" onClick={onClose} className="h-9 rounded-[5px] border border-[#C9DCCF] bg-white px-4 text-[12px] font-extrabold text-[#33473E]">
            Cancel
          </button>
          <button type="button" data-ctrl-a disabled={busy} onClick={() => void save()} className="flex h-9 items-center gap-1.5 rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38] disabled:opacity-50">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save FD
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Put an FD (or part of it) against an LC. Opened from an FD (FD fixed) or from an LC (LC fixed). */
export function LienDialog({ init, fds, lcs, onClose, onSaved }: { init: Row; fds: Row[]; lcs: Row[]; onClose: () => void; onSaved: () => void }): React.JSX.Element {
  const [v, setV] = useState<Row>(init)
  const [busy, setBusy] = useState(false)
  const fd = fds.find((x) => n(x.id) === n(v.fd_id))
  // What the LC still needs held (its margin less liens in force) — the amount fills with it.
  const [need, setNeed] = useState<{ margin: number; margin_pct: number; held: number; left: number } | null>(null)
  useEffect(() => {
    if (!n(v.lc_id)) return setNeed(null)
    let live = true
    window.api.fd
      .lcNeed(n(v.lc_id))
      .then((x) => live && setNeed(x))
      .catch(() => live && setNeed(null))
    return () => {
      live = false
    }
  }, [v.lc_id])
  useEffect(() => {
    if (!need) return
    const free = fd ? n(fd.free_amount) : need.left
    setV((p) => ({ ...p, amount: String(r2(Math.min(need.left, free))) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [need, v.fd_id])
  // The lien is dated the LC's open date by default; it can still be changed.
  useEffect(() => {
    const d = String(lcs.find((l) => n(l.id) === n(v.lc_id))?.open_date || '').slice(0, 10)
    if (d) setV((p) => ({ ...p, date: d }))
  }, [v.lc_id, lcs])
  const usable = fds.filter((x) => x.status !== 'closed' && x.status !== 'matured' && n(x.free_amount) > 0.004)
  const open = lcs.filter(lcOpen)
  async function save(): Promise<void> {
    setBusy(true)
    try {
      await window.api.fd.addLien({ fd_id: n(v.fd_id), lc_id: n(v.lc_id), amount: n(v.amount), date: v.date, note: v.note })
      toast.success('FD put against the LC')
      onSaved()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      {/* A column, not the default grid: a grid track grew to the long FD
          line and pushed the right side off; capped at the screen's height
          with the body scrolling, so Mark lien is always on screen. */}
      <DialogContent className="flex max-h-[94dvh] w-[96vw] max-w-[560px] flex-col gap-0 overflow-hidden p-0 [&>button]:!text-white">
        <div className="flex-none bg-[#0B3D2E] px-5 py-3.5 text-white">
          <div className="flex items-center gap-1.5 text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#C7F03F]">
            <Lock className="h-3.5 w-3.5" /> Lien
          </div>
          <DialogTitle className="text-[16px] font-extrabold text-white">Put an FD against an LC</DialogTitle>
        </div>
        <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <div>
            <span className={lbl}>FD</span>
            <Select
              searchable
              value={v.fd_id ? String(v.fd_id) : ''}
              onValueChange={(x) => {
                const f = fds.find((y) => n(y.id) === Number(x))
                setV((p) => ({ ...p, fd_id: Number(x), amount: f ? String(n(f.free_amount)) : p.amount }))
              }}
            >
              <SelectTrigger className="h-9">
                <SelectValue placeholder="Choose an FD not yet matured" />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {usable.map((x) => (
                  <SelectItem key={String(x.id)} value={String(x.id)}>
                    {String(x.fd_no)} · {String(x.bank)} · {formatINR(n(x.free_amount))} free · matures {formatDate(String(x.maturity_date))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <span className={lbl}>LC</span>
            <Select searchable value={v.lc_id ? String(v.lc_id) : ''} onValueChange={(x) => setV((p) => ({ ...p, lc_id: Number(x) }))}>
              <SelectTrigger className="h-9">
                <SelectValue placeholder="Choose an open LC" />
              </SelectTrigger>
              <SelectContent className="max-h-64">
                {open.map((l) => (
                  <SelectItem key={String(l.id)} value={String(l.id)}>
                    {String(l.lc_no || `LC #${l.id}`)} · {String(l.bank || '')} · {formatINR(n(l.amount))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className={lbl}>Amount held</span>
              <input inputMode="decimal" value={String(v.amount ?? '')} onChange={(e) => setV((p) => ({ ...p, amount: e.target.value.replace(/[^0-9.]/g, '') }))} className={cn(inp, 'text-right tabular-nums')} />
              {fd && <span className="mt-1 block text-[10.5px] font-semibold text-[#7A8C82]">{formatINR(n(fd.free_amount))} of {formatINR(n(fd.amount))} free on the FD</span>}
            </div>
            <div>
              <span className={lbl}>Marked on</span>
              <DatePicker value={String(v.date || '')} onChange={(x) => x && setV((p) => ({ ...p, date: x }))} />
            </div>
          </div>
          {need && (
            <div className="grid grid-cols-1 overflow-hidden rounded-[6px] border border-[#DCE6DC] text-[12px] sm:grid-cols-3">
              {[
                ['LC margin', `${need.margin_pct ? `${need.margin_pct}% · ` : ''}${formatINR(need.margin)}`, 'text-[#0A1F17]'],
                ['Already held', formatINR(need.held), 'text-[#1B4E82]'],
                ['Still needed', formatINR(need.left), need.left > 0.004 ? 'text-[#0B6B45]' : 'text-[#9AAFA2]']
              ].map(([k, val, tone], i) => (
                <div key={k} className={cn('px-3 py-2', i > 0 && 'border-t border-[#EEF3EE] sm:border-l sm:border-t-0')}>
                  <div className="text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#7A8C82]">{k}</div>
                  <div className={cn('font-extrabold tabular-nums', tone)}>{val}</div>
                </div>
              ))}
            </div>
          )}
          {need && n(v.amount) > need.left + 0.004 && (
            <div className="rounded-[5px] border border-[#F0C9C4] bg-[#FDF3F2] px-3 py-2 text-[11.5px] font-bold text-[#B3261E]">
              More than the LC needs — at most {formatINR(need.left)}
            </div>
          )}
          <div className="rounded-[5px] border border-[#C6DAF0] bg-[#F4F8FD] px-3 py-2 text-[11.5px] font-semibold text-[#1B4E82]">
            The amount is frozen on the FD until the LC is repaid, preclosed or rejected — then it frees itself. Release it here any time the bank frees it earlier.
          </div>
        </div>
        <div className="flex flex-none justify-end gap-2 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
          <button type="button" onClick={onClose} className="h-9 rounded-[5px] border border-[#C9DCCF] bg-white px-4 text-[12px] font-extrabold text-[#33473E]">
            Cancel
          </button>
          <button
            type="button"
            data-ctrl-a
            disabled={busy || !v.fd_id || !v.lc_id || !(n(v.amount) > 0) || (!!need && n(v.amount) > need.left + 0.004)}
            onClick={() => void save()}
            className="flex h-9 items-center gap-1.5 rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38] disabled:opacity-50"
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <Lock className="h-3.5 w-3.5" /> Mark lien
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** On an LC: the FDs securing it, and a way to put one against it. */
export function LcFdSecurity({ lc, lcs }: { lc: Row; lcs: Row[] }): React.JSX.Element {
  const [liens, setLiens] = useState<Row[] | null>(null)
  const [fds, setFds] = useState<Row[]>([])
  const [adding, setAdding] = useState(false)
  const [left, setLeft] = useState(0)
  const load = useCallback(() => {
    window.api.fd.lcLiens(n(lc.id)).then(setLiens).catch(() => setLiens([]))
    window.api.fd.list().then(setFds).catch(() => setFds([]))
    window.api.fd.lcNeed(n(lc.id)).then((x) => setLeft(n(x.left))).catch(() => setLeft(0))
  }, [lc.id])
  useEffect(load, [load])
  const live = (liens || []).filter((l) => l.active)
  const held = r2(live.reduce((t, l) => t + n(l.amount), 0))
  return (
    <div className="self-start overflow-hidden rounded-[6px] border border-[#DCE6DC] bg-white">
      <div className="flex items-center gap-2 border-b border-[#EEF3EE] bg-[#F7FAF6] px-4 py-2.5">
        <PiggyBank className="h-4 w-4 text-[#0B3D2E]" />
        <span className="text-[11px] font-extrabold uppercase tracking-[.12em] text-[#0B3D2E]">FD security</span>
        {held > 0.004 && <span className="rounded-full bg-[#F4F8FD] px-2 py-0.5 text-[11px] font-extrabold tabular-nums text-[#1B4E82]">{formatINR(held)} held</span>}
        {lcOpen(lc) && left > 0.004 && (
          <span title="LC margin not yet covered by an FD lien" className="rounded-full bg-[#FFF4E5] px-2 py-0.5 text-[11px] font-extrabold tabular-nums text-[#8A5300]">
            {formatINR(left)} pending to link
          </span>
        )}
        {lcOpen(lc) && (
          <button type="button" onClick={() => setAdding(true)} className="ml-auto flex h-7 items-center gap-1 rounded-[4px] bg-[#0B3D2E] px-2.5 text-[11px] font-extrabold text-[#C7F03F] hover:bg-[#0F4A38]">
            <Plus className="h-3.5 w-3.5" /> Assign FD
          </button>
        )}
      </div>
      {liens == null ? (
        <div className="px-4 py-3 text-[12px] text-[#7A8C82]">Reading…</div>
      ) : !liens.length ? (
        <div className="px-4 py-3 text-[12px] font-semibold text-[#7A8C82]">
          No FD put against this LC yet{lc.fd_no ? ` — the LC names FD ${String(lc.fd_no)}` : ''}.
        </div>
      ) : (
        <div className="divide-y divide-[#F1F5F0]">
          {liens.map((l) => {
            const release = (): void => {
              if (!window.confirm(`Release ${formatINR(n(l.amount))} of FD ${String(l.fd_no)} from this LC?`)) return
              void window.api.fd
                .releaseLien(n(l.id))
                .then(() => {
                  toast.success('Lien released')
                  load()
                })
                .catch((e) => toast.error((e as Error).message))
            }
            const remove = (): void => {
              if (!window.confirm(`Delete the lien of FD ${String(l.fd_no)} (${formatINR(n(l.amount))}) on this LC altogether?`)) return
              void window.api.fd
                .deleteLien(n(l.id))
                .then(() => {
                  toast.success('Lien deleted')
                  load()
                })
                .catch((e) => toast.error((e as Error).message))
            }
            return (
              <div key={String(l.id)} className={cn('flex items-center gap-3 px-4 py-3', !l.active && 'opacity-70')}>
                {/* The FD: its number as a badge, the bank, and when it matures. */}
                <span className="flex h-9 min-w-9 flex-none items-center justify-center rounded-[6px] bg-[#0B3D2E] px-2 text-[12px] font-extrabold text-[#C7F03F]">
                  {String(l.fd_no)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-bold text-[#0A1F17]" title={String(l.fd_bank || '')}>
                    {String(l.fd_bank || 'FD')}
                  </div>
                  <div className="mt-0.5 text-[11px] font-semibold text-[#7A8C82]">
                    {l.fd_maturity ? `Matures ${formatDate(String(l.fd_maturity))}` : 'No maturity date'}
                  </div>
                </div>
                {/* What it holds against this LC, and whether it still does. */}
                <div className="flex flex-none flex-col items-end gap-1">
                  <span className="text-[13.5px] font-extrabold tabular-nums text-[#0A1F17]">{formatINR(n(l.amount))}</span>
                  {l.active ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#C6DAF0] bg-[#F4F8FD] px-2 py-px text-[10px] font-extrabold text-[#1B4E82]">
                      <Lock className="h-3 w-3" /> In force
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#DCE7DB] bg-[#F4F7F3] px-2 py-px text-[10px] font-bold text-[#5A6B62]">
                      <Unlock className="h-3 w-3" /> Released{l.released_on ? ` ${formatDate(String(l.released_on))}` : ''}
                    </span>
                  )}
                </div>
                <RowActions
                  actions={[
                    ...(l.active ? [{ label: 'Release — FD free from today', icon: Unlock, onClick: release }] : []),
                    { label: 'Delete lien — marked by mistake', icon: Trash2, danger: true, onClick: remove }
                  ]}
                />
              </div>
            )
          })}
        </div>
      )}
      {adding && (
        <LienDialog
          init={{ lc_id: n(lc.id), date: todayISO() }}
          fds={fds}
          lcs={lcs}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false)
            load()
          }}
        />
      )}
    </div>
  )
}

/**
 * WHAT HAPPENS TO THE LC'S FDs AS IT IS REPAID / PRECLOSED (fixedDeposits.settleLcFds).
 * One choice per FD under lien: free it (keeps earning), close it with the LC,
 * or close it and set its money off against the LC — the bank then pays only
 * the rest. Records only; no FD entry is posted.
 */
export type FdCloseChoice = { lien_id: number; mode: 'free' | 'mature' | 'setoff'; amount?: number }
export function LcFdCloseChoices({ lcId, onChange }: { lcId: number; onChange: (c: FdCloseChoice[]) => void }): React.JSX.Element | null {
  const [liens, setLiens] = useState<Row[]>([])
  const [pick, setPick] = useState<Record<number, { mode: 'free' | 'mature' | 'setoff'; amount: string }>>({})
  useEffect(() => {
    let live = true
    window.api.fd
      .lcLiens(lcId)
      .then((r) => {
        if (!live) return
        const act = r.filter((l) => l.active)
        setLiens(act)
        const init = Object.fromEntries(act.map((l) => [Number(l.id), { mode: 'free' as const, amount: String(Number(l.amount) || '') }]))
        setPick(init)
        onChange(act.map((l) => ({ lien_id: Number(l.id), mode: 'free' })))
      })
      .catch(() => setLiens([]))
    return () => {
      live = false
    }
  }, [lcId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!liens.length) return null
  const set = (id: number, p: Partial<{ mode: 'free' | 'mature' | 'setoff'; amount: string }>): void => {
    const next = { ...pick, [id]: { ...pick[id], ...p } }
    setPick(next)
    onChange(liens.map((l) => ({ lien_id: Number(l.id), mode: next[Number(l.id)].mode, amount: Number(next[Number(l.id)].amount) || undefined })))
  }
  const setoff = liens.reduce((t, l) => t + (pick[Number(l.id)]?.mode === 'setoff' ? Number(pick[Number(l.id)]?.amount) || 0 : 0), 0)
  const opts: [string, string, string][] = [
    ['free', 'Free the FD', 'Lien released — the FD stays and keeps earning interest'],
    ['mature', 'FD matures with the LC', 'The FD is closed along with this LC'],
    ['setoff', 'FD matures + set off', 'The FD closes and its money pays part of the LC; the bank pays the rest']
  ]
  return (
    <div className="space-y-2 rounded-[6px] border border-[#C6DAF0] bg-[#F4F8FD] p-3">
      <div className="text-[11px] font-extrabold uppercase tracking-[.1em] text-[#1B4E82]">FDs under lien on this LC</div>
      {liens.map((l) => {
        const p = pick[Number(l.id)] || { mode: 'free', amount: '' }
        return (
          <div key={String(l.id)} className="space-y-1.5 rounded-[5px] border border-[#DCE6F2] bg-white p-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <b className="text-[#0A1F17]">{String(l.fd_no)}</b>
              <span className="text-[#5A6B62]">{String(l.fd_bank || '')}</span>
              <span className="ml-auto tabular-nums text-[#33473E]">
                lien {formatINR(Number(l.amount))} · FD {formatINR(Number(l.fd_amount))}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {opts.map(([k, label, tip]) => (
                <button
                  key={k}
                  type="button"
                  title={tip}
                  onClick={() => set(Number(l.id), { mode: k as 'free' | 'mature' | 'setoff' })}
                  className={cn(
                    'h-8 rounded-[5px] border px-2.5 text-[11.5px] font-extrabold',
                    p.mode === k ? 'border-[#1B4E82] bg-[#1B4E82] text-white' : 'border-[#C6DAF0] bg-white text-[#1B4E82] hover:bg-[#EAF0FA]'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {p.mode === 'setoff' && (
              <label className="flex flex-wrap items-center gap-2 text-[11.5px] font-bold text-[#33473E]">
                Amount set off against the LC
                <input
                  inputMode="decimal"
                  value={p.amount}
                  onChange={(e) => set(Number(l.id), { amount: e.target.value.replace(/[^0-9.]/g, '') })}
                  className="h-8 w-40 rounded-[5px] border border-[#C6DAF0] px-2 text-right tabular-nums outline-none"
                />
              </label>
            )}
          </div>
        )
      })}
      {setoff > 0 && (
        <div className="text-[11.5px] font-bold text-[#1B4E82]">
          {formatINR(setoff)} comes from the FD — the repayment voucher takes only the rest from the bank. No FD entry is posted.
        </div>
      )}
    </div>
  )
}
