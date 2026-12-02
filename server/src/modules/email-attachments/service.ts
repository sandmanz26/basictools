import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import type { Db, DbOrTx } from '../../db/client.js'
import { broadcasts, emailAttachments } from '../../db/schema.js'
import { badRequest } from '../../lib/errors.js'
import { fmtMb } from '../../lib/format.js'
import { MAX_ATTACH_BYTES, SHAREPOINT_HINT, tooLarge } from '../../lib/attachment-files.js'
import type { MailAttachment } from '../../mail/provider.js'

export interface AttachmentMeta {
  id: string
  name: string
  size: number
  type: string
}

export class MissingAttachmentError extends Error {
  constructor(public readonly attachmentName: string) {
    super(`Attachment "${attachmentName}" is no longer stored.`)
    this.name = 'MissingAttachmentError'
  }
}

/** How the jsonb column on broadcasts is shaped: { path: <email_attachments.id>, name, size, type }. */
export type StoredAttachment = { path: string; name: string; size: number; type: string }
export const toMeta = (a: StoredAttachment): AttachmentMeta => ({ id: a.path, name: a.name, size: a.size, type: a.type })

/** Look up the files a client wants to attach. Unknown ids -> 400. The total may not exceed 3 MB -> 413. */
export async function resolveAttachments(db: DbOrTx, ids: string[]): Promise<StoredAttachment[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return []
  const rows = await db
    .select({ id: emailAttachments.id, name: emailAttachments.name, size: emailAttachments.size, type: emailAttachments.contentType })
    .from(emailAttachments)
    .where(inArray(emailAttachments.id, unique))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const missing = unique.filter((id) => !byId.has(id))
  if (missing.length) throw badRequest(`Attachment ${missing[0]} does not exist. Upload the file first.`, { missing })
  const out = unique.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({ path: r.id, name: r.name, size: r.size, type: r.type }))
  const total = out.reduce((s, a) => s + a.size, 0)
  if (total > MAX_ATTACH_BYTES) throw tooLarge(`Attachments total ${fmtMb(total)}, over the ${fmtMb(MAX_ATTACH_BYTES)} limit per email. ${SHAREPOINT_HINT}`)
  return out
}

/** Load the bytes for a set of attachments, in order. Throws MissingAttachmentError naming the first one that is gone. */
export async function loadMailAttachments(db: DbOrTx, items: { path: string; name: string }[]): Promise<MailAttachment[]> {
  if (items.length === 0) return []
  const rows = await db
    .select({ id: emailAttachments.id, name: emailAttachments.name, type: emailAttachments.contentType, data: emailAttachments.data })
    .from(emailAttachments)
    .where(inArray(emailAttachments.id, items.map((i) => i.path)))
  const byId = new Map(rows.map((r) => [r.id, r]))
  return items.map((i) => {
    const r = byId.get(i.path)
    if (!r) throw new MissingAttachmentError(i.name)
    return { name: r.name, contentType: r.type, content: r.data }
  })
}

const referencedByBroadcast = sql`exists (select 1 from ${broadcasts} b where b.attachments @> jsonb_build_array(jsonb_build_object('path', ${emailAttachments.id}::text)))`

export const isReferenced = async (db: DbOrTx, id: string): Promise<boolean> => {
  const [r] = await db.select({ id: emailAttachments.id }).from(emailAttachments).where(and(eq(emailAttachments.id, id), referencedByBroadcast)).limit(1)
  return !!r
}

/** Delete these attachments unless some broadcast still references them. */
export async function deleteUnreferenced(db: DbOrTx, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0
  const gone = await db
    .delete(emailAttachments)
    .where(and(inArray(emailAttachments.id, ids), sql`not ${referencedByBroadcast}`))
    .returning({ id: emailAttachments.id })
  return gone.length
}

/** Uploads that never made it onto a broadcast are removed after a week. */
export async function purgeOrphans(db: Db, olderThanDays = 7): Promise<number> {
  const before = new Date(Date.now() - olderThanDays * 86_400_000).toISOString()
  const gone = await db
    .delete(emailAttachments)
    .where(and(lt(emailAttachments.createdAt, before), sql`not ${referencedByBroadcast}`))
    .returning({ id: emailAttachments.id })
  return gone.length
}
