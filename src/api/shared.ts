// Leads and outgoing billing (invoices, payments, recurring schedules, bank accounts, invoice template) over the API.
// Same idea as hr.ts: the store changes first, these functions save the same change on the server.
import type { BankAccount, BillingProfile, Currency, FieldDef, FileRef, Invoice, InvoiceItem, Lead, Payment, Schedule, ScheduleEvent, Stage } from '@/types'
import { curOf, roundCur } from '@/lib/money'
import { ApiError, del, get, patch, post, put } from './client'
import { debounced, enqueue, isUuid, listAll, type Rec } from './sync'
import { syncNotice } from './status'

// ---------- values the server would refuse ----------
/** The same rule the server uses. While an address is half typed it is not sent, so the rest of the record still saves. */
export const apiEmail = (e: string) => /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/.test(e.trim())
const emailOk = (e: unknown) => typeof e === 'string' && (e.trim() === '' || apiEmail(e))
const isDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))
const dayOrNull = (d: unknown) => (isDay(d) ? d : null)
const pct = (n: unknown) => Math.min(100, Math.max(0, Number(n) || 0))
const uuidOrNull = (id: unknown) => (typeof id === 'string' && isUuid(id) ? id : null)
const s = (v: unknown) => (v as string | null | undefined) ?? ''
const opt = <T>(v: unknown) => (v ?? undefined) as T | undefined

// ---------- server -> store ----------
export const toLead = (l: Rec): Lead => ({
  id: l.id as string, name: s(l.name), salutation: s(l.salutation) as Lead['salutation'], company: s(l.company), title: s(l.title), email: s(l.email), phone: s(l.phone),
  source: s(l.source), stage: s(l.stage), value: (l.value ?? null) as number | null, owner: s(l.owner), nextAction: s(l.nextAction), nextActionDate: s(l.nextActionDate),
  tags: s(l.tags), notes: s(l.notes), createdAt: s(l.createdAt).slice(0, 10), lastContactAt: s(l.lastContactAt), unsubscribed: !!l.unsubscribed, custom: (l.custom ?? {}) as Lead['custom'],
})
export const toFileRef = (f: Rec): FileRef => ({
  id: f.id as string, name: s(f.name), url: s(f.url), category: f.category as FileRef['category'], ...(f.size != null ? { size: f.size as number } : {}),
  source: f.source as FileRef['source'], addedAt: s(f.addedAt), addedBy: s(f.addedBy),
})
const toFiles = (v: unknown) => ((v ?? []) as Rec[]).map(toFileRef)
const toItem = (i: Rec): InvoiceItem => ({ id: i.id as string, description: s(i.description), qty: i.qty as number, unitPrice: i.unitPrice as number, ...(i.ref ? { ref: i.ref as string } : {}) })
export const toInvoice = (i: Rec): Invoice => ({
  id: i.id as string, projectId: i.projectId as string, number: s(i.number), clientName: s(i.clientName), clientEmail: s(i.clientEmail), issueDate: s(i.issueDate), dueDate: s(i.dueDate),
  items: (i.items as Rec[]).map(toItem), taxPct: i.taxPct as number, status: i.status as Invoice['status'], notes: s(i.notes), sentAt: s(i.sentAt),
  scheduleKey: opt(i.scheduleKey), period: s(i.period) || undefined, currency: i.currency as Currency, bankId: s(i.bankId),
  payments: ((i.payments ?? []) as Rec[]).map((p) => ({ id: p.id as string, date: s(p.date), amount: p.amount as number, withheld: p.withheld as number, note: s(p.note) })),
  attachments: toFiles(i.attachments),
})
export const toSchedule = (x: Rec): Schedule => ({
  id: x.id as string, kind: x.kind as Schedule['kind'], projectId: s(x.projectId), party: s(x.party), title: s(x.title), amount: (x.amount ?? null) as number | null,
  frequency: x.frequency as Schedule['frequency'], day: x.day as number, weekday: opt(x.weekday), startDate: s(x.startDate), endDate: s(x.endDate),
  leadDays: x.leadDays as number, termDays: x.termDays as number, pic: s(x.pic), notes: s(x.notes), active: !!x.active, template: opt(x.template), autoDraft: x.autoDraft !== false,
  currency: x.currency as Currency, bankId: s(x.bankId), payTo: opt(x.payTo), attachments: toFiles(x.attachments),
})
export const toEvent = (e: Rec): ScheduleEvent => ({
  issuedAt: s(e.issuedAt), invoiceNo: s(e.invoiceNo), paidAt: s(e.paidAt), skipped: !!e.skipped,
  // '' = its invoice was deleted on purpose (do not draft it again); undefined = no invoice yet
  invoiceId: e.invoiceId ? (e.invoiceId as string) : e.invoiceDeleted ? '' : undefined,
  paidAmount: opt(e.paidAmount), withheld: opt(e.withheld), paidNote: s(e.paidNote) || undefined, attachments: toFiles(e.attachments),
})
export const toProfile = (p: Rec): BillingProfile => ({
  company: s(p.company), address: s(p.address), email: s(p.email), phone: s(p.phone), taxId: s(p.taxId), paymentNote: s(p.paymentNote), logo: s(p.logo), website: s(p.website),
  banks: ((p.banks ?? []) as Rec[]).map((b) => ({ id: b.id as string, bank: s(b.bank), number: s(b.number), holder: s(b.holder), currency: b.currency as Currency, swift: s(b.swift), branch: s(b.branch) })),
  defaultTaxPct: p.defaultTaxPct as number, defaultTermDays: p.defaultTermDays as number, footer: s(p.footer), signerName: s(p.signerName), signerTitle: s(p.signerTitle),
})

