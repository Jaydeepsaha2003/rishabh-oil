import { useCallback, useRef, useState } from 'react'
import { SearchSelect } from '@/components/SearchSelect'
import { toast } from 'sonner'
import { useDrawerEscape } from '@/lib/escape'
// THE BILL, OPENED OUT.
// -----------------------------------------------------------------------------
// Clicking a row used to unfold a strip of four cards underneath it. That was
// the right instinct — keep the answer beside the question — and the wrong
// shape: the four figures are the smallest part of what a bill is, and a strip
// wedged between two rows has nowhere to put the rest of it. Where the money
// actually went, when the bill moves, what was agreed, what has been repaid:
// none of that fits under a row, and all of it is what somebody opens a bill
// to find out.
//
// So it is a panel from the right, built to the Treasury canvas: a forest
// header carrying the bill's identity, a body of cards down the middle, and a
// footer holding the actions. The register stays visible behind the scrim, so
// the bill can still be read against the ones around it.
//
// On a phone it is the same panel full-width with the same order, because the
// order IS the explanation — identity, money, where it went, when, terms,
// repayment — and re-cutting it for a small screen would break the argument.
import { useEffect } from 'react'
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  CircleDollarSign,
  Info,
  Landmark,
  Pencil,
  Percent,
  Plus,
  Trash2,
  Users,
  X
} from 'lucide-react'
import { formatDate, formatINR, formatNum, todayISO } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { adjKindsLabel, adjPostsTo } from '@/components/AdjChargePicker'
import { BdRepaymentEdit } from '@/components/BdRepaymentEdit'
import { BdRepayInterest } from '@/components/BdRepayInterest'
import { isRefundDue } from '@/lib/refundDue'
import { RefundReceived } from '@/components/RefundReceived'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0)
const s = (v: unknown): string => (v == null ? '' : String(v))
const round2 = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100

// Days from today, local. Negative is overdue.
function daysTo(date: unknown): number | null {
  const d = s(date).slice(0, 10)
  if (!d) return null
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.round((new Date(`${d}T00:00:00`).getTime() - today) / 86400000)
}

/* -------------------------------------------------------------------------- */
/* The pieces, exactly as the canvas draws them                               */
/* -------------------------------------------------------------------------- */

function Card({
  children,
  className,
  tone
}: {
  children: React.ReactNode
  className?: string
  tone?: 'plain' | 'green'
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex-none overflow-hidden rounded-[4px] border bg-white',
        tone === 'green' ? 'border-[#BFE3CB]' : 'border-[#D6E2D6]',
        className
      )}
    >
      {children}
    </div>
  )
}

function CardHead({
  icon: Icon,
  children,
  tone
}: {
  icon?: React.ComponentType<{ className?: string }>
  children: React.ReactNode
  tone?: 'plain' | 'green'
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 border-b px-3.5 py-[11px]',
        tone === 'green' ? 'border-b-[#BFE3CB] bg-[#F4FBF6]' : 'border-b-[#E4ECE3] bg-[#F7FAF6]'
      )}
    >
      {Icon && <Icon className={cn('h-[17px] w-[17px] shrink-0', tone === 'green' ? 'text-[#0B6B45]' : 'text-[#33473E]')} />}
      <span
        className={cn(
          'text-[10.5px] font-extrabold uppercase tracking-[.13em]',
          tone === 'green' ? 'text-[#0B6B45]' : 'text-[#33473E]'
        )}
      >
        {children}
      </span>
    </div>
  )
}

/* -------------------------------------------------------------------------- */

