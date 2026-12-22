import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db, DbOrTx } from '../../db/client.js'
import { billingProfile, invoiceItems, invoicePayments, invoices, projects, scheduleEvents, schedules } from '../../db/schema.js'
import { convertMinor, minorOf } from '../../lib/amounts.js'
import { addDays as addDaysStr, isoNow, todayStr } from '../../lib/dates.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { fromMinor, roundCur } from '../../lib/money.js'
import { attachmentsOf } from '../file-refs/service.js'
import { occurrenceDates, periodLabel } from '../schedules/billing.js'

export type InvoiceRow = typeof invoices.$inferSelect
/** unitPrice is in the invoice currency's normal unit (rupiah / dollars with cents); the DB holds the smallest unit. */
export type ItemInput = { id?: string; description: string; qty: number; unitPrice: number; ref?: string }

export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null
  return e?.code === '23505' || e?.cause?.code === '23505'
}

/** Next free number like INV-2026-004. Counts every invoice so numbers never repeat. */
export async function nextInvoiceNumber(dbx: DbOrTx, issueDate: string): Promise<string> {
  const [row] = await dbx.select({ max: sql<number>`coalesce(max((substring(${invoices.number} from '(\\d+)$'))::int), 0)::int` }).from(invoices)
  return `INV-${issueDate.slice(0, 4)}-${String((row?.max ?? 0) + 1).padStart(3, '0')}`
}

/** Totals in the smallest unit: line = round(qty x price), tax on the subtotal rounded to the smallest unit of the currency. */
export function totals(items: { qty: number; unitPrice: number }[], taxPct: number) {
  const subtotal = items.reduce((s, i) => s + Math.round(i.qty * i.unitPrice), 0)
  const taxAmount = Math.round((subtotal * taxPct) / 100)
  return { subtotal, taxAmount, total: subtotal + taxAmount }
}

/** What is still owed (smallest unit). An invoice marked paid before payments were tracked has no rows and is simply settled. */
export function balanceOf(status: InvoiceRow['status'], total: number, payments: { amount: number; withheld: number }[]): number {
  if (!payments.length && status === 'paid') return 0
  const received = payments.reduce((a, p) => a + p.amount, 0)
  const withheld = payments.reduce((a, p) => a + p.withheld, 0)
  return Math.max(0, total - received - withheld)
}

export const effectiveStatus = (status: InvoiceRow['status'], dueDate: string, today = todayStr()) =>
  status === 'sent' && dueDate < today ? ('overdue' as const) : status

export async function hydrate(db: DbOrTx, rows: InvoiceRow[], today = todayStr()) {
  const ids = rows.map((r) => r.id)
  const items = rows.length ? await db.select().from(invoiceItems).where(inArray(invoiceItems.invoiceId, ids)).orderBy(invoiceItems.sort) : []
  const pays = rows.length ? await db.select().from(invoicePayments).where(inArray(invoicePayments.invoiceId, ids)).orderBy(invoicePayments.paidOn, invoicePayments.createdAt, invoicePayments.id) : []
  const files = await attachmentsOf(db, 'invoice', ids)
  return rows.map((r) => {
    const cur = r.currency
    const minor = items.filter((i) => i.invoiceId === r.id)
    const t = totals(minor, r.taxPct)
    const mine = pays.filter((p) => p.invoiceId === r.id)
    const received = mine.reduce((a, p) => a + p.amount, 0)
    const withheld = mine.reduce((a, p) => a + p.withheld, 0)
    return {
      ...r,
      effectiveStatus: effectiveStatus(r.status, r.dueDate, today),
      items: minor.map((i) => ({ id: i.id, description: i.description, qty: i.qty, unitPrice: fromMinor(i.unitPrice, cur), ref: i.ref })),
      subtotal: fromMinor(t.subtotal, cur),
      taxAmount: fromMinor(t.taxAmount, cur),
      total: fromMinor(t.total, cur),
      payments: mine.map((p) => ({ id: p.id, date: p.paidOn, amount: fromMinor(p.amount, cur), withheld: fromMinor(p.withheld, cur), note: p.note })),
      receivedTotal: fromMinor(received, cur),
      withheldTotal: fromMinor(withheld, cur),
      balanceDue: fromMinor(balanceOf(r.status, t.total, mine), cur),
      attachments: files.get(r.id) ?? [],
    }
  })
}

