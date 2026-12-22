// One-time move of leads and billing records that only exist in this browser (state.localOnly) to the server.
// Every record leaves localOnly only after the server has it, so stopping halfway or losing the connection is safe: run it again.
import { useStore } from '@/store'
import type { BillingProfile, Invoice, LocalOnly, ScheduleEvent } from '@/types'
import { curOf } from '@/lib/money'
import { ApiError, get, post, put } from './client'
import { bankBody, bankComplete, chunks, eventBody, fetchProfile, fileBody, invoiceBody, leadImportBody, paymentBody, profileBody, scheduleBody, scheduleProblem, splitKey, statusBody } from './shared'
import { isUuid, newId, settled, type Rec } from './sync'
import { reload } from './status'

export const localCount = (l: LocalOnly | null) => ({ leads: l?.leads.length ?? 0, invoices: l?.invoices.length ?? 0, schedules: l?.schedules.length ?? 0, profile: l?.profile ? 1 : 0 })

/** Give every local record its final id first, everywhere it is mentioned, so a second try sends the same ids. */
export function withServerIds(l: LocalOnly): { local: LocalOnly; ids: Map<string, string> } {
  const ids = new Map<string, string>()
  const id = (old: string) => { if (isUuid(old)) return old; const n = ids.get(old) ?? newId(); ids.set(old, n); return n }
  const key = (k: string) => { const [sid, date] = splitKey(k); return `${id(sid)}:${date}` }
  const local: LocalOnly = {
    ...l,
    leads: l.leads.map((x) => ({ ...x, id: id(x.id) })),
    schedules: l.schedules.map((x) => ({ ...x, id: id(x.id), attachments: x.attachments?.map((f) => ({ ...f, id: id(f.id) })) })),
    invoices: l.invoices.map((x) => ({
      ...x, id: id(x.id), ...(x.scheduleKey ? { scheduleKey: key(x.scheduleKey) } : {}),
      payments: x.payments?.map((p) => ({ ...p, id: id(p.id) })), attachments: x.attachments?.map((f) => ({ ...f, id: id(f.id) })),
    })),
    events: Object.fromEntries(Object.entries(l.events).map(([k, e]) => [key(k), { ...e, ...(e.invoiceId ? { invoiceId: id(e.invoiceId) } : {}), attachments: e.attachments?.map((f) => ({ ...f, id: id(f.id) })) }])),
  }
  return { local, ids }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The server allows 300 requests a minute; a long list simply waits. */
async function calm<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) { if (!(e instanceof ApiError && e.status === 429) || i >= 5) throw e; await sleep(20_000) }
  }
}
const find = (path: string) => calm(() => get<Rec>(path)).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e })
const edit = (fn: (l: LocalOnly) => Partial<LocalOnly>) => useStore.setState((s) => (s.localOnly ? { localOnly: { ...s.localOnly, ...fn(s.localOnly) } } : {}))
const local = () => useStore.getState().localOnly as LocalOnly
const files = async (type: 'invoice' | 'schedule' | 'schedule_event', id: string, list: Invoice['attachments'], have: Rec[]) => {
  for (const f of list ?? []) if (!have.some((x) => x.id === f.id)) await calm(() => post('/file-refs', fileBody(type, id, f)))
}

