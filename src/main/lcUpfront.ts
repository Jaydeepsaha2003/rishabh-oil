import { getClient } from './db'
import { withDbTransaction } from './dbTransaction'
import { lcInterest } from './lcInterest'
import { moneyGroupsSql } from './lc'
import { ownedVoucherIds } from './voucherOwnership'

// AN LC'S UPFRONT INTEREST, AS THE BANK REALLY TOOK IT.
//
// The bank can take it in more than one movement (₹1,23,253 out, ₹1,125 back
// next day), and those lines are usually in the books already, from Tally, on
// a holding ledger. Tied here, they stay as they are and the LC's own voucher
// becomes the JOURNAL that moves their net to interest and bank charges —
// instead of a second payment out of the same bank.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0)
const round2 = (v: number): number => Math.round(v * 100) / 100
const iso = (v: unknown): string => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : '')

/** Each voucher's bank side: `amount` is what left the bank (negative = came back), `contra` the ledgers it sits on. */
async function bankSides(where: string, args: (string | number)[]): Promise<Row[]> {
  const res = await getClient().execute({
    sql: `SELECT je.id AS entry_id, je.company_id, substr(je.entry_date, 1, 10) AS entry_date, je.vch_type, je.vch_no,
                 (SELECT nn.prefix || '/' || nn.serial FROM voucher_numbers nn WHERE nn.entry_id = je.id) AS code,
                 a.name, a.acc_group, jl.dr, jl.cr, a.acc_group IN ${await moneyGroupsSql(false)} AS is_bank
            FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id JOIN ledger_accounts a ON a.id = jl.account_id
           WHERE ${where} ORDER BY je.entry_date, je.id`,
    args
  })
  const by = new Map<number, Row>()
  for (const r of res.rows as unknown as Row[]) {
    let e = by.get(n(r.entry_id))
    if (!e) by.set(n(r.entry_id), (e = { entry_id: n(r.entry_id), company_id: n(r.company_id), entry_date: r.entry_date, vch_type: r.vch_type, vch_no: r.vch_no, code: r.code, amount: 0, bank: '', contra: [] }))
    if (n(r.is_bank)) {
      e.amount = round2(e.amount + n(r.cr) - n(r.dr))
      e.bank = e.bank || r.name
    } else e.contra.push({ name: String(r.name), group: String(r.acc_group), amount: round2(n(r.dr) - n(r.cr)) })
  }
  return [...by.values()]
}

/** The bank entries tied to an LC's interest; `made` marks the payment the LC wrote itself. */
async function linkedEntries(lcId: number): Promise<Row[]> {
  try {
    const list = await bankSides('je.id IN (SELECT entry_id FROM lc_interest_entries WHERE lc_id = ?)', [lcId])
    if (!list.length) return list
    const made = new Set(
      (await getClient().execute({ sql: 'SELECT entry_id FROM lc_interest_entries WHERE lc_id = ? AND made = 1', args: [lcId] })).rows.map((r) => n((r as unknown as Row).entry_id))
    )
    return list.map((e) => ({ ...e, made: made.has(n(e.entry_id)) }))
  } catch (e) {
    if (/no such table/i.test(String((e as Error)?.message || e))) return [] // nothing tied in this database yet
    throw e
  }
}

