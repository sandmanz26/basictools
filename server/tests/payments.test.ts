import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { invoicePayments, scheduleEvents } from '../src/db/schema.js'
import { adminLogin, createEnv, json, userWithRole, type Session, type TestEnv } from './helpers.js'

let env: TestEnv
let admin: Session
let projectId: string

type Pay = { id: string; date: string; amount: number; withheld: number; note: string }
type Inv = { id: string; status: string; currency: string; total: number; subtotal: number; taxAmount: number; payments: Pay[]; receivedTotal: number; withheldTotal: number; balanceDue: number; paidAt: string | null; effectiveStatus: string }

beforeAll(async () => {
  env = await createEnv()
  admin = await adminLogin(env)
  projectId = (await json<{ id: string }>(env, 'POST', '/projects', admin, { name: 'Client project', info: { client: 'PT Maju' } })).body.id
})
afterAll(async () => { await env.close() })

/** 10,000,000 + 11% = 11,100,000 IDR. */
const sentInvoice = async (over: Record<string, unknown> = {}) => {
  const r = await json<Inv>(env, 'POST', '/invoices', admin, { projectId, issueDate: '2026-11-01', dueDate: '2026-11-15', taxPct: 11, items: [{ description: 'Dev', qty: 1, unitPrice: 10_000_000 }], ...over })
  expect(r.status).toBe(201)
  expect((await json(env, 'POST', `/invoices/${r.body.id}/status`, admin, { status: 'sent' })).status).toBe(200)
  return r.body.id
}
const pay = (id: string, body: Record<string, unknown>, s: Session | null = admin) => json<Inv>(env, 'POST', `/invoices/${id}/payments`, s, { date: '2026-12-01', withheld: 0, note: '', ...body })
const get = async (id: string) => (await json<Inv>(env, 'GET', `/invoices/${id}`, admin)).body

