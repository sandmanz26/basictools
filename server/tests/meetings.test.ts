import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let pm: Session
let viewer: Session
let mkt: Session
let projectId: string

type Meeting = { id: string; projectId: string; title: string; date: string; startTime: string; endTime: string; status: string; attendees: string[]; outlookId: string; number: number | null; joinUrl: string }
type Summary = { held: number; planned: number; cancelled: number; firstDate: string | null; lastDate: string | null; nextPlanned: string | null; peopleCount: number }
type List = { data: Meeting[]; meta: { total: number }; summary: Summary }

const create = (body: Record<string, unknown>, s: Session | null = pm, pid = projectId) => json<Meeting>(env, 'POST', `/projects/${pid}/meetings`, s, body)
const list = (qs = '', pid = projectId) => json<List>(env, 'GET', `/projects/${pid}/meetings${qs}`, pm)

beforeAll(async () => {
  env = await createEnv()
  admin = await userWithRole(env, 'admin')
  pm = await userWithRole(env, 'pm')
  viewer = await userWithRole(env, 'viewer')
  mkt = await userWithRole(env, 'mkt')
  projectId = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Meetings' })).body.id
})
afterAll(async () => { await env.close() })

describe('project meetings', () => {
  let m1: Meeting, m2: Meeting, m3: Meeting, m4: Meeting

  it('creates meetings and numbers them by date, start time and creation (cancelled get none)', async () => {
    const a = await create({ title: 'Kickoff later', date: '2026-03-10', startTime: '10:00', endTime: '11:00', attendees: ['Ann', 'bob@x.id'], status: 'held' })
    expect(a.status).toBe(201)
    m1 = a.body
    expect(m1.number).toBe(1)
    // Earlier date, created later: becomes #1 and pushes the first one to #2.
    m2 = (await create({ title: 'Earlier', date: '2026-03-05', startTime: '09:00', attendees: ['ann', 'Cy'], status: 'held' })).body
    expect(m2.number).toBe(1)
    m3 = (await create({ title: 'Cancelled', date: '2026-03-07', status: 'cancelled' })).body
    expect(m3.number).toBeNull()
    m4 = (await create({ title: 'Ahead', date: '2026-04-01', startTime: '14:00', outlookId: 'AAMk-outlook-1', joinUrl: 'https://teams.microsoft.com/l/x' })).body
    expect(m4.status).toBe('planned')
    expect(m4.number).toBe(3)
    const l = await list()
    expect(l.status).toBe(200)
    const nums = Object.fromEntries(l.body.data.map((m) => [m.title, m.number]))
    expect(nums).toEqual({ Earlier: 1, 'Kickoff later': 2, Cancelled: null, Ahead: 3 })
    expect(l.body.data.map((m) => m.title)).toEqual(['Ahead', 'Kickoff later', 'Cancelled', 'Earlier']) // newest first
    expect((await json<Meeting>(env, 'GET', `/meetings/${m1.id}`, pm)).body.number).toBe(2)
  })

  it('summary mirrors the stat cards', async () => {
    const l = await list('?today=2026-03-20')
    expect(l.body.summary).toEqual({ held: 2, planned: 1, cancelled: 1, firstDate: '2026-03-05', lastDate: '2026-03-10', nextPlanned: '2026-04-01', peopleCount: 3 })
    // After 1 April the planned one has come: held, nothing ahead.
    expect((await list('?today=2026-05-01')).body.summary).toMatchObject({ held: 3, planned: 0, nextPlanned: null, lastDate: '2026-04-01' })
  })

  it('filters by status, date range and text', async () => {
    expect((await list('?status=held')).body.data.map((m) => m.title).sort()).toEqual(['Earlier', 'Kickoff later'])
    expect((await list('?from=2026-03-06&to=2026-03-31')).body.data.map((m) => m.title).sort()).toEqual(['Cancelled', 'Kickoff later'])
    expect((await list('?q=kick')).body.meta.total).toBe(1)
    expect((await list('?q=cy')).body.data.map((m) => m.title)).toEqual(['Earlier']) // attendee
    expect((await list('?q=%25')).body.meta.total).toBe(0) // wildcards are literal
    // The summary is for the whole project, whatever the filter.
    expect((await list('?status=held&today=2026-03-20')).body.summary.cancelled).toBe(1)
  })

  it('keeps a client made id and validates fields', async () => {
    const id = randomUUID()
    const r = await create({ id, title: 'Client id', date: '2026-06-01' })
    expect(r.status).toBe(201)
    expect(r.body.id).toBe(id)
    expect((await create({ title: 'x', date: '2026-06-01', startTime: '10:00', endTime: '10:00' })).status).toBe(400)
    expect((await create({ title: 'x', date: '2026-06-01', startTime: '11:00', endTime: '10:00' })).status).toBe(400)
    expect((await create({ title: 'x', date: '2026-06-01', startTime: '25:00' })).status).toBe(400)
    expect((await create({ title: 'x', date: '2026-06-01', startTime: '09:00', endTime: '10:30' })).status).toBe(201)
    expect((await create({ title: 'x', date: '2026-06-01', joinUrl: 'javascript:alert(1)' })).status).toBe(400)
    expect((await create({ title: 'x', date: 'June' })).status).toBe(400)
    expect((await create({ title: 'x', date: '2026-06-01', status: 'later' })).status).toBe(400)
    expect((await create({ title: 'x', date: '2026-06-01' }, pm, randomUUID())).status).toBe(404)
  })

  it('patch validates the end against the stored start and renumbers when cancelled', async () => {
    expect((await json(env, 'PATCH', `/meetings/${m1.id}`, pm, { endTime: '09:30' })).status).toBe(400) // start is 10:00
    const ok = await json<Meeting>(env, 'PATCH', `/meetings/${m1.id}`, pm, { endTime: '12:00', summary: 'Notes', decisions: 'Ship it' })
    expect(ok.status).toBe(200)
    const c = await json<Meeting>(env, 'PATCH', `/meetings/${m2.id}`, pm, { status: 'cancelled' })
    expect(c.body.number).toBeNull()
    expect((await json<Meeting>(env, 'GET', `/meetings/${m1.id}`, pm)).body.number).toBe(1)
    await json(env, 'PATCH', `/meetings/${m2.id}`, pm, { status: 'held' })
  })

  it('refuses the same outlookId twice in one project, allows it in another', async () => {
    const dup = await create({ title: 'Again', date: '2026-04-02', outlookId: 'AAMk-outlook-1' })
    expect(dup.status).toBe(409)
    expect((dup.body as unknown as { error: { code: string } }).error.code).toBe('MEETING_ALREADY_ATTACHED')
    const other = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Other' })).body.id
    expect((await create({ title: 'Elsewhere', date: '2026-04-02', outlookId: 'AAMk-outlook-1' }, pm, other)).status).toBe(201)
    const free = (await create({ title: 'Free', date: '2026-04-03', outlookId: 'AAMk-outlook-2' })).body
    expect((await json(env, 'PATCH', `/meetings/${free.id}`, pm, { outlookId: 'AAMk-outlook-1' })).status).toBe(409)
    expect((await json(env, 'PATCH', `/meetings/${free.id}`, pm, { outlookId: 'AAMk-outlook-2', title: 'Same id, own row' })).status).toBe(200)
    expect((await create({ title: 'Manual a', date: '2026-04-04' })).status).toBe(201) // empty ids never clash
    expect((await create({ title: 'Manual b', date: '2026-04-04' })).status).toBe(201)
  })

  it('permissions: 401 without a token, read needs module.pm, write needs pm.edit', async () => {
    expect((await json(env, 'GET', `/projects/${projectId}/meetings`, null)).status).toBe(401)
    expect((await json(env, 'POST', `/projects/${projectId}/meetings`, null, { title: 'x', date: '2026-06-01' })).status).toBe(401)
    expect((await json(env, 'GET', `/meetings/${m1.id}`, null)).status).toBe(401)
    expect((await json(env, 'GET', `/projects/${projectId}/meetings`, viewer)).status).toBe(200)
    expect((await create({ title: 'x', date: '2026-06-01' }, viewer)).status).toBe(403)
    expect((await json(env, 'PATCH', `/meetings/${m1.id}`, viewer, { title: 'y' })).status).toBe(403)
    expect((await json(env, 'DELETE', `/meetings/${m1.id}`, viewer)).status).toBe(403)
    expect((await json(env, 'GET', `/projects/${projectId}/meetings`, mkt)).status).toBe(403)
    expect((await json(env, 'GET', `/meetings/${m1.id}`, mkt)).status).toBe(403)
  })

  it('deletes a meeting, and deleting the project removes its meetings', async () => {
    expect((await json(env, 'DELETE', `/meetings/${m3.id}`, pm)).status).toBe(200)
    expect((await json(env, 'GET', `/meetings/${m3.id}`, pm)).status).toBe(404)
    const pid = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Doomed' })).body.id
    const m = (await create({ title: 'Gone soon', date: '2026-06-01' }, pm, pid)).body
    expect((await json(env, 'DELETE', `/projects/${pid}`, admin)).status).toBe(200)
    expect((await json(env, 'GET', `/meetings/${m.id}`, pm)).status).toBe(404)
  })
})