/** Per-currency summary of a set of hydrated invoices (never adds across currencies). Mirrors billedTotals / outstanding / paidTotals in the web app. */
export function summarize(list: Awaited<ReturnType<typeof hydrate>>) {
  const out: Record<string, { count: number; billed: number; outstanding: number; paid: number }> = {}
  for (const i of list) {
    const s = (out[i.currency] ??= { count: 0, billed: 0, outstanding: 0, paid: 0 })
    s.count++
    if (i.status !== 'draft') s.billed += i.total
    if (i.status === 'sent') s.outstanding += i.balanceDue
    s.paid += i.status === 'paid' ? i.total : i.receivedTotal + i.withheldTotal
  }
  for (const [c, s] of Object.entries(out)) for (const k of ['billed', 'outstanding', 'paid'] as const) s[k] = roundCur(s[k], c)
  return out
}

/** Check every line against the currency (decimals, size) and convert to what the DB stores. */
const toItemRows = (invoiceId: string, items: ItemInput[], currency: string) =>
  items.map((it, i) => ({ invoiceId, description: it.description, qty: it.qty, unitPrice: minorOf(it.unitPrice, currency, `items[${i}].unitPrice`), ref: it.ref ?? null, sort: i }))

interface NewInvoice {
  id?: string
  projectId: string
  number?: string
  clientName: string
  clientEmail: string
  issueDate: string
  dueDate: string
  taxPct: number
  notes: string
  period: string
  scheduleKey?: string
  currency?: 'IDR' | 'USD' | 'JPY'
  bankId?: string | null
  items: ItemInput[]
}

/** Insert an invoice with its lines, retrying when a concurrent request took the same auto number. */
export async function insertInvoice(db: Db, input: NewInvoice): Promise<InvoiceRow> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const number = input.number ?? (await nextInvoiceNumber(tx, input.issueDate))
        const { items, number: _n, ...rest } = input
        const currency = input.currency ?? 'IDR'
        const itemRows = toItemRows('', items, currency) // validates before anything is written
        const [row] = await tx.insert(invoices).values({ ...rest, currency, bankId: input.bankId ?? null, number, scheduleKey: input.scheduleKey ?? null }).returning()
        if (!row) throw new Error('invoice insert failed')
        if (itemRows.length) await tx.insert(invoiceItems).values(itemRows.map((r) => ({ ...r, invoiceId: row.id })))
        return row
      })
    } catch (err) {
      if (!isUniqueViolation(err)) throw err
      if (input.number) throw conflict(`Invoice number ${input.number} is already used.`, 'DUPLICATE_NUMBER')
      if (input.scheduleKey) {
        const [existing] = await db.select().from(invoices).where(eq(invoices.scheduleKey, input.scheduleKey)).limit(1)
        if (existing) return existing
      }
      if (attempt >= 4) throw err
    }
  }
}

export async function replaceItems(tx: DbOrTx, invoiceId: string, items: ItemInput[], currency: string) {
  const rows = toItemRows(invoiceId, items, currency)
  await tx.delete(invoiceItems).where(eq(invoiceItems.invoiceId, invoiceId))
  if (rows.length) await tx.insert(invoiceItems).values(rows)
}

/** The invoice's currency label changed (no payments yet): keep each line's face value in the new unit. */
export async function reconvertItems(tx: DbOrTx, invoiceId: string, from: string, to: string) {
  const rows = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, invoiceId))
  for (const r of rows) await tx.update(invoiceItems).set({ unitPrice: convertMinor(r.unitPrice, from, to) }).where(eq(invoiceItems.id, r.id))
}

/** How a payment change closes (or reopens) the billing reminder. Amounts are in the invoice currency's smallest unit. */
export interface EventSettle {
  settle?: { paidAt: string; paidAmount: number; withheld: number }
  reopen?: boolean
}

