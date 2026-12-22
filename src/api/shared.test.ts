import { describe, expect, it } from 'vitest'
import type { BillingProfile, Invoice, Lead, LocalOnly, Schedule } from '@/types'
import { DEFAULT_MKT_STAGES } from '@/lib/constants'
import { apiEmail, chunks, eventBody, invoiceBody, leadBody, leadImportBody, scheduleBody, scheduleProblem, statusBody, toEvent, toInvoice } from './shared'
import { setAside } from './hydrateShared'
import { withServerIds } from './upload'
import { isUuid } from './sync'

const U = '11111111-1111-4111-8111-111111111111'
const profile: BillingProfile = { company: '', address: '', email: '', phone: '', taxId: '', paymentNote: '', banks: [] }
const lead = { id: 'l-1', name: 'A', email: 'a@x.id', stage: 'new' } as Lead
const inv = { id: 'inv-1', projectId: U, number: 'INV-2026-001', items: [], status: 'sent', sentAt: '', scheduleKey: 'sc-1:2026-12-01', payments: [{ id: 'p1', date: '2026-12-02', amount: 1, withheld: 0, note: '' }] } as unknown as Invoice
const sch = { id: 'sc-1', kind: 'receivable', projectId: U, party: '', title: 'T', amount: 10.555, frequency: 'monthly', day: 1, startDate: '2026-12-01', endDate: '', leadDays: 5, termDays: 14, pic: '', notes: '', active: true, currency: 'USD', bankId: 'abc' } as Schedule

describe('what is sent to the server', () => {
  it('leaves out values that are still being typed, so the rest of the record saves', () => {
    expect(leadBody({ email: 'budi@', name: 'Budi' })).toEqual({ name: 'Budi' })
    expect(leadBody({ email: '', nextActionDate: '' })).toEqual({ email: '', nextActionDate: null })
    expect(invoiceBody({ number: ' ', dueDate: '', clientEmail: 'x@', notes: 'n' }, 'IDR')).toEqual({ notes: 'n' })
    expect(apiEmail('a@b.co')).toBe(true)
    expect(apiEmail('a@b.c')).toBe(false)
  })
  it('keeps a bad address in the notes on import', () => {
    const b = leadImportBody({ email: 'not-an-email', notes: 'hi' })
    expect(b.email).toBeUndefined()
    expect(b.notes).toBe('Email (not valid): not-an-email\nhi')
  })
  it('rounds money for the currency and drops ids the server does not know', () => {
    expect(invoiceBody({ items: [{ id: 'x', description: 'd', qty: 1, unitPrice: 33.33 }], bankId: 'abc' }, 'IDR')).toEqual({ items: [{ description: 'd', qty: 1, unitPrice: 33 }], bankId: null })
    expect(scheduleBody(sch)).toMatchObject({ amount: 10.56, bankId: null, endDate: null, weekday: null, template: null })
    expect(eventBody({ paidAt: '', paidAmount: undefined, attachments: [] }, 'IDR')).toEqual({ paidAt: null, paidAmount: null })
    expect(scheduleProblem({ ...sch, projectId: '' })).not.toBe('')
  })
  it('an invoice marked by hand is not reported as emailed; overdue is stored as sent', () => {
    expect(statusBody({ status: 'overdue', sentAt: '' })).toEqual({ status: 'sent', sentAt: null })
  })
  it('splits big imports by size and count', () => {
    expect(chunks(Array.from({ length: 1200 }, (_, i) => i)).map((c) => c.length)).toEqual([500, 500, 200])
    expect(chunks(['a'.repeat(300_000), 'b'.repeat(300_000)]).length).toBe(2)
  })
})

describe('what comes back', () => {
  it('null dates become empty strings; a deleted invoice stays marked as deleted', () => {
    expect(toEvent({ issuedAt: null, paidAt: null, invoiceId: null, invoiceDeleted: true }).invoiceId).toBe('')
    expect(toEvent({ invoiceId: null, invoiceDeleted: false }).invoiceId).toBeUndefined()
    expect(toInvoice({ id: U, items: [], sentAt: null, bankId: null, scheduleKey: null })).toMatchObject({ sentAt: '', bankId: '', scheduleKey: undefined, payments: [] })
  })
})

describe('records that only this browser has', () => {
  const state = { localOnly: null, leads: [lead, { ...lead, id: U }], mktStages: DEFAULT_MKT_STAGES(), mktFields: [], invoices: [inv], schedules: [sch], scheduleEvents: { 'sc-1:2026-12-01': { issuedAt: '', invoiceNo: '', paidAt: '', skipped: false, invoiceId: 'inv-1' }, [`${U}:2026-12-01`]: { issuedAt: '', invoiceNo: '', paidAt: '', skipped: false } }, billingProfile: { ...profile, company: 'PT A' } }
  it('are set aside; server records are not, and the server template is never mistaken for a local one', () => {
    const l = setAside(state) as LocalOnly
    expect(l.leads.map((x) => x.id)).toEqual(['l-1'])
    expect(l.stages).toEqual([])
    expect(Object.keys(l.events)).toEqual(['sc-1:2026-12-01'])
    expect(l.profile?.company).toBe('PT A')
    const again = setAside({ ...state, localOnly: { ...l, profile: null }, leads: [], invoices: [], schedules: [], scheduleEvents: {} })
    expect(again?.profile).toBeNull()
    expect(again?.leads).toHaveLength(1)
  })
  it('get server ids consistently wherever they are mentioned, and the same ids on a second try', () => {
    const { local, ids } = withServerIds(setAside(state) as LocalOnly)
    const [i] = local.invoices, [x] = local.schedules
    expect(isUuid(i.id) && isUuid(x.id) && isUuid(i.payments?.[0].id)).toBe(true)
    expect(i.scheduleKey).toBe(`${x.id}:2026-12-01`)
    expect(local.events[`${x.id}:2026-12-01`].invoiceId).toBe(i.id)
    expect(ids.get('inv-1')).toBe(i.id)
    expect(withServerIds(local).local).toEqual(local)
  })
})
