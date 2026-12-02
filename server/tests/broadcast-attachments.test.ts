import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BroadcastWorker } from '../src/jobs/broadcast-worker.js'
import { broadcastRecipients, broadcasts, emailAttachments } from '../src/db/schema.js'
import type { MailMessage, MailProvider } from '../src/mail/provider.js'
import { createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let mkt: Session

class Capture implements MailProvider {
  readonly name = 'capture'
  sent: MailMessage[] = []
  async send(msg: MailMessage) {
    this.sent.push(msg)
    return { messageId: `cap-${this.sent.length}` }
  }
}
const worker = (mail: MailProvider) =>
  new BroadcastWorker({
    db: env.db,
    mail,
    clock: () => new Date(Date.now() + 1000), // recipients are due from their insert time
    config: { ...env.config, BROADCAST_PER_MINUTE: 50, BROADCAST_PER_DAY: 1000, BROADCAST_WINDOW_START_HOUR: 0, BROADCAST_WINDOW_END_HOUR: 24, BROADCAST_MAX_ATTEMPTS: 3, BROADCAST_BACKOFF_BASE_SECONDS: 60, BROADCAST_STALE_SENDING_SECONDS: 300 },
  })

type Att = { id: string; name: string; size: number; type: string }
type B = { id: string; status: string; pausedReason: string; attachments: Att[] }
const pdf = (n: number, fill = 0x20) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(n - 9, fill)])
const upload = async (name: string, data: Buffer) => (await json<Att>(env, 'POST', '/email-attachments', mkt, { name, contentType: 'application/pdf', base64: data.toString('base64') })).body
const mk = (extra: Record<string, unknown> = {}) => json<B>(env, 'POST', '/broadcasts', mkt, { name: 'With files', subject: 'Hi {{firstName}}', body: 'Hello', footer: false, ...extra })

let seq = 0
async function startWithTag(attachments: string[]) {
  const tag = `att${++seq}`
  await json(env, 'POST', '/leads/import', mkt, { records: [0, 1, 2].map((i) => ({ name: `P${i} Last`, email: `${tag}-${i}@mail.test`, tags: tag })) })
  const b = await mk({ attachments, filters: { tag } })
  expect(b.status).toBe(201)
  const s = await json<B>(env, 'POST', `/broadcasts/${b.body.id}/start`, mkt)
  expect(s.status).toBe(200)
  return b.body.id
}

beforeAll(async () => {
  env = await createEnv()
  mkt = await userWithRole(env, 'mkt')
})
afterAll(async () => { await env.close() })
beforeEach(async () => { await env.db.delete(broadcasts) })

