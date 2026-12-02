import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { emailAttachments, sentEmails } from '../src/db/schema.js'
import { MAX_ATTACH_BYTES, sanitizeFileName } from '../src/lib/attachment-files.js'
import { createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let mkt: Session
let mkt2: Session
let pm: Session
let viewer: Session

export const PDF = (n = 64) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(Math.max(0, n - 9), 0x20)])
export const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)])
export const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)])
export const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('....[Content_Types].xml....'), Buffer.alloc(16, 3)])
export const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(32, 4)])
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

type Att = { id: string; name: string; size: number; type: string }
const upload = (s: Session | null, name: string, data: Buffer, contentType = 'application/pdf') =>
  json<Att>(env, 'POST', '/email-attachments', s, { name, contentType, base64: data.toString('base64') })
const code = (b: unknown) => (b as { error: { code: string; details?: { code?: string } } }).error

beforeAll(async () => {
  env = await createEnv()
  mkt = await userWithRole(env, 'mkt')
  mkt2 = await userWithRole(env, 'mkt')
  pm = await userWithRole(env, 'pm')
  viewer = await userWithRole(env, 'viewer')
})
afterAll(async () => { await env.close() })

describe('uploading', () => {
  it('stores a file and returns its metadata and exact bytes', async () => {
    const data = PDF(500)
    const r = await upload(mkt, 'Proposal Q4.pdf', data)
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ name: 'Proposal Q4.pdf', size: 500, type: 'application/pdf' })
    const meta = await json<Att>(env, 'GET', `/email-attachments/${r.body.id}`, mkt)
    expect(meta.body).toEqual(r.body)
    const dl = await env.app.inject({ method: 'GET', url: `/api/v1/email-attachments/${r.body.id}/content`, headers: mkt.auth })
    expect(dl.statusCode).toBe(200)
    expect(Buffer.compare(dl.rawPayload, data)).toBe(0)
    expect(dl.headers['content-type']).toBe('application/pdf')
    expect(dl.headers['x-content-type-options']).toBe('nosniff')
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="Proposal Q4\.pdf"/)
    const [row] = await env.db.select().from(emailAttachments).where(eq(emailAttachments.id, r.body.id))
    expect(row?.sha256).toHaveLength(64)
    expect(Buffer.isBuffer(row?.data)).toBe(true)
  })

  it('accepts every allowed type', async () => {
    expect((await upload(mkt, 'a.png', PNG, 'image/png')).status).toBe(201)
    expect((await upload(mkt, 'a.JPG', JPG, 'image/jpeg')).status).toBe(201)
    expect((await upload(mkt, 'a.jpeg', JPG, 'image/jpeg')).status).toBe(201)
    expect((await upload(mkt, 'a.docx', DOCX, DOCX_MIME)).status).toBe(201)
    expect((await upload(mkt, 'a.zip', ZIP, 'application/x-zip-compressed')).status).toBe(201)
    expect((await upload(mkt, 'a.txt', Buffer.from('hello'), 'text/plain')).status).toBe(201)
    expect((await upload(mkt, 'a.csv', Buffer.from('a,b\n1,2'), 'application/vnd.ms-excel')).status).toBe(201)
    expect((await upload(mkt, 'octet.pdf', PDF(), 'application/octet-stream')).status).toBe(201) // magic bytes decide
  })

  it('needs mkt.send: 401 / 403', async () => {
    expect((await upload(null, 'a.pdf', PDF())).status).toBe(401)
    expect((await upload(pm, 'a.pdf', PDF())).status).toBe(403)
    expect((await upload(viewer, 'a.pdf', PDF())).status).toBe(403)
  })

  it('rejects files over 3 MB with 413 and a clear message, accepts exactly 3 MB', async () => {
    const tooBig = await upload(mkt, 'big.pdf', PDF(MAX_ATTACH_BYTES + 1))
    expect(tooBig.status).toBe(413)
    expect(code(tooBig.body).code).toBe('PAYLOAD_TOO_LARGE')
    expect(code(tooBig.body)).toMatchObject({ message: expect.stringContaining('3 MB') })
    expect((await upload(mkt, 'huge.pdf', PDF(5 * 1024 * 1024))).status).toBe(413) // beyond the request body limit
    expect((await upload(mkt, 'edge.pdf', PDF(MAX_ATTACH_BYTES))).status).toBe(201)
  })

  it('blocks programs and scripts, and anything outside the allow list', async () => {
    for (const name of ['setup.exe', 'run.bat', 'x.cmd', 'x.js', 'x.vbs', 'x.scr', 'x.msi', 'x.com', 'x.ps1', 'x.sh', 'x.jar', 'x.lnk']) {
      const r = await upload(mkt, name, Buffer.from('echo hi'), 'text/plain')
      expect(r.status, name).toBe(400)
      expect(code(r.body).details?.code, name).toBe('BLOCKED_TYPE')
    }
    expect(code((await upload(mkt, 'pic.gif', Buffer.from('GIF89a'), 'image/gif')).body).details?.code).toBe('TYPE_NOT_ALLOWED')
    expect((await upload(mkt, 'noext', PDF())).status).toBe(400)
  })

  it('checks the declared MIME type against the extension', async () => {
    const r = await upload(mkt, 'a.pdf', PDF(), 'image/png')
    expect(r.status).toBe(400)
    expect(code(r.body).details?.code).toBe('MIME_MISMATCH')
    expect((await upload(mkt, 'a.docx', DOCX, 'application/pdf')).status).toBe(400)
  })

  it('checks the real content (magic bytes), not just the name', async () => {
    expect(code((await upload(mkt, 'fake.pdf', Buffer.from('just text'), 'application/pdf')).body).details?.code).toBe('MAGIC_MISMATCH')
    expect((await upload(mkt, 'fake.png', PDF(), 'image/png')).status).toBe(400)
    expect((await upload(mkt, 'fake.jpg', PNG, 'image/jpeg')).status).toBe(400)
    expect((await upload(mkt, 'fake.docx', ZIP, DOCX_MIME)).status).toBe(400) // a zip without [Content_Types].xml
    expect((await upload(mkt, 'fake.zip', PDF(), 'application/zip')).status).toBe(400)
    expect((await upload(mkt, 'bin.txt', Buffer.from([0x68, 0x00, 0x69]), 'text/plain')).status).toBe(400)
    expect((await upload(mkt, 'prog.pdf', Buffer.concat([Buffer.from('MZ'), PDF()]), 'application/pdf')).status).toBe(400) // a program in disguise
    expect((await upload(mkt, 'script.txt', Buffer.from('#!/bin/sh\nrm -rf /'), 'text/plain')).status).toBe(400)
    expect((await upload(mkt, 'empty.pdf', Buffer.alloc(0), 'application/pdf')).status).toBe(400)
  })

  it('rejects invalid base64', async () => {
    const r = await json(env, 'POST', '/email-attachments', mkt, { name: 'a.pdf', contentType: 'application/pdf', base64: '%%%not base64%%%' })
    expect(r.status).toBe(400)
  })

  it('sanitises the file name', async () => {
    expect((await upload(mkt, '../../etc/passwd/report.pdf', PDF())).body.name).toBe('report.pdf')
    expect((await upload(mkt, 'C:\\Users\\me\\Doc.pdf', PDF())).body.name).toBe('Doc.pdf')
    expect((await upload(mkt, 'bad\u0000na\u0007me\n.pdf', PDF())).body.name).toBe('badname.pdf')
    expect(sanitizeFileName('..hidden.pdf')).toBe('hidden.pdf')
    expect(sanitizeFileName('a<b>:"|?*.pdf')).toBe('ab.pdf')
    expect(sanitizeFileName(`${'x'.repeat(300)}.pdf`)).toHaveLength(255)
    expect(sanitizeFileName(`${'x'.repeat(300)}.pdf`).endsWith('.pdf')).toBe(true)
    expect((await upload(mkt, '../', PDF())).status).toBe(400)
  })
})

