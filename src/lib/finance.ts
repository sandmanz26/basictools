import { addDays, buildAgenda, eventKey } from '@/lib/billing'
import { billBalance, billsCost } from '@/lib/bills'
import { addTo, curOf, type Totals } from '@/lib/money'
import { balanceDue, billedTotals, effectiveStatus, invoiceTotal, outstanding, paidTotals } from '@/lib/pm'
import type { Bill, BudgetItem, Currency, Invoice, Project, Schedule, ScheduleEvent } from '@/types'

/**
 * Company-wide money view for PMs. Every amount is kept per currency (Totals): rupiah, dollars and yen
 * are never added together. Project budgets and budget lines have no currency of their own, so they are rupiah.
 */

export interface ProjectFinance {
  projectId: string
  name: string
  client: string
  manager: string
  status: Project['status']
  health: string
  budget: number | null // IDR
  billed: Totals // sent + paid invoices
  paid: Totals // settled (received + withheld)
  outstanding: Totals // still owed on sent invoices
  overdue: Totals // owed on invoices past their due date
  overdueCount: number
  costPlanned: number // IDR, budget lines
  costActual: number // IDR, budget lines
  vendorCost: Totals // incoming invoices (vendor bills) booked on this project, per currency
  margin: Totals // billed − vendor invoices − budget-line actual cost (budget lines are rupiah)
  billedPct: number | null // IDR billed as a share of the budget, null without a budget
  costPct: number | null // actual cost as a share of planned cost
}

const neg = (t: Totals): Totals => Object.fromEntries(Object.entries(t).map(([c, n]) => [c, -(n ?? 0)])) as Totals
export const plus = (a: Totals, b: Totals): Totals =>
  (Object.entries(b) as [Currency, number][]).reduce((t, [c, n]) => addTo(t, c, n), a)
export const minus = (a: Totals, b: Totals): Totals => plus(a, neg(b))
export const isEmptyTotals = (t: Totals) => Object.values(t).every((n) => !n)

export function projectFinance(p: Project, invoices: Invoice[], budget: BudgetItem[], today: string, bills: Bill[] = []): ProjectFinance {
  const inv = invoices.filter((i) => i.projectId === p.id)
  const lines = budget.filter((b) => b.projectId === p.id)
  const late = inv.filter((i) => effectiveStatus(i, today) === 'overdue')
  const overdue = late.reduce<Totals>((t, i) => addTo(t, curOf(i), balanceDue(i)), {})
  const billed = billedTotals(inv)
  const costPlanned = lines.reduce((a, b) => a + (b.planned || 0), 0)
  const costActual = lines.reduce((a, b) => a + (b.actual || 0), 0)
  const budgetIdr = p.info.budget
  const vendorCost = billsCost(bills.filter((b) => b.projectId === p.id))
  return {
    projectId: p.id, name: p.name, client: p.info.client, manager: p.info.manager, status: p.status, health: p.info.health,
    budget: budgetIdr,
    billed,
    paid: paidTotals(inv.filter((i) => i.status !== 'draft')),
    outstanding: outstanding(inv),
    overdue, overdueCount: late.length,
    costPlanned, costActual, vendorCost,
    margin: minus(costActual ? addTo(billed, 'IDR', -costActual) : billed, vendorCost),
    billedPct: budgetIdr ? ((billed.IDR ?? 0) / budgetIdr) * 100 : null,
    costPct: costPlanned ? (costActual / costPlanned) * 100 : null,
  }
}

export interface FinanceSummary {
  projects: number
  budget: number // IDR, sum of project budgets
  billed: Totals
  paid: Totals
  outstanding: Totals
  overdue: Totals
  overdueCount: number
  costPlanned: number
  costActual: number
  vendorCost: Totals
  margin: Totals
}

export function summarize(rows: ProjectFinance[]): FinanceSummary {
  return rows.reduce<FinanceSummary>((s, r) => ({
    projects: s.projects + 1,
    budget: s.budget + (r.budget ?? 0),
    billed: plus(s.billed, r.billed),
    paid: plus(s.paid, r.paid),
    outstanding: plus(s.outstanding, r.outstanding),
    overdue: plus(s.overdue, r.overdue),
    overdueCount: s.overdueCount + r.overdueCount,
    costPlanned: s.costPlanned + r.costPlanned,
    costActual: s.costActual + r.costActual,
    vendorCost: plus(s.vendorCost, r.vendorCost),
    margin: plus(s.margin, r.margin),
  }), { projects: 0, budget: 0, billed: {}, paid: {}, outstanding: {}, overdue: {}, overdueCount: 0, costPlanned: 0, costActual: 0, vendorCost: {}, margin: {} })
}

export interface CashForecast { in: Totals; out: Totals }

/**
 * Money expected to move between today and today + days:
 * - in: balances of sent invoices due by then (overdue ones included), invoices a receivable schedule
 *   still has to release (counted at release date + payment term) and schedule collections with no invoice document;
 * - out: open incoming invoices (vendor bills) due by then (overdue included) and payable schedule occurrences due
 *   by then that have no incoming invoice recorded yet.
 * `companyWide`: count costs with no project (rent, software …). Turn it off when the view is narrowed to some
 * clients or PMs, otherwise "out" would not match the projects shown.
 */
