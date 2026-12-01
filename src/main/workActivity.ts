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
    // THE RECORD'S OWN NUMBER, not its internal id: a voucher's DN/54 / PAY/648,
    // an invoice's no., a gate entry's, a tanker's, a bargain's, a BD / LC no.
    sql: `SELECT l.id, l.user_id, l.username, l.action, l.detail, l.created_at, l.company_id, l.entity, l.entity_id, l.entity_key,
                 r.ok_by, r.ok_at,
                 CASE
                   WHEN l.entity_id IS NULL THEN NULL
                   WHEN LOWER(l.entity) IN ('vouchers', 'voucher', 'journal', 'tallynotes', 'tally notes')
                     THEN (SELECT COALESCE(nn.prefix || '/' || nn.serial, NULLIF(je.vch_no, '')) FROM journal_entries je
                             LEFT JOIN voucher_numbers nn ON nn.entry_id = je.id WHERE je.id = l.entity_id)
                   WHEN LOWER(l.entity) IN ('purchase', 'orders') THEN (SELECT o.invoice_no FROM orders o WHERE o.id = l.entity_id)
                   WHEN LOWER(l.entity) IN ('sale', 'sales') THEN (SELECT s.invoice_no FROM sales s WHERE s.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'gate entry' THEN (SELECT g.gate_entry_no FROM gate_entries g WHERE g.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'tanker' THEN (SELECT t.tanker_no FROM purchase_tankers t WHERE t.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'bargain' THEN (SELECT b.bargain_no FROM bargains b WHERE b.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'bill discount' THEN (SELECT b.bd_no FROM bill_discountings b WHERE b.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'letter of credit' THEN (SELECT x.lc_no FROM letters_of_credit x WHERE x.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'debit/credit note' THEN (SELECT nt.note_no FROM notes nt WHERE nt.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'tbill' THEN (SELECT tb.bill_no FROM transporter_bills tb WHERE tb.id = l.entity_id)
                   WHEN LOWER(l.entity) = 'work' THEN (SELECT wt.title FROM work_tasks wt WHERE wt.id = l.entity_id)
                   ELSE NULL
                 END AS ref_no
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
