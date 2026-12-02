import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { invoiceItems, schedules, scheduleEvents } from '../src/db/schema.js'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let projectId: string

type Item = { description: string; qty: number; unitPrice: number }
type Inv = { id: string; currency: string; bankId: string | null; subtotal: number; taxAmount: number; total: number; items: Item[]; taxPct: number; dueDate: string; status: string; balanceDue: number }
type Sched = { id: string; currency: string; amount: number | null; bankId: string | null; payTo: { bank: string; account: string; holder: string } | null; termDays: number; template: unknown }
type Profile = { logo: string; website: string; defaultTaxPct: number; defaultTermDays: number; footer: string; signerName: string; signerTitle: string; banks: { id: string }[]; company: string }

beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  projectId = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Client project', info: { client: 'PT Maju' } })).body.id
})
afterAll(async () => { await env.close() })

const invoice = (over: Record<string, unknown>) => json<Inv>(env, 'POST', '/invoices', admin, { projectId, issueDate: '2026-11-01', dueDate: '2026-11-15', ...over })

describe('invoice money per currency', () => {
  it('IDR behaves exactly as before: whole rupiah, tax rounded to the rupiah', async () => {
    const r = await invoice({ taxPct: 11, items: [{ description: 'Dev', qty: 3, unitPrice: 1_234_567 }] })
    expect(r.body).toMatchObject({ currency: 'IDR', subtotal: 3_703_701, taxAmount: 407_407, total: 4_111_108, balanceDue: 4_111_108 })
    expect((await invoice({ items: [{ description: 'x', qty: 1, unitPrice: 1.5 }] })).status).toBe(400) // fractional rupiah is rejected, as it always was
    expect((await invoice({ items: [{ description: 'x', qty: 1, unitPrice: -1 }] })).status).toBe(400)
  })

  it('USD works in dollars with cents, stored as cents, tax rounded to the cent', async () => {
    const r = await invoice({ currency: 'USD', taxPct: 11, items: [{ description: 'Hours', qty: 3, unitPrice: 33.33 }] })
    expect(r.status).toBe(201)
    // 99.99 + 11% (10.9989) = 10.00 + 99.99 => 11.00 rounded => 110.99
    expect(r.body).toMatchObject({ currency: 'USD', subtotal: 99.99, taxAmount: 11, total: 110.99 })
    expect(r.body.items[0]?.unitPrice).toBe(33.33)
    const [row] = await env.db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, r.body.id))
    expect(row?.unitPrice).toBe(3333)
  })

  it('does not drift on classic float traps (0.1 + 0.2, 1.005)', async () => {
    const r = await invoice({ currency: 'USD', taxPct: 0, items: [{ description: 'a', qty: 1, unitPrice: 0.1 }, { description: 'b', qty: 1, unitPrice: 0.2 }, { description: 'c', qty: 3, unitPrice: 19.99 }] })
    expect(r.body.subtotal).toBe(60.27)
    expect(r.body.total).toBe(60.27)
  })

  it('rejects more decimals than the currency has; JPY is whole yen', async () => {
    expect((await invoice({ currency: 'USD', items: [{ description: 'x', qty: 1, unitPrice: 0.005 }] })).status).toBe(400)
    expect((await invoice({ currency: 'JPY', items: [{ description: 'x', qty: 1, unitPrice: 100.5 }] })).status).toBe(400)
    const y = await invoice({ currency: 'JPY', taxPct: 10, items: [{ description: 'x', qty: 1, unitPrice: 15_005 }] })
    expect(y.body).toMatchObject({ subtotal: 15_005, taxAmount: 1_501, total: 16_506 })
    expect((await invoice({ currency: 'EUR' })).status).toBe(400)
  })

  it('PATCH with new lines uses the invoice currency; changing the currency of an invoice without payments keeps each line face value', async () => {
    const r = await invoice({ taxPct: 0, items: [{ description: 'x', qty: 2, unitPrice: 1000 }] })
    const patched = await json<Inv>(env, 'PATCH', `/invoices/${r.body.id}`, admin, { currency: 'USD' })
    expect(patched.body).toMatchObject({ currency: 'USD', total: 2000 })
    expect(patched.body.items[0]?.unitPrice).toBe(1000)
    const [row] = await env.db.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, r.body.id))
    expect(row?.unitPrice).toBe(100_000)
    const again = await json<Inv>(env, 'PATCH', `/invoices/${r.body.id}`, admin, { items: [{ description: 'y', qty: 1, unitPrice: 12.34 }] })
    expect(again.body.total).toBe(12.34)
  })

  it('lists with a currency filter and per-currency summaries that never mix currencies', async () => {
    const mk = async (currency: string, unitPrice: number, status: 'sent' | 'draft') => {
      const r = await invoice({ currency, taxPct: 0, clientName: 'SUMMARYCO', items: [{ description: 'x', qty: 1, unitPrice }] })
      if (status === 'sent') await json(env, 'POST', `/invoices/${r.body.id}/status`, admin, { status: 'sent' })
      return r.body.id
    }
    await mk('USD', 10.1, 'sent')
    await mk('USD', 20.2, 'sent')
    await mk('IDR', 5_000_000, 'sent')
    await mk('IDR', 1_000, 'draft')
    const all = await json<{ data: Inv[]; summary: Record<string, { count: number; billed: number; outstanding: number; paid: number }> }>(env, 'GET', '/invoices?q=SUMMARYCO&summary=true', admin)
    expect(all.body.summary).toEqual({
      USD: { count: 2, billed: 30.3, outstanding: 30.3, paid: 0 },
      IDR: { count: 2, billed: 5_000_000, outstanding: 5_000_000, paid: 0 },
    })
    const usd = await json<{ data: Inv[]; summary?: unknown }>(env, 'GET', '/invoices?q=SUMMARYCO&currency=USD', admin)
    expect(usd.body.data).toHaveLength(2)
    expect(usd.body.summary).toBeUndefined()
  })
})

