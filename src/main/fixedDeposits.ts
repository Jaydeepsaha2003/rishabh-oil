import type { ResultSet } from '@libsql/client'
import { getClient, todayISO } from './db'
import { getActiveCompanyId } from './company'
import { withDbTransaction } from './dbTransaction'
import { getCurrentUser } from './currentUser'
import { hashPassword, verifyPassword } from './auth'
import { groupsUnder } from './ledgerGroups'
import { getSetting, setSetting } from './repos'

// ---------------------------------------------------------------------------
// FIXED DEPOSITS, and the LCs they secure.
//
// An LC asks for an FD as security; tracking afterwards whether that FD is
// still held, matured, or free again was the hard part. Here an FD is its own
// record (bank, number, amount, term, rate), and a LIEN marks part or all of
// it against one LC. Free = amount − liens still in force.
//
// A lien is in force until it is released by hand, or its LC is finished —
// repaid or preclosed (preclosed_date) or rejected. That is read live off the
// LC, never stored, so a lien cannot be left frozen by an LC closed elsewhere.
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
const iso = (v: unknown): string => String(v || '').slice(0, 10)
const daysBetween = (a: string, b: string): number => Math.round((new Date(`${b}T00:00:00`).getTime() - new Date(`${a}T00:00:00`).getTime()) / 86400000)

