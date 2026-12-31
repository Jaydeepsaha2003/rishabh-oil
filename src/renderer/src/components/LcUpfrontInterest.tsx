import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Pencil, X } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DatePicker } from '@/components/ui/date-picker'
import { errText, formatDate, formatINR } from '@/lib/format'
import { cn } from '@/lib/utils'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0)
const round2 = (v: number): number => Math.round(v * 100) / 100
const lab = 'mb-1 block text-[10.5px] font-extrabold uppercase tracking-[.07em] text-[#5A6B62]'
const inp = 'h-10 w-full rounded-[4px] border border-[#C3D2C6] bg-white px-3 text-[13px] font-bold tabular-nums text-[#0A1F17] outline-none focus:border-[#0B6B45] disabled:bg-[#F1F5F0] disabled:text-[#5A6B62]'

const contraOf = (e: Row): string => ((e.contra || []) as Row[]).map((x) => x.name).join(', ')
const signed = (v: number): string => `${v < 0 ? '+' : '−'} ${formatINR(Math.abs(v))}`

/** The upfront interest of one LC: what the bank took, entry by entry, and what the books carry. */
export function LcUpfrontInterest({ lcId, onChanged }: { lcId: number; onChanged?: () => void }): React.JSX.Element {
  const [d, setD] = useState<Row | null>(null)
  const [edit, setEdit] = useState(false)
  const load = useCallback(() => {
    void window.api.lc
      .upfrontInterest(lcId)
      .then(setD)
      .catch((e) => toast.error(errText(e)))
  }, [lcId])
  useEffect(load, [load])
  if (!d) return <Loader2 className="m-3 h-4 w-4 animate-spin text-[#8CA396]" />
  const off = round2(n(d.interest) - n(d.worked))
  const line = (k: string, v: string, strong = false): React.JSX.Element => (
    <div className={cn('flex items-baseline justify-between gap-3 py-1 text-[12.5px]', strong ? 'border-t border-[#DCE7DB] font-extrabold text-[#0A1F17]' : 'font-semibold text-[#33473E]')}>
      <span className="min-w-0 break-words">{k}</span>
      <span className="whitespace-nowrap tabular-nums">{v}</span>
    </div>
  )
  return (
    <div className="p-3">
      {(d.entries as Row[]).map((e) => (
        <div key={e.entry_id}>{line(`${formatDate(String(e.entry_date))} · ${n(e.amount) < 0 ? 'given back' : 'taken'} by the bank · ${e.code || e.vch_no || ''}`, signed(n(e.amount)))}</div>
      ))}
      {line(d.voucher ? 'Total the bank took' : 'Total to be paid', formatINR(n(d.total)), (d.entries as Row[]).length > 0)}
      {line('Less bank charges', formatINR(n(d.charges)))}
      {line('Interest', formatINR(n(d.interest)), true)}
      <div className="mt-1 text-[11px] font-semibold text-[#5A6B62]">
        {Math.abs(off) < 0.005 ? 'Same as the worked-out interest' : `Worked out: ${formatINR(n(d.worked))} — ${formatINR(Math.abs(off))} ${off > 0 ? 'more' : 'less'} was taken`}
        {d.voucher ? ` · posted as ${d.voucher.code || 'a voucher'} on ${formatDate(String(d.voucher.date))}` : ' · not posted yet'}
      </div>
      <button type="button" onClick={() => setEdit(true)} className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-[4px] border border-[#C3D2C6] bg-white px-3 text-[12px] font-extrabold text-[#0B3D2E] hover:bg-[#EAF0E9]">
        <Pencil className="h-3.5 w-3.5" /> Change / match to bank
      </button>
      {edit && (
        <LcUpfrontInterestDialog
          lcId={lcId}
          onClose={() => setEdit(false)}
          onSaved={() => {
            load()
            onChanged?.()
          }}
        />
      )}
    </div>
  )
}

/** Tick the bank entries (money out and money back), or type the amount; the interest is what is left after the charges. */
export function LcUpfrontInterestDialog({ lcId, onClose, onSaved }: { lcId: number; onClose: () => void; onSaved?: () => void }): React.JSX.Element {
  const [d, setD] = useState<Row | null>(null)
  const [list, setList] = useState<Row[] | null>(null)
  const [picked, setPicked] = useState<Row[]>([])
  const [range, setRange] = useState({ from: '', to: '' })
  const [q, setQ] = useState('')
  const [f, setF] = useState({ date: '', charges: '', debited: '' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    window.api.lc
      .upfrontInterest(lcId)
      .then((r) => {
        if (!live) return
        setD(r)
        setPicked(r.entries as Row[])
        setF({ date: String(r.voucher?.date || r.paid_on || ''), charges: String(n(r.charges)), debited: String(n(r.total)) })
      })
      .catch((e) => live && toast.error(errText(e)))
    return () => {
      live = false
    }
  }, [lcId])
  useEffect(() => {
    let live = true
    setList(null)
    window.api.lc
      .upfrontChoices(lcId, range.from || undefined, range.to || undefined)
      .then((r) => live && setList(r))
      .catch((e) => {
        if (!live) return
        setList([])
        toast.error(errText(e))
      })
    return () => {
      live = false
    }
  }, [lcId, range.from, range.to])

  const isOn = (e: Row): boolean => picked.some((p) => p.entry_id === e.entry_id)
  const total = picked.length ? round2(picked.reduce((t, e) => t + n(e.amount), 0)) : round2(n(f.debited))
  const charges = round2(n(f.charges))
  const interest = round2(total - charges)
  // Ticked first; then what sits on the same ledger as a ticked one (a part given back); then the nearest amount.
  const expected = d ? round2(n(d.worked) + charges) : 0
  const onLedgers = new Set(picked.map(contraOf))
  const rank = (e: Row): number => (isOn(e) ? 0 : onLedgers.has(contraOf(e)) ? 1 : 2)
  const t = q.trim().toUpperCase().replace(/,/g, '')
  const shown = [...picked.filter((p) => !(list || []).some((e) => e.entry_id === p.entry_id)), ...(list || [])]
    .filter((e) => isOn(e) || !t || [e.code, e.vch_no, e.amount, e.bank, contraOf(e)].some((x) => String(x ?? '').toUpperCase().includes(t)))
    .sort((a, b) => rank(a) - rank(b) || Math.abs(Math.abs(n(a.amount)) - expected) - Math.abs(Math.abs(n(b.amount)) - expected))

  async function save(): Promise<void> {
    setBusy(true)
    try {
      await window.api.lc.saveUpfrontInterest(lcId, { date: f.date, charges, debited: total, entry_ids: picked.map((e) => e.entry_id) })
      toast.success('Interest saved and posted')
      onSaved?.()
      onClose()
    } catch (e) {
      toast.error(errText(e))
    } finally {
      setBusy(false)
    }
  }

  // The voucher as it will be posted.
  const credit = new Map<string, number>()
  for (const x of picked.flatMap((e) => (e.contra || []) as Row[])) credit.set(x.name, round2((credit.get(x.name) || 0) + n(x.amount)))
  const lines: [string, string, number][] = [
    ['Dr', 'Interest', interest],
    ['Dr', 'Bank charges', charges],
    ...(picked.length ? [...credit].map(([k, v]) => [v < 0 ? 'Dr' : 'Cr', k, Math.abs(v)] as [string, string, number]) : [['Cr', 'Our bank', total] as [string, string, number]])
  ]

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      {/* Above the phone's full-screen LC page (z-60), below its calendars (z-70). */}
      <DialogContent className="!z-[65] flex max-h-[92vh] w-[calc(100vw-16px)] max-w-[760px] flex-col gap-0 overflow-hidden !rounded-[6px] border-[#C3D2C6] bg-white p-0 [&>button]:hidden">
        <div className="flex items-center gap-3 bg-[#0B3D2E] px-4 py-3 text-white">
          <DialogTitle className="min-w-0 flex-1 truncate text-[15px] font-extrabold">Interest payment · {String(d?.lc_no || '')}</DialogTitle>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-white/15">
            <X className="h-4 w-4" />
          </button>
        </div>
        {!d ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-[#8CA396]" />
          </div>
        ) : (
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {d.closed && <div className="rounded-[4px] border border-[#EAD9B4] bg-[#FFF8E8] px-3 py-2 text-[12px] font-semibold text-[#7A4B00]">This LC is closed. Only its interest voucher changes — the supplier&apos;s payment and the repayment stay as they are.</div>}
            <div className="overflow-hidden rounded-[5px] border border-[#C9DCCF]">
              <div className="flex flex-wrap items-center gap-2 border-b border-[#E4ECE3] bg-[#F7FAF6] px-3 py-2">
                <span className="mr-auto text-[11.5px] font-extrabold text-[#33473E]">Tick what the bank took, and anything it gave back</span>
                <div className="w-[130px]"><DatePicker value={range.from} onChange={(v) => setRange((p) => ({ ...p, from: v }))} placeholder="From" /></div>
                <div className="w-[130px]"><DatePicker value={range.to} onChange={(v) => setRange((p) => ({ ...p, to: v }))} placeholder="To" /></div>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Amount, voucher or ledger" aria-label="Search bank entries" className={cn(inp, 'h-9 sm:w-[190px]')} />
              </div>
              <div className="max-h-[230px] overflow-y-auto">
                {list == null ? (
                  <div className="flex justify-center py-5">
                    <Loader2 className="h-4 w-4 animate-spin text-[#8CA396]" />
                  </div>
                ) : !shown.length ? (
                  <div className="px-3 py-4 text-[12px] font-semibold text-[#7A8C82]">No bank entry found for these dates. Type the amount below, or bring in the bank statement and tick it later.</div>
                ) : (
                  shown.map((e) => {
                    const on = isOn(e)
                    return (
                      <label key={e.entry_id} className={cn('flex cursor-pointer items-center gap-2.5 border-b border-[#F1F5F0] px-3 py-2 last:border-b-0', on ? 'bg-[#E9F5EE]' : 'hover:bg-[#FAFCF9]')}>
                        <input type="checkbox" checked={on} onChange={() => setPicked((p) => (on ? p.filter((x) => x.entry_id !== e.entry_id) : [...p, e]))} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12px] font-bold text-[#0A1F17]">
                            {formatDate(String(e.entry_date))} · {String(e.code || '')} · <span className="capitalize">{String(e.vch_type).toLowerCase()}</span> {String(e.vch_no || '')}
                          </span>
                          <span className="block truncate text-[10.5px] font-semibold text-[#7A8C82]" title={`${contraOf(e)} · ${e.bank}`}>
                            {contraOf(e)} · {String(e.bank)}
                          </span>
                        </span>
                        <span className={cn('whitespace-nowrap text-[12.5px] font-extrabold tabular-nums', n(e.amount) < 0 ? 'text-[#0B6B45]' : 'text-[#B3261E]')}>{signed(n(e.amount))}</span>
                      </label>
                    )
                  })
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label>
                <span className={lab}>{picked.length ? 'Total of the ticked entries' : 'Amount the bank took'}</span>
                <input type="number" step="0.01" min="0" disabled={picked.length > 0} value={picked.length ? String(total) : f.debited} onChange={(e) => setF((p) => ({ ...p, debited: e.target.value }))} className={inp} />
              </label>
              <label>
                <span className={lab}>Of it, bank charges</span>
                <input type="number" step="0.01" min="0" value={f.charges} onChange={(e) => setF((p) => ({ ...p, charges: e.target.value }))} className={inp} />
              </label>
              <div>
                <span className={lab}>Date of the interest entry</span>
                <DatePicker value={f.date} onChange={(v) => setF((p) => ({ ...p, date: v }))} />
              </div>
            </div>

            <div className="rounded-[5px] border border-[#D6E2D6] bg-[#F7FBF4] px-3 py-2">
              <div className="mb-1 text-[10.5px] font-extrabold uppercase tracking-[.07em] text-[#5A6B62]">{picked.length ? 'Journal' : 'Payment'} it will post</div>
              {lines.map(([side, k, v], i) => (
                <div key={i} className="flex items-baseline justify-between gap-3 py-0.5 text-[12.5px] font-bold text-[#0A1F17]">
                  <span className="min-w-0 break-words"><span className={side === 'Dr' ? 'text-[#0B6B45]' : 'text-[#1B4E82]'}>{side}</span> {k}</span>
                  <span className={cn('whitespace-nowrap tabular-nums', v < 0 && 'text-[#B3261E]')}>{formatINR(v)}</span>
                </div>
              ))}
              <div className="mt-1 text-[11px] font-semibold text-[#5A6B62]">Worked out from the LC&apos;s terms: {formatINR(n(d.worked))} interest.{picked.length > 0 && ' The ticked bank entries stay as they are.'}</div>
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2 border-t border-[#E4ECE3] px-4 py-3">
          <button type="button" onClick={onClose} disabled={busy} className="h-10 rounded-[4px] border border-[#C3D2C6] px-4 text-[12.5px] font-bold text-[#33473E]">Cancel</button>
          <button type="button" onClick={() => void save()} disabled={busy || !d || !(total > 0) || interest < 0 || !f.date} className="h-10 rounded-[4px] bg-[#0B3D2E] px-5 text-[12.5px] font-extrabold text-[#C7F03F] disabled:opacity-50">
            {busy ? 'Saving…' : 'Save and post'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
