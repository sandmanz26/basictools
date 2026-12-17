import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { attendance, auditLog } from '../src/db/schema.js'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
beforeAll(async () => { env = await createEnv(); admin = await adminLogin(env) })
afterAll(async () => { await env.close() })

type Rec = { id: string; userId: string; status: string; clockIn: string; clockOut: string | null; source: string; editReason: string }
const today = () => new Date().toISOString().slice(0, 10)
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const wide = () => {
  const d = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10)
  return `from=${d(-3)}&to=${d(1)}`
}

describe('clock in / clock out', () => {
  it('clocks in and out with server time, ignoring any time the client sends', async () => {
    const me = await userWithRole(env, 'mkt')
    const inn = await json<Rec>(env, 'POST', '/attendance/clock-in', me, { note: 'office', clockIn: '2020-01-01T00:00:00Z' })
    expect(inn.status).toBe(201)
    expect(inn.body.status).toBe('open')
    expect(Math.abs(Date.parse(inn.body.clockIn) - Date.now())).toBeLessThan(10_000)
    await new Promise((r) => setTimeout(r, 5))
    const out = await json<Rec>(env, 'POST', '/attendance/clock-out', me, { note: 'done' })
    expect(out.status).toBe(200)
    expect(out.body).toMatchObject({ status: 'closed', id: inn.body.id })
    const mine = await json<{ current: Rec | null; records: Rec[] }>(env, 'GET', `/attendance/me?${wide()}`, me)
    expect(mine.body.current).toBeNull()
    expect(mine.body.records).toHaveLength(1)
  })

  it('refuses a second clock-in while one is open (ALREADY_CLOCKED_IN), also under concurrent requests', async () => {
    const me = await userWithRole(env, 'viewer')
    const results = await Promise.all([1, 2, 3].map(() => json<{ error: { code: string } }>(env, 'POST', '/attendance/clock-in', me, {})))
    expect(results.filter((r) => r.status === 201)).toHaveLength(1)
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'ALREADY_CLOCKED_IN')).toBe(true)
    const open = await env.db.select().from(attendance).where(eq(attendance.userId, me.userId))
    expect(open.filter((r) => r.status === 'open')).toHaveLength(1)
  })

  it('refuses clock-out when not clocked in (NOT_CLOCKED_IN), including a second clock-out', async () => {
    const me = await userWithRole(env, 'viewer')
    expect((await json<{ error: { code: string } }>(env, 'POST', '/attendance/clock-out', me, {})).body.error.code).toBe('NOT_CLOCKED_IN')
    await json(env, 'POST', '/attendance/clock-in', me, {})
    await new Promise((r) => setTimeout(r, 5))
    expect((await json(env, 'POST', '/attendance/clock-out', me, {})).status).toBe(200)
    const again = await json<{ error: { code: string } }>(env, 'POST', '/attendance/clock-out', me, {})
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('NOT_CLOCKED_IN')
  })

  it('a forgotten clock-out (older than the max shift) becomes "missed": clock-out says so, clock-in starts fresh', async () => {
    const me = await userWithRole(env, 'viewer')
    await env.db.insert(attendance).values({ userId: me.userId, clockIn: ago(20) })
    const out = await json<{ error: { code: string } }>(env, 'POST', '/attendance/clock-out', me, {})
    expect(out.status).toBe(409)
    expect(out.body.error.code).toBe('MISSED_CLOCK_OUT')
    const [row] = await env.db.select().from(attendance).where(eq(attendance.userId, me.userId))
    expect(row?.status).toBe('missed')

    await env.db.insert(attendance).values({ userId: me.userId, clockIn: ago(30), status: 'open' }).catch(() => undefined)
    const other = await userWithRole(env, 'viewer')
    await env.db.insert(attendance).values({ userId: other.userId, clockIn: ago(18) })
    expect((await json(env, 'POST', '/attendance/clock-in', other, {})).status).toBe(201)
    const rows = await env.db.select().from(attendance).where(eq(attendance.userId, other.userId))
    expect(rows.map((r) => r.status).sort()).toEqual(['missed', 'open'])
  })

  it('rejects anonymous callers and over-long notes', async () => {
    expect((await json(env, 'POST', '/attendance/clock-in', null, {})).status).toBe(401)
    const me = await userWithRole(env, 'viewer')
    expect((await json(env, 'POST', '/attendance/clock-in', me, { note: 'x'.repeat(501) })).status).toBe(400)
  })

  it('checks date ranges', async () => {
    const me = await userWithRole(env, 'viewer')
    expect((await json(env, 'GET', '/attendance/me?from=2026-12-10&to=2026-12-01', me)).status).toBe(400)
    expect((await json(env, 'GET', '/attendance/me?from=2026-01-01&to=2026-12-31', me)).status).toBe(400)
    expect((await json(env, 'GET', '/attendance/me?from=12-01-2026&to=2026-12-31', me)).status).toBe(400)
  })
})

