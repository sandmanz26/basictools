import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { cvFiles } from '../../db/schema.js'
import { audit } from '../../lib/audit.js'
import { decodeBase64, extOf, validateAttachment } from '../../lib/attachment-files.js'
import { AppError, badRequest, notFound } from '../../lib/errors.js'
import { idParam } from '../../lib/schemas.js'
import { auth, guard } from '../../plugins/authz.js'
import { purgeOrphanCvs } from './guards.js'

const CV_EXT = ['pdf', 'docx', 'txt']
const fileOut = z.object({ id: z.uuid(), name: z.string(), size: z.number() })
const uploadBody = z.object({
  name: z.string().trim().min(1).max(1000),
  contentType: z.string().max(200).default('application/octet-stream'),
  base64: z.string().min(1),
})
const fieldsOut = z.object({
  name: z.string(), email: z.string(), phone: z.string(), skills: z.string(), portfolio: z.string(), summary: z.string(),
})
const asciiName = (n: string) => n.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_')

const PROMPT = `Extract candidate details from this CV text. Reply with ONLY a JSON object with these string keys:
name (full name), email, phone (as written), skills (comma separated, max 15, most relevant first),
portfolio (LinkedIn/GitHub/portfolio URL or ""), summary (one or two sentences: current/latest role, years of experience, key strengths).
Use "" when unknown. Never invent data.`

/** Calls the Anthropic Messages API. Exported for tests. */
export async function aiExtract(apiKey: string, model: string, text: string, fetcher: typeof fetch = fetch): Promise<z.infer<typeof fieldsOut>> {
  const res = await fetcher('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 800, messages: [{ role: 'user', content: `${PROMPT}\n\n<cv>\n${text}\n</cv>` }] }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new AppError(502, 'AI_FAILED', 'Could not read the CV with AI right now. The basic reader was used instead.')
  const body = (await res.json()) as { content?: { type: string; text?: string }[] }
  const out = body.content?.find((c) => c.type === 'text')?.text ?? ''
  const json = out.match(/\{[\s\S]*\}/)?.[0]
  if (!json) throw new AppError(502, 'AI_FAILED', 'The AI reply could not be read.')
  const parsed = JSON.parse(json) as Record<string, unknown>
  const str = (k: string, max: number) => (typeof parsed[k] === 'string' ? (parsed[k] as string).trim().slice(0, max) : '')
  return { name: str('name', 200), email: str('email', 320), phone: str('phone', 60), skills: str('skills', 1000), portfolio: str('portfolio', 500), summary: str('summary', 1000) }
}

export const cvRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config: env } = app.ctx
  const tags = ['talents']
  const edit = guard('module.hr', 'candidates.edit')
  const read = guard('module.hr')

  app.get('/talents/cv/config', { onRequest: read, schema: { tags, summary: 'Whether CVs are read with AI', response: { 200: z.object({ ai: z.boolean() }) } } }, async () => ({ ai: !!env.ANTHROPIC_API_KEY }))

  app.post(
    '/talents/cv',
    { onRequest: edit, bodyLimit: 4_400_000, config: { rateLimit: { max: 60, timeWindow: 60_000 } }, schema: { tags, summary: 'Upload a CV file (PDF/DOCX/TXT, max 3 MB, base64 JSON)', body: uploadBody, response: { 201: fileOut } } },
    async (req, reply) => {
      const data = decodeBase64(req.body.base64)
      if (!CV_EXT.includes(extOf(req.body.name))) throw badRequest('Use a PDF, DOCX or TXT file for the CV.', { code: 'TYPE_NOT_ALLOWED' })
      const { name, contentType } = validateAttachment({ name: req.body.name, contentType: req.body.contentType, data })
      const [row] = await db.insert(cvFiles)
        .values({ name, contentType, size: data.length, data, sha256: createHash('sha256').update(data).digest('hex'), createdBy: auth(req).user.id })
        .returning({ id: cvFiles.id, name: cvFiles.name, size: cvFiles.size })
      if (!row) throw new Error('cv insert failed')
      void purgeOrphanCvs(db).catch((err) => req.log.warn({ err }, 'cv purge failed'))
      await audit(db, req, { action: 'cv.upload', entity: 'cv_file', entityId: row.id, meta: { name, size: row.size } })
      return reply.code(201).send(row)
    },
  )

  app.get('/talents/cv/:id/content', { onRequest: read, schema: { tags, summary: 'Download a CV file', params: idParam } }, async (req, reply) => {
    const [row] = await db.select().from(cvFiles).where(eq(cvFiles.id, req.params.id)).limit(1)
    if (!row) throw notFound('CV')
    return reply
      .header('content-type', row.contentType)
      .header('content-length', row.data.length)
      .header('content-disposition', `inline; filename="${asciiName(row.name)}"; filename*=UTF-8''${encodeURIComponent(row.name)}`)
      .header('x-content-type-options', 'nosniff')
      .send(row.data)
  })

  app.post(
    '/talents/cv/extract',
    { onRequest: edit, config: { rateLimit: { max: 30, timeWindow: 60_000 } }, schema: { tags, summary: 'Read CV text with AI (needs ANTHROPIC_API_KEY)', body: z.object({ text: z.string().min(20).max(60_000) }), response: { 200: fieldsOut } } },
    async (req) => {
      if (!env.ANTHROPIC_API_KEY) throw new AppError(501, 'NOT_CONFIGURED', 'AI CV reading is not set up on the server.')
      const fields = await aiExtract(env.ANTHROPIC_API_KEY, env.CV_AI_MODEL, req.body.text)
      await audit(db, req, { action: 'cv.extract', entity: 'cv_file', meta: { chars: req.body.text.length } })
      return fields
    },
  )
}
