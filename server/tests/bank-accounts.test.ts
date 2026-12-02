import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let projectId: string

type Bank = { id: string; bank: string; number: string; holder: string; currency: string; swift: string; branch: string }

beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  projectId = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'P' })).body.id
})
afterAll(async () => { await env.close() })

const newBank = async (over: Record<string, unknown> = {}) => {
  const r = await json<Bank>(env, 'POST', '/bank-accounts', admin, { bank: 'BCA', number: '123-456', holder: 'PT Kita', currency: 'IDR', ...over })
  expect(r.status).toBe(201)
  return r.body
}

describe('bank accounts', () => {
  it('creates, reads, edits and lists with defaults', async () => {
    const b = await newBank({ currency: 'USD', swift: 'CENAIDJA', branch: 'Jakarta' })
    expect(b).toMatchObject({ bank: 'BCA', currency: 'USD', swift: 'CENAIDJA', branch: 'Jakarta' })
    const min = await json<Bank>(env, 'POST', '/bank-accounts', admin, { bank: 'Mandiri', number: '9' })
    expect(min.body).toMatchObject({ currency: 'IDR', holder: '', swift: '', branch: '' })
    const up = await json<Bank>(env, 'PATCH', `/bank-accounts/${b.id}`, admin, { holder: 'PT Baru' })
    expect(up.body).toMatchObject({ holder: 'PT Baru', bank: 'BCA', swift: 'CENAIDJA' })
    expect((await json<Bank>(env, 'GET', `/bank-accounts/${b.id}`, admin)).body.holder).toBe('PT Baru')
    const list = await json<{ data: Bank[]; meta: { total: number } }>(env, 'GET', '/bank-accounts', admin)
    expect(list.body.data.map((x) => x.id)).toContain(b.id)
    expect(list.body.meta.total).toBeGreaterThanOrEqual(2)
  })

  it('rejects an unknown currency and a missing account', async () => {
    expect((await json(env, 'POST', '/bank-accounts', admin, { bank: 'X', number: '1', currency: 'EUR' })).status).toBe(400)
    expect((await json(env, 'GET', '/bank-accounts/00000000-0000-4000-8000-000000000000', admin)).status).toBe(404)
  })

  it('read needs module.pm, write needs pm.invoice, anonymous is 401', async () => {
    const viewer = await userWithRole(env, 'viewer') // module.pm only
    const pm = await userWithRole(env, 'pm') // pm.edit but not pm.invoice
    const mkt = await userWithRole(env, 'mkt') // no module.pm
    expect((await json(env, 'GET', '/bank-accounts', viewer)).status).toBe(200)
    expect((await json(env, 'GET', '/bank-accounts', mkt)).status).toBe(403)
    expect((await json(env, 'POST', '/bank-accounts', viewer, { bank: 'X', number: '1' })).status).toBe(403)
    expect((await json(env, 'POST', '/bank-accounts', pm, { bank: 'X', number: '1' })).status).toBe(403)
    expect((await json(env, 'GET', '/bank-accounts', null)).status).toBe(401)
  })

  it('blocks deleting an account in use (409 with counts); ?force=true detaches it and nothing breaks', async () => {
    const b = await newBank({ bank: 'Used' })
    const inv = await json<{ id: string; bankId: string | null }>(env, 'POST', '/invoices', admin, { projectId, issueDate: '2026-11-01', dueDate: '2026-11-15', bankId: b.id, items: [{ description: 'x', qty: 1, unitPrice: 100 }] })
    expect(inv.body.bankId).toBe(b.id)
    const sch = await json<{ id: string; bankId: string | null }>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, amount: 5, startDate: '2026-11-01', bankId: b.id })
    expect(sch.body.bankId).toBe(b.id)

    const blocked = await json<{ error: { code: string; details: { invoices: number; schedules: number } } }>(env, 'DELETE', `/bank-accounts/${b.id}`, admin)
    expect(blocked.status).toBe(409)
    expect(blocked.body.error.code).toBe('BANK_IN_USE')
    expect(blocked.body.error.details).toEqual({ invoices: 1, schedules: 1 })
    expect((await json(env, 'GET', `/bank-accounts/${b.id}`, admin)).status).toBe(200)

    const forced = await json<{ ok: boolean; detached: { invoices: number; schedules: number } }>(env, 'DELETE', `/bank-accounts/${b.id}?force=true`, admin)
    expect(forced.status).toBe(200)
    expect(forced.body.detached).toEqual({ invoices: 1, schedules: 1 })
    expect((await json<{ bankId: string | null }>(env, 'GET', `/invoices/${inv.body.id}`, admin)).body.bankId).toBeNull()
    expect((await json<{ bankId: string | null }>(env, 'GET', `/schedules/${sch.body.id}`, admin)).body.bankId).toBeNull()
  })

  it('deletes an unused account straight away and rejects a bank id that does not exist on invoices/schedules', async () => {
    const b = await newBank({ bank: 'Spare' })
    expect((await json(env, 'DELETE', `/bank-accounts/${b.id}`, admin)).status).toBe(200)
    const ghost = '00000000-0000-4000-8000-000000000000'
    expect((await json(env, 'POST', '/invoices', admin, { projectId, issueDate: '2026-11-01', dueDate: '2026-11-15', bankId: ghost })).status).toBe(400)
    expect((await json(env, 'POST', '/schedules', admin, { kind: 'payable', amount: 1, startDate: '2026-11-01', bankId: ghost })).status).toBe(400)
  })
})