// ---------- reading ----------
export const fetchLeads = async () => (await listAll<Rec>('/leads', 1000)).map(toLead)
export const fetchLeadFields = async (): Promise<FieldDef[]> =>
  (await listAll<Rec>('/lead-columns', 200)).sort((a, b) => (a.sort as number) - (b.sort as number) || s(a.createdAt).localeCompare(s(b.createdAt)))
    .map((f) => ({ id: f.id as string, label: s(f.label), type: f.type as FieldDef['type'], options: s(f.options) }))
export const fetchMktStages = async () => (await get<{ stages: Stage[] }>('/settings/mkt-stages')).stages
export const fetchInvoices = async () => (await listAll<Rec>('/invoices', 200)).map(toInvoice)
export const fetchSchedules = async () => (await listAll<Rec>('/schedules', 200)).map(toSchedule)
export const fetchEvents = async () => Object.fromEntries((await listAll<Rec>('/schedule-events', 1000)).map((e) => [`${e.scheduleId as string}:${e.occurrenceDate as string}`, toEvent(e)]))
export const fetchProfile = async () => toProfile(await get<Rec>('/billing-profile'))

// ---------- leads ----------
const LEAD_MAX = { name: 200, company: 200, title: 200, phone: 60, source: 120, owner: 200, nextAction: 2000, tags: 300, notes: 10_000 } as const
/** Only the keys present in `l`, in the shape the server accepts. */
export function leadBody(l: Partial<Lead>): Rec {
  const b: Rec = {}
  for (const [k, max] of Object.entries(LEAD_MAX)) if (k in l) b[k] = s(l[k as keyof Lead]).slice(0, max)
  if ('salutation' in l) b.salutation = l.salutation ?? ''
  if ('email' in l && emailOk(l.email)) b.email = s(l.email).trim().toLowerCase()
  if (l.stage) b.stage = l.stage
  if ('value' in l) b.value = l.value == null ? null : Math.max(0, Math.round(l.value))
  if ('nextActionDate' in l) b.nextActionDate = dayOrNull(l.nextActionDate)
  if ('lastContactAt' in l) b.lastContactAt = dayOrNull(l.lastContactAt)
  if ('unsubscribed' in l) b.unsubscribed = !!l.unsubscribed
  if ('custom' in l) b.custom = Object.fromEntries(Object.entries(l.custom ?? {}).map(([k, v]) => [k, String(v ?? '').slice(0, 2000)]))
  return b
}
/** For bulk loads: an address the server refuses is kept in the notes instead of failing the whole batch. */
export function leadImportBody(l: Partial<Lead>): Rec {
  const b = leadBody(l)
  if (l.email && !emailOk(l.email)) b.notes = [`Email (not valid): ${l.email}`, s(l.notes)].filter(Boolean).join('\n').slice(0, 10_000)
  return b
}
/** Split into requests that stay under the server's 1 MB body limit. */
export function chunks<T>(list: T[], maxItems = 500, maxChars = 350_000): T[][] {
  const out: T[][] = []
  let cur: T[] = [], size = 0
  for (const x of list) {
    const n = JSON.stringify(x).length
    if (cur.length && (cur.length >= maxItems || size + n > maxChars)) { out.push(cur); cur = []; size = 0 }
    cur.push(x); size += n
  }
  if (cur.length) out.push(cur)
  return out
}
const stagesBody = (stages: Stage[]) => stages.map((x) => ({ ...x, label: x.label.trim() ? x.label : 'Untitled', nextStep: x.nextStep ?? '' }))
const fieldBody = (f: FieldDef) => ({ type: f.type, options: f.options.slice(0, 2000), ...(f.label.trim() ? { label: f.label.slice(0, 120) } : {}) })
export const pushLead = {
  create: (l: Lead) => enqueue(l.id, () => post('/leads', { id: l.id, ...leadBody(l) })),
  update: (id: string, p: Partial<Lead>) => { const b = leadBody(p); if (Object.keys(b).length) debounced(id, 'lead', b, (x) => patch(`/leads/${id}`, x)) },
  remove: (id: string) => enqueue(id, () => del(`/leads/${id}`)),
  importMany: (records: Rec[], onDuplicate: 'skip' | 'update', done: () => void) => enqueue('leads:import', async () => {
    for (const c of chunks(records)) await post('/leads/import', { records: c, onDuplicate })
    done()
  }),
  stages: (stages: Stage[]) => debounced('settings:mkt', 'stages', { stages: stagesBody(stages) }, (b) => put('/settings/mkt-stages', b)),
  removeStage: (stages: Stage[], moveTo: string) => enqueue('settings:mkt', () => put('/settings/mkt-stages', { stages: stagesBody(stages), moveTo })),
  fields: (before: FieldDef[], after: FieldDef[]) => {
    for (const f of before) if (!after.some((x) => x.id === f.id)) void enqueue(f.id, () => del(`/lead-columns/${f.id}`))
    after.forEach((f, sort) => {
      const old = before.find((x) => x.id === f.id)
      if (!old) void enqueue(f.id, () => post('/lead-columns', { label: 'Untitled', ...fieldBody(f), id: f.id, sort }))
      else if (JSON.stringify(old) !== JSON.stringify(f)) debounced(f.id, 'lead_column', fieldBody(f), (b) => patch(`/lead-columns/${f.id}`, b))
    })
  },
}

