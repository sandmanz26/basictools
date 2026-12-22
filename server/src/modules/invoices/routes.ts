import { and, count, desc, eq, ilike, or, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { bankAccounts, billingProfile, invoicePayments, invoices, projects, scheduleEvents, schedules } from '../../db/schema.js'
import { minorOf } from '../../lib/amounts.js'
import { audit } from '../../lib/audit.js'
import { todayStr } from '../../lib/dates.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { likePattern, offsetOf } from '../../lib/pagination.js'
import { idParam, okBody } from '../../lib/schemas.js'
import { auth, guard } from '../../plugins/authz.js'
import { purgeFileRefs } from '../file-refs/service.js'
import { billingProfileIn, billingProfileSchema, draftDueBody, draftDueOut, invoiceCreate, invoiceListOut, invoiceListQuery, invoiceOut, invoiceUpdate, paymentCreate, paymentParams, statusBody } from './schemas.js'
import { parseLogo } from './logo.js'
import { draftDueInvoices, hydrate, insertInvoice, reconvertItems, replaceItems, setInvoiceStatus, settleInvoice, summarize, syncScheduleEvent } from './service.js'

export const invoiceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['invoices']
  const billing = guard('pm.invoice')

  const getRow = async (id: string) => {
    const [r] = await db.select().from(invoices).where(eq(invoices.id, id)).limit(1)
    if (!r) throw notFound('Invoice')
    return r
  }
  const full = async (id: string) => {
    const [out] = await hydrate(db, [await getRow(id)])
    if (!out) throw notFound('Invoice')
    return out
  }

  const assertBank = async (bankId: string | null | undefined) => {
    if (!bankId) return
    const [b] = await db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.id, bankId)).limit(1)
    if (!b) throw badRequest('That bank account does not exist.')
  }
  const defaultTax = async () => (await db.select({ t: billingProfile.defaultTaxPct }).from(billingProfile).limit(1))[0]?.t ?? 11

  app.get('/invoices', { onRequest: billing, schema: { tags, summary: 'List invoices (status=overdue means sent and past due; summary=true adds per-currency totals)', querystring: invoiceListQuery, response: { 200: invoiceListOut } } }, async (req) => {
    const { projectId, status, currency, q, page, pageSize } = req.query
    const today = todayStr()
    const statusCond =
      status === 'overdue' ? and(eq(invoices.status, 'sent'), sql`${invoices.dueDate} < ${today}`)
      : status === 'sent' ? and(eq(invoices.status, 'sent'), sql`${invoices.dueDate} >= ${today}`)
      : status ? eq(invoices.status, status) : undefined
    const where = and(
      projectId ? eq(invoices.projectId, projectId) : undefined,
      currency ? eq(invoices.currency, currency) : undefined,
      statusCond,
      q ? or(ilike(invoices.number, likePattern(q)), ilike(invoices.clientName, likePattern(q))) : undefined,
    )
    const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(invoices).where(where)
    const rows = await db.select().from(invoices).where(where).orderBy(desc(invoices.issueDate), desc(invoices.number)).limit(pageSize).offset(offsetOf(req.query))
    const summary = req.query.summary === 'true' ? summarize(await hydrate(db, await db.select().from(invoices).where(where), today)) : undefined
    return { data: await hydrate(db, rows, today), meta: { page, pageSize, total }, ...(summary ? { summary } : {}) }
  })

  app.get('/invoices/:id', { onRequest: billing, schema: { tags, summary: 'Get an invoice', params: idParam, response: { 200: invoiceOut } } }, async (req) => full(req.params.id))

  app.post('/invoices', { onRequest: billing, schema: { tags, summary: 'Create a draft invoice', body: invoiceCreate, response: { 201: invoiceOut } } }, async (req, reply) => {
    const [p] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, req.body.projectId)).limit(1)
    if (!p) throw notFound('Project')
    await assertBank(req.body.bankId)
    if (req.body.id) {
      const [taken] = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.id, req.body.id)).limit(1)
      if (taken) throw conflict('This invoice already exists.', 'DUPLICATE_ID')
    }
    if (req.body.scheduleKey) {
      const [s] = await db.select({ id: schedules.id }).from(schedules).where(eq(schedules.id, req.body.scheduleKey.slice(0, 36))).limit(1)
      if (!s) throw notFound('Schedule')
    }
    const row = await insertInvoice(db, { ...req.body, taxPct: req.body.taxPct ?? (await defaultTax()) })
    await syncScheduleEvent(db, row)
    await audit(db, req, { action: 'invoice.create', entity: 'invoice', entityId: row.id, meta: { number: row.number } })
    return reply.code(201).send(await full(row.id))
  })

  app.patch('/invoices/:id', { onRequest: billing, schema: { tags, summary: 'Edit an invoice and optionally replace its lines', params: idParam, body: invoiceUpdate, response: { 200: invoiceOut } } }, async (req) => {
    const cur = await getRow(req.params.id)
    const { items, ...fields } = req.body
    await assertBank(fields.bankId)
    const currency = fields.currency ?? cur.currency
    const changed = currency !== cur.currency
    if (fields.number && fields.number !== cur.number) {
      const [taken] = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.number, fields.number)).limit(1)
      if (taken) throw conflict(`Invoice number ${fields.number} is already used.`, 'DUPLICATE_NUMBER')
    }
    await db.transaction(async (tx) => {
      if (changed) {
        const [hasPay] = await tx.select({ id: invoicePayments.id }).from(invoicePayments).where(eq(invoicePayments.invoiceId, cur.id)).limit(1)
        if (hasPay) throw conflict('The currency of an invoice that has payments cannot change. Remove the payments first.', 'CURRENCY_LOCKED')
        // Lines keep their face value; new lines (if any) replace them below.
        if (!items) await reconvertItems(tx, cur.id, cur.currency, currency)
      }
      const [row] = Object.keys(fields).length ? await tx.update(invoices).set(fields).where(eq(invoices.id, cur.id)).returning() : [cur]
      if (items) await replaceItems(tx, cur.id, items, currency)
      // A renamed number must follow into the billing reminder.
      if (row) await syncScheduleEvent(tx, row)
    })
    await audit(db, req, { action: 'invoice.update', entity: 'invoice', entityId: cur.id })
    return full(cur.id)
  })

  app.post('/invoices/:id/status', { onRequest: billing, schema: { tags, summary: 'Mark an invoice draft, sent or paid; keeps the billing reminder in step', params: idParam, body: statusBody, response: { 200: invoiceOut } } }, async (req) => {
    const cur = await getRow(req.params.id)
    await setInvoiceStatus(db, cur, req.body.status, req.body.sentAt)
    await audit(db, req, { action: `invoice.${req.body.status}`, entity: 'invoice', entityId: cur.id, meta: { number: cur.number, from: cur.status } })
    return full(cur.id)
  })

  app.delete('/invoices/:id', { onRequest: billing, schema: { tags, summary: 'Delete an invoice. Its recurring occurrence will not be drafted again', params: idParam, response: { 200: okBody } } }, async (req) => {
    const cur = await getRow(req.params.id)
    await db.transaction(async (tx) => {
      // "Deleted on purpose": the auto-drafter must not recreate it.
      await tx.update(scheduleEvents).set({ invoiceDeleted: true }).where(eq(scheduleEvents.invoiceId, cur.id))
      await tx.delete(invoices).where(eq(invoices.id, cur.id))
      await purgeFileRefs(tx, 'invoice', [cur.id])
    })
    await audit(db, req, { action: 'invoice.delete', entity: 'invoice', entityId: cur.id, meta: { number: cur.number } })
    return { ok: true as const }
  })

  // ---------- payments (partial, late, short because the client withheld tax) ----------
  app.post('/invoices/:id/payments', { onRequest: billing, schema: { tags, summary: 'Record money received. Closes the invoice (paid) once payments plus withheld tax cover the total; 409 on a draft. Returns the invoice', params: idParam, body: paymentCreate, response: { 201: invoiceOut } } }, async (req, reply) => {
    const b = req.body
    const id = await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, req.params.id)).for('update').limit(1)
      if (!inv) throw notFound('Invoice')
      if (inv.status === 'draft') throw conflict('Send the invoice before recording payments.', 'BAD_STATE')
      const amount = minorOf(b.amount, inv.currency, 'amount')
      const withheld = minorOf(b.withheld, inv.currency, 'withheld')
      await tx.insert(invoicePayments).values({ id: b.id, invoiceId: inv.id, paidOn: b.date, amount, withheld, note: b.note, createdBy: auth(req).user.id })
      await settleInvoice(tx, inv.id)
      return inv.id
    })
    await audit(db, req, { action: 'invoice.payment_add', entity: 'invoice', entityId: id, meta: { date: b.date, amount: b.amount, withheld: b.withheld } })
    return reply.code(201).send(await full(id))
  })

  app.delete('/invoices/:id/payments/:paymentId', { onRequest: billing, schema: { tags, summary: 'Remove a payment. A paid invoice that is no longer covered goes back to sent and its billing reminder reopens. Returns the invoice', params: paymentParams, response: { 200: invoiceOut } } }, async (req) => {
    await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, req.params.id)).for('update').limit(1)
      if (!inv) throw notFound('Invoice')
      const gone = await tx.delete(invoicePayments).where(and(eq(invoicePayments.id, req.params.paymentId), eq(invoicePayments.invoiceId, inv.id))).returning({ id: invoicePayments.id })
      if (!gone.length) throw notFound('Payment')
      await settleInvoice(tx, inv.id)
    })
    await audit(db, req, { action: 'invoice.payment_remove', entity: 'invoice', entityId: req.params.id, meta: { paymentId: req.params.paymentId } })
    return full(req.params.id)
  })

  app.post('/invoices/draft-due', { onRequest: billing, schema: { tags, summary: 'Prepare drafts for every recurring invoice whose reminder window has started (idempotent)', body: draftDueBody, response: { 200: draftDueOut } } }, async (req) => {
    const drafted = await draftDueInvoices(db, req.body.today ?? todayStr())
    if (drafted) await audit(db, req, { action: 'invoice.draft_due', entity: 'invoice', meta: { drafted } })
    return { drafted }
  })

  // ---------- company details printed on the invoice ----------
  const profile = async () => {
    await db.insert(billingProfile).values({ id: 1 }).onConflictDoNothing()
    const [p] = await db.select().from(billingProfile).limit(1)
    if (!p) throw notFound('Billing profile')
    const banks = await db.select().from(bankAccounts).orderBy(bankAccounts.createdAt, bankAccounts.id)
    return { ...p, logo: p.logoData, banks }
  }
  app.get('/billing-profile', { onRequest: billing, schema: { tags, summary: 'Company details and invoice template defaults (logo as data URL, banks embedded read-only)', response: { 200: billingProfileSchema } } }, async () => profile())
  app.put('/billing-profile', { onRequest: billing, schema: { tags, summary: 'Update company details and invoice template. logo: png/jpeg/webp data URL up to 300 KB (checked by its bytes) or "" to remove', body: billingProfileIn, response: { 200: billingProfileSchema } } }, async (req) => {
    await profile()
    const { logo, ...rest } = req.body
    const set = { ...rest, ...(logo !== undefined ? { logoData: parseLogo(logo) } : {}) }
    if (Object.keys(set).length) await db.update(billingProfile).set(set).where(eq(billingProfile.id, 1))
    await audit(db, req, { action: 'billing_profile.update', entity: 'billing_profile', entityId: '1', meta: { fields: Object.keys(req.body).filter((k) => k !== 'logo'), logo: logo === undefined ? undefined : logo === '' ? 'removed' : 'set' } })
    return profile()
  })
}
