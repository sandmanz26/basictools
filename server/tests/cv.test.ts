import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { aiExtract } from '../src/modules/talents/cv.js'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
beforeAll(async () => { env = await createEnv(); admin = await adminLogin(env) })
afterAll(async () => { await env.close() })

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64')
type Err = { error: { code: string } }

describe('CV files', () => {
  it('uploads a CV, links it to a talent and downloads it back', async () => {
    const up = await json<{ id: string; name: string; size: number }>(env, 'POST', '/talents/cv', admin, { name: 'budi.pdf', contentType: 'application/pdf', base64: PDF })
    expect(up.status).toBe(201)
    const t = await json<{ id: string; cvFileId: string; cvFileName: string; cvUrl: string }>(env, 'POST', '/talents', admin, { name: 'Budi', cvFileId: up.body.id, cvFileName: 'budi.pdf', cvUrl: 'https://drive.google.com/x' })
    expect(t.status).toBe(201)
    expect(t.body).toMatchObject({ cvFileId: up.body.id, cvFileName: 'budi.pdf', cvUrl: 'https://drive.google.com/x' })
    const res = await env.app.inject({ method: 'GET', url: `/api/v1/talents/cv/${up.body.id}/content`, headers: admin.auth })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/pdf')
    // Clearing the file
    const cleared = await json<{ cvFileId: string | null }>(env, 'PATCH', `/talents/${t.body.id}`, admin, { cvFileId: null, cvFileName: '' })
    expect(cleared.body.cvFileId).toBeNull()
  })

  it('rejects non-CV file types, a fake PDF and a javascript: link', async () => {
    const xlsx = await json<Err>(env, 'POST', '/talents/cv', admin, { name: 'a.xlsx', base64: PDF })
    expect(xlsx.status).toBe(400)
    const exe = await json<Err>(env, 'POST', '/talents/cv', admin, { name: 'a.exe', base64: PDF })
    expect(exe.status).toBe(400)
    const fake = await json<Err>(env, 'POST', '/talents/cv', admin, { name: 'a.pdf', base64: Buffer.from('not a pdf').toString('base64') })
    expect(fake.status).toBe(400)
    const bad = await json<Err>(env, 'POST', '/talents', admin, { name: 'X', cvUrl: 'javascript:alert(1)' })
    expect(bad.status).toBe(400)
  })

  it('needs candidates.edit to upload and module.hr to download', async () => {
    const viewer = await userWithRole(env, 'viewer')
    const up = await json(env, 'POST', '/talents/cv', viewer, { name: 'a.pdf', base64: PDF })
    expect(up.status).toBe(403)
    const res = await env.app.inject({ method: 'GET', url: '/api/v1/talents/cv/00000000-0000-4000-8000-000000000000/content' })
    expect(res.statusCode).toBe(401)
    const missing = await json(env, 'GET', '/talents/cv/00000000-0000-4000-8000-000000000000/content', admin)
    expect(missing.status).toBe(404)
  })

  it('AI extraction is off without a key (501) and the config says so', async () => {
    const cfg = await json<{ ai: boolean }>(env, 'GET', '/talents/cv/config', admin)
    expect(cfg.body.ai).toBe(false)
    const r = await json<Err>(env, 'POST', '/talents/cv/extract', admin, { text: 'Budi Santoso budi@x.id React TypeScript' })
    expect(r.status).toBe(501)
    expect(r.body.error.code).toBe('NOT_CONFIGURED')
  })
})

describe('aiExtract', () => {
  it('parses the JSON reply and trims fields', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'Here: {"name":" Budi ","email":"b@x.id","phone":"0812","skills":"React","portfolio":"","summary":"FE dev","extra":1}' }] }), { status: 200 }))
    const f = await aiExtract('key', 'claude-haiku-5-5', 'cv text', fetcher as unknown as typeof fetch)
    expect(f).toEqual({ name: 'Budi', email: 'b@x.id', phone: '0812', skills: 'React', portfolio: '', summary: 'FE dev' })
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('key')
  })
  it('throws AI_FAILED on an error status or unreadable reply', async () => {
    await expect(aiExtract('k', 'm', 't', (async () => new Response('', { status: 500 })) as unknown as typeof fetch)).rejects.toMatchObject({ code: 'AI_FAILED' })
    await expect(aiExtract('k', 'm', 't', (async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'sorry' }] }))) as unknown as typeof fetch)).rejects.toMatchObject({ code: 'AI_FAILED' })
  })
})
