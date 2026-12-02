import { and, eq, inArray } from 'drizzle-orm'
import type { DbOrTx } from '../../db/client.js'
import { bankAccounts, invoices, scheduleEvents, type schedules } from '../../db/schema.js'
import { badRequest } from '../../lib/errors.js'
import { convertMinor, minorOf } from '../../lib/amounts.js'
import { fromMinor } from '../../lib/money.js'
import { attachmentsOf, eventKey } from '../file-refs/service.js'
import { hydrate } from '../invoices/service.js'
import type { z } from 'zod'
import type { templateSchema } from './schemas.js'

export type ScheduleRow = typeof schedules.$inferSelect
export type EventRow = typeof scheduleEvents.$inferSelect

export async function assertBank(db: DbOrTx, bankId: string | null | undefined) {
  if (!bankId) return
  const [b] = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.id, bankId)).limit(1)
  if (!b) throw badRequest('That bank account does not exist.')
}

/** Template lines are stored in the currency's normal unit (jsonb); validate their decimals for the currency. */
export function assertTemplate(t: z.infer<typeof templateSchema> | null | undefined, currency: string) {
  t?.items.forEach((it, i) => minorOf(it.unitPrice, currency, `template.items[${i}].unitPrice`))
}

export async function scheduleDtos(db: DbOrTx, rows: ScheduleRow[]) {
  const files = await attachmentsOf(db, 'schedule', rows.map((r) => r.id))
  return rows.map((r) => ({
    ...r,
    amount: r.amount === null ? null : fromMinor(r.amount, r.currency),
    payTo: r.payTo ? { bank: r.payTo.bank ?? '', account: r.payTo.account ?? '', holder: r.payTo.holder ?? '' } : null,
    attachments: files.get(r.id) ?? [],
  }))
}

export async function eventDtos(db: DbOrTx, currency: string, rows: EventRow[]) {
  const files = await attachmentsOf(db, 'schedule_event', rows.map((e) => eventKey(e.scheduleId, e.occurrenceDate)))
  return rows.map((e) => ({
    ...e,
    paidAmount: e.paidAmount === null ? null : fromMinor(e.paidAmount, currency),
    withheld: e.withheld === null ? null : fromMinor(e.withheld, currency),
    attachments: files.get(eventKey(e.scheduleId, e.occurrenceDate)) ?? [],
  }))
}

/** The schedule's currency label changed: keep the face value of its amount and of recorded event amounts. */
export async function reconvertSchedule(tx: DbOrTx, scheduleId: string, from: string, to: string) {
  const evs = await tx.select().from(scheduleEvents).where(and(eq(scheduleEvents.scheduleId, scheduleId)))
  for (const e of evs) {
    if (e.paidAmount === null && e.withheld === null) continue
    await tx
      .update(scheduleEvents)
      .set({ paidAmount: e.paidAmount === null ? null : convertMinor(e.paidAmount, from, to), withheld: e.withheld === null ? null : convertMinor(e.withheld, from, to) })
      .where(and(eq(scheduleEvents.scheduleId, scheduleId), eq(scheduleEvents.occurrenceDate, e.occurrenceDate)))
  }
}

/**
 * What to collect (or pay) on each occurrence, in the schedule's currency: for a receivable that has an invoice it is the
 * balance due (a partly paid invoice asks for the rest), otherwise the schedule's expected amount (web: buildAgenda).
 */
export async function occurrenceAmounts(db: DbOrTx, s: ScheduleRow, events: EventRow[]): Promise<Map<string, number | null>> {
  const ids = events.filter((e) => s.kind === 'receivable' && e.invoiceId).map((e) => e.invoiceId as string)
  const invs = ids.length ? await hydrate(db, await db.select().from(invoices).where(inArray(invoices.id, ids))) : []
  const byId = new Map(invs.map((i) => [i.id, i]))
  const expected = s.amount === null ? null : fromMinor(s.amount, s.currency)
  return new Map(events.map((e) => [e.occurrenceDate, e.invoiceId && byId.has(e.invoiceId) ? (byId.get(e.invoiceId)?.balanceDue ?? expected) : expected]))
}