describe('meeting follow-ups', () => {
  const oid = 'AAMkAGI2=/outlook+id=='
  const url = `/meeting-followups/${encodeURIComponent(oid)}`

  it('stores done / skipped per user and can undo', async () => {
    const other = await userWithRole(env, 'mkt')
    expect((await json<{ data: unknown[] }>(env, 'GET', '/meeting-followups', mkt)).body.data).toEqual([])
    const put = await json<{ outlookId: string; status: string; sent: number; at: string }>(env, 'PUT', url, mkt, { status: 'done', sent: 3 })
    expect(put.status).toBe(200)
    expect(put.body).toMatchObject({ outlookId: oid, status: 'done', sent: 3 })
    const again = await json<{ status: string; sent: number }>(env, 'PUT', url, mkt, { status: 'skipped' })
    expect(again.body).toMatchObject({ status: 'skipped', sent: 0 })
    const mine = await json<{ data: { outlookId: string; status: string }[] }>(env, 'GET', '/meeting-followups', mkt)
    expect(mine.body.data).toHaveLength(1)
    expect(mine.body.data[0]).toMatchObject({ outlookId: oid, status: 'skipped' })
    expect((await json<{ data: unknown[] }>(env, 'GET', '/meeting-followups', other)).body.data).toEqual([]) // per user
    expect((await json(env, 'DELETE', url, other)).status).toBe(200) // someone else's undo touches nothing of mine
    expect((await json<{ data: unknown[] }>(env, 'GET', '/meeting-followups', mkt)).body.data).toHaveLength(1)
    expect((await json(env, 'DELETE', url, mkt)).status).toBe(200)
    expect((await json<{ data: unknown[] }>(env, 'GET', '/meeting-followups', mkt)).body.data).toEqual([])
  })

  it('needs mkt.send and validates the body', async () => {
    expect((await json(env, 'GET', '/meeting-followups', null)).status).toBe(401)
    expect((await json(env, 'GET', '/meeting-followups', pm)).status).toBe(403)
    expect((await json(env, 'PUT', url, pm, { status: 'done' })).status).toBe(403)
    expect((await json(env, 'DELETE', url, pm)).status).toBe(403)
    expect((await json(env, 'PUT', url, mkt, { status: 'maybe' })).status).toBe(400)
    expect((await json(env, 'PUT', url, mkt, { status: 'done', sent: -1 })).status).toBe(400)
  })
})
