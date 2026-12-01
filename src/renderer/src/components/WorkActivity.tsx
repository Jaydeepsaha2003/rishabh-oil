import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DatePicker } from '@/components/ui/date-picker'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatDate, todayISO } from '@/lib/format'
import { cn } from '@/lib/utils'

type Row = Record<string, unknown>
const n = (v: unknown): number => Number(v) || 0

// The log is stamped in UTC — shown at the mill's own clock.
const local = (utc: unknown): { day: string; time: string } => {
  const d = new Date(`${String(utc || '').replace(' ', 'T')}Z`)
  if (Number.isNaN(d.getTime())) return { day: '', time: '' }
  const p = (x: number): string => String(x).padStart(2, '0')
  return { day: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` }
}
// 'outsideTanker' → 'Outside tanker', 'tbill' stays as typed.
// An action stored as the raw channel word (older entries): in words.
const ACTION_WORDS: Record<string, string> = {
  postBank: 'Posted bank entries', weights: 'Took weighment', complete: 'Completed weighment', tick: 'Ticked a task done',
  untick: 'Unticked a task', redo: 'Ticked a task again', tdsPost: 'Booked customer TDS', tdsRemove: 'Removed customer TDS',
  setLineAllocs: 'Set Agst Ref', waiveQuality: 'Waived quality readings', shortageNotesSet: 'Set shortage notes',
  linkCommission: 'Linked LC commission', createLedger: 'Created a ledger', editPart: 'Edited an LC part', adjust: 'Adjusted stock',
  activity: 'Opened System activity'
}
const actionOf = (a: unknown): string => {
  const s0 = String(a || '')
  if (ACTION_WORDS[s0]) return ACTION_WORDS[s0]
  // camelCase → words, first letter up ('linkRefund' → 'Link refund').
  if (/^[a-z]+[A-Z]/.test(s0)) {
    const w = s0.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
    return w.charAt(0).toUpperCase() + w.slice(1)
  }
  return s0
}
const sectionOf = (e: unknown): string => {
  const s0 = String(e || '').trim()
  if (!s0) return '—'
  const spaced = s0.replace(/([a-z])([A-Z])/g, '$1 $2')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase()
}

/**
 * SYSTEM ACTIVITY (admin) — what each person actually did in the app, off its
 * own user log: every create, change, delete, post, weighment and tick, grouped
 * by person, each with an OK the admin marks once checked.
 */
export function WorkActivity({ focus }: { focus?: { user: string; date: string } | null } = {}): React.JSX.Element {
  // Opened from the Review board: that person, that day.
  const [from, setFrom] = useState(focus?.date || todayISO())
  const [to, setTo] = useState(focus?.date || todayISO())
  const [who, setWho] = useState(focus?.user || '')
  useEffect(() => {
    if (!focus) return
    setFrom(focus.date)
    setTo(focus.date)
    setWho(focus.user)
  }, [focus])
  const [show, setShow] = useState<'all' | 'open'>('open')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try {
      setRows(await window.api.work.activity({ from, to }))
    } catch (e) {
      toast.error((e as Error).message)
      setRows([])
    }
  }, [from, to])
  useEffect(() => {
    setRows(null)
    void load()
  }, [load])
  const people = useMemo(() => Array.from(new Set((rows || []).map((r) => String(r.username || '')))).filter(Boolean).sort(), [rows])
  const groups = useMemo(() => {
    const m = new Map<string, Row[]>()
    for (const r of rows || []) {
      const u = String(r.username || '')
      if (who && u !== who) continue
      if (!m.has(u)) m.set(u, [])
      m.get(u)!.push(r)
    }
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  }, [rows, who])
  async function mark(ids: number[], ok: boolean): Promise<void> {
    if (!ids.length) return
    setBusy(true)
    try {
      await window.api.work.activityOk(ids, ok)
      // Shown straight away; the server has it.
      setRows((rs) => (rs || []).map((r) => (ids.includes(n(r.id)) ? { ...r, ok_by: ok ? 'you' : null, ok_at: ok ? 'now' : null } : r)))
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-[#DCE7DB] bg-white px-4 py-3">
        <div className="mr-2">
          <div className="text-[15px] font-extrabold text-[#0A1F17]">System activity</div>
          <div className="text-[11.5px] font-semibold text-[#5A6B62]">What each person did in the app, from its own log — check each and mark it OK.</div>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-[145px]"><DatePicker value={from} max={to} onChange={(v) => setFrom(v || todayISO())} /></div>
          <span className="text-[11px] font-bold text-[#5A6B62]">to</span>
          <div className="w-[145px]"><DatePicker value={to} min={from} max={todayISO()} onChange={(v) => setTo(v || todayISO())} /></div>
        </div>
        <div className="w-[220px]">
          <Select value={who || '__all'} onValueChange={(v) => setWho(v === '__all' ? '' : v)}>
            <SelectTrigger className="h-9 bg-white text-[12px] font-bold"><SelectValue placeholder="Everyone" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="__all">Everyone</SelectItem>
              {people.map((p) => (
                <SelectItem key={p} value={p}>{p}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex overflow-hidden rounded-[7px] border border-[#C3D2C6]">
          {([['open', 'Not checked'], ['all', 'All']] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setShow(k)} className={cn('px-3 py-1.5 text-[11.5px] font-extrabold', show === k ? 'bg-[#0B3D2E] text-[#C7F03F]' : 'bg-white text-[#33473E]')}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {rows == null ? (
        <div className="flex justify-center py-12"><Loader2 className="h-5 w-5 animate-spin text-[#8CA396]" /></div>
      ) : groups.length === 0 ? (
        <div className="rounded-[10px] border border-[#DCE7DB] bg-white px-4 py-10 text-center text-[12.5px] font-semibold text-[#5A6B62]">No activity in this period.</div>
      ) : (
        groups.map(([u, list]) => {
          const okCount = list.filter((r) => r.ok_by).length
          const shown = show === 'open' ? list.filter((r) => !r.ok_by) : list
          const isOpen = open[u] ?? true
          return (
            <div key={u} className="overflow-hidden rounded-[10px] border border-[#DCE7DB] bg-white">
              <div className="flex flex-wrap items-center gap-3 border-b border-[#EFF3EE] bg-[#F7FAF6] px-4 py-2.5">
                <button type="button" onClick={() => setOpen((p) => ({ ...p, [u]: !isOpen }))} className="flex items-center gap-2">
                  <ChevronDown className={cn('h-4 w-4 text-[#5A6B62] transition-transform', !isOpen && '-rotate-90')} />
                  <span className="text-[13.5px] font-extrabold text-[#0A1F17]">{u}</span>
                </button>
                <span className="text-[11.5px] font-semibold text-[#5A6B62]">{list.length} action{list.length === 1 ? '' : 's'}</span>
                <span className={cn('rounded-full px-2 py-0.5 text-[10.5px] font-extrabold', okCount === list.length ? 'bg-[#E9F5EE] text-[#0B6B45]' : 'bg-[#FFF4DD] text-[#8A5300]')}>
                  {okCount} of {list.length} OK
                </span>
                {okCount < list.length && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void mark(list.filter((r) => !r.ok_by).map((r) => n(r.id)), true)}
                    className="ml-auto flex h-8 items-center gap-1.5 rounded-[6px] bg-[#0B3D2E] px-3 text-[11.5px] font-extrabold text-[#C7F03F] disabled:opacity-50"
                  >
                    <Check className="h-3.5 w-3.5" /> OK all {list.length - okCount}
                  </button>
                )}
              </div>
              {isOpen &&
                (shown.length === 0 ? (
                  <div className="px-4 py-4 text-[12px] font-semibold text-[#0B6B45]">All checked.</div>
                ) : (
                  shown.map((r) => {
                    const t = local(r.created_at)
                    return (
                      <div key={String(r.id)} className={cn('flex items-start gap-3 border-b border-[#EFF3EE] px-4 py-2 last:border-b-0', !!r.ok_by && 'bg-[#F6FBF7]')}>
                        <div className="w-[92px] flex-none text-[11.5px] font-bold tabular-nums text-[#33473E]">
                          {formatDate(t.day)}
                          <div className="text-[10.5px] font-semibold text-[#8CA396]">{t.time}</div>
                        </div>
                        <span className="mt-0.5 w-[130px] flex-none truncate rounded-[3px] bg-[#EEF3EE] px-1.5 text-[10.5px] font-extrabold uppercase text-[#33473E]" title={String(r.entity || '')}>
                          {sectionOf(r.entity)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] font-bold text-[#0A1F17]">
                            {actionOf(r.action)}
                            {!!(r.entity_key || r.entity_id) &&
                              (/tally|voucher|journal/i.test(String(r.entity || '')) && n(r.entity_id) ? (
                                // A voucher it posted: opens in Accounting.
                                <a
                                  href={`/accounts?co=${n(r.company_id) || 1}&s=voucher&id=${n(r.entity_id)}`}
                                  className="ml-1.5 font-semibold text-[#1B4E82] underline-offset-2 hover:underline"
                                  title="Open this voucher"
                                >
                                  {r.ref_no ? String(r.ref_no) : `voucher #${String(r.entity_id)}`}
                                </a>
                              ) : (
                                <span className="ml-1.5 font-semibold text-[#1B4E82]">{String(r.ref_no || r.entity_key || `#${String(r.entity_id)}`)}</span>
                              ))}
                          </div>
                          {!!String(r.detail || '').trim() && <div className="truncate text-[11px] font-semibold text-[#5A6B62]" title={String(r.detail)}>{String(r.detail)}</div>}
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void mark([n(r.id)], !r.ok_by)}
                          title={r.ok_by ? `OK by ${String(r.ok_by)} — click to take it back` : 'Mark this OK'}
                          className={cn(
                            'flex h-7 flex-none items-center gap-1 rounded-full border px-2.5 text-[11px] font-extrabold',
                            r.ok_by ? 'border-[#BFE3CB] bg-[#E9F5EE] text-[#0B6B45]' : 'border-[#C3D2C6] bg-white text-[#33473E] hover:bg-[#F0F8F3]'
                          )}
                        >
                          <Check className="h-3.5 w-3.5" /> {r.ok_by ? 'OK' : 'Mark OK'}
                        </button>
                      </div>
                    )
                  })
                ))}
            </div>
          )
        })
      )}
    </div>
  )
}
