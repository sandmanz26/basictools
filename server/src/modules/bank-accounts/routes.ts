import { count, eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { bankAccounts, invoices, schedules } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { AppError, notFound } from '../../lib/errors.js'
import { listOf, offsetOf, pageQuery } from '../../lib/pagination.js'
import { idParam } from '../../lib/schemas.js'
import { guard } from '../../plugins/authz.js'
import { bankCreate, bankDeleteOut, bankDeleteQuery, bankOut, bankUpdate } from './schemas.js'

export const bankAccountRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['bank-accounts']

  const getRow = async (id: string) => {
    const [b] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, id)).limit(1)
    if (!b) throw notFound('Bank account')
    return b
  }

  app.get('/bank-accounts', { onRequest: guard('module.pm'), schema: { tags, summary: 'List our bank accounts (module.pm)', querystring: pageQuery, response: { 200: listOf(bankOut) } } }, async (req) => {
    const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(bankAccounts)
    const data = await db.select().from(bankAccounts).orderBy(bankAccounts.createdAt, bankAccounts.id).limit(req.query.pageSize).offset(offsetOf(req.query))
    return { data, meta: { page: req.query.page, pageSize: req.query.pageSize, total } }
  })

  app.get('/bank-accounts/:id', { onRequest: guard('module.pm'), schema: { tags, summary: 'Get a bank account (module.pm)', params: idParam, response: { 200: bankOut } } }, async (req) => getRow(req.params.id))

  app.post('/bank-accounts', { onRequest: guard('pm.invoice'), schema: { tags, summary: 'Add a bank account (pm.invoice)', body: bankCreate, response: { 201: bankOut } } }, async (req, reply) => {
    const [row] = await db.insert(bankAccounts).values(req.body).returning()
    if (!row) throw new Error('bank account insert failed')
    await audit(db, req, { action: 'bank_account.create', entity: 'bank_account', entityId: row.id, meta: { bank: row.bank } })
    return reply.code(201).send(row)
  })

  app.patch('/bank-accounts/:id', { onRequest: guard('pm.invoice'), schema: { tags, summary: 'Edit a bank account (pm.invoice)', params: idParam, body: bankUpdate, response: { 200: bankOut } } }, async (req) => {
    const cur = await getRow(req.params.id)
    const [row] = Object.keys(req.body).length ? await db.update(bankAccounts).set(req.body).where(eq(bankAccounts.id, cur.id)).returning() : [cur]
    await audit(db, req, { action: 'bank_account.update', entity: 'bank_account', entityId: cur.id })
    return row ?? cur
  })

  app.delete('/bank-accounts/:id', { onRequest: guard('pm.invoice'), schema: { tags, summary: 'Delete a bank account (pm.invoice). 409 BANK_IN_USE while invoices or schedules point at it; ?force=true detaches them (their bankId becomes null) and says how many', params: idParam, querystring: bankDeleteQuery, response: { 200: bankDeleteOut } } }, async (req) => {
    const cur = await getRow(req.params.id)
    const [[inv], [sch]] = await Promise.all([
      db.select({ n: count() }).from(invoices).where(eq(invoices.bankId, cur.id)),
      db.select({ n: count() }).from(schedules).where(eq(schedules.bankId, cur.id)),
    ])
    const detached = { invoices: inv?.n ?? 0, schedules: sch?.n ?? 0 }
    if ((detached.invoices || detached.schedules) && req.query.force !== 'true') {
      throw new AppError(409, 'BANK_IN_USE', `This account is used by ${detached.invoices} invoice(s) and ${detached.schedules} schedule(s). Pass ?force=true to detach them.`, detached)
    }
    // The FKs are ON DELETE SET NULL: nothing breaks, those documents just lose their bank line.
    await db.delete(bankAccounts).where(eq(bankAccounts.id, cur.id))
    await audit(db, req, { action: 'bank_account.delete', entity: 'bank_account', entityId: cur.id, meta: { bank: cur.bank, ...detached } })
    return { ok: true as const, detached }
  })
}
