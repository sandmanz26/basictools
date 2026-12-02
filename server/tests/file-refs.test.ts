import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let projectId: string
let invoiceId: string
let scheduleId: string

type Ref = { id: string; ownerType: string; ownerId: string; name: string; url: string; category: string; source: string; size: number | null; addedBy: string; addedAt: string }
const GHOST = '00000000-0000-4000-8000-000000000000'

beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  projectId = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'P' })).body.id
  invoiceId = (await json<{ id: string }>(env, 'POST', '/invoices', admin, { projectId, issueDate: '2026-11-01', dueDate: '2026-11-15' })).body.id
  scheduleId = (await json<{ id: string }>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, amount: 5, startDate: '2026-11-01' })).body.id
})
afterAll(async () => { await env.close() })

const add = (s: Session | null, over: Record<string, unknown> = {}) =>
  json<Ref>(env, 'POST', '/file-refs', s, { ownerType: 'project', ownerId: projectId, name: 'NDA.pdf', url: 'https://contoso.sharepoint.com/sites/x/NDA.pdf', category: 'nda', source: 'sharepoint', size: 1234, ...over })

describe('file refs', () => {
  it('adds, lists, edits and removes a link on a project and shows it as files on GET project', async () => {
    const r = await add(admin)
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ ownerType: 'project', ownerId: projectId, name: 'NDA.pdf', category: 'nda', source: 'sharepoint', size: 1234, addedBy: expect.any(String) })
    const list = await json<{ data: Ref[]; meta: { total: number } }>(env, 'GET', `/file-refs?ownerType=project&ownerId=${projectId}`, admin)
    expect(list.body.data.map((x) => x.id)).toEqual([r.body.id])
    expect(list.body.meta.total).toBe(1)
    const proj = await json<{ files: Ref[] }>(env, 'GET', `/projects/${projectId}`, admin)
    expect(proj.body.files.map((x) => x.id)).toEqual([r.body.id])

    const up = await json<Ref>(env, 'PATCH', `/file-refs/${r.body.id}`, admin, { name: 'NDA signed.pdf', category: 'agreement' })
    expect(up.body).toMatchObject({ name: 'NDA signed.pdf', category: 'agreement', url: r.body.url })
    expect((await json(env, 'DELETE', `/file-refs/${r.body.id}`, admin)).status).toBe(200)
    expect((await json(env, 'DELETE', `/file-refs/${r.body.id}`, admin)).status).toBe(404)
    expect((await json<{ files: Ref[] }>(env, 'GET', `/projects/${projectId}`, admin)).body.files).toEqual([])
  })

  it('defaults category to other and source to link', async () => {
    const r = await add(admin, { category: undefined, source: undefined, size: undefined, name: 'Spec', url: 'https://example.com/spec' })
    expect(r.body).toMatchObject({ category: 'other', source: 'link', size: null })
  })

  it('embeds links as attachments on invoices, schedules and schedule events', async () => {
    const a = await add(admin, { ownerType: 'invoice', ownerId: invoiceId, name: 'Signed copy', category: 'invoice' })
    const b = await add(admin, { ownerType: 'schedule', ownerId: scheduleId, name: 'Contract', category: 'agreement' })
    const key = `${scheduleId}:2026-11-01`
    const c = await add(admin, { ownerType: 'schedule_event', ownerId: key.toUpperCase(), name: 'Proof', category: 'tax' })
    expect(c.status).toBe(201)
    expect(c.body.ownerId).toBe(key) // uuid normalised to lower case
    expect((await json<{ attachments: Ref[] }>(env, 'GET', `/invoices/${invoiceId}`, admin)).body.attachments.map((x) => x.id)).toEqual([a.body.id])
    expect((await json<{ attachments: Ref[] }>(env, 'GET', `/schedules/${scheduleId}`, admin)).body.attachments.map((x) => x.id)).toEqual([b.body.id])
    const ev = await json<{ attachments: Ref[] }>(env, 'PUT', `/schedules/${scheduleId}/occurrences/2026-11-01`, admin, { paidNote: 'ok' })
    expect(ev.body.attachments.map((x) => x.id)).toEqual([c.body.id])
    const occ = await json<{ data: { date: string; event: { attachments: Ref[] } | null }[] }>(env, 'GET', `/schedules/${scheduleId}/occurrences?from=2026-11-01&to=2026-11-30`, admin)
    expect(occ.body.data[0]?.event?.attachments).toHaveLength(1)
  })

  it('rejects javascript:, data:, relative and ftp URLs, long names and bad enums', async () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'ftp://x.com/a', '/relative/path', 'not a url', ' JAVASCRIPT:alert(1)']) {
      expect((await add(admin, { url })).status, url).toBe(400)
    }
    expect((await add(admin, { name: 'x'.repeat(301) })).status).toBe(400)
    expect((await add(admin, { name: '   ' })).status).toBe(400)
    expect((await add(admin, { category: 'secret' })).status).toBe(400)
    expect((await add(admin, { source: 'dropbox' })).status).toBe(400)
    expect((await add(admin, { ownerType: 'candidate' })).status).toBe(400)
    const r = await add(admin)
    expect((await json(env, 'PATCH', `/file-refs/${r.body.id}`, admin, { url: 'javascript:alert(1)' })).status).toBe(400)
  })

  it('404 when the owner does not exist, 400 when the owner id is malformed', async () => {
    expect((await add(admin, { ownerId: GHOST })).status).toBe(404)
    expect((await add(admin, { ownerType: 'invoice', ownerId: GHOST })).status).toBe(404)
    expect((await add(admin, { ownerType: 'schedule', ownerId: GHOST })).status).toBe(404)
    expect((await add(admin, { ownerType: 'schedule_event', ownerId: `${GHOST}:2026-11-01` })).status).toBe(404)
    expect((await add(admin, { ownerId: 'nope' })).status).toBe(400)
    expect((await add(admin, { ownerType: 'schedule_event', ownerId: scheduleId })).status).toBe(400)
    expect((await add(admin, { ownerType: 'schedule_event', ownerId: `${scheduleId}:2026-13-45` })).status).toBe(400)
    expect((await json(env, 'GET', `/file-refs?ownerType=project&ownerId=${GHOST}`, admin)).status).toBe(404)
    expect((await json(env, 'GET', '/file-refs?ownerType=project', admin)).status).toBe(400)
    expect((await json(env, 'PATCH', `/file-refs/${GHOST}`, admin, { name: 'x' })).status).toBe(404)
  })

  it('project links need pm.edit, the rest need pm.invoice, reading needs module.pm, anonymous is 401', async () => {
    const pm = await userWithRole(env, 'pm') // pm.edit, no pm.invoice
    const viewer = await userWithRole(env, 'viewer') // module.pm only
    const mkt = await userWithRole(env, 'mkt') // no module.pm
    expect((await add(null)).status).toBe(401)
    expect((await add(pm)).status).toBe(201)
    expect((await add(pm, { ownerType: 'invoice', ownerId: invoiceId })).status).toBe(403)
    expect((await add(viewer)).status).toBe(403)
    expect((await json(env, 'GET', `/file-refs?ownerType=project&ownerId=${projectId}`, viewer)).status).toBe(200)
    expect((await json(env, 'GET', `/file-refs?ownerType=project&ownerId=${projectId}`, mkt)).status).toBe(403)
    const inv = await add(admin, { ownerType: 'invoice', ownerId: invoiceId })
    expect((await json(env, 'PATCH', `/file-refs/${inv.body.id}`, pm, { name: 'y' })).status).toBe(403)
    expect((await json(env, 'DELETE', `/file-refs/${inv.body.id}`, pm)).status).toBe(403)
    expect((await json(env, 'DELETE', `/file-refs/${inv.body.id}`, null)).status).toBe(401)
  })

  it('removes links together with their owner', async () => {
    const p = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Doomed' })).body.id
    const i = (await json<{ id: string }>(env, 'POST', '/invoices', admin, { projectId: p, issueDate: '2026-11-01', dueDate: '2026-11-15' })).body.id
    const s = (await json<{ id: string }>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId: p, amount: 5, startDate: '2026-11-01' })).body.id
    await add(admin, { ownerId: p })
    await add(admin, { ownerType: 'invoice', ownerId: i })
    await add(admin, { ownerType: 'schedule', ownerId: s })
    await add(admin, { ownerType: 'schedule_event', ownerId: `${s}:2026-11-01` })
    expect((await json(env, 'DELETE', `/projects/${p}`, admin)).status).toBe(200)
    const { fileRefs } = await import('../src/db/schema.js')
    const { inArray } = await import('drizzle-orm')
    const left = await env.db.select().from(fileRefs).where(inArray(fileRefs.ownerId, [p, i, s, `${s}:2026-11-01`]))
    expect(left).toEqual([])
  })
})
