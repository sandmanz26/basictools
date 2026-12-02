import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { emailAttachments } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { decodeBase64, validateAttachment } from '../../lib/attachment-files.js'
import { conflict, forbidden, notFound } from '../../lib/errors.js'
import { idParam, okBody } from '../../lib/schemas.js'
import { auth, authenticate, guard } from '../../plugins/authz.js'
import { isReferenced, purgeOrphans } from './service.js'

const attachmentOut = z.object({ id: z.uuid(), name: z.string(), size: z.number(), type: z.string() })
const uploadBody = z.object({
  name: z.string().trim().min(1).max(1000),
  contentType: z.string().max(200).default('application/octet-stream'),
  /** Raw file bytes, base64 encoded. At most 3 MB decoded. */
  base64: z.string().min(1),
})

/** Request body ceiling for the upload: 3 MB as base64 (4 MB) plus JSON, under Vercel's 4.5 MB limit. */
const UPLOAD_BODY_LIMIT = 4_400_000

const asciiName = (n: string) => n.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_')

export const emailAttachmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['email attachments']
  const send = guard('mkt.send')

  const getMeta = async (id: string) => {
    const [r] = await db
      .select({ id: emailAttachments.id, name: emailAttachments.name, size: emailAttachments.size, type: emailAttachments.contentType, createdBy: emailAttachments.createdBy })
      .from(emailAttachments)
      .where(eq(emailAttachments.id, id))
      .limit(1)
    if (!r) throw notFound('Attachment')
    return r
  }
  /** The uploader and anyone allowed to send mail may look at a file. */
  const assertAccess = (req: Parameters<typeof auth>[0], createdBy: string | null) => {
    const a = auth(req)
    if (createdBy !== a.user.id && !a.can('mkt.send')) throw forbidden()
  }

  app.post(
    '/email-attachments',
    {
      onRequest: send,
      bodyLimit: UPLOAD_BODY_LIMIT,
      config: { rateLimit: { max: 60, timeWindow: 60_000 } },
      schema: { tags, summary: 'Upload a file to attach to emails (JSON with base64; max 3 MB decoded, stored in Postgres)', body: uploadBody, response: { 201: attachmentOut } },
    },
    async (req, reply) => {
      const data = decodeBase64(req.body.base64)
      const { name, contentType } = validateAttachment({ name: req.body.name, contentType: req.body.contentType, data })
      const [row] = await db
        .insert(emailAttachments)
        .values({ name, contentType, size: data.length, data, sha256: createHash('sha256').update(data).digest('hex'), createdBy: auth(req).user.id })
        .returning({ id: emailAttachments.id, name: emailAttachments.name, size: emailAttachments.size, type: emailAttachments.contentType })
      if (!row) throw new Error('attachment insert failed')
      await audit(db, req, { action: 'email_attachment.upload', entity: 'email_attachment', entityId: row.id, meta: { name, size: row.size } })
      // Housekeeping: uploads nobody attached to a broadcast within a week. Best effort, never blocks the upload.
      void purgeOrphans(db).catch((err) => req.log.warn({ err }, 'attachment purge failed'))
      return reply.code(201).send(row)
    },
  )

  app.get('/email-attachments/:id', { onRequest: authenticate, schema: { tags, summary: 'Attachment metadata (uploader or mkt.send)', params: idParam, response: { 200: attachmentOut } } }, async (req) => {
    const m = await getMeta(req.params.id)
    assertAccess(req, m.createdBy)
    return { id: m.id, name: m.name, size: m.size, type: m.type }
  })

  app.get('/email-attachments/:id/content', { onRequest: authenticate, schema: { tags, summary: 'Download the file (uploader or mkt.send)', params: idParam } }, async (req, reply) => {
    const m = await getMeta(req.params.id)
    assertAccess(req, m.createdBy)
    const [row] = await db.select({ data: emailAttachments.data }).from(emailAttachments).where(eq(emailAttachments.id, m.id)).limit(1)
    if (!row) throw notFound('Attachment')
    return reply
      .header('content-type', m.type)
      .header('content-length', row.data.length)
      .header('content-disposition', `attachment; filename="${asciiName(m.name)}"; filename*=UTF-8''${encodeURIComponent(m.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`)
      .header('x-content-type-options', 'nosniff')
      .send(row.data)
  })

  app.delete('/email-attachments/:id', { onRequest: send, schema: { tags, summary: 'Delete an uploaded file (not while a broadcast uses it)', params: idParam, response: { 200: okBody } } }, async (req) => {
    const m = await getMeta(req.params.id)
    if (await isReferenced(db, m.id)) throw conflict('A broadcast still uses this file. Remove it from the broadcast first.', 'IN_USE')
    await db.delete(emailAttachments).where(eq(emailAttachments.id, m.id))
    await audit(db, req, { action: 'email_attachment.delete', entity: 'email_attachment', entityId: m.id, meta: { name: m.name } })
    return { ok: true as const }
  })
}