let ready = false
// The table was made long ago and never used; its new columns and the lien
// table are added here, once per start, without touching a row.
async function ensureFd(): Promise<void> {
  if (ready) return
  const c = getClient()
  await c.execute(`CREATE TABLE IF NOT EXISTS fixed_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL DEFAULT 1,
    fd_no TEXT NOT NULL,
    bank TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    start_date TEXT,
    maturity_date TEXT,
    interest_pct REAL NOT NULL DEFAULT 0,
    lien_status TEXT NOT NULL DEFAULT 'free',
    facility_id INTEGER,
    lc_id INTEGER,
    note TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)
  const have = new Set(toPlain(await c.execute('PRAGMA table_info(fixed_deposits)')).map((r) => String(r.name)))
  for (const [col, type] of [
    ['bank_kind', 'TEXT'], // 'own' or 'lc' — which list the bank came from
    ['interest_payout', 'TEXT'], // 'cumulative' (default) or 'payout'
    ['maturity_amount', 'REAL'], // the bank's own figure, when keyed
    ['closed_date', 'TEXT'],
    ['closed_amount', 'REAL'],
    ['auto_renew', 'TEXT'] // null, 'interest' (principal + interest) or 'principal'
  ]) {
    if (!have.has(col)) await c.execute(`ALTER TABLE fixed_deposits ADD COLUMN ${col} ${type}`)
  }
  await c.execute(`CREATE TABLE IF NOT EXISTS fd_liens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fd_id INTEGER NOT NULL,
    lc_id INTEGER NOT NULL,
    amount REAL NOT NULL DEFAULT 0,
    marked_date TEXT,
    released_date TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)
  // What happened to an FD in its life: a part released, the whole encashed, a
  // renewal — and the bank vouchers each one is tied to (fd_movement_entries).
  await c.execute(`CREATE TABLE IF NOT EXISTS fd_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fd_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    move_date TEXT NOT NULL,
    principal REAL NOT NULL DEFAULT 0,
    interest REAL NOT NULL DEFAULT 0,
    tds REAL NOT NULL DEFAULT 0,
    auto INTEGER NOT NULL DEFAULT 0,
    before_json TEXT,
    after_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)
  await c.execute('CREATE INDEX IF NOT EXISTS idx_fd_movements_fd ON fd_movements(fd_id)')
  await c.execute(`CREATE TABLE IF NOT EXISTS fd_movement_entries (
    entry_id INTEGER PRIMARY KEY,
    movement_id INTEGER NOT NULL
  )`)
  await c.execute('CREATE INDEX IF NOT EXISTS idx_fd_liens_fd ON fd_liens(fd_id)')
  await c.execute('CREATE INDEX IF NOT EXISTS idx_fd_liens_lc ON fd_liens(lc_id)')
  ready = true
}

/** What the FD comes to at maturity: the bank's figure if keyed, else worked out (quarterly compounding, or the principal back when interest is paid out). */
function maturityValue(fd: Row): number {
  if (n(fd.maturity_amount) > 0) return round2(n(fd.maturity_amount))
  const p = n(fd.amount)
  const s = iso(fd.start_date)
  const m = iso(fd.maturity_date)
  if (!s || !m || m <= s || String(fd.interest_payout || 'cumulative') === 'payout') return round2(p)
  const quarters = daysBetween(s, m) / (365 / 4)
  return round2(p * Math.pow(1 + n(fd.interest_pct) / 400, quarters))
}

/** Interest run up to today (same basis), for an FD still held. */
function accruedToday(fd: Row): number {
  const s = iso(fd.start_date)
  const m = iso(fd.maturity_date)
  const today = todayISO()
  if (!s || today <= s) return 0
  const end = m && m < today ? m : today
  const p = n(fd.amount)
  if (String(fd.interest_payout || 'cumulative') === 'payout') return round2((p * n(fd.interest_pct) * daysBetween(s, end)) / 36500)
  return round2(p * Math.pow(1 + n(fd.interest_pct) / 400, daysBetween(s, end) / (365 / 4)) - p)
}

// A lien is in force until released by hand or its LC is finished.
function lienState(l: Row): { active: boolean; released_on: string | null; why: string } {
  if (l.released_date) return { active: false, released_on: iso(l.released_date), why: 'released' }
  // Its LC was deleted: nothing is held any more.
  if (l.lc_row_id == null) return { active: false, released_on: null, why: 'LC deleted' }
  if (String(l.lc_workflow || '') === 'rejected') return { active: false, released_on: null, why: 'LC rejected' }
  if (l.lc_closed) return { active: false, released_on: iso(l.lc_closed), why: 'LC closed' }
  return { active: true, released_on: null, why: '' }
}

const LIEN_SQL = `SELECT f.*, l.id AS lc_row_id, l.lc_no, l.bank AS lc_bank, l.amount AS lc_amount, l.expiry_date AS lc_maturity,
                         l.preclosed_date AS lc_closed, l.workflow_status AS lc_workflow, l.margin_pct AS lc_margin_pct,
                         ROUND(CASE WHEN COALESCE(l.margin_pct, 0) > 0 THEN l.amount * l.margin_pct / 100 +
                           COALESCE((SELECT SUM(p.amount * (p.margin_pct - COALESCE(l.margin_pct, 0)) / 100) FROM lc_parts p
                                      WHERE p.lc_id = l.id AND p.margin_pct IS NOT NULL), 0) ELSE l.amount END, 2) AS lc_margin
                    FROM fd_liens f LEFT JOIN letters_of_credit l ON l.id = f.lc_id`

const addDays = (d: string, k: number): string => {
  const x = new Date(`${d}T00:00:00`)
  x.setDate(x.getDate() + k)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}
const snap = (fd: Row): string =>
  JSON.stringify({ fd_no: fd.fd_no, amount: n(fd.amount), start_date: iso(fd.start_date), maturity_date: iso(fd.maturity_date), interest_pct: n(fd.interest_pct), maturity_amount: fd.maturity_amount ?? null })

/** Put the FD on its new term and keep the old one in its history. False when it was already renewed. */
async function writeRenewal(fd: Row, next: Row, auto: boolean): Promise<boolean> {
  const c = getClient()
  // The old maturity in the WHERE: two people opening the page at once renew it once.
  const r = await c.execute({
    sql: `UPDATE fixed_deposits SET fd_no = ?, amount = ?, start_date = ?, maturity_date = ?, interest_pct = ?, maturity_amount = ?
           WHERE id = ? AND maturity_date = ? AND closed_date IS NULL`,
    args: [next.fd_no, next.amount, next.start_date, next.maturity_date, next.interest_pct, next.maturity_amount ?? null, n(fd.id), fd.maturity_date]
  })
  if (!r.rowsAffected) return false
  await c.execute({
    sql: `INSERT INTO fd_movements (fd_id, kind, move_date, principal, interest, auto, before_json, after_json) VALUES (?, 'renew', ?, ?, ?, ?, ?, ?)`,
    args: [n(fd.id), next.start_date, next.amount, round2(maturityValue(fd) - n(fd.amount)), auto ? 1 : 0, snap(fd), snap(next)]
  })
  return true
}

// AUTO RENEWAL, only for an FD it was switched on for: on its maturity day it
// starts again for the same number of days at the same rate. Done when the FDs
// are read, so it needs no scheduler; terms missed meanwhile are caught up.
async function renewDue(cid: number): Promise<void> {
  const due = async (): Promise<Row[]> =>
    toPlain(
      await getClient().execute({
        sql: `SELECT * FROM fixed_deposits WHERE company_id = ? AND active = 1 AND closed_date IS NULL
                 AND auto_renew IN ('interest', 'principal') AND maturity_date > start_date AND maturity_date <= ?`,
        args: [cid, todayISO()]
      })
    )
  if (!(await due()).length) return
  await withDbTransaction(async () => {
    for (const row of await due()) {
      let fd = row
      while (iso(fd.maturity_date) <= todayISO()) {
        const start = iso(fd.maturity_date)
        const next = {
          ...fd,
          amount: fd.auto_renew === 'interest' ? maturityValue(fd) : n(fd.amount),
          start_date: start,
          maturity_date: addDays(start, daysBetween(iso(fd.start_date), start)),
          maturity_amount: null
        }
        if (!(await writeRenewal(fd, next, true))) break
        fd = next
      }
    }
  })
}

/** Every FD of the company, with its liens and where it stands today. */
export async function listFds(): Promise<Row[]> {
  await ensureFd()
  const cid = getActiveCompanyId()
  await renewDue(cid)
  const c = getClient()
  const moves = toPlain(
    await c.execute({ sql: 'SELECT * FROM fd_movements WHERE fd_id IN (SELECT id FROM fixed_deposits WHERE company_id = ?) ORDER BY id', args: [cid] })
  )
  const linked = await creditsOf(
    toPlain(
      await c.execute({
        sql: `SELECT e.entry_id, e.movement_id FROM fd_movement_entries e JOIN fd_movements m ON m.id = e.movement_id
               WHERE m.fd_id IN (SELECT id FROM fixed_deposits WHERE company_id = ?)`,
        args: [cid]
      })
    )
  )
  const fds = toPlain(await c.execute({ sql: 'SELECT * FROM fixed_deposits WHERE company_id = ? AND active = 1 ORDER BY COALESCE(maturity_date, start_date), id', args: [cid] }))
  const liens = toPlain(await c.execute({ sql: `${LIEN_SQL} WHERE f.fd_id IN (SELECT id FROM fixed_deposits WHERE company_id = ?) ORDER BY f.marked_date, f.id`, args: [cid] }))
  const today = todayISO()
  // Held on each LC across every FD, against its margin — over it, a lien is flagged.
  const heldOnLc = new Map<number, number>()
  for (const l of liens) if (lienState(l).active) heldOnLc.set(n(l.lc_id), round2((heldOnLc.get(n(l.lc_id)) || 0) + n(l.amount)))
  return fds.map((fd) => {
    const mine = liens
      .filter((l) => n(l.fd_id) === n(fd.id))
      .map((l) => {
        const st = lienState(l)
        const over = st.active ? round2(Math.max(0, (heldOnLc.get(n(l.lc_id)) || 0) - n(l.lc_margin))) : 0
        return { ...l, ...st, amount: n(l.amount), over }
      })
    const held = round2(mine.filter((l) => l.active).reduce((t, l) => t + l.amount, 0))
    const movements = moves
      .filter((x) => n(x.fd_id) === n(fd.id))
      .map((x) => {
        const entries = linked.filter((e) => n(e.movement_id) === n(x.id))
        const before = x.before_json ? JSON.parse(String(x.before_json)) : null
        // What the bank should have credited: the money that left the FD.
        const expected =
          x.kind === 'renew' ? round2(Math.max(0, n(before?.amount) + n(x.interest) - n(x.principal))) : round2(n(x.principal) + n(x.interest) - n(x.tds))
        return { ...x, before, after: x.after_json ? JSON.parse(String(x.after_json)) : null, entries, expected, credited: round2(entries.reduce((t, e) => t + n(e.bank_amount), 0)) }
      })
    const m = iso(fd.maturity_date)
    const left = m ? daysBetween(today, m) : null
    const status = fd.closed_date ? 'closed' : left != null && left < 0 ? 'matured' : left != null && left <= 30 ? 'maturing' : 'active'
    return {
      ...fd,
      liens: mine,
      movements,
      lien_amount: held,
      free_amount: round2(Math.max(0, n(fd.amount) - held)),
      lien_lcs: mine.filter((l) => l.active).length,
      days_left: left,
      status,
      maturity_value: maturityValue(fd),
      accrued: fd.closed_date ? 0 : accruedToday(fd)
    }
  })
}

/** Add or change an FD. The number is unique within the company. */
export async function saveFd(v: Row): Promise<{ id: number }> {
  await ensureFd()
  const c = getClient()
  const cid = getActiveCompanyId()
  const id = n(v.id)
  const fdNo = String(v.fd_no || '').trim()
  const bank = String(v.bank || '').trim()
  const amount = round2(n(v.amount))
  const start = iso(v.start_date)
  const maturity = iso(v.maturity_date)
  if (!fdNo) throw new Error('FD No is required')
  if (!bank) throw new Error('Pick the bank the FD is with')
  if (!(amount > 0)) throw new Error('Enter the FD amount')
  if (!start) throw new Error('Enter the date the FD was made')
  if (!maturity) throw new Error('Enter the maturity date')
  if (maturity <= start) throw new Error('Maturity must be after the start date')
  const dup = (await c.execute({ sql: 'SELECT id FROM fixed_deposits WHERE company_id = ? AND active = 1 AND UPPER(TRIM(fd_no)) = UPPER(?) AND id <> ?', args: [cid, fdNo, id] })).rows[0]
  if (dup) throw new Error(`FD ${fdNo} is already recorded`)
  if (id) {
    // Never below what is already held against LCs.
    const fd = (await listFds()).find((x) => n(x.id) === id)
    if (!fd) throw new Error('That FD no longer exists')
    if (amount < n(fd.lien_amount) - 0.004) throw new Error(`${fdNo} has Rs ${n(fd.lien_amount).toFixed(2)} under lien — the amount cannot go below that`)
  }
  const args = [
    fdNo,
    bank,
    v.bank_kind === 'lc' ? 'lc' : 'own',
    amount,
    start,
    maturity,
    round2(n(v.interest_pct)),
    v.interest_payout === 'payout' ? 'payout' : 'cumulative',
    n(v.maturity_amount) > 0 ? round2(n(v.maturity_amount)) : null,
    v.note ? String(v.note).trim() : null,
    v.auto_renew === 'interest' || v.auto_renew === 'principal' ? v.auto_renew : null
  ]
  if (id) {
    await c.execute({
      sql: `UPDATE fixed_deposits SET fd_no = ?, bank = ?, bank_kind = ?, amount = ?, start_date = ?, maturity_date = ?, interest_pct = ?,
                   interest_payout = ?, maturity_amount = ?, note = ?, auto_renew = ? WHERE id = ? AND company_id = ?`,
      args: [...args, id, cid]
    })
    return { id }
  }
  const res = await c.execute({
    sql: `INSERT INTO fixed_deposits (fd_no, bank, bank_kind, amount, start_date, maturity_date, interest_pct, interest_payout, maturity_amount, note, auto_renew, company_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [...args, cid]
  })
  return { id: Number(res.lastInsertRowid) }
}