/** The four ledgers of the entry, as picked on this LC or as they usually are. */
async function ledgersOf(l: Row): Promise<Row> {
  const { bankAccountFor, upfrontLedgers } = await import('./treasury')
  const { lcLedgerNames } = await import('./lcLedgers')
  const { resolveAccountName } = await import('./ledgerMap')
  const co = n(l.company_id) || undefined
  const named = async (x: string): Promise<string> => String((await resolveAccountName(x, co)) || x).trim().toUpperCase()
  const L = await lcLedgerNames()
  const own = upfrontLedgers(l)
  const usual = { bank: await named(await bankAccountFor(l)), interest: await named(L.interest), charges: await named(L.charges) }
  // The holding ledger offered: this LC's bank's parking ledger, else any parking ledger.
  const park = (
    await getClient().execute({
      sql: "SELECT name FROM ledger_accounts WHERE name LIKE '%PARKING%' ORDER BY instr(name, ?) > 0 DESC, name LIMIT 1",
      args: [String(l.bank || '').trim().toUpperCase() || '~']
    })
  ).rows[0] as unknown as Row | undefined
  return {
    usual,
    two: !!own.via,
    paid_on: own.paid_on || '',
    bank: own.bank || usual.bank,
    interest: own.interest || usual.interest,
    charges: own.charges || usual.charges,
    via: own.via || String(park?.name || '')
  }
}

/** What the tied bank entries come to and the ledgers they sit on; null when none are tied. */
export async function lcInterestBankSide(lcId: number): Promise<{ net: number; contra: Row[] } | null> {
  const list = await linkedEntries(lcId)
  if (!list.length) return null
  const by = new Map<string, Row>()
  for (const x of list.flatMap((e) => e.contra as Row[])) {
    const c = by.get(x.name)
    if (c) c.amount = round2(c.amount + x.amount)
    else by.set(x.name, { ...x })
  }
  return { net: round2(list.reduce((t, e) => t + n(e.amount), 0)), contra: [...by.values()].filter((x) => Math.abs(x.amount) > 0.004) }
}

async function lcRow(id: number): Promise<Row> {
  const l = (await getClient().execute({ sql: 'SELECT * FROM letters_of_credit WHERE id = ?', args: [n(id)] })).rows[0] as unknown as Row | undefined
  if (!l) throw new Error('That LC no longer exists')
  return l
}

/** The LC's upfront interest as it stands in the books, beside what its terms work out to. */
export async function lcUpfrontInterest(id: number): Promise<Row> {
  const l = await lcRow(id)
  const je = n(l.interest_journal_entry_id)
  const v = je
    ? ((
        await getClient().execute({
          sql: `SELECT je.id, substr(je.entry_date, 1, 10) AS date, je.vch_type, (SELECT nn.prefix || '/' || nn.serial FROM voucher_numbers nn WHERE nn.entry_id = je.id) AS code,
                       (SELECT ROUND(SUM(jl.dr), 2) FROM journal_lines jl WHERE jl.entry_id = je.id) AS total FROM journal_entries je WHERE je.id = ?`,
          args: [je]
        })
      ).rows[0] as unknown as Row | undefined)
    : undefined
  const charges = round2(n(l.charges))
  // Closing early cuts usance_days to the days it ran; the bank took interest for the full term up front.
  const term = l.preclosed_date && iso(l.expiry_date) ? Math.max(0, Math.round((Date.parse(iso(l.expiry_date)) - Date.parse(iso(l.payment_received_date))) / 86400000)) : n(l.usance_days)
  const worked = lcInterest({ ...l, usance_days: term || n(l.usance_days) })
  const entries = await linkedEntries(n(id))
  // The net, not the voucher's Dr side: a contra that came back to another ledger is debited on it too.
  const total = entries.length ? round2(entries.reduce((t, e) => t + n(e.amount), 0)) : n(l.upfront_debited) > 0 ? round2(n(l.upfront_debited)) : v ? n(v.total) : round2(worked + charges)
  return {
    id: n(id),
    lc_no: l.lc_no,
    closed: !!l.preclosed_date,
    paid_on: iso(l.payment_received_date),
    worked,
    charges,
    total,
    interest: round2(total - charges),
    // Typed by hand, no bank entry tied.
    typed: !entries.length && n(l.upfront_debited) > 0,
    voucher: v ? { id: n(v.id), date: v.date, type: v.vch_type, code: v.code } : null,
    entries,
    company_id: n(l.company_id),
    ledgers: await ledgersOf(l)
  }
}