export function cashForecast(
  days: number, today: string, invoices: Invoice[], schedules: Schedule[], events: Record<string, ScheduleEvent>, projects: Project[], projectIds?: Set<string>,
  bills: Bill[] = [], companyWide = true,
): CashForecast {
  const end = addDays(today, days)
  const inScope = (id: string) => !projectIds || projectIds.has(id)
  const costInScope = (id: string) => (id ? inScope(id) : companyWide)
  let cin: Totals = {}, cout: Totals = {}
  const billed = new Set<string>()
  for (const b of bills) {
    if (b.scheduleKey && b.status !== 'void') billed.add(b.scheduleKey)
    const owed = billBalance(b)
    if (b.status === 'void' || b.status === 'paid' || owed <= 0 || !b.dueDate || b.dueDate > end || !costInScope(b.projectId)) continue
    cout = addTo(cout, curOf(b), owed)
  }
  for (const i of invoices) {
    if (i.status !== 'sent' || !inScope(i.projectId)) continue
    const due = i.dueDate || i.issueDate
    if (due && due <= end) cin = addTo(cin, curOf(i), balanceDue(i))
  }
  const known = new Set(invoices.map((i) => i.id))
  for (const a of buildAgenda(schedules, events, projects, today, days, invoices)) {
    if (a.amount == null || !a.schedule) continue
    if (a.kind === 'pay') {
      // An occurrence with an incoming invoice recorded is counted through that invoice above.
      if (billed.has(eventKey(a.schedule.id, a.scheduleDate ?? a.date))) continue
      if (a.date <= end && costInScope(a.projectId)) cout = addTo(cout, a.currency, a.amount)
      continue
    }
    if (!inScope(a.projectId)) continue
    if (a.kind === 'release') {
      if (addDays(a.date, a.schedule.termDays) <= end) cin = addTo(cin, a.currency, a.amount)
    } else if (a.kind === 'collect') {
      // Collections tied to a real invoice are already counted above.
      if (a.event?.invoiceId && known.has(a.event.invoiceId)) continue
      if (a.date <= end) cin = addTo(cin, a.currency, a.amount)
    }
  }
  return { in: cin, out: cout }
}

export interface MonthBar { month: string; label: string; billed: Totals; collected: Totals }

const monthKey = (d: string) => d.slice(0, 7)

/** Last `n` months (oldest first): invoices issued (not drafts) vs money that came in, per currency. */
export function monthlyFlow(invoices: Invoice[], today: string, n = 6): MonthBar[] {
  const y = +today.slice(0, 4), m = +today.slice(5, 7) - 1
  const months: MonthBar[] = []
  for (let k = n - 1; k >= 0; k--) {
    const d = new Date(Date.UTC(y, m - k, 1))
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    months.push({ month: key, label: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }), billed: {}, collected: {} })
  }
  const at = (d: string) => months.find((x) => x.month === monthKey(d))
  for (const i of invoices) {
    if (i.status === 'draft') continue
    const c = curOf(i)
    const b = i.issueDate && at(i.issueDate)
    if (b) b.billed = addTo(b.billed, c, invoiceTotal(i))
    if (i.payments?.length) {
      let got = 0
      for (const p of i.payments) {
        got += p.amount + (p.withheld || 0)
        const slot = p.date && at(p.date)
        if (slot) slot.collected = addTo(slot.collected, c, p.amount + (p.withheld || 0))
      }
      // Marked paid although the payments add up to less: the rest counts as settled on the last payment date,
      // the same way the "Collected" figure (settledAmount) treats it.
      const rest = i.status === 'paid' ? invoiceTotal(i) - got : 0
      const last = i.payments.reduce((d, p) => (p.date > d ? p.date : d), '')
      const slot = rest > 0 && last ? at(last) : undefined
      if (slot) slot.collected = addTo(slot.collected, c, rest)
    } else if (i.status === 'paid') {
      // Marked paid before payments were tracked: count it when it was due (best guess).
      const slot = at(i.dueDate || i.issueDate)
      if (slot) slot.collected = addTo(slot.collected, c, invoiceTotal(i))
    }
  }
  return months
}

/** Rough money health of a project for the table: overdue > over budget > fine. */
export function financeFlag(r: ProjectFinance): { label: string; tone: 'red' | 'amber' | 'green' | 'muted' } {
  if (r.overdueCount > 0) return { label: 'Overdue', tone: 'red' }
  if (r.costPct != null && r.costPct > 100) return { label: 'Over cost plan', tone: 'amber' }
  if (r.budget && (r.billed.IDR ?? 0) > r.budget) return { label: 'Billed over budget', tone: 'amber' }
  if (isEmptyTotals(r.billed) && !r.costActual) return { label: 'No activity', tone: 'muted' }
  return { label: 'OK', tone: 'green' }
}