describe('reading and deleting', () => {
  it('only the uploader or someone with mkt.send can read it', async () => {
    const r = (await upload(mkt, 'private.pdf', PDF())).body
    expect((await json(env, 'GET', `/email-attachments/${r.id}`, null)).status).toBe(401)
    expect((await json(env, 'GET', `/email-attachments/${r.id}`, mkt2)).status).toBe(200) // mkt.send
    expect((await json(env, 'GET', `/email-attachments/${r.id}`, pm)).status).toBe(403)
    const dl = await env.app.inject({ method: 'GET', url: `/api/v1/email-attachments/${r.id}/content`, headers: pm.auth })
    expect(dl.statusCode).toBe(403)
    const [row] = await env.db.select({ by: emailAttachments.createdBy }).from(emailAttachments).where(eq(emailAttachments.id, r.id))
    expect(row?.by).toBe(mkt.userId)
    expect((await json(env, 'GET', '/email-attachments/00000000-0000-4000-8000-000000000000', mkt)).status).toBe(404)
  })

  it('deletes an unused file; one used by a broadcast cannot be deleted', async () => {
    const a = (await upload(mkt, 'del.pdf', PDF())).body
    expect((await json(env, 'DELETE', `/email-attachments/${a.id}`, pm)).status).toBe(403)
    expect((await json(env, 'DELETE', `/email-attachments/${a.id}`, mkt)).status).toBe(200)
    expect((await json(env, 'GET', `/email-attachments/${a.id}`, mkt)).status).toBe(404)
    const used = (await upload(mkt, 'used.pdf', PDF())).body
    const b = await json<{ id: string }>(env, 'POST', '/broadcasts', mkt, { name: 'N', subject: 'S', body: 'B', attachments: [used.id] })
    expect(b.status).toBe(201)
    const del = await json(env, 'DELETE', `/email-attachments/${used.id}`, mkt)
    expect(del.status).toBe(409)
    expect(code(del.body).code).toBe('IN_USE')
  })
})

