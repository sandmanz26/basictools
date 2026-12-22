import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

// What the web app relies on when leads, invoices, schedules and the invoice template are saved on the server.
let env: TestEnv
let admin: Session
const projectId = randomUUID()
beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  await json(env, 'POST', '/projects', admin, { id: projectId, name: 'Sync' })
})
afterAll(async () => { await env.close() })

type Lead = { id: string; email: string; stage: string; phone: string; company: string; custom: Record<string, string> }
type Inv = { id: string; number: string; status: string; sentAt: string | null; scheduleKey: string | null; balanceDue: number; payments: { id: string }[] }
type Ev = { scheduleId: string; occurrenceDate: string; paidAt: string | null; issuedAt: string | null; invoiceId: string | null; invoiceNo: string }
type List<T> = { data: T[]; meta: { total: number } }

describe('leads', () => {
  it('keeps browser ids, and an id can never be changed by a PATCH', async () => {
    const id = randomUUID()
    expect((await json<Lead>(env, 'POST', '/leads', admin, { id, name: 'A', stage: 'new' })).body.id).toBe(id)
    expect((await json<Lead>(env, 'PATCH', `/leads/${id}`, admin, { id: randomUUID(), company: 'Co' })).body).toMatchObject({ id, company: 'Co' })
    const col = randomUUID()
    expect((await json<{ id: string }>(env, 'POST', '/lead-columns', admin, { id: col, label: 'Region' })).body.id).toBe(col)
  })

  it('import with onDuplicate=update merges only non-empty fields', async () => {
    const id = randomUUID()
    await json(env, 'POST', '/leads', admin, { id, name: 'Dup', email: 'dup@x.id', phone: '0812', stage: 'new', custom: { a: '1' } })
    const r = await json<{ created: number; updated: number; skipped: number }>(env, 'POST', '/leads/import', admin, {
      onDuplicate: 'update', records: [{ email: 'DUP@x.id', company: 'NewCo', phone: '', custom: { b: '2' } }, { id: randomUUID(), email: 'fresh@x.id' }],
    })
    expect(r.body).toMatchObject({ created: 1, updated: 1, skipped: 0 })
    expect((await json<Lead>(env, 'GET', `/leads/${id}`, admin)).body).toMatchObject({ phone: '0812', company: 'NewCo', custom: { a: '1', b: '2' } })
  })

  it('pages through a bulk import without repeating or losing rows', async () => {
    await json(env, 'POST', '/leads/import', admin, { records: Array.from({ length: 250 }, (_, i) => ({ id: randomUUID(), name: `L${i}`, email: `bulk${i}@x.id` })) })
    const seen: string[] = []
    let total = 1
    for (let page = 1; seen.length < total; page++) {
      const r = (await json<List<Lead>>(env, 'GET', `/leads?page=${page}&pageSize=100`, admin)).body
      total = r.meta.total
      seen.push(...r.data.map((l) => l.id))
    }
    expect(new Set(seen).size).toBe(total)
  })

  it('removing a stage moves its leads', async () => {
    const { stages } = (await json<{ stages: { id: string }[] }>(env, 'GET', '/settings/mkt-stages', admin)).body
    const [first, second, third] = stages
    const a = randomUUID()
    await json(env, 'POST', '/leads', admin, { id: a, name: 'S', stage: second?.id })
    await json(env, 'PUT', '/settings/mkt-stages', admin, { stages: stages.filter((s) => s.id !== second?.id), moveTo: third?.id })
    expect((await json<Lead>(env, 'GET', `/leads/${a}`, admin)).body.stage).toBe(third?.id)
    await json(env, 'PUT', '/settings/mkt-stages', admin, { stages: stages.filter((s) => s.id === first?.id) })
    expect((await json<Lead>(env, 'GET', `/leads/${a}`, admin)).body.stage).toBe(first?.id)
  })
})

