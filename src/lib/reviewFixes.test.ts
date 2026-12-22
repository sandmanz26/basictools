import { describe, expect, it } from 'vitest'
import { DEFAULT_RULES, needsClockIn } from '@/lib/attendance'
import { agendaLeadDays, forUpcoming, reminderToGraphEvent, type Reminder } from '@/lib/calendarReminder'
import { byMonthDay } from '@/lib/ics'
import { cashForecast, monthlyFlow, projectFinance } from '@/lib/finance'
import { eventKey, type AgendaItem } from '@/lib/billing'
import type { Bill, Invoice, Project, Schedule } from '@/types'

describe('needsClockIn uses 1 = Monday … 7 = Sunday', () => {
  it('nudges on a Sunday when Sunday is a workday', () => {
    const sunday = new Date('2026-12-20T03:00:00Z') // Sun 10:00 WIB
    expect(needsClockIn({ ...DEFAULT_RULES, workDays: [7] }, sunday, null, false)).toBe(true)
    expect(needsClockIn({ ...DEFAULT_RULES, workDays: [1, 2, 3, 4, 5] }, sunday, null, false)).toBe(false)
  })
})

describe('calendar reminders', () => {
  const r: Reminder = { uid: 'inv-1@hireflow', date: '2026-12-10', title: 'Invoice X due', details: 'd', daysBefore: 3, time: '09:00', durationMin: 30 }
  it('turns a past date into a follow-up tomorrow', () => {
    const f = forUpcoming(r, '2026-12-22')
    expect(f).toMatchObject({ date: '2026-12-23', daysBefore: 0, title: 'Overdue: Invoice X due', uid: 'inv-1-followup@hireflow' })
    expect(f.details).toContain('Was due 2026-12-10.')
    expect(forUpcoming(r, '2026-12-10')).toBe(r)
  })
  it('sends a transactionId so a double click makes one Teams event', () => {
    expect(reminderToGraphEvent(r, 'Asia/Jakarta').transactionId).toBe('inv-1@hireflow|2026-12-10|3')
  })
  it('reminds 1 day before a payment we wait for, the lead time otherwise', () => {
    const sch = { leadDays: 7 } as Schedule
    expect(agendaLeadDays({ kind: 'collect', schedule: sch } as AgendaItem)).toBe(1)
    expect(agendaLeadDays({ kind: 'release', schedule: sch } as AgendaItem)).toBe(7)
  })
})

describe('ics day of month', () => {
  it('falls back to the last day for 29–31 like the app does', () => {
    expect(byMonthDay(0)).toBe('BYMONTHDAY=-1')
    expect(byMonthDay(15)).toBe('BYMONTHDAY=15')
    expect(byMonthDay(31)).toBe('BYMONTHDAY=28,29,30,31;BYSETPOS=-1')
    expect(byMonthDay(29)).toBe('BYMONTHDAY=28,29;BYSETPOS=-1')
  })
})

const inv = (p: Partial<Invoice>): Invoice => ({
  id: 'i1', projectId: 'p1', number: 'INV-1', clientName: 'C', clientEmail: '', issueDate: '2026-11-01', dueDate: '2026-11-15',
  items: [{ id: 'x', description: 'w', qty: 1, unitPrice: 1000 }], taxPct: 0, status: 'sent', notes: '', sentAt: '', ...p,
} as Invoice)
const bill = (p: Partial<Bill>): Bill => ({
  id: 'b1', projectId: 'p1', vendor: 'V', number: '1', description: '', category: 'Other', issueDate: '2026-12-01', receivedDate: '2026-12-01',
  dueDate: '2026-12-30', subtotal: 500, taxPct: 0, whtPct: 0, status: 'approved', approvedBy: '', approvedAt: '', payments: [], notes: '', createdBy: '', createdAt: '', ...p,
})

describe('finance with the review fixes', () => {
  it('monthlyFlow counts the rest of a "paid" invoice on its last payment date', () => {
    const m = monthlyFlow([inv({ status: 'paid', payments: [{ id: 'p', date: '2026-12-05', amount: 600, withheld: 0, note: '' }] })], '2026-12-22')
    expect(m.at(-1)?.collected).toEqual({ IDR: 1000 })
  })
  it('cash out: open incoming invoices, company-wide only when asked, no double count with their schedule', () => {
    const sch: Schedule = { id: 's1', kind: 'payable', projectId: '', party: 'V', title: 'rent', amount: 300, frequency: 'once', day: 1, startDate: '2026-12-28', endDate: '', leadDays: 0, termDays: 0, pic: '', notes: '', active: true }
    const bills = [bill({}), bill({ id: 'b2', projectId: '', subtotal: 300, scheduleKey: eventKey('s1', '2026-12-28'), dueDate: '2026-12-28' }), bill({ id: 'b3', status: 'paid' })]
    const scope = new Set(['p1'])
    expect(cashForecast(30, '2026-12-22', [], [sch], {}, [], scope, bills, true).out).toEqual({ IDR: 800 })
    expect(cashForecast(30, '2026-12-22', [], [sch], {}, [], scope, bills, false).out).toEqual({ IDR: 500 })
    expect(cashForecast(30, '2026-12-22', [], [sch], {}, [], scope, [], true).out).toEqual({ IDR: 300 }) // schedule alone
  })
  it('margin takes vendor invoices off, per currency', () => {
    const p = { id: 'p1', name: 'P', status: 'active', info: { budget: null, client: '', manager: '', health: '' } } as unknown as Project
    const f = projectFinance(p, [inv({})], [], '2026-12-22', [bill({}), bill({ id: 'u', currency: 'USD', subtotal: 10 })])
    expect(f.vendorCost).toEqual({ IDR: 500, USD: 10 })
    expect(f.margin).toEqual({ IDR: 500, USD: -10 })
  })
})