/** Close (encash) an FD — refused while any of it is under lien. Record only; no voucher. */
export async function closeFd(id: number, v: { date?: string; amount?: number | string; note?: string }): Promise<{ id: number }> {
  const fd = (await listFds()).find((x) => n(x.id) === n(id))
  if (!fd) throw new Error('That FD no longer exists')
  if (n(fd.lien_amount) > 0.004) throw new Error(`${fd.fd_no} still secures ${fd.lien_lcs} LC${fd.lien_lcs === 1 ? '' : 's'} — release the lien first`)
  const date = iso(v.date) || todayISO()
  await getClient().execute({
    sql: 'UPDATE fixed_deposits SET closed_date = ?, closed_amount = ?, note = COALESCE(?, note) WHERE id = ?',
    args: [date, n(v.amount) > 0 ? round2(n(v.amount)) : null, v.note ? String(v.note).trim() : null, n(id)]
  })
  return { id: n(id) }
}

/** The liens a release took off go back on when it is undone. */
async function relien(beforeJson: unknown): Promise<void> {
  for (const id of (beforeJson ? JSON.parse(String(beforeJson)).liens : null) || [])
    await getClient().execute({ sql: 'UPDATE fd_liens SET released_date = NULL WHERE id = ?', args: [n(id)] })
}

export async function reopenFd(id: number): Promise<{ id: number }> {
  await ensureFd()
  return withDbTransaction(async () => {
    const c = getClient()
    for (const m of toPlain(await c.execute({ sql: "SELECT before_json FROM fd_movements WHERE fd_id = ? AND kind = 'close'", args: [n(id)] }))) await relien(m.before_json)
    await c.execute({ sql: "DELETE FROM fd_movement_entries WHERE movement_id IN (SELECT id FROM fd_movements WHERE fd_id = ? AND kind = 'close')", args: [n(id)] })
    await c.execute({ sql: "DELETE FROM fd_movements WHERE fd_id = ? AND kind = 'close'", args: [n(id)] })
    await c.execute({ sql: 'UPDATE fixed_deposits SET closed_date = NULL, closed_amount = NULL WHERE id = ?', args: [n(id)] })
    return { id: n(id) }
  })
}

