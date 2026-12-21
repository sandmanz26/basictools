import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { candidates, cvFiles } from '../src/db/schema.js'
import { contactVars } from '../src/modules/broadcasts/render.js'
import { adminLogin, createEnv, json, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let projectId: string
type Err = { error: { code: string } }
type Project = { id: string; stages: { id: string; label: string }[] }
beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  projectId = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Guards' })).body.id
})
afterAll(async () => { await env.close() })

const PDF = Buffer.from('%PDF-1.4\n%%EOF').toString('base64')

describe('duplicates', () => {
  it('refuses the same person twice in the pool by email (any case) or phone (+62 vs 08)', async () => {
    const a = await json(env, 'POST', '/talents', admin, { name: 'Rina', email: 'Rina@X.id', phone: '+62 812-3456-7890' })
    expect(a.status).toBe(201)
    const byEmail = await json<Err>(env, 'POST', '/talents', admin, { name: 'Rina A', email: ' rina@x.id ' })
    expect(byEmail.status).toBe(409)
    expect(byEmail.body.error.code).toBe('DUPLICATE_TALENT')
    const byPhone = await json<Err>(env, 'POST', '/talents', admin, { name: 'R', phone: '0812 3456 7890' })
    expect(byPhone.status).toBe(409)
    // Blank contact details are not a duplicate.
    expect((await json(env, 'POST', '/talents', admin, { name: 'New talent' })).status).toBe(201)
    expect((await json(env, 'POST', '/talents', admin, { name: 'New talent' })).status).toBe(201)
  })

  it('adds a talent to a project only once, also with parallel requests', async () => {
    const t = await json<{ id: string }>(env, 'POST', '/talents', admin, { name: 'Par', email: 'par@x.id' })
    const res = await Promise.all([1, 2, 3].map(() => json<{ added: number }>(env, 'POST', `/projects/${projectId}/candidates/from-talents`, admin, { talentIds: [t.body.id], positionId: null })))
    expect(res.reduce((n, r) => n + r.body.added, 0)).toBe(1)
    const rows = await env.db.select().from(candidates).where(eq(candidates.talentId, t.body.id))
    expect(rows).toHaveLength(1)
  })

  it('refuses changing an email to one another person already uses', async () => {
    const a = await json<{ id: string }>(env, 'POST', '/talents', admin, { name: 'A', email: 'a1@x.id' })
    await json(env, 'POST', '/talents', admin, { name: 'B', email: 'b1@x.id' })
    const r = await json<Err>(env, 'PATCH', `/talents/${a.body.id}`, admin, { email: 'B1@x.id' })
    expect(r.status).toBe(409)
    expect(r.body.error.code).toBe('CONTACT_IN_USE')
    expect((await json(env, 'PATCH', `/talents/${a.body.id}`, admin, { email: 'a1@x.id' })).status).toBe(200) // own email is fine
    const c = await json<{ id: string }>(env, 'POST', `/projects/${projectId}/candidates`, admin, { name: 'C', email: 'c1@x.id' })
    const viaCandidate = await json<Err>(env, 'PATCH', `/candidates/${c.body.id}`, admin, { email: 'b1@x.id' })
    expect(viaCandidate.status).toBe(409)
  })
})

describe('salary range', () => {
  it('refuses min > max on talents, candidates and positions (also against the saved value)', async () => {
    expect((await json<Err>(env, 'POST', '/talents', admin, { name: 'S', salaryMin: 20_000_000, salaryMax: 5_000_000 })).body.error.code).toBe('SALARY_RANGE')
    const t = await json<{ id: string }>(env, 'POST', '/talents', admin, { name: 'S2', salaryMax: 10_000_000 })
    expect((await json(env, 'PATCH', `/talents/${t.body.id}`, admin, { salaryMin: 12_000_000 })).status).toBe(400)
    expect((await json(env, 'POST', `/projects/${projectId}/candidates`, admin, { name: 'S3', salaryMin: 9, salaryMax: 1 })).status).toBe(400)
    const p = await json<{ id: string }>(env, 'POST', `/projects/${projectId}/positions`, admin, { title: 'P', salaryMin: 5_000_000, salaryMax: 8_000_000 })
    expect((await json(env, 'PATCH', `/positions/${p.body.id}`, admin, { salaryMax: 1_000_000 })).status).toBe(400)
  })
  it('import keeps the person but drops an upside-down range', async () => {
    const r = await json<{ created: number }>(env, 'POST', '/talents/import', admin, { records: [{ name: 'Imp', email: 'imp@x.id', salaryMin: 9_000_000, salaryMax: 1_000_000 }] })
    expect(r.body.created).toBe(1)
  })
})

describe('stages', () => {
  it('refuses a stage list that drops a stage still holding candidates', async () => {
    const p = (await json<Project>(env, 'GET', `/projects/${projectId}`, admin)).body
    const used = p.stages[0]!
    await json(env, 'POST', `/projects/${projectId}/candidates`, admin, { name: 'Stuck', stage: used.id })
    const r = await json<Err>(env, 'PATCH', `/projects/${projectId}`, admin, { stages: p.stages.slice(1) })
    expect(r.status).toBe(409)
    expect(r.body.error.code).toBe('STAGE_IN_USE')
    // Renaming / reordering keeps ids and is fine.
    expect((await json(env, 'PATCH', `/projects/${projectId}`, admin, { stages: [...p.stages].reverse() })).status).toBe(200)
  })
})

describe('CV files', () => {
  it('refuses an unknown CV id and deletes the old file when replaced or the talent is deleted', async () => {
    expect((await json<Err>(env, 'POST', '/talents', admin, { name: 'CV0', cvFileId: '00000000-0000-4000-8000-000000000000' })).body.error.code).toBe('CV_NOT_FOUND')
    const f1 = (await json<{ id: string }>(env, 'POST', '/talents/cv', admin, { name: 'a.pdf', base64: PDF })).body.id
    const f2 = (await json<{ id: string }>(env, 'POST', '/talents/cv', admin, { name: 'b.pdf', base64: PDF })).body.id
    const t = await json<{ id: string }>(env, 'POST', '/talents', admin, { name: 'CV1', cvFileId: f1 })
    await json(env, 'PATCH', `/talents/${t.body.id}`, admin, { cvFileId: f2 })
    expect(await env.db.select().from(cvFiles).where(eq(cvFiles.id, f1))).toHaveLength(0)
    await json(env, 'DELETE', `/talents/${t.body.id}`, admin)
    expect(await env.db.select().from(cvFiles).where(eq(cvFiles.id, f2))).toHaveLength(0)
  })
})

describe('email greeting', () => {
  it('uses Bapak/Ibu and falls back to the neutral form', () => {
    expect(contactVars('Sari Dewi', 'Ibu')).toMatchObject({ salutation: 'Ibu', greeting: 'Ibu Sari', firstName: 'Sari' })
    expect(contactVars('Bpk. Budi', '')).toMatchObject({ salutation: 'Bapak', greeting: 'Bapak Budi', firstName: 'Budi' })
    expect(contactVars('Budi', '')).toMatchObject({ salutation: 'Bapak/Ibu', greeting: 'Bapak/Ibu' })
  })
  it('stores the salutation on a lead and refuses other values', async () => {
    expect((await json<{ salutation: string }>(env, 'POST', '/leads', admin, { name: 'L', salutation: 'Ibu' })).body.salutation).toBe('Ibu')
    expect((await json(env, 'POST', '/leads', admin, { name: 'L', salutation: 'Dr' })).status).toBe(400)
  })
})
