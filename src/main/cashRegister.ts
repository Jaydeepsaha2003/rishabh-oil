import type { ResultSet } from '@libsql/client'
import { getClient, todayISO } from './db'
import { getActiveCompanyId } from './company'
import { getCurrentUser } from './currentUser'
import { withDbTransaction } from './dbTransaction'

// ---------------------------------------------------------------------------
// THE CASH REGISTER — a hand-kept cash book in Accounting.
//
// Each entry is a date, a party, Dr (cash in) or Cr (cash out) and an amount,
// with a narration. An entry can be broken into parts (what the amount is made
// of — the same parts the Cashflow Register shows under a voucher line) and
// linked to any number of posted vouchers, so a cash slip and the voucher that
// books it can be read side by side. Nothing here posts to the books.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

function toPlain(res: ResultSet): Row[] {
  return res.rows.map((r) => {
    const o: Row = {}
    for (const col of res.columns) o[col] = (r as unknown as Row)[col]
    return o
  })
}
const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0)
const round2 = (v: number): number => Math.round(v * 100) / 100
const ISO = /^\d{4}-\d{2}-\d{2}$/

let ready = false
async function ensure(): Promise<void> {
  if (ready) return
  const c = getClient()
  await c.execute(`CREATE TABLE IF NOT EXISTS cash_register (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    entry_date TEXT NOT NULL,
    party TEXT NOT NULL,
    side TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    narration TEXT,
    splits TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT
  )`)
  await c.execute('CREATE INDEX IF NOT EXISTS idx_cash_register_co_date ON cash_register (company_id, entry_date)')
  await c.execute(`CREATE TABLE IF NOT EXISTS cash_register_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cash_id INTEGER NOT NULL,
    entry_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (cash_id, entry_id)
  )`)
  // PARTY: a name typed by hand (who handed over / took the cash), apart from
  // the ledger. Its own list per company — never a ledger.
  const cols = new Set(toPlain(await c.execute('PRAGMA table_info(cash_register)')).map((r) => String(r.name)))
  if (!cols.has('party_name')) await c.execute('ALTER TABLE cash_register ADD COLUMN party_name TEXT')
  // A cash-out paid AGAINST one party's part of a cash receipt (a token): the
  // receipt's id and the part's key (CashSplit.key).
  if (!cols.has('against_cash_id')) await c.execute('ALTER TABLE cash_register ADD COLUMN against_cash_id INTEGER')
  if (!cols.has('against_part')) await c.execute('ALTER TABLE cash_register ADD COLUMN against_part TEXT')
  await c.execute(`CREATE TABLE IF NOT EXISTS cash_parties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (company_id, name)
  )`)
  ready = true
}

export interface CashSplit {
  // Stable id of the part, so payments mapped against it survive an edit.
  key?: string
  name: string
  amount: number
  branch?: string
  color?: string
  remark?: string
}