/** Bank vouchers that could be it: this LC's company, by date, not written by another document or tied to another LC. */
export async function lcUpfrontChoices(id: number, range: { from?: string; to?: string } = {}): Promise<Row[]> {
  const l = await lcRow(id)
  const day = iso(l.payment_received_date) || iso(l.opened_date) || iso(l.open_date)
  const shift = (d: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10)
  const list = await bankSides('je.company_id = ? AND substr(je.entry_date, 1, 10) BETWEEN ? AND ?', [n(l.company_id), iso(range.from) || shift(-10), iso(range.to) || shift(20)])
  const owned = await ownedVoucherIds()
  const elsewhere = new Set(
    (await getClient().execute({ sql: 'SELECT entry_id FROM lc_interest_entries WHERE lc_id <> ?', args: [n(id)] }).catch(() => ({ rows: [] }))).rows.map((r) => n((r as unknown as Row).entry_id))
  )
  const mine = (await linkedEntries(n(id))).filter((e) => !e.made)
  const free = list.filter((e) => Math.abs(n(e.amount)) > 0.004 && (e.contra as Row[]).length > 0 && !owned.has(n(e.entry_id)) && !elsewhere.has(n(e.entry_id)))
  return [...mine, ...free.filter((e) => !mine.some((m) => m.entry_id === e.entry_id))]
}

/**
 * Set the interest to what the bank took — on a closed LC too: it is only this
 * voucher, never the settlement or the repayment. With `entry_ids` the figure
 * is their net; without, `debited` (blank = back to the worked-out figure).
 * `two` posts it as two entries: bank → the ledger picked to hold it → interest.
 */
