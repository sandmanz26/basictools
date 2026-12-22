import { and, asc, count, desc, eq, inArray } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { billingProfile, scheduleEvents, schedules } from '../../db/schema.js'
import { convertMinor, minorOf } from '../../lib/amounts.js'
import { audit } from '../../lib/audit.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { listOf, offsetOf } from '../../lib/pagination.js'
import { idParam, okBody } from '../../lib/schemas.js'
import { guard } from '../../plugins/authz.js'
import { purgeEventRefs, purgeFileRefs } from '../file-refs/service.js'
import { invoiceOut } from '../invoices/schemas.js'
import { createInvoiceFromSchedule, hydrate } from '../invoices/service.js'
import { occurrenceDates } from './billing.js'
import { eventListQuery, eventOut, eventPatch, occurrenceInvoiceBody, occurrenceParams, rangeQuery, scheduleCreate, scheduleListQuery, scheduleOut, scheduleUpdate } from './schemas.js'
import { assertBank, assertTemplate, eventDtos, occurrenceAmounts, reconvertSchedule, scheduleDtos } from './service.js'

export const scheduleRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['schedules']
  const billing = guard('pm.invoice')

  const getRow = async (id: string) => {
    const [s] = await db.select().from(schedules).where(eq(schedules.id, id)).limit(1)
    if (!s) throw notFound('Schedule')
    return s
  }
  const one = async (row: typeof schedules.$inferSelect) => {
    const [out] = await scheduleDtos(db, [row])
    if (!out) throw notFound('Schedule')
    return out
  }

  app.get('/schedules', { onRequest: billing, schema: { tags, summary: 'List billing schedules (client invoices and vendor bills)', querystring: scheduleListQuery, response: { 200: listOf(scheduleOut) } } }, async (req) => {
    const { kind, projectId, active, page, pageSize } = req.query
    const where = and(kind ? eq(schedules.kind, kind) : undefined, projectId ? eq(schedules.projectId, projectId) : undefined, active ? eq(schedules.active, active === 'true') : undefined)
    const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(schedules).where(where)
    const rows = await db.select().from(schedules).where(where).orderBy(desc(schedules.createdAt), desc(schedules.id)).limit(pageSize).offset(offsetOf(req.query))
    return { data: await scheduleDtos(db, rows), meta: { page, pageSize, total } }
  })

  app.get('/schedules/:id', { onRequest: billing, schema: { tags, summary: 'Get a schedule', params: idParam, response: { 200: scheduleOut } } }, async (req) => one(await getRow(req.params.id)))

  app.post('/schedules', { onRequest: billing, schema: { tags, summary: 'Create a schedule (amount and template lines are in the currency\'s normal unit)', body: scheduleCreate, response: { 201: scheduleOut } } }, async (req, reply) => {
    const { amount, termDays, ...b } = req.body
    await assertBank(db, b.bankId)
    assertTemplate(b.template, b.currency)
    const amountMinor = amount === null ? null : minorOf(amount, b.currency, 'amount')
    const [profile] = await db.select({ d: billingProfile.defaultTermDays }).from(billingProfile).limit(1)
    const [row] = await db.insert(schedules).values({ ...b, amount: amountMinor, termDays: termDays ?? profile?.d ?? 14 }).returning()
    if (!row) throw new Error('schedule insert failed')
    await audit(db, req, { action: 'schedule.create', entity: 'schedule', entityId: row.id })
    return reply.code(201).send(await one(row))
  })

  app.patch('/schedules/:id', { onRequest: billing, schema: { tags, summary: 'Update a schedule', params: idParam, body: scheduleUpdate, response: { 200: scheduleOut } } }, async (req) => {
    const cur = await getRow(req.params.id)
    const { amount, ...rest } = req.body
    await assertBank(db, rest.bankId)
    const currency = rest.currency ?? cur.currency
    const changed = currency !== cur.currency
    assertTemplate(rest.template ?? cur.template, currency)
    const set: Partial<typeof schedules.$inferInsert> = { ...rest }
    if (amount !== undefined) set.amount = amount === null ? null : minorOf(amount, currency, 'amount')
    const row = await db.transaction(async (tx) => {
      if (changed) {
        await reconvertSchedule(tx, cur.id, cur.currency, currency)
        if (amount === undefined && cur.amount !== null) set.amount = convertMinor(cur.amount, cur.currency, currency)
      }
      const [r] = Object.keys(set).length ? await tx.update(schedules).set(set).where(eq(schedules.id, cur.id)).returning() : [cur]
      return r ?? cur
    })
    await audit(db, req, { action: 'schedule.update', entity: 'schedule', entityId: cur.id })
    return one(row)
  })

  app.delete('/schedules/:id', { onRequest: billing, schema: { tags, summary: 'Delete a schedule and its progress (invoices already created stay)', params: idParam, response: { 200: okBody } } }, async (req) => {
    const cur = await getRow(req.params.id)
    await db.transaction(async (tx) => {
      await tx.delete(schedules).where(eq(schedules.id, cur.id))
      await purgeFileRefs(tx, 'schedule', [cur.id])
      await purgeEventRefs(tx, cur.id)
    })
    await audit(db, req, { action: 'schedule.delete', entity: 'schedule', entityId: cur.id })
    return { ok: true as const }
  })

  app.get('/schedule-events', { onRequest: billing, schema: { tags, summary: 'Progress of every occurrence of every schedule', querystring: eventListQuery, response: { 200: listOf(eventOut) } } }, async (req) => {
    const { page, pageSize } = req.query
    const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(scheduleEvents)
    const rows = await db.select().from(scheduleEvents).orderBy(asc(scheduleEvents.scheduleId), asc(scheduleEvents.occurrenceDate)).limit(pageSize).offset(offsetOf(req.query))
    const ids = [...new Set(rows.map((r) => r.scheduleId))]
    const cur = new Map((ids.length ? await db.select({ id: schedules.id, c: schedules.currency }).from(schedules).where(inArray(schedules.id, ids)) : []).map((s) => [s.id, s.c]))
    const data: z.infer<typeof eventOut>[] = []
    for (const c of new Set(cur.values())) data.push(...(await eventDtos(db, c, rows.filter((r) => cur.get(r.scheduleId) === c))))
    return { data, meta: { page, pageSize, total } }
  })

  const occurrenceOut = z.object({
    date: z.string(),
    event: eventOut.nullable(),
    /** What to collect / pay on this date: the invoice's balance due when one exists, else the schedule's amount. */
    amount: z.number().nullable(),
    currency: z.enum(['IDR', 'USD', 'JPY']),
  })
  app.get('/schedules/:id/occurrences', { onRequest: billing, schema: { tags, summary: 'Dates the schedule falls on in a range, with their progress and amount to collect', params: idParam, querystring: rangeQuery, response: { 200: z.object({ data: z.array(occurrenceOut) }) } } }, async (req) => {
    const s = await getRow(req.params.id)
    if (req.query.to < req.query.from) throw badRequest('"to" must not be before "from".')
    const events = await db.select().from(scheduleEvents).where(eq(scheduleEvents.scheduleId, s.id))
    const dtos = await eventDtos(db, s.currency, events)
    const byDate = new Map(dtos.map((e) => [e.occurrenceDate, e]))
    const amounts = await occurrenceAmounts(db, s, events)
    const expected = (await one(s)).amount
    return { data: occurrenceDates(s, req.query.from, req.query.to).map((date) => ({ date, event: byDate.get(date) ?? null, amount: amounts.has(date) ? (amounts.get(date) ?? null) : expected, currency: s.currency })) }
  })

  app.put('/schedules/:id/occurrences/:date', { onRequest: billing, schema: { tags, summary: 'Record progress of one occurrence (released, paid, skipped, paidAmount, withheld, paidNote)', params: occurrenceParams, body: eventPatch, response: { 200: eventOut } } }, async (req) => {
    const s = await getRow(req.params.id)
    const { paidAmount, withheld, ...rest } = req.body
    const set: Partial<typeof scheduleEvents.$inferInsert> = { ...rest }
    if (paidAmount !== undefined) set.paidAmount = paidAmount === null ? null : minorOf(paidAmount, s.currency, 'paidAmount')
    if (withheld !== undefined) set.withheld = withheld === null ? null : minorOf(withheld, s.currency, 'withheld')
    const [row] = await db
      .insert(scheduleEvents)
      .values({ scheduleId: s.id, occurrenceDate: req.params.date, ...set })
      .onConflictDoUpdate({ target: [scheduleEvents.scheduleId, scheduleEvents.occurrenceDate], set })
      .returning()
    if (!row) throw new Error('event upsert failed')
    await audit(db, req, { action: 'schedule.event', entity: 'schedule', entityId: s.id, meta: { date: req.params.date, ...req.body } })
    const [out] = await eventDtos(db, s.currency, [row])
    if (!out) throw new Error('event dto failed')
    return out
  })

  app.delete('/schedules/:id/occurrences/:date', { onRequest: billing, schema: { tags, summary: 'Reset the progress of one occurrence (also removes its document links)', params: occurrenceParams, response: { 200: okBody } } }, async (req) => {
    await getRow(req.params.id)
    await db.transaction(async (tx) => {
      await tx.delete(scheduleEvents).where(and(eq(scheduleEvents.scheduleId, req.params.id), eq(scheduleEvents.occurrenceDate, req.params.date)))
      await purgeEventRefs(tx, req.params.id, req.params.date)
    })
    return { ok: true as const }
  })

  app.post('/schedules/:id/occurrences/:date/invoice', { onRequest: billing, schema: { tags, summary: 'Create (or return) the draft invoice for one occurrence of a receivable schedule', params: occurrenceParams, body: occurrenceInvoiceBody, response: { 200: invoiceOut } } }, async (req) => {
    const inv = await createInvoiceFromSchedule(db, req.params.id, req.params.date, req.body?.id)
    await audit(db, req, { action: 'invoice.create_from_schedule', entity: 'invoice', entityId: inv.id, meta: { scheduleId: req.params.id, date: req.params.date } })
    const [out] = await hydrate(db, [inv])
    if (!out) throw notFound('Invoice')
    return out
  })
}