/* -------------------------------------------------------------------------- */
/* Money back from an FD, squared up with the bank entries already in the books */
/* -------------------------------------------------------------------------- */
// The bank's credit is booked from its statement (principal to the FDR ledger,
// interest and TDS as vouchers of their own). So a release POSTS NOTHING — it is
// tied to those vouchers. A second posting would count the money twice.

/** Each voucher read as an FD credit: what reached the bank, and how much of it was principal, interest, TDS. */
async function creditsOf(rows: Row[]): Promise<Row[]> {
  const ids = [...new Set(rows.map((r) => n(r.entry_id)).filter(Boolean))]
  if (!ids.length) return []
  const banks = new Set([...(await groupsUnder('Bank Accounts')), ...(await groupsUnder('Bank OD A/c'))])
  const lines = toPlain(
    await getClient().execute(
      `SELECT je.id, je.entry_date, je.vch_type, je.vch_no, a.name, a.acc_group, jl.dr, jl.cr
         FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id JOIN ledger_accounts a ON a.id = jl.account_id
        WHERE je.id IN (${ids.join(',')})`
    )
  )
  const by = new Map<number, Row>()
  for (const l of lines) {
    const e = by.get(n(l.id)) || { entry_id: n(l.id), entry_date: iso(l.entry_date), vch_type: l.vch_type, vch_no: l.vch_no, bank: null, bank_amount: 0, principal: 0, interest: 0, tds: 0, against: [] }
    const name = String(l.name || '')
    const out = round2(n(l.cr) - n(l.dr))
    // Order matters: "TDS … ON FDR INTEREST" and "INTEREST RECEIVED ON FD" name the FD too,
    // and an FDR ledger sits in the Bank Accounts group.
    // Loan interest paid and TDS payable are other money: only TDS receivable and interest coming in count.
    const ofFd = /\bFDR?S?\b|FIXED DEPOSIT/i.test(name)
    const isTds = /\bTDS\b/i.test(name)
    const isInt = !isTds && /\bINTEREST\b/i.test(name)
    const kind = isTds ? (ofFd || /\bREC/i.test(name) ? 'tds' : '') : isInt ? (ofFd || out > 0 ? 'interest' : '') : ofFd ? 'principal' : banks.has(String(l.acc_group || '')) ? 'bank' : ''
    if (kind === 'bank') {
      e.bank = e.bank || name
      e.bank_amount = round2(e.bank_amount - out)
    } else {
      if (kind) e[kind] = round2(e[kind] + (kind === 'tds' ? -out : out))
      e.against.push(name)
    }
    by.set(n(l.id), e)
  }
  return rows.map((r) => ({ ...r, ...by.get(n(r.entry_id)) })).filter((r) => r.entry_date)
}

/** Bank vouchers a release can be tied to: near its date, not tied to another FD movement. */
export async function fdCreditChoices(v: { fd_id: number; date?: string; movement_id?: number }): Promise<Row[]> {
  await ensureFd()
  const cid = getActiveCompanyId()
  const date = iso(v.date) || todayISO()
  const fd = (await getClient().execute({ sql: 'SELECT bank FROM fixed_deposits WHERE id = ? AND company_id = ?', args: [n(v.fd_id), cid] })).rows[0] as unknown as Row | undefined
  if (!fd) throw new Error('That FD no longer exists')
  const ids = toPlain(
    await getClient().execute({
      sql: `SELECT je.id AS entry_id FROM journal_entries je
             WHERE je.company_id = ? AND je.entry_date BETWEEN ? AND ? AND UPPER(je.vch_type) IN ('RECEIPT', 'PAYMENT', 'CONTRA', 'JOURNAL')
               AND NOT EXISTS (SELECT 1 FROM fd_movement_entries x WHERE x.entry_id = je.id AND x.movement_id <> ?)`,
      args: [cid, addDays(date, -60), addDays(date, 45), n(v.movement_id)]
    })
  )
  const bank = String(fd.bank || '').trim().toUpperCase()
  return (await creditsOf(ids))
    .filter((e) => Math.abs(n(e.bank_amount)) > 0.004 && n(e.principal) >= 0)
    // An FD's own money (principal / interest / its TDS), or any other credit — kept apart on screen.
    .map((e) => ({ ...e, is_fd: Math.abs(n(e.principal)) + Math.abs(n(e.interest)) + Math.abs(n(e.tds)) > 0.004, same_bank: String(e.bank || '').trim().toUpperCase() === bank }) as Row)
    .filter((e) => e.is_fd || n(e.bank_amount) > 0)
    .sort((a, b) => Number(b.is_fd) - Number(a.is_fd) || Number(b.same_bank) - Number(a.same_bank) || String(a.entry_date).localeCompare(String(b.entry_date)) || n(a.entry_id) - n(b.entry_id))
}

async function tieEntries(movementId: number, entryIds: unknown): Promise<void> {
  const c = getClient()
  await c.execute({ sql: 'DELETE FROM fd_movement_entries WHERE movement_id = ?', args: [movementId] })
  for (const e of [...new Set((Array.isArray(entryIds) ? entryIds : []).map(n).filter(Boolean))]) {
    const own = (await c.execute({ sql: 'SELECT company_id FROM journal_entries WHERE id = ?', args: [e] })).rows[0]
    if (!own || n(own.company_id) !== getActiveCompanyId()) throw new Error('That bank entry is not in this company')
    if ((await c.execute({ sql: 'SELECT 1 FROM fd_movement_entries WHERE entry_id = ?', args: [e] })).rows.length) throw new Error('That bank entry is already tied to another FD release')
    await c.execute({ sql: 'INSERT INTO fd_movement_entries (entry_id, movement_id) VALUES (?, ?)', args: [e, movementId] })
  }
}

