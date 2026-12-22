import { z } from 'zod'
import { currencyEnum, moneyIn } from '../../lib/amounts.js'
import { dateStr, emailOrEmpty, isoTs, patchOf } from '../../lib/schemas.js'
import { pageMeta } from '../../lib/pagination.js'
import { fileRefOut } from '../file-refs/schemas.js'
import { itemIn } from '../schedules/schemas.js'

export const itemOut = z.object({ id: z.uuid(), description: z.string(), qty: z.number(), unitPrice: z.number(), ref: z.string().nullable() })

const base = {
  clientName: z.string().trim().max(200).default(''),
  clientEmail: emailOrEmpty.default(''),
  issueDate: dateStr,
  dueDate: dateStr,
  notes: z.string().max(5000).default(''),
  period: z.string().max(80).default(''),
  /** Money fields (item unit prices, payments) are in this currency's normal unit. */
  currency: currencyEnum.default('IDR'),
  /** One of our bank accounts (must exist). */
  bankId: z.uuid().nullable().default(null),
}
const taxPct = z.number().min(0).max(100)

export const invoiceCreate = z.object({
  /** Browser-made id (optional). */
  id: z.uuid().optional(),
  /** `<scheduleId>:<yyyy-mm-dd>` of an existing schedule, when bringing over an invoice that a schedule made. */
  scheduleKey: z.string().regex(/^[0-9a-f-]{36}:\d{4}-\d{2}-\d{2}$/i).optional(),
  projectId: z.uuid(),
  /** Leave out to get the next free INV-YYYY-NNN number. */
  number: z.string().trim().min(1).max(40).optional(),
  ...base,
  /** Leave out to use the billing profile's default tax. */
  taxPct: taxPct.optional(),
  items: z.array(itemIn).max(200).default([]),
})
export const invoiceUpdate = patchOf(z.object({ ...base, taxPct, number: z.string().trim().min(1).max(40), items: z.array(itemIn).max(200) }))

export const paymentOut = z.object({ id: z.uuid(), date: dateStr, amount: z.number(), withheld: z.number(), note: z.string() })
export const paymentCreate = z.object({
  /** Browser-made id (optional). */
  id: z.uuid().optional(),
  date: dateStr,
  /** What landed in the bank. */
  amount: moneyIn,
  /** Tax the client withheld (PPh); counts toward the invoice. */
  withheld: moneyIn.default(0),
  note: z.string().max(2000).default(''),
})
export const paymentParams = z.object({ id: z.uuid(), paymentId: z.uuid() })

export const invoiceOut = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  number: z.string(),
  clientName: z.string(),
  clientEmail: z.string(),
  issueDate: dateStr,
  dueDate: dateStr,
  taxPct: z.number(),
  currency: currencyEnum,
  bankId: z.uuid().nullable(),
  status: z.enum(['draft', 'sent', 'paid']),
  /** 'overdue' when sent and past due. Derived, never stored. */
  effectiveStatus: z.enum(['draft', 'sent', 'paid', 'overdue']),
  notes: z.string(),
  sentAt: isoTs.nullable(),
  paidAt: isoTs.nullable(),
  scheduleKey: z.string().nullable(),
  period: z.string(),
  items: z.array(itemOut),
  subtotal: z.number(),
  taxAmount: z.number(),
  total: z.number(),
  payments: z.array(paymentOut),
  receivedTotal: z.number(),
  withheldTotal: z.number(),
  /** Still owed after payments and withheld tax; 0 for an invoice marked paid without payment rows. */
  balanceDue: z.number(),
  /** Document links (read-only here; add and remove through /file-refs). */
  attachments: z.array(fileRefOut),
  createdAt: isoTs,
  updatedAt: isoTs,
})

export const invoiceListQuery = z.object({
  projectId: z.uuid().optional(),
  status: z.enum(['draft', 'sent', 'paid', 'overdue']).optional(),
  currency: currencyEnum.optional(),
  /** true adds per-currency totals over everything the filters match (not only this page). */
  summary: z.enum(['true', 'false']).default('false'),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
})
export const invoiceListOut = z.object({
  data: z.array(invoiceOut),
  meta: pageMeta,
  summary: z.record(z.string(), z.object({ count: z.number(), billed: z.number(), outstanding: z.number(), paid: z.number() })).optional(),
})
export const statusBody = z.object({
  status: z.enum(['draft', 'sent', 'paid']),
  /** When it was emailed. null = marked by hand, never emailed. Leave out to stamp now the first time it leaves draft. */
  sentAt: isoTs.nullable().optional(),
})
export const draftDueBody = z.object({ today: dateStr.optional() })
export const draftDueOut = z.object({ drafted: z.number() })

const profileBase = {
  company: z.string().max(200),
  address: z.string().max(2000),
  email: emailOrEmpty,
  phone: z.string().max(60),
  website: z.string().trim().max(200),
  taxId: z.string().max(60),
  bankName: z.string().max(120),
  bankAccount: z.string().max(60),
  bankHolder: z.string().max(200),
  paymentNote: z.string().max(5000),
  defaultTaxPct: z.number().min(0).max(100),
  defaultTermDays: z.number().int().min(0).max(365),
  footer: z.string().max(2000),
  signerName: z.string().max(200),
  signerTitle: z.string().max(200),
}
export const bankRow = z.object({ id: z.uuid(), bank: z.string(), number: z.string(), holder: z.string(), currency: currencyEnum, swift: z.string(), branch: z.string() })
/** Logo: a data URL (png, jpeg or webp, at most 300 KB decoded) or '' to remove it. The real type is decided by the bytes. */
export const billingProfileIn = z.object({ ...profileBase, logo: z.string().max(450_000) }).partial()
export const billingProfileSchema = z.object({ ...profileBase, logo: z.string(), banks: z.array(bankRow) })
