import { z } from 'zod'
import { currencyEnum } from '../../lib/amounts.js'
import { isoTs, patchOf } from '../../lib/schemas.js'

const base = {
  bank: z.string().trim().min(1).max(120),
  number: z.string().trim().min(1).max(60),
  holder: z.string().trim().max(200).default(''),
  currency: currencyEnum.default('IDR'),
  swift: z.string().trim().max(20).default(''),
  branch: z.string().trim().max(200).default(''),
}
export const bankCreate = z.object({ /** Browser-made id (optional). */ id: z.uuid().optional(), ...base })
export const bankUpdate = patchOf(z.object(base))
export const bankOut = z.object({ id: z.uuid(), ...base, createdAt: isoTs, updatedAt: isoTs })
export const bankDeleteQuery = z.object({ force: z.enum(['true', 'false']).default('false') })
export const bankDeleteOut = z.object({ ok: z.literal(true), detached: z.object({ invoices: z.number(), schedules: z.number() }) })
