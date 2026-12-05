import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Link2, Pencil, Plus, Search, Split, Trash2, Wallet, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DatePicker } from '@/components/ui/date-picker'
import { SplitPartTools, splitBox } from '@/components/SplitPartTools'
import { colFilter, useColFilterStore } from '@/lib/colFilters'
import { formatDate, formatINR, todayISO } from '@/lib/format'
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

interface SplitRow {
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
  side: 'dr' | 'cr'
  amount: string
  narration: string
  splits: SplitRow[]
}
const blankForm = (): Form => ({ entry_date: todayISO(), party: '', side: 'cr', amount: '', narration: '', splits: [] })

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
      [r.party, r.narration, formatINR(n(r.amount)), String(r.amount), ...(r.splits as Row[]).map((p) => p.name), ...(r.links as Row[]).map(vchCode)].some((f) =>
        String(f || '').toLowerCase().includes(s)
      )
    )
  }, [rows, q])
  const cf = colFilter(colF, 'cashreg', searched, [
    { key: 'date', get: (r) => formatDate(String(r.entry_date)), sort: 'num' },
    { key: 'party', get: (r) => r.party },
    { key: 'narration', get: (r) => r.narration || '' },
    { key: 'dr', get: (r) => (r.side === 'dr' ? formatINR(n(r.amount)) : ''), sort: 'num' },
    { key: 'cr', get: (r) => (r.side === 'cr' ? formatINR(n(r.amount)) : ''), sort: 'num' },
    { key: 'split', get: (r) => ((r.splits as Row[]).length ? 'Split' : 'Not split') },
    { key: 'links', get: (r) => ((r.links as Row[]).length ? (r.links as Row[]).map(vchCode) : 'Not linked') },
    { key: 'bal', get: (r) => formatINR(Math.abs(balAfter.get(n(r.id)) || 0)), sort: 'num' }
  ])
  const shown = cf.rows
  const tIn = shown.reduce((t, r) => t + (r.side === 'dr' ? n(r.amount) : 0), 0)
  const tOut = shown.reduce((t, r) => t + (r.side === 'cr' ? n(r.amount) : 0), 0)
  const opening = n(data?.opening)
  const closing = r2(opening + rows.reduce((t, r) => t + (r.side === 'dr' ? n(r.amount) : -n(r.amount)), 0))
  const narrowed = shown.length !== rows.length
  const drcr = (v: number): string => (Math.abs(v) < 0.005 ? 'Nil' : `${formatINR(Math.abs(v))} ${v > 0 ? 'Dr' : 'Cr'}`)

  const edit = (r: Row): void =>
    setForm({
      id: n(r.id),
      entry_date: String(r.entry_date),
      party: String(r.party || ''),
      side: r.side === 'dr' ? 'dr' : 'cr',
      amount: String(r.amount),
      narration: String(r.narration || ''),
      splits: (r.splits as Row[]).map((p) => ({ name: String(p.name || ''), amount: String(p.amount ?? ''), branch: p.branch, color: p.color, remark: p.remark }))
    })
  const remove = async (r: Row): Promise<void> => {
    if (!window.confirm(`Delete the cash entry of ${formatINR(n(r.amount))} for ${r.party} on ${formatDate(String(r.entry_date))}? Its voucher links go with it.`)) return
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
  const save = async (): Promise<void> => {
    if (!form) return
    const values = {
      company_id: companyId,
      entry_date: form.entry_date,
      party: form.party,
      side: form.side,
      amount: n(form.amount),
      narration: form.narration,
      splits: form.splits.map((p) => ({ ...p, amount: n(p.amount) }))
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

  const GRID = '28px 112px minmax(180px,1.2fr) minmax(160px,1fr) 132px 132px 96px minmax(170px,1fr) 150px 96px'
  return (
    <div className="flex flex-col gap-3 p-4">
      {/* Head: what this is, the period, search, add. */}
      <div className="flex flex-wrap items-center gap-3 rounded-[8px] border border-[#DCE6DC] bg-white px-4 py-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-[8px] bg-[#0B3D2E] text-[#C7F03F]">
          <Wallet className="h-[18px] w-[18px]" />
        </span>
        <div className="flex flex-col">
          <span className="text-[14px] font-extrabold text-[#0A1F17]">Cash Register</span>
          <span className="text-[11px] font-semibold text-[#5A6B62]">{companyName} · kept by hand, split and linked to vouchers — posts nothing</span>
        </div>
        <span className="flex-1" />
        <div className="flex items-center gap-1.5">
          <span className={cap}>From</span>
          <DatePicker value={from} onChange={(v) => setFrom(v || '')} className="h-8 w-[136px]" />
          <span className={cap}>To</span>
          <DatePicker value={to} onChange={(v) => setTo(v || '')} className="h-8 w-[136px]" />
        </div>
        <label className="flex h-8 w-[240px] items-center gap-2 rounded-[6px] border border-[#DCE6DC] bg-[#FBFDFA] px-2.5">
          <Search className="h-3.5 w-3.5 text-[#8FA79B]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search party, narration, amount, voucher…" className="min-w-0 flex-1 bg-transparent text-[12px] outline-none" />
          {q && (
            <button type="button" onClick={() => setQ('')} aria-label="Clear search">
              <X className="h-3.5 w-3.5 text-[#8FA79B]" />
            </button>
          )}
        </label>
        {rights.create && (
          <button
            type="button"
            onClick={() => setForm(blankForm())}
            className="flex h-8 items-center gap-1.5 rounded-[6px] bg-[#C7F03F] px-3 text-[12px] font-extrabold text-[#0A1F17] hover:bg-[#B9E22F]"
          >
            <Plus className="h-4 w-4" /> New cash entry
          </button>
        )}
      </div>

      {/* The position: brought forward, in, out, balance. */}
      <div className="grid grid-cols-2 overflow-hidden rounded-[8px] border border-[#DCE6DC] bg-white md:grid-cols-4">
        {[
          { k: 'Opening', v: drcr(opening), tone: 'text-[#0A1F17]', bg: '' },
          { k: narrowed ? 'Cash in (shown)' : 'Cash in · Dr', v: formatINR(tIn), tone: 'text-[#0B6B45]', bg: 'bg-[#F4FAF5]' },
          { k: narrowed ? 'Cash out (shown)' : 'Cash out · Cr', v: formatINR(tOut), tone: 'text-[#B3261E]', bg: 'bg-[#FDF6F5]' },
          { k: 'Closing', v: drcr(closing), tone: 'text-[#C7F03F]', bg: 'bg-[#0B3D2E]' }
        ].map((x, i) => (
          <div key={x.k} className={cn('px-5 py-3', x.bg, i > 0 && 'border-l border-[#EEF3EE]')}>
            <div className={cn(cap, x.bg === 'bg-[#0B3D2E]' && '!text-[#9FC2AC]')}>{x.k}</div>
            <div className={cn('text-[18px] font-extrabold tabular-nums', x.tone)}>{x.v}</div>
          </div>
        ))}
      </div>

      {/* The register. */}
      <div className="overflow-x-auto rounded-[8px] border border-[#DCE6DC] bg-white">
        <div style={{ minWidth: 1180 }}>
          <div className="grid items-center bg-[#0B3D2E] text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#DCEFE4]" style={{ gridTemplateColumns: GRID, minHeight: 40 }}>
            <span />
            <span className="px-2">{cf.head('date', 'Date', { onDark: true })}</span>
            <span className="px-2">{cf.head('party', 'Party', { onDark: true })}</span>
            <span className="px-2">{cf.head('narration', 'Narration', { onDark: true })}</span>
            <span className="px-2 text-right">{cf.head('dr', 'Dr · in', { onDark: true, align: 'end' })}</span>
            <span className="px-2 text-right">{cf.head('cr', 'Cr · out', { onDark: true, align: 'end' })}</span>
            <span className="px-2">{cf.head('split', 'Split', { onDark: true })}</span>
            <span className="px-2">{cf.head('links', 'Vouchers', { onDark: true })}</span>
            <span className="px-2 text-right">{cf.head('bal', 'Balance', { onDark: true, align: 'end' })}</span>
            <span />
          </div>
          {!data && <div className="py-10 text-center text-[12.5px] font-semibold text-[#5A6B62]">Loading…</div>}
          {data && !rows.length && (
            <div className="flex flex-col items-center gap-2 py-12 text-center">
              <Wallet className="h-7 w-7 text-[#B7CDBF]" />
              <span className="text-[13px] font-bold text-[#33473E]">No cash entry in this period</span>
              {rights.create && <span className="text-[12px] text-[#5A6B62]">Press “New cash entry” to add the first one.</span>}
            </div>
          )}
          {data && rows.length > 0 && !shown.length && <div className="py-10 text-center text-[12.5px] font-semibold text-[#5A6B62]">No entry matches the search or the column filters.</div>}
          {shown.map((r, i) => {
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
                  className={cn('group grid items-center border-b border-[#EEF3EE] text-[12.5px] hover:bg-[#F7FBF4]', i % 2 && 'bg-[#FCFDFB]', isOpen && '!bg-[#F3FBE2]')}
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
                  <span className="flex min-w-0 items-center gap-2 px-2">
                    <span className={cn('flex h-5 w-5 flex-none items-center justify-center rounded-full', r.side === 'dr' ? 'bg-[#E6F5EC] text-[#0B6B45]' : 'bg-[#FDECEA] text-[#B3261E]')}>
                      {r.side === 'dr' ? <ArrowDownLeft className="h-3 w-3" /> : <ArrowUpRight className="h-3 w-3" />}
                    </span>
                    <span className="truncate font-extrabold text-[#0A1F17]" title={String(r.party)}>
                      {r.party}
                    </span>
                  </span>
                  <span className="truncate px-2 text-[12px] text-[#5A6B62]" title={String(r.narration || '')}>
                    {r.narration || <span className="text-[#B7CDBF]">—</span>}
                  </span>
                  <span className="px-2 text-right font-bold tabular-nums text-[#0B6B45]" data-sum={r.side === 'dr' ? n(r.amount) : 0} data-sum-col="cash:dr" data-sum-label="Debit">
                    {r.side === 'dr' ? formatINR(n(r.amount)) : ''}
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
                  <span className={cn('px-2 text-right font-extrabold tabular-nums', bal >= 0 ? 'text-[#0A1F17]' : 'text-[#B3261E]')}>{drcr(bal)}</span>
                  <span className="flex items-center justify-end gap-0.5 px-2 opacity-60 group-hover:opacity-100">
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
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
                      {parts.map((p, pi) => (
                        <div key={pi} className="rounded-[6px] border border-[#E4ECE3] bg-white px-3 py-2" title={p.remark || undefined}>
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[11.5px] font-extrabold text-[#0A1F17]">{p.name}</span>
                            {p.branch && <span className="rounded-[2px] bg-[#EEF3EC] px-1 text-[9px] font-extrabold tracking-[.04em] text-[#5A6B62]">{p.branch}</span>}
                          </div>
                          <span className={cn('mt-0.5 inline-block rounded-[2px] border border-transparent px-1 text-[13px] font-bold tabular-nums text-[#33473E]', splitBox(p.color))}>{formatINR(n(p.amount))}</span>
                          {p.remark && <div className="mt-0.5 truncate text-[10.5px] italic text-[#7A8C82]">{p.remark}</div>}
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
            <div className="grid items-center bg-[#F3F8F2] text-[12.5px] font-extrabold" style={{ gridTemplateColumns: GRID, minHeight: 40 }}>
              <span />
              <span className="col-span-3 px-2 text-[#0A1F17]">
                Total · {shown.length} {shown.length === 1 ? 'entry' : 'entries'}
                {narrowed && <span className="ml-1 text-[11px] font-semibold text-[#5A6B62]">(of {rows.length})</span>}
              </span>
              <span className="px-2 text-right tabular-nums text-[#0B6B45]">{formatINR(tIn)}</span>
              <span className="px-2 text-right tabular-nums text-[#B3261E]">{formatINR(tOut)}</span>
              <span />
              <span />
              <span className="px-2 text-right tabular-nums text-[#0A1F17]">{drcr(closing)}</span>
              <span />
            </div>
          )}
        </div>
      </div>

      {form && <EntryDialog form={form} setForm={setForm} busy={busy} onSave={save} partyNames={partyNames} />}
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
  partyNames
}: {
  form: Form
  setForm: (f: Form | null) => void
  busy: boolean
  onSave: () => Promise<void>
  partyNames: string[]
}): React.JSX.Element {
  const set = (patch: Partial<Form>): void => setForm({ ...form, ...patch })
  const setPart = (i: number, patch: Partial<SplitRow>): void => set({ splits: form.splits.map((p, j) => (j === i ? { ...p, ...patch } : p)) })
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
            <label className="flex flex-col gap-1">
              <span className={cap}>Party</span>
              <input list="cashreg-parties" value={form.party} onChange={(e) => set({ party: e.target.value })} placeholder="Who paid or was paid" className={inp} autoFocus />
              <datalist id="cashreg-parties">
                {partyNames.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </label>
            <label className="flex flex-col gap-1">
              <span className={cap}>Amount (₹)</span>
              <input inputMode="decimal" value={form.amount} onChange={(e) => set({ amount: e.target.value.replace(/[^\d.]/g, '') })} placeholder="0.00" className={cn(inp, 'text-right font-bold tabular-nums')} />
            </label>
            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className={cap}>Narration</span>
              <input value={form.narration} onChange={(e) => set({ narration: e.target.value })} placeholder="optional" className={inp} />
            </label>
          </div>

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
                <input value={p.name} onChange={(e) => setPart(i, { name: e.target.value })} placeholder="Part name" className={cn(inp, 'h-8 min-w-[140px] flex-1')} />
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

