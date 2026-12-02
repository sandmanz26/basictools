import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { broadcastRecipients, broadcasts, leads, sentEmails } from '../src/db/schema.js'
import { csvCell } from '../src/modules/sent-emails/routes.js'
import { createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let mkt: Session
let pm: Session
let viewer: Session
let leadA: string
let broadcastA: string
let broadcastB: string

type Row = { id: string; source: 'single' | 'broadcast'; broadcastId: string | null; broadcastName: string | null; to: string; leadId: string | null; leadName: string; company: string; subject: string; status: string; error: string; sentAt: string; sentBy: string; attachments: string[] }
type Hist = { data: Row[]; meta: { page: number; pageSize: number; total: number }; totals: { total: number; sent: number; failed: number } }
const hist = (qs = '', s: Session | null = mkt) => json<Hist>(env, 'GET', `/sent-emails${qs}`, s)
const subjects = async (qs: string) => (await hist(qs)).body.data.map((r) => r.subject)

beforeAll(async () => {
  env = await createEnv()
  mkt = await userWithRole(env, 'mkt')
  pm = await userWithRole(env, 'pm')
  viewer = await userWithRole(env, 'viewer')
  const [la] = await env.db.insert(leads).values({ name: 'Alice Wong', company: 'Acme_Corp', email: 'alice@acme.test' }).returning()
  const [lb] = await env.db.insert(leads).values({ name: 'Bob Tan', company: 'Beta 100%', email: 'bob@beta.test' }).returning()
  leadA = la?.id as string
  const leadB = lb?.id as string

  // one-off emails
  await env.db.insert(sentEmails).values([
    { leadId: leadA, to: 'alice@acme.test', subject: 'Intro', body: 'b', status: 'sent', sentBy: mkt.userId, attachments: ['Offer.pdf'], sentAt: '2026-03-10T17:30:00Z' }, // 11 Mar 00:30 in Jakarta
    { leadId: leadB, to: 'bob@beta.test', subject: '100% sure', body: 'b', status: 'failed', error: 'mailbox full', sentBy: mkt.userId, sentAt: '2026-03-12T05:00:00Z' },
    { leadId: null, to: 'ghost@x.test', subject: 'under_score', body: 'b', status: 'sent', sentAt: '2026-03-15T12:00:00Z' },
    { leadId: leadA, to: 'alice@acme.test', subject: '=HYPERLINK("http://evil","x")', body: 'b', status: 'sent', sentBy: mkt.userId, sentAt: '2026-03-20T12:00:00Z' },
  ])
  // a broadcast with two deliveries and one failure, one still pending (must not appear)
  const [ba] = await env.db.insert(broadcasts).values({ name: 'Spring push', subject: 'Hi {{firstName}}', body: 'b', status: 'done', createdBy: mkt.userId, attachments: [{ path: randomUUID(), name: 'Deck.pdf', size: 10, type: 'application/pdf' }] }).returning()
  const [bb] = await env.db.insert(broadcasts).values({ name: 'Other blast', subject: '+1 offer', body: 'b', status: 'done', createdBy: mkt.userId }).returning()
  broadcastA = ba?.id as string
  broadcastB = bb?.id as string
  await env.db.insert(broadcastRecipients).values([
    { broadcastId: broadcastA, leadId: leadA, email: 'alice@acme.test', name: 'Alice Wong', merge: { firstName: 'Alice', company: 'Acme_Corp' }, status: 'sent', sentAt: '2026-03-11T03:00:00Z' },
    { broadcastId: broadcastA, leadId: leadB, email: 'bob@beta.test', name: 'Bob Tan', merge: { firstName: 'Bob', company: 'Beta 100%' }, status: 'failed', error: 'rejected', sentAt: null },
    { broadcastId: broadcastA, leadId: null, email: 'cy@nolead.test', name: 'Cy', merge: { firstName: 'Cy', company: 'NoLead Inc' }, status: 'pending' },
    { broadcastId: broadcastB, leadId: null, email: 'dee@nolead.test', name: 'Dee', merge: { firstName: 'Dee' }, status: 'sent', sentAt: '2026-03-25T12:00:00Z' },
  ])
  await env.db.update(broadcastRecipients).set({ updatedAt: '2026-03-12T08:00:00Z' }).where(eqEmail('bob@beta.test'))
})
afterAll(async () => { await env.close() })

import { eq } from 'drizzle-orm'
function eqEmail(e: string) { return eq(broadcastRecipients.email, e) }

describe('sent history', () => {
  it('merges one-off emails and broadcast deliveries, newest first, failed ones included, pending ones not', async () => {
    const r = await hist()
    expect(r.status).toBe(200)
    expect(r.body.totals).toEqual({ total: 7, sent: 5, failed: 2 })
    expect(r.body.meta).toEqual({ page: 1, pageSize: 50, total: 7 })
    expect(r.body.data.map((x) => x.to)).toEqual(['dee@nolead.test', 'alice@acme.test', 'ghost@x.test', 'bob@beta.test', 'bob@beta.test', 'alice@acme.test', 'alice@acme.test'])
    const times = r.body.data.map((x) => x.sentAt)
    expect([...times].sort().reverse()).toEqual(times)
  })

  it('row shape: lead, company, broadcast, sender, attachments, rendered subject', async () => {
    const rows = (await hist()).body.data
    const single = rows.find((x) => x.subject === 'Intro') as Row
    expect(single).toMatchObject({ source: 'single', broadcastId: null, broadcastName: null, to: 'alice@acme.test', leadId: leadA, leadName: 'Alice Wong', company: 'Acme_Corp', status: 'sent', error: '', sentBy: 'mkt user', attachments: ['Offer.pdf'], sentAt: '2026-03-10T17:30:00.000Z' })
    const b = rows.find((x) => x.source === 'broadcast' && x.to === 'alice@acme.test') as Row
    expect(b).toMatchObject({ broadcastId: broadcastA, broadcastName: 'Spring push', leadName: 'Alice Wong', subject: 'Hi Alice', attachments: ['Deck.pdf'], sentBy: 'mkt user' })
    const failed = rows.find((x) => x.source === 'broadcast' && x.status === 'failed') as Row
    expect(failed).toMatchObject({ error: 'rejected', to: 'bob@beta.test', sentAt: '2026-03-12T08:00:00.000Z' }) // failed rows have no sent_at: last update time
    const orphan = rows.find((x) => x.to === 'dee@nolead.test') as Row
    expect(orphan).toMatchObject({ leadId: null, leadName: 'Dee', company: '', attachments: [] })
    expect(rows.find((x) => x.to === 'ghost@x.test')).toMatchObject({ sentBy: '', leadName: '', company: '' })
  })

  it('filters by status and type', async () => {
    expect((await hist('?status=failed')).body.totals).toEqual({ total: 2, sent: 0, failed: 2 })
    expect((await hist('?type=single')).body.totals).toEqual({ total: 4, sent: 3, failed: 1 })
    expect((await hist('?type=broadcast')).body.totals).toEqual({ total: 3, sent: 2, failed: 1 })
    expect((await hist('?type=broadcast&status=failed')).body.data.map((x) => x.to)).toEqual(['bob@beta.test'])
  })

  it('filters by broadcast', async () => {
    const a = await hist(`?broadcastId=${broadcastA}`)
    expect(a.body.data.every((x) => x.source === 'broadcast' && x.broadcastId === broadcastA)).toBe(true)
    expect(a.body.totals).toEqual({ total: 2, sent: 1, failed: 1 })
    expect((await hist(`?broadcastId=${broadcastB}`)).body.totals.total).toBe(1)
    expect((await hist(`?broadcastId=${randomUUID()}`)).body.totals.total).toBe(0)
    expect((await hist('?broadcastId=nope')).status).toBe(400)
  })

  it('date range is read in the given time zone (inclusive days)', async () => {
    // 2026-03-10T17:30Z is 10 March in UTC but 11 March 00:30 in Jakarta.
    expect(await subjects('?from=2026-03-10&to=2026-03-10&type=single')).toEqual(['Intro'])
    expect(await subjects('?from=2026-03-10&to=2026-03-10&type=single&tz=UTC')).toEqual(['Intro'])
    expect(await subjects('?from=2026-03-10&to=2026-03-10&type=single&tz=Asia/Jakarta')).toEqual([])
    expect(await subjects('?from=2026-03-11&to=2026-03-11&type=single&tz=Asia/Jakarta')).toEqual(['Intro'])
    expect(await subjects('?from=2026-03-11&to=2026-03-11&type=single&tz=UTC')).toEqual([])
    // New York is behind UTC: 17:30Z is still 10 March at 13:30 (EDT), and 12 March 05:00Z is 12 March 01:00.
    expect(await subjects('?from=2026-03-12&to=2026-03-12&type=single&tz=America/New_York')).toEqual(['100% sure'])
    // open ended
    const fromOnly = (await hist('?from=2026-03-15')).body.totals.total
    expect(fromOnly).toBe(3) // 15 Mar, 20 Mar, 25 Mar
    expect((await hist('?to=2026-03-10')).body.totals.total).toBe(1)
    expect((await hist('?from=2026-03-10&to=2026-03-12&tz=UTC')).body.totals.total).toBe(4)
    expect((await hist('?from=2026-03-12&to=2026-03-10')).body.totals.total).toBe(0)
    expect((await hist('?tz=Mars/Base')).status).toBe(400)
    expect((await hist('?from=10-03-2026')).status).toBe(400)
  })

  it('searches to, subject, company and lead name; wildcards are literal', async () => {
    expect((await hist('?q=GHOST')).body.data.map((x) => x.to)).toEqual(['ghost@x.test'])
    expect((await hist('?q=intro')).body.totals.total).toBe(1)
    expect((await hist('?q=wong')).body.totals.total).toBe(3) // lead name
    expect((await hist('?q=beta')).body.totals.total).toBe(2) // company / address: Bob's one-off and Bob's failed broadcast row
    expect((await hist('?q=nolead%20inc')).body.totals.total).toBe(0) // only the pending row has it, and pending is not history
    // % and _ match themselves only
    expect((await hist('?q=%25')).body.data.map((x) => x.to)).toEqual(['bob@beta.test', 'bob@beta.test']) // subject "100% sure" and company "Beta 100%"
    expect((await hist('?q=100%25')).body.totals.total).toBe(2)
    expect((await hist('?q=%25%25')).body.totals.total).toBe(0)
    expect(await subjects('?q=under_score')).toEqual(['under_score'])
    expect(await subjects('?q=under_')).toEqual(['under_score'])
    expect((await hist('?q=_')).body.totals.total).toBe(4) // under_score + the three Acme_Corp rows; not "everything"
    expect((await hist('?q=underXscore')).body.totals.total).toBe(0)
    expect((await hist('?q=_nder')).body.totals.total).toBe(0)
    expect((await hist(`?q=${encodeURIComponent('\\')}`)).body.totals.total).toBe(0)
  })

  it('totals follow the filters and ignore paging', async () => {
    const p1 = await hist('?pageSize=3&page=1')
    expect(p1.body.data).toHaveLength(3)
    expect(p1.body.totals).toEqual({ total: 7, sent: 5, failed: 2 })
    expect(p1.body.meta).toEqual({ page: 1, pageSize: 3, total: 7 })
    const p3 = await hist('?pageSize=3&page=3')
    expect(p3.body.data).toHaveLength(1)
    const all = [...p1.body.data, ...(await hist('?pageSize=3&page=2')).body.data, ...p3.body.data].map((x) => x.id)
    expect(new Set(all).size).toBe(7) // no row twice, none missing
    expect((await hist('?pageSize=3&page=9')).body.data).toEqual([])
    expect((await hist('?pageSize=201')).status).toBe(400)
    expect((await hist('?page=0')).status).toBe(400)
  })

  it('needs module.mkt or mkt.send', async () => {
    expect((await hist('', null)).status).toBe(401)
    expect((await hist('', pm)).status).toBe(403)
    expect((await hist('', viewer)).status).toBe(403)
    expect((await json(env, 'GET', '/sent-emails/export.csv', pm)).status).toBe(403)
    expect((await json(env, 'GET', '/sent-emails/export.csv', null)).status).toBe(401)
  })
})

describe('CSV export', () => {
  const csv = async (qs = '') => {
    const res = await env.app.inject({ method: 'GET', url: `/api/v1/sent-emails/export.csv${qs}`, headers: mkt.auth })
    return { res, text: res.body }
  }

  it('neutralises formulas and quotes properly', () => {
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('+62812')).toBe("'+62812")
    expect(csvCell('-5')).toBe("'-5")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
    expect(csvCell('\tcmd')).toBe("'\tcmd")
    expect(csvCell('\rcmd')).toBe("\"'\rcmd\"")
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell('x=1')).toBe('x=1') // only a leading character counts
    expect(csvCell('')).toBe('')
  })

  it('exports the same rows as the list, as an attachment', async () => {
    const { res, text } = await csv()
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.headers['content-disposition']).toContain('attachment')
    const lines = text.replace(/^\uFEFF/, '').trim().split('\r\n')
    expect(lines[0]).toBe('Sent at,Type,Broadcast,To,Lead,Company,Subject,Status,Error,Sent by,Attachments')
    expect(lines).toHaveLength(8)
    expect(text).toContain('Spring push')
    expect(text).toContain('Deck.pdf')
  })

  it('formula-like subjects from the data come out defused', async () => {
    const { text } = await csv()
    expect(text).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`)
    expect(text).not.toMatch(/,=HYPERLINK/)
    expect(text).toContain(`,'+1 offer,`)
  })

  it('honours the filters', async () => {
    const { text } = await csv(`?status=failed&type=single`)
    const lines = text.replace(/^\uFEFF/, '').trim().split('\r\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('mailbox full')
    expect((await env.app.inject({ method: 'GET', url: '/api/v1/sent-emails/export.csv?tz=Nope', headers: mkt.auth })).statusCode).toBe(400)
  })
})