// Parts kept as typed; blank rows dropped. Their total may not pass the amount.
function cleanSplits(raw: unknown, amount: number): CashSplit[] {
  const parts = (Array.isArray(raw) ? raw : [])
    .map((p: Row) => ({
      key: String(p?.key || '').trim() || `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      name: String(p?.name || '').trim(),
      amount: round2(n(p?.amount)),
      ...(p?.branch ? { branch: String(p.branch) } : {}),
      ...(p?.color ? { color: String(p.color) } : {}),
      ...(String(p?.remark || '').trim() ? { remark: String(p.remark).trim() } : {})
    }))
    .filter((p) => p.name || p.amount)
  for (const p of parts) {
    if (!p.name) throw new Error('Each split part needs a name.')
    if (!(p.amount > 0)) throw new Error(`Split part "${p.name}" needs an amount above 0.`)
  }
  const tot = round2(parts.reduce((t, p) => t + p.amount, 0))
  if (tot - amount > 0.005) throw new Error(`The split parts come to ₹${tot.toLocaleString('en-IN')}, more than the entry's ₹${amount.toLocaleString('en-IN')}.`)
  return parts
}

function cleanValues(v: Row): Row {
  const entry_date = String(v?.entry_date || v?.date || '').slice(0, 10)
  if (!ISO.test(entry_date)) throw new Error('Pick the transaction date.')
  // The ledger is optional — a party typed by hand is enough. One of the two is needed.
  const party = String(v?.party || '').trim()
  const side = String(v?.side || '').toLowerCase()
  if (side !== 'dr' && side !== 'cr') throw new Error('Choose Dr (cash in) or Cr (cash out).')
  const amount = round2(n(v?.amount))
  if (!(amount > 0)) throw new Error('Enter an amount above 0.')
  const party_name = String(v?.party_name || '').replace(/\s+/g, ' ').trim() || null
  if (!party && !party_name) throw new Error('Choose the ledger or type the party.')
  const against_cash_id = side === 'cr' && n(v?.against_cash_id) > 0 ? n(v.against_cash_id) : null
  const against_part = against_cash_id ? String(v?.against_part || '').trim() || null : null
  return { entry_date, party, party_name, side, amount, narration: String(v?.narration || '').trim() || null, splits: cleanSplits(v?.splits, amount), against_cash_id, against_part }
}

// A part saved before parts had keys reads with one from its place (i0, i1…) — the
// stored row is not touched; the next save of that entry writes the same key.
const splitsOf = (r: Row | undefined): CashSplit[] => {
  try {
    return (r?.splits ? (JSON.parse(String(r.splits)) as CashSplit[]) : []).map((p, i) => ({ ...p, key: p.key || `i${i}` }))
  } catch {
    return []
  }
}

// Paid so far against each part of these receipts: `${cashId}|${key}` -> total.
async function paidOnParts(cashIds: number[], exceptId?: number): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!cashIds.length) return out
  const rows = toPlain(
    await getClient().execute({
      sql: `SELECT against_cash_id, against_part, SUM(amount) AS paid FROM cash_register
             WHERE against_cash_id IN (${cashIds.map(() => '?').join(',')}) AND id <> ? GROUP BY against_cash_id, against_part`,
      args: [...cashIds, n(exceptId)]
    })
  )
  for (const r of rows) out.set(`${n(r.against_cash_id)}|${String(r.against_part)}`, round2(n(r.paid)))
  return out
}

// A token may only go against a part of a cash receipt of the same company, and never past what is left on it.
async function checkAgainst(cid: number, v: Row, selfId?: number): Promise<void> {
  if (!v.against_cash_id) return
  const head = toPlain(await getClient().execute({ sql: 'SELECT * FROM cash_register WHERE id = ?', args: [v.against_cash_id] }))[0]
  if (!head || n(head.company_id) !== cid || head.side !== 'dr') throw new Error('That received entry is no longer there.')
  const paidMap = await paidOnParts([v.against_cash_id], selfId)
  const paidAll = round2([...paidMap.values()].reduce((t, x) => t + x, 0))
  const leftAll = round2(n(head.amount) - paidAll)
  if (v.amount - leftAll > 0.005) throw new Error(`Only ₹${leftAll.toLocaleString('en-IN')} is left on this receipt (₹${n(head.amount).toLocaleString('en-IN')} received, ₹${paidAll.toLocaleString('en-IN')} paid).`)
  // Against the receipt as a whole — no party's part named.
  if (!v.against_part) return
  const part = splitsOf(head).find((p) => p.key === v.against_part)
  if (!part) throw new Error('That part of the received entry is no longer there.')
  const paid = (await paidOnParts([v.against_cash_id], selfId)).get(`${v.against_cash_id}|${part.key}`) || 0
  const left = round2(n(part.amount) - paid)
  if (v.amount - left > 0.005) throw new Error(`Only ₹${left.toLocaleString('en-IN')} is left on ${part.name}'s part (₹${n(part.amount).toLocaleString('en-IN')}, ₹${paid.toLocaleString('en-IN')} paid).`)
}

// An edit of a receipt may not drop a part already paid against, nor cut it below what is paid.
async function checkPartsKept(id: number, splits: CashSplit[], side?: string, amount?: number): Promise<void> {
  const paid = await paidOnParts([id])
  const paidAll = round2([...paid.values()].reduce((t, x) => t + x, 0))
  if (paidAll > 0.004 && side && side !== 'dr') throw new Error(`₹${paidAll.toLocaleString('en-IN')} is paid against this receipt — it must stay cash in.`)
  if (paidAll > 0.004 && amount !== undefined && paidAll - amount > 0.005) throw new Error(`₹${paidAll.toLocaleString('en-IN')} is paid against this receipt — its amount cannot go below that.`)
  const old = splitsOf(toPlain(await getClient().execute({ sql: 'SELECT splits FROM cash_register WHERE id = ?', args: [id] }))[0])
  for (const p of old) {
    const got = paid.get(`${id}|${p.key}`) || 0
    if (got <= 0.004) continue
    const now = splits.find((x) => x.key === p.key)
    if (!now) throw new Error(`${p.name}'s part has ₹${got.toLocaleString('en-IN')} paid against it — it cannot be removed.`)
    if (got - n(now.amount) > 0.005) throw new Error(`${p.name}'s part has ₹${got.toLocaleString('en-IN')} paid against it — it cannot go below that.`)
  }
}

/** Parts of cash receipts with something still to pay — for a cash-out to go against. */
export async function listOpenCashParts(args: { companyId?: number; exceptId?: number } = {}): Promise<Row[]> {
  await ensure()
  const cid = Number(args.companyId) || getActiveCompanyId()
  const heads = toPlain(
    await getClient().execute({ sql: `SELECT * FROM cash_register WHERE company_id = ? AND side = 'dr' ORDER BY entry_date DESC, id DESC`, args: [cid] })
  )
  const paid = await paidOnParts(heads.map((h) => n(h.id)), n(args.exceptId))
  const mine = n(args.exceptId)
    ? toPlain(await getClient().execute({ sql: 'SELECT against_cash_id, against_part FROM cash_register WHERE id = ?', args: [n(args.exceptId)] }))[0]
    : undefined
  const out: Row[] = []
  for (const h of heads) {
    const parts = splitsOf(h)
    if (!parts.length) {
      const got = round2([...paid.entries()].filter(([k]) => k.startsWith(`${n(h.id)}|`)).reduce((t, [, x]) => t + x, 0))
      const left = round2(n(h.amount) - got)
      const isMine = mine && n(mine.against_cash_id) === n(h.id)
      if (left > 0.004 || isMine) out.push({ cash_id: n(h.id), key: '', name: h.party_name || h.party, amount: n(h.amount), paid: got, left, entry_date: h.entry_date, from: h.party_name || h.party })
      continue
    }
    for (const p of parts) {
      if (!p.key) continue
      const got = paid.get(`${n(h.id)}|${p.key}`) || 0
      const left = round2(n(p.amount) - got)
      const isMine = mine && n(mine.against_cash_id) === n(h.id) && String(mine.against_part) === p.key
      if (left > 0.004 || isMine) {
        out.push({ cash_id: n(h.id), key: p.key, name: p.name, amount: n(p.amount), paid: got, left, entry_date: h.entry_date, from: h.party_name || h.party })
      }
    }
  }
  return out
}

// A typed party joins the company's list, once (case ignored).
async function rememberParty(cid: number, name: string | null): Promise<void> {
  if (name) await getClient().execute({ sql: 'INSERT OR IGNORE INTO cash_parties (company_id, name) VALUES (?, ?)', args: [cid, name] })
}

/** The company's typed parties, A→Z — offered as the Party field is typed. */
export async function listCashParties(args: { companyId?: number } = {}): Promise<string[]> {
  await ensure()
  const cid = Number(args.companyId) || getActiveCompanyId()
  return toPlain(await getClient().execute({ sql: 'SELECT name FROM cash_parties WHERE company_id = ? ORDER BY name COLLATE NOCASE', args: [cid] })).map((r) => String(r.name))
}

// The period's entries, the balance brought forward and each entry's links.
export async function listCashRegister(args: { companyId?: number; from?: string; to?: string } = {}): Promise<Row> {
  await ensure()
  const c = getClient()
  const cid = Number(args.companyId) || getActiveCompanyId()
  const from = args.from && ISO.test(args.from) ? args.from : null
  const to = args.to && ISO.test(args.to) ? args.to : null
  const opening = from
    ? n(
        toPlain(
          await c.execute({
            sql: `SELECT COALESCE(SUM(CASE WHEN side = 'dr' THEN amount ELSE -amount END), 0) AS b FROM cash_register WHERE company_id = ? AND entry_date < ?`,
            args: [cid, from]
          })
        )[0]?.b
      )
    : 0
  const conds = ['company_id = ?']
  const qa: (string | number)[] = [cid]
  if (from) {
    conds.push('entry_date >= ?')
    qa.push(from)
  }
  if (to) {
    conds.push('entry_date <= ?')
    qa.push(to)
  }
  const rows = toPlain(await c.execute({ sql: `SELECT * FROM cash_register WHERE ${conds.join(' AND ')} ORDER BY entry_date, id`, args: qa }))
  const links = rows.length
    ? toPlain(
        await c.execute({
          sql: `SELECT l.cash_id, je.id, je.entry_date, je.vch_type, je.vch_no, je.narration, je.order_id, je.sale_id, je.payment_id,
                       (SELECT SUM(dr) FROM journal_lines WHERE entry_id = je.id) AS amount
                  FROM cash_register_links l JOIN journal_entries je ON je.id = l.entry_id
                 WHERE l.cash_id IN (${rows.map((r) => Number(r.id)).join(',')})
                 ORDER BY je.entry_date, je.id`,
          args: []
        })
      )
    : []
  const byCash = new Map<number, Row[]>()
  for (const l of links) byCash.set(n(l.cash_id), [...(byCash.get(n(l.cash_id)) || []), l])
  // TOKENS: cash paid out against each part of a receipt — read whatever their dates.
  const ids = rows.map((r) => n(r.id))
  const tokens = ids.length
    ? toPlain(
        await c.execute({
          sql: `SELECT id, entry_date, amount, party, party_name, narration, against_cash_id, against_part FROM cash_register
                 WHERE against_cash_id IN (${ids.map(() => '?').join(',')}) ORDER BY entry_date, id`,
          args: ids
        })
      )
    : []
  const paymentsOf = new Map<number, Row[]>()
  for (const t of tokens) paymentsOf.set(n(t.against_cash_id), [...(paymentsOf.get(n(t.against_cash_id)) || []), t])
  const tokensOf = new Map<string, Row[]>()
  for (const t of tokens) {
    const k = `${n(t.against_cash_id)}|${String(t.against_part)}`
    tokensOf.set(k, [...(tokensOf.get(k) || []), { id: n(t.id), entry_date: t.entry_date, amount: n(t.amount) }])
  }
  // A token's own receipt and part, for the line under it.
  const againstIds = [...new Set(rows.map((r) => n(r.against_cash_id)).filter((x) => x > 0))]
  const againstHeads = againstIds.length
    ? toPlain(await c.execute({ sql: `SELECT id, entry_date, party, party_name, splits FROM cash_register WHERE id IN (${againstIds.map(() => '?').join(',')})`, args: againstIds }))
    : []
  const headOf = new Map(againstHeads.map((h) => [n(h.id), h]))
  return {
    opening: round2(opening),
    rows: rows.map((r) => {
      const splits = splitsOf(r)
      const withPaid = splits.map((p) => {
        const tk = p.key ? tokensOf.get(`${n(r.id)}|${p.key}`) || [] : []
        const paid = round2(tk.reduce((t, x) => t + n(x.amount), 0))
        return { ...p, tokens: tk, paid, left: round2(n(p.amount) - paid) }
      })
      const ah = r.against_cash_id ? headOf.get(n(r.against_cash_id)) : undefined
      const ap = ah ? splitsOf(ah).find((p) => p.key === r.against_part) : undefined
      const against = ah ? { cash_id: n(ah.id), entry_date: ah.entry_date, from: ah.party_name || ah.party, part: r.against_part ? ap?.name || '(part removed)' : null } : null
      // PAYMENTS made out of this receipt (any date), each with the party's part it went against.
      const payments = (paymentsOf.get(n(r.id)) || []).map((t) => ({
        id: n(t.id),
        entry_date: t.entry_date,
        amount: n(t.amount),
        party: t.party,
        party_name: t.party_name,
        narration: t.narration,
        part_key: t.against_part || null,
        part: t.against_part ? splits.find((p) => p.key === t.against_part)?.name || '(part removed)' : null
      }))
      const paid_total = round2(payments.reduce((t, x) => t + x.amount, 0))
      return { ...r, amount: n(r.amount), splits: withPaid, links: byCash.get(n(r.id)) || [], against, payments, paid_total, left_total: round2(n(r.amount) - paid_total) }
    })
  }
}

export async function createCashEntry(values: Row): Promise<{ id: number }> {
  await ensure()
  const v = cleanValues(values)
  const cid = Number(values?.company_id) || getActiveCompanyId()
  await checkAgainst(cid, v)
  const r = await getClient().execute({
    sql: `INSERT INTO cash_register (company_id, entry_date, party, party_name, side, amount, narration, splits, against_cash_id, against_part, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [cid, v.entry_date, v.party, v.party_name, v.side, v.amount, v.narration, v.splits.length ? JSON.stringify(v.splits) : null, v.against_cash_id, v.against_part, getCurrentUser().username || null]
  })
  await rememberParty(cid, v.party_name)
  for (const p of v.splits) await rememberParty(cid, p.name)
  return { id: Number(r.lastInsertRowid) }
}

export async function updateCashEntry(id: number, values: Row): Promise<{ id: number }> {
  await ensure()
  const v = cleanValues(values)
  const head = toPlain(await getClient().execute({ sql: 'SELECT company_id FROM cash_register WHERE id = ?', args: [Number(id)] }))[0]
  if (!head) throw new Error('That cash entry is no longer there.')
  if (v.against_cash_id === Number(id)) throw new Error('An entry cannot be paid against itself.')
  await checkPartsKept(Number(id), v.side === 'dr' ? v.splits : [], v.side, v.amount)
  await checkAgainst(n(head.company_id), v, Number(id))
  await getClient().execute({
    sql: `UPDATE cash_register SET entry_date = ?, party = ?, party_name = ?, side = ?, amount = ?, narration = ?, splits = ?, against_cash_id = ?, against_part = ?, updated_at = datetime('now') WHERE id = ?`,
    args: [v.entry_date, v.party, v.party_name, v.side, v.amount, v.narration, v.splits.length ? JSON.stringify(v.splits) : null, v.against_cash_id, v.against_part, Number(id)]
  })
  await rememberParty(n(head.company_id), v.party_name)
  for (const p of v.splits) await rememberParty(n(head.company_id), p.name)
  return { id: Number(id) }
}

export async function deleteCashEntry(id: number): Promise<{ id: number }> {
  await ensure()
  const mapped = n(toPlain(await getClient().execute({ sql: 'SELECT COUNT(*) AS k FROM cash_register WHERE against_cash_id = ?', args: [Number(id)] }))[0]?.k)
  if (mapped) throw new Error(`${mapped} payment${mapped === 1 ? ' is' : 's are'} mapped against this entry's parts — delete those or take them off first.`)
  // A fresh getClient() inside: it hands back the transaction's client.
  await withDbTransaction(async () => {
    await getClient().execute({ sql: 'DELETE FROM cash_register_links WHERE cash_id = ?', args: [Number(id)] })
    await getClient().execute({ sql: 'DELETE FROM cash_register WHERE id = ?', args: [Number(id)] })
  })
  return { id: Number(id) }
}

// Link one or more posted vouchers to an entry — of the entry's own company.
export async function linkCashVouchers(id: number, entryIds: number[]): Promise<{ linked: number }> {
  await ensure()
  const c = getClient()
  const head = toPlain(await c.execute({ sql: 'SELECT company_id FROM cash_register WHERE id = ?', args: [Number(id)] }))[0]
  if (!head) throw new Error('That cash entry is no longer there.')
  const ids = [...new Set((entryIds || []).map(Number).filter((x) => x > 0))]
  if (!ids.length) return { linked: 0 }
  const ok = toPlain(
    await c.execute({ sql: `SELECT id FROM journal_entries WHERE company_id = ? AND id IN (${ids.join(',')})`, args: [n(head.company_id)] })
  ).map((r) => n(r.id))
  if (ok.length !== ids.length) throw new Error('A voucher picked is not in this company’s books.')
  let linked = 0
  for (const e of ok) {
    const r = await c.execute({ sql: 'INSERT OR IGNORE INTO cash_register_links (cash_id, entry_id) VALUES (?, ?)', args: [Number(id), e] })
    linked += r.rowsAffected
  }
  return { linked }
}

export async function unlinkCashVoucher(id: number, entryId: number): Promise<{ id: number }> {
  await ensure()
  await getClient().execute({ sql: 'DELETE FROM cash_register_links WHERE cash_id = ? AND entry_id = ?', args: [Number(id), Number(entryId)] })
  return { id: Number(id) }
}

// What the link picker offers: this company's vouchers in a date window,
// narrowed by a search over the number, narration, ledgers and amount.
export async function cashVoucherChoices(args: { companyId?: number; from?: string; to?: string; q?: string } = {}): Promise<Row[]> {
  const c = getClient()
  const cid = Number(args.companyId) || getActiveCompanyId()
  const to = args.to && ISO.test(args.to) ? args.to : todayISO()
  const from = args.from && ISO.test(args.from) ? args.from : to
  const rows = toPlain(
    await c.execute({
      sql: `SELECT je.id, je.entry_date, je.vch_type, je.vch_no, je.narration, je.order_id, je.sale_id, je.payment_id,
                   (SELECT SUM(dr) FROM journal_lines WHERE entry_id = je.id) AS amount,
                   (SELECT GROUP_CONCAT(nm, ', ') FROM (SELECT a.name AS nm FROM journal_lines jl JOIN ledger_accounts a ON a.id = jl.account_id
                      WHERE jl.entry_id = je.id AND jl.dr > 0 ORDER BY jl.dr DESC)) AS dr_accounts,
                   (SELECT GROUP_CONCAT(nm, ', ') FROM (SELECT a.name AS nm FROM journal_lines jl JOIN ledger_accounts a ON a.id = jl.account_id
                      WHERE jl.entry_id = je.id AND jl.cr > 0 ORDER BY jl.cr DESC)) AS cr_accounts
              FROM journal_entries je
             WHERE je.company_id = ? AND je.entry_date >= ? AND je.entry_date <= ?
             ORDER BY je.entry_date DESC, je.id DESC
             LIMIT 2000`,
      args: [cid, from, to]
    })
  )
  const q = String(args.q || '').trim().toLowerCase()
  if (!q) return rows.slice(0, 300)
  const qNum = Number(q.replace(/[₹,\s]/g, ''))
  return rows
    .filter((r) => {
      if (Number.isFinite(qNum) && qNum > 0 && Math.abs(n(r.amount) - qNum) < 0.005) return true
      return [r.vch_no, r.vch_type, r.narration, r.dr_accounts, r.cr_accounts].some((f) => String(f || '').toLowerCase().includes(q))
    })
    .slice(0, 300)
}