export async function saveLcUpfrontInterest(id: number, v: Row): Promise<{ id: number }> {
  return withDbTransaction(async () => {
    const c = getClient()
    const l = await lcRow(id)
    const lcNo = String(l.lc_no || '')
    if (!n(l.interest_upfront)) throw new Error(`LC ${lcNo}'s interest is kept back by the bank out of the LC itself, not paid upfront — change it from Edit LC`)
    if (String(l.workflow_status || '') === 'rejected') throw new Error('This LC application was rejected')
    if (!iso(l.payment_received_date)) throw new Error('Record Payment received on this LC first')
    const je = n(l.interest_journal_entry_id)
    if (je && (await c.execute({ sql: 'SELECT 1 FROM lc_repayments WHERE fee_journal_entry_id = ?', args: [je] })).rows.length) {
      throw new Error("This LC's interest was booked with its repayment — change it there")
    }
    const date = iso(v.date)
    if (!date) throw new Error('Enter the date')
    if (date > new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)) throw new Error('The date cannot be in the future')
    const charges = round2(Number(v.charges || 0))
    if (!(charges >= 0)) throw new Error('Bank charges cannot be negative')
    const ids = [...new Set((Array.isArray(v.entry_ids) ? v.entry_ids : []).map(n).filter(Boolean))] as number[]

    await c.execute('CREATE TABLE IF NOT EXISTS lc_interest_entries (entry_id INTEGER PRIMARY KEY, lc_id INTEGER NOT NULL, made INTEGER)')
    const owned = await ownedVoucherIds()
    // THE LEDGERS: kept on the LC only where they differ from the usual ones,
    // so a change of the usual ledger or of the LC's bank still reaches it.
    const now = await ledgersOf(l)
    const two = !!v.two && !ids.length
    const asked = (v.ledgers || {}) as Row
    const pick = (k: string): string => String(asked[k] || now[k] || '').trim().toUpperCase()
    const led: Row = { bank: pick('bank'), interest: pick('interest'), charges: pick('charges'), via: two ? pick('via') : '' }
    if (two && !led.via) throw new Error('Pick the ledger the payment goes through')
    const paidOn = two ? iso(v.paid_on) : ''
    if (two && !paidOn) throw new Error('Enter the date the bank took the money')
    if (paidOn > new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)) throw new Error('The date the bank took the money cannot be in the future')
    const banks = await moneyGroupsSql(true)
    for (const k of ['bank', 'via', 'interest', 'charges']) {
      if (!led[k] || (k === 'bank' && ids.length)) continue
      const a = (await c.execute({ sql: `SELECT acc_group IN ${banks} AS money FROM ledger_accounts WHERE name = ?`, args: [led[k]] })).rows[0] as unknown as Row | undefined
      // The usual ledger may not be made yet: posting makes it, as it always has.
      if (!a && led[k] !== now.usual[k]) throw new Error(`There is no ledger called ${led[k]} — create it in Accounting → Masters first`)
      if (a && k === 'bank' && !n(a.money)) throw new Error(`${led[k]} is not a bank or cash ledger — pick the one the money left from`)
      if (a && k !== 'bank' && n(a.money)) throw new Error(`${led[k]} is a bank or cash ledger — pick another ledger there`)
    }
    if (two && [led.interest, led.charges].includes(led.via)) throw new Error(`${led.via} is on both entries, so nothing would stay booked as interest. Pick a different ledger to go through`)
    const expense = [led.interest, led.charges]
    const picked = ids.length ? await bankSides(`je.id IN (${ids.map(() => '?').join(',')})`, ids) : []
    if (picked.length !== ids.length) throw new Error('One of those bank entries no longer exists — open this window again')
    for (const e of picked) {
      const name = String(e.code || e.vch_no || e.entry_id)
      if (n(e.company_id) !== n(l.company_id)) throw new Error(`${name} is in another company's books`)
      if (Math.abs(n(e.amount)) < 0.005 || !(e.contra as Row[]).length) throw new Error(`${name} moved nothing out of a bank`)
      if (owned.has(n(e.entry_id))) throw new Error(`${name} already belongs to another document`)
      const other = (await c.execute({ sql: 'SELECT l.lc_no FROM lc_interest_entries x JOIN letters_of_credit l ON l.id = x.lc_id WHERE x.entry_id = ? AND x.lc_id <> ?', args: [n(e.entry_id), n(id)] })).rows[0]
      if (other) throw new Error(`${name} is already tied to LC ${String((other as unknown as Row).lc_no || '')}'s interest`)
      const direct = (e.contra as Row[]).find((x) => expense.includes(String(x.name).trim().toUpperCase()))
      if (direct) throw new Error(`${name} is already booked to ${direct.name}, so tying it would count the interest twice. Alter that voucher to a holding ledger first`)
    }
    const total = ids.length ? round2(picked.reduce((t, e) => t + n(e.amount), 0)) : round2(Number(v.debited || 0))
    if (ids.length && !(total > 0)) throw new Error('The ticked entries bring in more than they paid out — tick the payment as well')
    if (!(total >= 0) || (!total && l.preclosed_date)) throw new Error('Enter the amount the bank debited')
    if (total > 0 && total < charges) throw new Error('The bank charges are more than the bank took')

    // The payment the LC wrote itself is kept or removed by the posting below.
    await c.execute({ sql: 'DELETE FROM lc_interest_entries WHERE lc_id = ? AND COALESCE(made, 0) = 0', args: [n(id)] })
    for (const e of ids) await c.execute({ sql: 'INSERT INTO lc_interest_entries (entry_id, lc_id) VALUES (?, ?)', args: [e, n(id)] })
    const keep: Row = two ? { via: led.via, paid_on: paidOn } : {}
    for (const k of ['bank', 'interest', 'charges']) if (led[k] && led[k] !== now.usual[k] && !(k === 'bank' && ids.length)) keep[k] = led[k]
    await c.execute({
      sql: 'UPDATE letters_of_credit SET charges = ?, upfront_debited = ?, upfront_ledgers = ? WHERE id = ?',
      args: [charges, total > 0 ? total : null, Object.keys(keep).length ? JSON.stringify(keep) : null, n(id)]
    })
    await (await import('./treasury')).postLcUpfrontInterest(n(id), date)
    return { id: n(id) }
  })
}