describe('invoice payments', () => {
  it('a new invoice has no payments and owes its total', async () => {
    const id = await sentInvoice()
    expect(await get(id)).toMatchObject({ currency: 'IDR', total: 11_100_000, payments: [], receivedTotal: 0, withheldTotal: 0, balanceDue: 11_100_000, status: 'sent' })
  })

  it('a partial payment keeps the invoice sent and reduces the balance', async () => {
    const id = await sentInvoice()
    const r = await pay(id, { amount: 5_000_000, note: 'first half' })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ status: 'sent', receivedTotal: 5_000_000, balanceDue: 6_100_000, paidAt: null })
    expect(r.body.payments).toEqual([{ id: expect.any(String), date: '2026-12-01', amount: 5_000_000, withheld: 0, note: 'first half' }])
  })

  it('withheld tax (PPh) counts toward the invoice and the last payment closes it, paid_at = its date', async () => {
    const id = await sentInvoice()
    await pay(id, { amount: 5_000_000, date: '2026-11-20' })
    const last = await pay(id, { amount: 5_900_000, withheld: 200_000, date: '2026-12-03' })
    expect(last.body).toMatchObject({ status: 'paid', receivedTotal: 10_900_000, withheldTotal: 200_000, balanceDue: 0 })
    expect(last.body.paidAt?.slice(0, 10)).toBe('2026-12-03')
  })

  it('an overpayment closes the invoice and the balance never goes negative', async () => {
    const id = await sentInvoice()
    const r = await pay(id, { amount: 12_000_000 })
    expect(r.body).toMatchObject({ status: 'paid', balanceDue: 0, receivedTotal: 12_000_000 })
  })

  it('removing a payment reopens a paid invoice; removing one that is still covered keeps it paid', async () => {
    const id = await sentInvoice()
    await pay(id, { amount: 11_100_000, date: '2026-12-01' })
    const extra = await pay(id, { amount: 1_000, date: '2026-12-02' })
    expect(extra.body.status).toBe('paid')
    expect(extra.body.paidAt?.slice(0, 10)).toBe('2026-12-02')
    const [first, second] = extra.body.payments as [Pay, Pay]
    const afterExtra = await json<Inv>(env, 'DELETE', `/invoices/${id}/payments/${second.id}`, admin)
    expect(afterExtra.body).toMatchObject({ status: 'paid', balanceDue: 0 })
    expect(afterExtra.body.paidAt?.slice(0, 10)).toBe('2026-12-01')
    const reopened = await json<Inv>(env, 'DELETE', `/invoices/${id}/payments/${first.id}`, admin)
    expect(reopened.body).toMatchObject({ status: 'sent', paidAt: null, balanceDue: 11_100_000, payments: [] })
  })

  it('an invoice marked paid without payment rows has balance 0; adding a payment recalculates', async () => {
    const id = await sentInvoice()
    await json(env, 'POST', `/invoices/${id}/status`, admin, { status: 'paid' })
    expect(await get(id)).toMatchObject({ status: 'paid', balanceDue: 0, payments: [] })
    const r = await pay(id, { amount: 1_000_000 })
    expect(r.body).toMatchObject({ status: 'sent', balanceDue: 10_100_000 })
  })

  it('refuses payments on a draft (409), unknown invoices and payments (404), bad amounts (400)', async () => {
    const draft = (await json<Inv>(env, 'POST', '/invoices', admin, { projectId, issueDate: '2026-11-01', dueDate: '2026-11-15', items: [{ description: 'x', qty: 1, unitPrice: 100 }] })).body.id
    const d = await json<{ error: { code: string } }>(env, 'POST', `/invoices/${draft}/payments`, admin, { date: '2026-12-01', amount: 100 })
    expect(d.status).toBe(409)
    expect(d.body.error.code).toBe('BAD_STATE')
    const ghost = '00000000-0000-4000-8000-000000000000'
    expect((await pay(ghost, { amount: 1 })).status).toBe(404)
    const id = await sentInvoice()
    expect((await json(env, 'DELETE', `/invoices/${id}/payments/${ghost}`, admin)).status).toBe(404)
    expect((await pay(id, { amount: -1 })).status).toBe(400)
    expect((await pay(id, { amount: 1.5 })).status).toBe(400) // IDR has no decimals
    expect((await pay(id, { amount: 1, date: 'yesterday' })).status).toBe(400)
  })

  it('cannot remove a payment through another invoice', async () => {
    const a = await sentInvoice()
    const b = await sentInvoice()
    const p = (await pay(a, { amount: 100 })).body.payments[0] as Pay
    expect((await json(env, 'DELETE', `/invoices/${b}/payments/${p.id}`, admin)).status).toBe(404)
    expect((await get(a)).payments).toHaveLength(1)
  })

  it('locks the currency once payments exist and unlocks it after they are removed', async () => {
    const id = await sentInvoice()
    const p = (await pay(id, { amount: 100 })).body.payments[0] as Pay
    const locked = await json<{ error: { code: string } }>(env, 'PATCH', `/invoices/${id}`, admin, { currency: 'USD' })
    expect(locked.status).toBe(409)
    expect(locked.body.error.code).toBe('CURRENCY_LOCKED')
    expect((await json<Inv>(env, 'PATCH', `/invoices/${id}`, admin, { currency: 'IDR', notes: 'same currency is fine' })).status).toBe(200)
    await json(env, 'DELETE', `/invoices/${id}/payments/${p.id}`, admin)
    expect((await json<Inv>(env, 'PATCH', `/invoices/${id}`, admin, { currency: 'USD' })).body.currency).toBe('USD')
  })

  it('needs pm.invoice (403) and a session (401)', async () => {
    const id = await sentInvoice()
    const pm = await userWithRole(env, 'pm')
    expect((await pay(id, { amount: 1 }, pm)).status).toBe(403)
    expect((await pay(id, { amount: 1 }, null)).status).toBe(401)
    expect((await json(env, 'DELETE', `/invoices/${id}/payments/00000000-0000-4000-8000-000000000000`, pm)).status).toBe(403)
  })

  it('stores payments in the smallest unit and cascades on invoice delete', async () => {
    const id = await sentInvoice({ currency: 'USD', items: [{ description: 'x', qty: 1, unitPrice: 100 }], taxPct: 0 })
    await pay(id, { amount: 33.33, withheld: 1.5 })
    const [row] = await env.db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, id))
    expect(row).toMatchObject({ amount: 3333, withheld: 150 })
    await json(env, 'DELETE', `/invoices/${id}`, admin)
    expect(await env.db.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, id))).toEqual([])
  })
})

