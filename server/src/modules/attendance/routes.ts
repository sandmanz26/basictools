import { and, asc, eq, gte, inArray, lt, min, ne } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { attendance, users } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js'
import { idParam, isoTs, okBody } from '../../lib/schemas.js'
import { auth, authenticate, guard } from '../../plugins/authz.js'
import { buildReport, daysBetween, isStale, localDate, type Rules } from './logic.js'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.')
const note = z.string().trim().max(500).default('')
const reason = z.string().trim().min(3, 'Say why (at least 3 characters).').max(500)
const MAX_RANGE_DAYS = 93

const recordOut = z.object({
  id: z.uuid(), userId: z.uuid(), userName: z.string(), clockIn: isoTs, clockOut: isoTs.nullable(),
  status: z.enum(['open', 'closed', 'missed']), noteIn: z.string(), noteOut: z.string(), source: z.string(),
  editedBy: z.uuid().nullable(), editReason: z.string(), workDate: z.string(),
})
const rulesOut = z.object({ timeZone: z.string(), workStart: z.string(), graceMinutes: z.number(), workHours: z.number(), maxShiftHours: z.number(), workDays: z.array(z.number()) })
const rangeQuery = z.object({ from: day, to: day, userId: z.uuid().optional() })

export const attendanceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app.ctx
  const tags = ['attendance']
  const rules: Rules = {
    timeZone: config.ATTENDANCE_TZ, workStart: config.ATTENDANCE_WORK_START, graceMinutes: config.ATTENDANCE_GRACE_MINUTES,
    workHours: config.ATTENDANCE_WORK_HOURS, maxShiftHours: config.ATTENDANCE_MAX_SHIFT_HOURS, workDays: config.ATTENDANCE_WORK_DAYS,
  }
  const cols = {
    id: attendance.id, userId: attendance.userId, userName: users.name, clockIn: attendance.clockIn, clockOut: attendance.clockOut,
    status: attendance.status, noteIn: attendance.noteIn, noteOut: attendance.noteOut, source: attendance.source,
    editedBy: attendance.editedBy, editReason: attendance.editReason,
  }
  type Row = { [K in keyof typeof cols]: (typeof cols)[K]['_']['data'] } & { userName: string }
  const withDay = (r: Row) => ({ ...r, workDate: localDate(r.clockIn, rules.timeZone) })

  const fmtLocal = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: rules.timeZone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  const checkRange = (from: string, to: string) => {
    if (from > to) throw badRequest('"from" must be on or before "to".')
    if (daysBetween(from, to).length > MAX_RANGE_DAYS) throw badRequest(`Pick at most ${MAX_RANGE_DAYS} days.`)
  }
  /** Records whose local work date is within from..to (fetch a little wider in UTC, then filter by local date). */
  const inRange = async (from: string, to: string, userIds?: string[]) => {
    const lo = new Date(Date.parse(from + 'T00:00:00Z') - 2 * 86400_000).toISOString()
    const hi = new Date(Date.parse(to + 'T00:00:00Z') + 2 * 86400_000).toISOString()
    const rows = await db.select(cols).from(attendance).innerJoin(users, eq(users.id, attendance.userId))
      .where(and(gte(attendance.clockIn, lo), lt(attendance.clockIn, hi), userIds ? inArray(attendance.userId, userIds) : undefined))
      .orderBy(asc(attendance.clockIn))
    return rows.map((r) => withDay(r as Row)).filter((r) => r.workDate >= from && r.workDate <= to)
  }
  const openOf = async (userId: string) => {
    const [r] = await db.select().from(attendance).where(and(eq(attendance.userId, userId), eq(attendance.status, 'open'))).limit(1)
    return r
  }
  const one = async (id: string) => {
    const [r] = await db.select(cols).from(attendance).innerJoin(users, eq(users.id, attendance.userId)).where(eq(attendance.id, id)).limit(1)
    if (!r) throw notFound('Attendance record')
    return withDay(r as Row)
  }
  /** Close a forgotten session as "missed": it counts no hours until someone with attendance.manage fixes it. */
  const markMissed = async (req: Parameters<typeof audit>[1], id: string, userId: string) => {
    await db.update(attendance).set({ status: 'missed', updatedAt: new Date().toISOString() }).where(eq(attendance.id, id))
    await audit(db, req, { action: 'attendance.missed_clock_out', entity: 'attendance', entityId: id, meta: { userId } })
  }

  /** Checks for times typed by HR: order, not in the future, at most 24 h, no overlap with the person's other records. */
  const checkSpan = async (userId: string, clockIn: string, clockOut: string | null, excludeId?: string) => {
    const now = Date.now()
    const a = Date.parse(clockIn)
    if (a > now + 60_000) throw badRequest('Clock-in cannot be in the future.')
    if (clockOut) {
      const b = Date.parse(clockOut)
      if (b <= a) throw badRequest('Clock-out must be after clock-in.')
      if (b > now + 60_000) throw badRequest('Clock-out cannot be in the future.')
      if (b - a > 24 * 3600_000) throw badRequest('One record cannot be longer than 24 hours. Split it into two.')
    }
    const end = clockOut ?? new Date(now).toISOString()
    const others = await db.select().from(attendance).where(and(eq(attendance.userId, userId), excludeId ? ne(attendance.id, excludeId) : undefined, lt(attendance.clockIn, end)))
    const clash = others.find((o) => (o.clockOut ?? (o.status === 'open' ? new Date(now).toISOString() : o.clockIn)) > clockIn)
    if (clash) throw conflict(`These times overlap another record (${fmtLocal(clash.clockIn)} → ${clash.clockOut ? fmtLocal(clash.clockOut) : 'still open'}). Correct that one instead.`, 'OVERLAP')
  }

  /** First day absences count for each person: the later of "attendance began" (first record ever) and their account creation. */
  const startDates = async (people: { id: string; createdAt: string }[]) => {
    const [first] = await db.select({ at: min(attendance.clockIn) }).from(attendance)
    const began = first?.at ? localDate(new Date(first.at).toISOString(), rules.timeZone) : localDate(new Date().toISOString(), rules.timeZone)
    return Object.fromEntries(people.map((p) => { const joined = localDate(p.createdAt, rules.timeZone); return [p.id, joined > began ? joined : began] }))
  }

  // ---------- everyone: my own clock ----------
  app.get('/attendance/rules', { onRequest: authenticate, schema: { tags, summary: 'Working-time rules used for lateness and the report', response: { 200: rulesOut } } }, async () => rules)

  app.get('/attendance/me', { onRequest: authenticate, schema: { tags, summary: 'My current session and my records in a date range', querystring: z.object({ from: day, to: day }), response: { 200: z.object({ current: recordOut.nullable(), records: z.array(recordOut), serverTime: isoTs, startDate: z.string() }) } } }, async (req) => {
    const me = auth(req).user.id
    checkRange(req.query.from, req.query.to)
    const open = await openOf(me)
    if (open && isStale(open, rules, new Date())) await markMissed(req, open.id, me)
    const records = await inRange(req.query.from, req.query.to, [me])
    const cur = await openOf(me)
    const [u] = await db.select({ id: users.id, createdAt: users.createdAt }).from(users).where(eq(users.id, me)).limit(1)
    const starts = await startDates(u ? [u] : [])
    return { current: cur ? await one(cur.id) : null, records, serverTime: new Date().toISOString(), startDate: starts[me] ?? localDate(new Date().toISOString(), rules.timeZone) }
  })

  app.post('/attendance/clock-in', { onRequest: authenticate, schema: { tags, summary: 'Clock in now (server time). 409 ALREADY_CLOCKED_IN when a session is open', body: z.object({ note }), response: { 201: recordOut } } }, async (req, reply) => {
    const me = auth(req).user.id
    const open = await openOf(me)
    if (open) {
      if (!isStale(open, rules, new Date())) throw conflict('You are already clocked in. Clock out first.', 'ALREADY_CLOCKED_IN')
      await markMissed(req, open.id, me) // forgot to clock out last time: close that one as missed and start fresh
    }
    let row
    try {
      ;[row] = await db.insert(attendance).values({ userId: me, clockIn: new Date().toISOString(), noteIn: req.body.note, source: 'self' }).returning({ id: attendance.id })
    } catch (err) {
      if (String((err as { code?: string }).code ?? err).includes('23505')) throw conflict('You are already clocked in. Clock out first.', 'ALREADY_CLOCKED_IN')
      throw err
    }
    if (!row) throw new Error('attendance insert failed')
    await audit(db, req, { action: 'attendance.clock_in', entity: 'attendance', entityId: row.id })
    return reply.code(201).send(await one(row.id))
  })

  app.post('/attendance/clock-out', { onRequest: authenticate, schema: { tags, summary: 'Clock out now (server time). 409 NOT_CLOCKED_IN or MISSED_CLOCK_OUT', body: z.object({ note }), response: { 200: recordOut } } }, async (req) => {
    const me = auth(req).user.id
    const open = await openOf(me)
    if (!open) throw conflict('You are not clocked in.', 'NOT_CLOCKED_IN')
    if (isStale(open, rules, new Date())) {
      await markMissed(req, open.id, me)
      throw conflict(`Your clock-in from ${localDate(open.clockIn, rules.timeZone)} is more than ${rules.maxShiftHours} hours old, so it was marked as a missed clock-out. Ask HR to correct it, then clock in again.`, 'MISSED_CLOCK_OUT')
    }
    const now = new Date().toISOString()
    if (now <= open.clockIn) throw conflict('Wait a moment before clocking out.', 'TOO_SOON')
    await db.update(attendance).set({ clockOut: now, status: 'closed', noteOut: req.body.note, updatedAt: now }).where(and(eq(attendance.id, open.id), eq(attendance.status, 'open')))
    await audit(db, req, { action: 'attendance.clock_out', entity: 'attendance', entityId: open.id })
    return one(open.id)
  })

  // ---------- HR: view ----------
  app.get('/attendance', { onRequest: guard('attendance.view'), schema: { tags, summary: 'Records in a date range (attendance.view)', querystring: rangeQuery, response: { 200: z.object({ data: z.array(recordOut) }) } } }, async (req) => {
    checkRange(req.query.from, req.query.to)
    return { data: await inRange(req.query.from, req.query.to, req.query.userId ? [req.query.userId] : undefined) }
  })

  app.get('/attendance/today', { onRequest: guard('attendance.view'), schema: { tags, summary: 'Who is in, who has left, who has not clocked in today (attendance.view)', response: { 200: z.object({ date: z.string(), people: z.array(z.object({ userId: z.uuid(), name: z.string(), email: z.string(), state: z.enum(['in', 'out', 'not_in']), since: isoTs.nullable(), late: z.boolean() })) }) } } }, async () => {
    const now = new Date()
    const today = localDate(now.toISOString(), rules.timeZone)
    const people = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.status, 'active')).orderBy(asc(users.name))
    const recs = await inRange(today, today)
    const { days } = buildReport(recs, people.map((p) => p.id), today, today, rules, now)
    return {
      date: today,
      people: people.map((p) => {
        const mine = recs.filter((r) => r.userId === p.id)
        const open = mine.find((r) => r.status === 'open' && !isStale(r, rules, now))
        const d = days.find((x) => x.userId === p.id)
        return { userId: p.id, name: p.name, email: p.email, state: open ? 'in' as const : mine.length ? 'out' as const : 'not_in' as const, since: open?.clockIn ?? mine.at(-1)?.clockOut ?? null, late: !!d?.late }
      }),
    }
  })

  app.get('/attendance/report', { onRequest: guard('attendance.view'), schema: { tags, summary: 'Day-by-day rows and a per-person summary (attendance.view)', querystring: rangeQuery.extend({ includeInactive: z.enum(['true', 'false']).default('false') }) } }, async (req) => {
    const { from, to, userId } = req.query
    checkRange(from, to)
    const people = await db.select({ id: users.id, name: users.name, email: users.email, status: users.status, createdAt: users.createdAt }).from(users)
      .where(userId ? eq(users.id, userId) : req.query.includeInactive === 'true' ? undefined : eq(users.status, 'active')).orderBy(asc(users.name))
    if (userId && !people.length) throw notFound('User')
    const recs = await inRange(from, to, people.map((p) => p.id))
    const report = buildReport(recs, people.map((p) => p.id), from, to, rules, new Date(), await startDates(people))
    return { rules, from, to, people: people.map(({ id, name, email }) => ({ id, name, email })), ...report, records: recs }
  })

  // ---------- HR: corrections ----------
  const notOwn = (req: Parameters<typeof auth>[0], userId: string) => {
    if (auth(req).user.id === userId) throw forbidden('You cannot correct your own attendance. Ask another HR person.')
  }

  app.post('/attendance', { onRequest: guard('attendance.manage'), schema: { tags, summary: 'Add a record for someone who forgot to clock (attendance.manage)', body: z.object({ userId: z.uuid(), clockIn: isoTs, clockOut: isoTs, reason, noteIn: note }), response: { 201: recordOut } } }, async (req, reply) => {
    const { userId, clockIn, clockOut } = req.body
    notOwn(req, userId)
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1)
    if (!u) throw notFound('User')
    await checkSpan(userId, clockIn, clockOut)
    const [row] = await db.insert(attendance).values({ userId, clockIn, clockOut, status: 'closed', noteIn: req.body.noteIn, source: 'hr', editedBy: auth(req).user.id, editReason: req.body.reason }).returning({ id: attendance.id })
    if (!row) throw new Error('attendance insert failed')
    await audit(db, req, { action: 'attendance.add', entity: 'attendance', entityId: row.id, meta: { userId, clockIn, clockOut, reason: req.body.reason } })
    return reply.code(201).send(await one(row.id))
  })

  app.patch('/attendance/:id', { onRequest: guard('attendance.manage'), schema: { tags, summary: 'Correct a record; a reason is required (attendance.manage)', params: idParam, body: z.object({ clockIn: isoTs.optional(), clockOut: isoTs.optional(), reason }), response: { 200: recordOut } } }, async (req) => {
    const cur = await one(req.params.id)
    notOwn(req, cur.userId)
    const clockIn = req.body.clockIn ?? cur.clockIn
    const clockOut = req.body.clockOut ?? cur.clockOut
    if (!clockOut && cur.status !== 'open') throw badRequest('Add the clock-out time for a missed clock-out.')
    await checkSpan(cur.userId, clockIn, clockOut, cur.id)
    await db.update(attendance).set({ clockIn, clockOut, status: clockOut ? 'closed' : cur.status, source: 'hr', editedBy: auth(req).user.id, editReason: req.body.reason, updatedAt: new Date().toISOString() }).where(eq(attendance.id, cur.id))
    await audit(db, req, { action: 'attendance.correct', entity: 'attendance', entityId: cur.id, meta: { before: { clockIn: cur.clockIn, clockOut: cur.clockOut, status: cur.status }, after: { clockIn, clockOut }, reason: req.body.reason } })
    return one(cur.id)
  })

  app.delete('/attendance/:id', { onRequest: guard('attendance.manage'), schema: { tags, summary: 'Delete a wrong record; a reason is required (attendance.manage)', params: idParam, querystring: z.object({ reason }), response: { 200: okBody } } }, async (req) => {
    const cur = await one(req.params.id)
    notOwn(req, cur.userId)
    await db.delete(attendance).where(eq(attendance.id, cur.id))
    await audit(db, req, { action: 'attendance.delete', entity: 'attendance', entityId: cur.id, meta: { userId: cur.userId, clockIn: cur.clockIn, clockOut: cur.clockOut, reason: req.query.reason } })
    return { ok: true as const }
  })

}
