// SYSTEM ACTIVITY — what each person actually did, read off the user log the
// app writes on every change (access.ts logEvent), for the admin to check and
// mark OK one by one. The marks are kept apart (user_log_reviews); the log
// itself is never touched.
import { getClient } from './db'
import { assertAdmin } from './access-gate'
import { getCurrentUser } from './currentUser'

type Row = Record<string, unknown>
const n = (v: unknown): number => Number(v) || 0

// Calls the app makes on its own, or reads that get logged — not work anybody did.
const NOISE = ['refundTotals', 'refundDues', 'key', 'subscribe', 'unsubscribe', 'of', 'login', 'logout', 'saveDraft', 'clearDraft', 'repayments', 'heartbeat', 'activityOk']

let ready = false
async function ensure(): Promise<void> {
  if (ready) return
  await getClient().execute(`CREATE TABLE IF NOT EXISTS user_log_reviews (
    log_id INTEGER PRIMARY KEY,
    ok_by TEXT,
    ok_at TEXT DEFAULT (datetime('now'))
  )`)
  ready = true
}

// The log is stamped in UTC; a day here is the mill's local day.
const utcOf = (localDay: string, end: boolean): string => {
  const d = new Date(`${localDay}T${end ? '23:59:59' : '00:00:00'}`)
  return d.toISOString().replace('T', ' ').slice(0, 19)
}

export async function listWorkActivity(v: { from?: string; to?: string; userId?: number } = {}): Promise<Row[]> {
  await assertAdmin('System activity')
  await ensure()
  const where = ['l.user_id IS NOT NULL', `l.action NOT IN (${NOISE.map(() => '?').join(',')})`]
  const args: (string | number)[] = [...NOISE]
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v.from || ''))) {
    where.push('l.created_at >= ?')
    args.push(utcOf(String(v.from), false))
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(v.to || ''))) {
    where.push('l.created_at <= ?')
    args.push(utcOf(String(v.to), true))
  }
  if (n(v.userId)) {
    where.push('l.user_id = ?')
    args.push(n(v.userId))
  }
  const res = await getClient().execute({
    sql: `SELECT l.id, l.user_id, l.username, l.action, l.detail, l.created_at, l.company_id, l.entity, l.entity_id, l.entity_key,
                 r.ok_by, r.ok_at
            FROM user_logs l LEFT JOIN user_log_reviews r ON r.log_id = l.id
           WHERE ${where.join(' AND ')}
           ORDER BY l.created_at DESC, l.id DESC LIMIT 5000`,
    args
  })
  return res.rows.map((r) => {
    const o: Row = {}
    for (const c of res.columns) o[c] = (r as unknown as Row)[c]
    return o
  })
}

/** Mark actions OK (or take the mark back). */
export async function setWorkActivityOk(ids: number[], ok: boolean): Promise<{ count: number }> {
  await assertAdmin('System activity')
  await ensure()
  const list = Array.from(new Set((ids || []).map(n).filter(Boolean)))
  const c = getClient()
  const who = getCurrentUser().username || null
  for (const id of list) {
    if (ok) {
      await c.execute({
        sql: `INSERT INTO user_log_reviews (log_id, ok_by, ok_at) VALUES (?, ?, datetime('now'))
              ON CONFLICT(log_id) DO UPDATE SET ok_by = excluded.ok_by, ok_at = excluded.ok_at`,
        args: [id, who]
      })
    } else {
      await c.execute({ sql: 'DELETE FROM user_log_reviews WHERE log_id = ?', args: [id] })
    }
  }
  return { count: list.length }
}
