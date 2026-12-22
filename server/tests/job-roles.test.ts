import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session

type JobRole = { id: string; title: string; department: string; level: string; description: string; createdBy: string }

beforeAll(async () => { env = await createEnv(); admin = await adminLogin(env) })
afterAll(async () => { await env.close() })

describe('job roles (company role catalog)', () => {
  it('creates with a browser id, edits, lists, searches and deletes', async () => {
    const id = randomUUID()
    const c = await json<JobRole>(env, 'POST', '/job-roles', admin, { id, title: 'Data Engineer', department: 'Engineering', createdBy: 'Admin' })
    expect(c.status).toBe(201)
    expect(c.body).toMatchObject({ id, title: 'Data Engineer', department: 'Engineering', level: '', description: '', createdBy: 'Admin' })
    const up = await json<JobRole>(env, 'PATCH', `/job-roles/${id}`, admin, { level: 'Senior' })
    expect(up.body).toMatchObject({ title: 'Data Engineer', level: 'Senior' })
    const list = await json<{ data: JobRole[] }>(env, 'GET', '/job-roles?q=data', admin)
    expect(list.body.data.map((r) => r.id)).toContain(id)
    expect((await json(env, 'DELETE', `/job-roles/${id}`, admin)).status).toBe(200)
    expect((await json(env, 'GET', `/job-roles/${id}`, admin)).status).toBe(404)
  })

  it('titles are unique, case-insensitive (409 ROLE_EXISTS), but a role may keep its own title on edit', async () => {
    const a = await json<JobRole>(env, 'POST', '/job-roles', admin, { title: 'QA Engineer' })
    expect(a.status).toBe(201)
    const dup = await json<{ error: { code: string } }>(env, 'POST', '/job-roles', admin, { title: '  qa engineer ' })
    expect(dup.status).toBe(409)
    expect(dup.body.error.code).toBe('ROLE_EXISTS')
    expect((await json(env, 'PATCH', `/job-roles/${a.body.id}`, admin, { title: 'QA Engineer', department: 'Quality' })).status).toBe(200)
    const b = await json<JobRole>(env, 'POST', '/job-roles', admin, { title: 'Tester' })
    expect((await json(env, 'PATCH', `/job-roles/${b.body.id}`, admin, { title: 'qa ENGINEER' })).status).toBe(409)
  })

  it('collapses inner spaces, so "Data  Engineer" is the same role as "Data Engineer"', async () => {
    const a = await json<JobRole>(env, 'POST', '/job-roles', admin, { title: 'Data   Engineer' })
    expect(a.status).toBe(201)
    expect(a.body.title).toBe('Data Engineer')
    expect((await json(env, 'POST', '/job-roles', admin, { title: 'data engineer' })).status).toBe(409)
    expect((await json(env, 'POST', '/job-roles', admin, { title: 'Data  engineer' })).status).toBe(409)
  })

  it('deleting a role leaves positions with that title alone', async () => {
    const p = await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Roles project' })
    const r = await json<JobRole>(env, 'POST', '/job-roles', admin, { title: 'Product Designer' })
    const pos = await json<{ id: string }>(env, 'POST', `/projects/${p.body.id}/positions`, admin, { title: 'Product Designer' })
    expect((await json(env, 'DELETE', `/job-roles/${r.body.id}`, admin)).status).toBe(200)
    const after = await json<{ title: string }>(env, 'GET', `/positions/${pos.body.id}`, admin)
    expect(after.status).toBe(200)
    expect(after.body.title).toBe('Product Designer')
  })

  it('HR and PM may write (positions.edit); marketing and viewer may not; anonymous is 401', async () => {
    const hr = await userWithRole(env, 'hr')
    const pm = await userWithRole(env, 'pm')
    const mkt = await userWithRole(env, 'mkt')
    const viewer = await userWithRole(env, 'viewer')
    expect((await json(env, 'POST', '/job-roles', hr, { title: 'Recruiter' })).status).toBe(201)
    expect((await json(env, 'POST', '/job-roles', pm, { title: 'Scrum Master' })).status).toBe(201)
    expect((await json(env, 'POST', '/job-roles', mkt, { title: 'Nope' })).status).toBe(403)
    expect((await json(env, 'POST', '/job-roles', viewer, { title: 'Nope' })).status).toBe(403)
    expect((await json(env, 'GET', '/job-roles', pm)).status).toBe(200)
    expect((await json(env, 'GET', '/job-roles', mkt)).status).toBe(403)
    expect((await json(env, 'GET', '/job-roles', null)).status).toBe(401)
  })
})
