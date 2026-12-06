import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { users } from '../src/db/schema.js'
import { createMsIdTokenVerifier } from '../src/lib/ms-id-token.js'
import { adminLogin, createEnv, json, type TestEnv } from './helpers.js'

const CLIENT = '11111111-2222-3333-4444-555555555555'
const TENANT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const OTHER = 'ffffffff-0000-0000-0000-000000000000'
let env: TestEnv
let sign: (claims: Record<string, unknown>, opts?: { aud?: string; iss?: string }) => Promise<string>

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }
  const keys = createLocalJWKSet({ keys: [jwk] })
  sign = (claims, opts = {}) => {
    const tid = (claims.tid as string) ?? TENANT
    return new SignJWT({ tid, ...claims }).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? `https://login.microsoftonline.com/${tid}/v2.0`).setAudience(opts.aud ?? CLIENT)
      .setIssuedAt().setExpirationTime('5m').sign(privateKey)
  }
  env = await createEnv({}, { msVerify: createMsIdTokenVerifier({ clientId: CLIENT, tenants: [TENANT], keys }) })
})
afterAll(async () => { await env.close() })

const msLogin = (idToken: string) => env.app.inject({ method: 'POST', url: '/api/v1/auth/microsoft', payload: { idToken } })

describe('sign in with Microsoft', () => {
  it('says it is enabled', async () => {
    expect((await json<{ enabled: boolean }>(env, 'GET', '/auth/microsoft/config', null)).body.enabled).toBe(true)
  })

  it('signs in an existing active account by email', async () => {
    const r = await msLogin(await sign({ preferred_username: 'Admin@Test.ID', name: 'Admin' }))
    expect(r.statusCode).toBe(200)
    expect(r.json().user.email).toBe('admin@test.id')
    expect(r.cookies.some((c) => c.name === 'hf_refresh')).toBe(true)
  })

  it('creates a pending account for an unknown email, which an admin can approve', async () => {
    const t = await sign({ preferred_username: 'new.person@client.com', name: 'New Person' })
    expect((await msLogin(t)).statusCode).toBe(202)
    expect((await msLogin(t)).statusCode).toBe(202) // still waiting, no duplicate
    const [u] = await env.db.select().from(users).where(eq(users.email, 'new.person@client.com'))
    expect(u?.status).toBe('pending')
    const admin = await adminLogin(env)
    await json(env, 'POST', `/users/${u!.id}/approve`, admin, {})
    expect((await msLogin(t)).statusCode).toBe(200)
  })

  it('rejects wrong audience, wrong issuer, other tenants and junk', async () => {
    expect((await msLogin(await sign({ preferred_username: 'admin@test.id' }, { aud: 'someone-else' }))).statusCode).toBe(401)
    expect((await msLogin(await sign({ preferred_username: 'admin@test.id' }, { iss: 'https://evil.example/v2.0' }))).statusCode).toBe(401)
    expect((await msLogin(await sign({ preferred_username: 'admin@test.id', tid: OTHER }))).statusCode).toBe(401)
    expect((await msLogin('x'.repeat(40))).statusCode).toBe(401)
  })

  it('is off (404) when the server has no Microsoft app configured', async () => {
    const off = await createEnv()
    const r = await off.app.inject({ method: 'POST', url: '/api/v1/auth/microsoft', payload: { idToken: 'x'.repeat(40) } })
    expect(r.statusCode).toBe(404)
    expect((await json<{ enabled: boolean }>(off, 'GET', '/auth/microsoft/config', null)).body.enabled).toBe(false)
    await off.close()
  })
})
