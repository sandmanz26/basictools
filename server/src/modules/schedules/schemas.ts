import { z } from 'zod'
import { currencyEnum, moneyIn } from '../../lib/amounts.js'
import { dateStr, isoTs, patchOf } from '../../lib/schemas.js'
import { fileRefOut } from '../file-refs/schemas.js'

export const frequencyEnum = z.enum(['once', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'])
export type Frequency = z.infer<typeof frequencyEnum>

export const itemIn = z.object({
  id: z.string().max(80).optional(),
  /** May be empty while a draft is being written; the web app will not email an invoice with a blank line. */
  description: z.string().trim().max(2000),
  qty: z.number().min(0).max(1_000_000).default(1),
  /** In the currency's normal unit (rupiah, dollars with cents). */
  unitPrice: moneyIn.default(0),
  ref: z.string().max(120).optional(),
})

export const templateSchema = z.object({
  items: z.array(itemIn.extend({ id: z.string().max(80).default('x') })).max(100),
  taxPct: z.number().min(0).max(100),
  clientEmail: z.union([z.literal(''), z.email()]),
  notes: z.string().max(5000),
})

const termDays = z.number().int().min(0).max(365)
const base = {
  kind: z.enum(['receivable', 'payable']),
  projectId: z.uuid().nullable().default(null),
  party: z.string().trim().max(200).default(''),
  title: z.string().trim().max(300).default(''),
  /** Expected amount in the currency's normal unit. */
  amount: moneyIn.nullable().default(null),
  frequency: frequencyEnum.default('monthly'),
  day: z.number().int().min(0).max(31).default(1),
  weekday: z.number().int().min(0).max(6).nullable().default(null),
  startDate: dateStr,
  endDate: dateStr.nullable().default(null),
  leadDays: z.number().int().min(0).max(365).default(7),
  termDays: termDays.default(14),
  pic: z.string().max(200).default(''),
  notes: z.string().max(5000).default(''),
  active: z.boolean().default(true),
  template: templateSchema.nullable().default(null),
  autoDraft: z.boolean().default(true),
  currency: currencyEnum.default('IDR'),
  /** Receivable: our bank account the client pays into (must exist). */
  bankId: z.uuid().nullable().default(null),
  /** Payable: the vendor's bank details, stored exactly in this shape. */
  payTo: z.object({ bank: z.string().trim().max(120).default(''), account: z.string().trim().max(60).default(''), holder: z.string().trim().max(200).default('') }).nullable().default(null),
}

export const scheduleCreate = z
  .object({ /** Browser-made id (optional). */ id: z.uuid().optional(), ...base, /** Leave out to use the billing profile's default payment term. */ termDays: termDays.optional() })
  .refine((s) => s.kind === 'payable' || s.projectId !== null, {
  path: ['projectId'],
  message: 'A receivable schedule must belong to a project.',
})
export const scheduleUpdate = patchOf(z.object(base))
export const scheduleOut = z.object({ id: z.uuid(), ...base, attachments: z.array(fileRefOut), createdAt: isoTs, updatedAt: isoTs })

export const scheduleListQuery = z.object({
  kind: z.enum(['receivable', 'payable']).optional(),
  projectId: z.uuid().optional(),
  active: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(100),
})

export const eventOut = z.object({
  scheduleId: z.uuid(),
  occurrenceDate: dateStr,
  issuedAt: dateStr.nullable(),
  invoiceNo: z.string(),
  paidAt: dateStr.nullable(),
  skipped: z.boolean(),
  invoiceId: z.uuid().nullable(),
  invoiceDeleted: z.boolean(),
  /** Amount that actually arrived / was paid, in the schedule's currency unit. */
  paidAmount: z.number().nullable(),
  /** Receivable: tax the client withheld (PPh). */
  withheld: z.number().nullable(),
  paidNote: z.string(),
  attachments: z.array(fileRefOut),
})
export const eventPatch = z.object({
  issuedAt: dateStr.nullable().optional(),
  paidAt: dateStr.nullable().optional(),
  skipped: z.boolean().optional(),
  invoiceNo: z.string().max(40).optional(),
  /** true = its invoice was deleted on purpose, do not draft it again. */
  invoiceDeleted: z.boolean().optional(),
  paidAmount: moneyIn.nullable().optional(),
  withheld: moneyIn.nullable().optional(),
  paidNote: z.string().max(2000).optional(),
})
/** Every occurrence with progress, across all schedules (the web app builds its agenda from this). */
export const eventListQuery = z.object({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(1000).default(200) })
/** Browser-made id for the invoice, used only when a new one is created. */
export const occurrenceInvoiceBody = z.object({ id: z.uuid().optional() }).nullish()
export const occurrenceParams = z.object({ id: z.uuid(), date: dateStr })
export const rangeQuery = z.object({ from: dateStr, to: dateStr })