/** Sending releases the billing reminder, paying closes it (store.updateInvoice). Call after every invoice change. */
export async function syncScheduleEvent(tx: DbOrTx, inv: InvoiceRow, opts: EventSettle = {}): Promise<void> {
  if (!inv.scheduleKey) return
  const at = inv.scheduleKey.lastIndexOf(':')
  const scheduleId = inv.scheduleKey.slice(0, at)
  const date = inv.scheduleKey.slice(at + 1)
  const [sch] = await tx.select({ id: schedules.id, currency: schedules.currency }).from(schedules).where(eq(schedules.id, scheduleId)).limit(1)
  if (!sch) return
  const [ev] = await tx.select().from(scheduleEvents).where(and(eq(scheduleEvents.scheduleId, scheduleId), eq(scheduleEvents.occurrenceDate, date))).limit(1)
  const cur = ev ?? { issuedAt: null, paidAt: null, invoiceNo: '' }
  const sentNow = inv.status !== 'draft' && !cur.issuedAt
  const paidNow = inv.status === 'paid' && !cur.paidAt
  if (ev && !sentNow && !paidNow && !opts.settle && !opts.reopen && ev.invoiceNo === inv.number && ev.invoiceId === inv.id) return
  const issuedAt = cur.issuedAt ?? (inv.status !== 'draft' ? (inv.sentAt ? inv.sentAt.slice(0, 10) : inv.issueDate) : null)
  const paidAt = inv.status === 'paid' ? (cur.paidAt ?? todayStr()) : cur.paidAt
  const money = opts.settle
    ? { paidAt: opts.settle.paidAt, paidAmount: convertMinor(opts.settle.paidAmount, inv.currency, sch.currency), withheld: convertMinor(opts.settle.withheld, inv.currency, sch.currency) }
    : opts.reopen
      ? { paidAt: null, paidAmount: null, withheld: null }
      : { paidAt }
  await tx
    .insert(scheduleEvents)
    .values({ scheduleId, occurrenceDate: date, invoiceId: inv.id, invoiceNo: inv.number, issuedAt, invoiceDeleted: false, ...money })
    .onConflictDoUpdate({
      target: [scheduleEvents.scheduleId, scheduleEvents.occurrenceDate],
      set: { invoiceId: inv.id, invoiceNo: inv.number, issuedAt, invoiceDeleted: false, ...money },
    })
}

/** Move an invoice between draft / sent / paid, stamping the timestamps and syncing the reminder. */
export async function setInvoiceStatus(db: Db, inv: InvoiceRow, status: InvoiceRow['status'], sentAt?: string | null): Promise<InvoiceRow> {
  return db.transaction(async (tx) => {
    const now = isoNow()
    const patch: Partial<InvoiceRow> = { status }
    if (sentAt !== undefined) patch.sentAt = sentAt
    else if (status !== 'draft' && !inv.sentAt) patch.sentAt = now
    if (status === 'paid' && !inv.paidAt) patch.paidAt = now
    if (status !== 'paid') patch.paidAt = null
    const [row] = await tx.update(invoices).set(patch).where(eq(invoices.id, inv.id)).returning()
    if (!row) throw notFound('Invoice')
    // Taking "paid" back also reopens the billing reminder.
    await syncScheduleEvent(tx, row, { reopen: inv.status === 'paid' && status !== 'paid' })
    return row
  })
}

const lastDate = (pays: { paidOn: string }[]) => pays.reduce((d, p) => (p.paidOn > d ? p.paidOn : d), '')

/**
 * Re-evaluate an invoice after its payments changed (mirrors the web store's addPayment / removePayment).
 * Balance <= 0 with at least one payment: 'paid' (paid_at = last payment date) and the reminder closes with the received / withheld totals.
 * Otherwise a 'paid' invoice goes back to 'sent' and the reminder reopens. Run inside the transaction that changed the rows.
 */
export async function settleInvoice(tx: DbOrTx, invoiceId: string): Promise<InvoiceRow> {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1)
  if (!inv) throw notFound('Invoice')
  const items = await tx.select().from(invoiceItems).where(eq(invoiceItems.invoiceId, invoiceId))
  const pays = await tx.select().from(invoicePayments).where(eq(invoicePayments.invoiceId, invoiceId))
  const total = totals(items, inv.taxPct).total
  const closed = pays.length > 0 && balanceOf(inv.status, total, pays) <= 0
  const status: InvoiceRow['status'] = closed ? 'paid' : inv.status === 'paid' ? 'sent' : inv.status
  const patch: Partial<InvoiceRow> = { status, paidAt: closed ? `${lastDate(pays)}T12:00:00.000Z` : null }
  // sent_at is left alone: null here means "marked as sent by hand", and a payment does not make it emailed.
  const [row] = await tx.update(invoices).set(patch).where(eq(invoices.id, invoiceId)).returning()
  if (!row) throw notFound('Invoice')
  await syncScheduleEvent(
    tx,
    row,
    closed
      ? { settle: { paidAt: lastDate(pays), paidAmount: pays.reduce((a, p) => a + p.amount, 0), withheld: pays.reduce((a, p) => a + p.withheld, 0) } }
      : { reopen: inv.status === 'paid' },
  )
  return row
}

