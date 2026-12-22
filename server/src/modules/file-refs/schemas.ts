import { z } from 'zod'
import { httpUrl, isoTs } from '../../lib/schemas.js'

export const ownerTypeEnum = z.enum(['project', 'invoice', 'schedule', 'schedule_event'])
export type OwnerType = z.infer<typeof ownerTypeEnum>
export const fileCategoryEnum = z.enum(['nda', 'agreement', 'sow', 'invoice', 'tax', 'other'])
export const fileSourceEnum = z.enum(['sharepoint', 'link'])

export const fileRefOut = z.object({
  id: z.uuid(),
  ownerType: ownerTypeEnum,
  /** Project / invoice / schedule uuid, or "<scheduleId>:<yyyy-mm-dd>" for a schedule event. */
  ownerId: z.string(),
  name: z.string(),
  url: z.string(),
  category: fileCategoryEnum,
  size: z.number().nullable(),
  source: fileSourceEnum,
  addedAt: isoTs,
  /** Display name of the user who added it ('' when unknown). */
  addedBy: z.string(),
  addedById: z.uuid().nullable(),
})

const fields = {
  name: z.string().trim().min(1).max(300),
  url: z.string().trim().pipe(httpUrl),
  category: fileCategoryEnum.default('other'),
  size: z.number().int().min(0).max(9_007_199_254_740_991).nullable().default(null),
  source: fileSourceEnum.default('link'),
}

export const fileRefListQuery = z.object({
  ownerType: ownerTypeEnum,
  ownerId: z.string().trim().min(1).max(80),
})
export const fileRefCreate = z.object({ /** Browser-made id (optional). */ id: z.uuid().optional(), ownerType: ownerTypeEnum, ownerId: z.string().trim().min(1).max(80), ...fields })
export const fileRefUpdate = z.object({
  name: fields.name.optional(),
  url: fields.url.optional(),
  category: fileCategoryEnum.optional(),
  size: fields.size.optional(),
  source: fileSourceEnum.optional(),
})
