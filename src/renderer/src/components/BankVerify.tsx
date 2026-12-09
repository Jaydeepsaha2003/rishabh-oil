import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Circle, ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DatePicker } from '@/components/ui/date-picker'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, formatINR } from '@/lib/format'
import { cn } from '@/lib/utils'
import { colFilter, useColFilterStore } from '@/lib/colFilters'

type Row = Record<string, unknown>
const n = (v: unknown): number => Number(v) || 0
type SortKey = 'date' | 'voucher' | 'bank' | 'party' | 'amount'

/**
 * BANK BOOK VERIFICATION — admin only. Every payment / receipt through a bank:
 * open it to set its Agst Ref (bill-wise), then mark it done. The mark records
 * who checked it and when; nothing in the books changes.
 */
export function BankVerify({
  companyId,
  period,
  onOpen
}: {
  companyId?: number
  period?: { from: string; to: string }
  onOpen: (entryId: number) => void
}): React.JSX.Element {
  // EVERYTHING ON THIS SCREEN OUTLIVES A TRIP TO A VOUCHER AND BACK (Agst Ref
  // set, saved, back here): kept for this browser tab, scroll position too.
  const kept = useMemo((): Row => {
    try {
      return JSON.parse(sessionStorage.getItem('acc.bankverify') || '{}') as Row
    } catch {
      return {}
    }
  }, [])
  const [state, setState] = useState<'pending' | 'done' | 'all'>((kept.state as 'pending' | 'done' | 'all') || 'pending')
  // Its own date range, starting from the books' period.
  const [from, setFrom] = useState(String(kept.from || period?.from || ''))
  const [to, setTo] = useState(String(kept.to || period?.to || ''))
  const firstPeriod = useRef(true)
  useEffect(() => {
    // The period on arrival is the one kept; a change of period afterwards resets the dates.
    if (firstPeriod.current) {
      firstPeriod.current = false
      return
    }
    setFrom(period?.from || '')
    setTo(period?.to || '')
  }, [period?.from, period?.to])
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState(String(kept.q || ''))
  const [kind, setKind] = useState<'all' | 'PAYMENT' | 'RECEIPT'>((kept.kind as 'all' | 'PAYMENT' | 'RECEIPT') || 'all')
  const [bank, setBank] = useState(String(kept.bank || ''))
  // Agst Ref: every voucher, those whose party line is still On Account, or those set against a bill.
  const [refs, setRefs] = useState<'all' | 'open' | 'set'>((kept.refs as 'all' | 'open' | 'set') || 'all')
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>((kept.sort as { key: SortKey; dir: 'asc' | 'desc' }) || { key: 'date', dir: 'asc' })
  const scroller = useRef<HTMLDivElement | null>(null)
  const scrollTop = useRef(Number(kept.scroll) || 0)
  useEffect(() => {
    try {
      sessionStorage.setItem('acc.bankverify', JSON.stringify({ state, from, to, q, kind, bank, refs, sort, scroll: scrollTop.current }))
    } catch {
      /* storage blocked: the filters just don't carry over */
    }
  }, [state, from, to, q, kind, bank, refs, sort])
  const [busy, setBusy] = useState<number | null>(null)
  const load = useCallback(async () => {
    try {
      setRows(await window.api.bankVerify.list({ companyId, from: from || undefined, to: to || undefined, state }))
    } catch (e) {
      toast.error((e as Error).message)
      setRows([])
    }
  }, [companyId, from, to, state])
  useEffect(() => {
    setRows(null)
    void load()
  }, [load])
  // Back from a voucher (Agst Ref set): read again.
  useEffect(() => {
    const f = (): void => void load()
    window.addEventListener('focus', f)
    return () => window.removeEventListener('focus', f)
  }, [load])
  const banks = useMemo(() => Array.from(new Set((rows || []).map((r) => String(r.bank || '')).filter(Boolean))).sort(), [rows])
  const openOnAccount = (r: Row): boolean => ((r.parties as Row[]) || []).some((p) => p.billwise && !((p.refs as Row[]) || []).length)
  const hasRef = (r: Row): boolean => ((r.parties as Row[]) || []).some((p) => ((p.refs as Row[]) || []).length > 0)
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    const list = (rows || []).filter((r) => {
      if (kind !== 'all' && String(r.vch_type) !== kind) return false
      if (bank && String(r.bank || '') !== bank) return false
      if (refs === 'open' && !openOnAccount(r)) return false
      if (refs === 'set' && !hasRef(r)) return false
      if (!t) return true
      return [r.code, r.vch_no, r.bank, r.narration, ...((r.parties as Row[]) || []).map((p) => p.name)]
        .map((x) => String(x || ''))
        .join(' ')
        .toLowerCase()
        .includes(t)
    })
    const val = (r: Row): string | number =>
      sort.key === 'date'
        ? `${String(r.entry_date)}|${String(n(r.id)).padStart(9, '0')}`
        : sort.key === 'voucher'
          ? String(r.code || r.vch_no || '')
          : sort.key === 'bank'
            ? String(r.bank || '')
            : sort.key === 'party'
              ? String(((r.parties as Row[]) || [])[0]?.name || '')
              : n(r.amount)
    return [...list].sort((a, b) => {
      const x = val(a)
      const y = val(b)
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
      return sort.dir === 'asc' ? c : -c
    })
  }, [rows, q, kind, bank, refs, sort])
  // Excel-style funnel (and sort) on every column, over what the switches above leave.
  const colF = useColFilterStore()
  const cf = colFilter(colF, 'bankverify', shown, [
    { key: 'date', get: (r) => formatDate(String(r.entry_date)), sort: 'num' },
    { key: 'voucher', get: (r) => String(r.code || r.vch_no || `#${String(r.id)}`) },
    { key: 'type', get: (r) => (String(r.vch_type) === 'PAYMENT' ? 'Payment' : String(r.vch_type) === 'RECEIPT' ? 'Receipt' : String(r.vch_type || '')) },
    { key: 'bank', get: (r) => r.bank || '' },
    { key: 'party', get: (r) => ((r.parties as Row[]) || []).map((p) => String(p.name || '')) },
    {
      key: 'ref',
      get: (r) => {
        const ps = ((r.parties as Row[]) || []).filter((p) => p.billwise)
        if (!ps.length) return 'Not bill-wise'
        return ps.flatMap((p) => (((p.refs as Row[]) || []).length ? ((p.refs as Row[]) || []).map((x) => `Agst ${String(x.ref)}`) : ['On Account — no Agst Ref']))
      }
    },
    { key: 'amount', get: (r) => formatINR(n(r.amount)), sort: 'num' },
    { key: 'status', get: (r) => (r.done ? `Done · ${String(r.verified_by || '')}` : 'To verify') }
  ])
  const list = cf.rows
  const total = useMemo(() => list.reduce((t, r) => t + n(r.amount), 0), [list])
  // Back at the voucher you left from: the scroll is put back once the list is in.
  const restored = useRef(false)
  useEffect(() => {
    if (restored.current || rows == null || !scroller.current) return
    restored.current = true
    if (scrollTop.current > 0) scroller.current.scrollTop = scrollTop.current
  }, [rows])
  // CTRL+Z: every mark (done or taken back) can be undone, newest first.
  const undoStack = useRef<{ id: number; code: string; done: boolean }[]>([])
  async function mark(r: Row, done: boolean, undoing = false): Promise<void> {
    setBusy(n(r.id))
    try {
      await window.api.bankVerify.set(n(r.id), done)
      const code = String(r.code || r.vch_no || `#${String(r.id)}`)
      if (undoing) toast.success(`Undone — ${code} is ${done ? 'done' : 'back to verify'}`)
      else {
        undoStack.current.push({ id: n(r.id), code, done: !done })
        toast.success(`${code} ${done ? 'marked done' : 'back to verify'} — Ctrl+Z to undo`)
      }
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return
      const t = e.target as HTMLElement | null
      // Ctrl+Z in a box undoes the typing, not a mark.
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
      const last = undoStack.current.pop()
      if (!last) return void toast.info('Nothing to undo')
      e.preventDefault()
      void mark({ id: last.id, code: last.code }, last.done, true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const seg = <T extends string>(val: T, set: (v: T) => void, opts: [T, string][]): React.JSX.Element => (
    <div className="flex flex-none overflow-hidden rounded-[7px] border border-[#C3D2C6]">
      {opts.map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => set(k)}
          className={cn('px-3 py-1.5 text-[11.5px] font-extrabold', val === k ? 'bg-[#0B3D2E] text-[#C7F03F]' : 'bg-white text-[#33473E] hover:bg-[#F0F8F3]')}
        >
          {label}
        </button>
      ))}
    </div>
  )
  return (
    // Scrolls on its own: the screen it sits in does not.
    <div
      ref={scroller}
      onScroll={(e) => {
        scrollTop.current = (e.target as HTMLDivElement).scrollTop
        try {
          const k = JSON.parse(sessionStorage.getItem('acc.bankverify') || '{}') as Row
          sessionStorage.setItem('acc.bankverify', JSON.stringify({ ...k, scroll: scrollTop.current }))
        } catch {
          /* ignore */
        }
      }}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
    >
      <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#DCE7DB] bg-white px-4 py-3">
        <div className="mr-2">
          <div className="text-[15px] font-extrabold text-[#0A1F17]">Bank book verification</div>
          <div className="text-[11.5px] font-semibold text-[#5A6B62]">Admin only · open each bank payment / receipt, set its Agst Ref, then mark it done.</div>
        </div>
        {seg(state, setState, [
          ['pending', 'To verify'],
          ['done', 'Done'],
          ['all', 'All']
        ])}
        <div className="flex flex-none items-center gap-1.5">
          <div className="w-[150px]">
            <DatePicker value={from} max={to || undefined} onChange={(v) => setFrom(v || '')} />
          </div>
          <span className="text-[11px] font-bold text-[#5A6B62]">to</span>
          <div className="w-[150px]">
            <DatePicker value={to} min={from || undefined} onChange={(v) => setTo(v || '')} />
          </div>
        </div>
        <span className="ml-auto text-[11.5px] font-semibold text-[#5A6B62]">
          {rows ? `${list.length} voucher${list.length === 1 ? '' : 's'} · ${formatINR(total)}` : ''}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#DCE7DB] bg-white px-4 py-2.5">
        {seg(kind, setKind, [
          ['all', 'All'],
          ['PAYMENT', 'Payments'],
          ['RECEIPT', 'Receipts']
        ])}
        {seg(refs, setRefs, [
          ['all', 'Any Agst Ref'],
          ['open', 'On Account — no Agst Ref'],
          ['set', 'Agst Ref set']
        ])}
        <div className="w-[260px] flex-none">
          <Select searchable value={bank || '__all'} onValueChange={(v) => setBank(v === '__all' ? '' : v)}>
            <SelectTrigger className="h-8 bg-white text-[12px] font-bold"><SelectValue placeholder="All banks" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__all">All banks</SelectItem>
              {banks.map((b) => (
                <SelectItem key={b} value={b}>{b}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Voucher, bank, party, narration"
          className="h-8 min-w-[220px] flex-1 rounded-[7px] border border-[#C3D2C6] px-3 text-[12.5px] font-semibold"
        />
        {(kind !== 'all' || refs !== 'all' || bank || q || cf.active > 0) && (
          <button
            type="button"
            onClick={() => {
              setKind('all')
              setRefs('all')
              setBank('')
              setQ('')
              cf.clear()
            }}
            className="text-[11.5px] font-extrabold uppercase text-[#1B4E82] hover:underline"
          >
            Clear
          </button>
        )}
      </div>
      {rows == null ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-[#8CA396]" />
        </div>
      ) : (
        <div className="rounded-[10px] border border-[#DCE7DB] bg-white">
          <table className="w-full min-w-[1000px] text-[12.5px]">
            <thead className="sticky top-0 z-10 bg-[#0B3D2E] text-[10px] font-extrabold uppercase tracking-[.1em] text-[#DCEFE4]">
              <tr>
                <th className="px-3 py-2.5 text-left">{cf.head('date', 'Date', { onDark: true })}</th>
                <th className="px-3 py-2.5 text-left">
                  <div className="flex flex-col gap-0.5">
                    {cf.head('voucher', 'Voucher', { onDark: true })}
                    {cf.head('type', 'Type', { onDark: true })}
                  </div>
                </th>
                <th className="px-3 py-2.5 text-left">{cf.head('bank', 'Bank', { onDark: true })}</th>
                <th className="px-3 py-2.5 text-left">
                  <div className="flex items-center gap-3">
                    {cf.head('party', 'Party', { onDark: true })}
                    {cf.head('ref', 'Agst Ref', { onDark: true })}
                  </div>
                </th>
                <th className="px-3 py-2.5 text-right">{cf.head('amount', 'Amount', { onDark: true, align: 'end' })}</th>
                <th className="px-3 py-2.5 text-right">{cf.head('status', 'Status', { onDark: true, align: 'end' })}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={String(r.id)} className={cn('border-t border-[#EFF3EE] align-top', !!r.done && 'bg-[#F6FBF7]')}>
                  <td className="whitespace-nowrap px-3 py-2 font-semibold tabular-nums">{formatDate(String(r.entry_date))}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {/* Payment in red, receipt in green. */}
                    <button
                      type="button"
                      onClick={() => onOpen(n(r.id))}
                      className={cn('flex items-center gap-1 font-extrabold hover:underline', String(r.vch_type) === 'PAYMENT' ? 'text-[#B3261E]' : String(r.vch_type) === 'RECEIPT' ? 'text-[#0B6B45]' : 'text-[#1B4E82]')}
                      title="Open the voucher — set its Agst Ref (bill-wise) there"
                    >
                      {String(r.code || r.vch_no || `#${String(r.id)}`)} <ExternalLink className="h-3 w-3" />
                    </button>
                    <div className={cn('text-[10.5px] font-bold uppercase', String(r.vch_type) === 'PAYMENT' ? 'text-[#B3261E]/80' : String(r.vch_type) === 'RECEIPT' ? 'text-[#0B6B45]/80' : 'text-[#5A6B62]')}>{String(r.vch_type)}</div>
                  </td>
                  <td className="max-w-[220px] px-3 py-2 text-[11.5px] font-semibold text-[#33473E]">{String(r.bank || '')}</td>
                  <td className="px-3 py-2">
                    {((r.parties as Row[]) || []).map((p, i) => {
                      const prefs = (p.refs as Row[]) || []
                      return (
                        <div key={i} className="mb-1 last:mb-0">
                          <span className="font-bold text-[#0A1F17]">{String(p.name)}</span>{' '}
                          <span className="text-[11px] font-semibold text-[#5A6B62]">{formatINR(n(p.amount))} {String(p.side)}</span>
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {!p.billwise ? null : prefs.length ? (
                              prefs.map((x, j) => (
                                <span key={j} className="rounded-[3px] border border-[#BFE3CB] bg-[#E9F5EE] px-1.5 text-[10.5px] font-bold text-[#0B6B45]">
                                  Agst {String(x.ref)} · {formatINR(n(x.amount))}
                                </span>
                              ))
                            ) : (
                              <span className="rounded-[3px] border border-[#F1D9A6] bg-[#FFF4DD] px-1.5 text-[10.5px] font-bold text-[#8A5300]">On Account — no Agst Ref</span>
                            )}
                          </div>
                        </div>
                      )
                    })}
                    {/* Already broken down on the voucher: its parts, so it is not done twice. */}
                    {((r.parts as Row[]) || []).length > 0 && (
                      <div className="mt-1">
                        <span
                          className="inline-block rounded-[3px] border border-[#C6DAF0] bg-[#EAF0FA] px-1.5 text-[10.5px] font-bold text-[#1B4E82]"
                          title={((r.parts as Row[]) || []).map((x) => `${String(x.name)} — ${formatINR(n(x.amount))}`).join(' | ')}
                        >
                          Breakdown · {((r.parts as Row[]) || []).length} part{((r.parts as Row[]) || []).length === 1 ? '' : 's'}:{' '}
                          {((r.parts as Row[]) || []).slice(0, 3).map((x) => `${String(x.name)} ${formatINR(n(x.amount))}`).join(' · ')}
                          {((r.parts as Row[]) || []).length > 3 ? ' …' : ''}
                        </span>
                      </div>
                    )}
                    {!!String(r.narration || '').trim() && <div className="mt-1 max-w-[520px] truncate text-[10.5px] text-[#7A8C82]" title={String(r.narration)}>{String(r.narration)}</div>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-extrabold tabular-nums">{formatINR(n(r.amount))}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {r.done ? (
                      <button
                        type="button"
                        disabled={busy === n(r.id)}
                        onClick={() => void mark(r, false)}
                        title={`Checked by ${String(r.verified_by || '—')} on ${String(r.verified_at || '').slice(0, 16)} — click to take the mark back`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#BFE3CB] bg-[#E9F5EE] px-2.5 py-1 text-[11px] font-extrabold text-[#0B6B45]"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Done · {String(r.verified_by || '')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy === n(r.id)}
                        onClick={() => void mark(r, true)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[#C3D2C6] bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#33473E] hover:bg-[#F0F8F3]"
                      >
                        {busy === n(r.id) ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Circle className="h-3.5 w-3.5" />} Mark done
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {list.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center font-semibold text-[#5A6B62]">
                    {state === 'pending' ? 'Nothing left to verify here.' : 'No bank voucher here.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