/** One recurring occurrence becomes one draft invoice, filled from the schedule and its project. Idempotent per occurrence. */
export async function createInvoiceFromSchedule(db: Db, scheduleId: string, date: string, id?: string): Promise<InvoiceRow> {
  const [sch] = await db.select().from(schedules).where(eq(schedules.id, scheduleId)).limit(1)
  if (!sch) throw notFound('Schedule')
  if (sch.kind !== 'receivable' || !sch.projectId) throw badRequest('Only receivable schedules linked to a project can create invoices.')
  if (!occurrenceDates({ ...sch, active: true }, date, date).includes(date)) throw badRequest('The schedule does not fall on that date.')
  const [project] = await db.select().from(projects).where(eq(projects.id, sch.projectId)).limit(1)
  if (!project) throw notFound('Project')

  const key = `${sch.id}:${date}`
  const [existing] = await db.select().from(invoices).where(eq(invoices.scheduleKey, key)).limit(1)
  if (existing) return existing

  const [profile] = await db.select({ paymentNote: billingProfile.paymentNote, defaultTaxPct: billingProfile.defaultTaxPct }).from(billingProfile).limit(1)
  const t = sch.template
  const period = periodLabel(sch.frequency, date)
  const base: ItemInput[] = t?.items.length ? t.items : [{ description: sch.title || 'Services', qty: 1, unitPrice: fromMinor(sch.amount ?? 0, sch.currency) }]
  const items = base.map((it, i) => ({ description: i === 0 && period ? `${it.description} (${period})` : it.description, qty: it.qty, unitPrice: it.unitPrice, ref: it.ref }))
  const inv = await insertInvoice(db, {
    id,
    projectId: project.id,
    clientName: sch.party || project.info.client,
    clientEmail: t?.clientEmail || project.info.stakeholders.find((x) => x.contact.includes('@'))?.contact || '',
    issueDate: date,
    dueDate: addDaysStr(date, sch.termDays),
    taxPct: t?.taxPct ?? profile?.defaultTaxPct ?? 11,
    notes: t?.notes || profile?.paymentNote || '',
    period,
    scheduleKey: key,
    currency: sch.currency,
    bankId: sch.bankId,
    items,
  })
  await db
    .insert(scheduleEvents)
    .values({ scheduleId: sch.id, occurrenceDate: date, invoiceId: inv.id, invoiceNo: inv.number, invoiceDeleted: false })
    .onConflictDoUpdate({ target: [scheduleEvents.scheduleId, scheduleEvents.occurrenceDate], set: { invoiceId: inv.id, invoiceNo: inv.number, invoiceDeleted: false } })
  return inv
}

/** Prepare the draft for every receivable whose reminder window has started. Safe to run any number of times. */
export async function draftDueInvoices(db: Db, today: string): Promise<number> {
  const list = await db.select().from(schedules).where(and(eq(schedules.active, true), eq(schedules.kind, 'receivable'), eq(schedules.autoDraft, true)))
  let n = 0
  for (const sch of list) {
    if (!sch.projectId) continue
    for (const date of occurrenceDates(sch, addDaysStr(today, -7), addDaysStr(today, sch.leadDays))) {
      const [ev] = await db.select().from(scheduleEvents).where(and(eq(scheduleEvents.scheduleId, sch.id), eq(scheduleEvents.occurrenceDate, date))).limit(1)
      if (ev?.skipped || ev?.issuedAt || ev?.invoiceDeleted) continue
      const [exists] = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.scheduleKey, `${sch.id}:${date}`)).limit(1)
      if (exists) continue
      await createInvoiceFromSchedule(db, sch.id, date)
      n++
    }
  }
  return n
}