async function uploadLeads(step: (t: string) => void) {
  const l = local()
  if (!l.leads.length) return
  step('Lead stages and fields…')
  const { mktStages, mktFields } = useStore.getState()
  const used = new Set(l.leads.map((x) => x.stage))
  const extra = l.stages.filter((x) => used.has(x.id) && !mktStages.some((m) => m.id === x.id))
  if (extra.length) await calm(() => put('/settings/mkt-stages', { stages: [...mktStages.filter((x) => x.type === 'active'), ...extra, ...mktStages.filter((x) => x.type !== 'active')] }))
  const fieldId = new Map<string, string>()
  const known = new Map(mktFields.map((f) => [f.label.trim().toLowerCase(), f.id]))
  let sort = mktFields.length
  for (const f of l.fields) {
    const label = f.label.trim() || 'Untitled'
    const hit = known.get(label.toLowerCase())
    const id = hit ?? newId()
    if (!hit) { await calm(() => post('/lead-columns', { id, label, type: f.type, options: f.options, sort: sort++ })); known.set(label.toLowerCase(), id) }
    fieldId.set(f.id, id)
  }
  useStore.setState((s) => ({ mktColumns: s.mktColumns.map((k) => (k.startsWith('cf:') ? 'cf:' + (fieldId.get(k.slice(3)) ?? k.slice(3)) : k)) }))
  const total = l.leads.length
  let done = 0
  for (const batch of chunks(l.leads)) {
    step(`Leads ${done} of ${total}…`)
    const records = batch.map((x) => ({ id: x.id, ...leadImportBody({ ...x, custom: Object.fromEntries(Object.entries(x.custom ?? {}).map(([k, v]) => [fieldId.get(k) ?? k, v])) }) }))
    await calm(() => post('/leads/import', { records, onDuplicate: 'skip' }))
    done += batch.length
    const sent = new Map(batch.map((x) => [x.id, x.email.trim().toLowerCase()]))
    edit((o) => ({ leads: o.leads.filter((x) => !sent.has(x.id)) }))
    skippedEmails.push(...sent)
  }
  edit(() => ({ fields: [], stages: [] }))
}
/** [id we sent, email] of uploaded leads: when the server already had the address, history must point at the existing lead. */
let skippedEmails: [string, string][] = []
function relinkHistory() {
  useStore.setState((s) => {
    const have = new Set(s.leads.map((l) => l.id))
    const byEmail = new Map(s.leads.map((l) => [l.email.toLowerCase(), l.id]))
    const to = new Map(skippedEmails.filter(([id, e]) => !have.has(id) && byEmail.has(e)).map(([id, e]) => [id, byEmail.get(e) as string]))
    if (!to.size) return {}
    return {
      emails: s.emails.map((e) => (to.has(e.leadId) ? { ...e, leadId: to.get(e.leadId) as string } : e)),
      broadcasts: s.broadcasts.map((b) => ({ ...b, recipients: renameKeys(b.recipients, to) })),
    }
  })
  skippedEmails = []
}
/** When two old leads turn out to be the same person, "sent" wins, so nobody is emailed twice. */
function renameKeys<T extends string>(o: Record<string, T>, to: Map<string, string>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const [k, v] of Object.entries(o)) { const n = to.get(k) ?? k; if (out[n] !== 'sent') out[n] = v }
  return out
}

/** Old bank account id -> id on the server (accounts are matched by number). Fills only template fields the server has empty. */
async function uploadProfile(p: BillingProfile | null): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  if (!p) return ids
  const server = await calm(fetchProfile)
  for (const b of p.banks ?? []) {
    if (!bankComplete(b)) continue
    const hit = server.banks?.find((x) => x.number.trim() === b.number.trim() && x.currency === b.currency)
    const id = hit?.id ?? newId()
    if (!hit) await calm(() => post('/bank-accounts', { id, ...bankBody(b) }))
    ids.set(b.id, id)
  }
  const fresh = !server.company
  const body = profileBody(Object.fromEntries(Object.entries(p).filter(([k, v]) => k !== 'banks' && v !== '' && v != null && (fresh || !server[k as keyof BillingProfile]))))
  if (Object.keys(body).length) await calm(() => put('/billing-profile', body))
  return ids
}