describe('invoices', () => {
  const base = { projectId, issueDate: '2026-12-01', dueDate: '2026-12-15', taxPct: 0 }

  it('keeps browser ids for the invoice and its payment; accepts a blank line; refuses the same id twice', async () => {
    const id = randomUUID()
    const pay = randomUUID()
    const c = await json<Inv>(env, 'POST', '/invoices', admin, { ...base, id, items: [{ description: '', qty: 1, unitPrice: 1000 }] })
    expect(c.status).toBe(201)
    expect(c.body.id).toBe(id)
    expect((await json(env, 'POST', '/invoices', admin, { ...base, id })).status).toBe(409)
    await json(env, 'POST', `/invoices/${id}/status`, admin, { status: 'sent', sentAt: null })
    const p = await json<Inv>(env, 'POST', `/invoices/${id}/payments`, admin, { id: pay, date: '2026-12-10', amount: 1000 })
    // Marked by hand and then paid: it was never emailed, so sentAt stays empty.
    expect(p.body).toMatchObject({ status: 'paid', sentAt: null, payments: [{ id: pay }] })
    expect((await json<Inv>(env, 'DELETE', `/invoices/${id}/payments/${pay}`, admin)).body.status).toBe('sent')
  })

  it('a schedule makes the invoice with the browser id, once, and events are listed', async () => {
    const sch = randomUUID()
    const id = randomUUID()
    const day = '2026-12-05'
    expect((await json<{ id: string }>(env, 'POST', '/schedules', admin, { id: sch, kind: 'receivable', projectId, title: 'Monthly', amount: 500, day: 5, startDate: '2026-12-01' })).body.id).toBe(sch)
    expect((await json<Inv>(env, 'POST', `/schedules/${sch}/occurrences/${day}/invoice`, admin, { id })).body.id).toBe(id)
    expect((await json<Inv>(env, 'POST', `/schedules/${sch}/occurrences/${day}/invoice`, admin, { id: randomUUID() })).body.id).toBe(id)
    const ev = async () => (await json<List<Ev>>(env, 'GET', '/schedule-events', admin)).body.data.find((e) => e.scheduleId === sch)
    expect(await ev()).toMatchObject({ occurrenceDate: day, invoiceId: id })
    await json(env, 'POST', `/invoices/${id}/status`, admin, { status: 'paid' })
    expect((await ev())?.paidAt).not.toBeNull()
    await json(env, 'POST', `/invoices/${id}/status`, admin, { status: 'sent' })
    expect((await ev())?.paidAt).toBeNull()
  })

  it('an existing invoice can be brought over with its schedule link; an unknown schedule is refused', async () => {
    const sch = randomUUID()
    await json(env, 'POST', '/schedules', admin, { id: sch, kind: 'receivable', projectId, title: 'Old', amount: 1, day: 1, startDate: '2026-11-01' })
    const r = await json<Inv>(env, 'POST', '/invoices', admin, { ...base, number: 'OLD-77', scheduleKey: `${sch}:2026-11-01` })
    expect(r.body).toMatchObject({ number: 'OLD-77', scheduleKey: `${sch}:2026-11-01` })
    const list = (await json<List<Ev>>(env, 'GET', '/schedule-events', admin)).body.data
    expect(list.find((e) => e.scheduleId === sch)).toMatchObject({ invoiceId: r.body.id, invoiceNo: 'OLD-77' })
    expect((await json(env, 'POST', '/invoices', admin, { ...base, scheduleKey: `${randomUUID()}:2026-11-01` })).status).toBe(404)
  })

  it('renaming to a number that is taken is a clear 409', async () => {
    const a = await json<Inv>(env, 'POST', '/invoices', admin, { ...base, number: 'TAKEN-1' })
    const b = await json<Inv>(env, 'POST', '/invoices', admin, base)
    expect(a.status).toBe(201)
    expect((await json(env, 'PATCH', `/invoices/${b.body.id}`, admin, { number: 'TAKEN-1' })).status).toBe(409)
  })

  it('needs pm.invoice', async () => {
    const viewer = await userWithRole(env, 'viewer')
    expect((await json(env, 'GET', '/schedule-events', viewer)).status).toBe(403)
  })
})

it('bank accounts and document links keep browser ids', async () => {
  const b = randomUUID()
  expect((await json<{ id: string }>(env, 'POST', '/bank-accounts', admin, { id: b, bank: 'BCA', number: '1' })).body.id).toBe(b)
  const f = randomUUID()
  expect((await json<{ id: string }>(env, 'POST', '/file-refs', admin, { id: f, ownerType: 'project', ownerId: projectId, name: 'x', url: 'https://x.id/a' })).body.id).toBe(f)
})
