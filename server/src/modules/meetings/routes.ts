import { and, count, desc, eq, gte, ilike, lte, ne, or, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { meetingFollowups, projectMeetings, projects } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { todayStr } from '../../lib/dates.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { likePattern, offsetOf, pageMeta } from '../../lib/pagination.js'
import { dateStr, httpUrlOrEmpty, idParam, isoTs, okBody, patchOf } from '../../lib/schemas.js'
import { auth, guard } from '../../plugins/authz.js'

const hhmm = z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm, e.g. 09:30')])
const status = z.enum(['planned', 'held', 'cancelled'])

const meetingIn = z.object({
  /** Optional client-generated id, so the browser can create and show a record before the server answers. */
  id: z.uuid().optional(),
  title: z.string().trim().min(1).max(300),
  date: dateStr,
  startTime: hhmm.default(''),
  endTime: hhmm.default(''),
  attendees: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
  summary: z.string().max(20_000).default(''),
  decisions: z.string().max(20_000).default(''),
  location: z.string().max(300).default(''),
  joinUrl: httpUrlOrEmpty.default(''),
  /** Outlook calendar event id when the meeting was attached from the calendar. Unique within a project. */
  outlookId: z.string().trim().max(300).default(''),
  status: status.default('planned'),
})
const { id: _id, ...meetingFields } = meetingIn.shape
const meetingPatch = patchOf(z.object(meetingFields))

const meetingOut = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  date: z.string(),
  startTime: z.string(),
  endTime: z.string(),
  attendees: z.array(z.string()),
  summary: z.string(),
  decisions: z.string(),
  location: z.string(),
  joinUrl: z.string(),
  outlookId: z.string(),
  status,
  createdBy: z.uuid().nullable(),
  createdAt: isoTs,
  updatedAt: isoTs,
  /** "Meeting #n": position among the project's non-cancelled meetings (date, start time, creation). Null when cancelled. */
  number: z.number().int().nullable(),
})
const summaryOut = z.object({
  held: z.number(),
  planned: z.number(),
  cancelled: z.number(),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  nextPlanned: z.string().nullable(),
  peopleCount: z.number(),
})
const listQuery = z.object({
  status: status.optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  q: z.string().trim().max(200).optional(),
  /** Day treated as "today" for held / planned (default: today, UTC). */
  today: dateStr.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(100),
})

type Row = typeof projectMeetings.$inferSelect

/** Meeting numbers for one project: non-cancelled meetings ordered by date, start time, creation; cancelled get none. */
export function meetingNumbers(rows: Pick<Row, 'id' | 'date' | 'startTime' | 'createdAt' | 'status'>[]): Map<string, number> {
  const live = rows
    .filter((m) => m.status !== 'cancelled')
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return new Map(live.map((m, i) => [m.id, i + 1]))
}

/**
 * The numbers behind the stat cards of the meetings page. Like the web app's meetingSummary, a non-cancelled meeting
 * counts as held when its status is held or its day has come; the rest are planned.
 */
export function summarize(rows: Pick<Row, 'date' | 'status' | 'attendees'>[], today: string) {
  const live = rows.filter((m) => m.status !== 'cancelled')
  const isHeld = (m: Pick<Row, 'date' | 'status'>) => m.status === 'held' || m.date <= today
  const held = live.filter(isHeld).map((m) => m.date).sort()
  const planned = live.filter((m) => !isHeld(m)).map((m) => m.date).sort()
  return {
    held: held.length,
    planned: planned.length,
    cancelled: rows.length - live.length,
    firstDate: held[0] ?? null,
    lastDate: held[held.length - 1] ?? null,
    nextPlanned: planned[0] ?? null,
    peopleCount: new Set(live.flatMap((m) => m.attendees.map((a) => a.trim().toLowerCase()).filter(Boolean))).size,
  }
}