/** Part of an FD comes back (the rest carries on), or the whole of it — which closes it. */
export async function releaseFd(v: { id: number; date?: string; principal: number | string; interest?: number | string; tds?: number | string; entry_ids?: number[]; lien_ids?: number[] }): Promise<{ id: number; closed: boolean }> {
  return withDbTransaction(async () => {
    const fd = (await listFds()).find((x) => n(x.id) === n(v.id))
    if (!fd) throw new Error('That FD no longer exists')
    if (fd.closed_date) throw new Error(`${fd.fd_no} is already closed`)
    const date = iso(v.date) || todayISO()
    const principal = round2(n(v.principal))
    const interest = round2(n(v.interest))
    const tds = round2(n(v.tds))
    if (!(principal > 0)) throw new Error('Enter how much of the FD came back')
    if (interest < 0 || tds < 0) throw new Error('Interest and TDS cannot be negative')
    if (date > todayISO()) throw new Error('The release date cannot be in the future')
    if (date < iso(fd.start_date)) throw new Error(`${fd.fd_no}'s present term started on ${iso(fd.start_date)} — undo its renewal first to record an earlier release`)
    if (principal > n(fd.amount) + 0.004) throw new Error(`${fd.fd_no} holds only Rs ${n(fd.amount).toFixed(2)}`)
    // An FD held against an LC comes back when that LC falls due: its lien goes with the money.
    const off = (fd.liens as Row[]).filter((l) => l.active && (v.lien_ids || []).map(n).includes(n(l.id)))
    const free = round2(n(fd.amount) - n(fd.lien_amount) + off.reduce((t, l) => t + n(l.amount), 0))
    if (principal > free + 0.004) throw new Error(`Only Rs ${Math.max(0, free).toFixed(2)} of ${fd.fd_no} is free — tick the LC whose lien the bank released`)
    const whole = principal >= n(fd.amount) - 0.004
    const c = getClient()
    for (const l of off) await c.execute({ sql: 'UPDATE fd_liens SET released_date = ? WHERE id = ?', args: [date, n(l.id)] })
    const res = await c.execute({
      sql: 'INSERT INTO fd_movements (fd_id, kind, move_date, principal, interest, tds, before_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [n(fd.id), whole ? 'close' : 'part', date, principal, interest, tds, JSON.stringify({ ...JSON.parse(snap(fd)), liens: off.map((l) => n(l.id)) })]
    })
    await tieEntries(Number(res.lastInsertRowid), v.entry_ids)
    if (whole) await closeFd(n(fd.id), { date, amount: round2(principal + interest - tds) })
    // The bank's maturity figure was for the whole of it, so it no longer holds.
    else await c.execute({ sql: 'UPDATE fixed_deposits SET amount = ?, maturity_amount = NULL WHERE id = ?', args: [round2(n(fd.amount) - principal), n(fd.id)] })
    return { id: n(fd.id), closed: whole }
  })
}

/** Tie (or re-tie) bank vouchers to a release recorded earlier. */
export async function linkFdMovement(v: { movement_id: number; entry_ids: number[] }): Promise<{ id: number }> {
  return withDbTransaction(async () => {
    if (!(await listFds()).some((f) => (f.movements as Row[]).some((m) => n(m.id) === n(v.movement_id)))) throw new Error('That FD entry no longer exists')
    await tieEntries(n(v.movement_id), v.entry_ids)
    return { id: n(v.movement_id) }
  })
}

/** Renew by hand, on or after the maturity day. Its liens stay on it. */
export async function renewFd(v: Row): Promise<{ id: number }> {
  return withDbTransaction(async () => {
    const fd = (await listFds()).find((x) => n(x.id) === n(v.id))
    if (!fd) throw new Error('That FD no longer exists')
    if (fd.closed_date) throw new Error(`${fd.fd_no} is closed`)
    if (iso(fd.maturity_date) > todayISO()) throw new Error(`${fd.fd_no} matures on ${iso(fd.maturity_date)} — it can be renewed from that day`)
    const next = {
      fd_no: String(v.fd_no || fd.fd_no).trim(),
      amount: round2(n(v.amount)),
      start_date: iso(v.start_date) || iso(fd.maturity_date),
      maturity_date: iso(v.maturity_date),
      interest_pct: round2(n(v.interest_pct)),
      maturity_amount: n(v.maturity_amount) > 0 ? round2(n(v.maturity_amount)) : null
    }
    if (!(next.amount > 0)) throw new Error('Enter the renewed amount')
    if (next.start_date < iso(fd.maturity_date)) throw new Error('The new term cannot start before the old one matured')
    if (next.start_date > todayISO()) throw new Error('The new term cannot start in the future')
    if (!next.maturity_date || next.maturity_date <= next.start_date) throw new Error('The new maturity must be after the start date')
    if (next.amount < n(fd.lien_amount) - 0.004) throw new Error(`${fd.fd_no} has Rs ${n(fd.lien_amount).toFixed(2)} under lien — it cannot be renewed for less`)
    const dup = (await getClient().execute({ sql: 'SELECT id FROM fixed_deposits WHERE company_id = ? AND active = 1 AND UPPER(TRIM(fd_no)) = UPPER(?) AND id <> ?', args: [n(fd.company_id), next.fd_no, n(fd.id)] })).rows[0]
    if (dup) throw new Error(`FD ${next.fd_no} is already recorded`)
    if (!(await writeRenewal(fd, next, false))) throw new Error('It was renewed just now by someone else — refresh')
    return { id: n(fd.id) }
  })
}