describe('schedules per currency', () => {
  it('stores amount in the smallest unit, returns it in the normal unit, keeps payTo and bankId', async () => {
    const bank = (await json<{ id: string }>(env, 'POST', '/bank-accounts', admin, { bank: 'HSBC', number: '1', currency: 'USD', swift: 'HSBCSGSG' })).body.id
    const r = await json<Sched>(env, 'POST', '/schedules', admin, { kind: 'payable', amount: 1500.5, currency: 'USD', startDate: '2026-11-01', bankId: bank, payTo: { bank: 'Vendor Bank', account: '999', holder: 'Vendor Ltd' } })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ currency: 'USD', amount: 1500.5, bankId: bank, payTo: { bank: 'Vendor Bank', account: '999', holder: 'Vendor Ltd' } })
    const [row] = await env.db.select().from(schedules).where(eq(schedules.id, r.body.id))
    expect(row).toMatchObject({ amount: 150_050, payTo: { bank: 'Vendor Bank', account: '999', holder: 'Vendor Ltd' } })
    expect((await json<Sched>(env, 'GET', `/schedules/${r.body.id}`, admin)).body.amount).toBe(1500.5)
    const list = await json<{ data: Sched[] }>(env, 'GET', '/schedules?kind=payable', admin)
    expect(list.body.data.find((x) => x.id === r.body.id)?.amount).toBe(1500.5)
    // changing the currency label keeps the face value
    const jpy = await json<Sched>(env, 'PATCH', `/schedules/${r.body.id}`, admin, { currency: 'JPY', amount: 15_000 })
    expect(jpy.body).toMatchObject({ currency: 'JPY', amount: 15_000 })
    const keep = await json<Sched>(env, 'PATCH', `/schedules/${r.body.id}`, admin, { currency: 'IDR' })
    expect(keep.body).toMatchObject({ currency: 'IDR', amount: 15_000 })
    expect((await json(env, 'PATCH', `/schedules/${r.body.id}`, admin, { amount: 1.5 })).status).toBe(400)
    expect((await json(env, 'PATCH', `/schedules/${r.body.id}`, admin, { payTo: null })).body).toMatchObject({ payTo: null })
  })

  it('event amounts follow the schedule currency', async () => {
    const s = await json<Sched>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, amount: 100, currency: 'USD', startDate: '2026-11-01' })
    const ev = await json<{ paidAmount: number; withheld: number; paidNote: string; paidAt: string }>(env, 'PUT', `/schedules/${s.body.id}/occurrences/2026-11-01`, admin, { paidAt: '2026-11-09', paidAmount: 33.33, withheld: 1.1, paidNote: 'PPh 23' })
    expect(ev.body).toMatchObject({ paidAmount: 33.33, withheld: 1.1, paidNote: 'PPh 23', paidAt: '2026-11-09' })
    const [row] = await env.db.select().from(scheduleEvents).where(eq(scheduleEvents.scheduleId, s.body.id))
    expect(row).toMatchObject({ paidAmount: 3333, withheld: 110 })
    const cleared = await json<{ paidAmount: number | null; paidNote: string }>(env, 'PUT', `/schedules/${s.body.id}/occurrences/2026-11-01`, admin, { paidAmount: null })
    expect(cleared.body).toMatchObject({ paidAmount: null, paidNote: 'PPh 23' })
    expect((await json(env, 'PUT', `/schedules/${s.body.id}/occurrences/2026-11-01`, admin, { paidAmount: 0.001 })).status).toBe(400)
    // currency label change rescales recorded amounts too
    await json(env, 'PATCH', `/schedules/${s.body.id}`, admin, { currency: 'JPY' })
    const occ = await json<{ data: { event: { withheld: number } | null }[] }>(env, 'GET', `/schedules/${s.body.id}/occurrences?from=2026-11-01&to=2026-11-01`, admin)
    expect(occ.body.data[0]?.event?.withheld).toBe(1)
  })

  it('drafts copy currency and bank and fall back to the billing profile defaults', async () => {
    const bank = (await json<{ id: string }>(env, 'POST', '/bank-accounts', admin, { bank: 'Wise', number: '7', currency: 'USD' })).body.id
    await json(env, 'PUT', '/billing-profile', admin, { defaultTaxPct: 10, defaultTermDays: 30 })
    const s = await json<Sched>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, party: 'PT Maju', title: 'Retainer', amount: 2500.75, currency: 'USD', bankId: bank, frequency: 'monthly', day: 5, startDate: '2026-11-05' })
    expect(s.body.termDays).toBe(30) // not sent: profile default
    const explicit = await json<Sched>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, amount: 1, startDate: '2026-11-05', termDays: 7 })
    expect(explicit.body.termDays).toBe(7)
    const inv = await json<Inv>(env, 'POST', `/schedules/${s.body.id}/occurrences/2026-11-05/invoice`, admin)
    expect(inv.body).toMatchObject({ currency: 'USD', bankId: bank, taxPct: 10, dueDate: '2026-12-05', subtotal: 2500.75, taxAmount: 250.08, total: 2750.83 })
    // a template that sets its own tax wins
    const t = await json<Sched>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, amount: 1, currency: 'USD', startDate: '2026-11-06', day: 6, template: { items: [{ id: 'a', description: 'Hosting', qty: 2, unitPrice: 19.99 }], taxPct: 0, clientEmail: '', notes: '' } })
    const inv2 = await json<Inv>(env, 'POST', `/schedules/${t.body.id}/occurrences/2026-11-06/invoice`, admin)
    expect(inv2.body).toMatchObject({ currency: 'USD', taxPct: 0, total: 39.98 })
    expect((await json(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, amount: 1, currency: 'USD', startDate: '2026-11-06', template: { items: [{ id: 'a', description: 'x', qty: 1, unitPrice: 0.001 }], taxPct: 0, clientEmail: '', notes: '' } })).status).toBe(400)
  })

  it('invoice create without taxPct uses the profile default', async () => {
    await json(env, 'PUT', '/billing-profile', admin, { defaultTaxPct: 12 })
    expect((await invoice({})).body.taxPct).toBe(12)
    expect((await invoice({ taxPct: 0 })).body.taxPct).toBe(0)
  })
})

