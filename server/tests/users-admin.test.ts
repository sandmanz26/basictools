import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PASSWORD, adminLogin, createEnv, json, login, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let roleId: (key: string) => string
beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  const roles = (await json<{ data: { id: string; key: string }[] }>(env, 'GET', '/roles', admin)).body.data
  roleId = (key) => roles.find((r) => r.key === key)!.id
})
afterAll(async () => { await env.close() })

describe('admin creates users', () => {
  it('creates an active account that can sign in, and refuses a duplicate email', async () => {
    const made = await json<{ status: string; roleId: string }>(env, 'POST', '/users', admin, { name: 'Ayu', email: 'Ayu@Test.ID', password: PASSWORD, roleId: roleId('pm') })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ status: 'active', roleId: roleId('pm') })
    await login(env, 'ayu@test.id')
    const dup = await json(env, 'POST', '/users', admin, { name: 'X', email: 'ayu@test.id', password: PASSWORD, roleId: roleId('pm') })
    expect(dup.status).toBe(409)
  })

  it('refuses weak passwords and unknown roles', async () => {
    expect((await json(env, 'POST', '/users', admin, { name: 'W', email: 'w@test.id', password: 'short', roleId: roleId('pm') })).status).toBe(400)
    expect((await json(env, 'POST', '/users', admin, { name: 'W', email: 'w@test.id', password: PASSWORD, roleId: crypto.randomUUID() })).status).toBe(400)
  })

  it('only roles.manage can create users', async () => {
    const viewer = await userWithRole(env, 'viewer')
    expect((await json(env, 'POST', '/users', viewer, { name: 'Y', email: 'y@test.id', password: PASSWORD, roleId: roleId('viewer') })).status).toBe(403)
  })
})

describe('per-account Microsoft settings', () => {
  it('each user reads and writes only their own', async () => {
    const me = await userWithRole(env, 'viewer')
    expect((await json(env, 'GET', '/me/microsoft', me)).body).toMatchObject({ clientId: '', tenant: '' })
    const saved = { clientId: 'abc-123', tenant: 'organizations', sharepoint: { siteUrl: 'https://x.sharepoint.com/sites/P', folder: 'Docs' } }
    expect((await json(env, 'PUT', '/me/microsoft', me, saved)).status).toBe(200)
    expect((await json(env, 'GET', '/me/microsoft', me)).body).toEqual(saved)
    expect((await json(env, 'GET', '/me/microsoft', admin)).body).toMatchObject({ clientId: '' })
    expect((await json(env, 'GET', '/me/microsoft', null)).status).toBe(401)
  })
})
