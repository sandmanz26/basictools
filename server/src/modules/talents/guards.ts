import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import type { DbOrTx } from '../../db/client.js'
import { cvFiles, talents } from '../../db/schema.js'
import { AppError, conflict } from '../../lib/errors.js'

/** An email belongs to one person in the pool. Changing someone's email to another person's is refused. */
export async function assertEmailFree(db: DbOrTx, email: string | undefined, exceptTalentId?: string | null) {
  const e = email?.trim().toLowerCase()
  if (!e) return
  const [hit] = await db
    .select({ id: talents.id, name: talents.name })
    .from(talents)
    .where(and(eq(sql`lower(${talents.email})`, e), exceptTalentId ? ne(talents.id, exceptTalentId) : undefined))
    .limit(1)
  if (hit) throw conflict(`${hit.name} in the Talent Pool already uses this email.`, 'CONTACT_IN_USE')
}

/** Salary range must not be upside down. */
export function assertSalaryRange(min: number | null | undefined, max: number | null | undefined) {
  if (min != null && max != null && min > max) throw new AppError(400, 'SALARY_RANGE', 'Minimum salary is higher than the maximum.')
}

/** A CV id must point at an uploaded file. */
export async function assertCvFile(db: DbOrTx, id: string | null | undefined) {
  if (!id) return
  const [f] = await db.select({ id: cvFiles.id }).from(cvFiles).where(eq(cvFiles.id, id)).limit(1)
  if (!f) throw new AppError(400, 'CV_NOT_FOUND', 'That CV file does not exist. Upload it again.')
}

/** Remove CV files no talent points at any more (replaced, removed, talent deleted, or upload abandoned > 1 day). */
export async function purgeOrphanCvs(db: DbOrTx, ids?: string[]) {
  const unused = sql`not exists (select 1 from ${talents} where ${talents.cvFileId} = ${cvFiles.id})`
  if (ids?.length) await db.delete(cvFiles).where(and(inArray(cvFiles.id, ids), unused))
  else await db.delete(cvFiles).where(and(unused, sql`${cvFiles.createdAt} < now() - interval '1 day'`))
}
