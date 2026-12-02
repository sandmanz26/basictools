import { Readable } from 'node:stream'
import { type SQL, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { likePattern, offsetOf, pageMeta } from '../../lib/pagination.js'
import { dateStr, isoTs } from '../../lib/schemas.js'
import { guardAny } from '../../plugins/authz.js'
import { fillMerge } from '../broadcasts/render.js'

const validTz = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const filterShape = {
  /** Local day (yyyy-mm-dd) in `tz`, inclusive. */
  from: dateStr.optional(),
  to: dateStr.optional(),
  /** IANA time zone the from / to days are read in. */
  tz: z.string().max(64).default('UTC').refine(validTz, 'Unknown time zone'),
  status: z.enum(['sent', 'failed']).optional(),
  type: z.enum(['single', 'broadcast']).optional(),
  broadcastId: z.uuid().optional(),
  q: z.string().trim().max(200).optional(),
}
const filterQuery = z.object(filterShape)
const listQuery = z.object({
  ...filterShape,
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
})
type Filters = z.infer<typeof filterQuery>

const rowOut = z.object({
  id: z.string(),
  source: z.enum(['single', 'broadcast']),
  broadcastId: z.uuid().nullable(),
  broadcastName: z.string().nullable(),
  to: z.string(),
  leadId: z.uuid().nullable(),
  leadName: z.string(),
  company: z.string(),
  subject: z.string(),
  status: z.enum(['sent', 'failed']),
  error: z.string(),
  sentAt: isoTs,
  sentBy: z.string(),
  attachments: z.array(z.string()),
})
const totalsOut = z.object({ total: z.number(), sent: z.number(), failed: z.number() })

/** One row per delivery, from both sources. Outer filters are pushed into each branch by the planner (sent_at uses its index). */
const branches = (f: Pick<Filters, 'type' | 'broadcastId'>): SQL => {
  const single = sql`
    select s.id::text as id, 'single'::text as source, null::uuid as broadcast_id, null::text as broadcast_name,
           s.to_email as to_email, s.lead_id as lead_id, coalesce(l.name, '') as lead_name, coalesce(l.company, '') as company,
           s.subject::text as subject, s.status::text as status, s.error as error, s.sent_at as sent_at, coalesce(u.name, '') as sent_by,
           s.attachments as att, null::jsonb as merge
    from sent_emails s
    left join leads l on l.id = s.lead_id
    left join users u on u.id = s.sent_by`
  const broadcast = sql`
    select r.id::text as id, 'broadcast'::text as source, r.broadcast_id as broadcast_id, b.name::text as broadcast_name,
           r.email as to_email, r.lead_id as lead_id, coalesce(l.name, r.name, '') as lead_name, coalesce(l.company, r.merge->>'company', '') as company,
           b.subject::text as subject, r.status::text as status, r.error as error, coalesce(r.sent_at, r.updated_at) as sent_at, coalesce(u.name, '') as sent_by,
           b.attachments as att, r.merge as merge
    from broadcast_recipients r
    join broadcasts b on b.id = r.broadcast_id
    left join leads l on l.id = r.lead_id
    left join users u on u.id = b.created_by
    where r.status in ('sent', 'failed')${f.broadcastId ? sql` and r.broadcast_id = ${f.broadcastId}::uuid` : sql``}`
  if (f.broadcastId || f.type === 'broadcast') return broadcast
  if (f.type === 'single') return single
  return sql`${single} union all ${broadcast}`
}

const conditions = (f: Filters): SQL => {
  const c: SQL[] = []
  if (f.from) c.push(sql`sent_at >= (${f.from}::date)::timestamp at time zone ${f.tz}`)
  if (f.to) c.push(sql`sent_at < ((${f.to}::date + 1))::timestamp at time zone ${f.tz}`)
  if (f.status) c.push(sql`status = ${f.status}`)
  if (f.q) {
    const p = likePattern(f.q)
    c.push(sql`(to_email ilike ${p} or subject ilike ${p} or company ilike ${p} or lead_name ilike ${p})`)
  }
  return c.length ? sql`where ${sql.join(c, sql` and `)}` : sql``
}

interface RawRow {
  id: string
  source: 'single' | 'broadcast'
  broadcast_id: string | null
  broadcast_name: string | null
  to_email: string
  lead_id: string | null
  lead_name: string
  company: string
  subject: string
  status: string
  error: string
  sent_at: string | Date
  sent_by: string
  att: unknown
  merge: Record<string, string> | null
}

const attachmentNames = (att: unknown): string[] =>
  Array.isArray(att) ? att.map((a) => (typeof a === 'string' ? a : typeof a === 'object' && a && 'name' in a ? String((a as { name: unknown }).name) : '')).filter(Boolean) : []

const shapeRow = (r: RawRow): z.infer<typeof rowOut> => ({
  id: r.id,
  source: r.source,
  broadcastId: r.broadcast_id,
  broadcastName: r.broadcast_name,
  to: r.to_email,
  leadId: r.lead_id,
  leadName: r.lead_name,
  company: r.company,
  // A broadcast stores the template; show it the way the recipient saw it.
  subject: r.source === 'broadcast' ? fillMerge(r.subject, r.merge ?? {}).replace(/[\r\n]+/g, ' ').trim() : r.subject,
  status: r.status === 'sent' ? 'sent' : 'failed',
  error: r.error,
  sentAt: new Date(r.sent_at).toISOString(),
  sentBy: r.sent_by,
  attachments: attachmentNames(r.att),
})

/** A spreadsheet runs a cell that starts with = + - @ (or tab / CR) as a formula: defuse it with a leading apostrophe. */
export function csvCell(value: string): string {
  const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

export const EXPORT_MAX_ROWS = 50_000
const EXPORT_BATCH = 5_000
const CSV_HEADER = ['Sent at', 'Type', 'Broadcast', 'To', 'Lead', 'Company', 'Subject', 'Status', 'Error', 'Sent by', 'Attachments']

export const sentEmailRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app.ctx
  const tags = ['sent history']
  const read = guardAny('module.mkt', 'mkt.send')

  const rowsOf = async (f: Filters, limit: number, offset: number): Promise<RawRow[]> => {
    const res = await db.execute(sql`
      with u as (${branches(f)})
      select * from u ${conditions(f)}
      order by sent_at desc, id desc
      limit ${limit} offset ${offset}`)
    return (res as unknown as { rows: RawRow[] }).rows
  }

  app.get(
    '/sent-emails',
    { onRequest: read, schema: { tags, summary: 'Everything sent: one-off emails and broadcast deliveries, newest first, with totals for the filtered set', querystring: listQuery, response: { 200: z.object({ data: z.array(rowOut), meta: pageMeta, totals: totalsOut }) } } },
    async (req) => {
      const f = req.query
      const t = await db.execute(sql`
        with u as (${branches(f)})
        select count(*)::int as total, (count(*) filter (where status = 'sent'))::int as sent, (count(*) filter (where status = 'failed'))::int as failed
        from u ${conditions(f)}`)
      const totals = (t as unknown as { rows: { total: number; sent: number; failed: number }[] }).rows[0] ?? { total: 0, sent: 0, failed: 0 }
      const rows = await rowsOf(f, f.pageSize, offsetOf(f))
      return { data: rows.map(shapeRow), meta: { page: f.page, pageSize: f.pageSize, total: totals.total }, totals: { total: totals.total, sent: totals.sent, failed: totals.failed } }
    },
  )

  app.get(
    '/sent-emails/export.csv',
    { onRequest: read, config: { rateLimit: { max: 20, timeWindow: 60_000 } }, schema: { tags, summary: `Same filters as the list, as CSV (at most ${EXPORT_MAX_ROWS} rows, newest first; formulas neutralised)`, querystring: filterQuery } },
    async (req, reply) => {
      const f = req.query
      async function* lines() {
        yield '\uFEFF' + CSV_HEADER.join(',') + '\r\n'
        let done = 0
        while (done < EXPORT_MAX_ROWS) {
          const batch = await rowsOf(f, Math.min(EXPORT_BATCH, EXPORT_MAX_ROWS - done), done)
          if (batch.length === 0) break
          let chunk = ''
          for (const r of batch.map(shapeRow)) {
            chunk += [r.sentAt, r.source, r.broadcastName ?? '', r.to, r.leadName, r.company, r.subject, r.status, r.error, r.sentBy, r.attachments.join('; ')].map(csvCell).join(',') + '\r\n'
          }
          yield chunk
          done += batch.length
          if (batch.length < EXPORT_BATCH) break
        }
      }
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="sent-emails.csv"')
        .header('x-content-type-options', 'nosniff')
        .send(Readable.from(lines()))
    },
  )
}