/** Take back the latest release or renewal, putting the FD as it was. */
export async function undoFdMovement(movementId: number): Promise<{ id: number }> {
  return withDbTransaction(async () => {
    const fd = (await listFds()).find((f) => (f.movements as Row[]).some((m) => n(m.id) === n(movementId)))
    if (!fd) throw new Error('That FD entry no longer exists')
    const last = (fd.movements as Row[])[(fd.movements as Row[]).length - 1]
    if (n(last.id) !== n(movementId)) throw new Error('Undo the later entry of this FD first')
    if (last.kind === 'close') return reopenFd(n(fd.id))
    if (fd.closed_date) throw new Error(`${fd.fd_no} is closed — reopen it first`)
    const c = getClient()
    const b = last.before as Row
    if (last.kind === 'part') {
      await relien(last.before_json)
      await c.execute({ sql: 'UPDATE fixed_deposits SET amount = ?, maturity_amount = ? WHERE id = ?', args: [round2(n(fd.amount) + n(last.principal)), b.maturity_amount ?? null, n(fd.id)] })
    } else {
      if (n(b.amount) < n(fd.lien_amount) - 0.004) throw new Error(`${fd.fd_no} has Rs ${n(fd.lien_amount).toFixed(2)} under lien, more than it held before — release the lien first`)
      // Auto renewal goes off with it, or the FD would renew again at once.
      await c.execute({
        sql: 'UPDATE fixed_deposits SET fd_no = ?, amount = ?, start_date = ?, maturity_date = ?, interest_pct = ?, maturity_amount = ?, auto_renew = NULL WHERE id = ?',
        args: [b.fd_no, b.amount, b.start_date, b.maturity_date, b.interest_pct, b.maturity_amount ?? null, n(fd.id)]
      })
    }
    await c.execute({ sql: 'DELETE FROM fd_movement_entries WHERE movement_id = ?', args: [n(movementId)] })
    await c.execute({ sql: 'DELETE FROM fd_movements WHERE id = ?', args: [n(movementId)] })
    return { id: n(fd.id) }
  })
}

/**
 * Delete an FD recorded by mistake, with its liens (a lien is a record only —
 * it posts nothing). Refused only when an LC repayment / preclosure already
 * settled one of its liens: undo that first, as for the lien itself.
 */
// MOVE AN FD TO THE OTHER COMPANY. Anyone who may edit FDs can do it, confirmed
// with their own 4-digit PIN (users.fd_pin, hashed), set the first time.
async function myPin(): Promise<{ id: number; pin: string | null }> {
  const { id } = getCurrentUser()
  if (!id) throw new Error('Sign in to move an FD')
  const r = await getClient().execute({ sql: 'SELECT fd_pin FROM users WHERE id = ?', args: [id] })
  return { id, pin: r.rows[0]?.fd_pin ? String(r.rows[0].fd_pin) : null }
}
const fourDigits = (v: unknown): string => {
  const p = String(v ?? '').trim()
  if (!/^\d{4}$/.test(p)) throw new Error('The PIN is 4 digits')
  return p
}

/** Whether the signed-in user has set their FD PIN yet. */
export async function fdPinSet(): Promise<{ set: boolean }> {
  return { set: !!(await myPin()).pin }
}

/** The TDS % banks cut on FD interest, set per company under Fixed deposits. 0 = not set. */
const tdsKey = (): string => `fd_tds_pct_${getActiveCompanyId()}`
export async function fdTdsPct(): Promise<{ pct: number }> {
  return { pct: n(await getSetting(tdsKey())) }
}
export async function setFdTdsPct(v: { pct: number | string }): Promise<{ pct: number }> {
  const pct = Number(v.pct)
  if (!Number.isFinite(pct) || pct < 0 || pct >= 100) throw new Error('The TDS % must be from 0 to below 100')
  await setSetting(tdsKey(), String(round2(pct)))
  return { pct: round2(pct) }
}

/** Set (or change) the signed-in user's FD PIN. Changing needs the old one.
 * shortcut: a forgotten PIN has no reset screen — clear users.fd_pin for that user. */
export async function setFdPin(v: { pin: string; old_pin?: string }): Promise<{ set: true }> {
  const me = await myPin()
  if (me.pin && !verifyPassword(String(v.old_pin ?? ''), me.pin)) throw new Error('The old PIN is wrong')
  await getClient().execute({ sql: 'UPDATE users SET fd_pin = ? WHERE id = ?', args: [hashPassword(fourDigits(v.pin)), me.id] })
  return { set: true }
}

export async function moveFdCompany(v: { id: number; company_id: number; pin: string }): Promise<{ id: number; company_id: number }> {
  const me = await myPin()
  if (!me.pin) throw new Error('Set your 4-digit FD PIN first')
  if (!verifyPassword(fourDigits(v.pin), me.pin)) throw new Error('Wrong PIN')
  const to = n(v.company_id)
  const co = await getClient().execute({ sql: 'SELECT id, name FROM companies WHERE id = ?', args: [to] })
  if (!co.rows.length) throw new Error('Pick the company to move it to')
  return withDbTransaction(async () => {
    const fd = (await listFds()).find((x) => n(x.id) === n(v.id))
    if (!fd) throw new Error('That FD is not in this company')
    if (n(fd.company_id) === to) throw new Error(`${fd.fd_no} is already in ${String(co.rows[0].name)}`)
    // A lien ties it to an LC of this company — free it there first.
    const held = (fd.liens as Row[]).find((l) => l.active)
    if (held) throw new Error(`${fd.fd_no} is under lien on ${held.lc_no || 'an LC'} — release the lien before moving it`)
    await getClient().execute({ sql: 'UPDATE fixed_deposits SET company_id = ? WHERE id = ?', args: [to, n(v.id)] })
    return { id: n(v.id), company_id: to }
  })
}

export async function deleteFd(id: number): Promise<{ id: number }> {
  return withDbTransaction(async () => {
    const fd = (await listFds()).find((x) => n(x.id) === n(id))
    if (!fd) throw new Error('That FD no longer exists')
    const settled = (fd.liens as Row[]).find((l) => l.repayment_id != null)
    if (settled) throw new Error(`${fd.fd_no}'s lien on ${settled.lc_no || 'an LC'} was settled by that LC's repayment / preclosure — undo that first`)
    await getClient().execute({ sql: 'DELETE FROM fd_liens WHERE fd_id = ?', args: [n(id)] })
    await getClient().execute({ sql: 'DELETE FROM fd_movement_entries WHERE movement_id IN (SELECT id FROM fd_movements WHERE fd_id = ?)', args: [n(id)] })
    await getClient().execute({ sql: 'DELETE FROM fd_movements WHERE fd_id = ?', args: [n(id)] })
    await getClient().execute({ sql: 'DELETE FROM fixed_deposits WHERE id = ?', args: [n(id)] })
    return { id: n(id) }
  })
}

