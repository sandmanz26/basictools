import { describe, expect, it } from 'vitest'
import { cashForecast, financeFlag, monthlyFlow, projectFinance, summarize } from '@/lib/finance'
import { ALL_FEATURES, DEFAULT_INFO, DEFAULT_PM_STAGES } from '@/lib/pm'
import type { BudgetItem, Invoice, Project, Schedule } from '@/types'

const TODAY = '2026-12-22'

const inv = (p: Partial<Invoice> = {}): Invoice => ({
  id: 'i1', projectId: 'p1', number: 'INV-1', clientName: 'C', clientEmail: '', issueDate: '2026-11-01', dueDate: '2026-11-15',
  items: [{ id: 'a', description: 'x', qty: 1, unitPrice: 1_000_000 }], taxPct: 0, status: 'sent', notes: '', sentAt: '', ...p,
})
const proj = (id: string, budget: number | null = null): Project => ({
  id, name: `P ${id}`, description: '', status: 'active', createdAt: '', stages: [], pmStages: DEFAULT_PM_STAGES(),
  info: { ...DEFAULT_INFO(), budget, client: 'Acme', manager: 'Rina' }, pmFeatures: ALL_FEATURES(),
})
const line = (p: Partial<BudgetItem>): BudgetItem => ({ id: 'b', projectId: 'p1', category: 'Labour', description: '', planned: 0, actual: 0, ...p })
const sched = (p: Partial<Schedule> = {}): Schedule => ({
  id: 's1', kind: 'receivable', projectId: 'p1', party: 'C', title: 'Fee', amount: 500_000, frequency: 'once', day: 0,
  startDate: '2026-12-28', endDate: '', leadDays: 3, termDays: 14, pic: '', notes: '', active: true, ...p,
})

describe('projectFinance', () => {
  it('keeps currencies apart and subtracts rupiah cost only from rupiah', () => {
    const list = [
      inv({ id: 'a', status: 'paid' }),
      inv({ id: 'b', currency: 'USD', items: [{ id: 'x', description: 'x', qty: 1, unitPrice: 1000 }] }), // overdue (due 15 Nov)
      inv({ id: 'c', status: 'draft' }),
      inv({ id: 'd', projectId: 'p2' }),
    ]
    const r = projectFinance(proj('p1', 4_000_000), list, [line({ planned: 800_000, actual: 300_000 }), line({ projectId: 'p2', actual: 9 })], TODAY)
    expect(r.billed).toEqual({ IDR: 1_000_000, USD: 1000 })
    expect(r.paid).toEqual({ IDR: 1_000_000, USD: 0 })
    expect(r.outstanding).toEqual({ USD: 1000 })
    expect(r.overdue).toEqual({ USD: 1000 })
    expect(r.overdueCount).toBe(1)
    expect(r.costActual).toBe(300_000)
    expect(r.margin).toEqual({ IDR: 700_000, USD: 1000 })
    expect(r.billedPct).toBe(25)
    expect(financeFlag(r).label).toBe('Overdue')
  })

  it('summarizes rows per currency', () => {
    const a = projectFinance(proj('p1', 1_000_000), [inv()], [], TODAY)
    const b = projectFinance(proj('p2', 2_000_000), [inv({ id: 'x', projectId: 'p2', currency: 'JPY', items: [{ id: 'q', description: '', qty: 2, unitPrice: 100 }] })], [], TODAY)
    const s = summarize([a, b])
    expect(s.budget).toBe(3_000_000)
    expect(s.billed).toEqual({ IDR: 1_000_000, JPY: 200 })
    expect(s.overdueCount).toBe(2)
  })
})

describe('cashForecast', () => {
  it('counts open invoices, unreleased schedule invoices and payables inside the window', () => {
    const invoices = [inv({ dueDate: '2027-01-10' }), inv({ id: 'late', dueDate: '2027-06-01' })]
    const schedules = [sched(), sched({ id: 'pay', kind: 'payable', projectId: '', amount: 200_000, startDate: '2027-01-05', currency: 'USD' })]
    const f30 = cashForecast(30, TODAY, invoices, schedules, {}, [], undefined)
    // 1,000,000 invoice due 10 Jan; schedule released 28 Dec + 14 days = 11 Jan
    expect(f30.in).toEqual({ IDR: 1_500_000 })
    expect(f30.out).toEqual({ USD: 200_000 })
    const f5 = cashForecast(5, TODAY, invoices, schedules, {}, [], undefined)
    expect(f5.in).toEqual({})
  })

  it('does not double count a collection that already has an invoice', () => {
    const invoice = inv({ id: 'i9', dueDate: '2027-01-05' })
    const schedules = [sched({ startDate: '2026-12-20' })]
    const events = { 's1:2026-12-20': { issuedAt: '2026-12-22', invoiceNo: 'INV-1', paidAt: '', skipped: false, invoiceId: 'i9' } }
    expect(cashForecast(30, TODAY, [invoice], schedules, events, [], undefined).in).toEqual({ IDR: 1_000_000 })
  })

  it('respects the project filter', () => {
    expect(cashForecast(90, TODAY, [inv({ dueDate: '2027-01-01' })], [], {}, [], new Set(['other'])).in).toEqual({})
  })
})

describe('monthlyFlow', () => {
  it('buckets billed by issue date and collected by payment date', () => {
    const list = [
      inv({ issueDate: '2026-11-03', payments: [{ id: 'p', date: '2026-12-02', amount: 900_000, withheld: 100_000, note: '' }] }),
      inv({ id: 'old', status: 'paid', issueDate: '2026-10-01', dueDate: '2026-10-20' }),
      inv({ id: 'draft', status: 'draft', issueDate: '2026-12-01' }),
      inv({ id: 'ancient', issueDate: '2025-01-01' }),
    ]
    const m = monthlyFlow(list, TODAY)
    expect(m.map((x) => x.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(m[3]).toMatchObject({ billed: { IDR: 1_000_000 }, collected: { IDR: 1_000_000 } })
    expect(m[4].billed).toEqual({ IDR: 1_000_000 })
    expect(m[5]).toMatchObject({ billed: {}, collected: { IDR: 1_000_000 } })
  })
})
