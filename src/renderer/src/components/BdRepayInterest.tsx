import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { formatDate, formatINR } from '@/lib/format'
import { cn } from '@/lib/utils'

type Row = Record<string, unknown>
const n = (v: unknown): number => Number(v) || 0
const r2 = (v: number): number => Math.round(v * 100) / 100

/**
 * SETTLE A REPAYMENT'S INTEREST — asked after a repayment that carried interest
 * (the user's rule): the bill's own days take their share first, and what is
 * left is set against the NBFC's bills the user picks — those repaid in the same
 * debit and every open one — each showing the interest still due to that day.
 * Record only: the vouchers are as booked.
 */
export function BdRepayInterest({ repId, onClose, onDone }: { repId: number | null; onClose: () => void; onDone?: () => void }): React.JSX.Element {
  const [p, setP] = useState<Row | null>(null)
  const [amt, setAmt] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!repId) return
    setP(null)
    void window.api.billDiscounting
      .repayInterestPreview(repId)
      .then((x) => {
        setP(x)
        const c = (x.candidates as Row[]) || []
        const kx = n(x.gross) > 0 ? 1 - n(x.tds) / n(x.gross) : 1
        const init: Record<number, string> = {}
        for (const k of c) if (n(k.current) > 0) init[n(k.bd_id)] = String(r2(n(k.current) * kx))
        setAmt(init)
      })
      .catch((e) => {
        toast.error((e as Error).message)
        onClose()
      })
  }, [repId, onClose])
  const cands = (p?.candidates as Row[]) || []
  // Net of TDS: the share of the gross the bank actually debited.
  const k = n(p?.gross) > 0 ? 1 - n(p?.tds) / n(p?.gross) : 1
  const net = (g: unknown): number => r2(n(g) * k)
  const remaining = net(p?.remaining)
  const given = useMemo(() => r2(Object.values(amt).reduce((t, v) => t + n(v), 0)), [amt])
  const left = r2(remaining - given)
  // Oldest first: the bills of the same debit, then the open ones by funding.
  const fillFifo = (): void => {
    let room = remaining
    const next: Record<number, string> = {}
    for (const c of [...cands.filter((x) => x.in_debit), ...cands.filter((x) => !x.in_debit)]) {
      if (room <= 0.004) break
      const take = r2(Math.min(room, net(c.due)))
      if (take > 0.004) next[n(c.bd_id)] = String(take)
      room = r2(room - take)
    }
    setAmt(next)
  }
  async function apply(lines: { bd_id: number; gross: number }[]): Promise<void> {
    if (!repId) return
    setBusy(true)
    try {
      const r = await window.api.billDiscounting.repayInterestApply(repId, lines)
      toast.success(r.moved > 0 ? `${formatINR(net(r.moved))} of the interest set against ${lines.length} bill${lines.length === 1 ? '' : 's'}` : `The interest stays on ${String(p?.bd_no || 'the bill')}`)
      onDone?.()
      onClose()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const open = !!repId
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      {/* Above the bill's own drawer, which it opens from. */}
      <DialogContent overlayClassName="z-[110]" className="z-[120] max-h-[90vh] w-[calc(100vw-2rem)] max-w-3xl gap-0 overflow-hidden rounded-[12px] border-0 bg-[#F1F5EF] p-0 [&>button]:text-white/70">
        <div className="bg-[#0B3D2E] px-5 pb-3.5 pt-4">
          <div className="text-[11px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">Bill discounting · interest with the repayment</div>
          <DialogTitle className="mt-1 text-[19px] font-extrabold text-white">
            Settle the interest{p ? ` — ${String(p.bd_no)} on ${formatDate(String(p.on))}` : ''}
          </DialogTitle>
        </div>
        {!p ? (
          <div className="flex justify-center py-12">
            <Loader2 className="h-5 w-5 animate-spin text-[#8CA396]" />
          </div>
        ) : (
          <div className="max-h-[calc(90vh-140px)] space-y-3 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-3 overflow-hidden rounded-[10px] border border-[#DCE7DB] bg-white">
              {[
                ['Interest paid (net)', formatINR(net(p.gross)), `${formatINR(n(p.gross))} less ${formatINR(n(p.tds))} TDS`, '#0A1F17'],
                [`${String(p.bd_no)}'s own days`, formatINR(net(p.own)), `${formatDate(String(p.own_from))} → ${formatDate(String(p.on))}`, '#0B6B45'],
                ['Left to settle', formatINR(Math.max(0, left)), left < -0.5 ? `${formatINR(-left)} too much` : given > 0 ? `of ${formatINR(remaining)}` : 'pick the bills below', left < -0.5 ? '#B3261E' : '#8A5300']
              ].map(([k, v, sub, col], i) => (
                <div key={i} className={cn('px-4 py-3', i > 0 && 'border-l border-[#EFF3EE]')}>
                  <div className="text-[10px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">{k}</div>
                  <div className="mt-1 text-[17px] font-extrabold tabular-nums" style={{ color: col }}>{v}</div>
                  <div className="text-[11px] font-semibold text-[#5A6B62]">{sub}</div>
                </div>
              ))}
            </div>
            {remaining <= 0.5 ? (
              <div className="rounded-[10px] border border-[#BFE3CB] bg-[#E9F5EE] px-4 py-3 text-[12.5px] font-bold text-[#0B6B45]">
                The interest paid is all {String(p.bd_no)}'s own — nothing left to settle.
              </div>
            ) : (
              <div className="overflow-hidden rounded-[10px] border border-[#DCE7DB] bg-white">
                <div className="flex items-center justify-between border-b border-[#EFF3EE] bg-[#F7FAF6] px-4 py-2">
                  <span className="text-[10.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">Set the rest against — {String(p.nbfc || 'the NBFC')}'s bills</span>
                  <button type="button" onClick={fillFifo} className="rounded-[6px] border border-[#C3D2C6] bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#0B3D2E] hover:bg-[#F0F8F3]">
                    Fill oldest first
                  </button>
                </div>
                {cands.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[12.5px] font-semibold text-[#5A6B62]">No other bill of this NBFC has interest due to that day.</div>
                ) : (
                  cands.map((c) => {
                    const id = n(c.bd_id)
                    const v = amt[id] ?? ''
                    return (
                      <div key={id} className="flex items-center gap-3 border-b border-[#EFF3EE] px-4 py-2.5 last:border-b-0">
                        <input
                          type="checkbox"
                          checked={n(v) > 0}
                          onChange={(e) =>
                            setAmt((m) => {
                              const next = { ...m }
                              if (e.target.checked) next[id] = String(r2(Math.max(0, Math.min(net(c.due), left))))
                              else delete next[id]
                              return next
                            })
                          }
                          className="h-4 w-4 accent-[#0B3D2E]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="rounded-[4px] bg-[#0B3D2E] px-1.5 text-[11.5px] font-extrabold text-[#C7F03F]">{String(c.bd_no)}</span>
                            {c.in_debit ? (
                              <span className="rounded-[3px] border border-[#C6DAF0] bg-[#EAF0FA] px-1 text-[10px] font-extrabold uppercase text-[#1B4E82]">same debit</span>
                            ) : (
                              <span className="rounded-[3px] border border-[#DCE7DB] bg-[#F1F5EF] px-1 text-[10px] font-extrabold uppercase text-[#5A6B62]">{String(c.status) === 'repaid' ? 'repaid' : 'open'}</span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[11.5px] font-semibold text-[#33473E]">{String(c.party || '')}</div>
                        </div>
                        <div className="w-[130px] text-right">
                          <div className="text-[10px] font-extrabold uppercase tracking-[.1em] text-[#8CA396]">Interest due (net)</div>
                          <div className="text-[13px] font-bold tabular-nums text-[#0A1F17]">{formatINR(net(c.due))}</div>
                        </div>
                        <input
                          type="number"
                          value={v}
                          placeholder="0.00"
                          onChange={(e) => setAmt((m) => ({ ...m, [id]: e.target.value }))}
                          className="h-9 w-[130px] rounded-[6px] border border-[#C3D2C6] bg-white px-2 text-right text-[13px] font-bold tabular-nums"
                        />
                      </div>
                    )
                  })
                )}
              </div>
            )}
            <p className="text-[11px] font-semibold text-[#5A6B62]">
              Record only — the vouchers stay as booked. What you set against a bill counts as that bill's interest paid. Anything left stays on {String(p.bd_no)}, to claim back from the NBFC.
            </p>
          </div>
        )}
        <div className="flex items-center justify-end gap-2 border-t border-[#DCE7DB] bg-white px-5 py-3">
          <button type="button" disabled={busy || !p} onClick={() => void apply([])} className="rounded-[6px] border border-[#C3D2C6] bg-white px-3 py-2 text-[12px] font-extrabold text-[#33473E] hover:bg-[#F7FAF6] disabled:opacity-50">
            Keep it all on {String(p?.bd_no || 'this bill')}
          </button>
          <button
            type="button"
            disabled={busy || !p || remaining <= 0.5 || given <= 0.004 || left < -0.5}
            onClick={() =>
              void apply(
                Object.entries(amt)
                  .map(([id, v]) => ({ bd_id: Number(id), gross: r2(k > 0 ? n(v) / k : n(v)) }))
                  .filter((x) => x.gross > 0.004)
              )
            }
            className="rounded-[6px] bg-[#0B3D2E] px-4 py-2 text-[12px] font-extrabold text-[#C7F03F] hover:bg-[#0E4A38] disabled:opacity-50"
          >
            {busy ? 'Saving…' : `Settle ${formatINR(given)}`}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