/**
 * Mark part (or all) of an FD as security for an LC. Only an FD still held and
 * not yet matured, and never more than is free on it.
 */
export async function addFdLien(v: { fd_id: number; lc_id: number; amount: number | string; date?: string; note?: string }): Promise<{ id: number }> {
  return withDbTransaction(async () => {
    const fd = (await listFds()).find((x) => n(x.id) === n(v.fd_id))
    if (!fd) throw new Error('That FD no longer exists')
    const date = iso(v.date) || todayISO()
    if (fd.closed_date) throw new Error(`${fd.fd_no} is closed`)
    if (iso(fd.maturity_date) && iso(fd.maturity_date) <= date) throw new Error(`${fd.fd_no} has matured (${iso(fd.maturity_date)}) — only an FD not yet matured can secure an LC`)
    const amount = round2(n(v.amount))
    if (!(amount > 0)) throw new Error('Enter the amount held against the LC')
    if (amount > n(fd.free_amount) + 0.004) throw new Error(`Only Rs ${n(fd.free_amount).toFixed(2)} of ${fd.fd_no} is free`)
    const lc = (await getClient().execute({ sql: 'SELECT id, company_id, lc_no, preclosed_date, workflow_status FROM letters_of_credit WHERE id = ?', args: [n(v.lc_id)] })).rows[0] as unknown as Row | undefined
    if (!lc) throw new Error('That LC no longer exists')
    if (n(lc.company_id) !== n(fd.company_id)) throw new Error('The LC is in another company')
    if (lc.preclosed_date || String(lc.workflow_status || '') === 'rejected') throw new Error(`${lc.lc_no || 'That LC'} is already closed`)
    // NEVER MORE THAN THE LC'S MARGIN: the bank holds the margin, not the whole FD.
    const need = await lcSecurityNeed(n(lc.id))
    if (amount > need.left + 0.004) {
      throw new Error(
        `${lc.lc_no || 'The LC'} needs ${need.margin_pct}% margin = Rs ${need.margin.toFixed(2)}` +
          (need.held > 0.004 ? `, Rs ${need.held.toFixed(2)} already held` : '') +
          ` — at most Rs ${need.left.toFixed(2)} more can be put against it`
      )
    }
    const res = await getClient().execute({
      sql: 'INSERT INTO fd_liens (fd_id, lc_id, amount, marked_date, note) VALUES (?, ?, ?, ?, ?)',
      args: [n(fd.id), n(lc.id), amount, date, v.note ? String(v.note).trim() : null]
    })
    return { id: Number(res.lastInsertRowid) }
  })
}

/**
 * What an LC needs held as security: its margin (amount × margin %, parts with
 * their own margin % adjusted as the LC register works it), what FD liens in
 * force already hold for it, and what is left. No margin % set → the LC amount.
 */
export async function lcSecurityNeed(lcId: number): Promise<{ margin: number; margin_pct: number; held: number; left: number }> {
  await ensureFd()
  const l = (
    await getClient().execute({
      sql: `SELECT l.amount, l.margin_pct,
                   COALESCE((SELECT SUM(p.amount * (p.margin_pct - COALESCE(l.margin_pct, 0)) / 100) FROM lc_parts p
                              WHERE p.lc_id = l.id AND p.margin_pct IS NOT NULL), 0) AS parts_adj
              FROM letters_of_credit l WHERE l.id = ?`,
      args: [n(lcId)]
    })
  ).rows[0] as unknown as Row | undefined
  if (!l) return { margin: 0, margin_pct: 0, held: 0, left: 0 }
  const pct = n(l.margin_pct)
  const margin = round2(pct > 0 ? (n(l.amount) * pct) / 100 + n(l.parts_adj) : n(l.amount))
  const held = round2((await lcFdLiens(lcId)).filter((x) => x.active).reduce((t, x) => t + n(x.amount), 0))
  return { margin, margin_pct: pct, held, left: round2(Math.max(0, margin - held)) }
}

/** Cut a lien down so the LC holds no more than its margin. */
export async function trimFdLien(id: number): Promise<{ id: number; amount: number }> {
  return withDbTransaction(async () => {
    const l = (await getClient().execute({ sql: 'SELECT * FROM fd_liens WHERE id = ?', args: [n(id)] })).rows[0] as unknown as Row | undefined
    if (!l) throw new Error('That lien no longer exists')
    const need = await lcSecurityNeed(n(l.lc_id))
    // What the others hold is need.held less this one; this one may keep the rest of the margin.
    const keep = round2(Math.max(0, need.margin - (need.held - n(l.amount))))
    if (keep >= n(l.amount) - 0.004) return { id: n(id), amount: n(l.amount) }
    if (keep <= 0.004) await getClient().execute({ sql: 'DELETE FROM fd_liens WHERE id = ?', args: [n(id)] })
    else await getClient().execute({ sql: 'UPDATE fd_liens SET amount = ? WHERE id = ?', args: [keep, n(id)] })
    return { id: n(id), amount: keep }
  })
}

/** Release a lien by hand (the bank freed the FD before the LC closed). */
export async function releaseFdLien(id: number, date?: string): Promise<{ id: number }> {
  await ensureFd()
  await getClient().execute({ sql: 'UPDATE fd_liens SET released_date = ? WHERE id = ?', args: [iso(date) || todayISO(), n(id)] })
  return { id: n(id) }
}

/** Remove a lien marked by mistake. */
export async function deleteFdLien(id: number): Promise<{ id: number }> {
  await ensureFd()
  // A lien an LC repayment / preclosure already settled stays: undo that repayment first.
  const used = await getClient()
    .execute({ sql: 'SELECT repayment_id FROM fd_liens WHERE id = ? AND repayment_id IS NOT NULL', args: [n(id)] })
    .then((r) => r.rows.length > 0)
    .catch(() => false)
  if (used) throw new Error('This lien was settled by the LC\'s repayment / preclosure — undo that first')
  await getClient().execute({ sql: 'DELETE FROM fd_liens WHERE id = ?', args: [n(id)] })
  return { id: n(id) }
}