describe('attaching to a broadcast', () => {
  it('create / patch / get / list return {id,name,size,type}', async () => {
    const a = await upload('One.pdf', pdf(200))
    const b = await upload('Two.pdf', pdf(300))
    const created = await mk({ attachments: [a.id] })
    expect(created.body.attachments).toEqual([{ id: a.id, name: 'One.pdf', size: 200, type: 'application/pdf' }])
    const patched = await json<B>(env, 'PATCH', `/broadcasts/${created.body.id}`, mkt, { attachments: [{ id: a.id }, b.id] })
    expect(patched.body.attachments.map((x) => x.name)).toEqual(['One.pdf', 'Two.pdf'])
    // leaving attachments out of a patch keeps them
    const kept = await json<B>(env, 'PATCH', `/broadcasts/${created.body.id}`, mkt, { name: 'Renamed' })
    expect(kept.body.attachments).toHaveLength(2)
    expect((await json<B>(env, 'GET', `/broadcasts/${created.body.id}`, mkt)).body.attachments).toHaveLength(2)
    const l = await json<{ data: B[] }>(env, 'GET', '/broadcasts', mkt)
    expect(l.body.data.find((x) => x.id === created.body.id)?.attachments).toHaveLength(2)
    const cleared = await json<B>(env, 'PATCH', `/broadcasts/${created.body.id}`, mkt, { attachments: [] })
    expect(cleared.body.attachments).toEqual([])
    expect((await mk()).body.attachments).toEqual([]) // default
  })

  it('refuses unknown ids', async () => {
    const r = await mk({ attachments: ['00000000-0000-4000-8000-000000000000'] })
    expect(r.status).toBe(400)
    const d = await mk()
    expect((await json(env, 'PATCH', `/broadcasts/${d.body.id}`, mkt, { attachments: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400)
  })

  it('enforces 3 MB in total per broadcast', async () => {
    const x = await upload('x.pdf', pdf(2 * 1024 * 1024))
    const y = await upload('y.pdf', pdf(2 * 1024 * 1024))
    const small = await upload('small.pdf', pdf(1024 * 1024))
    const over = await mk({ attachments: [x.id, y.id] })
    expect(over.status).toBe(413)
    const ok = await mk({ attachments: [x.id, small.id] }) // exactly 3 MB
    expect(ok.status).toBe(201)
    const patch = await json(env, 'PATCH', `/broadcasts/${ok.body.id}`, mkt, { attachments: [x.id, y.id, small.id] })
    expect(patch.status).toBe(413)
    expect((await json<B>(env, 'GET', `/broadcasts/${ok.body.id}`, mkt)).body.attachments).toHaveLength(2) // unchanged
  })

  it('only drafts may change their attachments', async () => {
    const a = await upload('late.pdf', pdf(100))
    const id = await startWithTag([])
    const r = await json(env, 'PATCH', `/broadcasts/${id}`, mkt, { attachments: [a.id] })
    expect(r.status).toBe(409)
    expect((r.body as { error: { code: string } }).error.code).toBe('NOT_DRAFT')
  })

  it('deleting a broadcast removes its files unless another broadcast still uses them', async () => {
    const solo = await upload('solo.pdf', pdf(100))
    const shared = await upload('shared.pdf', pdf(100))
    const b1 = await mk({ attachments: [solo.id, shared.id] })
    const b2 = await mk({ attachments: [shared.id] })
    expect((await json(env, 'DELETE', `/broadcasts/${b1.body.id}`, mkt)).status).toBe(200)
    const left = (await env.db.select({ id: emailAttachments.id }).from(emailAttachments)).map((r) => r.id)
    expect(left).not.toContain(solo.id)
    expect(left).toContain(shared.id)
    expect((await json(env, 'DELETE', `/broadcasts/${b2.body.id}`, mkt)).status).toBe(200)
    expect((await env.db.select({ id: emailAttachments.id }).from(emailAttachments).where(eq(emailAttachments.id, shared.id)))).toHaveLength(0)
  })
})

describe('sending with attachments', () => {
  it('test-send attaches every file', async () => {
    const data = pdf(400, 0x41)
    const a = await upload('Brochure.pdf', data)
    const b = await mk({ attachments: [a.id] })
    const before = env.mail.outbox.length
    expect((await json(env, 'POST', `/broadcasts/${b.body.id}/test-send`, mkt, {})).status).toBe(200)
    const msg = env.mail.outbox[before]
    expect(msg?.subject).toMatch(/^\[TEST\]/)
    expect(msg?.attachments).toHaveLength(1)
    expect(msg?.attachments?.[0]).toMatchObject({ name: 'Brochure.pdf', contentType: 'application/pdf' })
    expect(Buffer.compare(msg?.attachments?.[0]?.content ?? Buffer.alloc(0), data)).toBe(0)
  })

  it('the worker hands the provider the bytes of every file for every recipient, loading them once per tick', async () => {
    const d1 = pdf(300, 0x31)
    const d2 = pdf(500, 0x32)
    const a = await upload('A.pdf', d1)
    const b = await upload('B.pdf', d2)
    const id = await startWithTag([a.id, b.id])
    const mail = new Capture()
    const r = await worker(mail).tick()
    expect(r.sent).toBe(3)
    expect(mail.sent).toHaveLength(3)
    for (const m of mail.sent) {
      expect(m.attachments?.map((x) => x.name)).toEqual(['A.pdf', 'B.pdf'])
      expect(Buffer.compare(m.attachments?.[0]?.content ?? Buffer.alloc(0), d1)).toBe(0)
      expect(Buffer.compare(m.attachments?.[1]?.content ?? Buffer.alloc(0), d2)).toBe(0)
    }
    // one Buffer instance shared by the batch, not three copies
    expect(mail.sent[0]?.attachments?.[0]?.content).toBe(mail.sent[1]?.attachments?.[0]?.content)
    expect((await json<B>(env, 'GET', `/broadcasts/${id}`, mkt)).body.status).toBe('done')
  })

  it('a broadcast without files sends no attachments field', async () => {
    await startWithTag([])
    const mail = new Capture()
    await worker(mail).tick()
    expect(mail.sent).toHaveLength(3)
    expect(mail.sent[0]?.attachments).toBeUndefined()
  })

  it('pauses with a reason instead of sending when a file is gone', async () => {
    const a = await upload('Vanished.pdf', pdf(100))
    const id = await startWithTag([a.id])
    await env.db.delete(emailAttachments).where(eq(emailAttachments.id, a.id))
    const mail = new Capture()
    const r = await worker(mail).tick()
    expect(r.sent).toBe(0)
    expect(mail.sent).toHaveLength(0)
    const b = (await json<B>(env, 'GET', `/broadcasts/${id}`, mkt)).body
    expect(b.status).toBe('paused')
    expect(b.pausedReason).toContain('Vanished.pdf')
    const rows = await env.db.select().from(broadcastRecipients).where(eq(broadcastRecipients.broadcastId, id))
    expect(rows.every((x) => x.status === 'pending' && x.attempts === 0)).toBe(true)
    // test-send says so too
    const t = await json(env, 'POST', `/broadcasts/${id}/test-send`, mkt, {})
    expect(t.status).toBe(409)
  })
})