describe('HR: view, report, corrections', () => {
  it('only attendance.view can see other people, the board and the report', async () => {
    const viewer = await userWithRole(env, 'viewer')
    for (const url of [`/attendance?${wide()}`, '/attendance/today', `/attendance/report?${wide()}`]) {
      expect((await json(env, 'GET', url, viewer)).status).toBe(403)
      expect((await json(env, 'GET', url, admin)).status).toBe(200)
    }
    const hr = await userWithRole(env, 'hr')
    expect((await json(env, 'GET', '/attendance/today', hr)).status).toBe(200)
  })

  it('today board shows in / out / not in', async () => {
    const a = await userWithRole(env, 'pm')
    const b = await userWithRole(env, 'pm')
    const c = await userWithRole(env, 'pm')
    await json(env, 'POST', '/attendance/clock-in', a, {})
    await json(env, 'POST', '/attendance/clock-in', b, {})
    await new Promise((r) => setTimeout(r, 5))
    await json(env, 'POST', '/attendance/clock-out', b, {})
    const board = (await json<{ people: { userId: string; state: string }[] }>(env, 'GET', '/attendance/today', admin)).body.people
    const st = (id: string) => board.find((p) => p.userId === id)?.state
    expect([st(a.userId), st(b.userId), st(c.userId)]).toEqual(['in', 'out', 'not_in'])
  })

  it('report returns days and summary for one person', async () => {
    const me = await userWithRole(env, 'pm')
    await env.db.insert(attendance).values({ userId: me.userId, clockIn: ago(30), clockOut: ago(22), status: 'closed' })
    const r = await json<{ summary: { userId: string; presentDays: number; workedMinutes: number }[]; days: unknown[]; records: unknown[] }>(env, 'GET', `/attendance/report?${wide()}&userId=${me.userId}`, admin)
    expect(r.status).toBe(200)
    expect(r.body.summary).toHaveLength(1)
    expect(r.body.summary[0]).toMatchObject({ presentDays: 1, workedMinutes: 480 })
    expect((await json(env, 'GET', `/attendance/report?${wide()}&userId=${crypto.randomUUID()}`, admin)).status).toBe(404)
  })

  it('HR adds a forgotten day, with all the safety checks', async () => {
    const hr = await userWithRole(env, 'hr')
    const p = await userWithRole(env, 'mkt')
    const body = { userId: p.userId, clockIn: ago(30), clockOut: ago(22), reason: 'Forgot, confirmed by lead' }
    const ok = await json<Rec>(env, 'POST', '/attendance', hr, body)
    expect(ok.status).toBe(201)
    expect(ok.body).toMatchObject({ source: 'hr', status: 'closed', editReason: body.reason })
    const bad = async (patch: object, status: number, code?: string) => {
      const r = await json<{ error: { code: string } }>(env, 'POST', '/attendance', hr, { ...body, ...patch })
      expect(r.status).toBe(status)
      if (code) expect(r.body.error.code).toBe(code)
    }
    await bad({}, 409, 'OVERLAP') // same times again
    await bad({ clockIn: ago(50), clockOut: ago(51) }, 400) // out before in
    await bad({ clockIn: ago(1), clockOut: new Date(Date.now() + 3600_000).toISOString() }, 400) // future
    await bad({ clockIn: ago(80), clockOut: ago(50) }, 400) // longer than 24 h
    await bad({ clockIn: ago(60), clockOut: ago(55), reason: '' }, 400) // no reason
    await bad({ clockIn: ago(60), clockOut: ago(55), userId: crypto.randomUUID() }, 404)
    await bad({ clockIn: ago(60), clockOut: ago(55), userId: hr.userId }, 403) // own record
    expect((await json(env, 'POST', '/attendance', p, { ...body, clockIn: ago(60), clockOut: ago(55) })).status).toBe(403) // no permission
  })

  it('HR fixes a missed clock-out; edits are audited and cannot touch their own records', async () => {
    const hr = await userWithRole(env, 'hr')
    const p = await userWithRole(env, 'mkt')
    const [row] = await env.db.insert(attendance).values({ userId: p.userId, clockIn: ago(40), status: 'missed' }).returning()
    expect((await json(env, 'PATCH', `/attendance/${row!.id}`, hr, { reason: 'fix' })).status).toBe(400) // still no clock-out
    const fixed = await json<Rec>(env, 'PATCH', `/attendance/${row!.id}`, hr, { clockOut: ago(32), reason: 'Left at 17:00 per lead' })
    expect(fixed.status).toBe(200)
    expect(fixed.body).toMatchObject({ status: 'closed', source: 'hr' })
    const logs = await env.db.select().from(auditLog).where(eq(auditLog.entityId, row!.id))
    expect(logs.some((l) => l.action === 'attendance.correct')).toBe(true)

    const [own] = await env.db.insert(attendance).values({ userId: hr.userId, clockIn: ago(40), status: 'missed' }).returning()
    expect((await json(env, 'PATCH', `/attendance/${own!.id}`, hr, { clockOut: ago(32), reason: 'mine' })).status).toBe(403)
    expect((await json(env, 'PATCH', `/attendance/${crypto.randomUUID()}`, hr, { reason: 'none' })).status).toBe(404)
  })

  it('HR deletes a wrong record only with a reason', async () => {
    const hr = await userWithRole(env, 'hr')
    const p = await userWithRole(env, 'mkt')
    const [row] = await env.db.insert(attendance).values({ userId: p.userId, clockIn: ago(40), clockOut: ago(39), status: 'closed' }).returning()
    expect((await json(env, 'DELETE', `/attendance/${row!.id}`, hr)).status).toBe(400)
    expect((await json(env, 'DELETE', `/attendance/${row!.id}?reason=duplicate%20entry`, hr)).status).toBe(200)
    expect(await env.db.select().from(attendance).where(eq(attendance.id, row!.id))).toHaveLength(0)
  })

  it('rules are readable by everyone signed in', async () => {
    const me = await userWithRole(env, 'viewer')
    expect((await json<{ workStart: string }>(env, 'GET', '/attendance/rules', me)).body.workStart).toBe('09:00')
    void today
  })
})