// ---------- document links ----------
type Owner = 'invoice' | 'schedule' | 'schedule_event'
const ignore404 = (e: unknown) => { if (!(e instanceof ApiError && e.status === 404)) throw e }
export const fileBody = (ownerType: Owner, ownerId: string, f: FileRef) => ({
  ...(isUuid(f.id) ? { id: f.id } : {}), ownerType, ownerId, name: (f.name.trim() || 'File').slice(0, 300), url: f.url, category: f.category, size: f.size == null ? null : Math.round(f.size), source: f.source,
})
export function pushFiles(entity: string, ownerType: Owner, ownerId: string, before: FileRef[] = [], after: FileRef[] = []) {
  if (before === after) return
  for (const f of before) if (!after.some((x) => x.id === f.id)) void enqueue(entity, () => del(`/file-refs/${f.id}`).catch(ignore404))
  for (const f of after) if (!before.some((x) => x.id === f.id)) void enqueue(entity, () => post('/file-refs', fileBody(ownerType, ownerId, f)))
}

// ---------- invoices ----------
const itemsBody = (items: InvoiceItem[], c: Currency) =>
  items.map((i) => ({ description: i.description.slice(0, 2000), qty: Math.max(0, i.qty || 0), unitPrice: roundCur(Math.max(0, i.unitPrice || 0), c), ...(i.ref ? { ref: i.ref } : {}) }))