// 1x1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const dataUrl = (mime: string, bytes: Buffer | string) => `data:${mime};base64,${typeof bytes === 'string' ? bytes : bytes.toString('base64')}`
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50, 1)])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(20, 1)])

describe('billing profile template', () => {
  it('stores and returns the template fields, banks embedded read-only', async () => {
    const bank = (await json<{ id: string }>(env, 'POST', '/bank-accounts', admin, { bank: 'BCA', number: '8' })).body.id
    const r = await json<Profile>(env, 'PUT', '/billing-profile', admin, { company: 'PT Kita', website: 'https://kita.id', footer: 'Thank you', signerName: 'Rina', signerTitle: 'Finance', defaultTaxPct: 11, defaultTermDays: 21, banks: [] })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ company: 'PT Kita', website: 'https://kita.id', footer: 'Thank you', signerName: 'Rina', signerTitle: 'Finance', defaultTaxPct: 11, defaultTermDays: 21, logo: '' })
    expect(r.body.banks.map((b) => b.id)).toContain(bank) // banks in the body are ignored
    expect((await json<Profile>(env, 'GET', '/billing-profile', admin)).body.banks.map((b) => b.id)).toContain(bank)
    expect((await json(env, 'PUT', '/billing-profile', admin, { defaultTaxPct: 101 })).status).toBe(400)
    expect((await json(env, 'PUT', '/billing-profile', admin, { defaultTermDays: 1.5 })).status).toBe(400)
    expect((await json<Profile>(env, 'PUT', '/billing-profile', admin, { footer: 'new' })).body).toMatchObject({ footer: 'new', company: 'PT Kita' }) // partial update keeps the rest
  })

  it('accepts png, jpeg and webp and decides the type by the bytes, not the declared mime', async () => {
    const png = await json<Profile>(env, 'PUT', '/billing-profile', admin, { logo: dataUrl('image/png', PNG) })
    expect(png.status).toBe(200)
    expect(png.body.logo).toBe(dataUrl('image/png', PNG))
    // declared as png but the bytes are jpeg: stored as jpeg
    const jpg = await json<Profile>(env, 'PUT', '/billing-profile', admin, { logo: dataUrl('image/png', JPEG) })
    expect(jpg.body.logo).toBe(dataUrl('image/jpeg', JPEG))
    const web = await json<Profile>(env, 'PUT', '/billing-profile', admin, { logo: dataUrl('image/webp', WEBP) })
    expect(web.body.logo.startsWith('data:image/webp;base64,')).toBe(true)
    expect((await json<Profile>(env, 'GET', '/billing-profile', admin)).body.logo).toBe(web.body.logo)
    // other fields leave the logo alone
    expect((await json<Profile>(env, 'PUT', '/billing-profile', admin, { footer: 'x' })).body.logo).toBe(web.body.logo)
  })

  it('rejects text, svg, html and gif bytes even when declared as an image, bad base64, non-data URLs and oversize', async () => {
    const put = (logo: string) => json(env, 'PUT', '/billing-profile', admin, { logo })
    expect((await put(dataUrl('image/png', Buffer.from('hello world, not an image')))).status).toBe(400)
    expect((await put(dataUrl('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')))).status).toBe(400)
    expect((await put(dataUrl('image/png', Buffer.from('<html><script>1</script></html>')))).status).toBe(400)
    expect((await put(dataUrl('image/gif', Buffer.from('GIF89a......')))).status).toBe(400)
    expect((await put('data:image/png;base64,@@@@')).status).toBe(400)
    expect((await put('data:image/png;base64,iVBOR')).status).toBe(400) // length not a multiple of 4
    expect((await put('https://evil.example/logo.png')).status).toBe(400)
    expect((await put('data:text/html;base64,PGh0bWw+')).status).toBe(400)
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(301 * 1024, 1)])
    expect((await put(dataUrl('image/png', big))).status).toBe(400)
    const ok = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(299 * 1024, 1)])
    expect((await put(dataUrl('image/png', ok))).status).toBe(200)
  })

  it('removes the logo with an empty string', async () => {
    await json(env, 'PUT', '/billing-profile', admin, { logo: dataUrl('image/png', PNG) })
    expect((await json<Profile>(env, 'PUT', '/billing-profile', admin, { logo: '' })).body.logo).toBe('')
  })

  it('needs pm.invoice', async () => {
    const pm = await userWithRole(env, 'pm')
    expect((await json(env, 'GET', '/billing-profile', pm)).status).toBe(403)
    expect((await json(env, 'PUT', '/billing-profile', pm, { footer: 'x' })).status).toBe(403)
    expect((await json(env, 'GET', '/billing-profile', null)).status).toBe(401)
  })
})
