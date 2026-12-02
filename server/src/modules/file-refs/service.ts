import { and, eq, inArray, like } from 'drizzle-orm'
import type { DbOrTx } from '../../db/client.js'
import { fileRefs, invoices, projects, schedules, users } from '../../db/schema.js'
import { badRequest, notFound } from '../../lib/errors.js'
import type { Permission } from '../../domain/permissions.js'
import type { OwnerType } from './schemas.js'

type FileRefRow = typeof fileRefs.$inferSelect
export type FileRefDto = {
  id: string
  ownerType: OwnerType
  ownerId: string
  name: string
  url: string
  category: 'nda' | 'agreement' | 'sow' | 'invoice' | 'tax' | 'other'
  size: number | null
  source: 'sharepoint' | 'link'
  addedAt: string
  addedBy: string
  addedById: string | null
}

/** Write permission by owner: project links need pm.edit, billing documents need pm.invoice. */
export const writePermission = (t: OwnerType): Permission => (t === 'project' ? 'pm.edit' : 'pm.invoice')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
export const eventKey = (scheduleId: string, date: string) => `${scheduleId}:${date}`

/** Validate the owner id format and that the owner exists. Returns the normalised id (uuids lower-cased). */
export async function assertOwner(db: DbOrTx, type: OwnerType, rawId: string): Promise<string> {
  let id = rawId.trim()
  let rowId: string // the id of the row that must exist (the schedule for an event)
  if (type === 'schedule_event') {
    const at = id.lastIndexOf(':')
    const sid = id.slice(0, at)
    const date = id.slice(at + 1)
    if (at < 0 || !UUID.test(sid) || !DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw badRequest('ownerId for a schedule event must look like "<scheduleId>:<yyyy-mm-dd>".')
    rowId = sid.toLowerCase()
    id = eventKey(rowId, date)
  } else {
    if (!UUID.test(id)) throw badRequest('ownerId must be a uuid.')
    id = id.toLowerCase()
    rowId = id
  }
  const table = type === 'project' ? projects : type === 'invoice' ? invoices : schedules
  const [hit] = await db.select({ id: table.id }).from(table).where(eq(table.id, rowId)).limit(1)
  if (!hit) throw notFound(type === 'project' ? 'Project' : type === 'invoice' ? 'Invoice' : 'Schedule')
  return id
}

const dto = (r: FileRefRow, addedBy: string | null): FileRefDto => ({
  id: r.id,
  ownerType: r.ownerType,
  ownerId: r.ownerId,
  name: r.name,
  url: r.url,
  category: r.category as FileRefDto['category'],
  size: r.size ?? null,
  source: r.source as FileRefDto['source'],
  addedAt: r.createdAt,
  addedBy: addedBy ?? '',
  addedById: r.addedBy ?? null,
})

/** Link rows of one owner type for several owners at once, keyed by owner id, oldest first. */
export async function attachmentsOf(db: DbOrTx, ownerType: OwnerType, ownerIds: string[]): Promise<Map<string, FileRefDto[]>> {
  const out = new Map<string, FileRefDto[]>()
  if (!ownerIds.length) return out
  const rows = await db
    .select({ r: fileRefs, by: users.name })
    .from(fileRefs)
    .leftJoin(users, eq(users.id, fileRefs.addedBy))
    .where(and(eq(fileRefs.ownerType, ownerType), inArray(fileRefs.ownerId, ownerIds)))
    .orderBy(fileRefs.createdAt, fileRefs.id)
  for (const { r, by } of rows) {
    const list = out.get(r.ownerId) ?? []
    list.push(dto(r, by))
    out.set(r.ownerId, list)
  }
  return out
}

export async function fileRefById(db: DbOrTx, id: string): Promise<FileRefDto | null> {
  const [row] = await db.select({ r: fileRefs, by: users.name }).from(fileRefs).leftJoin(users, eq(users.id, fileRefs.addedBy)).where(eq(fileRefs.id, id)).limit(1)
  return row ? dto(row.r, row.by) : null
}

/** Owners have no FK to file_refs (the owner is polymorphic), so deleting an owner must delete its links. */
export async function purgeFileRefs(tx: DbOrTx, ownerType: OwnerType, ownerIds: string[]): Promise<void> {
  if (ownerIds.length) await tx.delete(fileRefs).where(and(eq(fileRefs.ownerType, ownerType), inArray(fileRefs.ownerId, ownerIds)))
}
export async function purgeEventRefs(tx: DbOrTx, scheduleId: string, date?: string): Promise<void> {
  await tx.delete(fileRefs).where(and(eq(fileRefs.ownerType, 'schedule_event'), date ? eq(fileRefs.ownerId, eventKey(scheduleId, date)) : like(fileRefs.ownerId, `${scheduleId}:%`)))
}
/** Everything that hangs off a project: its own links, its invoices' and its schedules' (with their events'). Call before deleting the project. */
export async function purgeProjectRefs(tx: DbOrTx, projectId: string): Promise<void> {
  const inv = await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.projectId, projectId))
  const sch = await tx.select({ id: schedules.id }).from(schedules).where(eq(schedules.projectId, projectId))
  await purgeFileRefs(tx, 'project', [projectId])
  await purgeFileRefs(tx, 'invoice', inv.map((x) => x.id))
  await purgeFileRefs(tx, 'schedule', sch.map((x) => x.id))
  for (const s of sch) await purgeEventRefs(tx, s.id)
}
