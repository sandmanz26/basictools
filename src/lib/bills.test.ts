import { describe, expect, it } from 'vitest'
import { billBalance, billNetPayable, billTax, billTotal, billWithholding, billsDueWithin, billsOutstanding, billsOverdue, effectiveBillStatus, findDuplicateBill, statusAfterPayments } from '@/lib/bills'
import type { Bill } from '@/types'

const bill = (p: Partial<Bill> = {}): Bill => ({
  id: 'b1', projectId: 'p1', vendor: 'PT Vendor', number: 'INV-1', description: '', category: 'Subcontractor',
  issueDate: '2026-12-01', receivedDate: '2026-12-02', dueDate: '2026-12-31', subtotal: 10_000_000, taxPct: 11, whtPct: 2,
  status: 'received', approvedBy: '', approvedAt: '', payments: [], notes: '', createdBy: 'x', createdAt: '2026-12-02T00:00:00Z', ...p,
})
const pay = (amount: number, date = '2026-12-20') => ({ id: Math.random().toString(36), date, amount, withheld: 0, note: '' })

describe('bill money', () => {
  it('adds PPN, withholds PPh from the subtotal, and transfers the rest', () => {
    const b = bill()
    expect(billTax(b)).toBe(1_100_000)
    expect(billTotal(b)).toBe(11_100_000)
    expect(billWithholding(b)).toBe(200_000)
    expect(billNetPayable(b)).toBe(10_900_000)
    expect(billBalance(b)).toBe(10_900_000)
  })
  it('rounds per currency and never goes below zero', () => {
    const usd = bill({ currency: 'USD', subtotal: 100.05, taxPct: 11, whtPct: 0 })
    expect(billTotal(usd)).toBe(111.06)
    expect(billBalance({ ...usd, payments: [pay(200)] })).toBe(0)
    expect(billBalance(bill({ status: 'void' }))).toBe(0)
  })
})

describe('bill status', () => {
  const today = '2026-12-22'
  it('derives overdue, partly paid and paid', () => {
    expect(effectiveBillStatus(bill(), today)).toBe('received')
    expect(effectiveBillStatus(bill({ dueDate: '2026-12-21' }), today)).toBe('overdue')
    expect(effectiveBillStatus(bill({ payments: [pay(1_000_000)] }), today)).toBe('partly_paid')
    expect(effectiveBillStatus(bill({ payments: [pay(10_900_000)], dueDate: '2026-12-01' }), today)).toBe('paid')
    expect(effectiveBillStatus(bill({ status: 'void', dueDate: '2026-12-01' }), today)).toBe('void')
  })
  it('closes when payments cover the net amount and reopens when a payment is removed', () => {
    expect(statusAfterPayments(bill({ payments: [pay(10_900_000)] }))).toBe('paid')
    expect(statusAfterPayments(bill({ status: 'paid', payments: [] }))).toBe('received')
    expect(statusAfterPayments(bill({ status: 'paid', approvedAt: '2026-12-03T00:00:00Z', payments: [pay(5)] }))).toBe('approved')
  })
})

describe('bill lists', () => {
  const today = '2026-12-22'
  const list = [
    bill({ id: 'a', dueDate: '2026-12-10' }), // overdue
    bill({ id: 'b', dueDate: '2026-12-25', currency: 'USD', subtotal: 100, taxPct: 0, whtPct: 0 }),
    bill({ id: 'c', dueDate: '2027-02-01' }),
    bill({ id: 'd', dueDate: '', }), // no due date
    bill({ id: 'e', status: 'paid' }),
    bill({ id: 'f', status: 'void' }),
  ]
  it('keeps currencies apart and skips paid / void', () => {
    expect(billsOutstanding(list)).toEqual({ IDR: 32_700_000, USD: 100 })
  })
  it('finds overdue and due-soon bills', () => {
    expect(billsOverdue(list, today).map((b) => b.id)).toEqual(['a'])
    expect(billsDueWithin(list, today, 30).map((b) => b.id)).toEqual(['b'])
  })
  it('spots the same vendor invoice entered twice', () => {
    expect(findDuplicateBill(list, ' pt  vendor ', 'inv-1', 'a')?.id).toBe('b')
    expect(findDuplicateBill(list, 'PT Vendor', '', '')).toBeUndefined()
  })
})
