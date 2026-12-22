import { and, count, eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { fileRefs } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { forbidden, notFound } from '../../lib/errors.js'
import { listOf } from '../../lib/pagination.js'
import { idParam, okBody } from '../../lib/schemas.js'
import { auth, guard, guardAny } from '../../plugins/authz.js'
import { fileRefCreate, fileRefListQuery, fileRefOut, fileRefUpdate, type OwnerType } from './schemas.js'
import { assertOwner, fileRefById, writePermission } from './service.js'

export const fileRefRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['file-refs']
  const need = (req: Parameters<typeof auth>[0], type: OwnerType) => {
    if (!auth(req).can(writePermission(type))) throw forbidden()
  }
  const get = async (id: string) => {
    const f = await fileRefById(db, id)
    if (!f) throw notFound('File link')
    return f
  }

  app.get('/file-refs', { onRequest: guard('module.pm'), schema: { tags, summary: 'List the document links of one owner (module.pm)', querystring: fileRefListQuery, response: { 200: listOf(fileRefOut) } } }, async (req) => {
    const ownerId = await assertOwner(db, req.query.ownerType, req.query.ownerId)
    const where = and(eq(fileRefs.ownerType, req.query.ownerType), eq(fileRefs.ownerId, ownerId))
    const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(fileRefs).where(where)
    const rows = await db.select({ id: fileRefs.id }).from(fileRefs).where(where).orderBy(fileRefs.createdAt, fileRefs.id)
    const data = await Promise.all(rows.map((r) => get(r.id)))
    return { data, meta: { page: 1, pageSize: total, total } }
  })

  app.post('/file-refs', { onRequest: guardAny('pm.edit', 'pm.invoice'), schema: { tags, summary: 'Link a document (SharePoint or any http(s) URL) to a project (pm.edit), invoice, schedule or schedule event (pm.invoice). Only the link is stored', body: fileRefCreate, response: { 201: fileRefOut } } }, async (req, reply) => {
    const b = req.body
    need(req, b.ownerType)
    const ownerId = await assertOwner(db, b.ownerType, b.ownerId)
    const [row] = await db.insert(fileRefs).values({ id: b.id, ownerType: b.ownerType, ownerId, name: b.name, url: b.url, category: b.category, size: b.size, source: b.source, addedBy: auth(req).user.id }).returning({ id: fileRefs.id })
    if (!row) throw new Error('file ref insert failed')
    await audit(db, req, { action: 'file_ref.create', entity: 'file_ref', entityId: row.id, meta: { ownerType: b.ownerType, ownerId, name: b.name } })
    return reply.code(201).send(await get(row.id))
  })

  app.patch('/file-refs/:id', { onRequest: guardAny('pm.edit', 'pm.invoice'), schema: { tags, summary: 'Edit a document link (same permission as adding it)', params: idParam, body: fileRefUpdate, response: { 200: fileRefOut } } }, async (req) => {
    const cur = await get(req.params.id)
    need(req, cur.ownerType)
    if (Object.keys(req.body).length) await db.update(fileRefs).set(req.body).where(eq(fileRefs.id, cur.id))
    await audit(db, req, { action: 'file_ref.update', entity: 'file_ref', entityId: cur.id })
    return get(cur.id)
  })

  app.delete('/file-refs/:id', { onRequest: guardAny('pm.edit', 'pm.invoice'), schema: { tags, summary: 'Remove a document link (the document itself is untouched)', params: idParam, response: { 200: okBody } } }, async (req) => {
    const cur = await get(req.params.id)
    need(req, cur.ownerType)
    await db.delete(fileRefs).where(eq(fileRefs.id, cur.id))
    await audit(db, req, { action: 'file_ref.delete', entity: 'file_ref', entityId: cur.id, meta: { ownerType: cur.ownerType, ownerId: cur.ownerId, name: cur.name } })
    return { ok: true as const }
  })
}
