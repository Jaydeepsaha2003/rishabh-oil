import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { SearchSelect } from '@/components/SearchSelect'
import { toast } from 'sonner'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { formatDate, formatINR } from '@/lib/format'
import { cn } from '@/lib/utils'
import { ChargeLedgerPicker } from '@/components/ChargeRows'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

// ACCOUNTING CHECKS — the findings of the accounting audit that are about the
// books themselves rather than the code.
//
// TDS left on old sales invoices can be cleared here too — sales stopped
// carrying it on 2026-09-30, and the invoices before that are listed with what
// their voucher posted, then cleared only when an administrator confirms.
//
// One of them can be repaired here: the duplicate component vouchers on
// grouped sales invoices. It is shown first as a list — each invoice, the
// voucher kept, the vouchers that would go — and nothing is removed until an
// administrator picks them and confirms. Every removed voucher is archived
// line by line on the server, and its voucher number stays taken.
//
// The rest are lists only. Whether a PID went to the supplier or to our bank,
// the day upfront interest was actually paid, what an LC's bank really
// charged — each is a fact on a document the app does not have, so the app
// shows where the question is and leaves the answer to the person holding it.

function Section({
  title,
  count,
  tone,
  children,
  note
}: {
  title: string
  count: number
  tone: 'ok' | 'warn' | 'bad'
  children: React.ReactNode
  note: string
}): React.JSX.Element {
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex items-start gap-3 border-b px-4 py-3">
        {tone === 'ok' ? (
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
        ) : (
          <AlertTriangle className={cn('mt-0.5 h-5 w-5 shrink-0', tone === 'bad' ? 'text-red-600' : 'text-amber-600')} />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[14px] font-bold">
            {title}
            <span className={cn('rounded px-1.5 py-0.5 text-[11px] tabular-nums', tone === 'ok' ? 'bg-emerald-50 text-emerald-700' : tone === 'bad' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800')}>
              {count}
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted-foreground">{note}</p>
        </div>
      </div>
      {count > 0 && <div className="overflow-x-auto">{children}</div>}
    </Card>
  )
}

const th = 'whitespace-nowrap px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground'
const td = 'whitespace-nowrap px-3 py-2 text-[12.5px]'

export function AccountingChecks(): React.JSX.Element {
  const [dups, setDups] = useState<Row | null>(null)
  const [checks, setChecks] = useState<Row | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)
  // BANK A/C, per company, and where each company's postings should go.
  const [generic, setGeneric] = useState<Row[]>([])
  const [bankLedgers, setBankLedgers] = useState<Row[]>([])
  const [moveTo, setMoveTo] = useState<Record<number, string>>({})
  const [moving, setMoving] = useState<number | null>(null)
  // TDS still on sales invoices from before sales stopped carrying it.
  const [saleTds, setSaleTds] = useState<Row | null>(null)
  const [clearing, setClearing] = useState(false)
  // LC repayments whose charges went through the payable.
  const [lcCharges, setLcCharges] = useState<Row | null>(null)
  const [fixingLc, setFixingLc] = useState(false)
  // Sale vouchers still carrying their delivery freight.
  const [outFreight, setOutFreight] = useState<Row | null>(null)
  const [fixingFreight, setFixingFreight] = useState(false)
  // Purchase freight lines still charged on the loaded qty.
  const [loadedFr, setLoadedFr] = useState<Row | null>(null)
  // Old "freight less shortage" lines, to split into freight + shortage.
  const [nettedFr, setNettedFr] = useState<Row | null>(null)
  const [fixingNetted, setFixingNetted] = useState(false)
  const [saleShort, setSaleShort] = useState<Row | null>(null)
  const [orphanDn, setOrphanDn] = useState<Row | null>(null)
  const [fixingOrphanDn, setFixingOrphanDn] = useState(false)
  const [fixingSaleShort, setFixingSaleShort] = useState(false)
  const [fixingLoaded, setFixingLoaded] = useState(false)
  // Open tanker shortage lines not at the invoice's adjusted rate.
  const [shRep, setShRep] = useState<Row | null>(null)
  const [fixingShRep, setFixingShRep] = useState(false)
  // BD repayments still carrying their costs / refund due on the payment.
  const [bdThru, setBdThru] = useState<Row | null>(null)
  const [fixingBdThru, setFixingBdThru] = useState(false)
  // BD repayment payments still on one BD line.
  const [bdSplit, setBdSplit] = useState<Row | null>(null)
  const [fixingBdSplit, setFixingBdSplit] = useState(false)
  // BD excess over the balance, refunded — book as interest + income (picked per bill).
  const [exInt, setExInt] = useState<Row | null>(null)
  const [exPick, setExPick] = useState<Set<number>>(new Set())
  const [fixingExInt, setFixingExInt] = useState(false)
  const [shared, setShared] = useState<Row | null>(null)
  const [splitting, setSplitting] = useState(false)
  // Purchase / sale vouchers filed in the other company's books.
  const [wrongCo, setWrongCo] = useState<Row | null>(null)
  // A rename redirect hijacking a live ledger, and the lines it sent astray.
  const [shadow, setShadow] = useState<Row | null>(null)
  const [shadowTo, setShadowTo] = useState<Record<string, number>>({})
  const [fixingShadow, setFixingShadow] = useState(false)
  const [legacy, setLegacy] = useState<Row | null>(null)
  const [fixingLegacy, setFixingLegacy] = useState(false)
  const [splitTk, setSplitTk] = useState<Row | null>(null)
  const [paisa, setPaisa] = useState<Row | null>(null)
  const [paisaPick, setPaisaPick] = useState<Set<number>>(new Set())
  const [balancing, setBalancing] = useState(false)
  const [splitPick, setSplitPick] = useState<Set<number>>(new Set())
  const [repricing, setRepricing] = useState(false)
  // Purchases whose TDS was worked before their slab's figures were known.
  const [staleTds, setStaleTds] = useState<Row | null>(null)
  // Branch sub-ledgers to fold into their main party (partyFold.ts).
  const [folds, setFolds] = useState<Row[]>([])
  const [foldPick, setFoldPick] = useState<Set<string>>(new Set())
  const [folding, setFolding] = useState(false)
  // Purchase vouchers still posting the supplier's interest to INTEREST A/C.
  const [purInt, setPurInt] = useState<Row | null>(null)
  const [purIntPick, setPurIntPick] = useState<Set<number>>(new Set())
  const [purIntBusy, setPurIntBusy] = useState(false)
  // BD repayments still carrying their interest on the payment voucher.
  const [bdInt, setBdInt] = useState<Row | null>(null)
  const [bdIntPick, setBdIntPick] = useState<Set<number>>(new Set())
  const [bdIntLedger, setBdIntLedger] = useState('TDS ON INTEREST PAYABLE A/C')
  const [bdIntPct, setBdIntPct] = useState('10')
  const [bdIntBusy, setBdIntBusy] = useState(false)
  const [tdsLedgerNames, setTdsLedgerNames] = useState<string[]>([])
  // Those re-posted, to put back as they were.
  const [bdUndo, setBdUndo] = useState<Row | null>(null)
  const [bdUndoPick, setBdUndoPick] = useState<Set<number>>(new Set())
  const [bdUndoBusy, setBdUndoBusy] = useState(false)
  const [tdsPick, setTdsPick] = useState<Set<number>>(new Set())
  const [reworking, setReworking] = useState(false)
  const [movingCo, setMovingCo] = useState(false)
  // LC vouchers on the ledgers chosen for LCs (Tally's).
  const [lcl, setLcl] = useState<Row | null>(null)
  const [lclForm, setLclForm] = useState<{ interest: string; charges: string; payables: Record<string, string> }>({ interest: '', charges: '', payables: {} })
  const [lclPick, setLclPick] = useState<Set<number>>(new Set())
  const [lclSaving, setLclSaving] = useState(false)
  const [lclMoving, setLclMoving] = useState(false)
  // BD / LC payment-in vouchers — the bank receipt is booked from Tally.
  const [payIns, setPayIns] = useState<Row | null>(null)
  const [payInPick, setPayInPick] = useState<Set<string>>(new Set())
  const [removingPayIns, setRemovingPayIns] = useState(false)
  // Tally's payment → parking → journal (→ refund) chain for money an LC/BD
  // voucher here already pays.
  const [parking, setParking] = useState<Row | null>(null)
  const [parkPick, setParkPick] = useState<Set<string>>(new Set())
  const [removingPark, setRemovingPark] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [d, c, g, accts, st] = await Promise.all([
        window.api.repairs.duplicateSales(),
        window.api.repairs.checks(),
        window.api.repairs.genericBank().catch(() => [] as Row[]),
        window.api.journal.accounts().catch(() => [] as Row[]),
        // Its own catch: one failing check must not blank the whole screen.
        window.api.repairs.saleTds().catch(() => null)
      ])
      setDups(d)
      setSaleTds(st)
      setLcCharges(await window.api.repairs.lcCharges().catch(() => null))
      setOutFreight(await window.api.repairs.outwardFreight().catch(() => null))
      setLoadedFr(await window.api.repairs.loadedFreight().catch(() => null))
      setNettedFr(await window.api.repairs.nettedFreight().catch(() => null))
      setSaleShort(await window.api.repairs.saleShortageLost().catch(() => null))
      setOrphanDn(await window.api.repairs.orphanShortageNotes().catch(() => null))
      setShRep(await window.api.repairs.shortageReprice().catch(() => null))
      setBdThru(await window.api.repairs.bdThrough().catch(() => null))
      setBdSplit(await window.api.repairs.bdSplit().catch(() => null))
      setExInt(await window.api.repairs.excessInt().catch(() => null))
      setShared(await window.api.repairs.sharedLedgers().catch(() => null))
      setWrongCo(await window.api.repairs.wrongCompany().catch(() => null))
      const sh = await window.api.repairs.shadowedRedirects().catch(() => null)
      setShadow(sh)
      // Each Tally party starts on the ledger the check suggests for it.
      const pre: Record<string, number> = {}
      for (const l of ((sh?.lines as Row[]) || [])) if (l.to_id && !pre[String(l.tally_party)]) pre[String(l.tally_party)] = Number(l.to_id)
      setShadowTo(pre)
      setLegacy(await window.api.repairs.legacySplit().catch(() => null))
      const pz = await window.api.repairs.paisa().catch(() => null)
      setPaisa(pz)
      setPaisaPick(new Set((((pz?.findings as Row[]) || []).filter((x) => !x.review)).map((x) => Number(x.entry_id))))
      const lv = await window.api.repairs.lcLedgers().catch(() => null)
      setLcl(lv)
      setLclPick(new Set(((lv?.findings as Row[]) || []).map((x) => Number(x.line_id))))
      if (lv) {
        const st = (lv.settings as Row) || {}
        // Not chosen yet: offer Tally's ledgers where the books have them.
        const names = new Set(accts.map((a: Row) => String(a.name).toUpperCase()))
        const guessPayable = (asked: string): string => {
          const bank = asked.replace(/^LC PAYABLE - /, '').replace(/BANK|LTD|\s+/g, '')
          const hit = accts.find((a: Row) => /^LC WITH /i.test(String(a.name)) && bank && String(a.name).toUpperCase().replace(/\s+/g, '').includes(bank))
          return hit ? String(hit.name) : ''
        }
        setLclForm({
          interest: String(st.interest || (names.has('INTEREST (LC)') ? 'INTEREST (LC)' : '')),
          charges: String(st.charges || (names.has('LC CHARGES') ? 'LC CHARGES' : '')),
          payables: Object.fromEntries(
            ((lv.payables as string[]) || []).map((k) => [k, String((st.payables as Row)?.[k] || guessPayable(k))])
          )
        })
      }
      const pk = await window.api.repairs.parkingCopies().catch(() => null)
      setParking(pk)
      setParkPick(new Set(((pk?.findings as Row[]) || []).filter((x) => x.fixable).map((x) => String(x.key))))
      const pin = await window.api.repairs.paymentIns().catch(() => null)
      setPayIns(pin)
      setPayInPick(new Set(((pin?.findings as Row[]) || []).map((x) => String(x.key))))
      const pi = await window.api.repairs.purchaseInterest().catch(() => null)
      setPurInt(pi)
      setPurIntPick(new Set((((pi?.findings as Row[]) || []).filter((x) => !x.review)).map((x) => Number(x.entry_id))))
      const bi = await window.api.repairs.bdInterestJournals().catch(() => null)
      setBdInt(bi)
      setBdIntPick(new Set(((bi?.findings as Row[]) || []).map((x) => Number(x.id))))
      setBdUndo(await window.api.repairs.bdInterestUndo().catch(() => null))
      // Nothing ticked: undoing is the deliberate choice, one by one.
      setBdUndoPick(new Set())
      setTdsLedgerNames(
        accts.filter((a: Row) => /DUTIES|TAX/i.test(String(a.acc_group || '')) || /TDS/i.test(String(a.name || ''))).map((a: Row) => String(a.name))
      )
      const fl = await window.api.repairs.branchFold().catch(() => [] as Row[])
      setFolds(fl)
      setFoldPick(new Set(fl.filter((x) => !x.blocked).map((x) => String(x.key))))
      const stl = await window.api.repairs.staleTds().catch(() => null)
      setStaleTds(stl)
      setTdsPick(new Set(((stl?.findings as Row[]) || []).map((x) => Number(x.id))))
      const stk = await window.api.repairs.splitTanker().catch(() => null)
      setSplitTk(stk)
      // Every fixable one starts ticked; the list is the review.
      setSplitPick(new Set((((stk?.findings as Row[]) || []).filter((x) => !x.review)).map((x) => Number(x.id))))
      setChecks(c)
      setGeneric(g)
      setBankLedgers(
        accts.filter((a) => ['Bank Accounts', 'Bank OD A/c', 'Cash-in-Hand'].includes(String(a.acc_group || '')) && String(a.name) !== 'BANK A/C')
      )
      setMoveTo((m) => {
        const next = { ...m }
        for (const r of g) if (!next[Number(r.company_id)] && r.suggested) next[Number(r.company_id)] = String(r.suggested)
        return next
      })
      setError(null)
      // Everything removable starts ticked; the list is the review.
      setPicked(new Set(((d?.findings as Row[]) || []).flatMap((f) => (f.duplicates as Row[]).map((x) => Number(x.entry_id)))))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const findings: Row[] = useMemo(() => (dups?.findings as Row[]) || [], [dups])
  const pickedAmount = useMemo(
    () => findings.flatMap((f) => f.duplicates as Row[]).filter((d) => picked.has(Number(d.entry_id))).reduce((s, d) => s + Number(d.amount), 0),
    [findings, picked]
  )

  async function remove(): Promise<void> {
    const ids = [...picked]
    if (!ids.length) return
    const ok = window.confirm(
      `Remove ${ids.length} duplicate sales voucher${ids.length === 1 ? '' : 's'} totalling ${formatINR(pickedAmount)}?\n\n` +
        'Each one repeats a row of an invoice whose own voucher already carries the whole invoice. ' +
        'They are archived before removal and their voucher numbers stay taken. Take a database snapshot first if you want a copy you can restore.'
    )
    if (!ok) return
    setBusy(true)
    try {
      const r = await window.api.repairs.removeDuplicateSales(ids)
      toast.success(`Removed ${r.removed} duplicate voucher${r.removed === 1 ? '' : 's'} — ${formatINR(r.revenue)} of double-counted revenue`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const tdsFindings: Row[] = useMemo(() => (saleTds?.findings as Row[]) || [], [saleTds])
  const tdsClearable = useMemo(() => tdsFindings.filter((x) => !x.review), [tdsFindings])

  async function clearTds(): Promise<void> {
    const keys = tdsClearable.map((x) => `${x.company_id}:${x.invoice_key}`)
    if (!keys.length) return
    const posted = tdsClearable.filter((x) => x.entry_id).length
    const ok = window.confirm(
      `Clear TDS from ${keys.length} sales invoice${keys.length === 1 ? '' : 's'}?\n\n` +
        `${posted} voucher${posted === 1 ? '' : 's'} lose${posted === 1 ? 's its' : ' their'} TDS RECEIVABLE line (${formatINR(Number(saleTds?.voucher_tds) || 0)} in all), ` +
        'and the customer is debited the whole invoice instead. Nothing else in a voucher changes — its number, date and other lines stay as they are. ' +
        'The invoice lines’ TDS goes to 0. Everything is archived first. Take a database snapshot first if you want a copy you can restore.'
    )
    if (!ok) return
    setClearing(true)
    try {
      const r = await window.api.repairs.clearSaleTds(keys)
      toast.success(`TDS cleared from ${r.invoices} invoice${r.invoices === 1 ? '' : 's'} — ${formatINR(r.tds)} moved back onto the customers`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setClearing(false)
    }
  }

  const lcFindings: Row[] = useMemo(() => (lcCharges?.findings as Row[]) || [], [lcCharges])
  const lcFixable = useMemo(() => lcFindings.filter((x) => !x.review), [lcFindings])

  async function fixLc(): Promise<void> {
    const ids = lcFixable.map((x) => Number(x.repayment_id))
    if (!ids.length) return
    const ok = window.confirm(
      `Re-post ${ids.length} LC repayment${ids.length === 1 ? '' : 's'} as one voucher each?\n\n` +
        'Each repayment payment keeps its number and date; its LC PAYABLE line drops to the principal and the bank/commission charges move onto it, so the payment reads Dr LC PAYABLE + Dr BANK CHARGES / Cr BANK. ' +
        'The separate charges journal is archived and removed. No ledger balance changes. Take a database snapshot first if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingLc(true)
    try {
      const r = await window.api.repairs.fixLcCharges(ids)
      toast.success(`${r.fixed} repayment${r.fixed === 1 ? '' : 's'} re-posted — ${formatINR(r.charges)} of charges now straight out of the bank`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingLc(false)
    }
  }

  const frFindings: Row[] = useMemo(() => (outFreight?.findings as Row[]) || [], [outFreight])
  const frFixable = useMemo(() => frFindings.filter((x) => !x.review), [frFindings])

  async function fixFreight(): Promise<void> {
    const ids = frFixable.map((x) => Number(x.entry_id))
    if (!ids.length) return
    const total = frFixable.reduce((s, x) => s + Number(x.freight), 0)
    const ok = window.confirm(
      `Take the delivery freight off ${ids.length} sale voucher${ids.length === 1 ? '' : 's'} (${formatINR(total)})?\n\n` +
        'Only the Dr FREIGHT OUTWARD / Cr FREIGHT PAYABLE pair is removed from each voucher — its number, date, customer, sales and GST lines stay exactly as they are. ' +
        'The freight stays on Fr. Outward Working and is posted when the transporter’s bill is booked there. Every voucher is archived first. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingFreight(true)
    try {
      const r = await window.api.repairs.fixOutwardFreight(ids)
      toast.success(`Freight taken off ${r.fixed} sale voucher${r.fixed === 1 ? '' : 's'} — ${formatINR(r.freight)} now waits for the transporter’s bill`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingFreight(false)
    }
  }

  const lfFindings: Row[] = useMemo(() => (loadedFr?.findings as Row[]) || [], [loadedFr])
  async function fixLoaded(): Promise<void> {
    const ids = lfFindings.map((x) => Number(x.line_id))
    if (!ids.length) return
    const ok = window.confirm(
      `Re-work ${ids.length} tanker freight line${ids.length === 1 ? '' : 's'} on the received qty (${formatINR(Number(loadedFr?.cut || 0))} less freight)?\n\n` +
        'Only lines not yet on a transporter bill are touched, so no voucher changes. Each line is logged first. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingLoaded(true)
    try {
      const r = await window.api.repairs.fixLoadedFreight(ids)
      toast.success(`${r.fixed} freight line${r.fixed === 1 ? '' : 's'} now on the received qty — ${formatINR(r.cut)} less freight`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingLoaded(false)
    }
  }

  const nfFindings: Row[] = useMemo(() => (nettedFr?.findings as Row[]) || [], [nettedFr])
  async function fixNetted(): Promise<void> {
    const ids = nfFindings.map((x) => Number(x.line_id))
    if (!ids.length) return
    const ok = window.confirm(
      `Split ${ids.length} old "freight less shortage" line${ids.length === 1 ? '' : 's'} into freight on the received qty and a separate oil-shortage line?

` +
        'Each pair adds up to exactly the old figure — no money moves. Only lines not yet on a transporter bill are touched, so no voucher changes. Each line is logged first.'
    )
    if (!ok) return
    setFixingNetted(true)
    try {
      const r = await window.api.repairs.fixNettedFreight(ids)
      toast.success(`${r.fixed} freight line${r.fixed === 1 ? '' : 's'} split into freight + shortage`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingNetted(false)
    }
  }

  const odFindings: Row[] = useMemo(() => (orphanDn?.findings as Row[]) || [], [orphanDn])
  async function fixOrphanDn(): Promise<void> {
    const ids = odFindings.map((x) => Number(x.note_id))
    if (!ids.length) return
    if (!window.confirm(`Link ${ids.length} debit note${ids.length === 1 ? '' : 's'} back to the shortage line of the same invoice and transporter? Nothing is posted; each is logged first.`)) return
    setFixingOrphanDn(true)
    try {
      const r = await window.api.repairs.fixOrphanShortageNotes(ids)
      toast.success(`Linked ${r.fixed} debit note${r.fixed === 1 ? '' : 's'} back`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingOrphanDn(false)
    }
  }
  const ssFindings: Row[] = useMemo(() => (saleShort?.findings as Row[]) || [], [saleShort])
  async function fixSaleShort(): Promise<void> {
    const ids = ssFindings.map((x) => Number(x.sale_id))
    if (!ids.length) return
    const ok = window.confirm(
      `Re-work the oil-shortage line on ${ids.length} FOR invoice${ids.length === 1 ? '' : 's'}?

` +
        'Each invoice gets ONE line: the shortage beyond 0.2% of the whole invoice, at the sale rate, as the unload books it today (its old line-by-line lines are replaced). A registered transporter’s is claimed on a debit note; an unregistered one’s only while its freight is unbilled. No voucher changes. Each is logged first.'
    )
    if (!ok) return
    setFixingSaleShort(true)
    try {
      const r = await window.api.repairs.fixSaleShortageLost(ids)
      toast.success(`Shortage line put right on ${r.fixed} invoice${r.fixed === 1 ? '' : 's'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingSaleShort(false)
    }
  }

  const srFindings: Row[] = useMemo(() => (shRep?.findings as Row[]) || [], [shRep])
  async function fixShRep(): Promise<void> {
    const ids = srFindings.map((x) => Number(x.line_id))
    if (!ids.length) return
    const ok = window.confirm(
      `Re-price ${ids.length} tanker shortage line${ids.length === 1 ? '' : 's'} at the invoice's adjusted rate?\n\n` +
        'Only lines not yet on a transporter bill or debit note are touched, so no voucher changes. Each line is logged first. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingShRep(true)
    try {
      const r = await window.api.repairs.fixShortageReprice(ids)
      toast.success(`${r.fixed} shortage line${r.fixed === 1 ? '' : 's'} now at the adjusted invoice rate`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingShRep(false)
    }
  }

  const btFindings: Row[] = useMemo(() => (bdThru?.findings as Row[]) || [], [bdThru])
  const btFixable = useMemo(() => btFindings.filter((x) => !x.review), [btFindings])
  async function fixBdThru(): Promise<void> {
    const ids = btFixable.map((x) => Number(x.entry_id))
    if (!ids.length) return
    const ok = window.confirm(
      `Re-post ${ids.length} BD repayment${ids.length === 1 ? '' : 's'} through the BD ledger?\n\n` +
        'Each payment becomes Bills Discounted Dr / Bank Cr for the whole debit (number and date kept). Penalty, commission and bank charges move to a journal of their own (Dr the charge, To Bills Discounted). Money paid over the balance stays on the BD ledger instead of REFUND DUE, and any refund already received is credited to the BD ledger too. Every voucher is logged first. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingBdThru(true)
    try {
      const r = await window.api.repairs.fixBdThrough(ids)
      toast.success(`${r.fixed} repayment${r.fixed === 1 ? '' : 's'} re-posted through the BD ledger · ${r.journals} charges journal${r.journals === 1 ? '' : 's'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingBdThru(false)
    }
  }

  const bsFindings: Row[] = useMemo(() => (bdSplit?.findings as Row[]) || [], [bdSplit])
  const bsFixable = useMemo(() => bsFindings.filter((x) => !x.review), [bsFindings])
  async function fixBdSplitNow(): Promise<void> {
    const ids = bsFixable.map((x) => Number(x.entry_id))
    if (!ids.length) return
    if (!window.confirm(`Split ${ids.length} BD repayment payment${ids.length === 1 ? '' : 's'} into a line per part?\n\nThe BD ledger debit becomes one line each for principal, interest, every charge and any excess — same ledger, same total, number and date kept. Every voucher is logged first.`)) return
    setFixingBdSplit(true)
    try {
      const r = await window.api.repairs.fixBdSplit(ids)
      toast.success(`${r.fixed} payment${r.fixed === 1 ? '' : 's'} split into parts`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingBdSplit(false)
    }
  }

  const exFindings: Row[] = useMemo(() => (exInt?.findings as Row[]) || [], [exInt])
  async function fixExIntNow(): Promise<void> {
    const ids = [...exPick]
    if (!ids.length) return
    if (
      !window.confirm(
        `Book the excess on ${ids.length} bill${ids.length === 1 ? '' : 's'} as interest the NBFC charged and refunded?\n\nFor each: a journal Interest on BD Dr / To the BD ledger on the repayment date, and a journal BD ledger Dr / To INTEREST INCOME on the refund date. The payment and the refund receipt stay as they are; the BD ledger nets to nil.`
      )
    )
      return
    setFixingExInt(true)
    try {
      const r = await window.api.repairs.fixExcessInt(ids)
      toast.success(`${r.fixed} bill${r.fixed === 1 ? '' : 's'}: excess booked as interest charged and refunded`)
      setExPick(new Set())
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingExInt(false)
    }
  }

  const shRedirects: Row[] = useMemo(() => (shadow?.redirects as Row[]) || [], [shadow])
  const shLines: Row[] = useMemo(() => (shadow?.lines as Row[]) || [], [shadow])
  const shGroups = useMemo(() => {
    const m = new Map<string, Row[]>()
    for (const l of shLines) m.set(String(l.tally_party), [...(m.get(String(l.tally_party)) || []), l])
    return [...m.entries()]
  }, [shLines])
  async function fixShadow(): Promise<void> {
    const moves = shLines.filter((l) => shadowTo[String(l.tally_party)]).map((l) => ({ line_id: Number(l.line_id), to_id: shadowTo[String(l.tally_party)] }))
    const skipped = shLines.length - moves.length
    const nameOf = new Map(((shadow?.candidates as Row[]) || []).map((c) => [Number(c.id), String(c.name)]))
    const ok = window.confirm(
      `Remove ${shRedirects.length} wrong redirect${shRedirects.length === 1 ? '' : 's'} and move ${moves.length} line${moves.length === 1 ? '' : 's'}?\n\n` +
        shGroups
          .filter(([p]) => shadowTo[p])
          .map(([p, ls]) => `• ${ls.length} × ${p} → ${nameOf.get(shadowTo[p]) || ''} (${formatINR(ls.reduce((t, l) => t + Number(l.amount), 0))})`)
          .join('\n') +
        (skipped ? `\n\n${skipped} line${skipped === 1 ? ' has' : 's have'} no ledger picked and stay where they are.` : '') +
        '\n\nOnly the party line changes ledger — the voucher, its number, date, bank and amount stay. The old state is logged. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingShadow(true)
    try {
      const r = await window.api.repairs.fixShadowedRedirects(moves)
      toast.success(`${r.moved} line${r.moved === 1 ? '' : 's'} moved (${formatINR(r.amount)}); ${r.redirects} redirect${r.redirects === 1 ? '' : 's'} removed`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingShadow(false)
    }
  }

  const lgLines: Row[] = useMemo(() => (legacy?.lines as Row[]) || [], [legacy])
  async function fixLegacy(): Promise<void> {
    const ok = window.confirm(
      `Move ${lgLines.length} line${lgLines.length === 1 ? '' : 's'} from ${String(legacy?.mix)} to ${String(legacy?.trad)}, send the supplier's future postings there too, and rename the two-dot ledger ${String(legacy?.rajkot)}?

` +
        'Only the ledger on each line changes — vouchers, numbers, dates and amounts stay. The Rajkot opening and the Rajkot payments stay on the Rajkot ledger. The old state is logged. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setFixingLegacy(true)
    try {
      const r = await window.api.repairs.fixLegacySplit()
      toast.success(`${r.moved} line${r.moved === 1 ? '' : 's'} moved to ${String(legacy?.trad)}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFixingLegacy(false)
    }
  }

  const wcFindings: Row[] = useMemo(() => (wrongCo?.findings as Row[]) || [], [wrongCo])
  async function moveWrongCo(): Promise<void> {
    const ids = wcFindings.map((x) => Number(x.entry_id))
    if (!ids.length) return
    const byCo = new Map<string, number>()
    for (const x of wcFindings) byCo.set(`${x.from_company} → ${x.to_company}`, (byCo.get(`${x.from_company} → ${x.to_company}`) || 0) + 1)
    const ok = window.confirm(
      `Move ${ids.length} voucher${ids.length === 1 ? '' : 's'} into the books they belong to?\n\n` +
        [...byCo].map(([k, n]) => `• ${n} from ${k}`).join('\n') +
        '\n\nOnly the company changes — each takes the next voucher number in its own company. Lines, amounts and dates stay exactly as they are, and the old state is logged. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setMovingCo(true)
    try {
      const r = await window.api.repairs.moveWrongCompany(ids)
      toast.success(`${r.moved} voucher${r.moved === 1 ? '' : 's'} moved — now ${r.codes.slice(0, 3).join(', ')}${r.codes.length > 3 ? '…' : ''}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setMovingCo(false)
    }
  }

  const pzFindings: Row[] = useMemo(() => (paisa?.findings as Row[]) || [], [paisa])
  async function balancePaisa(): Promise<void> {
    const ids = [...paisaPick]
    if (!ids.length) return
    const ok = window.confirm(
      `Balance ${ids.length} voucher${ids.length === 1 ? '' : 's'}?\n\nOnly each voucher's ROUND OFF A/C line moves, by the paisa it is out (one is added where there is none). The party, the sales or purchase account and the taxes stay exactly as they are. The old lines are logged. Take a database snapshot if you want a copy you can restore.`
    )
    if (!ok) return
    setBalancing(true)
    try {
      const r = await window.api.repairs.fixPaisa(ids)
      toast.success(`${Number(r.fixed) || 0} voucher${Number(r.fixed) === 1 ? '' : 's'} balanced`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBalancing(false)
    }
  }
  const stFindings: Row[] = useMemo(() => (splitTk?.findings as Row[]) || [], [splitTk])
  async function repriceSplit(): Promise<void> {
    const ids = [...splitPick]
    if (!ids.length) return
    const ok = window.confirm(
      `Re-price ${ids.length} purchase${ids.length === 1 ? '' : 's'} on their tanker's two bargains?\n\n` +
        stFindings
          .filter((x) => splitPick.has(Number(x.id)))
          .map((x) => `• ${x.invoice_no}: taxable ${formatINR(Number(x.taxable_before))} → ${formatINR(Number(x.taxable_after))}`)
          .join('\n') +
        '\n\nEach is saved exactly as opening it and pressing Save would: its payable and purchase voucher are re-posted and the change goes in its history. The old figures are logged. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setRepricing(true)
    try {
      const r = await window.api.repairs.fixSplitTanker(ids)
      toast.success(`${Number(r.changed) || 0} purchase${Number(r.changed) === 1 ? '' : 's'} re-priced`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRepricing(false)
    }
  }

  const lclRows: Row[] = useMemo(() => (lcl?.findings as Row[]) || [], [lcl])
  const lclSaved = (lcl?.settings as Row) || {}
  const lclDirty =
    String(lclForm.interest || '') !== String(lclSaved.interest || '') ||
    String(lclForm.charges || '') !== String(lclSaved.charges || '') ||
    Object.entries(lclForm.payables).some(([k, v]) => String(v || '') !== String((lclSaved.payables as Row)?.[k] || ''))
  async function saveLcl(): Promise<void> {
    setLclSaving(true)
    try {
      await window.api.repairs.saveLcLedgers(lclForm)
      toast.success('LC ledgers saved — every LC posting uses them from now on')
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setLclSaving(false)
    }
  }
  async function moveLcl(): Promise<void> {
    const ids = [...lclPick]
    if (!ids.length) return
    const vchs = new Set(lclRows.filter((x) => lclPick.has(Number(x.line_id))).map((x) => Number(x.entry_id))).size
    if (
      !window.confirm(
        `Move ${ids.length} line${ids.length === 1 ? '' : 's'} on ${vchs} LC voucher${vchs === 1 ? '' : 's'} to the ledgers chosen for LCs?\n\nOnly the ledger each line sits on changes — amounts, sides, dates and voucher numbers stay. Every move is logged. Take a database snapshot if you want a copy you can restore.`
      )
    )
      return
    setLclMoving(true)
    try {
      const r = await window.api.repairs.fixLcLedgers(ids)
      toast.success(`${r.moved} line${r.moved === 1 ? '' : 's'} moved on ${r.vouchers} LC voucher${r.vouchers === 1 ? '' : 's'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setLclMoving(false)
    }
  }

  const parkRows: Row[] = useMemo(() => (parking?.findings as Row[]) || [], [parking])
  async function removeParking(): Promise<void> {
    const keys = [...parkPick]
    if (!keys.length) return
    const picked = parkRows.filter((x) => parkPick.has(String(x.key)))
    const ok = window.confirm(
      `Remove Tally's copies for ${picked.length} payment${picked.length === 1 ? '' : 's'}?\n\n` +
        picked
          .map((x) => {
            const o = x.own as Row
            const pay = x.payment as Row
            const j = x.journal as Row
            const refs = (x.refunds as Row[]) || []
            return `• ${String(o.code)} stays (${formatINR(Number(o.amount))}). Removed: Tally Payment ${String(pay.vch_no)}${refs.map((r) => `, Receipt ${String(r.vch_no)}`).join('')}, Journal ${String(j.vch_no)}`
          })
          .join('\n') +
        '\n\nThe app\'s voucher stays and is remembered as Tally\'s, so the bank and journal checks will not offer these again. The removed lines are logged. Take a database snapshot first if you want a copy you can restore.'
    )
    if (!ok) return
    setRemovingPark(true)
    try {
      const r = await window.api.repairs.fixParkingCopies(keys)
      toast.success(`${Number(r.removed) || 0} Tally cop${Number(r.removed) === 1 ? 'y' : 'ies'} removed for ${Number(r.chains) || 0} payment${Number(r.chains) === 1 ? '' : 's'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRemovingPark(false)
    }
  }

  const payInRows: Row[] = useMemo(() => (payIns?.findings as Row[]) || [], [payIns])
  async function removePayIns(): Promise<void> {
    const keys = [...payInPick]
    if (!keys.length) return
    const ok = window.confirm(
      `Remove ${keys.length} payment-in voucher${keys.length === 1 ? '' : 's'}?\n\n` +
        payInRows
          .filter((x) => payInPick.has(String(x.key)))
          .map((x) => `• ${x.code} — ${String(x.kind).toUpperCase()} ${x.facility}, ${formatDate(String(x.date))}, ${formatINR(Number(x.amount))} from ${x.party}`)
          .join('\n') +
        '\n\nEach voucher, its lines and allocations go; the payment in stays on its bill or LC as a record, and the voucher number stays taken. The bank keeps the receipt booked from Tally. The removed lines are logged. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setRemovingPayIns(true)
    try {
      const r = await window.api.repairs.fixPaymentIns(keys)
      toast.success(`${Number(r.removed) || 0} payment-in voucher${Number(r.removed) === 1 ? '' : 's'} removed`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setRemovingPayIns(false)
    }
  }

  const purIntRows: Row[] = useMemo(() => (purInt?.findings as Row[]) || [], [purInt])
  async function foldInterest(): Promise<void> {
    const ids = [...purIntPick]
    if (!ids.length) return
    const sum = purIntRows.filter((x) => purIntPick.has(Number(x.entry_id))).reduce((t, x) => t + Number(x.interest || 0), 0)
    const ok = window.confirm(
      `Move the supplier's interest into the purchase account on ${ids.length} purchase voucher${ids.length === 1 ? '' : 's'} (${formatINR(sum)})?\n\n` +
        'Each voucher keeps its number, date and total: the INTEREST A/C line goes, and its amount is added to the purchase account line. The voucher as it was is logged first. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setPurIntBusy(true)
    try {
      const r = await window.api.repairs.fixPurchaseInterest(ids)
      toast.success(`Interest moved into the purchase account on ${Number(r.changed) || 0} voucher${Number(r.changed) === 1 ? '' : 's'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setPurIntBusy(false)
    }
  }

  const bdIntRows: Row[] = useMemo(() => (bdInt?.findings as Row[]) || [], [bdInt])
  async function repostBdInterest(): Promise<void> {
    const ids = [...bdIntPick]
    if (!ids.length) return
    const pct = Number(bdIntPct) || 0
    const sum = bdIntRows.filter((x) => bdIntPick.has(Number(x.id))).reduce((t, x) => t + Number(x.interest || 0), 0)
    const ok = window.confirm(
      `Re-post ${ids.length} BD repayment${ids.length === 1 ? '' : 's'} (${formatINR(sum)} interest)?\n\n` +
        `Each payment becomes Bills Discounted A/C To Bank for the whole debit, and a journal books the gross interest: Interest on Bill Discounting (paid + TDS) To the bill discounter (paid), To ${pct > 0 ? `${bdIntLedger} (${pct}%)` : 'no TDS'}.\n\n` +
        'The payment keeps its number, date and bank total. The repayment as it was is logged first. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setBdIntBusy(true)
    try {
      const r = await window.api.repairs.fixBdInterestJournals(ids, bdIntLedger, pct)
      if (r.failed.length) toast.error(`${r.failed.length} not re-posted: ${r.failed.map((f) => f.error).join('; ')}`)
      toast.success(`${r.changed} repayment${r.changed === 1 ? '' : 's'} re-posted with an interest journal`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBdIntBusy(false)
    }
  }

  const bdUndoRows: Row[] = useMemo(() => (bdUndo?.findings as Row[]) || [], [bdUndo])
  async function undoBdInterest(): Promise<void> {
    const ids = [...bdUndoPick]
    if (!ids.length) return
    const sum = bdUndoRows.filter((x) => bdUndoPick.has(Number(x.entry_id))).reduce((t, x) => t + Number(x.interest || 0), 0)
    const ok = window.confirm(
      `Put ${ids.length} BD repayment${ids.length === 1 ? '' : 's'} back as they were (${formatINR(sum)} interest)?\n\n` +
        'The interest goes back onto the payment as Interest on Bill Discounting, the interest journal and its TDS are removed, and the payment keeps its number, date and bank total. Each is logged first.'
    )
    if (!ok) return
    setBdUndoBusy(true)
    try {
      const r = await window.api.repairs.undoBdInterest(ids)
      if (r.failed.length) toast.error(`${r.failed.length} not undone: ${r.failed.map((f) => f.error).join('; ')}`)
      toast.success(`${r.changed} repayment${r.changed === 1 ? '' : 's'} put back as before`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBdUndoBusy(false)
    }
  }

  const staleRows: Row[] = useMemo(() => (staleTds?.findings as Row[]) || [], [staleTds])
  async function foldIn(): Promise<void> {
    const keys = [...foldPick]
    if (!keys.length) return
    const ok = window.confirm(
      `Fold ${keys.length} branch sub-ledger${keys.length === 1 ? '' : 's'} into the main part${keys.length === 1 ? 'y' : 'ies'}?\n\n` +
        folds
          .filter((x) => foldPick.has(String(x.key)))
          .map((x) => `• ${x.branch} → ${x.main}${x.gstin ? ` (GST ${x.gstin})` : ''}`)
          .join('\n') +
        '\n\nIts ledger is merged into the main party\'s, its purchases, sales and other records move to the main party (each bill keeping its GST No.), and its GST No. becomes a row on the main party. The before-state is logged. Take a database snapshot first if you want a copy you can restore.'
    )
    if (!ok) return
    setFolding(true)
    try {
      const r = await window.api.repairs.foldBranches(keys)
      if (r.folded.length) toast.success(`Folded in: ${r.folded.join(', ')}`)
      for (const x of r.skipped) toast.error(`${x.branch}: ${x.reason}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setFolding(false)
    }
  }

  async function reworkTds(): Promise<void> {
    const ids = [...tdsPick]
    if (!ids.length) return
    const ok = window.confirm(
      `Re-work the TDS on ${ids.length} purchase${ids.length === 1 ? '' : 's'}?\n\n` +
        staleRows
          .filter((x) => tdsPick.has(Number(x.id)))
          .map((x) => `• ${x.invoice_no} (${x.supplier}): TDS ${formatINR(Number(x.tds_before))} → ${formatINR(Number(x.tds_after))}`)
          .join('\n') +
        '\n\nOnly the TDS changes — taxable, GST, round off and rate stay as they are. The net and the supplier’s payable follow it, the purchase voucher is re-posted in place and the change goes in its history. The old figures are logged. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setReworking(true)
    try {
      const r = await window.api.repairs.fixStaleTds(ids)
      toast.success(`TDS re-worked on ${Number(r.changed) || 0} purchase${Number(r.changed) === 1 ? '' : 's'}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setReworking(false)
    }
  }

  const slFindings: Row[] = useMemo(() => (shared?.findings as Row[]) || [], [shared])
  const slFixable = useMemo(() => slFindings.filter((x) => !x.review), [slFindings])
  async function splitShared(): Promise<void> {
    const keys = slFixable.map((x) => String(x.key))
    if (!keys.length) return
    const ok = window.confirm(
      `Split ${keys.length} shared ledger${keys.length === 1 ? '' : 's'}?\n\n` +
        slFixable.map((x) => `• ${x.party}: ${x.entries} ${x.moving === 'customer' ? 'sale' : 'purchase'} voucher${Number(x.entries) === 1 ? '' : 's'} from ${x.ledger} → ${x.target}`).join('\n') +
        '\n\nOnly which ledger those lines sit in changes — amounts, dates and voucher numbers stay exactly as they are, and every moved line is logged. Receipts, payments and journals on the shared ledger stay where they are. Take a database snapshot if you want a copy you can restore.'
    )
    if (!ok) return
    setSplitting(true)
    try {
      const r = await window.api.repairs.fixSharedLedgers(keys)
      toast.success(`Split ${r.fixed} — ${r.lines} line${r.lines === 1 ? '' : 's'} moved to ${r.ledgers.join(', ')}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSplitting(false)
    }
  }

  async function moveGeneric(r: Row): Promise<void> {
    const cid = Number(r.company_id)
    const to = moveTo[cid]
    if (!to) return void toast.error('Pick the bank to move them to')
    const ok = window.confirm(
      `Move ${r.lines} BANK A/C posting${Number(r.lines) === 1 ? '' : 's'} (${r.vouchers} voucher${Number(r.vouchers) === 1 ? '' : 's'}) of ${r.company_name || 'this company'} to ${to}?\n\n` +
        'Only the bank line of each voucher changes — amounts, dates and voucher numbers stay the same. The bills are told their bank, and BANK A/C in this company then points to it. Every moved line is logged.'
    )
    if (!ok) return
    setMoving(cid)
    try {
      const res = await window.api.repairs.moveGenericBank(cid, to)
      toast.success(`Moved ${res.lines} posting${res.lines === 1 ? '' : 's'} to ${res.account}`)
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setMoving(null)
    }
  }

  if (loading && !dups) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Checking the books…
      </div>
    )
  }
  if (error) return <div className="py-10 text-sm text-red-600">{error}</div>

  const unconfirmed: Row[] = checks?.bd_route_unconfirmed || []
  const upfront: Row[] = checks?.bd_upfront_unposted || []
  const lcRes: Row[] = checks?.lc_residuals || []
  const removable = findings.filter((f) => (f.duplicates as Row[]).length)
  const review = findings.filter((f) => f.review)

  return (
    <div className="flex max-w-[1100px] flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-muted-foreground">
          What the accounting audit found in the books, across every company. TDS on sales, LC repayment charges, delivery freight on sale vouchers, BANK A/C postings and duplicate sales vouchers can be repaired from here; the rest need the bank's or the NBFC's own papers.
        </p>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Check again
        </Button>
      </div>

      <Section
        title="Payments sent to the wrong ledger by an old rename"
        count={shLines.length + (shLines.length ? 0 : shRedirects.length)}
        tone={shRedirects.length ? 'bad' : 'ok'}
        note={
          shRedirects.length
            ? `A ledger renamed away left a redirect from its old name, and another ledger was then renamed INTO that name — so everything posted to it still goes elsewhere. ${shRedirects
                .map((r) => `“${r.posts_as}” → “${r.use_name}” (renamed ${String(r.created_at || '').slice(0, 10)}${r.created_by ? ` by ${r.created_by}` : ''})`)
                .join('; ')}. Below, the Tally bank vouchers that landed there although Tally names another party — read from the uploaded bank books. Fixing moves each to the ledger picked and removes the redirect, so it cannot happen again.`
            : 'No rename redirect points a live ledger’s postings elsewhere.'
        }
      >
        {shRedirects.length > 0 && (
          <>
            {shGroups.map(([party, ls]) => {
              const total = ls.reduce((t, l) => t + Number(l.amount), 0)
              return (
                <div key={party} className="border-t">
                  <div className="flex flex-wrap items-center gap-3 bg-muted/30 px-4 py-2.5">
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-bold">
                        Tally names: {party}
                        <span className="ml-2 font-normal text-muted-foreground">
                          {ls.length} voucher{ls.length === 1 ? '' : 's'} · {formatINR(total)} · now on {String(ls[0].from_name)}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-muted-foreground">Suggested: {String(ls[0].to_name || '—')} — {String(ls[0].how)}</div>
                    </div>
                    <select
                      className="ml-auto h-9 max-w-[360px] rounded-md border bg-background px-2 text-[12.5px] font-semibold"
                      value={String(shadowTo[party] || '')}
                      onChange={(e) => setShadowTo((m) => ({ ...m, [party]: Number(e.target.value) || 0 }))}
                    >
                      <option value="">Leave these where they are</option>
                      {((shadow?.candidates as Row[]) || []).map((c) => (
                        <option key={String(c.id)} value={String(c.id)}>
                          {String(c.name)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <table className="w-full border-collapse">
                    <thead className="bg-muted/40">
                      <tr>
                        <th className={th}>Date</th>
                        <th className={th}>Voucher</th>
                        <th className={th}>Company</th>
                        <th className={cn(th, 'text-right')}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ls.map((l) => (
                        <tr key={String(l.line_id)} className="border-t">
                          <td className={cn(td, 'tabular-nums')}>{formatDate(String(l.date))}</td>
                          <td className={td}>
                            <span className="font-semibold">{String(l.vch_type)} {String(l.vch_no)}</span>
                          </td>
                          <td className={td}>{String(l.company)}</td>
                          <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(l.amount))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            })}
            <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
              <span className="text-[12.5px] text-muted-foreground">
                {shLines.length} line{shLines.length === 1 ? '' : 's'} · {formatINR(Number(shadow?.amount) || 0)}
              </span>
              <Button className="ml-auto gap-1.5" disabled={fixingShadow} onClick={() => void fixShadow()}>
                {fixingShadow && <Loader2 className="h-4 w-4 animate-spin" />}
                Move to the picked ledgers and remove the redirect
              </Button>
            </div>
          </>
        )}
      </Section>

      {(legacy?.ok || legacy?.reason) && (
        <Section
          title="Legacy’s bills on the Rajkot ledger"
          count={lgLines.length}
          tone={legacy?.ok ? 'bad' : 'warn'}
          note={
            legacy?.ok
              ? `${String(legacy.mix)} carries Tally’s opening for Legacy Rajkot (${formatINR(Number(legacy.opening) || 0)}) — it is the Rajkot ledger — yet a 22-Sep redirect sends every Legacy trading bill and LC settlement to it. Tally books those on ${String(legacy.trad)}. Fixing moves them there, points the supplier’s postings there, and renames the two-dot ledger ${String(legacy.rajkot)}. The Rajkot opening and Rajkot’s own payments stay.`
              : String(legacy?.reason || '')
          }
        >
          {legacy?.ok && (
            <>
              <table className="w-full border-collapse">
                <thead className="bg-muted/40">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>Voucher</th>
                    <th className={th}>Narration</th>
                    <th className={cn(th, 'text-right')}>Dr</th>
                    <th className={cn(th, 'text-right')}>Cr</th>
                  </tr>
                </thead>
                <tbody>
                  {lgLines.map((l) => (
                    <tr key={String(l.line_id)} className="border-t">
                      <td className={cn(td, 'tabular-nums')}>{formatDate(String(l.date))}</td>
                      <td className={td}>
                        <span className="font-semibold">{String(l.vch_type)} {String(l.vch_no)}</span>
                      </td>
                      <td className={cn(td, 'max-w-[420px] truncate text-muted-foreground')} title={String(l.narration)}>
                        {String(l.narration)}
                      </td>
                      <td className={cn(td, 'text-right tabular-nums')}>{Number(l.dr) ? formatINR(Number(l.dr)) : ''}</td>
                      <td className={cn(td, 'text-right tabular-nums')}>{Number(l.cr) ? formatINR(Number(l.cr)) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
                <span className="text-[12.5px] text-muted-foreground">
                  {lgLines.length} line{lgLines.length === 1 ? '' : 's'} · Dr {formatINR(Number(legacy.dr) || 0)} · Cr {formatINR(Number(legacy.cr) || 0)}
                </span>
                <Button className="ml-auto gap-1.5" disabled={fixingLegacy} onClick={() => void fixLegacy()}>
                  {fixingLegacy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Move to {String(legacy.trad)}
                </Button>
              </div>
            </>
          )}
        </Section>
      )}

      <Section
        title="TDS on sales invoices"
        count={tdsFindings.length}
        tone={tdsFindings.length ? 'warn' : 'ok'}
        note={
          tdsFindings.length
            ? 'Sales no longer carry TDS — the customer is debited the whole invoice and TDS is posted by hand when they deduct it. These invoices were saved before that and still hold it. Clearing takes the TDS RECEIVABLE line out of each voucher and adds it to the customer’s debit; nothing else in the voucher changes.'
            : 'No sales invoice carries TDS — every sale debits the customer the whole invoice.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Company</th>
              <th className={th}>Invoice</th>
              <th className={th}>Date</th>
              <th className={th}>Party</th>
              <th className={cn(th, 'text-right')}>TDS on voucher</th>
              <th className={cn(th, 'text-right')}>TDS on lines</th>
              <th className={th}>Voucher</th>
            </tr>
          </thead>
          <tbody>
            {tdsFindings.map((x) => (
              <tr key={`${x.company_id}-${x.invoice_key}`} className={cn('border-t', x.review && 'bg-amber-50/60')}>
                <td className={td}>{x.company_name || `Company ${x.company_id}`}</td>
                <td className={cn(td, 'font-semibold')}>
                  {x.invoice_no}
                  {x.review && <div className="whitespace-normal text-[11px] font-medium text-amber-800">Needs review — {x.review}</div>}
                </td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(x.sale_date)}</td>
                <td className={cn(td, 'max-w-[220px] truncate')} title={x.party}>
                  {x.party || '—'}
                </td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.voucher_tds) ? formatINR(x.voucher_tds) : '—'}</td>
                <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{Number(x.lines_tds) ? formatINR(x.lines_tds) : '—'}</td>
                <td className={cn(td, 'tabular-nums text-muted-foreground')}>{x.entry_id ? `#${x.entry_id}` : 'not posted'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {tdsClearable.length} invoice{tdsClearable.length === 1 ? '' : 's'} can be cleared
            {Number(saleTds?.needs_review) ? ` · ${saleTds?.needs_review} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!tdsClearable.length || clearing} onClick={() => void clearTds()}>
            {clearing && <Loader2 className="h-4 w-4 animate-spin" />}
            Clear TDS from {tdsClearable.length} invoice{tdsClearable.length === 1 ? '' : 's'} · {formatINR(Number(saleTds?.voucher_tds) || 0)}
          </Button>
        </div>
      </Section>

      <Section
        title="LC repayment charges posted through the payable"
        count={lcFindings.length}
        tone={lcFindings.length ? 'warn' : 'ok'}
        note={
          lcFindings.length
            ? 'These repayments put the bank’s charges through LC PAYABLE in a second voucher, so the payable shows the charges as owed on the LC and then repaid. Re-posting makes each one a single payment: Dr LC PAYABLE (the principal) + Dr BANK CHARGES / Cr BANK (the whole debit). Balances do not change.'
            : 'Every LC repayment posts as one payment — the principal off the payable and the charges straight to expense.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Company</th>
              <th className={th}>LC</th>
              <th className={th}>Repaid</th>
              <th className={cn(th, 'text-right')}>Debited</th>
              <th className={cn(th, 'text-right')}>Charges</th>
              <th className={cn(th, 'text-right')}>Principal</th>
              <th className={th}>Vouchers</th>
            </tr>
          </thead>
          <tbody>
            {lcFindings.map((x) => (
              <tr key={String(x.repayment_id)} className={cn('border-t', x.review && 'bg-amber-50/60')}>
                <td className={td}>{x.company_name || `Company ${x.company_id}`}</td>
                <td className={cn(td, 'font-semibold')}>
                  {x.lc_no}
                  {x.review && <div className="whitespace-normal text-[11px] font-medium text-amber-800">Needs review — {x.review}</div>}
                </td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(x.repay_date)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(x.total)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(x.charges)}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Number(x.total) - Number(x.charges))}</td>
                <td className={cn(td, 'tabular-nums text-muted-foreground')}>
                  #{x.payment_entry_id} + #{x.fee_entry_id}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {lcFixable.length} repayment{lcFixable.length === 1 ? '' : 's'} can be re-posted
            {lcFindings.length - lcFixable.length ? ` · ${lcFindings.length - lcFixable.length} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!lcFixable.length || fixingLc} onClick={() => void fixLc()}>
            {fixingLc && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-post {lcFixable.length} repayment{lcFixable.length === 1 ? '' : 's'} as one voucher
          </Button>
        </div>
      </Section>

      <Section
        title="Delivery freight posted with the sale"
        count={frFindings.length}
        tone={frFindings.length ? 'warn' : 'ok'}
        note={
          frFindings.length
            ? 'These sale vouchers still carry Dr FREIGHT OUTWARD / Cr FREIGHT PAYABLE from before delivery freight waited for the transporter’s bill. Taking it off leaves the freight on Fr. Outward Working until the bill is booked, which then posts it — the same way every new invoice now works. Customer, sales and GST figures do not change.'
            : 'No sale voucher carries delivery freight — it waits on Fr. Outward Working until the transporter’s bill is booked.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Company</th>
              <th className={th}>Invoice</th>
              <th className={th}>Date</th>
              <th className={th}>Customer</th>
              <th className={th}>Transporter</th>
              <th className={cn(th, 'text-right')}>Freight</th>
            </tr>
          </thead>
          <tbody>
            {frFindings.map((x) => (
              <tr key={String(x.entry_id)} className={cn('border-t', x.review && 'bg-amber-50/60')}>
                <td className={td}>{x.company_name || `Company ${x.company_id}`}</td>
                <td className={cn(td, 'font-semibold')}>
                  {x.invoice_no}
                  {x.review && <div className="whitespace-normal text-[11px] font-medium text-amber-800">Needs review — {x.review}</div>}
                </td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(x.sale_date)}</td>
                <td className={td}>{x.customer}</td>
                <td className={td}>{x.transporter}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(x.freight)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {frFixable.length} voucher{frFixable.length === 1 ? '' : 's'} can be cleared
            {frFindings.length - frFixable.length ? ` · ${frFindings.length - frFixable.length} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!frFixable.length || fixingFreight} onClick={() => void fixFreight()}>
            {fixingFreight && <Loader2 className="h-4 w-4 animate-spin" />}
            Take freight off {frFixable.length} sale voucher{frFixable.length === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="Tanker freight charged on the loaded qty"
        count={lfFindings.length}
        tone={lfFindings.length ? 'warn' : 'ok'}
        note={
          lfFindings.length
            ? 'Freight is earned on the qty received, but these tankers were emptied by an older version that charged it on the qty loaded. None is on a transporter bill yet. The fix re-works each on the received qty (received × rate) — any shortage stays as it is.'
            : 'Every open tanker freight line is on the received qty.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Invoice</th>
              <th className={th}>Tanker</th>
              <th className={th}>Transporter</th>
              <th className={cn(th, 'text-right')}>Loaded</th>
              <th className={cn(th, 'text-right')}>Received</th>
              <th className={cn(th, 'text-right')}>Rate</th>
              <th className={cn(th, 'text-right')}>Freight now</th>
              <th className={cn(th, 'text-right')}>On received</th>
            </tr>
          </thead>
          <tbody>
            {lfFindings.map((x) => (
              <tr key={String(x.line_id)} className="border-t">
                <td className={cn(td, 'font-semibold')}>{x.invoice_no}</td>
                <td className={td}>{x.tanker_no}</td>
                <td className={td}>{x.transporter}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.loaded).toFixed(3)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.received).toFixed(3)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(x.rate)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(x.amount)}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(x.new_amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {lfFindings.length} line{lfFindings.length === 1 ? '' : 's'} · {formatINR(Number(loadedFr?.cut || 0))} less freight
          </span>
          <Button className="ml-auto gap-1.5" disabled={!lfFindings.length || fixingLoaded} onClick={() => void fixLoaded()}>
            {fixingLoaded && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-work {lfFindings.length} on received qty
          </Button>
        </div>
      </Section>

      <Section
        title="Old 'freight less shortage' lines"
        count={nfFindings.length}
        tone={nfFindings.length ? 'warn' : 'ok'}
        note={
          nfFindings.length
            ? 'An older build booked a tanker’s freight and its oil shortage as one netted line, so the freight working reads the wrong qty (GT/5691: ₹1,34,646.47 ÷ ₹3,500 = 38.470 MT, received 39.250). Split each into freight on the received qty and its own shortage line — the two add up to the same figure. None is on a bill yet.'
            : 'No open freight line nets its shortage in.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Invoice</th>
              <th className={th}>Tanker</th>
              <th className={th}>Transporter</th>
              <th className={cn(th, 'text-right')}>Received</th>
              <th className={cn(th, 'text-right')}>Rate</th>
              <th className={cn(th, 'text-right')}>Netted now</th>
              <th className={cn(th, 'text-right')}>Freight</th>
              <th className={cn(th, 'text-right')}>Shortage</th>
            </tr>
          </thead>
          <tbody>
            {nfFindings.map((x) => (
              <tr key={String(x.line_id)} className="border-t">
                <td className={cn(td, 'font-semibold')}>{String(x.invoice_no)}</td>
                <td className={td}>{String(x.tanker_no)}</td>
                <td className={td}>{String(x.transporter)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.received).toFixed(3)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.rate))}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.amount))}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Number(x.freight))}</td>
                <td className={cn(td, 'text-right tabular-nums text-red-700')}>
                  {Number(x.shortage) < 0 ? `−${formatINR(-Number(x.shortage))} · ${Number(x.short_qty).toFixed(3)} MT` : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">{nfFindings.length} line{nfFindings.length === 1 ? '' : 's'}</span>
          <Button className="ml-auto gap-1.5" disabled={!nfFindings.length || fixingNetted} onClick={() => void fixNetted()}>
            {fixingNetted && <Loader2 className="h-4 w-4 animate-spin" />}
            Split {nfFindings.length} line{nfFindings.length === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="Sale shortage lines to put right (freight outward)"
        count={ssFindings.length}
        tone={ssFindings.length ? 'warn' : 'ok'}
        note={
          ssFindings.length
            ? 'The allowance (0.2%) is the whole invoice’s: one lorry, one tolerance, a line over-received netting a line under. Invoices whose oil-shortage line is missing (a freight re-post cleared it) or was worked out line by line (KRFL/575 read 8.702 MT short) are re-worked as the unload books them now. One already on a debit note, bill or write-off is left alone.'
            : 'Every FOR delivery’s shortage line agrees with its whole-invoice allowance.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Invoice</th>
              <th className={th}>Transporter</th>
              <th className={cn(th, 'text-right')}>Dispatched</th>
              <th className={cn(th, 'text-right')}>Received</th>
              <th className={cn(th, 'text-right')}>Allowed %</th>
              <th className={cn(th, 'text-right')}>Deductible</th>
              <th className={cn(th, 'text-right')}>Now</th>
              <th className={cn(th, 'text-right')}>Shortage line</th>
            </tr>
          </thead>
          <tbody>
            {ssFindings.map((x) => (
              <tr key={String(x.sale_id)} className="border-t">
                <td className={cn(td, 'font-semibold')}>
                  {String(x.invoice_no)}
                  {!!x.swapped && (
                    <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900" title="Two lines of the same product had each other's received qty — put back on their own lines">
                      lines crossed
                    </span>
                  )}
                </td>
                <td className={td}>{String(x.transporter || '')}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.qty).toFixed(3)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.received).toFixed(3)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.pct)}%</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.excess).toFixed(3)}</td>
                <td className={cn(td, 'text-right tabular-nums text-muted-foreground')}>{Number(x.current) > 0 ? `−${formatINR(Number(x.current))}` : 'none'}</td>
                <td className={cn(td, 'text-right tabular-nums text-red-700')}>{Number(x.charge) > 0 ? `−${formatINR(Number(x.charge))}` : 'none'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">{ssFindings.length} invoice{ssFindings.length === 1 ? '' : 's'}</span>
          <Button className="ml-auto gap-1.5" disabled={!ssFindings.length || fixingSaleShort} onClick={() => void fixSaleShort()}>
            {fixingSaleShort && <Loader2 className="h-4 w-4 animate-spin" />}
            Put right {ssFindings.length}
          </Button>
        </div>
      </Section>

      <Section
        title="Shortage debit notes cut off from their line"
        count={odFindings.length}
        tone={odFindings.length ? 'warn' : 'ok'}
        note={
          odFindings.length
            ? 'Re-saving an invoice re-wrote its transporter lines and lost the link to the debit note already raised, so Fr. Outward / Inward asked for the shortage again. Linking puts the note back on the line — nothing is posted.'
            : 'Every shortage debit note is on its line.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Debit note</th>
              <th className={th}>Invoice</th>
              <th className={th}>Transporter</th>
              <th className={cn(th, 'text-right')}>Note</th>
              <th className={cn(th, 'text-right')}>Shortage line</th>
            </tr>
          </thead>
          <tbody>
            {odFindings.map((x) => (
              <tr key={String(x.note_id)} className="border-t">
                <td className={cn(td, 'font-semibold')}>{String(x.note_no)} · {formatDate(String(x.note_date || ''))}</td>
                <td className={td}>{String(x.invoice_no || x.against_ref || '')}</td>
                <td className={td}>{String(x.transporter || '')}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.base_amount))} + GST = {formatINR(Number(x.total_amount))}</td>
                <td className={cn(td, 'text-right tabular-nums text-red-700')}>−{formatINR(Math.abs(Number(x.line_amount)))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">{odFindings.length} note{odFindings.length === 1 ? '' : 's'}</span>
          <Button className="ml-auto gap-1.5" disabled={!odFindings.length || fixingOrphanDn} onClick={() => void fixOrphanDn()}>
            {fixingOrphanDn && <Loader2 className="h-4 w-4 animate-spin" />}
            Link {odFindings.length} back
          </Button>
        </div>
      </Section>

      <Section
        title="Tanker shortage not at the adjusted invoice rate"
        count={srFindings.length}
        tone={srFindings.length ? 'warn' : 'ok'}
        note={
          srFindings.length
            ? 'A tanker shortage is charged on the qty beyond tolerance at the invoice’s adjusted rate. These open lines were charged at the bargain rate, or their note gives the whole shortage instead of the part beyond tolerance. None is on a bill or debit note yet.'
            : 'Every open tanker shortage is at its invoice’s adjusted rate.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Invoice</th>
              <th className={th}>Tanker</th>
              <th className={th}>Transporter</th>
              <th className={cn(th, 'text-right')}>Beyond tolerance</th>
              <th className={cn(th, 'text-right')}>Adjusted rate</th>
              <th className={cn(th, 'text-right')}>Shortage now</th>
              <th className={cn(th, 'text-right')}>Re-priced</th>
            </tr>
          </thead>
          <tbody>
            {srFindings.map((x) => (
              <tr key={String(x.line_id)} className="border-t">
                <td className={cn(td, 'font-semibold')}>{x.invoice_no}</td>
                <td className={td}>{x.tanker_no}</td>
                <td className={td}>{x.transporter}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.excess).toFixed(3)} MT · {String(x.pct)}%</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(x.rate)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Math.abs(Number(x.amount)))}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Math.abs(Number(x.new_amount)))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">{srFindings.length} line{srFindings.length === 1 ? '' : 's'}</span>
          <Button className="ml-auto gap-1.5" disabled={!srFindings.length || fixingShRep} onClick={() => void fixShRep()}>
            {fixingShRep && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-price {srFindings.length} shortage line{srFindings.length === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="BD repayments not through the BD ledger"
        count={btFindings.length}
        tone={btFindings.length ? 'warn' : 'ok'}
        note={
          btFindings.length
            ? 'These BD repayment payments still debit penalty, commission, charges or REFUND DUE themselves. Re-posting makes the payment the BD ledger’s for the whole debit, with the charges on a journal of their own — like the interest journal — and leaves any excess on the BD ledger until the NBFC refunds it.'
            : 'Every BD repayment goes through its BD ledger.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Date</th>
              <th className={th}>Payment</th>
              <th className={th}>Bills</th>
              <th className={th}>Moves to a journal</th>
              <th className={cn(th, 'text-right')}>Refund due → BD ledger</th>
              <th className={cn(th, 'text-right')}>BD ledger Dr now → after</th>
            </tr>
          </thead>
          <tbody>
            {btFindings.map((x) => (
              <tr key={String(x.entry_id)} className={cn('border-t', x.review && 'bg-amber-50/60')}>
                <td className={cn(td, 'tabular-nums')}>{formatDate(String(x.date))}</td>
                <td className={cn(td, 'font-semibold')}>
                  {String(x.code || x.entry_id)}
                  {x.review && <div className="whitespace-normal text-[11px] font-medium text-amber-800">Needs review — {String(x.review)}</div>}
                </td>
                <td className={td}>{String(x.bills)}</td>
                <td className={cn(td, 'whitespace-normal')}>
                  {((x.costs as Row[]) || []).map((k) => `${String(k.account)} ${formatINR(Number(k.amount))}`).join(' · ') || '—'}
                </td>
                <td className={cn(td, 'text-right tabular-nums')}>{Number(x.refund_due) > 0 ? formatINR(Number(x.refund_due)) : '—'}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>
                  {formatINR(Number(x.bd_dr))} → {formatINR(Number(x.total))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {btFixable.length} payment{btFixable.length === 1 ? '' : 's'} can be re-posted
            {btFindings.length - btFixable.length ? ` · ${btFindings.length - btFixable.length} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!btFixable.length || fixingBdThru} onClick={() => void fixBdThru()}>
            {fixingBdThru && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-post {btFixable.length} through the BD ledger
          </Button>
        </div>
      </Section>

      <Section
        title="BD repayment payments on one line"
        count={bsFindings.length}
        tone={bsFindings.length ? 'warn' : 'ok'}
        note={
          bsFindings.length
            ? 'These BD repayment payments debit the BD ledger on one line. Splitting shows each part on its own line — principal, interest, each charge, any excess — like the bank’s advice. Same ledger, same total.'
            : 'Every BD repayment payment shows its parts.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Date</th>
              <th className={th}>Payment</th>
              <th className={th}>Bills</th>
              <th className={th}>Parts</th>
              <th className={cn(th, 'text-right')}>Total</th>
            </tr>
          </thead>
          <tbody>
            {bsFindings.map((x) => (
              <tr key={String(x.entry_id)} className={cn('border-t', x.review && 'bg-amber-50/60')}>
                <td className={cn(td, 'tabular-nums')}>{formatDate(String(x.date))}</td>
                <td className={cn(td, 'font-semibold')}>
                  {String(x.code || x.entry_id)}
                  {x.review && <div className="whitespace-normal text-[11px] font-medium text-amber-800">Needs review — {String(x.review)}</div>}
                </td>
                <td className={td}>{String(x.bills)}</td>
                <td className={cn(td, 'whitespace-normal')}>{((x.parts as Row[]) || []).map((p) => `${String(p.note)} ${formatINR(Number(p.amount))}`).join(' · ')}</td>
                <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Number(x.total))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {bsFixable.length} payment{bsFixable.length === 1 ? '' : 's'} can be split
            {bsFindings.length - bsFixable.length ? ` · ${bsFindings.length - bsFixable.length} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!bsFixable.length || fixingBdSplit} onClick={() => void fixBdSplitNow()}>
            {fixingBdSplit && <Loader2 className="h-4 w-4 animate-spin" />}
            Split {bsFixable.length} into parts
          </Button>
        </div>
      </Section>

      <Section
        title="BD excess refunded — book as interest?"
        count={exFindings.length}
        tone={exFindings.length ? 'warn' : 'ok'}
        note={
          exFindings.length
            ? 'These BD repayments took more than the balance and the NBFC refunds it. Tick the ones where the excess was really interest the NBFC charged: it is booked as interest paid (Interest on BD Dr / To BD) and its refund as income (BD Dr / To INTEREST INCOME). Leave a plain overpayment unticked.'
            : 'No BD excess left to classify.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th} />
              <th className={th}>Bill</th>
              <th className={th}>Payment</th>
              <th className={th}>Repaid on</th>
              <th className={th}>Refund on</th>
              <th className={cn(th, 'text-right')}>Excess</th>
              <th className={cn(th, 'text-right')}>Refunded so far</th>
            </tr>
          </thead>
          <tbody>
            {exFindings.map((x) => {
              const id = Number(x.repayment_id)
              return (
                <tr key={id} className="border-t">
                  <td className={td}>
                    <input
                      type="checkbox"
                      checked={exPick.has(id)}
                      onChange={() =>
                        setExPick((p) => {
                          const q = new Set(p)
                          if (q.has(id)) q.delete(id)
                          else q.add(id)
                          return q
                        })
                      }
                    />
                  </td>
                  <td className={cn(td, 'font-semibold')}>{String(x.bd_no)}</td>
                  <td className={td}>{String(x.code)}</td>
                  <td className={cn(td, 'tabular-nums')}>{formatDate(String(x.date))}</td>
                  <td className={cn(td, 'tabular-nums')}>{formatDate(String(x.refund_date))}</td>
                  <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Number(x.amount))}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.refunded))}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">{exPick.size} ticked</span>
          <Button className="ml-auto gap-1.5" disabled={!exPick.size || fixingExInt} onClick={() => void fixExIntNow()}>
            {fixingExInt && <Loader2 className="h-4 w-4 animate-spin" />}
            Book {exPick.size} as interest + income
          </Button>
        </div>
      </Section>

      <Section
        title="Vouchers in the other company’s books"
        count={wcFindings.length}
        tone={wcFindings.length ? 'warn' : 'ok'}
        note={
          wcFindings.length
            ? 'A purchase used to post its voucher into whichever company was open, not the company the purchase belongs to. An inter-company purchase is raised from the seller’s books, so KR FOODS’ purchases from KR FINMARK were filed in KR FINMARK — leaving KR FOODS’ ledger for KR FINMARK empty. New purchases now post to their own company; move these to theirs.'
            : 'Every purchase and sale voucher is in the books of the company its document belongs to.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Voucher</th>
              <th className={th}>Date</th>
              <th className={th}>Bill / invoice</th>
              <th className={th}>Party</th>
              <th className={cn(th, 'text-right')}>Amount</th>
              <th className={th}>Now in</th>
              <th className={th}>Belongs to</th>
            </tr>
          </thead>
          <tbody>
            {wcFindings.map((x) => (
              <tr key={String(x.entry_id)} className="border-t">
                <td className={cn(td, 'font-semibold tabular-nums')}>
                  {String(x.code || x.vch_type)}
                  <div className="text-[11px] font-normal text-muted-foreground">{String(x.vch_type)}</div>
                </td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(String(x.date))}</td>
                <td className={td}>
                  {String(x.doc_no || x.vch_no)}
                  <div className="text-[11px] text-muted-foreground">{x.doc === 'sale' ? 'sale' : 'purchase'}</div>
                </td>
                <td className={td}>{String(x.party)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.amount) || 0)}</td>
                <td className={cn(td, 'text-[12px] text-amber-700')}>{String(x.from_company)}</td>
                <td className={cn(td, 'text-[12px] font-semibold')}>{String(x.to_company)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {wcFindings.length} voucher{wcFindings.length === 1 ? '' : 's'} · {formatINR(Number(wrongCo?.amount) || 0)}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!wcFindings.length || movingCo} onClick={() => void moveWrongCo()}>
            {movingCo && <Loader2 className="h-4 w-4 animate-spin" />}
            Move {wcFindings.length} voucher{wcFindings.length === 1 ? '' : 's'} to their own company
          </Button>
        </div>
      </Section>

      <Section
        title="Vouchers a paisa out of balance"
        count={pzFindings.length}
        tone={pzFindings.length ? 'warn' : 'ok'}
        note={
          pzFindings.length
            ? 'Dr and Cr on these vouchers differ — on a sale, by the paisa the CGST/SGST split rounded away. Balancing moves only the ROUND OFF A/C line by that paisa; new and re-saved sales already balance this way. Anything more than five paise is not rounding and is left for review.'
            : 'Every voucher’s Dr equals its Cr.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')} />
              <th className={th}>Date</th>
              <th className={th}>Voucher</th>
              <th className={th}>Company</th>
              <th className={cn(th, 'text-right')}>Dr</th>
              <th className={cn(th, 'text-right')}>Cr</th>
              <th className={cn(th, 'text-right')}>Out by</th>
            </tr>
          </thead>
          <tbody>
            {pzFindings.map((x) => {
              const id = Number(x.entry_id)
              return (
                <tr key={id} className="border-t">
                  <td className={td}>
                    {!x.review && (
                      <input
                        type="checkbox"
                        checked={paisaPick.has(id)}
                        onChange={(e) =>
                          setPaisaPick((s) => {
                            const next = new Set(s)
                            if (e.target.checked) next.add(id)
                            else next.delete(id)
                            return next
                          })
                        }
                      />
                    )}
                  </td>
                  <td className={cn(td, 'tabular-nums')}>{formatDate(String(x.date))}</td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.vch_no || '—')}</span>
                    <div className="text-[11px] text-muted-foreground">{String(x.type)}</div>
                  </td>
                  <td className={td}>{String(x.company)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.dr))}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.cr))}</td>
                  <td className={cn(td, 'text-right tabular-nums font-semibold')}>
                    {formatINR(Math.abs(Number(x.diff)))}
                    {x.review && <div className="text-[11.5px] font-semibold text-amber-700">{String(x.review)}</div>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {paisaPick.size} of {pzFindings.filter((x) => !x.review).length} ticked
          </span>
          <Button className="ml-auto gap-1.5" disabled={!paisaPick.size || balancing} onClick={() => void balancePaisa()}>
            {balancing && <Loader2 className="h-4 w-4 animate-spin" />}
            Balance {paisaPick.size} voucher{paisaPick.size === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="Purchases billed at one rate on a split tanker"
        count={stFindings.length}
        tone={stFindings.length ? 'warn' : 'ok'}
        note={
          stFindings.length
            ? 'Each of these tankers is split across two bargains — part on its own, the rest on a second one at a different rate — but its purchase was saved before the split and still bills the whole tanker at the first rate. Re-pricing does exactly what opening the purchase and pressing Save does: each part at its own bargain’s rate, then GST, TDS and the round off on the invoice’s own terms.'
            : 'Every purchase on a split tanker is billed at each bargain’s own rate.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')} />
              <th className={th}>Purchase</th>
              <th className={th}>Supplier</th>
              <th className={th}>Tanker split</th>
              <th className={cn(th, 'text-right')}>Taxable now → after</th>
              <th className={cn(th, 'text-right')}>Net now → after</th>
            </tr>
          </thead>
          <tbody>
            {stFindings.map((x) => {
              const id = Number(x.id)
              return (
                <tr key={id} className="border-t">
                  <td className={td}>
                    {!x.review && (
                      <input
                        type="checkbox"
                        checked={splitPick.has(id)}
                        onChange={(e) =>
                          setSplitPick((s) => {
                            const next = new Set(s)
                            if (e.target.checked) next.add(id)
                            else next.delete(id)
                            return next
                          })
                        }
                      />
                    )}
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.invoice_no)}</span>
                    <div className="text-[11px] text-muted-foreground">
                      {formatDate(String(x.order_date))} · {String(x.company)}
                    </div>
                  </td>
                  <td className={td}>{String(x.supplier)}</td>
                  <td className={cn(td, 'text-[12px] tabular-nums')}>
                    {((x.lines as Row[]) || []).map((l, i) => (
                      <div key={i}>
                        {Number(l.qty)} MT @ {formatINR(Number(l.rate))}
                      </div>
                    ))}
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    <span className="text-muted-foreground">{formatINR(Number(x.taxable_before))}</span>
                    <div className="font-semibold">{formatINR(Number(x.taxable_after))}</div>
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    <span className="text-muted-foreground">{formatINR(Number(x.net_before))}</span>
                    <div className="font-semibold">{formatINR(Number(x.net_after))}</div>
                    {x.review && <div className="mt-1 text-[11.5px] font-semibold text-amber-700">{String(x.review)}</div>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {splitPick.size} of {stFindings.filter((x) => !x.review).length} ticked
          </span>
          <Button className="ml-auto gap-1.5" disabled={!splitPick.size || repricing} onClick={() => void repriceSplit()}>
            {repricing && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-price {splitPick.size} purchase{splitPick.size === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Card className="overflow-hidden p-0">
        <div className="flex items-start gap-3 border-b px-4 py-3">
          {lclRows.length || lclDirty || !lclSaved.interest ? (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[14px] font-bold">
              LC vouchers on Tally&rsquo;s ledgers
              <span className={cn('rounded px-1.5 py-0.5 text-[11px] tabular-nums', lclRows.length ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700')}>
                {lclRows.length}
              </span>
            </div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-muted-foreground">
              Tally keeps LCs on its own ledgers — INTEREST (LC), LC CHARGES, LC WITH HDFC BANK LTD — where the app posted to INTEREST A/C, BANK CHARGES A/C and LC PAYABLE. Pick the ledgers once (step 1); every LC posting uses them from then on. Then move the LC vouchers already posted (step 2) — including a supplier&rsquo;s payment an LC put on their customer ledger.
            </p>
          </div>
        </div>
        <div className="grid gap-3 border-b bg-[#FBFCFA] px-4 py-3">
          <div className="text-[11px] font-extrabold uppercase tracking-[.1em] text-[#0B6B45]">Step 1 · The ledgers LCs post to</div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="grid gap-1">
              <span className="text-[11px] font-bold text-muted-foreground">LC interest</span>
              <div className="flex"><ChargeLedgerPicker value={lclForm.interest} onPick={(v) => setLclForm((f) => ({ ...f, interest: v }))} /></div>
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] font-bold text-muted-foreground">LC charges and commission</span>
              <div className="flex"><ChargeLedgerPicker value={lclForm.charges} onPick={(v) => setLclForm((f) => ({ ...f, charges: v }))} /></div>
            </label>
            {Object.keys(lclForm.payables).map((k) => (
              <label key={k} className="grid gap-1">
                <span className="text-[11px] font-bold text-muted-foreground">LC liability — instead of {k}</span>
                <div className="flex">
                  <ChargeLedgerPicker value={lclForm.payables[k] || ''} onPick={(v) => setLclForm((f) => ({ ...f, payables: { ...f.payables, [k]: v } }))} />
                </div>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[12px] text-muted-foreground">
              {lclDirty ? 'Not saved yet — the list below follows what is saved.' : lclSaved.interest || lclSaved.charges ? 'Saved — LC postings use these.' : 'Nothing chosen yet — LCs post to the app’s own ledgers.'}
            </span>
            <Button className="ml-auto gap-1.5" disabled={!lclDirty || lclSaving} onClick={() => void saveLcl()}>
              {lclSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save LC ledgers
            </Button>
          </div>
        </div>
        {lclRows.length > 0 && (
          <>
            <div className="px-4 pt-3 text-[11px] font-extrabold uppercase tracking-[.1em] text-[#0B6B45]">Step 2 · Lines to move</div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead className="bg-muted/40">
                  <tr>
                    <th className={cn(th, 'w-8')}>
                      <input
                        type="checkbox"
                        aria-label="Tick all"
                        checked={lclPick.size === lclRows.length}
                        onChange={(e) => setLclPick(e.target.checked ? new Set(lclRows.map((x) => Number(x.line_id))) : new Set())}
                      />
                    </th>
                    <th className={th}>Voucher</th>
                    <th className={th}>LC</th>
                    <th className={cn(th, 'text-right')}>Amount</th>
                    <th className={th}>From</th>
                    <th className={th}>To</th>
                  </tr>
                </thead>
                <tbody>
                  {lclRows.map((x) => {
                    const id = Number(x.line_id)
                    return (
                      <tr key={id} className="border-t">
                        <td className={td}>
                          <input
                            type="checkbox"
                            checked={lclPick.has(id)}
                            onChange={(e) =>
                              setLclPick((s0) => {
                                const next = new Set(s0)
                                if (e.target.checked) next.add(id)
                                else next.delete(id)
                                return next
                              })
                            }
                          />
                        </td>
                        <td className={td}>
                          <span className="font-semibold">{String(x.code || '—')}</span>
                          <div className="text-[11px] text-muted-foreground">
                            {formatDate(String(x.date))} · {String(x.company || '')}
                          </div>
                        </td>
                        <td className={td}>{String(x.lc_no)}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>
                          {formatINR(Number(x.dr) || Number(x.cr))} {Number(x.dr) > 0 ? 'Dr' : 'Cr'}
                        </td>
                        <td className={td}>
                          <span className="text-muted-foreground">{String(x.from)}</span>
                          <div className={cn('text-[10.5px] font-bold', x.why === 'supplier on a customer ledger' ? 'text-red-700' : 'text-muted-foreground')}>{String(x.why)}</div>
                        </td>
                        <td className={cn(td, 'font-semibold')}>→ {String(x.to)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
              <span className="text-[12.5px] text-muted-foreground">
                {lclPick.size} of {lclRows.length} ticked
              </span>
              <Button className="ml-auto gap-1.5" disabled={!lclPick.size || lclMoving || lclDirty} onClick={() => void moveLcl()}>
                {lclMoving && <Loader2 className="h-4 w-4 animate-spin" />}
                Move {lclPick.size} line{lclPick.size === 1 ? '' : 's'} to Tally&rsquo;s ledgers
              </Button>
            </div>
          </>
        )}
      </Card>

      <Section
        title="LC / BD payments also booked from Tally (through a parking account)"
        count={parkRows.length}
        tone={parkRows.length ? 'warn' : 'ok'}
        note={
          parkRows.length
            ? 'Tally books an LC or BD payment in steps: the bank pays into a parking account (e.g. RTGS NEFT PARKING), a journal moves it on to interest, and any extra the bank returned comes back as a receipt. The LC or BD here already posts the same money in one voucher, so it is in the books twice. Removing Tally\'s steps leaves the app\'s voucher — the bank, the interest and the parking account then read right.'
            : 'No LC or BD payment is in the books twice through a parking account.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')}>
                <input
                  type="checkbox"
                  aria-label="Tick all"
                  checked={parkRows.some((x) => x.fixable) && parkPick.size === parkRows.filter((x) => x.fixable).length}
                  onChange={(e) => setParkPick(e.target.checked ? new Set(parkRows.filter((x) => x.fixable).map((x) => String(x.key))) : new Set())}
                />
              </th>
              <th className={th}>Keeps (app voucher)</th>
              <th className={th}>Removes (booked from Tally)</th>
              <th className={cn(th, 'text-right')}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {parkRows.map((x) => {
              const k = String(x.key)
              const o = x.own as Row
              const pay = x.payment as Row
              const j = x.journal as Row
              const refs = (x.refunds as Row[]) || []
              return (
                <tr key={k} className="border-t align-top">
                  <td className={td}>
                    <input
                      type="checkbox"
                      disabled={!x.fixable}
                      checked={parkPick.has(k)}
                      onChange={(e) =>
                        setParkPick((s) => {
                          const next = new Set(s)
                          if (e.target.checked) next.add(k)
                          else next.delete(k)
                          return next
                        })
                      }
                    />
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(o.code || '—')}</span>
                    <div className="text-[11px] text-muted-foreground">
                      {formatDate(String(o.date))} · {String(x.bank)}
                    </div>
                  </td>
                  <td className={td}>
                    <div>
                      Payment {String(pay.vch_no)} · {formatDate(String(pay.date))} · {formatINR(Number(pay.amount))} into {String(x.via)}
                    </div>
                    {refs.map((r) => (
                      <div key={String(r.id)}>
                        Receipt {String(r.vch_no)} · {formatDate(String(r.date))} · {formatINR(Number(r.amount))} back from {String(x.via)}
                      </div>
                    ))}
                    <div>
                      Journal {String(j.vch_no)} · {formatDate(String(j.date))} · {formatINR(Number(j.amount))} to {String(j.to)}
                    </div>
                    {(!x.fixable || !!x.match_lc) && <div className="mt-1 text-[11.5px] font-semibold text-amber-700">{String(x.note)}</div>}
                  </td>
                  <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Number(j.amount))}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {parkPick.size} of {parkRows.length} ticked
          </span>
          <Button variant="destructive" className="ml-auto gap-1.5" disabled={!parkPick.size || removingPark} onClick={() => void removeParking()}>
            {removingPark ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Remove Tally copies
          </Button>
        </div>
      </Section>

      <Section
        title="Payment-in vouchers on discounted bills and LCs"
        count={payInRows.length}
        tone={payInRows.length ? 'warn' : 'ok'}
        note={
          payInRows.length
            ? 'A payment in on a discounted bill or an LC used to post its own bank receipt — but the bank’s receipt is already in the books, booked from Tally, so the money stood in the bank twice (it shows as "Not in Tally" on the Bank Book). Payment in is now kept on the bill or LC only. Removing these takes the extra receipts out; the payment-in records stay.'
            : 'No payment in on a discounted bill or LC posts a voucher of its own.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')}>
                <input
                  type="checkbox"
                  aria-label="Tick all"
                  checked={payInRows.length > 0 && payInPick.size === payInRows.length}
                  onChange={(e) => setPayInPick(e.target.checked ? new Set(payInRows.map((x) => String(x.key))) : new Set())}
                />
              </th>
              <th className={th}>Voucher</th>
              <th className={th}>Bill / LC</th>
              <th className={th}>From</th>
              <th className={th}>Into</th>
              <th className={cn(th, 'text-right')}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {payInRows.map((x) => {
              const k = String(x.key)
              return (
                <tr key={k} className="border-t">
                  <td className={td}>
                    <input
                      type="checkbox"
                      checked={payInPick.has(k)}
                      onChange={(e) =>
                        setPayInPick((s) => {
                          const next = new Set(s)
                          if (e.target.checked) next.add(k)
                          else next.delete(k)
                          return next
                        })
                      }
                    />
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.code || '—')}</span>
                    <div className="text-[11px] text-muted-foreground">
                      {formatDate(String(x.date))} · {String(x.company)}
                    </div>
                  </td>
                  <td className={td}>
                    {String(x.kind).toUpperCase()} {String(x.facility)}
                  </td>
                  <td className={td}>{String(x.party)}</td>
                  <td className={td}>{String(x.bank)}</td>
                  <td className={cn(td, 'text-right tabular-nums font-semibold')}>{formatINR(Number(x.amount))}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {payInPick.size} of {payInRows.length} ticked
          </span>
          <Button variant="destructive" className="ml-auto gap-1.5" disabled={!payInPick.size || removingPayIns} onClick={() => void removePayIns()}>
            {removingPayIns ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Remove {payInPick.size} voucher{payInPick.size === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="Supplier interest posted to INTEREST A/C on purchase vouchers"
        count={purIntRows.length}
        tone={purIntRows.length ? 'warn' : 'ok'}
        note={
          purIntRows.length
            ? 'The interest a supplier adds to the invoice is part of what the oil cost, so it belongs in the purchase account — not in INTEREST A/C as an expense of its own. New purchases already post it that way. These were posted before: moving it adds each one’s interest to its purchase account line and removes the INTEREST A/C line, and nothing else on the voucher changes.'
            : 'Every purchase voucher carries the supplier’s interest inside its purchase account.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')}>
                <input
                  type="checkbox"
                  aria-label="Tick all"
                  checked={purIntRows.length > 0 && purIntPick.size === purIntRows.filter((x) => !x.review).length}
                  onChange={(e) =>
                    setPurIntPick(e.target.checked ? new Set(purIntRows.filter((x) => !x.review).map((x) => Number(x.entry_id))) : new Set())
                  }
                />
              </th>
              <th className={th}>Voucher</th>
              <th className={th}>Supplier</th>
              <th className={cn(th, 'text-right')}>Interest</th>
              <th className={th}>Purchase account</th>
              <th className={cn(th, 'text-right')}>Purchase line now → after</th>
            </tr>
          </thead>
          <tbody>
            {purIntRows.map((x) => {
              const id = Number(x.entry_id)
              return (
                <tr key={String(x.key)} className="border-t">
                  <td className={td}>
                    <input
                      type="checkbox"
                      disabled={!!x.review}
                      checked={purIntPick.has(id)}
                      onChange={(e) =>
                        setPurIntPick((s) => {
                          const next = new Set(s)
                          if (e.target.checked) next.add(id)
                          else next.delete(id)
                          return next
                        })
                      }
                    />
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.code)}</span> · {String(x.invoice_no)}
                    <div className="text-[11px] text-muted-foreground">
                      {formatDate(String(x.date))} · {String(x.company)}
                    </div>
                    {x.review && <div className="text-[11px] text-amber-700">{String(x.review)}</div>}
                  </td>
                  <td className={td}>{String(x.supplier)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.interest))}</td>
                  <td className={td}>{String(x.purchase_account || '—')}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    <span className="text-muted-foreground">{formatINR(Number(x.purchase_before))}</span>
                    <div className="font-semibold">{formatINR(Number(x.purchase_after))}</div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {purIntPick.size} of {purIntRows.length} ticked · {formatINR(Number(purInt?.total) || 0)} in all
          </span>
          <Button className="ml-auto gap-1.5" disabled={!purIntPick.size || purIntBusy} onClick={() => void foldInterest()}>
            {purIntBusy && <Loader2 className="h-4 w-4 animate-spin" />}
            Move interest into purchase on {purIntPick.size} voucher{purIntPick.size === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="BD repayments with the interest on the payment voucher"
        count={bdIntRows.length}
        tone={bdIntRows.length ? 'warn' : 'ok'}
        note={
          bdIntRows.length
            ? 'A repayment now pays the bill discounter for principal and interest (Bills Discounted A/C To Bank), and a journal books the interest: Interest on Bill Discounting (gross) To the bill discounter (what was paid), To the TDS ledger. The interest on these is what was paid, net of TDS, so the TDS is worked off the gross: TDS = paid × TDS% ÷ (100 − TDS%). These were entered before and carry the interest on the payment with no TDS. Re-posting keeps each payment’s number and bank total.'
            : 'Every BD repayment books its interest by its own journal.'
        }
      >
        <div className="flex flex-wrap items-end gap-3 border-b px-4 py-3">
          <label className="grid min-w-[260px] gap-1 text-[12px]">
            <span className="text-muted-foreground">TDS ledger</span>
            <SearchSelect
              value={bdIntLedger}
              options={[...new Set([bdIntLedger, ...tdsLedgerNames].filter(Boolean))]}
              onChange={setBdIntLedger}
              className="w-full"
            />
          </label>
          <label className="grid w-24 gap-1 text-[12px]">
            <span className="text-muted-foreground">TDS %</span>
            <input
              type="number"
              step="0.01"
              value={bdIntPct}
              onChange={(e) => setBdIntPct(e.target.value)}
              className="h-9 rounded-md border px-2 text-right tabular-nums"
            />
          </label>
        </div>
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')}>
                <input
                  type="checkbox"
                  aria-label="Tick all"
                  checked={bdIntRows.length > 0 && bdIntPick.size === bdIntRows.length}
                  onChange={(e) => setBdIntPick(e.target.checked ? new Set(bdIntRows.map((x) => Number(x.id))) : new Set())}
                />
              </th>
              <th className={th}>Repayment</th>
              <th className={th}>NBFC</th>
              <th className={cn(th, 'text-right')}>Interest paid (net)</th>
              <th className={cn(th, 'text-right')}>TDS</th>
              <th className={cn(th, 'text-right')}>Gross interest</th>
            </tr>
          </thead>
          <tbody>
            {bdIntRows.map((x) => {
              const pct = Number(bdIntPct) || 0
              const tds = pct > 0 && pct < 100 ? Math.round((Number(x.interest) * pct * 100) / (100 - pct)) / 100 : 0
              const id = Number(x.id)
              return (
                <tr key={id} className="border-t">
                  <td className={td}>
                    <input
                      type="checkbox"
                      checked={bdIntPick.has(id)}
                      onChange={(e) =>
                        setBdIntPick((s) => {
                          const next = new Set(s)
                          if (e.target.checked) next.add(id)
                          else next.delete(id)
                          return next
                        })
                      }
                    />
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.bd_no)}</span>
                    {x.vch_no ? ` · ${String(x.vch_no)}` : ''}
                    <div className="text-[11px] text-muted-foreground">
                      {formatDate(String(x.date))} · {String(x.company)}
                    </div>
                  </td>
                  <td className={td}>{String(x.nbfc || '—')}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.interest))}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(tds)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Math.round((Number(x.interest) + tds) * 100) / 100)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {bdIntPick.size} of {bdIntRows.length} ticked · {formatINR(Number(bdInt?.total) || 0)} interest in all
          </span>
          <Button className="ml-auto gap-1.5" disabled={!bdIntPick.size || bdIntBusy} onClick={() => void repostBdInterest()}>
            {bdIntBusy && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-post {bdIntPick.size} repayment{bdIntPick.size === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      {bdUndoRows.length > 0 && (
        <Section
          title="Re-posted BD repayments — undo"
          count={bdUndoRows.length}
          tone="ok"
          note="These repayments were re-posted with an interest journal. Tick any to put back as they were: the interest returns to the payment voucher and the interest journal (with its TDS) is removed. Each can be re-posted again from the list above."
        >
          <table className="w-full border-collapse">
            <thead className="bg-muted/40">
              <tr>
                <th className={cn(th, 'w-8')}>
                  <input
                    type="checkbox"
                    aria-label="Tick all"
                    checked={bdUndoPick.size === bdUndoRows.length}
                    onChange={(e) => setBdUndoPick(e.target.checked ? new Set(bdUndoRows.map((x) => Number(x.entry_id))) : new Set())}
                  />
                </th>
                <th className={th}>Repayment</th>
                <th className={th}>NBFC</th>
                <th className={cn(th, 'text-right')}>Interest</th>
                <th className={th}>TDS ledger</th>
                <th className={cn(th, 'text-right')}>TDS</th>
              </tr>
            </thead>
            <tbody>
              {bdUndoRows.map((x) => {
                const id = Number(x.entry_id)
                return (
                  <tr key={id} className="border-t">
                    <td className={td}>
                      <input
                        type="checkbox"
                        checked={bdUndoPick.has(id)}
                        onChange={(e) =>
                          setBdUndoPick((s) => {
                            const next = new Set(s)
                            if (e.target.checked) next.add(id)
                            else next.delete(id)
                            return next
                          })
                        }
                      />
                    </td>
                    <td className={td}>
                      <span className="font-semibold">{String(x.bd_no)}</span>
                      {x.vch_no ? ` · ${String(x.vch_no)}` : ''}
                      <div className="text-[11px] text-muted-foreground">
                        {formatDate(String(x.date))} · {String(x.company)}
                      </div>
                    </td>
                    <td className={td}>{String(x.nbfc || '—')}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.interest))}</td>
                    <td className={td}>{String(x.tds_ledger || '—')}</td>
                    <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.tds))}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
            <span className="text-[12.5px] text-muted-foreground">
              {bdUndoPick.size} of {bdUndoRows.length} ticked
            </span>
            <Button variant="outline" className="ml-auto gap-1.5" disabled={!bdUndoPick.size || bdUndoBusy} onClick={() => void undoBdInterest()}>
              {bdUndoBusy && <Loader2 className="h-4 w-4 animate-spin" />}
              Undo {bdUndoPick.size} re-post{bdUndoPick.size === 1 ? '' : 's'}
            </Button>
          </div>
        </Section>
      )}

      <Section
        title="Branch sub-ledgers to fold into their party"
        count={folds.length}
        tone={folds.length ? 'warn' : 'ok'}
        note={
          folds.length
            ? 'One party now keeps all its GST Nos. (Supplier / Customer → More GST Nos.) instead of a ledger per branch. Each of these was made the old way. Folding it in merges its ledger into the main party’s, moves its purchases, sales and other records to the main party — every bill keeping the GST No. it was made under — and turns its GSTIN and state into a GST row on the main party. Run once on each database.'
            : 'No branch sub-ledgers left — every party keeps its GST Nos. on itself.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')}>
                <input
                  type="checkbox"
                  aria-label="Tick all"
                  checked={folds.some((x) => !x.blocked) && foldPick.size === folds.filter((x) => !x.blocked).length}
                  onChange={(e) => setFoldPick(e.target.checked ? new Set(folds.filter((x) => !x.blocked).map((x) => String(x.key))) : new Set())}
                />
              </th>
              <th className={th}>Branch</th>
              <th className={th}>Into</th>
              <th className={th}>GST No. · State</th>
              <th className={cn(th, 'text-right')}>Records · ledger lines</th>
              <th className={th}>Ledger</th>
            </tr>
          </thead>
          <tbody>
            {folds.map((x) => {
              const k = String(x.key)
              return (
                <tr key={k} className="border-t align-top">
                  <td className={td}>
                    <input
                      type="checkbox"
                      disabled={!!x.blocked}
                      checked={foldPick.has(k)}
                      onChange={(e) =>
                        setFoldPick((s0) => {
                          const next = new Set(s0)
                          if (e.target.checked) next.add(k)
                          else next.delete(k)
                          return next
                        })
                      }
                    />
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.branch)}</span>
                    <div className="text-[11px] capitalize text-muted-foreground">{String(x.kind)}</div>
                  </td>
                  <td className={td}>{String(x.main)}</td>
                  <td className={td}>
                    <span className="font-mono text-[12px]">{x.gstin ? String(x.gstin) : '—'}</span>
                    <div className="text-[11px] text-muted-foreground">
                      {[x.state, x.gst_rates ? `GST ${String(x.gst_rates)}` : ''].filter(Boolean).join(' · ') || '—'}
                    </div>
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    {Number(x.documents)} · {Number(x.ledger_lines)}
                  </td>
                  <td className={td}>
                    <div className="text-[11.5px]">{((x.ledgers as string[]) || []).join('; ') || 'no ledger yet'}</div>
                    {x.blocked && <div className="mt-1 text-[11.5px] font-semibold text-rose-700">{String(x.blocked)}</div>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {foldPick.size} of {folds.length} ticked
          </span>
          <Button className="ml-auto gap-1.5" disabled={!foldPick.size || folding} onClick={() => void foldIn()}>
            {folding && <Loader2 className="h-4 w-4 animate-spin" />}
            Fold {foldPick.size} into their part{foldPick.size === 1 ? 'y' : 'ies'}
          </Button>
        </div>
      </Section>

      <Section
        title="Purchases whose TDS is older than their slab"
        count={staleRows.length}
        tone={staleRows.length ? 'warn' : 'ok'}
        note={
          staleRows.length
            ? 'A purchase’s TDS is worked when it is saved, from where the supplier stood in the year at that moment — the purchases before it and the “Purchase bill amount (as on)” on the supplier. These were saved before that figure was entered (or before an earlier bill was), so they still carry the TDS of a slab that had not been crossed. Re-working gives each the TDS its slab gives today — what Save would give — and changes nothing else.'
            : 'Every purchase carries the TDS its slab gives today.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={cn(th, 'w-8')}>
                <input
                  type="checkbox"
                  aria-label="Tick all"
                  checked={staleRows.length > 0 && tdsPick.size === staleRows.length}
                  onChange={(e) => setTdsPick(e.target.checked ? new Set(staleRows.map((x) => Number(x.id))) : new Set())}
                />
              </th>
              <th className={th}>Purchase</th>
              <th className={th}>Supplier</th>
              <th className={cn(th, 'text-right')}>Taxable</th>
              <th className={cn(th, 'text-right')}>Bought before it this year</th>
              <th className={cn(th, 'text-right')}>TDS now → after</th>
              <th className={cn(th, 'text-right')}>Net now → after</th>
            </tr>
          </thead>
          <tbody>
            {staleRows.map((x) => {
              const id = Number(x.id)
              return (
                <tr key={id} className="border-t">
                  <td className={td}>
                    <input
                      type="checkbox"
                      checked={tdsPick.has(id)}
                      onChange={(e) =>
                        setTdsPick((s) => {
                          const next = new Set(s)
                          if (e.target.checked) next.add(id)
                          else next.delete(id)
                          return next
                        })
                      }
                    />
                  </td>
                  <td className={td}>
                    <span className="font-semibold">{String(x.invoice_no)}</span>
                    <div className="text-[11px] text-muted-foreground">
                      {formatDate(String(x.order_date))} · {String(x.company)}
                    </div>
                  </td>
                  <td className={td}>{String(x.supplier)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(Number(x.taxable))}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    {formatINR(Number(x.prior))}
                    <div className="text-[11px] text-muted-foreground">slab {formatINR(Number(x.threshold))}</div>
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    <span className="text-muted-foreground">{formatINR(Number(x.tds_before))}</span>
                    <div className="font-semibold">{formatINR(Number(x.tds_after))}</div>
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>
                    <span className="text-muted-foreground">{formatINR(Number(x.net_before))}</span>
                    <div className="font-semibold">{formatINR(Number(x.net_after))}</div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {tdsPick.size} of {staleRows.length} ticked
          </span>
          <Button className="ml-auto gap-1.5" disabled={!tdsPick.size || reworking} onClick={() => void reworkTds()}>
            {reworking && <Loader2 className="h-4 w-4 animate-spin" />}
            Re-work TDS on {tdsPick.size} purchase{tdsPick.size === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="Customers and suppliers sharing a ledger"
        count={slFindings.length}
        tone={slFindings.length ? 'warn' : 'ok'}
        note={
          slFindings.length
            ? 'These customers’ sale invoices (or suppliers’ bills) sit in the OTHER side’s ledger, because the two names met — the same name, or a rename that carried one into the other. One ledger then nets what you are owed against what you owe. Splitting moves each party’s lines to its own ledger, where its new invoices already go.'
            : 'Every customer’s invoices are in a customer ledger and every supplier’s bills in a supplier ledger.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Shared ledger</th>
              <th className={th}>Party</th>
              <th className={cn(th, 'text-right')}>Vouchers</th>
              <th className={cn(th, 'text-right')}>Amount</th>
              <th className={th}>Moves to</th>
              <th className={cn(th, 'text-right')}>Stays on it</th>
            </tr>
          </thead>
          <tbody>
            {slFindings.map((x) => (
              <tr key={String(x.key)} className="border-t">
                <td className={cn(td, 'font-semibold')}>
                  {String(x.ledger)}
                  <div className="text-[11px] font-normal text-muted-foreground">{x.ledger_side === 'creditor' ? 'a supplier ledger' : 'a customer ledger'}</div>
                </td>
                <td className={td}>
                  {String(x.party)}
                  <div className="text-[11px] text-muted-foreground">{x.moving === 'customer' ? 'customer — sale invoices' : 'supplier — purchase bills'}</div>
                </td>
                <td className={cn(td, 'text-right tabular-nums')}>{x.entries}</td>
                <td className={cn(td, 'text-right tabular-nums')}>
                  {formatINR(Math.abs(Number(x.net)))} {Number(x.net) >= 0 ? 'Dr' : 'Cr'}
                </td>
                <td className={td}>
                  {x.review ? (
                    <span className="text-[12px] font-semibold text-amber-700">{String(x.review)}</span>
                  ) : (
                    <>
                      <span className="font-semibold">{String(x.target)}</span>
                      <div className="text-[11px] text-muted-foreground">{x.target_exists ? 'existing ledger' : 'new ledger'}</div>
                    </>
                  )}
                </td>
                <td className={cn(td, 'text-right text-[12px] text-muted-foreground')}>
                  {Number(x.staying?.entries) ? (
                    <>
                      {x.staying.entries} other voucher{Number(x.staying.entries) === 1 ? '' : 's'}
                      <div className="tabular-nums">
                        {formatINR(Math.abs(Number(x.staying.net)))} {Number(x.staying.net) >= 0 ? 'Dr' : 'Cr'}
                      </div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {slFixable.length} ledger{slFixable.length === 1 ? '' : 's'} can be split
            {slFindings.length - slFixable.length ? ` · ${slFindings.length - slFixable.length} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" disabled={!slFixable.length || splitting} onClick={() => void splitShared()}>
            {splitting && <Loader2 className="h-4 w-4 animate-spin" />}
            Split {slFixable.length} ledger{slFixable.length === 1 ? '' : 's'}
          </Button>
        </div>
      </Section>

      <Section
        title="Postings on BANK A/C"
        count={generic.reduce((t, r) => t + Number(r.lines || 0), 0)}
        tone={generic.length ? 'warn' : 'ok'}
        note={
          generic.length
            ? 'BANK A/C is not a real account — bill discounting posted here before it asked which bank. Move each company’s postings to the bank they actually went through; only the bank line of each voucher changes.'
            : 'Nothing is posted to the generic BANK A/C — every bank posting names a real account.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Company</th>
              <th className={cn(th, 'text-right')}>Vouchers</th>
              <th className={cn(th, 'text-right')}>Money in</th>
              <th className={cn(th, 'text-right')}>Money out</th>
              <th className={th}>Move to</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>
            {generic.map((r) => {
              const cid = Number(r.company_id)
              return (
                <tr key={cid} className="border-t">
                  <td className={cn(td, 'font-semibold')}>{r.company_name || `Company ${cid}`}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{r.vouchers}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(r.dr)}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(r.cr)}</td>
                  <td className={td}>
                    <SearchSelect
                      value={moveTo[cid] || ''}
                      options={bankLedgers.map((a) => String(a.name))}
                      onChange={(v) => setMoveTo((m) => ({ ...m, [cid]: v }))}
                      placeholder="Pick the bank…"
                      className="h-8 min-w-[190px] text-[12.5px]"
                    />
                  </td>
                  <td className={cn(td, 'text-right')}>
                    <Button size="sm" disabled={!moveTo[cid] || moving === cid} onClick={() => void moveGeneric(r)}>
                      {moving === cid ? 'Moving…' : `Move ${r.lines}`}
                    </Button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </Section>

      <Section
        title="Duplicate sales vouchers"
        count={findings.length}
        tone={findings.length ? 'bad' : 'ok'}
        note={
          findings.length
            ? 'Invoices split across several rows that still carry an extra voucher per row, on top of the one voucher that already posts the whole invoice — so their revenue and the party’s balance are counted twice for those rows.'
            : 'Every grouped invoice posts its revenue once.'
        }
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th} />
              <th className={th}>Invoice</th>
              <th className={th}>Party</th>
              <th className={cn(th, 'text-right')}>Invoice taxable</th>
              <th className={cn(th, 'text-right')}>Posted revenue</th>
              <th className={th}>Kept</th>
              <th className={th}>Duplicates</th>
              <th className={cn(th, 'text-right')}>Removed</th>
            </tr>
          </thead>
          <tbody>
            {findings.map((f) => {
              const ds = f.duplicates as Row[]
              const all = ds.length > 0 && ds.every((d) => picked.has(Number(d.entry_id)))
              return (
                <tr key={`${f.company_id}-${f.invoice_key}`} className={cn('border-t', f.review && 'bg-amber-50/60')}>
                  <td className={td}>
                    {ds.length > 0 && (
                      <input
                        type="checkbox"
                        checked={all}
                        onChange={() =>
                          setPicked((s) => {
                            const x = new Set(s)
                            for (const d of ds) (all ? x.delete(Number(d.entry_id)) : x.add(Number(d.entry_id)))
                            return x
                          })
                        }
                        aria-label={`Remove duplicates on ${f.invoice_no}`}
                      />
                    )}
                  </td>
                  <td className={cn(td, 'font-semibold')}>
                    {f.invoice_no}
                    {f.review && <div className="whitespace-normal text-[11px] font-medium text-amber-800">Needs review — {f.review}</div>}
                  </td>
                  <td className={cn(td, 'max-w-[220px] truncate')} title={f.party}>
                    {f.party || '—'}
                  </td>
                  <td className={cn(td, 'text-right tabular-nums')}>{formatINR(f.invoice_taxable)}</td>
                  <td className={cn(td, 'text-right tabular-nums text-red-700')}>{formatINR(f.posted_revenue)}</td>
                  <td className={cn(td, 'tabular-nums')}>{f.canonical_entry_id ? `#${f.canonical_entry_id}` : '—'}</td>
                  <td className={cn(td, 'tabular-nums')}>{ds.map((d) => `#${d.entry_id}`).join(', ') || '—'}</td>
                  <td className={cn(td, 'text-right tabular-nums')}>{ds.length ? formatINR(f.removable_amount) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t bg-muted/30 px-4 py-3">
          <span className="text-[12.5px] text-muted-foreground">
            {removable.length} invoice{removable.length === 1 ? '' : 's'} can be repaired
            {review.length ? ` · ${review.length} left for review (not touched)` : ''}
          </span>
          <Button className="ml-auto gap-1.5" variant="destructive" disabled={!picked.size || busy} onClick={() => void remove()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Remove {picked.size} voucher{picked.size === 1 ? '' : 's'} · {formatINR(pickedAmount)}
          </Button>
        </div>
      </Section>

      <Section
        title="PID / SID disbursements with no route recorded"
        count={unconfirmed.length}
        tone={unconfirmed.length ? 'warn' : 'ok'}
        note="Bills entered before the route was asked for. They post as a receipt into the bank named on their voucher, as they always have. Where the NBFC actually paid the supplier directly, open the bill in Bill Discounting and set “Disbursement paid to” — its voucher is then re-posted as a journal that settles the supplier, with no bank line."
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>BD no</th>
              <th className={th}>Type</th>
              <th className={th}>NBFC</th>
              <th className={th}>Party</th>
              <th className={th}>Funded</th>
              <th className={cn(th, 'text-right')}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {unconfirmed.map((b) => (
              <tr key={b.id} className="border-t">
                <td className={cn(td, 'font-semibold')}>{b.bd_no}</td>
                <td className={td}>{b.finance_type}</td>
                <td className={td}>{b.nbfc_name || '—'}</td>
                <td className={cn(td, 'max-w-[220px] truncate')}>{b.party_name || '—'}</td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(b.payment_received_date)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(b.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section
        title="Upfront interest not yet recorded"
        count={upfront.length}
        tone={upfront.length ? 'warn' : 'ok'}
        note="Bills opened with interest settled upfront, whose interest voucher has not been recorded. The figures are the full-tenor interest from the bill's own terms — not proof of a bank debit. Record it from the bill's detail (Upfront interest) with the date and bank the statement shows."
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>BD no</th>
              <th className={th}>NBFC</th>
              <th className={th}>Funded</th>
              <th className={cn(th, 'text-right')}>Interest</th>
              <th className={cn(th, 'text-right')}>TDS</th>
              <th className={cn(th, 'text-right')}>Net from bank</th>
            </tr>
          </thead>
          <tbody>
            {upfront.map((b) => (
              <tr key={b.id} className="border-t">
                <td className={cn(td, 'font-semibold')}>{b.bd_no}</td>
                <td className={td}>{b.nbfc_name || '—'}</td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(b.payment_received_date)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(b.interest)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(b.tds)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(b.net)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section
        title="Repaid LCs whose payable does not clear"
        count={lcRes.length}
        tone={lcRes.length ? 'warn' : 'ok'}
        note="The LC payable on each LC's own vouchers, after its repayment. A credit left over means the bank was repaid less than the payable raised; a debit, more. Reconcile each against the bank's settlement advice before correcting it — the gap is not automatically interest or round-off."
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/40">
            <tr>
              <th className={th}>Company</th>
              <th className={th}>LC</th>
              <th className={th}>Repaid</th>
              <th className={cn(th, 'text-right')}>Face</th>
              <th className={th}>Vouchers</th>
              <th className={cn(th, 'text-right')}>Left on the payable</th>
            </tr>
          </thead>
          <tbody>
            {lcRes.map((l) => (
              <tr key={l.id} className="border-t">
                <td className={cn(td, 'tabular-nums')}>{l.company_id}</td>
                <td className={cn(td, 'font-semibold')}>{l.lc_no}</td>
                <td className={cn(td, 'tabular-nums')}>{formatDate(l.preclosed_date)}</td>
                <td className={cn(td, 'text-right tabular-nums')}>{formatINR(l.amount)}</td>
                <td className={cn(td, 'tabular-nums text-muted-foreground')}>{(l.entry_ids as number[]).map((x) => `#${x}`).join(', ')}</td>
                <td className={cn(td, 'text-right font-semibold tabular-nums', Number(l.residual) < 0 ? 'text-red-700' : 'text-amber-800')}>
                  {formatINR(Math.abs(Number(l.residual)))} {Number(l.residual) < 0 ? 'Dr' : 'Cr'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </div>
  )
}