/** Only the keys present in `p`. A blank number or date (still being typed) is left out. */
export function invoiceBody(p: Partial<Invoice>, c: Currency): Rec {
  const b: Rec = {}
  if ('number' in p && p.number?.trim()) b.number = p.number.trim().slice(0, 40)
  if ('clientName' in p) b.clientName = s(p.clientName).slice(0, 200)
  if ('clientEmail' in p && emailOk(p.clientEmail)) b.clientEmail = s(p.clientEmail).trim()
  if (isDay(p.issueDate)) b.issueDate = p.issueDate
  if (isDay(p.dueDate)) b.dueDate = p.dueDate
  if ('taxPct' in p) b.taxPct = pct(p.taxPct)
  if ('notes' in p) b.notes = s(p.notes).slice(0, 5000)
  if ('period' in p) b.period = s(p.period).slice(0, 80)
  if ('currency' in p) b.currency = p.currency ?? 'IDR'
  if ('bankId' in p) b.bankId = uuidOrNull(p.bankId)
  if (p.items) b.items = itemsBody(p.items, c)
  return b
}
export const statusBody = (i: Pick<Invoice, 'status' | 'sentAt'>) => ({ status: i.status === 'overdue' ? 'sent' : i.status, sentAt: i.sentAt || null })
export const paymentBody = (p: Payment, c: Currency) => ({ ...(isUuid(p.id) ? { id: p.id } : {}), date: p.date, amount: roundCur(p.amount, c), withheld: roundCur(p.withheld, c), note: s(p.note).slice(0, 2000) })
export const pushInvoice = {
  /** The server gives out the number, so two people creating at the same time never get the same one. */
  create: (i: Invoice, apply: (saved: Invoice) => void) => enqueue(i.id, async () => {
    const { number: _number, ...body } = invoiceBody(i, curOf(i))
    apply(toInvoice(await post<Rec>('/invoices', { ...body, id: i.id, projectId: i.projectId })))
  }),
  fromSchedule: (id: string, scheduleId: string, date: string, apply: (saved: Invoice) => void) => enqueue(id, async () =>
    apply(toInvoice(await post<Rec>(`/schedules/${scheduleId}/occurrences/${date}/invoice`, { id })))),
  /** `next` is the invoice after the change: a new currency re-sends the lines, rounded for that currency. */
  update: (id: string, p: Partial<Invoice>, next: Invoice, before: Invoice) => {
    const b = invoiceBody('currency' in p ? { ...p, items: next.items } : p, curOf(next))
    if (Object.keys(b).length) debounced(id, 'invoice', b, (x) => patch(`/invoices/${id}`, x))
    if ('status' in p || 'sentAt' in p) void enqueue(id, () => post(`/invoices/${id}/status`, statusBody(next)))
    if ('attachments' in p) pushFiles(id, 'invoice', id, before.attachments, next.attachments)
  },
  addPayment: (inv: Invoice, p: Payment) => enqueue(inv.id, async () => {
    if (inv.status === 'draft') await post(`/invoices/${inv.id}/status`, statusBody({ ...inv, status: 'sent' })) // drafts cannot be paid
    await post(`/invoices/${inv.id}/payments`, paymentBody(p, curOf(inv)))
  }),
  removePayment: (id: string, paymentId: string) => enqueue(id, () => del(`/invoices/${id}/payments/${paymentId}`)),
  remove: (id: string) => enqueue(id, () => del(`/invoices/${id}`)),
  draftDue: (today: string, done: () => void) => enqueue('invoices:draft-due', async () => { if ((await post<{ drafted: number }>('/invoices/draft-due', { today })).drafted) done() }),
}

// ---------- recurring schedules ----------
export function scheduleBody(x: Schedule): Rec {
  const c = curOf(x), t = x.template
  const int = (n: number, max: number) => Math.min(max, Math.max(0, Math.round(n || 0)))
  return {
    kind: x.kind, projectId: uuidOrNull(x.projectId), party: x.party.slice(0, 200), title: x.title.slice(0, 300), amount: x.amount == null ? null : roundCur(Math.max(0, x.amount), c),
    frequency: x.frequency, day: int(x.day, 31), weekday: x.weekday ?? null, startDate: x.startDate, endDate: dayOrNull(x.endDate), leadDays: int(x.leadDays, 365), termDays: int(x.termDays, 365),
    pic: x.pic.slice(0, 200), notes: x.notes.slice(0, 5000), active: x.active, autoDraft: x.autoDraft !== false, currency: c, bankId: uuidOrNull(x.bankId),
    template: t ? { items: itemsBody(t.items, c).map((i, n) => ({ ...i, id: t.items[n]?.id ?? 'x' })), taxPct: pct(t.taxPct), clientEmail: emailOk(t.clientEmail) ? t.clientEmail.trim() : '', notes: s(t.notes).slice(0, 5000) } : null,
    payTo: x.payTo ? { bank: s(x.payTo.bank).slice(0, 120), account: s(x.payTo.account).slice(0, 60), holder: s(x.payTo.holder).slice(0, 200) } : null,
  }
}
/** Why the server would refuse this schedule, or ''. */
export const scheduleProblem = (x: Schedule) =>
  x.kind === 'receivable' && !isUuid(x.projectId) ? 'an invoice schedule needs a project' : !isDay(x.startDate) ? 'the start date is missing' : ''