describe('payments and the recurring billing reminder', () => {
  it('closes the schedule event when the invoice is covered and reopens it when a payment is removed', async () => {
    const s = await json<{ id: string }>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, party: 'PT Maju', title: 'Retainer', amount: 10_000_000, frequency: 'monthly', day: 25, startDate: '2026-09-25', termDays: 14 })
    const inv = await json<Inv>(env, 'POST', `/schedules/${s.body.id}/occurrences/2026-11-25/invoice`, admin)
    const id = inv.body.id
    await json(env, 'POST', `/invoices/${id}/status`, admin, { status: 'sent' })
    const eventOf = async () => (await env.db.select().from(scheduleEvents).where(eq(scheduleEvents.scheduleId, s.body.id)))[0]

    await pay(id, { amount: 4_000_000, date: '2026-12-01' })
    expect(await eventOf()).toMatchObject({ issuedAt: expect.any(String), paidAt: null, paidAmount: null })

    const closing = await pay(id, { amount: 6_900_000, withheld: 200_000, date: '2026-12-05' })
    expect(closing.body.status).toBe('paid')
    expect(await eventOf()).toMatchObject({ paidAt: '2026-12-05', paidAmount: 10_900_000, withheld: 200_000, invoiceId: id })
    // The API shows the same numbers.
    const occ = await json<{ data: { date: string; event: { paidAt: string; paidAmount: number; withheld: number } }[] }>(env, 'GET', `/schedules/${s.body.id}/occurrences?from=2026-11-25&to=2026-11-25`, admin)
    expect(occ.body.data[0]?.event).toMatchObject({ paidAt: '2026-12-05', paidAmount: 10_900_000, withheld: 200_000 })

    await json(env, 'DELETE', `/invoices/${id}/payments/${closing.body.payments[1]?.id}`, admin)
    expect(await eventOf()).toMatchObject({ paidAt: null, paidAmount: null, withheld: null, invoiceId: id })
  })

  it('the amount to collect for an occurrence is the invoice balance due', async () => {
    const s = await json<{ id: string }>(env, 'POST', '/schedules', admin, { kind: 'receivable', projectId, party: 'PT Maju', amount: 10_000_000, frequency: 'monthly', day: 10, startDate: '2027-01-10' })
    const inv = await json<Inv>(env, 'POST', `/schedules/${s.body.id}/occurrences/2027-01-10/invoice`, admin)
    await json(env, 'POST', `/invoices/${inv.body.id}/status`, admin, { status: 'sent' })
    const amountOf = async (date: string) => (await json<{ data: { date: string; amount: number }[] }>(env, 'GET', `/schedules/${s.body.id}/occurrences?from=2027-01-01&to=2027-02-28`, admin)).body.data.find((d) => d.date === date)?.amount
    expect(await amountOf('2027-01-10')).toBe(10_000_000 + 1_100_000) // total with the default 11% tax
    await pay(inv.body.id, { amount: 3_000_000 })
    expect(await amountOf('2027-01-10')).toBe(8_100_000)
    expect(await amountOf('2027-02-10')).toBe(10_000_000) // no invoice yet: the schedule's expected amount
  })
})