describe('volume', () => {
  it('stays fast and paginates correctly over ~50k rows', async () => {
    const base = Date.parse('2025-01-01T00:00:00Z')
    const rows = Array.from({ length: 50_000 }, (_, i) => ({ to: `bulk${i}@vol.test`, subject: `Bulk ${i}`, body: '', status: i % 10 === 0 ? 'failed' : 'sent', sentAt: new Date(base + i * 60_000).toISOString() }))
    for (let i = 0; i < rows.length; i += 5000) await env.db.insert(sentEmails).values(rows.slice(i, i + 5000))
    const t0 = Date.now()
    const r = await hist('?pageSize=200&page=3&type=single')
    const ms = Date.now() - t0
    expect(r.body.totals.total).toBe(50_004)
    expect(r.body.totals.failed).toBe(5_001)
    expect(r.body.data).toHaveLength(200)
    expect(ms).toBeLessThan(5000)
    const q = await hist('?q=bulk4999&type=single')
    expect(q.body.totals.total).toBe(11) // bulk4999, bulk49990..bulk49999
    const csv = await env.app.inject({ method: 'GET', url: '/api/v1/sent-emails/export.csv?type=single', headers: mkt.auth })
    expect(csv.body.replace(/^\uFEFF/, '').trim().split('\r\n')).toHaveLength(1 + 50_000) // capped
  }, 120_000)
})