export const splitKey = (key: string) => { const at = key.lastIndexOf(':'); return [key.slice(0, at), key.slice(at + 1)] as const }
export function eventBody(p: Partial<ScheduleEvent>, c: Currency): Rec {
  const b: Rec = {}
  const money = (n: number | undefined) => (n == null ? null : roundCur(Math.max(0, n), c))
  if ('issuedAt' in p) b.issuedAt = dayOrNull(p.issuedAt)
  if ('paidAt' in p) b.paidAt = dayOrNull(p.paidAt)
  if ('skipped' in p) b.skipped = !!p.skipped
  if ('invoiceNo' in p) b.invoiceNo = s(p.invoiceNo).slice(0, 40)
  if ('paidAmount' in p) b.paidAmount = money(p.paidAmount)
  if ('withheld' in p) b.withheld = money(p.withheld)
  if ('paidNote' in p) b.paidNote = s(p.paidNote).slice(0, 2000)
  return b
}
export const pushSchedule = {
  create: (x: Schedule) => { void enqueue(x.id, () => post('/schedules', { id: x.id, ...scheduleBody(x) })); pushFiles(x.id, 'schedule', x.id, [], x.attachments) },
  update: (next: Schedule, before: Schedule) => {
    const was = scheduleBody(before)
    const b = Object.fromEntries(Object.entries(scheduleBody(next)).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k])))
    if (Object.keys(b).length) debounced(next.id, 'schedule', b, (x) => patch(`/schedules/${next.id}`, x))
    pushFiles(next.id, 'schedule', next.id, before.attachments, next.attachments)
  },
  remove: (id: string) => enqueue(id, () => del(`/schedules/${id}`)),
  event: (key: string, p: Partial<ScheduleEvent> | null, before: Partial<ScheduleEvent> | undefined, c: Currency) => {
    const [id, date] = splitKey(key)
    const path = `/schedules/${id}/occurrences/${date}`
    if (!p) return void enqueue(id, () => del(path))
    const b = eventBody(p, c)
    // The occurrence needs a row on the server, also when only a document was added.
    if (!Object.keys(b).length) b.paidNote = s(before?.paidNote)
    void enqueue(id, () => put(path, b))
    if ('attachments' in p) pushFiles(id, 'schedule_event', key, before?.attachments, p.attachments)
  },
}

// ---------- invoice template and bank accounts ----------
const PROFILE_TEXT = { company: 200, address: 2000, phone: 60, website: 200, taxId: 60, paymentNote: 5000, footer: 2000, signerName: 200, signerTitle: 200 } as const
export function profileBody(p: Partial<BillingProfile>): Rec {
  const b: Rec = {}
  for (const [k, max] of Object.entries(PROFILE_TEXT)) if (k in p) b[k] = s(p[k as keyof BillingProfile]).slice(0, max)
  if ('email' in p && emailOk(p.email)) b.email = s(p.email).trim()
  if ('logo' in p) b.logo = s(p.logo)
  if ('defaultTaxPct' in p) b.defaultTaxPct = pct(p.defaultTaxPct ?? 11)
  if ('defaultTermDays' in p) b.defaultTermDays = Math.min(365, Math.max(0, Math.round(p.defaultTermDays ?? 14)))
  return b
}
export const bankBody = (b: BankAccount) => ({ bank: b.bank.trim().slice(0, 120), number: b.number.trim().slice(0, 60), holder: s(b.holder).slice(0, 200), currency: b.currency, swift: s(b.swift).trim().slice(0, 20), branch: s(b.branch).slice(0, 200) })
export const bankComplete = (b: BankAccount) => !!b.bank.trim() && !!b.number.trim()
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '')
export function pushProfile(before: BillingProfile, after: BillingProfile) {
  const was = before.banks ?? [], now = after.banks ?? []
  const changed = Object.fromEntries(Object.entries(after).filter(([k, v]) => k !== 'banks' && !same(before[k as keyof BillingProfile], v))) as Partial<BillingProfile>
  if ('email' in changed && !emailOk(changed.email)) syncNotice('The billing email is not a valid address, so it was not saved. The other changes were.')
  const body = profileBody(changed)
  void enqueue('billing-profile', async () => {
    for (const b of now) {
      const old = was.find((x) => x.id === b.id)
      if (!old) await post('/bank-accounts', { id: b.id, ...bankBody(b) })
      else if (!same(bankBody(old), bankBody(b))) await patch(`/bank-accounts/${b.id}`, bankBody(b))
    }
    // Invoices that used a removed account just lose their bank line; the person removed it on purpose.
    for (const b of was) if (!now.some((x) => x.id === b.id)) await del(`/bank-accounts/${b.id}?force=true`).catch(ignore404)
    if (Object.keys(body).length) await put('/billing-profile', body)
  })
}