// UPFRONT INTEREST, RECORDED WHEN IT IS ACTUALLY PAID.
//
// A bill opened with interest "settled upfront" leaves the interest out of its
// disbursement voucher, because the NBFC takes it separately — usually a debit
// on the bank statement. Until that payment is recorded the interest is in no
// ledger at all. It is recorded here, once, with the date and bank the
// statement shows; a second press returns the same voucher rather than
// charging the interest again, and it can be reversed if it was wrong.
function UpfrontInterestCard({ bill, onChanged }: { bill: Row; onChanged?: () => void }): React.JSX.Element | null {
  const [date, setDate] = useState(todayISO())
  const [bank, setBank] = useState('')
  const [banks, setBanks] = useState<Row[]>([])
  const [busy, setBusy] = useState(false)
  const recorded = n(bill.upfront_interest_journal_entry_id) > 0
  const funded = s(bill.payment_received_date).slice(0, 10)
  useEffect(() => {
    if (recorded) return
    let gone = false
    void window.api.journal
      .accountNames()
      .then((a) => !gone && setBanks(a.filter((x) => ['Bank Accounts', 'Bank OD A/c'].includes(s(x.acc_group)))))
      .catch(() => undefined)
    return () => {
      gone = true
    }
  }, [recorded])
  if (!Number(bill.interest_upfront) || !funded) return null

  async function record(): Promise<void> {
    if (!bank) return void toast.error('Pick the bank the interest was paid from')
    setBusy(true)
    try {
      await window.api.billDiscounting.upfrontInterest(Number(bill.id), date, bank)
      toast.success('Upfront interest recorded')
      onChanged?.()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function reverse(): Promise<void> {
    if (!window.confirm('Reverse the recorded upfront interest? Its voucher is removed.')) return
    setBusy(true)
    try {
      await window.api.billDiscounting.reverseUpfrontInterest(Number(bill.id))
      toast.success('Upfront interest reversed')
      onChanged?.()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHead icon={Percent}>Upfront interest</CardHead>
      <div className="flex flex-col gap-2.5 px-3.5 pb-[13px] pt-1.5">
        {recorded ? (
          <>
            <div className="text-[12.5px] font-semibold text-[#33473E]">
              Recorded on {formatDate(bill.upfront_interest_paid_date)}
              {bill.upfront_interest_account ? ` from ${s(bill.upfront_interest_account)}` : ''}.
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void reverse()}
              className="self-start rounded-[3px] border border-[#F0D6D4] bg-white px-3 py-1.5 text-[12px] font-extrabold text-[#B3261E] disabled:opacity-50"
            >
              Reverse
            </button>
          </>
        ) : (
          <>
            <div className="text-[12px] font-semibold leading-[1.45] text-[#8A5A00] [text-wrap:pretty]">
              Not recorded yet — this interest is in no ledger until it is. Record it with the date and bank the statement shows.
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-[10.5px] font-extrabold uppercase tracking-[.08em] text-[#5A6B62]">
                Paid on
                <input
                  type="date"
                  value={date}
                  min={funded}
                  max={todayISO()}
                  onChange={(e) => setDate(e.target.value)}
                  className="h-9 rounded-[3px] border border-[#C3D2C6] bg-white px-2 text-[13px] font-semibold normal-case tracking-normal text-[#0A1F17]"
                />
              </label>
              <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-[10.5px] font-extrabold uppercase tracking-[.08em] text-[#5A6B62]">
                From bank
                <SearchSelect value={bank} options={banks.map((a) => s(a.name))} onChange={setBank} placeholder="Pick the bank" />
              </label>
              <button
                type="button"
                disabled={busy || !bank}
                onClick={() => void record()}
                className="h-9 rounded-[3px] bg-[#0B3D2E] px-3.5 text-[12.5px] font-extrabold text-white disabled:opacity-50"
              >
                Record
              </button>
            </div>
          </>
        )}
      </div>
    </Card>
  )
}

// WHICH BANK EACH OF THIS BILL'S VOUCHERS WENT THROUGH — AND CHANGE IT.
//
// The disbursement, every repayment, every interest payment, the margin coming
// back: each is one voucher with one bank line, and which bank is a fact the
// statement settles, often only later. Every bill entered before the question
// was asked sits in BANK A/C. So each is listed with its bank and can be moved
// to the real account at any time — only that one line changes; the amount,
// the date and the voucher number stay as they are.
const CASH_BANK = ['Bank Accounts', 'Bank OD A/c', 'Cash-in-Hand']

function BankCard({ bill, repayments, onChanged }: { bill: Row; repayments?: Row[]; onChanged?: () => void }): React.JSX.Element | null {
  const [posted, setPosted] = useState<Row[] | null>(null)
  const [banks, setBanks] = useState<Row[]>([])
  const [busy, setBusy] = useState<number | null>(null)
  const [refundOpen, setRefundOpen] = useState(false)
  // Whether the NBFC has given the excess back yet — the line says so.
  const [refundTot, setRefundTot] = useState<{ booked: number; refunded: number; due: number } | null>(null)
  const id = Number(bill.id)
  const loadRefund = (): void => {
    void window.api.billDiscounting
      .refundTotals()
      .then((t) => setRefundTot(t[String(id)] || null))
      .catch(() => setRefundTot(null))
  }
  const load = async (): Promise<void> => {
    const d = await window.api.vouchers.forDocument('bd', id).catch(() => null)
    setPosted(((d?.posted as Row[]) || []).filter((p) => ((p.lines as Row[]) || []).some((l) => CASH_BANK.includes(s(l.acc_group)))))
  }
  useEffect(() => {
    void load()
    loadRefund()
    void window.api.journal
      .accountNames()
      .then((a) => setBanks(a.filter((x) => CASH_BANK.includes(s(x.acc_group)))))
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, bill.journal_entry_id, bill.repaid_amount])
  if (!posted || !posted.length) return null

  async function change(entryId: number, account: string): Promise<void> {
    setBusy(entryId)
    try {
      await window.api.billDiscounting.setVoucherBank(id, entryId, account)
      toast.success(`Moved to ${account}`)
      await load()
      onChanged?.()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // WHAT EACH REPAYMENT DID TO THE BALANCE. In date order, the bill's open
  // amount comes down by each repayment's principal; whatever else was in the
  // same debit — interest, charges, and money paid OVER the balance that the
  // NBFC must give back — is said beside it, so 79 + 16 + 46 lakh against a
  // 1,38 lakh bill reads as 43 lakh settling it and 3 lakh paid over.
  const settle = new Map<number, { before: number; after: number; principal: number; interest: number; charges: number; refund: number }>()
  {
    let bal = round2(n(bill.amount))
    const reps = [...(repayments || [])].sort(
      (a, b) => String(a.repay_date || '').localeCompare(String(b.repay_date || '')) || n(a.id) - n(b.id)
    )
    for (const r of reps) {
      const je = n(r.journal_entry_id)
      if (!je) continue
      const rows = bdLedgerCharges(r)
      const refund = round2(rows.filter((x) => isRefundDue(String(x.account || ''))).reduce((t, x) => t + n(x.amount), 0))
      const charges = round2(
        rows.filter((x) => !isRefundDue(String(x.account || ''))).reduce((t, x) => t + n(x.amount), 0) + n(r.comm_charges) + n(r.bank_charges)
      )
      const principal = round2(n(r.amount))
      const cur = settle.get(je) || { before: bal, after: bal, principal: 0, interest: 0, charges: 0, refund: 0 }
      cur.principal = round2(cur.principal + principal)
      cur.interest = round2(cur.interest + n(r.interest))
      cur.charges = round2(cur.charges + charges)
      cur.refund = round2(cur.refund + refund)
      bal = round2(Math.max(0, bal - principal))
      cur.after = bal
      settle.set(je, cur)
    }
  }

  return (
    <Card>
      <CardHead icon={Landmark}>Bank</CardHead>
      <div className="px-3.5 pb-[13px] pt-1">
        {posted.map((p) => {
          const bankLines = ((p.lines as Row[]) || []).filter((l) => CASH_BANK.includes(s(l.acc_group)))
          const line = bankLines[0]
          const amt = n(line?.dr) || n(line?.cr)
          const inflow = n(line?.dr) > 0
          // ONE DEBIT THAT ALSO REPAID OTHER BILLS: what came off THIS bill is
          // the figure that belongs here; the whole debit and the other bills
          // are said beside it.
          const mine = (repayments || []).filter((x) => n(x.journal_entry_id) === Number(p.id))
          const group: Row[] = mine.length && Array.isArray(mine[0].debit_group) ? mine[0].debit_group : []
          const others = group.filter((g) => n(g.bd_id) !== Number(bill.id))
          const share = round2(mine.reduce((t, x) => t + n(x.amount), 0))
          const shared = others.length > 0 && share > 0
          return (
            <div key={String(p.id)} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-b-[#EFF3EE] py-2 last:border-b-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-bold text-[#0A1F17]">{s(p.role) || s(p.vch_type)}</div>
                <div className="text-[11px] font-semibold text-[#5A6B62]">
                  {formatDate(p.entry_date)} · {s(p.code) || s(p.vch_type)} ·{' '}
                  <span className={inflow ? 'text-[#0B6B45]' : 'text-[#8C2F26]'}>
                    {inflow ? 'in' : 'out'} {formatINR(shared ? share : amt)}
                  </span>
                  {shared && <span> towards {s(bill.bd_no) || 'this bill'}</span>}
                </div>
                {shared && (
                  <div className="text-[10.5px] font-semibold text-[#8CA396]">
                    of one {formatINR(amt)} debit — also {others.map((g) => `${s(g.bd_no)} ${formatINR(n(g.amount))}`).join(', ')}
                  </div>
                )}
                {(() => {
                  const st = settle.get(Number(p.id))
                  if (!st || inflow) return null
                  return (
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] font-semibold">
                      <span className="rounded-[2px] bg-[#F1F5EF] px-1.5 py-[2px] tabular-nums text-[#33473E]">
                        Balance {formatINR(st.before)} → {st.after <= 0.004 ? <b className="text-[#0B6B45]">settled</b> : formatINR(st.after)}
                      </span>
                      <span className="tabular-nums text-[#0A1F17]">{formatINR(st.principal)} towards the bill</span>
                      {st.interest > 0.004 && <span className="tabular-nums text-[#5A6B62]">+ {formatINR(st.interest)} interest</span>}
                      {st.charges > 0.004 && <span className="tabular-nums text-[#5A6B62]">+ {formatINR(st.charges)} charges</span>}
                      {st.refund > 0.004 && (
                        <button
                          type="button"
                          onClick={() => setRefundOpen(true)}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-[2px] font-extrabold tabular-nums',
                            refundTot && refundTot.due <= 0.004
                              ? 'border-[#F0C4C0] bg-white text-[#B3261E] hover:bg-[#FFF7F6]'
                              : 'border-[#F0C4C0] bg-[#FDECEA] text-[#B3261E] hover:bg-[#FBD9D5]'
                          )}
                          title={refundTot && refundTot.due <= 0.004 ? 'Paid over the balance — the NBFC has refunded it. Click to see the refund.' : "Paid over the balance — the NBFC owes it back. Click to link the refund's receipt."}
                        >
                          + {formatINR(st.refund)} paid over —{' '}
                          {refundTot && refundTot.due <= 0.004 ? (
                            <span className="text-[#0B6B45]">refunded</span>
                          ) : refundTot && refundTot.refunded > 0.004 ? (
                            `${formatINR(refundTot.due)} still due`
                          ) : (
                            'refund received?'
                          )}
                        </button>
                      )}
                    </div>
                  )
                })()}
              </div>
              {bankLines.length === 1 ? (
                <SearchSelect
                  value={s(line.account)}
                  disabled={busy === Number(p.id)}
                  options={[
                    ...(!banks.some((b) => s(b.name) === s(line.account)) ? [s(line.account)] : []),
                    ...banks.map((b) => s(b.name))
                  ]}
                  onChange={(to) => {
                    if (to === s(line.account)) return
                    if (!window.confirm(`Move this ${formatINR(amt)}${shared ? ` debit (all its bills)` : ''} from ${s(line.account)} to ${to}? Only the bank line changes.`)) return
                    void change(Number(p.id), to)
                  }}
                  className={cn(
                    'min-w-[190px] text-[12px] font-bold',
                    s(line.account) === 'BANK A/C' ? 'border-[#E3C58C] text-[#8A5A00]' : ''
                  )}
                  title={s(line.account) === 'BANK A/C' ? 'BANK A/C is not a real account — pick the bank this went through' : undefined}
                />
              ) : (
                <span className="text-[11px] font-semibold text-[#8CA396]">more than one bank line — change in Accounting</span>
              )}
            </div>
          )
        })}
        {posted.some((p) => ((p.lines as Row[]) || []).some((l) => s(l.account) === 'BANK A/C')) && (
          <div className="mt-2 text-[11px] font-semibold leading-[1.45] text-[#8A5A00] [text-wrap:pretty]">
            BANK A/C is where bills went before the bank was asked for. Move each to the account the statement shows.
          </div>
        )}
      </div>
      <RefundReceived
        above
        kind="bd"
        id={refundOpen ? id : null}
        open={refundOpen}
        onClose={() => setRefundOpen(false)}
        onChanged={() => {
          void load()
          loadRefund()
          onChanged?.()
        }}
      />
    </Card>
  )
}

/** The charges a repayment put on ledgers the user picked (bd_repayments.charges). */
export function bdLedgerCharges(p: Record<string, unknown>): { account: string; amount: number }[] {
  try {
    return JSON.parse(String(p.charges || '[]'))
  } catch {
    return []
  }
}

/** Every charge on a repayment beyond its principal and interest. */
export function chargesOf(p: Record<string, unknown>): number {
  return Number(p.comm_charges || 0) + Number(p.bank_charges || 0) + bdLedgerCharges(p).reduce((t, c) => t + Number(c.amount || 0), 0)
}

// WHO THE BILL WAS FOR, AND WHAT IT PUT IN THE BOOKS.
//
// A bill can be paid out to several parties (I2: Bunge and Shri Govind), and
// the panel named only the first. Every party is listed here with its share,
// what the bill's vouchers actually paid to that party's ledger, and the
// purchase invoices of theirs linked to the bill; the NBFC's part payments to
// the supplier follow. Under it, every voucher the bill posted — numbered,
// line by line — so the detail of the entries is read without leaving the bill.
const nameKey = (v: unknown): string => s(v).toUpperCase().replace(/\((DR|CR)\)\s*$/, '').replace(/[^A-Z0-9]/g, '')
function BdPartiesAndEntries({ bill }: { bill: Row }): React.JSX.Element | null {
  const id = Number(bill.id)
  const [data, setData] = useState<{ parties: Row[]; orders: Row[]; sales: Row[]; partParts: Row[]; posted: Row[] } | null>(null)
  useEffect(() => {
    let live = true
    setData(null)
    const api = window.api.billDiscounting
    void Promise.all([
      api.parties(id).catch(() => [] as Row[]),
      api.linkedOrders(id).catch(() => [] as Row[]),
      api.partyPayments(id).catch(() => [] as Row[]),
      window.api.vouchers.forDocument('bd', id).catch(() => ({}) as Row),
      api.salesInvoices(id).catch(() => [] as Row[])
    ]).then(([parties, orders, partParts, docs, sales]) => {
      if (!live) return
      setData({
        parties: Array.isArray(parties) ? parties : [],
        orders: Array.isArray(orders) ? orders : [],
        sales: Array.isArray(sales) ? sales : [],
        partParts: Array.isArray(partParts) ? partParts : [],
        posted: Array.isArray((docs as Row)?.posted) ? ((docs as Row).posted as Row[]) : []
      })
    })
    return () => {
      live = false
    }
    // Re-read when the bill moves (a repayment, a part paid) — its figures change.
  }, [id, bill.status, bill.repaid_total, bill.payment_received_date])

  if (!data) return null
  const amt = n(bill.amount)
  // The parties: the bill's own list, or the one party on the bill itself.
  const parties: Row[] = data.parties.length
    ? data.parties
    : bill.party_name
      ? [{ name: bill.party_name, amount: amt, party_type: bill.party_type, party_id: bill.party_id }]
      : []
  // What the vouchers put on each party's ledger: Dr for money paid to a
  // supplier, Cr for a customer's bill discounted against.
  const posted = data.posted
  const onLedger = (name: string): { dr: number; cr: number } => {
    const k = nameKey(name)
    let dr = 0
    let cr = 0
    for (const v of posted) {
      for (const l of (v.lines as Row[]) || []) {
        const lk = nameKey(l.account)
        if (!k || !lk || !(lk === k || lk.startsWith(k) || k.startsWith(lk))) continue
        dr += n(l.dr)
        cr += n(l.cr)
      }
    }
    return { dr: round2(dr), cr: round2(cr) }
  }
  const lineAmt = (l: Row): number => n(l.dr) || n(l.cr)
  // Shares split the INVOICE the bill is drawn against, not the discounted sum.
  const shareBase = n(bill.invoice_amount) > 0 ? n(bill.invoice_amount) : amt

  return (
    <>
      {parties.length > 0 && (
        <Card>
          <CardHead icon={Users}>
            {parties.length > 1 ? `${parties.length} parties on this bill` : 'Party on this bill'}
          </CardHead>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[12px]">
              <thead className="bg-[#F4F7F3] text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">
                <tr>
                  <th className="px-3.5 py-2 text-left">Party</th>
                  <th className="px-3 py-2 text-right">Share</th>
                  <th className="px-3 py-2 text-right">% of bill</th>
                  <th className="px-3 py-2 text-right">Posted to their ledger</th>
                  <th className="px-3.5 py-2 text-left">Invoices linked</th>
                </tr>
              </thead>
              <tbody>
                {parties.map((pt, i) => {
                  const share = n(pt.amount)
                  const led = onLedger(s(pt.name))
                  const net = led.dr || led.cr
                  const inv = data.orders.filter((o) => nameKey(o.supplier_name) === nameKey(pt.name))
                  // A SID bill's own sales invoices, matched to this customer.
                  const sold = data.sales.filter((x) => s(pt.party_type) === 'customer' && n(x.customer_id) === n(pt.party_id))
                  return (
                    <tr key={i} className="border-t border-t-[#EFF3EE] align-top">
                      <td className="px-3.5 py-2.5">
                        <div className="font-extrabold text-[#0A1F17] [overflow-wrap:anywhere]">{s(pt.name) || '—'}</div>
                        <div className="text-[10.5px] font-semibold capitalize text-[#5A6B62]">{s(pt.party_type) || 'party'}</div>
                      </td>
                      <td className="doc-ref px-3 py-2.5 text-right font-bold">{formatINR(share)}</td>
                      <td className="doc-ref px-3 py-2.5 text-right text-[#5A6B62]">{shareBase > 0 ? `${formatNum((share / shareBase) * 100)}%` : '—'}</td>
                      <td className="doc-ref px-3 py-2.5 text-right font-bold" title={led.dr || led.cr ? `Dr ${formatINR(led.dr)} · Cr ${formatINR(led.cr)} across this bill's vouchers` : 'Nothing posted to this party yet'}>
                        {net ? (
                          <>
                            {formatINR(net)} <span className="text-[10px] font-extrabold text-[#5A6B62]">{led.dr ? 'Dr' : 'Cr'}</span>
                            {Math.abs(net - share) > 1 && share > 0 && (
                              <div className="text-[10.5px] font-semibold text-[#8A5300]">{net > share ? `${formatINR(net - share)} over the share` : `${formatINR(share - net)} short of the share`}</div>
                            )}
                          </>
                        ) : (
                          <span className="text-[#8CA396]">—</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5">
                        {sold.length > 0 &&
                          sold.map((x) => (
                            <div key={s(x.invoice_no)} className="whitespace-nowrap text-[11.5px] font-semibold text-[#33473E]" title={`Taxable ${formatINR(n(x.taxable))}`}>
                              <span className="doc-ref font-bold text-[#0A1F17]">{s(x.invoice_no)}</span> · {formatDate(s(x.sale_date))} · {formatINR(n(x.total))}
                            </div>
                          ))}
                        {sold.length ? null : inv.length ? (
                          inv.map((o) => (
                            <div key={String(o.order_id)} className="whitespace-nowrap text-[11.5px] font-semibold text-[#33473E]">
                              <span className="doc-ref font-bold text-[#0A1F17]">{s(o.invoice_no)}</span> · {formatDate(s(o.order_date))} · {formatINR(n(o.net_amount))}
                            </div>
                          ))
                        ) : (
                          <span className="text-[11px] text-[#8CA396]">None linked</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
              {parties.length > 1 && (
                <tfoot>
                  <tr className="border-t-2 border-t-[#DCE7DB] bg-[#F7FAF6] font-extrabold">
                    <td className="px-3.5 py-2">Total</td>
                    <td className="doc-ref px-3 py-2 text-right">{formatINR(parties.reduce((t, pt) => t + n(pt.amount), 0))}</td>
                    <td className="doc-ref px-3 py-2 text-right text-[#5A6B62]">
                      {shareBase > 0 ? `${formatNum((parties.reduce((t, pt) => t + n(pt.amount), 0) / shareBase) * 100)}%` : '—'}
                    </td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {data.partParts.length > 0 && (
            <div className="border-t border-t-[#EFF3EE] px-3.5 py-2.5">
              <div className="mb-1.5 text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">Paid to the supplier by the NBFC</div>
              {data.partParts.map((pp) => (
                <div key={String(pp.part_no)} className="flex items-baseline justify-between gap-3 py-1 text-[12px]">
                  <span className="font-semibold text-[#33473E]">
                    Part {s(pp.part_no)} · {formatDate(s(pp.pay_date))}
                    {pp.note ? <span className="text-[#5A6B62]"> · {s(pp.note)}</span> : null}
                  </span>
                  <span className="doc-ref font-bold">{formatINR(n(pp.amount))}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {posted.length > 0 && (
        <Card>
          <CardHead icon={BookOpen}>
            Entries posted · {posted.length} voucher{posted.length === 1 ? '' : 's'}
          </CardHead>
          <div className="divide-y divide-[#EFF3EE]">
            {posted.map((v, i) => (
              <div key={String(v.id ?? i)} className="px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex h-[20px] min-w-[20px] items-center justify-center rounded-full bg-[#0B3D2E] px-1.5 text-[10.5px] font-extrabold text-white">{i + 1}</span>
                  <span className="doc-ref rounded-[2px] bg-[#EAF0E9] px-1.5 py-0.5 text-[11.5px] font-extrabold text-[#0B3D2E]">{s(v.code) || s(v.vch_type)}</span>
                  <span className="text-[11px] font-extrabold uppercase tracking-[.06em] text-[#5A6B62]">{s(v.vch_type)}</span>
                  <span className="ml-auto doc-ref text-[12px] font-bold text-[#33473E]">{formatDate(s(v.entry_date || v.date))}</span>
                </div>
                <div className="mt-1.5">
                  {((v.lines as Row[]) || []).map((l, k) => (
                    <div key={k} className="flex items-baseline justify-between gap-3 py-[3px] text-[12px]">
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className={cn('mr-1.5 text-[10px] font-extrabold', n(l.dr) > 0 ? 'text-[#0B7A45]' : 'text-[#C0261C]')}>{n(l.dr) > 0 ? 'Dr' : 'Cr'}</span>
                        <span className="font-semibold text-[#0A1F17]">{s(l.account)}</span>
                      </span>
                      <span className={cn('doc-ref flex-none font-bold', n(l.dr) > 0 ? 'text-[#0B7A45]' : 'text-[#C0261C]')}>{formatINR(lineAmt(l))}</span>
                    </div>
                  ))}
                </div>
                {!!s(v.narration).trim() && <div className="mt-1 text-[11px] font-semibold text-[#5A6B62] [overflow-wrap:anywhere]">{s(v.narration)}</div>}
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  )
}

// ONE SERVICED-INTEREST PERIOD, opened to show how it is worked out: each
// stretch of days at the principal still out then (a part repaid early makes
// the later days cheaper — billDiscounting.ts bdInterestParts).
/**
 * INTEREST PAID TWICE WITH A REPAYMENT — ask what to do with it: set it against
 * the NBFC's other bills still short on those days (it then counts as paid
 * there), or keep it on this bill to claim back. Asked after every repayment
 * that carries interest, and from the Paid by list.
 */
export async function askAdjustExcess(bdId: number, onDone?: () => void): Promise<void> {
  const xs = ((await window.api.billDiscounting.excessInterest(bdId).catch(() => [])) || []) as Row[]
  if (!xs.length) return
  const no = String(xs[0].bd_no || 'this bill')
  const placeable = xs.some((x) => ((x.targets as Row[]) || []).length > 0)
  const lines = xs
    .map((x) => {
      const ts = (x.targets as Row[]) || []
      return (
        `${formatINR(n(x.excess))} of the interest paid with the repayment on ${formatDate(String(x.on_date))} is for days already paid.` +
        (ts.length ? `\n   → ${ts.map((t) => `${String(t.bd_no)} ${formatINR(n(t.take))} (short ${formatINR(n(t.short))})`).join(', ')}` : '\n   No other bill of this NBFC is short on that day.') +
        (n(x.unplaced) > 0.5 && ts.length ? `\n   ${formatINR(n(x.unplaced))} stays on ${no} to claim back.` : '')
      )
    })
    .join('\n\n')
  if (!placeable) {
    toast.message(`Interest paid twice on ${no}`, { description: 'No other bill of this NBFC is short on those days — it stays on this bill to claim back from the NBFC.' })
    return
  }
  const ok = window.confirm(
    `Interest paid twice on ${no}\n\n${lines}\n\nOK — set it against those bills: it counts as their interest paid, and their balance comes down.\nCancel — keep it on ${no}, to claim back from the NBFC.\n\nNo voucher changes either way.`
  )
  if (!ok) return
  try {
    const r = await window.api.billDiscounting.adjustExcessInterest(bdId)
    toast.success(`${formatINR(r.gross)} set against ${r.adjusted} other bill${r.adjusted === 1 ? '' : 's'} of the NBFC`)
    onDone?.()
  } catch (e) {
    toast.error((e as Error).message)
  }
}

async function undoAdjust(id: number, onDone?: () => void): Promise<void> {
  if (!window.confirm('Take this adjustment back? The interest counts on the bill it was paid with again (paid twice there), and the other bill is short again.')) return
  try {
    await window.api.billDiscounting.removeInterestAdjustment(id)
    toast.success('Adjustment taken back')
    onDone?.()
  } catch (e) {
    toast.error((e as Error).message)
  }
}

function ServicedRow({ x, bdId, onChanged }: { x: Row; bdId?: number; onChanged?: () => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [splitOpen, setSplitOpen] = useState(false)
  // A single leg (stretch) being split, from the + on its row.
  const [legSplit, setLegSplit] = useState<Row | null>(null)
  const parts = (Array.isArray(x.parts) ? x.parts : []) as Row[]
  return (
    <div className="border-b border-b-[#EFF3EE] last:border-b-0">
      <div className="flex items-start hover:bg-[#F7FAF6]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Show how this period's interest is worked out"
        className="flex min-w-0 flex-1 items-start gap-2.5 py-[11px] pl-3 text-left"
      >
        {x.paid_id ? (
          <ArrowDownLeft className="mt-px h-[17px] w-[17px] shrink-0 text-[#0B6B45]" />
        ) : (
          <CalendarClock className="mt-px h-[17px] w-[17px] shrink-0 text-[#A8B8AE]" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="doc-ref min-w-0 text-[12.5px] font-extrabold text-[#0A1F17]">
              {formatDate(s(x.from_date))} <span className="font-bold text-[#8CA396]">&rarr;</span> {formatDate(s(x.to_date))}
            </span>
            <span
              className={cn(
                'flex-none rounded-[2px] border px-1.5 py-0.5 text-[9.5px] font-extrabold tracking-[.05em] uppercase',
                // DUE IN RED: interest not yet paid is money owed on a date
                // that is coming, not a column heading.
                x.paid_id || n(x.paid_gross) >= n(x.gross) - 0.5
                  ? 'border-[#BFE3CB] bg-[#E9F5EE] text-[#0B6B45]'
                  : n(x.paid_gross) > 0.5
                    ? 'border-[#E8C27A] bg-[#FFF4DC] text-[#7A4B00]'
                    : 'border-[#F0C9C4] bg-[#FDECEA] text-[#B3261E]'
              )}
            >
              {/* PART PAID: money paid on the period that does not reach its last
                  day (B7's ₹1,11,537.78 with its 24-11 repayment, November to 30-11). */}
              {/* Paid in full by money that stops short of the last day still IS paid. */}
              {x.paid_id || n(x.paid_gross) >= n(x.gross) - 0.5 ? 'Paid' : n(x.paid_gross) > 0.5 ? 'Part paid' : 'Due'}
            </span>
            <span className="doc-ref flex-none text-[10.5px] font-semibold text-[#5A6B62]">{n(x.days)}d</span>
            {parts.length > 1 && (
              <span className="flex-none rounded-[2px] border border-[#C6DAF0] bg-[#EAF0FA] px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-[.05em] text-[#1B4E82]">
                {parts.length} balances
              </span>
            )}
          </div>
        </div>
        <span className="flex-none text-right">
          <span className="doc-ref block whitespace-nowrap text-[13.5px] font-bold text-[#0A1F17]">{formatINR(n(x.gross))}</span>
          {x.mode === 'with_repayment' && x.paid_id && (
            <span className="doc-ref block whitespace-nowrap text-[10.5px] font-semibold text-[#0B6B45]">paid {formatINR(n(x.paid_gross))}</span>
          )}
          {/* Part paid: what was paid, up to which day, and over or short. */}
          {!x.paid_id && n(x.paid_gross) > 0.5 && (() => {
            const upto = ((x.paid_by as Row[]) || []).reduce((m, p) => (s(p.to) > m ? s(p.to) : m), '')
            const diff = n(x.paid_gross) - n(x.gross)
            return (
              <>
                <span className="doc-ref block whitespace-nowrap text-[10.5px] font-semibold text-[#0B6B45]">
                  paid {formatINR(n(x.paid_gross))}{upto ? ` to ${formatDate(upto)}` : ''}
                </span>
                {diff > 0.5 ? (
                  <span className="doc-ref block whitespace-nowrap text-[10.5px] font-extrabold text-[#7A4B00]" title="More was paid for this period than it works out to — check with the NBFC">
                    paid {formatINR(diff)} more
                  </span>
                ) : (
                  <span className="doc-ref block whitespace-nowrap text-[10.5px] font-bold text-[#B3261E]">balance {formatINR(-diff)}</span>
                )}
              </>
            )
          })()}
          {/* Paid twice: a repayment's interest on days already paid. */}
          {!!x.paid_twice && (
            <span
              className="doc-ref block whitespace-nowrap text-[10.5px] font-extrabold text-[#B3261E]"
              title={`Interest of ${formatINR(n(x.paid_twice.gross))} was also paid with the repayment on ${((x.paid_twice.dates as string[]) || []).map((d) => formatDate(d)).join(', ')} — on days already paid. Check the NBFC's statement: remove one, or claim it back.`}
            >
              paid twice +{formatINR(n(x.paid_twice.gross))}
            </span>
          )}
          {/* Paid short: what is still to pay on this rest. */}
          {x.mode !== 'with_repayment' && x.paid_id && n(x.gross) - n(x.paid_gross) > 1 && (
            <span className="doc-ref block whitespace-nowrap text-[10.5px] font-bold text-[#B3261E]" title={`Paid ${formatINR(n(x.paid_gross))} of ${formatINR(n(x.gross))}`}>
              balance {formatINR(n(x.gross) - n(x.paid_gross))}
            </span>
          )}
        </span>
        <ChevronDown className={cn('mt-0.5 h-4 w-4 flex-none text-[#8CA396] transition-transform', open && 'rotate-180')} />
      </button>
      <button
        type="button"
        onClick={() => setSplitOpen(true)}
        title="Split the principal into parts and see each part's interest"
        aria-label="Split the principal"
        className="mx-2 mt-[9px] flex h-[22px] w-[22px] flex-none items-center justify-center rounded-[3px] border border-[#C9DCCF] bg-white text-[#0B6B45] hover:border-[#0B6B45] hover:bg-[#E9F5EE]"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      </div>
      {splitOpen && <PrincipalSplit x={x} onClose={() => setSplitOpen(false)} />}
      {legSplit && (
        <PrincipalSplit
          leg
          x={{ from_date: legSplit.from_date, to_date: legSplit.to_date, days: legSplit.days, principal: legSplit.principal, gross: legSplit.interest }}
          onClose={() => setLegSplit(null)}
        />
      )}
      {open && (
        <div className="mx-3 mb-3 overflow-hidden rounded-[4px] border border-[#E4ECE3] bg-[#FBFCFA]">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_44px_auto_22px] gap-x-3 border-b border-[#E4ECE3] px-3 py-1.5 text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">
            <span>Stretch</span>
            <span className="text-right">Principal</span>
            <span className="text-right">Days</span>
            <span className="text-right">Interest</span>
            <span />
          </div>
          {parts.map((p, k) => (
            <div
              key={k}
              className="doc-ref grid grid-cols-[minmax(0,1fr)_auto_44px_auto_22px] items-center gap-x-3 border-b border-[#EFF3EE] px-3 py-1.5 text-[12px] font-semibold text-[#33473E] last:border-b-0"
            >
              <span>
                {formatDate(s(p.from_date))} &rarr; {formatDate(s(p.to_date))}
              </span>
              <span className="text-right tabular-nums">{formatINR(n(p.principal))}</span>
              <span className="text-right tabular-nums">{n(p.days)}</span>
              <span className="text-right font-bold tabular-nums text-[#0A1F17]">{formatINR(n(p.interest))}</span>
              <button
                type="button"
                onClick={() => setLegSplit(p)}
                title="Split this leg into parts, by amount or by dates, and see each part's interest"
                aria-label="Split this leg"
                className="flex h-[20px] w-[20px] items-center justify-center rounded-[3px] border border-[#C9DCCF] bg-white text-[#0B6B45] hover:border-[#0B6B45] hover:bg-[#E9F5EE]"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>
          ))}
          <div className="border-t border-[#E4ECE3] px-3 py-1.5 text-[10.5px] font-semibold text-[#5A6B62]">
            {x.mode === 'with_repayment'
              ? `Interest on the balance outstanding, to and including ${x.repay_day ? 'the repayment day' : 'maturity'}.${x.paid_id ? ` Paid with the repayment: ${formatINR(n(x.paid_net))} + ${formatINR(n(x.paid_tds))} TDS = ${formatINR(n(x.paid_gross))}.` : ''}`
              : x.reducing
              ? 'A part of the principal repaid stops costing interest from the day it went back.'
              : 'Charged on the full principal — nothing was repaid early.'}
            {x.paid_id && Math.abs(n(x.paid_gross) - n(x.gross)) > 0.5 ? ` Recorded as paid: ${formatINR(n(x.paid_gross))}.` : ''}
          </div>
          {/* PAID BY — every payment counted against this period, so "paid twice"
              or a balance can be traced to the voucher behind it. */}
          {((x.paid_by as Row[]) || []).length > 0 && (
            <div className="border-t border-[#E4ECE3] bg-white">
              <div className="px-3 pb-1 pt-2 text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">Paid by</div>
              {((x.paid_by as Row[]) || []).map((p, k) => (
                <div
                  key={k}
                  className={cn(
                    'doc-ref grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-[#EFF3EE] px-3 py-1.5 text-[12px] font-semibold',
                    p.twice ? 'bg-[#FDF3F2] text-[#B3261E]' : 'text-[#33473E]'
                  )}
                >
                  <span className="min-w-0">
                    {p.adjusted_from ? `Set over from ${String(p.adjusted_from)} — paid with its repayment` : p.with_repayment ? 'Interest with the repayment' : 'Interest payment'} on {formatDate(s(p.paid_on))}
                    {!!p.adjust_id && onChanged && (
                      <button
                        type="button"
                        onClick={() => void undoAdjust(n(p.adjust_id), onChanged)}
                        className="ml-2 rounded-[3px] border border-[#DCE7DB] bg-white px-1.5 text-[10px] font-bold text-[#5A6B62] hover:bg-[#F4F7F2]"
                      >
                        Undo
                      </button>
                    )}
                    {p.from && p.to && (
                      <span className="text-[#5A6B62]">
                        {' '}
                        · for {formatDate(s(p.from))} &rarr; {formatDate(s(p.to))}
                      </span>
                    )}
                    {((p.moved_to as Row[]) || []).map((m) => (
                      <span key={String(m.id)} className="block text-[10.5px] font-bold text-[#1B4E82]">
                        {formatINR(n(m.gross))} set against {String(m.bd_no)} — counts as its interest paid
                        {onChanged && (
                          <button
                            type="button"
                            onClick={() => void undoAdjust(n(m.id), onChanged)}
                            className="ml-2 rounded-[3px] border border-[#DCE7DB] bg-white px-1.5 text-[10px] font-bold text-[#5A6B62] hover:bg-[#F4F7F2]"
                          >
                            Undo
                          </button>
                        )}
                      </span>
                    ))}
                    {p.twice && (
                      <span className="block text-[10.5px] font-bold">
                        For days this period&rsquo;s payment above already covers — so these days are paid twice. Set it against another bill of the NBFC still short on them, or claim it back.
                        {bdId && onChanged && (
                          <button
                            type="button"
                            onClick={() => void askAdjustExcess(bdId, onChanged)}
                            className="ml-2 rounded-[3px] border border-[#F0C9C4] bg-white px-1.5 text-[10px] font-extrabold text-[#B3261E] hover:bg-[#FDECEA]"
                          >
                            Set against other bills
                          </button>
                        )}
                      </span>
                    )}
                  </span>
                  <span className="text-right tabular-nums">
                    <b className={p.twice ? 'text-[#B3261E]' : 'text-[#0A1F17]'}>{formatINR(n(p.gross))}</b>
                    <span className="block text-[10.5px] text-[#5A6B62]">net {formatINR(n(p.net))}</span>
                  </span>
                </div>
              ))}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 border-t border-[#E4ECE3] bg-[#FBFCFA] px-3 py-1.5 text-[11.5px] font-bold text-[#33473E]">
                <span>
                  Interest for this period {formatINR(n(x.gross))} · paid {formatINR(n(x.paid_gross))}
                </span>
                <span
                  className={cn(
                    'text-right tabular-nums',
                    n(x.paid_gross) - n(x.gross) > 0.5 ? 'text-[#B3261E]' : n(x.gross) - n(x.paid_gross) > 0.5 ? 'text-[#8A5A00]' : 'text-[#0B6B45]'
                  )}
                >
                  {n(x.paid_gross) - n(x.gross) > 0.5
                    ? `paid ${formatINR(n(x.paid_gross) - n(x.gross))} more`
                    : n(x.gross) - n(x.paid_gross) > 0.5
                      ? `${formatINR(n(x.gross) - n(x.paid_gross))} still to pay`
                      : 'settled'}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// SPLIT THE PRINCIPAL (the + on a serviced-interest period): a calculator,
// nothing is saved. The period's principal in up to 3 parts, each part's
// interest its share of the period's interest - every stretch (balance) pro
// rata, so a part repaid early is cheaper the same way the whole is.
// leg: one stretch at one principal (the + on a leg row), which can also be
// split BY DATES - each leg's interest is its days' share, same principal.
export function PrincipalSplit({ x, onClose, leg = false }: { x: Row; onClose: () => void; leg?: boolean }): React.JSX.Element {
  const stretches = (Array.isArray(x.parts) ? x.parts : []) as Row[]
  const principal = n(stretches[0]?.principal ?? x.principal)
  const days = n(x.days)
  const r2 = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100
  const [mode, setMode] = useState<'amount' | 'dates'>('amount')
  const [amts, setAmts] = useState<string[]>(() => [String(r2(principal / 2)), String(r2(principal - r2(principal / 2)))])
  const [legDays, setLegDays] = useState<string[]>(() => [String(Math.floor(days / 2)), ''])
  // The last part takes whatever the others leave, so the parts always add up.
  const byDates = leg && mode === 'dates'
  const src = byDates ? legDays : amts
  const whole = byDates ? days : principal
  const fixed = src.slice(0, -1).reduce((t, a) => t + n(a), 0)
  const last = byDates ? whole - fixed : r2(whole - fixed)
  const vals = [...src.slice(0, -1).map((a) => n(a)), last]
  const share = (v: number): number => (whole > 0 ? r2((n(x.gross) * v) / whole) : 0)
  const setCount = (k: number): void => {
    if (byDates) {
      const each = Math.floor(days / k)
      setLegDays(Array.from({ length: k }, () => String(each)))
      return
    }
    const each = r2(principal / k)
    setAmts(Array.from({ length: k }, (_, i) => String(i < k - 1 ? each : r2(principal - each * (k - 1)))))
  }
  // Leg i's own dates: it starts the day after the one before it ends.
  const addDays = (iso: string, k: number): string => {
    const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
    d.setDate(d.getDate() + k)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }
  const legRange = (i: number): string => {
    const before = vals.slice(0, i).reduce((t, v) => t + v, 0)
    if (vals[i] <= 0) return '-'
    return `${formatDate(addDays(s(x.from_date), before))} → ${formatDate(addDays(s(x.from_date), before + vals[i] - 1))}`
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent readOnly overlayClassName="z-[110]" className="z-[120] gap-0 overflow-hidden p-0 sm:max-w-[540px]">
        <div className="bg-[#0B3D2E] px-5 py-3.5 pr-12 text-white">
          <div className="text-[9.5px] font-extrabold uppercase tracking-[.14em] text-[#C7F03F]">{leg ? 'Split this leg' : 'Split the principal'}</div>
          <DialogTitle className="text-[15px] font-extrabold text-white">
            {formatDate(s(x.from_date))} &rarr; {formatDate(s(x.to_date))} <span className="font-semibold text-white/70">· {n(x.days)} days</span>
          </DialogTitle>
        </div>
        <div className="space-y-3.5 px-5 py-4">
          {/* What is being split */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-[5px] border border-[#E4ECE3] bg-[#FBFCFA] px-3 py-2">
              <div className="text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">Principal</div>
              <div className="doc-ref mt-0.5 text-[15px] font-extrabold tabular-nums text-[#0A1F17]">{formatINR(principal)}</div>
            </div>
            <div className="rounded-[5px] border border-[#CFE6D8] bg-[#F0F8F3] px-3 py-2">
              <div className="text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#0B6B45]">Interest for the {leg ? 'leg' : 'period'}</div>
              <div className="doc-ref mt-0.5 text-[15px] font-extrabold tabular-nums text-[#0B6B45]">{formatINR(n(x.gross))}</div>
            </div>
          </div>
          {/* How, and into how many */}
          <div className="flex flex-wrap items-center gap-2">
            {leg && (
              <div className="flex flex-1 rounded-[5px] border border-[#C9DCCF] p-0.5">
                {(['amount', 'dates'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={cn(
                      'flex-1 whitespace-nowrap rounded-[4px] px-3 py-1.5 text-[12px] font-extrabold',
                      mode === m ? 'bg-[#0B3D2E] text-white' : 'text-[#33473E] hover:bg-[#F0F8F3]'
                    )}
                  >
                    {m === 'amount' ? 'By amount' : 'By dates'}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <span className="mr-1 text-[10px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">Parts</span>
              {[2, 3].map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setCount(k)}
                  className={cn(
                    'h-8 w-9 rounded-[4px] border text-[12.5px] font-extrabold',
                    src.length === k ? 'border-[#0B6B45] bg-[#0B6B45] text-white' : 'border-[#C9DCCF] bg-white text-[#33473E] hover:border-[#0B6B45]'
                  )}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>
          {/* The parts */}
          <div className="overflow-hidden rounded-[5px] border border-[#E4ECE3]">
            <div className="grid grid-cols-[36px_minmax(0,1fr)_120px] gap-x-3 border-b border-[#E4ECE3] bg-[#FBFCFA] px-3 py-1.5 text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#5A6B62]">
              <span>Part</span>
              <span>{byDates ? 'Days' : 'Principal'}</span>
              <span className="text-right">Interest</span>
            </div>
            {vals.map((v, i) => {
              const isLast = i === vals.length - 1
              const pct = whole > 0 ? Math.max(0, Math.min(100, (v / whole) * 100)) : 0
              return (
                <div key={i} className={cn('grid grid-cols-[36px_minmax(0,1fr)_120px] items-center gap-x-3 border-b border-[#EFF3EE] px-3 py-2 text-[12.5px]', isLast && 'bg-[#FAFCFA]')}>
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#EAF0E9] text-[11px] font-extrabold text-[#33473E]">{i + 1}</span>
                  <div className="min-w-0">
                    {!isLast ? (
                      <div className="relative">
                        {!byDates && <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[12px] font-bold text-[#8CA396]">₹</span>}
                        <Input
                          autoFocus={i === 0}
                          inputMode={byDates ? 'numeric' : 'decimal'}
                          value={src[i]}
                          onChange={(e) => {
                            const v2 = e.target.value.replace(byDates ? /[^0-9]/g : /[^0-9.]/g, '')
                            const set = byDates ? setLegDays : setAmts
                            set((p) => p.map((a, j) => (j === i ? v2 : a)))
                          }}
                          className={cn('h-8 text-[12.5px] font-bold tabular-nums', byDates ? 'pr-12' : 'pl-6')}
                        />
                        {byDates && <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-[#8CA396]">days</span>}
                      </div>
                    ) : (
                      <div className={cn('doc-ref flex h-8 items-center gap-2 px-1 font-bold tabular-nums', v < 0 ? 'text-[#B3261E]' : 'text-[#0A1F17]')}>
                        {byDates ? `${v} days` : formatINR(v)}
                        <span className="rounded-[3px] bg-[#EAF0E9] px-1.5 py-[1px] text-[9.5px] font-extrabold uppercase tracking-[.06em] text-[#5A6B62]">rest</span>
                      </div>
                    )}
                    <div className="mt-1 flex items-center gap-2 px-1">
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-[#EAF0E9]">
                        <div className="h-full rounded-full bg-[#0B6B45]" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="w-10 text-right text-[10px] font-bold tabular-nums text-[#8CA396]">{Math.round(pct * 10) / 10}%</span>
                    </div>
                    {byDates && <div className="doc-ref mt-0.5 px-1 text-[10.5px] font-semibold text-[#5A6B62]">{legRange(i)}</div>}
                  </div>
                  <span className="doc-ref text-right font-extrabold tabular-nums text-[#0B6B45]">{formatINR(share(v))}</span>
                </div>
              )
            })}
            <div className="grid grid-cols-[36px_minmax(0,1fr)_120px] items-center gap-x-3 bg-[#F0F8F3] px-3 py-2 text-[12px]">
              <span className="text-[9.5px] font-extrabold uppercase tracking-[.1em] text-[#33473E]">Total</span>
              <span className="doc-ref px-1 font-extrabold tabular-nums text-[#0A1F17]">
                {byDates ? `${vals.reduce((t, v) => t + v, 0)} days` : formatINR(r2(vals.reduce((t, v) => t + v, 0)))}
              </span>
              <span className="doc-ref text-right font-extrabold tabular-nums text-[#0B6B45]">{formatINR(r2(vals.reduce((t, v) => t + share(v), 0)))}</span>
            </div>
          </div>
          {last < 0 ? (
            <div className="rounded-[4px] border border-[#F3C9C4] bg-[#FDECEA] px-3 py-2 text-[11.5px] font-semibold text-[#B3261E]">
              The parts come to more than the {byDates ? 'days of the leg' : 'principal'}.
            </div>
          ) : (
            <div className="text-[11px] font-semibold leading-snug text-[#5A6B62]">
              {byDates
                ? `Type the days of the first leg${vals.length > 2 ? 's' : ''}; the last leg takes the rest. Same principal, so each leg's interest is its share of the days.`
                : `Type the first part${vals.length > 2 ? 's' : ''}; the last part is what is left. Each part's interest is its share of the ${leg ? 'leg' : 'period'}'s interest.`}
            </div>
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-[#E4ECE3] bg-[#FBFCFA] px-5 py-3">
          <span className="flex-1 text-[11px] font-semibold leading-snug text-[#5A6B62]">A calculator — nothing is saved, the interest due is unchanged.</span>
          <button
            type="button"
            onClick={onClose}
            className="h-9 whitespace-nowrap rounded-[5px] bg-[#0B3D2E] px-5 text-[12px] font-extrabold text-white hover:bg-[#0B6B45]"
          >
            Close
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function BdDetail({
  bill,
  onClose,
  onEdit,
  onDelete,
  onPrimary,
  primaryLabel,
  interest,
  repayments,
  onChanged,
  onOpenBill
}: {
  bill: Row | null
  onClose: () => void
  onEdit?: (r: Row) => void
  onDelete?: (r: Row) => void
  onPrimary?: (r: Row) => void
  primaryLabel?: string
  /** The serviced-interest schedule, when this bill has one. */
  interest?: Row[]
  /** Every repayment made against this bill, oldest first. */
  repayments?: Row[]
  /** Something on the bill was posted from inside the panel; re-read it. */
  onChanged?: () => void
  /** Open another bill (one that shared a bank debit with this one). */
  onOpenBill?: (bdId: number) => void
}): React.JSX.Element | null {
  const drawerRef = useRef<HTMLDivElement>(null)
  // A repayment being edited (BdRepaymentEdit).
  const [editRep, setEditRep] = useState<Row | null>(null)
  // A repayment whose interest is being settled across the NBFC's bills.
  const [settleRep, setSettleRep] = useState<number | null>(null)
  const closeSettle = useCallback(() => setSettleRep(null), [])
  const [fixingTds, setFixingTds] = useState(false)
  // DELETE ONE REPAYMENT. Its voucher goes with it; one bank debit that also
  // cleared other bills goes as a whole (the bank was debited once), so the
  // question names every bill it takes off.
  async function removeRep(p: Row): Promise<void> {
    const group: Row[] = Array.isArray(p.debit_group) ? p.debit_group : []
    const others = group.filter((g) => Number(g.id) !== Number(p.id))
    const msg =
      `Delete the ${formatINR(n(p.amount))} repaid on ${formatDate(s(p.repay_date))}? Its voucher is removed and the bill reopens for it.` +
      (others.length
        ? `

This was one bank debit that also cleared ${others.map((g) => `${s(g.bd_no)} ${formatINR(n(g.amount))}`).join(', ')} — those come off too.`
        : '')
    if (!window.confirm(msg)) return
    try {
      await window.api.billDiscounting.deleteRepayment(Number(p.id))
      toast.success('Repayment deleted — its voucher is removed')
      onChanged?.()
    } catch (e) {
      toast.error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  useDrawerEscape(!!bill, drawerRef, onClose)

  if (!bill) return null
  const r = bill
  const amt = n(r.amount)
  const marginAmt = n(r.marginAmount ?? r.margin_amount ?? (amt * n(r.margin_pct)) / 100)
  const interestAmt = n(r.interestAmount ?? r.interest_amount)
  const tds = n(r.tdsAmount ?? r.tds_amount)
  const receipt = n(r.receiptAmount ?? r.receipt_amount ?? amt - marginAmt - interestAmt - tds)
  const repaid = n(r.repaid_total)
  const outstanding = n(r.outstanding_amount ?? Math.max(0, amt - repaid))
  const isRepaid = s(r.status) === 'repaid'
  const awaiting = s(r.stage) === 'awaiting'
  const left = daysTo(r.maturity_date)
  // How much of the bill has been paid back. The canvas puts a bar under the
  // headline figure; this is what it measures.
  const pct = amt > 0 ? Math.max(0, Math.min(100, (repaid / amt) * 100)) : 0
  const barFg = isRepaid ? '#12855A' : left != null && left < 0 ? '#B3261E' : '#1B4E82'

  const kind = s(r.finance_type).toUpperCase() === 'SID' ? 'SID' : 'PID'
  const kindLong = kind === 'SID' ? 'Sales invoice discounting' : 'Purchase invoice discounting'

  // The four figures the row could not carry, in the canvas's small-cell grid.
  const cells: { k: string; v: string; fg?: string; bg?: string; bd?: string }[] = [
    { k: 'Margin held', v: formatINR(marginAmt), fg: '#1B4E82', bg: '#EAF0FA', bd: '#C6DAF0' },
    String(r.interest_mode || '') === 'serviced'
      ? { k: 'Interest', v: 'serviced', fg: '#5A6B62', bg: '#F7FAF6', bd: '#E4ECE3' }
      : { k: 'Interest', v: formatINR(interestAmt), fg: '#8C2F26', bg: '#FDF8F7', bd: '#F0D6D4' },
    String(r.interest_mode || '') === 'serviced'
      ? { k: 'TDS withheld', v: '—', fg: '#5A6B62', bg: '#F7FAF6', bd: '#E4ECE3' }
      : { k: 'TDS withheld', v: formatINR(tds), fg: '#8C2F26', bg: '#FDF8F7', bd: '#F0D6D4' },
    { k: 'Interest days', v: `${formatNum(n(r.intDays))} d`, fg: '#33473E', bg: '#F7FAF6', bd: '#E4ECE3' }
  ]

  // WHERE THE MONEY WENT, as a waterfall. The register states a receipt; this
  // states why it is not the bill amount, one deduction at a time.
  // A bill whose interest is SERVICED over the tenor has nothing deducted for
  // it: the interest is paid across periodically while the bill runs, so the
  // whole sanctioned amount lands. The waterfall was still subtracting it —
  // two lines of "less" above a total that had not been reduced by either.
  const serviced = String(r.interest_mode || '') === 'serviced'
  const waterfall: { k: string; v: string; sub?: string; strong?: boolean; fg?: string }[] = [
    { k: 'Bill discounted', v: formatINR(amt), strong: true },
    { k: 'Less margin held', v: `− ${formatINR(marginAmt)}`, fg: '#1B4E82', sub: n(r.margin_pct) ? `${r.margin_pct}% of the bill — it comes back when the bill is repaid` : 'no margin on this bill' },
    serviced
      ? {
          k: 'Interest',
          v: 'serviced over the tenor',
          fg: '#5A6B62',
          sub: `${formatNum(n(r.interest_pct))}% ${String(r.interest_freq || 'monthly').replace('_', '-')} — paid across while the bill runs, not withheld here`
        }
      : { k: 'Less interest', v: `− ${formatINR(interestAmt)}`, fg: '#8C2F26', sub: `${formatNum(n(r.interest_pct))}% for ${formatNum(n(r.intDays))} days` },
    // TDS is withheld OUT OF the interest and owed to the department — the NBFC
    // still keeps the interest gross, so it is not a second deduction from
    // the payout (bdCalc). Stated, not subtracted, or the lines above the
    // total stop adding up to it.
    serviced
      ? { k: 'TDS', v: '—', fg: '#5A6B62', sub: 'withheld with each interest payment' }
      : { k: 'TDS on the interest', v: formatINR(tds), fg: '#5A6B62', sub: n(r.tds_pct) ? `${formatNum(n(r.tds_pct))}% of the interest — owed to the department, not taken off the payout` : '' },
    // The Adj. on a bill on the charge basis: the NBFC's own deduction from
    // (or addition to) the payout, posted to the ledger of its kind of charge.
    ...(n(r.open_adj) && n(r.open_adj_charge)
      ? [
          {
            k: n(r.open_adj) < 0 ? `Less ${adjKindsLabel(r.open_adj_ledger, r.open_adj_split).toLowerCase()} (Adj.)` : 'Add adjustment',
            v: `${n(r.open_adj) < 0 ? '−' : '+'} ${formatINR(Math.abs(n(r.open_adj)))}`,
            fg: n(r.open_adj) < 0 ? '#8C2F26' : '#0B6B45',
            sub: n(r.open_adj) < 0 ? `the NBFC’s deduction from the payout · ${adjPostsTo(r.open_adj_ledger, r.open_adj_split, n(r.open_adj))}` : `added to the payout by the NBFC · ${adjPostsTo(r.open_adj_ledger, r.open_adj_split, n(r.open_adj))}`
          }
        ]
      : []),
    { k: 'Reached your account', v: formatINR(receipt), strong: true, fg: '#0B6B45' }
  ]

  // WHEN IT MOVES. Only the steps this bill actually has — a date that has not
  // happened is not a step, it is a plan, and the last row says so.
  const steps: { k: string; v: string; sub?: string; done: boolean; icon: React.ComponentType<{ className?: string }> }[] = []
  steps.push({
    k: 'Bill opened',
    v: r.open_date ? formatDate(r.open_date) : '—',
    sub: `${kindLong} with ${s(r.disc_bank) || s(r.nbfc_name) || 'the NBFC'}`,
    done: !!r.open_date,
    icon: CircleDollarSign
  })
  steps.push({
    k: awaiting ? 'Payment awaited' : 'Money received',
    v: r.payment_received_date ? formatDate(r.payment_received_date) : 'not yet',
    sub: awaiting ? 'The NBFC has not funded this bill yet' : `${formatINR(receipt)} into the bank`,
    done: !!r.payment_received_date,
    icon: Banknote
  })
  if (repaid > 0.005) {
    steps.push({
      k: isRepaid ? 'Repaid in full' : 'Part repaid',
      v: formatINR(repaid),
      sub: n(r.repay_parts) ? `${n(r.repay_parts)} ${n(r.repay_parts) === 1 ? 'payment' : 'payments'} so far` : '',
      done: isRepaid,
      icon: Check
    })
  }
  steps.push({
    k: isRepaid ? 'Matured' : 'Falls due',
    v: r.maturity_date ? formatDate(r.maturity_date) : '—',
    sub: isRepaid
      ? 'Settled'
      : left == null
        ? ''
        : left < 0
          ? `${-left} days overdue — the full bill, not the figure that reached you`
          : `${left} days left — the full ${formatINR(amt)} falls due, not the figure that reached you`,
    done: isRepaid,
    icon: CalendarClock
  })

  // `name` marks the two that are text rather than a figure — see the card.
  const terms: { k: string; v: string; sub?: string; name?: boolean }[] = [
    { k: 'NBFC', v: s(r.nbfc_name) || s(r.disc_bank) || '—', name: true },
    {
      k: 'Party',
      v: s(r.party_name) || '—',
      // Name the others rather than counting them.
      sub:
        n(r.party_count) > 1
          ? `and ${s(r.party_names).split(', ').filter((x) => x && nameKey(x) !== nameKey(r.party_name)).join(', ') || `${n(r.party_count) - 1} more`}`
          : '',
      name: true
    },
    { k: 'Interest', v: `${formatNum(n(r.interest_pct))}%`, sub: `${formatNum(n(r.intDays))} days` },
    { k: 'Margin', v: `${formatNum(n(r.margin_pct))}%`, sub: formatINR(marginAmt) },
    { k: 'TDS', v: `${formatNum(n(r.tds_pct))}%`, sub: formatINR(tds) },
    { k: 'Invoice', v: n(r.invoice_amount) > 0 ? formatINR(r.invoice_amount) : '—', sub: n(r.invoice_amount) > 0 ? 'the bill is drawn against it' : '' }
  ]

  const sched = Array.isArray(interest) ? interest : []
  const servicedPaid = sched.filter((x) => x.paid_id).length
  const withRepay = sched.some((x) => x.mode === 'with_repayment')
  // SERVICED INTEREST runs on the principal still out, so the terms card reads
  // the schedule's total (it falls with each repayment) rather than the
  // full-principal figure the bill was opened with.
  if (sched.length) {
    const gross = round2(sched.reduce((t, x) => t + n(x.gross), 0))
    const it = terms.find((t) => t.k === 'Interest')
    if (it) it.sub = `${formatNum(n(r.intDays))} days · ${formatINR(gross)} on the balance out`
    const tt = terms.find((t) => t.k === 'TDS')
    if (tt) tt.sub = formatINR(round2((gross * n(r.tds_pct)) / 100))
  }

  // WHAT WAS ACTUALLY PAID TO THE NBFC, PAYMENT BY PAYMENT.
  //
  // The card above says how much of the bill has come back; it does not say
  // how, and a bill is rarely repaid in one go. Four part payments over six
  // weeks, one of them settled against the party rather than out of the bank,
  // two of them carrying commission the NBFC kept — that is the answer to
  // "how was this repaid", and it was only readable by opening the repay
  // dialog, which is a place for entering the NEXT one.
  const parts = Array.isArray(repayments) ? repayments : []
  const partsTotal = parts.reduce((t, p) => t + n(p.amount), 0)
  // The charges ride beside the principal rather than inside it: they are this
  // event's cost, not part of what was borrowed. Summed separately for the
  // same reason.
  const partsCharges = parts.reduce((t, p) => t + chargesOf(p), 0)
  // TDS BOOKED OFF THE NET. A repayment entered before the TDS was worked off
  // the gross carries 10% of what was paid instead of 10% of the gross
  // (net x % / (100 - %)); its interest journal is short by the difference.
  const tdsPctBill = n(r.tds_pct)
  const tdsFor = (p: Row): number =>
    tdsPctBill > 0 && tdsPctBill < 100 ? Math.round(((n(p.interest) * tdsPctBill) / (100 - tdsPctBill)) * 100) / 100 : 0
  const wrongTds = parts.filter(
    (p) => n(p.interest) > 0.004 && n(p.interest_entry_id) > 0 && s(p.settle_via) !== 'party' && Math.abs(n(p.tds_amount) - tdsFor(p)) > 0.5
  )
  const fixTds = async (): Promise<void> => {
    const msg = wrongTds
      .map((p) => `${formatDate(s(p.repay_date))}: TDS ${formatINR(n(p.tds_amount))} → ${formatINR(tdsFor(p))} on ${formatINR(n(p.interest))} paid`)
      .join('\n')
    if (!window.confirm(`Correct the TDS to ${formatNum(tdsPctBill)}% of the gross interest?\n\n${msg}\n\nThe interest journal is re-posted and keeps its number; the payment does not change.`)) return
    setFixingTds(true)
    try {
      for (const p of wrongTds) await window.api.billDiscounting.editRepayment(Number(p.id), { tds_amount: tdsFor(p) })
      toast.success('TDS corrected — the interest journal keeps its number')
      onChanged?.()
    } catch (e) {
      toast.error((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setFixingTds(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[90] flex justify-end">
      {/* The register stays readable behind it — this is the canvas's own
          scrim, lighter than the app's default black.
          It is not drawn on a phone: there the panel is the whole screen, so
          there is no "behind" to look at and no outside to tap. Left in, it
          competed with the panel for the 375px and pushed it off the edge. */}
      <div
        onClick={onClose}
        className="hidden flex-1 sm:block"
        style={{ background: 'rgba(10,31,23,.44)' }}
        aria-hidden
      />
      {/* `min-w-0` is what lets it BE 375px wide.
          A flex item will not shrink below its content by default, and this
          one holds a 27px figure and two long company names — so on a phone it
          simply refused to fit and hung off the right-hand side. */}
      <div
        className="flex w-full min-w-0 flex-col bg-[#F1F5EF] sm:w-[min(100%,980px)]"
        style={{ boxShadow: '-16px 0 40px rgba(10,31,23,.24)' }}
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
      >
        {/* ---------------------------------------------------------- head */}
        <div className="flex-none bg-[#0B3D2E] px-5 py-4 text-white">
          <div className="flex items-start justify-between gap-3.5">
            <div className="min-w-0">
              <div className="text-[11px] font-extrabold uppercase tracking-[.14em] text-[#8FBFA8]">
                Bill discounting
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                <span
                  className={cn(
                    'doc-ref text-[18px] font-bold tracking-[-0.02em]',
                    !r.bd_no && 'italic opacity-70'
                  )}
                >
                  {s(r.bd_no) || 'No BD no'}
                </span>
                <span className="rounded-[2px] bg-white/[.14] px-2 py-1 text-[10px] font-extrabold tracking-[.06em] uppercase">
                  {isRepaid ? 'Repaid' : awaiting ? 'Awaiting payment' : 'Open'}
                </span>
                <span className="rounded-[2px] bg-[#C7F03F]/[.18] px-2 py-1 text-[10px] font-extrabold tracking-[.06em] text-[#C7F03F]">
                  {kind}
                </span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12px] font-bold text-[#DCEFE4]">
                <span className="flex min-w-0 max-w-full items-start gap-1.5">
                  <Landmark className="mt-px h-[17px] w-[17px] shrink-0 text-[#8FBFA8]" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{s(r.nbfc_name) || s(r.disc_bank) || '—'}</span>
                </span>
                <span className="flex min-w-0 max-w-full items-start gap-1.5">
                  <Users className="mt-px h-[17px] w-[17px] shrink-0 text-[#8FBFA8]" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{s(r.party_names) || s(r.party_name) || '—'}</span>
                </span>
                <span className="flex items-center gap-1.5 capitalize">
                  <Percent className="h-[17px] w-[17px] text-[#8FBFA8]" />
                  {s(r.purpose) || 'manufacturing'}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex h-9 w-9 flex-none items-center justify-center rounded-[3px] bg-white/10 hover:bg-white/20"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* ---------------------------------------------------------- body */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-5 pt-4">
          {/* The headline figure, and how much of it is still owed. */}
          <Card>
            <div className="px-4 py-[15px]">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div>
                  <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">
                    Bill discounted
                  </div>
                  <div className="doc-ref mt-1.5 text-[23px] font-bold tracking-[-0.035em] text-[#0A1F17] sm:whitespace-nowrap sm:text-[27px]">
                    {formatINR(amt)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[9.5px] font-extrabold uppercase tracking-[.13em] text-[#5A6B62]">
                    {isRepaid ? 'Repaid' : 'Still owed'}
                  </div>
                  <div className="doc-ref mt-1.5 text-[19px] font-bold" style={{ color: barFg }}>
                    {formatINR(isRepaid ? amt : outstanding)}
                  </div>
                </div>
              </div>
              <div className="mt-[11px] h-2.5 overflow-hidden rounded-[2px] bg-[#EAF0E9]">
                <div className="h-full" style={{ width: `${isRepaid ? 100 : pct}%`, background: barFg }} />
              </div>
              <div className="mt-[13px] grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr))]">
                {cells.map((c) => (
                  <div
                    key={c.k}
                    className="rounded-[3px] border px-[11px] py-[9px]"
                    style={{ background: c.bg, borderColor: c.bd }}
                  >
                    <div className="text-[9px] font-extrabold uppercase tracking-[.11em] text-[#5A6B62]">{c.k}</div>
                    <div
                      className="doc-ref mt-1 text-[13.5px] font-bold"
                      style={{ color: c.fg }}
                    >
                      {c.v}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          {/* WHAT REACHED YOU, deduction by deduction. */}
          <Card tone="green">
            <CardHead icon={ArrowUpRight} tone="green">
              What reached your account
            </CardHead>
            <div className="px-3.5 pb-[13px] pt-1.5">
              {waterfall.map((w, i) => (
                <div
                  key={w.k}
                  className={cn(
                    'py-[9px]',
                    i < waterfall.length - 1 ? 'border-b border-b-[#EFF3EE]' : 'border-b border-b-transparent'
                  )}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span
                      className={cn(
                        'min-w-0',
                        w.strong ? 'text-[12.5px] font-extrabold text-[#0A1F17]' : 'text-[12px] font-semibold text-[#5A6B62]'
                      )}
                    >
                      {w.k}
                    </span>
                    <span
                      className={cn(
                        'doc-ref flex-none whitespace-nowrap font-bold',
                        w.strong ? 'text-[15px]' : 'text-[13px]'
                      )}
                      style={{ color: w.fg || '#0A1F17' }}
                    >
                      {w.v}
                    </span>
                  </div>
                  {!!w.sub && (
                    <div className="mt-[3px] text-[11px] font-semibold text-[#5A6B62] [text-wrap:pretty]">{w.sub}</div>
                  )}
                </div>
              ))}
              <div className="mt-[11px] flex items-start gap-2">
                <Info className="h-[17px] w-[17px] shrink-0 text-[#5A6B62]" />
                <span className="text-[12px] font-semibold leading-[1.45] text-[#33473E] [text-wrap:pretty]">
                  The margin comes back when the bill is repaid; the interest and the TDS do not. You repay the full{' '}
                  {formatINR(amt)} at maturity, not the figure that reached you.
                </span>
              </div>
            </div>
          </Card>

          <BdPartiesAndEntries bill={r} />

          <UpfrontInterestCard bill={r} onChanged={onChanged} />
          <BankCard bill={r} repayments={parts} onChanged={onChanged} />

          {/* WHEN IT MOVES. */}
          <Card>
            <CardHead icon={CalendarClock}>Timeline</CardHead>
            <div className="p-3.5">
              {steps.map((t, i) => {
                const Ico = t.icon
                const last = i === steps.length - 1
                return (
                  <div key={t.k} className="flex items-stretch gap-[11px]">
                    <div className="flex w-6 flex-none flex-col items-center">
                      <div
                        className={cn(
                          'flex h-6 w-6 flex-none items-center justify-center rounded-full border-2',
                          t.done ? 'border-[#12855A] bg-[#E9F5EE]' : 'border-[#DCE7DB] bg-white'
                        )}
                      >
                        <Ico className={cn('h-3.5 w-3.5', t.done ? 'text-[#0B6B45]' : 'text-[#8CA396]')} />
                      </div>
                      {!last && <div className="min-h-4 w-0.5 flex-1 bg-[#DCE7DB]" />}
                    </div>
                    <div className={cn('min-w-0 flex-1', last ? 'pb-0' : 'pb-3.5')}>
                      <div className="flex flex-wrap items-baseline justify-between gap-2.5">
                        <span className={cn('text-[12.5px] font-extrabold', t.done ? 'text-[#0A1F17]' : 'text-[#5A6B62]')}>
                          {t.k}
                        </span>
                        <span
                          className={cn(
                            'doc-ref whitespace-nowrap text-[12.5px] font-bold',
                            t.done ? 'text-[#0A1F17]' : 'text-[#5A6B62]'
                          )}
                        >
                          {t.v}
                        </span>
                      </div>
                      {!!t.sub && (
                        <div className="mt-[3px] text-[11.5px] font-semibold text-[#5A6B62] [text-wrap:pretty]">
                          {t.sub}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>

          {/* WHAT WAS AGREED.
              The names get a row of their own. Sharing the numbers' grid put
              a lender's full name into a 130px column, where it could only be
              cut to "GANGA BASE BAR…" — and a party you cannot read is the one
              field on this card nobody can guess from context. They wrap now,
              two to a row on any real width and one to a row on a phone; the
              percentages, which are three characters long, keep the tight
              auto-fit grid underneath. */}
          <Card>
            <div className="grid gap-[13px] px-[15px] py-[13px] sm:grid-cols-2">
              {terms
                .filter((t) => t.name)
                .map((t) => (
                  <div key={t.k} className="min-w-0">
                    <div className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">{t.k}</div>
                    <div className="doc-ref mt-1 text-[13.5px] font-bold leading-[1.35] text-[#0A1F17] [overflow-wrap:anywhere] [text-wrap:pretty]">
                      {t.v}
                    </div>
                    {!!t.sub && <div className="mt-0.5 text-[11px] font-semibold text-[#5A6B62]">{t.sub}</div>}
                  </div>
                ))}
            </div>
            <div className="grid gap-[13px] border-t border-t-[#EFF3EE] px-[15px] py-[13px] [grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr))]">
              {terms
                .filter((t) => !t.name)
                .map((t) => (
                  <div key={t.k} className="min-w-0">
                    <div className="text-[9.5px] font-extrabold uppercase tracking-[.12em] text-[#5A6B62]">{t.k}</div>
                    <div className="doc-ref mt-1 text-[13.5px] font-bold text-[#0A1F17]">{t.v}</div>
                    {!!t.sub && <div className="mt-0.5 text-[11px] font-semibold text-[#5A6B62]">{t.sub}</div>}
                  </div>
                ))}
            </div>
          </Card>

          {/* WHAT HAS BEEN PAID BACK. */}
          <Card>
            <div className="px-[15px] py-[13px]">
              <div className="text-[10.5px] font-extrabold uppercase tracking-[.13em] text-[#33473E]">Repayment</div>
              <div className="mt-2 flex items-start gap-2">
                {isRepaid ? (
                  <Check className="h-[18px] w-[18px] shrink-0 text-[#0B6B45]" />
                ) : left != null && left < 0 ? (
                  <AlertTriangle className="h-[18px] w-[18px] shrink-0 text-[#B3261E]" />
                ) : (
                  <CalendarClock className="h-[18px] w-[18px] shrink-0 text-[#A8B8AE]" />
                )}
                <span className="min-w-0 text-[12.5px] font-semibold leading-[1.5] text-[#5A6B62] [text-wrap:pretty]">
                  {isRepaid
                    ? `Settled in full — ${formatINR(amt)} repaid, and the ${formatINR(marginAmt)} margin released.`
                    : repaid > 0.005
                      ? `${formatINR(repaid)} repaid of ${formatINR(amt)}; ${formatINR(outstanding)} still to go.`
                      : `Nothing repaid yet. The full ${formatINR(amt)} falls due${r.maturity_date ? ` on ${formatDate(r.maturity_date)}` : ''}.`}
                </span>
              </div>

              {/* Serviced interest, where the terms have it. Each rest is a
                  real voucher, so the panel says how many have been taken. */}
              {sched.length > 0 && (
                <div className="mt-[11px] overflow-hidden rounded-[4px] border border-[#E4ECE3]">
                  <div className="flex flex-wrap items-center gap-2.5 border-b border-b-[#E4ECE3] bg-[#F7FAF6] px-3 py-[9px]">
                    <Percent className="h-4 w-4 text-[#1A2C56]" />
                    <span className="text-[10px] font-extrabold uppercase tracking-[.12em] text-[#1A2C56]">
                      {withRepay ? 'Interest paid with each repayment' : 'Interest serviced during the tenor'}
                    </span>
                    <span className="doc-ref ml-auto whitespace-nowrap rounded-[2px] border border-[#C6DAF0] bg-[#EAF0FA] px-[7px] py-0.5 text-[11px] font-bold text-[#1B4E82]">
                      {servicedPaid} of {sched.length} paid
                    </span>
                  </div>
                  {sched.slice(0, 8).map((x, i) => (
                    <ServicedRow key={i} x={x} bdId={n(r.id)} onChanged={onChanged} />
                  ))}
                  {/* TOTAL BD INTEREST over every period (not just the 8 shown), paid and still due. */}
                  {!withRepay && (() => {
                    const total = round2(sched.reduce((t, x) => t + n(x.gross), 0))
                    // Part-paid periods count what was paid, and owe only what is left.
                    const paid = round2(sched.reduce((t, x) => t + (x.paid_id ? n(x.paid_gross || x.gross) : n(x.paid_gross)), 0))
                    const due = round2(sched.reduce((t, x) => t + (x.paid_id ? 0 : Math.max(0, n(x.gross) - n(x.paid_gross))), 0))
                    return (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t-[1.5px] border-t-[#C9DCCF] bg-[#F7FAF6] px-3 py-[10px]">
                        <span className="text-[10.5px] font-extrabold uppercase tracking-[.12em] text-[#1A2C56]">Total BD interest</span>
                        <span className="text-[11.5px] font-semibold text-[#5A6B62]">
                          {sched.length} period{sched.length === 1 ? '' : 's'}
                          {paid > 0.004 && <> · paid <b className="doc-ref text-[#0B6B45]">{formatINR(paid)}</b></>}
                          {due > 0.004 && <> · due <b className="doc-ref text-[#B3261E]">{formatINR(due)}</b></>}
                        </span>
                        <span className="doc-ref ml-auto whitespace-nowrap pr-[34px] text-[14px] font-extrabold text-[#0A1F17]">{formatINR(total)}</span>
                      </div>
                    )
                  })()}
                  {withRepay && (() => {
                    // Compared in total: an NBFC can spread the same interest
                    // differently across the repayments.
                    const due = round2(sched.reduce((t, x) => t + n(x.gross), 0))
                    const paidG = round2(sched.reduce((t, x) => t + n(x.paid_gross), 0))
                    const paidT = round2(sched.reduce((t, x) => t + n(x.paid_tds), 0))
                    const diff = round2(paidG - due)
                    return (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-t-[#E4ECE3] bg-[#F7FAF6] px-3 py-[9px] text-[11.5px] font-semibold text-[#33473E]">
                        <span>
                          Due <b className="doc-ref text-[#0A1F17]">{formatINR(due)}</b>
                        </span>
                        <span>
                          Paid <b className="doc-ref text-[#0A1F17]">{formatINR(paidG)}</b>{' '}
                          <span className="text-[#5A6B62]">
                            ({formatINR(round2(paidG - paidT))} + {formatINR(paidT)} TDS)
                          </span>
                        </span>
                        <span
                          className={cn(
                            'ml-auto rounded-[2px] border px-1.5 py-0.5 text-[10.5px] font-extrabold',
                            Math.abs(diff) < 1
                              ? 'border-[#BFE3CB] bg-[#E9F5EE] text-[#0B6B45]'
                              : 'border-[#F0C9C4] bg-[#FDECEA] text-[#B3261E]'
                          )}
                          title="Gross interest paid less the interest worked out on the balance outstanding each day"
                        >
                          {Math.abs(diff) < 1 ? 'Matches' : diff > 0 ? `Paid ${formatINR(diff)} more` : `${formatINR(-diff)} short`}
                        </span>
                        {wrongTds.length > 0 && onChanged && (
                          <button
                            type="button"
                            disabled={fixingTds}
                            onClick={() => void fixTds()}
                            title={`The TDS was booked as ${formatNum(tdsPctBill)}% of the interest paid; it is ${formatNum(tdsPctBill)}% of the gross`}
                            className="w-full rounded-[3px] border border-[#C3D2C6] bg-white px-2 py-1 text-left text-[11px] font-extrabold text-[#0B3D2E] hover:bg-[#F3FBE2] disabled:opacity-60"
                          >
                            {fixingTds
                              ? 'Correcting…'
                              : `Correct TDS: ${formatINR(wrongTds.reduce((t, p) => t + n(p.tds_amount), 0))} → ${formatINR(wrongTds.reduce((t, p) => t + tdsFor(p), 0))} (${formatNum(tdsPctBill)}% of gross)`}
                          </button>
                        )}
                      </div>
                    )
                  })()}
                </div>
              )}

              {/* EVERY PAYMENT MADE TO THE NBFC, oldest first. Not truncated:
                  this list IS the answer somebody opened the bill for, and a
                  part payment hidden behind "and 3 more" is the one they were
                  looking for. It scrolls instead. */}
              {parts.length > 0 && (
                <div className="mt-[11px] overflow-hidden rounded-[4px] border border-[#E4ECE3]">
                  <div className="flex flex-wrap items-center gap-2.5 border-b border-b-[#E4ECE3] bg-[#F7FAF6] px-3 py-[9px]">
                    <ArrowUpRight className="h-4 w-4 text-[#0B3D2E]" />
                    <span className="text-[10px] font-extrabold uppercase tracking-[.12em] text-[#0B3D2E]">
                      Paid to {s(r.nbfc_name) || s(r.disc_bank) || 'the NBFC'}
                    </span>
                    <span className="doc-ref ml-auto whitespace-nowrap rounded-[2px] border border-[#BFE3CB] bg-[#E9F5EE] px-[7px] py-0.5 text-[11px] font-bold text-[#0B6B45]">
                      {parts.length} {parts.length === 1 ? 'payment' : 'payments'} — {formatINR(partsTotal)}
                      {partsCharges > 0.004 ? ` + ${formatINR(partsCharges)} charges` : ''}
                    </span>
                  </div>
                  <div className="max-h-[320px] overflow-y-auto">
                    {parts.map((p, i) => {
                      const chg = round2(chargesOf(p))
                      const intr = round2(n(p.interest))
                      const outflow = round2(n(p.amount) + chg + intr)
                      const viaParty = s(p.settle_via) === 'party'
                      return (
                        <div
                          key={String(p.id ?? i)}
                          className="flex items-start gap-2.5 border-b border-b-[#EFF3EE] px-3 py-[11px] last:border-b-0"
                        >
                          <ArrowUpRight className="mt-px h-[17px] w-[17px] shrink-0 text-[#0B6B45]" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="doc-ref min-w-0 text-[12.5px] font-extrabold text-[#0A1F17]">
                                {formatDate(s(p.repay_date))}
                              </span>
                              {/* HOW it was settled. Money out of the bank is
                                  the ordinary case; against the party is the
                                  one worth marking, because no cash moved. */}
                              <span
                                className={cn(
                                  'flex-none rounded-[2px] border px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-[.05em]',
                                  viaParty
                                    ? 'border-[#C6DAF0] bg-[#EAF0FA] text-[#1B4E82]'
                                    : 'border-[#DCE7DB] bg-[#F7FAF6] text-[#5A6B62]'
                                )}
                              >
                                {viaParty ? 'Against the party' : 'From the bank'}
                              </span>
                              {/* THE REFERENCE THAT MATCHES A BANK STATEMENT
                                  — the UTR or cheque keyed on the payment. The
                                  voucher's own number stands in when there is
                                  none, but not when it is simply the bill's
                                  number again: this list is already under the
                                  bill, and repeating B1 on every line says
                                  nothing. */}
                              {(() => {
                                const ref = s(p.ref).trim() || (s(p.vch_no).trim() === s(r.bd_no).trim() ? '' : s(p.vch_no).trim())
                                return ref ? (
                                  <span className="doc-ref flex-none text-[10.5px] font-semibold text-[#5A6B62]">
                                    {ref}
                                  </span>
                                ) : null
                              })()}
                            </div>
                            {/* THE WHOLE DEBIT, where it is not the principal.
                                A statement shows one figure larger than the
                                bill came down by, and this is the line that
                                explains it. */}
                            {(chg > 0.004 || intr > 0.004) && (
                              <div className="mt-[3px] text-[11.5px] font-semibold text-[#5A6B62] [text-wrap:pretty]">
                                {formatINR(outflow)} left the account — {formatINR(n(p.amount))} off the bill
                                {intr > 0.004 ? `, ${formatINR(intr)} interest` : ''}
                                {chg > 0.004
                                  ? `, ${formatINR(chg)} in charges (${[
                                      n(p.comm_charges) > 0.004 ? `${formatINR(n(p.comm_charges))} commission` : '',
                                      n(p.bank_charges) > 0.004 ? `${formatINR(n(p.bank_charges))} bank` : '',
                                      ...bdLedgerCharges(p).map((c) => `${formatINR(c.amount)} ${c.account}`)
                                    ]
                                      .filter(Boolean)
                                      .join(', ')})`
                                  : ''}
                              </div>
                            )}
                            {/* ONE BANK DEBIT SPLIT OVER SEVERAL BILLS — said the same on every one
                                of them, each other bill a link to open it. */}
                            {(() => {
                              const group: Row[] = Array.isArray(p.debit_group) ? p.debit_group : []
                              if (group.length < 2) return null
                              const total = group.reduce((t, g) => t + n(g.amount), 0)
                              return (
                                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-[5px] border border-[#C6DAF0] bg-[#F4F8FD] px-2 py-1.5">
                                  <span className="rounded-[3px] bg-[#1B4E82] px-1.5 py-0.5 text-[9.5px] font-extrabold uppercase tracking-[.06em] text-white">
                                    Split {group.length}
                                  </span>
                                  <span className="text-[11.5px] font-bold text-[#1B4E82]">one {formatINR(total)} debit</span>
                                  <span className="text-[11px] font-semibold text-[#5A6B62]">·</span>
                                  {group.map((g) =>
                                    Number(g.bd_id) === Number(r.id) ? (
                                      <span key={String(g.id)} className="rounded-[3px] border border-[#C3D2C6] bg-white px-1.5 py-0.5 text-[11px] font-extrabold text-[#0A1F17]">
                                        {s(g.bd_no)} {formatINR(n(g.amount))} <span className="font-semibold text-[#8CA396]">(this)</span>
                                      </span>
                                    ) : (
                                      <button
                                        key={String(g.id)}
                                        type="button"
                                        disabled={!onOpenBill}
                                        onClick={() => onOpenBill?.(Number(g.bd_id))}
                                        title={`Open ${s(g.bd_no)}`}
                                        className="inline-flex items-center gap-1 rounded-[3px] border border-[#A9C4E6] bg-white px-1.5 py-0.5 text-[11px] font-extrabold text-[#1B4E82] hover:bg-[#EAF1FB] disabled:cursor-default"
                                      >
                                        {s(g.bd_no)} {formatINR(n(g.amount))} <ArrowUpRight className="h-3 w-3" />
                                      </button>
                                    )
                                  )}
                                </div>
                              )
                            })()}
                            {!!s(p.note) && !/^Part of one .* debit with /.test(s(p.note)) && (
                              <div className="mt-[3px] text-[11.5px] font-semibold text-[#5A6B62] [text-wrap:pretty]">
                                {s(p.note)}
                              </div>
                            )}
                          </div>
                          <div className="flex-none text-right">
                            <div className="doc-ref whitespace-nowrap text-[13.5px] font-bold text-[#0A1F17]">
                              {formatINR(n(p.amount))}
                            </div>
                            {/* What the bill still stood at after it — the
                                point of a part payment is watching it come
                                down. */}
                            <div className="mt-[2px] whitespace-nowrap text-[10.5px] font-semibold text-[#5A6B62]">
                              {n(p.balance_after) > 0.004
                                ? `${formatINR(n(p.balance_after))} left`
                                : 'bill cleared'}
                            </div>
                            {onChanged && (
                              <div className="mt-1.5 flex justify-end gap-1">
                                {n(p.interest) > 0.004 && (
                                  <button
                                    type="button"
                                    onClick={() => setSettleRep(n(p.id))}
                                    title="The interest paid with this repayment: this bill's own days, and where the rest is set (the NBFC's other bills)"
                                    className="inline-flex items-center gap-1 rounded-[3px] border border-[#C6DAF0] bg-white px-1.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-[.05em] text-[#1B4E82] hover:bg-[#EAF0FA]"
                                  >
                                    Settle interest
                                  </button>
                                )}
                                {!viaParty && (
                                  <button
                                    type="button"
                                    onClick={() => setEditRep({ ...p, bd_no: r.bd_no })}
                                    title="Change the date, bank, charges or amount — the voucher keeps its number"
                                    className="inline-flex items-center gap-1 rounded-[3px] border border-[#C3D2C6] bg-white px-1.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-[.05em] text-[#0B3D2E] hover:bg-[#F3FBE2]"
                                  >
                                    <Pencil className="h-3 w-3" /> Edit
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void removeRep(p)}
                                  title="Delete this repayment — its voucher goes too, and the bill reopens for it"
                                  className="inline-flex items-center gap-1 rounded-[3px] border border-[#F0D6D4] bg-white px-1.5 py-0.5 text-[10.5px] font-extrabold uppercase tracking-[.05em] text-[#B3261E] hover:bg-[#FDF3F2]"
                                >
                                  <Trash2 className="h-3 w-3" /> Delete
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          </Card>
        </div>

        <BdRepaymentEdit repayment={editRep} onClose={() => setEditRep(null)} onSaved={() => onChanged?.()} />
        <BdRepayInterest repId={settleRep} onClose={closeSettle} onDone={() => onChanged?.()} />

        {/* -------------------------------------------------------- footer */}
        <div className="flex flex-none flex-wrap items-center gap-2.5 border-t border-t-[#D6E2D6] bg-white px-5 py-3.5">
          {onDelete && (
            <button
              type="button"
              onClick={() => onDelete(r)}
              className="flex h-12 items-center gap-[7px] rounded-[4px] border-[1.5px] border-[#F0D6D4] bg-[#FDF3F2] px-[18px] text-[13px] font-extrabold uppercase text-[#B3261E] hover:bg-[#FBE9E7]"
            >
              <Trash2 className="h-[19px] w-[19px]" /> Delete
            </button>
          )}
          <div className="ml-auto flex flex-wrap gap-2.5">
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(r)}
                className="flex h-12 items-center gap-[7px] rounded-[4px] border-[1.5px] border-[#C3D2C6] bg-white px-[18px] text-[13px] font-extrabold uppercase text-[#33473E] hover:bg-[#F7FAF6]"
              >
                <Pencil className="h-[19px] w-[19px]" /> Edit
              </button>
            )}
            {onPrimary && !!primaryLabel && (
              <button
                type="button"
                onClick={() => onPrimary(r)}
                className="flex h-12 items-center gap-[7px] whitespace-nowrap rounded-[4px] bg-[#0B3D2E] px-[22px] text-[13px] font-extrabold uppercase text-[#C7F03F] hover:bg-[#0F4A38]"
              >
                <Banknote className="h-[19px] w-[19px]" />
                {primaryLabel}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