/** The FDs securing one LC — for the LC's own panel. */
export async function lcFdLiens(lcId: number): Promise<Row[]> {
  await ensureFd()
  const rows = toPlain(
    await getClient().execute({
      sql: `${LIEN_SQL.replace('FROM fd_liens f', 'FROM fd_liens f JOIN fixed_deposits d ON d.id = f.fd_id').replace('SELECT f.*', 'SELECT f.*, d.fd_no, d.bank AS fd_bank, d.amount AS fd_amount, d.maturity_date AS fd_maturity, d.interest_pct AS fd_rate')}
             WHERE f.lc_id = ? ORDER BY f.marked_date, f.id`,
      args: [n(lcId)]
    })
  )
  return rows.map((l) => ({ ...l, ...lienState(l), amount: n(l.amount) }))
}

/* -------------------------------------------------------------------------- */
/* An LC repaid or preclosed: what happens to each FD under lien on it         */
/* -------------------------------------------------------------------------- */
//   free   — the lien is released; the FD stays and keeps earning interest
//   mature — the FD is closed with the LC (encashed), its money comes to us
//   setoff — the FD is closed and its money pays part of the LC; the bank pays
//            the rest. The repayment's voucher then takes only the bank's part
//            (lc_repayments.fd_setoff) — no FD entry is posted anywhere.
// Records only: nothing here writes a voucher. Undone with the repayment.
async function ensureFdClose(): Promise<void> {
  await ensureFd()
  const c = getClient()
  const lien = new Set(toPlain(await c.execute('PRAGMA table_info(fd_liens)')).map((r) => String(r.name)))
  for (const [col, type] of [['on_close', 'TEXT'], ['setoff_amount', 'REAL'], ['repayment_id', 'INTEGER']]) {
    if (!lien.has(col)) await c.execute(`ALTER TABLE fd_liens ADD COLUMN ${col} ${type}`)
  }
  const fd = new Set(toPlain(await c.execute('PRAGMA table_info(fixed_deposits)')).map((r) => String(r.name)))
  if (!fd.has('closed_by_lien')) await c.execute('ALTER TABLE fixed_deposits ADD COLUMN closed_by_lien INTEGER')
  const rep = new Set(toPlain(await c.execute('PRAGMA table_info(lc_repayments)')).map((r) => String(r.name)))
  if (!rep.has('fd_setoff')) await c.execute('ALTER TABLE lc_repayments ADD COLUMN fd_setoff REAL')
}

export type FdCloseChoice = { lien_id: number; mode: 'free' | 'mature' | 'setoff'; amount?: number | string }

/** Apply the choices for an LC's FDs as it is repaid; returns the total set off against the LC. */
export async function settleLcFds(lcId: number, repaymentId: number, date: string, choices: FdCloseChoice[]): Promise<number> {
  await ensureFdClose()
  const c = getClient()
  const d = iso(date) || todayISO()
  const liens = (await lcFdLiens(n(lcId))).filter((l) => l.active)
  let setoff = 0
  for (const ch of choices || []) {
    const l = liens.find((x) => n(x.id) === n(ch.lien_id))
    if (!l) continue
    const mode = ch.mode === 'mature' || ch.mode === 'setoff' ? ch.mode : 'free'
    let amt = 0
    if (mode !== 'free') {
      // Closing the FD: it must not still secure another LC.
      const others = (await listFds()).find((f) => n(f.id) === n(l.fd_id))
      const otherLiens = ((others?.liens as Row[]) || []).filter((x) => x.active && n(x.lc_id) !== n(lcId))
      if (otherLiens.length) throw new Error(`${l.fd_no} also secures LC ${otherLiens.map((x) => x.lc_no).join(', ')} — it can only be freed here`)
      if (mode === 'setoff') {
        amt = round2(n(ch.amount))
        if (!(amt > 0)) throw new Error(`Enter how much of ${l.fd_no} is set off against the LC`)
        setoff = round2(setoff + amt)
      }
      await c.execute({
        sql: 'UPDATE fixed_deposits SET closed_date = ?, closed_amount = COALESCE(?, closed_amount), closed_by_lien = ? WHERE id = ?',
        args: [d, mode === 'setoff' ? amt : n(ch.amount) > 0 ? round2(n(ch.amount)) : null, n(l.id), n(l.fd_id)]
      })
    }
    await c.execute({
      sql: 'UPDATE fd_liens SET released_date = ?, on_close = ?, setoff_amount = ?, repayment_id = ? WHERE id = ?',
      args: [d, mode, mode === 'setoff' ? amt : null, n(repaymentId) || null, n(l.id)]
    })
  }
  if (n(repaymentId)) await c.execute({ sql: 'UPDATE lc_repayments SET fd_setoff = ? WHERE id = ?', args: [setoff > 0 ? setoff : null, n(repaymentId)] })
  return setoff
}

/** Take back what a repayment did to its LC's FDs (the repayment is being removed). */
export async function unsettleLcFds(repaymentId: number): Promise<void> {
  if (!n(repaymentId)) return
  await ensureFdClose()
  const c = getClient()
  const liens = toPlain(await c.execute({ sql: 'SELECT id, fd_id, on_close FROM fd_liens WHERE repayment_id = ?', args: [n(repaymentId)] }))
  for (const l of liens) {
    if (l.on_close === 'mature' || l.on_close === 'setoff') {
      await c.execute({ sql: 'UPDATE fixed_deposits SET closed_date = NULL, closed_amount = NULL, closed_by_lien = NULL WHERE id = ? AND closed_by_lien = ?', args: [n(l.fd_id), n(l.id)] })
    }
    await c.execute({ sql: 'UPDATE fd_liens SET released_date = NULL, on_close = NULL, setoff_amount = NULL, repayment_id = NULL WHERE id = ?', args: [n(l.id)] })
  }
}