async function uploadBilling(step: (t: string) => void): Promise<string[]> {
  const problems: string[] = []
  step('Invoice template and bank accounts…')
  const banks = await uploadProfile(local().profile)
  const bank = <T extends { bankId?: string }>(x: T): T => (x.bankId && banks.has(x.bankId) ? { ...x, bankId: banks.get(x.bankId) } : x)
  edit((o) => ({ profile: null, invoices: o.invoices.map(bank), schedules: o.schedules.map(bank) }))
  const projects = new Set(useStore.getState().projects.map((p) => p.id))

  for (const x of local().schedules) {
    const name = x.title || x.party || 'Schedule'
    step(`Schedule: ${name}…`)
    const why = scheduleProblem(x) || (x.projectId && !projects.has(x.projectId) ? 'its project no longer exists' : '')
    if (why) { problems.push(`Schedule “${name}”: ${why}.`); continue }
    const have = await find(`/schedules/${x.id}`)
    if (!have) await calm(() => post('/schedules', { id: x.id, ...scheduleBody(x) }))
    await files('schedule', x.id, x.attachments, (have?.attachments ?? []) as Rec[])
    edit((o) => ({ schedules: o.schedules.filter((y) => y.id !== x.id) }))
  }

  for (const i of local().invoices) {
    step(`Invoice ${i.number}…`)
    if (!projects.has(i.projectId)) { problems.push(`Invoice ${i.number}: its project no longer exists.`); continue }
    const cur = curOf(i)
    const pending = i.scheduleKey ? local().schedules.some((s) => s.id === splitKey(i.scheduleKey as string)[0]) : false
    const key = i.scheduleKey && !pending && (await find(`/schedules/${splitKey(i.scheduleKey)[0]}`)) ? i.scheduleKey : undefined
    let have = await find(`/invoices/${i.id}`)
    if (!have) {
      const body = { issueDate: i.dueDate, dueDate: i.issueDate, ...invoiceBody(i, cur), id: i.id, projectId: i.projectId, ...(key ? { scheduleKey: key } : {}) }
      try { have = await calm(() => post<Rec>('/invoices', body)) } catch (e) {
        if (!(e instanceof ApiError) || ![400, 404, 409].includes(e.status)) throw e
        problems.push(`Invoice ${i.number}: ${e.message}`)
        continue
      }
      // The server already made its own invoice for this occurrence.
      if (have.id !== i.id) { problems.push(`Invoice ${i.number}: that recurring date already has invoice ${have.number as string} on the server.`); continue }
    }
    const paid = i.payments ?? []
    // Drafts take no payments, so "sent" goes first; the payments then close it.
    if (i.status !== 'draft' && have.status === 'draft') await calm(() => post(`/invoices/${i.id}/status`, statusBody({ ...i, status: paid.length ? 'sent' : i.status })))
    for (const p of paid) {
      if (((have.payments ?? []) as Rec[]).some((x) => x.id === p.id)) continue
      await calm(() => post(`/invoices/${i.id}/payments`, paymentBody(p, cur)))
    }
    const after = paid.length ? await find(`/invoices/${i.id}`) : null
    if (after && i.status === 'paid' && after.status !== 'paid') await calm(() => post(`/invoices/${i.id}/status`, statusBody(i)))
    await files('invoice', i.id, i.attachments, (have.attachments ?? []) as Rec[])
    edit((o) => ({ invoices: o.invoices.filter((x) => x.id !== i.id) }))
  }

  step('Billing reminders…')
  const currency = new Map<string, Rec | null>()
  for (const [k, e] of Object.entries(local().events)) {
    const [sid, date] = splitKey(k)
    if (!currency.has(sid)) currency.set(sid, await find(`/schedules/${sid}`))
    const sch = currency.get(sid)
    if (!sch) {
      // Its schedule could not be uploaded (keep it for later) or was deleted long ago (nothing left to remind about).
      if (!local().schedules.some((s) => s.id === sid)) edit((o) => ({ events: without(o.events, k) }))
      continue
    }
    const body = { ...eventBody(e, sch.currency as Invoice['currency'] ?? 'IDR'), ...(e.invoiceId === '' ? { invoiceDeleted: true } : {}) }
    await calm(() => put(`/schedules/${sid}/occurrences/${date}`, body))
    const have = e.attachments?.length ? ((await calm(() => get<{ data: Rec[] }>('/file-refs', { ownerType: 'schedule_event', ownerId: k }))).data) : []
    await files('schedule_event', k, e.attachments, have)
    edit((o) => ({ events: without(o.events, k) }))
  }
  return problems
}
const without = (o: Record<string, ScheduleEvent>, k: string) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k))

/** Upload what this person may write. Returns the records that could not be moved, in words; they stay in this browser. */
export async function uploadLocal(may: { leads: boolean; billing: boolean }, step: (t: string) => void): Promise<string[]> {
  await settled()
  const { local: next, ids } = withServerIds(local())
  const swap = (id: string) => ids.get(id) ?? id
  useStore.setState((s) => ({
    localOnly: next,
    // Mail history, broadcasts and vendor bills stay in this browser but point at these records.
    emails: s.emails.map((e) => (ids.has(e.leadId) ? { ...e, leadId: swap(e.leadId) } : e)),
    broadcasts: s.broadcasts.map((b) => ({ ...b, recipients: renameKeys(b.recipients, ids) })),
    bills: s.bills.map((b) => (b.scheduleKey ? { ...b, scheduleKey: `${swap(splitKey(b.scheduleKey)[0])}:${splitKey(b.scheduleKey)[1]}` } : b)),
  }))
  let problems: string[] = []
  try {
    if (may.leads) await uploadLeads(step)
    if (may.billing) problems = await uploadBilling(step)
  } finally {
    step('Refreshing…')
    await reload()
    relinkHistory()
  }
  return problems
}

export const discardLocal = () => edit(() => ({ leads: [], stages: [], fields: [], invoices: [], schedules: [], events: {}, profile: null }))
