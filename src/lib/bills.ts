import { addDays } from '@/lib/billing'
import { curOf, roundCur, sumBy, type Totals } from '@/lib/money'
import type { Bill } from '@/types'

export type BillState = Bill['status'] | 'overdue' | 'partly_paid'

export const BILL_CATEGORIES = ['Subcontractor', 'Freelancer', 'Software & SaaS', 'Hardware', 'Travel', 'Rent & office', 'Professional services', 'Other']

/** PPN we pay on top of the subtotal. */
export const billTax = (b: Bill) => roundCur((b.subtotal * (b.taxPct || 0)) / 100, curOf(b))
/** Total printed on the vendor invoice (subtotal + PPN). */
export const billTotal = (b: Bill) => roundCur(b.subtotal + billTax(b), curOf(b))
/** PPh we keep back from the vendor and pay to the tax office ourselves. */
export const billWithholding = (b: Bill) => roundCur((b.subtotal * (b.whtPct || 0)) / 100, curOf(b))
/** What we actually transfer to the vendor. */
export const billNetPayable = (b: Bill) => roundCur(billTotal(b) - billWithholding(b), curOf(b))
export const billPaid = (b: Bill) => roundCur((b.payments ?? []).reduce((a, p) => a + p.amount, 0), curOf(b))
/** Still to transfer; never negative (an overpayment shows as 0 here). */
export const billBalance = (b: Bill) => (b.status === 'void' ? 0 : Math.max(0, roundCur(billNetPayable(b) - billPaid(b), curOf(b))))
export const lastBillPaymentDate = (b: Bill) => (b.payments ?? []).reduce((d, p) => (p.date > d ? p.date : d), '')

/** Status as people should see it: void and paid win; then overdue (past due, money still owed); then partly paid. */
export function effectiveBillStatus(b: Bill, today: string): BillState {
  if (b.status === 'void') return 'void'
  if (b.status === 'paid' || (billBalance(b) <= 0 && (b.payments?.length ?? 0) > 0)) return 'paid'
  if (b.dueDate && b.dueDate < today) return 'overdue'
  if ((b.payments?.length ?? 0) > 0) return 'partly_paid'
  return b.status
}

export const BILL_STATE_META: Record<BillState, { label: string; tone: string }> = {
  received: { label: 'Received', tone: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200' },
  approved: { label: 'Approved', tone: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300' },
  partly_paid: { label: 'Partly paid', tone: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' },
  overdue: { label: 'Overdue', tone: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' },
  paid: { label: 'Paid', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' },
  void: { label: 'Void', tone: 'bg-muted text-muted-foreground line-through' },
}

/** Status a bill should get after its payments change (paid when covered, back to approved/received when not). */
export function statusAfterPayments(b: Bill): Bill['status'] {
  if (b.status === 'void') return 'void'
  if ((b.payments?.length ?? 0) > 0 && billBalance(b) <= 0) return 'paid'
  return b.status === 'paid' ? (b.approvedAt ? 'approved' : 'received') : b.status
}

const open = (b: Bill) => b.status !== 'void' && b.status !== 'paid' && billBalance(b) > 0

/** Money still to pay vendors, per currency. */
export const billsOutstanding = (list: Bill[]): Totals => sumBy(list.filter(open), curOf, billBalance)
/** Open bills already past their due date. */
export const billsOverdue = (list: Bill[], today: string) => list.filter((b) => open(b) && !!b.dueDate && b.dueDate < today)
/** Open bills due from today up to and including today + days (bills with no due date are left out). */
export const billsDueWithin = (list: Bill[], today: string, days: number) => {
  const end = addDays(today, days)
  return list.filter((b) => open(b) && !!b.dueDate && b.dueDate >= today && b.dueDate <= end)
}
/** Cost booked (not void), per currency, using the total on the vendor invoice. */
export const billsCost = (list: Bill[]): Totals => sumBy(list.filter((b) => b.status !== 'void'), curOf, billTotal)

/** Another bill from the same vendor with the same invoice number (case and spaces ignored): likely entered twice. */
export function findDuplicateBill(list: Bill[], vendor: string, number: string, exceptId = ''): Bill | undefined {
  const k = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!vendor.trim() || !number.trim()) return undefined
  return list.find((b) => b.id !== exceptId && b.status !== 'void' && k(b.vendor) === k(vendor) && k(b.number) === k(number))
}