export const meetingRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['project meetings']
  const read = guard('module.pm')
  const write = guard('pm.edit')

  const ensureProject = async (id: string) => {
    const [p] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).limit(1)
    if (!p) throw notFound('Project')
  }
  const getRow = async (id: string) => {
    const [m] = await db.select().from(projectMeetings).where(eq(projectMeetings.id, id)).limit(1)
    if (!m) throw notFound('Meeting')
    return m
  }
  const numbersFor = async (projectId: string) => {
    const rows = await db
      .select({ id: projectMeetings.id, date: projectMeetings.date, startTime: projectMeetings.startTime, createdAt: projectMeetings.createdAt, status: projectMeetings.status })
      .from(projectMeetings)
      .where(eq(projectMeetings.projectId, projectId))
    return meetingNumbers(rows)
  }
  const withNumber = (rows: Row[], nums: Map<string, number>) => rows.map((m) => ({ ...m, number: nums.get(m.id) ?? null }))

  const checkTimes = (start: string, end: string) => {
    if (start && end && end <= start) throw badRequest('The end time must be later than the start time.')
  }
  const checkOutlookId = async (projectId: string, outlookId: string, exceptId?: string) => {
    if (!outlookId) return
    const [dup] = await db
      .select({ id: projectMeetings.id })
      .from(projectMeetings)
      .where(and(eq(projectMeetings.projectId, projectId), eq(projectMeetings.outlookId, outlookId), exceptId ? ne(projectMeetings.id, exceptId) : undefined))
      .limit(1)
    if (dup) throw conflict('This Outlook meeting is already attached to the project.', 'MEETING_ALREADY_ATTACHED')
  }

  app.get(
    '/projects/:id/meetings',
    { onRequest: read, schema: { tags, summary: 'Meetings of a project, newest first, with sequence numbers and the stat-card summary', params: idParam, querystring: listQuery, response: { 200: z.object({ data: z.array(meetingOut), meta: pageMeta, summary: summaryOut }) } } },
    async (req) => {
      await ensureProject(req.params.id)
      const { status: st, from, to, q, today, page, pageSize } = req.query
      const all = await db.select().from(projectMeetings).where(eq(projectMeetings.projectId, req.params.id))
      const nums = meetingNumbers(all)
      const where = and(
        eq(projectMeetings.projectId, req.params.id),
        st ? eq(projectMeetings.status, st) : undefined,
        from ? gte(projectMeetings.date, from) : undefined,
        to ? lte(projectMeetings.date, to) : undefined,
        q ? or(ilike(projectMeetings.title, likePattern(q)), ilike(projectMeetings.summary, likePattern(q)), ilike(projectMeetings.decisions, likePattern(q)), ilike(projectMeetings.location, likePattern(q)), sql`${projectMeetings.attendees}::text ilike ${likePattern(q)}`) : undefined,
      )
      const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(projectMeetings).where(where)
      const rows = await db
        .select()
        .from(projectMeetings)
        .where(where)
        .orderBy(desc(projectMeetings.date), desc(projectMeetings.startTime), desc(projectMeetings.createdAt), desc(projectMeetings.id))
        .limit(pageSize)
        .offset(offsetOf({ page, pageSize }))
      return { data: withNumber(rows, nums), meta: { page, pageSize, total }, summary: summarize(all, today ?? todayStr()) }
    },
  )

  app.post('/projects/:id/meetings', { onRequest: write, schema: { tags, summary: 'Log or schedule a meeting. A duplicate outlookId in the project is a 409', params: idParam, body: meetingIn, response: { 201: meetingOut } } }, async (req, reply) => {
    await ensureProject(req.params.id)
    const { id, ...b } = req.body
    checkTimes(b.startTime, b.endTime)
    await checkOutlookId(req.params.id, b.outlookId)
    const [row] = await db
      .insert(projectMeetings)
      .values({ ...(id ? { id } : {}), ...b, projectId: req.params.id, createdBy: auth(req).user.id })
      .returning()
    if (!row) throw new Error('meeting insert failed')
    await audit(db, req, { action: 'meeting.create', entity: 'meeting', entityId: row.id, meta: { projectId: row.projectId } })
    return reply.code(201).send({ ...row, number: (await numbersFor(row.projectId)).get(row.id) ?? null })
  })

  app.get('/meetings/:id', { onRequest: read, schema: { tags, summary: 'Get a meeting', params: idParam, response: { 200: meetingOut } } }, async (req) => {
    const m = await getRow(req.params.id)
    return { ...m, number: (await numbersFor(m.projectId)).get(m.id) ?? null }
  })

  app.patch('/meetings/:id', { onRequest: write, schema: { tags, summary: 'Update a meeting', params: idParam, body: meetingPatch, response: { 200: meetingOut } } }, async (req) => {
    const cur = await getRow(req.params.id)
    const b = req.body
    checkTimes(b.startTime ?? cur.startTime, b.endTime ?? cur.endTime)
    if (b.outlookId !== undefined && b.outlookId !== cur.outlookId) await checkOutlookId(cur.projectId, b.outlookId, cur.id)
    const [row] = Object.keys(b).length ? await db.update(projectMeetings).set(b).where(eq(projectMeetings.id, cur.id)).returning() : [cur]
    const out = row ?? cur
    await audit(db, req, { action: 'meeting.update', entity: 'meeting', entityId: cur.id, meta: { projectId: cur.projectId } })
    return { ...out, number: (await numbersFor(out.projectId)).get(out.id) ?? null }
  })

  app.delete('/meetings/:id', { onRequest: write, schema: { tags, summary: 'Delete a meeting', params: idParam, response: { 200: okBody } } }, async (req) => {
    const m = await getRow(req.params.id)
    await db.delete(projectMeetings).where(eq(projectMeetings.id, m.id))
    await audit(db, req, { action: 'meeting.delete', entity: 'meeting', entityId: m.id, meta: { projectId: m.projectId, title: m.title } })
    return { ok: true as const }
  })

  // ---------- follow-up state of Outlook meetings, per user ----------
  const followTags = ['meeting follow-ups']
  const followOut = z.object({ outlookId: z.string(), status: z.enum(['done', 'skipped']), sent: z.number().int(), at: isoTs })
  const asFollow = (r: typeof meetingFollowups.$inferSelect) => ({ outlookId: r.outlookId, status: r.status === 'done' ? ('done' as const) : ('skipped' as const), sent: r.sentCount, at: r.at })
  const send = guard('mkt.send')

  app.get('/meeting-followups', { onRequest: send, schema: { tags: followTags, summary: 'Follow-up state (done / skipped) of the current user\'s meetings', response: { 200: z.object({ data: z.array(followOut) }) } } }, async (req) => {
    const rows = await db.select().from(meetingFollowups).where(eq(meetingFollowups.userId, auth(req).user.id)).orderBy(desc(meetingFollowups.at))
    return { data: rows.map(asFollow) }
  })

  const outlookParam = z.object({ outlookId: z.string().min(1).max(300) })
  app.put(
    '/meeting-followups/:outlookId',
    { onRequest: send, schema: { tags: followTags, summary: 'Mark a meeting follow-up done or skipped (replaces the earlier state)', params: outlookParam, body: z.object({ status: z.enum(['done', 'skipped']), sent: z.number().int().min(0).max(100_000).optional() }), response: { 200: followOut } } },
    async (req) => {
      const userId = auth(req).user.id
      const values = { userId, outlookId: req.params.outlookId, status: req.body.status, sentCount: req.body.sent ?? 0, at: new Date().toISOString() }
      const [row] = await db
        .insert(meetingFollowups)
        .values(values)
        .onConflictDoUpdate({ target: [meetingFollowups.userId, meetingFollowups.outlookId], set: { status: values.status, sentCount: values.sentCount, at: values.at } })
        .returning()
      if (!row) throw new Error('follow-up upsert failed')
      return asFollow(row)
    },
  )

  app.delete('/meeting-followups/:outlookId', { onRequest: send, schema: { tags: followTags, summary: 'Undo: forget the follow-up state of a meeting', params: outlookParam, response: { 200: okBody } } }, async (req) => {
    await db.delete(meetingFollowups).where(and(eq(meetingFollowups.userId, auth(req).user.id), eq(meetingFollowups.outlookId, req.params.outlookId)))
    return { ok: true as const }
  })
}
