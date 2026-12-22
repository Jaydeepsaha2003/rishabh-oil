import { randomBytes, scryptSync, timingSafeEqual } from 'crypto'
import type { InValue, ResultSet } from '@libsql/client'
import { getClient } from './db'
import { machineIp, isIpAllowed, recordSession, logEvent } from './access'
import { setCurrentUser } from './currentUser'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

function toPlain(res: ResultSet): Row[] {
  return res.rows.map((r) => {
    const o: Row = {}
    for (const col of res.columns) o[col] = (r as unknown as Row)[col]
    return o
  })
}

// scrypt via Node's built-in crypto — no native module, packages cleanly on all platforms.
export function hashPassword(pw: string): string {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(pw, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [salt, hash] = (stored || '').split(':')
  if (!salt || !hash) return false
  const computed = scryptSync(pw, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  return expected.length === computed.length && timingSafeEqual(computed, expected)
}

// First run: create the admin (Rishabh Aggarwal). Default login admin / admin123.
export async function seedDefaultAdmin(): Promise<void> {
  const c = getClient()
  const res = await c.execute('SELECT COUNT(*) AS n FROM users')
  if (Number(res.rows[0].n) > 0) return
  await c.execute({
    sql: "INSERT INTO users (username, password_hash, full_name, role, active) VALUES (?, ?, ?, 'admin', 1)",
    args: ['admin', hashPassword('admin123'), 'Rishabh Aggarwal']
  })
  console.log('[auth] seeded default admin (admin / admin123)')
}

export async function login(username: string, password: string): Promise<Row> {
  const ip = machineIp()
  if (!(await isIpAllowed(ip))) {
    throw new Error('This device has been blocked by the administrator')
  }
  const res = await getClient().execute({
    sql: 'SELECT * FROM users WHERE lower(username) = lower(?) AND active = 1 LIMIT 1',
    args: [username]
  })
  if (!res.rows.length) throw new Error('Invalid username or password')
  const u = toPlain(res)[0]
  if (!verifyPassword(password, String(u.password_hash))) {
    throw new Error('Invalid username or password')
  }
  await recordSession(Number(u.id), String(u.username), ip)
  setCurrentUser(Number(u.id), String(u.username))
  await logEvent(Number(u.id), String(u.username), ip, 'login', null, null, 'Session', null)
  return {
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    role: u.role,
    permissions: parsePermissions(u.permissions)
  }
}

// Returns the stored permission map (module -> 'read' | 'write'). Legacy array
// values (just module keys) are treated as full 'write'.
function parsePermissions(value: unknown): Record<string, string> {
  if (!value) return {}
  try {
    const p = JSON.parse(String(value))
    if (Array.isArray(p)) {
      const out: Record<string, string> = {}
      for (const k of p) out[String(k)] = 'write'
      return out
    }
    return p && typeof p === 'object' ? (p as Record<string, string>) : {}
  } catch {
    return {}
  }
}

export async function listUsers(): Promise<Row[]> {
  const res = await getClient().execute(
    'SELECT id, username, full_name, role, active, permissions, created_at FROM users ORDER BY id ASC'
  )
  return toPlain(res)
}

export async function createUser(v: Row): Promise<{ id: number }> {
  if (!v.username) throw new Error('Username is required')
  if (!v.password) throw new Error('Password is required')
  const args: InValue[] = [
    v.username,
    hashPassword(String(v.password)),
    v.full_name || null,
    v.role || 'viewer',
    v.active ? 1 : 0,
    JSON.stringify(v.permissions && typeof v.permissions === 'object' ? v.permissions : {})
  ]
  try {
    const res = await getClient().execute({
      sql: 'INSERT INTO users (username, password_hash, full_name, role, active, permissions) VALUES (?, ?, ?, ?, ?, ?)',
      args
    })
    return { id: Number(res.lastInsertRowid) }
  } catch (e) {
    if (String((e as Error).message).includes('UNIQUE')) throw new Error('Username already exists')
    throw e
  }
}

// THE CUSTOMER-TDS DESK IS FOR SOMEONE WITHOUT THE SALES PAGE. A user who
// already holds the whole of Sales (view, create, edit and delete) is not
// narrowed to one job by a switch — that would quietly take their page away.
// Their Sales access has to be taken down first, and saved, before the desk
// can be given.
async function assertTdsDeskAllowed(id: number | null, perms: unknown): Promise<void> {
  const sales = (perms as Record<string, Record<string, unknown>> | null)?.sales
  if (!sales || typeof sales !== 'object' || sales.scope !== 'tds') return
  if (id == null) return
  const cur = await getClient().execute({ sql: 'SELECT role, permissions FROM users WHERE id = ?', args: [id] })
  const row = cur.rows[0] as unknown as Row | undefined
  if (!row) return
  if (String(row.role) === 'admin') throw new Error('An admin already has the whole Sales page — the customer-TDS desk cannot be given to an admin')
  let old: Record<string, unknown> | null = null
  try {
    old = JSON.parse(String(row.permissions || '{}'))
  } catch {
    old = null
  }
  const s = old?.sales as Record<string, unknown> | string | undefined
  const full = s === 'write' || (!!s && typeof s === 'object' && !s.scope && !!s.view && !!s.create && !!s.edit && !!s.delete)
  if (full) {
    throw new Error('This user has full access to the Sales page, so the customer-TDS desk cannot be assigned. Take their Sales access down first and save, then give the desk.')
  }
}

export async function updateUser(id: number, v: Row): Promise<{ id: number }> {
  await assertTdsDeskAllowed(id, v.permissions)
  const sets = ['full_name = ?', 'role = ?', 'active = ?', 'permissions = ?']
  const args: InValue[] = [
    v.full_name || null,
    v.role || 'viewer',
    v.active ? 1 : 0,
    JSON.stringify(v.permissions && typeof v.permissions === 'object' ? v.permissions : {})
  ]
  if (v.password) {
    sets.push('password_hash = ?')
    args.push(hashPassword(String(v.password)))
  }
  args.push(id)
  await getClient().execute({ sql: `UPDATE users SET ${sets.join(', ')} WHERE id = ?`, args })
  return { id }
}

export async function deleteUser(id: number): Promise<{ id: number }> {
  await getClient().execute({ sql: 'DELETE FROM users WHERE id = ?', args: [id] })
  return { id }
}