describe('one-off email to a lead with attachments', () => {
  it('sends the files and records their names in sent_emails', async () => {
    const imp = await json<{ created: number }>(env, 'POST', '/leads/import', mkt, { records: [{ name: 'Una Lead', company: 'Acme', email: 'una@mail.test' }] })
    expect(imp.body.created).toBe(1)
    const leadId = (await json<{ data: { id: string }[] }>(env, 'GET', '/leads?q=una@mail.test', mkt)).body.data[0]?.id as string
    const a = (await upload(mkt, 'Offer.pdf', PDF(100))).body
    const b = (await upload(mkt, 'logo.png', PNG, 'image/png')).body
    const before = env.mail.outbox.length
    const r = await json<{ status: string; attachments: string[] }>(env, 'POST', `/leads/${leadId}/emails`, mkt, { subject: 'Hello {{firstName}}', body: 'See attached', attachmentIds: [a.id, b.id] })
    expect(r.status).toBe(201)
    expect(r.body.attachments).toEqual(['Offer.pdf', 'logo.png'])
    const sent = env.mail.outbox.slice(before)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.attachments?.map((x) => x.name)).toEqual(['Offer.pdf', 'logo.png'])
    expect(Buffer.compare(sent[0]?.attachments?.[0]?.content ?? Buffer.alloc(0), PDF(100))).toBe(0)
    const [row] = await env.db.select().from(sentEmails).where(eq(sentEmails.leadId, leadId))
    expect(row?.attachments).toEqual(['Offer.pdf', 'logo.png'])
    const hist = await json<{ data: { attachments: string[] }[] }>(env, 'GET', `/leads/${leadId}/emails`, mkt)
    expect(hist.body.data[0]?.attachments).toEqual(['Offer.pdf', 'logo.png'])
    // unknown id, and plain emails without files still work
    expect((await json(env, 'POST', `/leads/${leadId}/emails`, mkt, { subject: 'x', body: 'y', attachmentIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400)
    const plain = await json<{ attachments: string[] }>(env, 'POST', `/leads/${leadId}/emails`, mkt, { subject: 'x', body: 'y' })
    expect(plain.body.attachments).toEqual([])
  })
})
