import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { appStorage } from '@/lib/safeStorage'
import { forgetMicrosoft } from '@/lib/microsoft'
import { nanoid } from 'nanoid'
import type {
  Bill,
  AttendanceRecord,
  Broadcast, MeetingFollowup, ProjectMeeting, Payment, BankAccount,
  Candidate,
  BillingProfile,
  Invoice,
  Schedule,
  ScheduleEvent,
  EmailTemplate,
  FieldDef,
  JobRole,
  Lead,
  LocalOnly,
  MsConfig,
  SentEmail,
  Permission,
  PMCollections,
  Position,
  Project,
  ProjectInfo,
  Role,
  RoundKey,
  Stage,
  RoundResult,
  ShareLink,
  StageId,
  StatusDef,
  Talent,
  TestQuestion,
  User,
} from '@/types'
import { BILLS, SCHEDULES } from '@/data/mock'
import { BUDGET, CANDIDATES, INVOICES, EMAIL_TEMPLATES, LEADS, MEMBERS, MILESTONES, POSITIONS, PROJECTS, RISKS, ROLES, TALENTS, TASKS, UPDATES, USERS } from '@/data/mock'
import { eventKey, localDay, localToday, occurrenceDates, periodLabel, addDays as addDaysStr } from '@/lib/billing'
import { nextInvoiceNumber, balanceDue, lastPaymentDate, migratePhase } from '@/lib/pm'
import { billPaid, lastBillPaymentDate, statusAfterPayments } from '@/lib/bills'
import { DEFAULT_STATUSES, FIELDS_STANDARD, DEFAULT_INFO, DEFAULT_PM_STAGES, NO_FEATURES } from '@/lib/pm'
import { findTalent } from '@/lib/talent'
import type { ImportRecord } from '@/lib/importExport'
import { API_ON } from '@/api/client'
import { fetchCandidates, pushCandidate, pushImport, pushJobRole, pushPosition, pushProject, pushTalent } from '@/api/hr'
import { bankComplete, leadImportBody, pushInvoice, pushLead, pushProfile, pushSchedule, scheduleProblem, splitKey } from '@/api/shared'
import { flushAll, isUuid, newId, sharedReady } from '@/api/sync'
import { reload, syncNotice } from '@/api/status'
import { findRole, PLACEHOLDER_TITLE, roleKey, rolesFromPositions } from '@/lib/jobRoles'
import { DEFAULT_LEAD_COLUMNS, DEFAULT_MKT_STAGES, DEFAULT_STAGES, emptyRound, lostStageId, nextStageId, today } from '@/lib/constants'

/** Sent-email history keeps the newest this-many rows (a 4,300-person broadcast must fit). */
export const EMAIL_LOG_CAP = 6000

export interface ImportOpts { onDuplicate: 'skip' | 'update'; createPositions: boolean }
export interface ImportSummary { added: number; updated: number; skipped: number; newTalents: number; newPositions: number }

interface State {
  projects: Project[]
  positions: Position[]
  /** Company-wide role catalog (Company data → Roles & positions). Positions pick titles from it. */
  jobRoles: JobRole[]
  candidates: Candidate[]
  talents: Talent[]
  tasks: PMCollections['tasks']
  milestones: PMCollections['milestones']
  risks: PMCollections['risks']
  members: PMCollections['members']
  budget: PMCollections['budget']
  updates: PMCollections['updates']
  roles: Role[]
  users: User[]
  shares: ShareLink[]
  leads: Lead[]
  mktStages: Stage[]
  mktFields: FieldDef[]
  mktColumns: string[]
  templates: EmailTemplate[]
  emails: SentEmail[]
  invoices: Invoice[]
  bills: Bill[] // incoming invoices (vendor bills)
  schedules: Schedule[]
  scheduleEvents: Record<string, ScheduleEvent>
  broadcasts: Broadcast[]
  meetingFollowups: Record<string, MeetingFollowup>
  projectMeetings: ProjectMeeting[]
  /** The signed-in person's Microsoft settings (working copy of msConfigs[currentUserId]). */
  msConfig: MsConfig
  /** Microsoft settings per account, keyed by user id. */
  msConfigs: Record<string, MsConfig>
  /** Clock-ins in browser-only mode (the server keeps them in API mode). */
  attendance: AttendanceRecord[]
  /** API mode: leads and billing records only this browser has (null until the first load from the server). */
  localOnly: LocalOnly | null
  currentUserId: string
  activeProjectId: string

  setMktStages: (stages: Stage[]) => void
  setMktFields: (fields: FieldDef[]) => void
  setMktColumns: (cols: string[]) => void
  importLeads: (records: Partial<Lead>[], onDuplicate: 'skip' | 'update') => { added: number; updated: number; skipped: number }
  removeMktStage: (stageId: string, moveTo: string) => void
  addLead: (l?: Partial<Lead>) => string
  updateLead: (id: string, patch: Partial<Lead>) => void
  deleteLead: (id: string) => void
  upsertTemplate: (t: EmailTemplate) => void
  deleteTemplate: (id: string) => void
  logEmail: (e: SentEmail) => void
  addSchedule: (s: Schedule) => void
  updateSchedule: (id: string, patch: Partial<Schedule>) => void
  deleteSchedule: (id: string) => void
  setScheduleEvent: (key: string, patch: Partial<ScheduleEvent> | null) => void
  importSchedules: (list: Schedule[]) => void
  addInvoice: (i: Invoice) => void
  statuses: StatusDef[]
  setStatuses: (list: StatusDef[]) => void
  remapStatus: (fromId: string, toId: string) => void
  setPmFeatures: (projectId: string, f: Project['pmFeatures']) => void
  billingProfile: BillingProfile
  setBillingProfile: (patch: Partial<BillingProfile>) => void
  createInvoiceFromSchedule: (scheduleId: string, date: string) => string | null
  draftDueInvoices: (today: string) => number
  updateInvoice: (id: string, patch: Partial<Invoice>) => void
  deleteInvoice: (id: string) => void
  addBill: (b: Omit<Bill, 'id' | 'createdAt' | 'createdBy'> & Partial<Pick<Bill, 'id'>>) => string
  updateBill: (id: string, patch: Partial<Bill>) => void
  deleteBill: (id: string) => void
  addBillPayment: (billId: string, p: Payment) => void
  removeBillPayment: (billId: string, paymentId: string) => void
  setPmFeature: (projectId: string, feature: keyof Project['pmFeatures'], on: boolean) => void
  setPmFields: (projectId: string, fields: NonNullable<Project['pmFields']>) => void
  addBroadcast: (b: Broadcast) => void
  updateBroadcast: (id: string, patch: Partial<Broadcast>) => void
  setBroadcastRecipient: (id: string, leadId: string, status: 'pending' | 'sent' | 'failed') => void
  deleteBroadcast: (id: string) => void
  setMsConfig: (patch: Partial<MsConfig>) => void

  setUser: (id: string) => void
  setProject: (id: string) => void

  addProject: (name: string, description: string) => string
  updateProject: (id: string, patch: Partial<Project>) => void
  deleteProject: (id: string) => void
  duplicateProject: (id: string) => string
  setStages: (projectId: string, stages: Stage[]) => void
  setPmStages: (projectId: string, stages: Stage[]) => void
  removePmStage: (projectId: string, stageId: string, moveTo: string) => void
  updateInfo: (projectId: string, patch: Partial<ProjectInfo>) => void
  pmAdd: <K extends keyof PMCollections>(k: K, item: PMCollections[K][number]) => void
  pmUpdate: <K extends keyof PMCollections>(k: K, id: string, patch: Partial<PMCollections[K][number]>) => void
  pmDelete: <K extends keyof PMCollections>(k: K, id: string) => void
  removeStage: (projectId: string, stageId: string, moveTo: string) => void

  addCandidate: (c: Partial<Candidate>) => string
  updateCandidate: (id: string, patch: Partial<Candidate>) => void
  updateRound: (id: string, key: RoundKey, patch: Partial<Candidate['rounds'][RoundKey]>) => void
  setRoundResult: (id: string, key: RoundKey, result: RoundResult) => void
  rescheduleRound: (id: string, key: RoundKey, reason: string) => void
  moveCandidate: (id: string, stage: StageId) => void
  deleteCandidate: (id: string) => void
  archiveCandidate: (id: string, archived: boolean) => void

  addTalent: (t?: Partial<Talent>) => string
  updateTalent: (id: string, patch: Partial<Talent>) => void
  deleteTalent: (id: string) => void
  addTalentsToProject: (projectId: string, talentIds: string[], positionId: string, opts?: { stageId?: string; nextStep?: string }) => number
  importCandidates: (projectId: string, records: ImportRecord[], opts: ImportOpts) => ImportSummary
  importTalents: (records: ImportRecord[]) => ImportSummary

  addPosition: (projectId: string) => string
  updatePosition: (id: string, patch: Partial<Position>) => void
  deletePosition: (id: string) => void
  upsertQuestion: (positionId: string, q: TestQuestion) => void
  /** Adds a role to the catalog. A title already there (case-insensitive) is not duplicated: its id is returned. */
  addJobRole: (r: Partial<JobRole> & { title: string }) => string
  updateJobRole: (id: string, patch: Partial<JobRole>) => void
  /** Removes a catalog entry only; positions keep their own title text. */
  deleteJobRole: (id: string) => void
  deleteQuestion: (positionId: string, qid: string) => void

  updateRole: (id: string, patch: Partial<Role>) => void
  togglePermission: (roleId: string, p: Permission) => void
  addRole: (name: string) => void
  deleteRole: (id: string) => void
  updateUser: (id: string, patch: Partial<User>) => void
  addUser: (u: User) => void
  deleteUser: (id: string) => void

  addShare: (s: Omit<ShareLink, 'id' | 'createdAt' | 'views'>) => string
  updateShare: (id: string, patch: Partial<ShareLink>) => void
  deleteShare: (id: string) => void
  bumpShare: (id: string) => void
  setMeetingFollowup: (meetingId: string, f: MeetingFollowup | null) => void
  addProjectMeeting: (m: ProjectMeeting) => void
  updateProjectMeeting: (id: string, patch: Partial<ProjectMeeting>) => void
  deleteProjectMeeting: (id: string) => void
  addPayment: (invoiceId: string, p: Payment) => void
  removePayment: (invoiceId: string, paymentId: string) => void
  reset: () => void
}

/** Our bank account for a currency (the first one that matches, else the first account). */
export const defaultBankId = (banks: BankAccount[] | undefined, currency: Schedule['currency'] = 'IDR') =>
  (banks?.find((b) => b.currency === currency) ?? banks?.[0])?.id ?? ''

/** v11: company role catalog, backfilled from the titles of the positions people already have. */
function migrateV11(s: Record<string, unknown>) {
  const existing = Array.isArray(s.jobRoles) ? (s.jobRoles as JobRole[]) : []
  const positions = Array.isArray(s.positions) ? (s.positions as Position[]) : []
  return { ...s, jobRoles: [...existing, ...rolesFromPositions(positions, existing, () => mkId('jr-'))] }
}

/** v9: five project phases became three, and the single bank account became a list. */
/** v10: attendance permissions for the built-in Admin and HR roles; no other role gets them silently. */
function migrateV10(s: Record<string, unknown>) {
  const roles = (s.roles as Role[] | undefined)?.map((r) => (r.id === 'r-admin' || r.id === 'r-hr' ? { ...r, permissions: { ...r.permissions, 'attendance.view': true, 'attendance.manage': true } } : { ...r, permissions: { ...r.permissions, 'attendance.view': !!r.permissions['attendance.view'], 'attendance.manage': !!r.permissions['attendance.manage'] } }))
  return { ...s, ...(roles ? { roles } : {}), attendance: (s.attendance as unknown[] | undefined) ?? [] }
}

function migrateV9(persisted: unknown) {
  const s = (persisted ?? {}) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  if (Array.isArray(s.projects)) s.projects = s.projects.map((p: Project) => ({ ...p, info: { ...p.info, phase: migratePhase(String(p.info?.phase ?? '')) } }))
  const bp = s.billingProfile as (BillingProfile & { bankName?: string; bankAccount?: string; bankHolder?: string }) | undefined
  if (bp && !bp.banks) {
    const { bankName, bankAccount, bankHolder, ...rest } = bp
    s.billingProfile = { ...rest, banks: bankName || bankAccount ? [{ id: nanoid(5), bank: bankName ?? '', number: bankAccount ?? '', holder: bankHolder ?? '', currency: 'IDR' }] : [], defaultTaxPct: 11, defaultTermDays: 14 }
  }
  return s
}

const DEMO_MEETINGS: ProjectMeeting[] = [
  { id: 'mt-1', projectId: 'p1', title: 'Kick-off with client', date: '2026-09-02', startTime: '10:00', endTime: '11:00', attendees: ['Rina (PM)', 'Budi (Client)', 'Sari (Sponsor)'], summary: 'Walked through goals, timeline and who does what.', decisions: 'Weekly check-in every Monday. Client sends brand assets by Friday.', location: 'Client office', joinUrl: '', outlookId: '', status: 'held', createdBy: 'Rina (PM)', createdAt: '2026-09-02T11:30:00.000Z' },
  { id: 'mt-2', projectId: 'p1', title: 'Scope review', date: '2026-10-06', startTime: '14:00', endTime: '15:00', attendees: ['Rina (PM)', 'Budi (Client)'], summary: 'Reviewed what is in and out of scope for phase 2.', decisions: 'Reporting module moves to phase 3. Client signs the change request.', location: 'Teams', joinUrl: '', outlookId: '', status: 'held', createdBy: 'Rina (PM)', createdAt: '2026-10-06T15:10:00.000Z' },
]

/** Demo data only exists in demo mode. With the API on, a real account must never see fake invoices, leads or tasks. */
const demo = <T,>(v: T, empty: T): T => (API_ON ? empty : v)

/** Keys of the store that hold demo content (everything except the server-backed HR data, roles and settings). */
const DEMO_KEYS = ['tasks', 'milestones', 'risks', 'members', 'budget', 'updates', 'shares', 'leads', 'templates', 'invoices', 'bills', 'schedules', 'projectMeetings'] as const
const LIVE_FLAG = 'hf-live-clean-v1'
/** First API sign-in in this browser: drop demo content a previous demo-mode visit left behind. Runs once per browser. */
export function clearDemoOnce() {
  try { if (localStorage.getItem(LIVE_FLAG)) return; localStorage.setItem(LIVE_FLAG, '1') } catch { return }
  useStore.setState(Object.fromEntries(DEMO_KEYS.map((k) => [k, []])) as Partial<State>)
  useStore.setState((s) => ({ scheduleEvents: {}, users: s.users.filter((u) => u.id === s.currentUserId) }))
}

const seed = () => ({
  projects: demo(PROJECTS, []),
  positions: demo(POSITIONS, []),
  jobRoles: demo(rolesFromPositions(POSITIONS, [], () => 'jr-' + nanoid(6), '2026-09-01T00:00:00.000Z'), [] as JobRole[]),
  candidates: demo(CANDIDATES, []),
  talents: demo(TALENTS, []),
  tasks: demo(TASKS, []),
  milestones: demo(MILESTONES, []),
  risks: demo(RISKS, []),
  members: demo(MEMBERS, []),
  budget: demo(BUDGET, []),
  updates: demo(UPDATES, []),
  roles: ROLES,
  users: demo(USERS, []),
  shares: demo([
    {
      id: 'demo-public', projectId: 'p1', label: 'Hiring managers (public)', access: 'public' as const, password: '',
      view: 'kanban' as const, showSalary: false, showContact: false, positionIds: [], enabled: true, createdAt: '2026-10-30', views: 12,
    },
    {
      id: 'demo-private', projectId: 'p1', label: 'Leadership review (password)', access: 'password' as const, password: 'hire2026',
      view: 'table' as const, showSalary: true, showContact: true, positionIds: [], enabled: true, createdAt: '2026-10-31', views: 3,
    },
  ], []),
  leads: demo(LEADS, []),
  mktStages: DEFAULT_MKT_STAGES(),
  mktFields: [] as FieldDef[],
  mktColumns: DEFAULT_LEAD_COLUMNS,
  templates: demo(EMAIL_TEMPLATES, []),
  emails: [] as SentEmail[],
  invoices: demo(INVOICES, []),
  bills: demo(BILLS, [] as Bill[]),
  schedules: demo(SCHEDULES, []),
  statuses: DEFAULT_STATUSES(),
  billingProfile: { company: '', address: '', email: '', phone: '', taxId: '', paymentNote: '', banks: [], defaultTaxPct: 11, defaultTermDays: 14 } as BillingProfile,
  scheduleEvents: {} as Record<string, ScheduleEvent>,
  localOnly: null as LocalOnly | null,
  broadcasts: [] as Broadcast[],
  meetingFollowups: {} as Record<string, MeetingFollowup>,
  projectMeetings: demo(DEMO_MEETINGS, []),
  msConfig: defaultMsConfig(),
  currentUserId: 'u1',
  activeProjectId: 'p1',
})

/** Starting Microsoft settings for an account that has none yet (build-time presets, if any). */
export function defaultMsConfig(): MsConfig {
  return { clientId: (import.meta.env.VITE_MS_CLIENT_ID as string | undefined) ?? '', tenant: (import.meta.env.VITE_MS_TENANT as string | undefined) ?? 'common' }
}

/** Fill an empty client ID or tenant with the build-time presets, so setting VITE_MS_CLIENT_ID reaches everyone. */
export function withMsDefaults(cfg?: Partial<MsConfig>): MsConfig {
  const d = defaultMsConfig()
  return { ...d, ...cfg, clientId: cfg?.clientId || d.clientId, tenant: cfg?.tenant || d.tenant }
}

/** Ids are UUIDs when the API is on (the server keeps the id the browser made), short random ids in demo mode. */
export const mkId = (prefix: string) => (API_ON ? newId() : prefix + nanoid(6))

const stagesOf = (s: State, projectId: string) => s.projects.find((p) => p.id === projectId)?.stages ?? DEFAULT_STAGES()
const stageById = (st: Stage[], id: string) => st.find((x) => x.id === id)

const blankCandidate = (projectId: string, talentId: string, stage: Stage | undefined): Candidate => ({
  id: mkId('c-'), projectId, talentId, name: '', email: '', phone: '', positionId: '', source: '',
  screeningScore: null, screeningResult: 'pending', salaryMin: null, salaryMax: null, archived: false, arrangement: 'Any',
  stage: stage?.id ?? '', nextStep: stage?.nextStep ?? '', owner: 'Sari', appliedAt: today(), rejectReason: '', notes: '', rounds: {},
})

const newTalent = (p: Partial<Talent>): Talent => ({
  id: mkId('t-'), name: '', email: '', phone: '', source: '', skills: '', salaryMin: null, salaryMax: null,
  arrangement: 'Any', notes: '', createdAt: today(), ...p,
})

/** Fill only the empty fields of a pool entry from new data. */
const fillTalent = (t: Talent, r: Partial<Talent>): Talent => ({
  ...t,
  email: t.email || r.email || '', phone: t.phone || r.phone || '', source: t.source || r.source || '',
  skills: t.skills || r.skills || '', portfolio: t.portfolio || r.portfolio || '', salaryMin: t.salaryMin ?? r.salaryMin ?? null, salaryMax: t.salaryMax ?? r.salaryMax ?? null,
  arrangement: t.arrangement !== 'Any' ? t.arrangement : r.arrangement || 'Any',
})

const mapC = (s: State, id: string, fn: (c: Candidate) => Candidate) =>
  ({ candidates: s.candidates.map((c) => (c.id === id ? fn(c) : c)) })

/** A candidate as the server saved it (stage moves, round results and reschedules are decided there). */
const applyServerCandidate = (c: Candidate) => useStore.setState((s) => ({ candidates: s.candidates.map((x) => (x.id === c.id ? c : x)) }))
const applyServerPosition = (p: Position) => useStore.setState((s) => ({ positions: s.positions.map((x) => (x.id === p.id ? { ...x, questions: p.questions } : x)) }))

/** What the signed-in person may do, outside React. */
const allowed = (p: Permission) => {
  const s = useStore.getState()
  return !!s.roles.find((r) => r.id === s.users.find((u) => u.id === s.currentUserId)?.roleId)?.permissions[p]
}
/** Save a lead change. "Last contacted" is a side effect of sending mail, so it is skipped quietly for people who may not edit leads. */
const saveLead = (id: string, patch: Partial<Lead>) => {
  if (!API_ON) return
  if (Object.keys(patch).every((k) => k === 'lastContactAt') && !allowed('mkt.edit')) return
  pushLead.update(id, patch)
}
/** Change an invoice on screen and keep its billing reminder in step: sending releases it, paying closes it. The server does the same on its side. */
const applyInvoice = (id: string, patch: Partial<Invoice>) =>
  useStore.setState((s) => {
    const prev = s.invoices.find((x) => x.id === id)
    const next = prev ? { ...prev, ...patch } : undefined
    const invoices = s.invoices.map((x) => (x.id === id && next ? next : x))
    if (!next?.scheduleKey) return { invoices }
    const ev: ScheduleEvent = { issuedAt: '', invoiceNo: '', paidAt: '', skipped: false, ...(s.scheduleEvents[next.scheduleKey] as Partial<ScheduleEvent> | undefined) }
    const sentNow = next.status !== 'draft' && !ev.issuedAt
    const paidNow = next.status === 'paid' && !ev.paidAt
    const reopened = prev?.status === 'paid' && next.status !== 'paid' && !!ev.paidAt // a payment was removed again
    if (!sentNow && !paidNow && !reopened && ev.invoiceNo === next.number) return { invoices }
    return {
      invoices,
      scheduleEvents: {
        ...s.scheduleEvents,
        [next.scheduleKey]: {
          ...ev, invoiceId: next.id, invoiceNo: next.number,
          issuedAt: ev.issuedAt || (next.status !== 'draft' ? (next.sentAt ? localDay(next.sentAt) : next.issueDate) : ''),
          paidAt: next.status === 'paid' ? ev.paidAt || lastPaymentDate(next) || localToday() : reopened ? '' : ev.paidAt,
        },
      },
    }
  })
/** The number the server gave a new invoice, unless the person already typed their own. */
const adoptNumber = (local: Invoice) => (saved: Invoice) => {
  if (saved.id !== local.id) return void reload() // the occurrence already had an invoice, made by a colleague
  if (useStore.getState().invoices.find((x) => x.id === local.id)?.number === local.number) applyInvoice(local.id, { number: saved.number })
}
/** A bill's schedule progress, saved for the shared agenda (the bill itself is still browser-only). */
const saveBillEvent = (key: string | undefined, before: ScheduleEvent | undefined) => {
  const s = useStore.getState()
  const ev = key ? s.scheduleEvents[key] : undefined
  if (!API_ON || !key || !ev || ev === before || !isUuid(splitKey(key)[0])) return
  const cur = s.schedules.find((x) => x.id === splitKey(key)[0])?.currency ?? 'IDR'
  pushSchedule.event(key, { invoiceNo: ev.invoiceNo, paidAt: ev.paidAt, paidAmount: ev.paidAmount }, before, cur)
}

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      ...seed(),
      setMktStages: (stages) => { set({ mktStages: stages }); if (API_ON) pushLead.stages(stages) },
      setMktFields: (fields) => {
        const before = get().mktFields
        set((s) => ({
          mktFields: fields,
          mktColumns: s.mktColumns.filter((k) => !k.startsWith('cf:') || fields.some((f) => 'cf:' + f.id === k)),
        }))
        if (API_ON) pushLead.fields(before, fields)
      },
      setMktColumns: (cols) => set({ mktColumns: cols }),
      importLeads: (records, onDuplicate) => {
        const sum = { added: 0, updated: 0, skipped: 0 }
        const send: Record<string, unknown>[] = []
        set((s) => {
          let leads = [...s.leads]
          const byEmail = new Map(leads.filter((l) => l.email).map((l) => [l.email.trim().toLowerCase(), l.id]))
          const fresh: Lead[] = []
          for (const r of records) {
            const key = (r.email ?? '').trim().toLowerCase()
            const hit = key ? byEmail.get(key) : undefined
            if (hit) {
              if (onDuplicate === 'skip') { sum.skipped++; continue }
              leads = leads.map((l) => {
                if (l.id !== hit) return l
                const next = { ...l }
                for (const [k, v] of Object.entries(r)) if (k !== 'custom' && k !== 'id' && v !== '' && v != null) (next as Record<string, unknown>)[k] = v
                next.custom = { ...(l.custom ?? {}), ...Object.fromEntries(Object.entries(r.custom ?? {}).filter(([, v]) => v !== '')) }
                return next
              })
              send.push(leadImportBody(r))
              sum.updated++
            } else {
              const l: Lead = {
                id: mkId('l-'), name: '', company: '', title: '', email: '', phone: '', source: 'Import', stage: s.mktStages[0]?.id ?? '', value: null,
                owner: s.users.find((u) => u.id === s.currentUserId)?.name ?? '', nextAction: '', nextActionDate: '', tags: '', notes: '',
                createdAt: today(), lastContactAt: '', unsubscribed: false, custom: {}, ...r,
              }
              fresh.push(l)
              send.push({ id: l.id, ...leadImportBody(l) })
              if (key) byEmail.set(key, l.id)
              sum.added++
            }
          }
          return { leads: [...fresh, ...leads] }
        })
        if (API_ON && send.length) void pushLead.importMany(send, onDuplicate, () => void reload())
        return sum
      },
      removeMktStage: (stageId, moveTo) => {
        set((s) => ({ mktStages: s.mktStages.filter((x) => x.id !== stageId), leads: s.leads.map((l) => (l.stage === stageId ? { ...l, stage: moveTo } : l)) }))
        if (API_ON) void pushLead.removeStage(get().mktStages, moveTo)
      },
      addLead: (l) => {
        const id = mkId('l-')
        set((s) => ({
          leads: [{
            id, name: 'New lead', company: '', title: '', email: '', phone: '', source: 'Website', stage: s.mktStages[0]?.id ?? '', value: null,
            owner: s.users.find((u) => u.id === s.currentUserId)?.name ?? '', nextAction: '', nextActionDate: '', tags: '', notes: '', createdAt: today(), lastContactAt: '', unsubscribed: false, ...l,
          }, ...s.leads],
        }))
        const lead = get().leads.find((x) => x.id === id)
        if (API_ON && lead) void pushLead.create(lead)
        return id
      },
      updateLead: (id, patch) => {
        set((s) => ({ leads: s.leads.map((l) => (l.id === id ? { ...l, ...patch } : l)) }))
        saveLead(id, patch)
      },
      deleteLead: (id) => {
        if (API_ON) void pushLead.remove(id)
        set((s) => ({
          leads: s.leads.filter((l) => l.id !== id),
          // pending sends to a deleted lead would only be counted as failures
          broadcasts: s.broadcasts.map((b) => (id in b.recipients ? { ...b, recipients: Object.fromEntries(Object.entries(b.recipients).filter(([k]) => k !== id)) } : b)),
        }))
      },
      upsertTemplate: (t) => set((s) => ({ templates: s.templates.some((x) => x.id === t.id) ? s.templates.map((x) => (x.id === t.id ? t : x)) : [...s.templates, t] })),
      deleteTemplate: (id) => set((s) => ({ templates: s.templates.filter((x) => x.id !== id) })),
      logEmail: (e) => {
        set((s) => ({
          emails: [e, ...s.emails].slice(0, EMAIL_LOG_CAP),
          leads: e.status === 'sent' ? s.leads.map((l) => (l.id === e.leadId ? { ...l, lastContactAt: e.sentAt.slice(0, 10) } : l)) : s.leads,
        }))
        if (e.status === 'sent' && get().leads.some((l) => l.id === e.leadId)) saveLead(e.leadId, { lastContactAt: e.sentAt.slice(0, 10) })
      },
      addSchedule: (x) => {
        const problem = API_ON ? scheduleProblem(x) : ''
        if (problem) return syncNotice(`The schedule was not added: ${problem}.`)
        set((s) => ({ schedules: [x, ...s.schedules] }))
        if (API_ON) pushSchedule.create(x)
      },
      updateSchedule: (id, patch) => {
        const before = get().schedules.find((x) => x.id === id)
        if (!before) return
        const next = { ...before, ...patch }
        const problem = API_ON ? scheduleProblem(next) : ''
        if (problem) return syncNotice(`The schedule was not changed: ${problem}.`)
        set((s) => ({ schedules: s.schedules.map((x) => (x.id === id ? next : x)) }))
        if (API_ON) pushSchedule.update(next, before)
      },
      deleteSchedule: (id) => { if (API_ON) void pushSchedule.remove(id); set((s) => ({
        schedules: s.schedules.filter((x) => x.id !== id),
        scheduleEvents: Object.fromEntries(Object.entries(s.scheduleEvents).filter(([k]) => !k.startsWith(id + ':'))),
      })) },
      setScheduleEvent: (key, patch) => { const before = get().scheduleEvents[key]; set((s) => {
        const next = { ...s.scheduleEvents }
        if (patch === null) delete next[key]
        else {
          const prev: Partial<ScheduleEvent> = next[key] ?? {}
          next[key] = { issuedAt: '', invoiceNo: '', paidAt: '', skipped: false, ...prev, ...patch }
        }
        return { scheduleEvents: next }
      })
        if (API_ON) pushSchedule.event(key, patch, before, get().schedules.find((x) => x.id === splitKey(key)[0])?.currency ?? 'IDR')
      },
      importSchedules: (list) => {
        const ok = API_ON ? list.filter((x) => !scheduleProblem(x)) : list
        set((s) => ({ schedules: [...ok, ...s.schedules] }))
        if (API_ON) ok.forEach(pushSchedule.create)
        if (ok.length < list.length) syncNotice(`${list.length - ok.length} of ${list.length} schedules were not imported: an invoice schedule needs a project that exists here, and every schedule needs a start date.`)
      },
      addInvoice: (i) => {
        set((s) => ({ invoices: [i, ...s.invoices] }))
        if (API_ON) void pushInvoice.create(i, adoptNumber(i))
      },
      // Keep the billing reminders in step with the document: sending releases it, paying closes it.
      updateInvoice: (id, patch) => {
        const before = get().invoices.find((x) => x.id === id)
        applyInvoice(id, patch)
        const next = get().invoices.find((x) => x.id === id)
        if (!API_ON || !before || !next) return
        // Numbers are unique. While typing, a number can pass through one that is taken: hold it back (the page says so).
        const { number, ...rest } = patch
        const taken = number !== undefined && get().invoices.some((x) => x.id !== id && x.number === number.trim())
        pushInvoice.update(id, taken ? rest : patch, next, before)
      },
      // Record money received. The invoice closes by itself once payments plus withheld tax cover the total.
      addPayment: (invoiceId, raw) => {
        const inv = get().invoices.find((x) => x.id === invoiceId)
        if (!inv) return
        const p = API_ON && !isUuid(raw.id) ? { ...raw, id: newId() } : raw
        const next = { ...inv, payments: [...(inv.payments ?? []), p] }
        applyInvoice(invoiceId, { payments: next.payments, status: balanceDue(next) <= 0 ? 'paid' : inv.status === 'draft' ? 'sent' : inv.status === 'paid' ? 'sent' : inv.status })
        if (API_ON) void pushInvoice.addPayment(inv, p)
      },
      removePayment: (invoiceId, paymentId) => {
        const inv = get().invoices.find((x) => x.id === invoiceId)
        if (!inv) return
        const next = { ...inv, payments: (inv.payments ?? []).filter((x) => x.id !== paymentId) }
        applyInvoice(invoiceId, { payments: next.payments, status: balanceDue(next) <= 0 && next.payments.length ? 'paid' : inv.status === 'paid' ? 'sent' : inv.status })
        if (API_ON) void pushInvoice.removePayment(invoiceId, paymentId)
      },
      // Incoming invoices. A bill made from a payable schedule keeps that occurrence's "paid" mark in step.
      addBill: (b) => {
        const id = b.id ?? mkId('bl-')
        const bill: Bill = { ...b, id, createdBy: get().users.find((u) => u.id === get().currentUserId)?.name ?? '', createdAt: new Date().toISOString() }
        set((s) => ({ bills: [bill, ...s.bills] }))
        return id
      },
      updateBill: (id, patch) => {
        const key = { ...get().bills.find((x) => x.id === id), ...patch }.scheduleKey
        const before = key ? get().scheduleEvents[key] : undefined
        set((s) => {
          const prev = s.bills.find((x) => x.id === id)
          if (!prev) return {}
          const next: Bill = { ...prev, ...patch }
          const bills = s.bills.map((x) => (x.id === id ? next : x))
          if (!next.scheduleKey) return { bills }
          const ev: ScheduleEvent = { issuedAt: '', invoiceNo: '', paidAt: '', skipped: false, ...(s.scheduleEvents[next.scheduleKey] as Partial<ScheduleEvent> | undefined) }
          const paidNow = next.status === 'paid' && !ev.paidAt
          const reopened = prev.status === 'paid' && next.status !== 'paid' && !!ev.paidAt
          if (!paidNow && !reopened && ev.invoiceNo === next.number) return { bills }
          return {
            bills,
            scheduleEvents: {
              ...s.scheduleEvents,
              [next.scheduleKey]: {
                ...ev, invoiceNo: next.number,
                paidAt: paidNow ? lastBillPaymentDate(next) || localToday() : reopened ? '' : ev.paidAt,
                paidAmount: paidNow ? billPaid(next) : reopened ? undefined : ev.paidAmount,
              },
            },
          }
        })
        saveBillEvent(key, before)
      },
      deleteBill: (id) => set((s) => ({ bills: s.bills.filter((x) => x.id !== id) })),
      addBillPayment: (billId, p) => {
        const b = get().bills.find((x) => x.id === billId)
        if (!b) return
        const next = { ...b, payments: [...(b.payments ?? []), p] }
        get().updateBill(billId, { payments: next.payments, status: statusAfterPayments(next) })
      },
      removeBillPayment: (billId, paymentId) => {
        const b = get().bills.find((x) => x.id === billId)
        if (!b) return
        const next = { ...b, payments: (b.payments ?? []).filter((x) => x.id !== paymentId) }
        get().updateBill(billId, { payments: next.payments, status: statusAfterPayments(next) })
      },
      deleteInvoice: (id) => {
        if (API_ON) void pushInvoice.remove(id)
        set((s) => ({
          invoices: s.invoices.filter((x) => x.id !== id),
          // invoiceId '' means deleted on purpose: don't auto-draft it again
          scheduleEvents: Object.fromEntries(Object.entries(s.scheduleEvents).map(([k, e]) => [k, e.invoiceId === id ? { ...e, invoiceId: '' } : e])),
        }))
      },
      setStatuses: (statuses) => { set({ statuses }); if (API_ON) pushProject.setStatuses(statuses) },
      // Move every project and status update from one status to another (used before deleting a status).
      remapStatus: (fromId, toId) => {
        set((s) => ({
          projects: s.projects.map((p) => (p.info.health === fromId ? { ...p, info: { ...p.info, health: toId } } : p)),
          updates: s.updates.map((u) => (u.health === fromId ? { ...u, health: toId } : u)),
        }))
        if (API_ON) pushProject.remapStatus(fromId, toId)
      },
      setPmFeatures: (projectId, f) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, pmFeatures: f } : p)) }))
        if (API_ON) pushProject.update(projectId, { pmFeatures: f })
      },
      setBillingProfile: (patch) => {
        const before = get().billingProfile
        const next = { ...before, ...patch }
        if (API_ON && next.banks) {
          const banks = next.banks.filter(bankComplete).map((b) => (isUuid(b.id) ? b : { ...b, id: newId() }))
          if (banks.length < next.banks.length) syncNotice('A bank account needs a bank name and an account number, so an incomplete one was not saved.')
          next.banks = banks
        }
        set({ billingProfile: next })
        if (API_ON) pushProfile(before, next)
      },

      // One recurring occurrence -> one draft invoice, filled from the schedule (and its project).
      createInvoiceFromSchedule: (scheduleId, date) => {
        const s = get()
        const sch = s.schedules.find((x) => x.id === scheduleId)
        const project = s.projects.find((p) => p.id === sch?.projectId)
        if (!sch || sch.kind !== 'receivable' || !project) return null
        const key = eventKey(sch.id, date)
        const existing = s.scheduleEvents[key]?.invoiceId
        if (existing && s.invoices.some((i) => i.id === existing)) return existing
        const t = sch.template
        const period = periodLabel(sch, date)
        const base = t?.items.length ? t.items : [{ id: 'x', description: sch.title || 'Services', qty: 1, unitPrice: sch.amount ?? 0 }]
        const items = base.map((it, i) => ({ ...it, id: nanoid(5), description: i === 0 && period ? `${it.description} (${period})` : it.description }))
        const id = mkId('inv-')
        const number = nextInvoiceNumber(s.invoices, date)
        const inv: Invoice = {
          id, projectId: project.id, number, clientName: sch.party || project.info.client,
          clientEmail: t?.clientEmail || project.info.stakeholders.find((x) => x.contact.includes('@'))?.contact || '',
          issueDate: date, dueDate: addDaysStr(date, sch.termDays), items, taxPct: t?.taxPct ?? s.billingProfile.defaultTaxPct ?? 11, status: 'draft',
          currency: sch.currency ?? 'IDR', bankId: sch.bankId ?? defaultBankId(s.billingProfile.banks, sch.currency),
          notes: t?.notes || s.billingProfile.paymentNote, sentAt: '', scheduleKey: key, period,
        }
        set((st) => ({
          invoices: [inv, ...st.invoices],
          scheduleEvents: { ...st.scheduleEvents, [key]: { issuedAt: '', paidAt: '', skipped: false, ...(st.scheduleEvents[key] as Partial<ScheduleEvent> | undefined), invoiceNo: number, invoiceId: id } },
        }))
        if (API_ON) void pushInvoice.fromSchedule(id, sch.id, date, adoptNumber(inv))
        return id
      },
      // Called on app open: prepare the draft for every invoice whose reminder window has started.
      draftDueInvoices: (today) => {
        const s = get()
        if (API_ON) { // the server prepares them, so two open browsers never make the same invoice twice
          if (!sharedReady() || !s.schedules.some((x) => x.active && x.kind === 'receivable')) return 0
          flushAll()
          void pushInvoice.draftDue(today, () => void reload())
          return 0
        }
        let n = 0
        for (const sch of s.schedules) {
          if (!sch.active || sch.kind !== 'receivable' || !sch.projectId || sch.autoDraft === false) continue
          for (const date of occurrenceDates(sch, addDaysStr(today, -7), addDaysStr(today, sch.leadDays))) {
            const ev = get().scheduleEvents[eventKey(sch.id, date)]
            if (ev?.skipped || ev?.issuedAt || ev?.invoiceId === '') continue
            if (ev?.invoiceId && get().invoices.some((i) => i.id === ev.invoiceId)) continue
            if (get().createInvoiceFromSchedule(sch.id, date)) n++
          }
        }
        return n
      },
      setPmFields: (projectId, fields) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, pmFields: fields } : p)) }))
        if (API_ON) pushProject.update(projectId, { pmFields: fields })
      },
      setPmFeature: (projectId, feature, on) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, pmFeatures: { ...p.pmFeatures, [feature]: on } } : p)) }))
        if (API_ON) pushProject.update(projectId, { pmFeatures: { [feature]: on } })
      },
      addBroadcast: (b) => set((s) => ({ broadcasts: [b, ...s.broadcasts] })),
      updateBroadcast: (id, patch) => set((s) => ({ broadcasts: s.broadcasts.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
      setBroadcastRecipient: (id, leadId, status) =>
        set((s) => ({ broadcasts: s.broadcasts.map((x) => (x.id === id ? { ...x, recipients: { ...x.recipients, [leadId]: status } } : x)) })),
      deleteBroadcast: (id) => set((s) => ({ broadcasts: s.broadcasts.filter((x) => x.id !== id) })),
      setMeetingFollowup: (id, f) => set((s) => {
        const next = { ...s.meetingFollowups }
        if (f) next[id] = f; else delete next[id]
        return { meetingFollowups: next }
      }),
      addProjectMeeting: (m) => set((s) => ({ projectMeetings: [m, ...s.projectMeetings] })),
      updateProjectMeeting: (id, patch) => set((s) => ({ projectMeetings: s.projectMeetings.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
      deleteProjectMeeting: (id) => set((s) => ({ projectMeetings: s.projectMeetings.filter((x) => x.id !== id) })),
      msConfigs: {},
      attendance: [],
      setMsConfig: (patch) => {
        set((s) => {
          const msConfig = { ...s.msConfig, ...patch }
          return { msConfig, msConfigs: { ...s.msConfigs, [s.currentUserId]: msConfig } }
        })
        msConfigSaved(get().msConfig)
      },

      setUser: (id) => set({ currentUserId: id }),
      setProject: (id) => set({ activeProjectId: id }),

      addProject: (name, description) => {
        const id = mkId('p-')
        const project: Project = { id, name, description, status: 'active', createdAt: today(), stages: DEFAULT_STAGES(), pmStages: DEFAULT_PM_STAGES(), pmFeatures: NO_FEATURES(), pmFields: FIELDS_STANDARD(), info: { ...DEFAULT_INFO(), startDate: today() } }
        set((s) => ({ projects: [...s.projects, project], activeProjectId: id }))
        if (API_ON) pushProject.create(project)
        return id
      },
      updateProject: (id, patch) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)) }))
        if (API_ON) pushProject.fields(id, patch)
      },

      deleteProject: (id) => {
        if (API_ON) pushProject.remove(id)
        set((s) => {
          const projects = s.projects.filter((p) => p.id !== id)
          return {
            projects,
            positions: s.positions.filter((p) => p.projectId !== id),
            candidates: s.candidates.filter((c) => c.projectId !== id),
            shares: s.shares.filter((x) => x.projectId !== id),
            tasks: s.tasks.filter((x) => x.projectId !== id),
            milestones: s.milestones.filter((x) => x.projectId !== id),
            risks: s.risks.filter((x) => x.projectId !== id),
            members: s.members.filter((x) => x.projectId !== id),
            budget: s.budget.filter((x) => x.projectId !== id),
            updates: s.updates.filter((x) => x.projectId !== id),
            invoices: s.invoices.filter((x) => x.projectId !== id),
            schedules: API_ON ? s.schedules.filter((x) => x.projectId !== id) : s.schedules, // the server deletes them with the project
            projectMeetings: s.projectMeetings.filter((x) => x.projectId !== id),
            activeProjectId: s.activeProjectId === id ? (projects.find((p) => p.status === 'active') ?? projects[0])?.id ?? '' : s.activeProjectId,
          }
        })
      },
      duplicateProject: (id) => {
        const nid = mkId('p-')
        set((s) => {
          const src = s.projects.find((p) => p.id === id)!
          return {
            projects: [...s.projects, { ...src, id: nid, name: src.name + ' (copy)', status: 'active', createdAt: today(), stages: src.stages.map((x) => ({ ...x })), pmStages: src.pmStages.map((x) => ({ ...x })), info: { ...src.info, stakeholders: src.info.stakeholders.map((x) => ({ ...x })) } }],
            positions: [
              ...s.positions,
              ...s.positions.filter((p) => p.projectId === id).map((p) => ({ ...p, id: mkId('pos-'), projectId: nid, questions: p.questions.map((q) => ({ ...q, id: nanoid(6) })) })),
            ],
            activeProjectId: nid,
          }
        })
        if (API_ON) {
          const st = get()
          const np = st.projects.find((p) => p.id === nid)
          if (np) void pushProject.create(np).then(() => { for (const p of st.positions.filter((x) => x.projectId === nid)) pushPosition.create(p) })
        }
        return nid
      },
      setStages: (projectId, stages) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, stages } : p)) }))
        if (API_ON) pushProject.update(projectId, { stages })
      },
      setPmStages: (projectId, stages) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, pmStages: stages } : p)) }))
        if (API_ON) pushProject.update(projectId, { pmStages: stages })
      },
      removePmStage: (projectId, stageId, moveTo) => {
        if (API_ON) pushProject.removePmStage(projectId, stageId, moveTo)
        set((s) => ({
          projects: s.projects.map((p) => (p.id === projectId ? { ...p, pmStages: p.pmStages.filter((x) => x.id !== stageId) } : p)),
          tasks: s.tasks.map((t) => (t.projectId === projectId && t.stage === stageId ? { ...t, stage: moveTo } : t)),
        }))
      },
      updateInfo: (projectId, patch) => {
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, info: { ...p.info, ...patch } } : p)) }))
        if (API_ON) pushProject.update(projectId, { info: patch })
      },
      // Generic CRUD for the PM collections (tasks, milestones, risks, members, budget, updates).
      pmAdd: (k, item) => set((s) => ({ [k]: [...(s[k] as unknown[]), item] }) as Partial<State>),
      pmUpdate: (k, id, patch) =>
        set((s) => ({ [k]: (s[k] as { id: string }[]).map((x) => (x.id === id ? { ...x, ...patch } : x)) }) as Partial<State>),
      pmDelete: (k, id) => set((s) => ({ [k]: (s[k] as { id: string }[]).filter((x) => x.id !== id) }) as Partial<State>),
      removeStage: (projectId, stageId, moveTo) => {
        if (API_ON) pushProject.removeStage(projectId, stageId, moveTo)
        set((s) => {
          const target = stageById(stagesOf(s, projectId), moveTo)
          return {
            projects: s.projects.map((p) => (p.id === projectId ? { ...p, stages: p.stages.filter((x) => x.id !== stageId) } : p)),
            candidates: s.candidates.map((c) =>
              c.projectId === projectId && c.stage === stageId ? { ...c, stage: moveTo, nextStep: target?.nextStep ?? c.nextStep } : c,
            ),
          }
        })
      },

      addCandidate: (c) => {
        const cand = blankCandidate(get().activeProjectId, '', stagesOf(get(), get().activeProjectId)[0])
        const talent = newTalent({ name: c?.name || 'New candidate', email: c?.email ?? '', phone: c?.phone ?? '', source: c?.source || 'LinkedIn' })
        const full: Candidate = { ...cand, name: talent.name, source: talent.source, ...c, talentId: talent.id }
        set((s) => ({ talents: [talent, ...s.talents], candidates: [full, ...s.candidates] }))
        if (API_ON) pushCandidate.create(full)
        return full.id
      },
      updateCandidate: (id, patch) => {
        if (API_ON) pushCandidate.update(id, patch, patch.stage && patch.stage !== get().candidates.find((c) => c.id === id)?.stage ? patch.stage : undefined)
        set((s) => {
          const cur = s.candidates.find((c) => c.id === id)
          const shared: Partial<Candidate> = {}
          for (const k of ['name', 'email', 'phone'] as const) if (k in patch) shared[k] = patch[k]
          if (!cur?.talentId || Object.keys(shared).length === 0) return mapC(s, id, (c) => ({ ...c, ...patch }))
          return {
            candidates: s.candidates.map((c) => (c.id === id ? { ...c, ...patch } : c.talentId === cur.talentId ? { ...c, ...shared } : c)),
            talents: s.talents.map((t) => (t.id === cur.talentId ? { ...t, ...shared } : t)),
          }
        })
      },
      updateRound: (id, key, patch) => {
        set((s) => mapC(s, id, (c) => ({ ...c, rounds: { ...c.rounds, [key]: { ...(c.rounds[key] ?? emptyRound()), ...patch } } })))
        if (API_ON) pushCandidate.round(id, key, patch as Record<string, unknown>)
      },
      // Setting a result moves the candidate: pass -> next stage, fail -> the pipeline's "lost" stage.
      setRoundResult: (id, key, result) => {
        if (API_ON) pushCandidate.result(id, key, result, applyServerCandidate)
        set((s) =>
          mapC(s, id, (c) => {
            const stages = stagesOf(s, c.projectId)
            const rounds = { ...c.rounds, [key]: { ...(c.rounds[key] ?? emptyRound()), result } }
            let stage = c.stage
            if (result === 'pass' && c.stage === key) stage = nextStageId(stages, c.stage)
            if (result === 'fail') stage = lostStageId(stages) ?? c.stage
            return { ...c, rounds, stage, nextStep: stage !== c.stage ? stageById(stages, stage)?.nextStep ?? c.nextStep : c.nextStep }
          }),
        )
      },
      // Repeat an interview: keep the old attempt in history and open a fresh slot to schedule again.
      rescheduleRound: (id, key, reason) => {
        if (API_ON) pushCandidate.reschedule(id, key, reason, applyServerCandidate)
        set((s) =>
          mapC(s, id, (c) => {
            const stages = stagesOf(s, c.projectId)
            const cur = c.rounds[key] ?? emptyRound()
            if (!cur.date && cur.result === 'pending') return c // nothing scheduled yet, nothing to reschedule
            const attempt = { date: cur.date, time: cur.time, interviewer: cur.interviewer, notes: cur.notes, reason, at: today(), result: cur.result === 'pending' ? ('rescheduled' as const) : cur.result }
            const label = stageById(stages, key)?.label ?? 'interview'
            const history = [...(cur.history ?? []), attempt]
            // If the candidate had already been rejected / moved on by this round, bring them back to it.
            const back = c.stage !== key && cur.result !== 'pending' ? key : c.stage
            return {
              ...c,
              stage: back,
              rounds: { ...c.rounds, [key]: { ...emptyRound(), interviewer: cur.interviewer, history } },
              nextStep: `Reschedule ${label} (attempt ${history.length + 1})`,
            }
          }),
        )
      },
      moveCandidate: (id, stage) => {
        set((s) => mapC(s, id, (c) => ({ ...c, stage, nextStep: stageById(stagesOf(s, c.projectId), stage)?.nextStep ?? c.nextStep })))
        if (API_ON) pushCandidate.move(id, stage, applyServerCandidate)
      },
      archiveCandidate: (id, archived) => {
        set((s) => mapC(s, id, (c) => ({ ...c, archived })))
        if (API_ON) pushCandidate.archive(id, archived)
      },
      deleteCandidate: (id) => {
        set((s) => ({ candidates: s.candidates.filter((c) => c.id !== id) }))
        if (API_ON) pushCandidate.remove(id)
      },

      addTalent: (t) => {
        const talent = newTalent({ name: 'New talent', ...t })
        set((s) => ({ talents: [talent, ...s.talents] }))
        if (API_ON) pushTalent.create(talent)
        return talent.id
      },
      updateTalent: (id, patch) => {
        if (API_ON) pushTalent.update(id, patch)
        set((s) => {
          const shared: Partial<Candidate> = {}
          for (const k of ['name', 'email', 'phone'] as const) if (k in patch) shared[k] = patch[k]
          return {
            talents: s.talents.map((t) => (t.id === id ? { ...t, ...patch } : t)),
            candidates: Object.keys(shared).length ? s.candidates.map((c) => (c.talentId === id ? { ...c, ...shared } : c)) : s.candidates,
          }
        })
      },
      // Project candidates stay; they just lose the link to the pool.
      deleteTalent: (id) => {
        if (API_ON) pushTalent.remove(id)
        set((s) => ({
          talents: s.talents.filter((t) => t.id !== id),
          candidates: s.candidates.map((c) => (c.talentId === id ? { ...c, talentId: '' } : c)),
        }))
      },
      addTalentsToProject: (projectId, talentIds, positionId, opts) => {
        const s = get()
        const stages = stagesOf(s, projectId)
        const first = stages.find((x) => x.id === opts?.stageId) ?? stages[0]
        const have = new Set(s.candidates.filter((c) => c.projectId === projectId).map((c) => c.talentId))
        const add: Candidate[] = []
        for (const id of talentIds) {
          const t = s.talents.find((x) => x.id === id)
          if (!t || have.has(id)) continue
          add.push({
            ...blankCandidate(projectId, id, first), name: t.name, email: t.email, phone: t.phone, source: t.source,
            salaryMin: t.salaryMin, salaryMax: t.salaryMax, arrangement: t.arrangement, positionId, notes: t.notes,
            nextStep: opts?.nextStep ?? first?.nextStep ?? '',
          })
        }
        set({ candidates: [...add, ...s.candidates] })
        // The server decides who is already in the project; take its candidates back afterwards.
        if (API_ON && talentIds.length) {
          pushCandidate.fromTalents(projectId, talentIds, positionId, opts, () => {
            void fetchCandidates(projectId).then((list) => useStore.setState((st) => ({ candidates: [...list, ...st.candidates.filter((c) => c.projectId !== projectId)] })))
          })
        }
        return add.length
      },
      importCandidates: (projectId, records, opts) => {
        const s = get()
        const before = { talents: s.talents, candidates: s.candidates, positions: s.positions }
        const stages = stagesOf(s, projectId)
        let talents = [...s.talents]
        let candidates = [...s.candidates]
        const positions = [...s.positions]
        const sum: ImportSummary = { added: 0, updated: 0, skipped: 0, newTalents: 0, newPositions: 0 }
        for (const r of records) {
          let t = findTalent(talents, r)
          if (!t) {
            t = newTalent({ name: r.name, email: r.email, phone: r.phone, source: r.source, skills: r.skills, portfolio: r.portfolio, salaryMin: r.salaryMin, salaryMax: r.salaryMax, arrangement: r.arrangement || 'Any', notes: r.notes })
            talents.push(t)
            sum.newTalents++
          } else {
            const cur = t
            talents = talents.map((x) => (x.id === cur.id ? fillTalent(x, { ...r, arrangement: r.arrangement || 'Any' }) : x))
          }
          let positionId = ''
          if (r.positionTitle) {
            let p = positions.find((x) => x.projectId === projectId && x.title.toLowerCase() === r.positionTitle.toLowerCase())
            if (!p && opts.createPositions) {
              p = { id: mkId('pos-'), projectId, title: r.positionTitle, department: '', level: 'Mid', headcount: 1, status: 'open', arrangement: 'Any', salaryMin: null, salaryMax: null, description: '', requirements: '', questions: [] }
              positions.push(p)
              sum.newPositions++
            }
            positionId = p?.id ?? ''
          }
          const stage = stages.find((x) => x.id === r.stage) ?? stages[0]
          const rounds: Candidate['rounds'] = {}
          for (const [k, v] of Object.entries(r.rounds)) rounds[k] = { ...emptyRound(), ...Object.fromEntries(Object.entries(v).filter(([, x]) => x)) }
          const existing = candidates.find((c) => c.projectId === projectId && c.talentId === t!.id)
          if (existing) {
            if (opts.onDuplicate === 'skip') { sum.skipped++; continue }
            candidates = candidates.map((c) => c.id !== existing.id ? c : {
              ...c,
              name: r.name || c.name, email: r.email || c.email, phone: r.phone || c.phone, source: r.source || c.source,
              positionId: positionId || c.positionId,
              screeningScore: r.score ?? c.screeningScore,
              screeningResult: r.score == null ? c.screeningResult : r.score >= 65 ? 'pass' : 'fail',
              salaryMin: r.salaryMin ?? c.salaryMin, salaryMax: r.salaryMax ?? c.salaryMax,
              arrangement: r.arrangement || c.arrangement, stage: r.stage || c.stage, nextStep: r.nextStep || c.nextStep,
              owner: r.owner || c.owner, notes: r.notes || c.notes, archived: r.archived || c.archived,
              rounds: { ...c.rounds, ...rounds },
            })
            sum.updated++
            continue
          }
          candidates.unshift({
            ...blankCandidate(projectId, t.id, stage), name: r.name, email: r.email, phone: r.phone, source: r.source || 'Import',
            positionId, screeningScore: r.score, screeningResult: r.score == null ? 'pending' : r.score >= 65 ? 'pass' : 'fail',
            salaryMin: r.salaryMin, salaryMax: r.salaryMax, arrangement: r.arrangement || 'Any',
            nextStep: r.nextStep || stage?.nextStep || '', owner: r.owner || 'Sari', appliedAt: r.appliedAt || today(),
            archived: r.archived, notes: r.notes, rounds,
          })
          sum.added++
        }
        set({ talents, candidates, positions })
        if (API_ON) {
          const ids = <T extends { id: string }>(l: T[]) => new Map(l.map((x) => [x.id, x]))
          const bt = ids(before.talents), bc = ids(before.candidates), bp = ids(before.positions)
          pushImport({
            positions: positions.filter((p) => !bp.has(p.id)),
            talents: { create: talents.filter((t) => !bt.has(t.id)), update: talents.filter((t) => bt.has(t.id) && bt.get(t.id) !== t) },
            candidates: { create: candidates.filter((c) => !bc.has(c.id)), update: candidates.filter((c) => bc.has(c.id) && bc.get(c.id) !== c), before: bc },
          }, () => undefined)
        }
        return sum
      },
      importTalents: (records) => {
        const beforeTalents = get().talents
        let talents = [...get().talents]
        const sum: ImportSummary = { added: 0, updated: 0, skipped: 0, newTalents: 0, newPositions: 0 }
        for (const r of records) {
          const t = findTalent(talents, r)
          if (t) {
            talents = talents.map((x) => (x.id === t.id ? { ...fillTalent(x, { ...r, arrangement: r.arrangement || 'Any' }), notes: x.notes || r.notes } : x))
            sum.updated++
          } else {
            talents.unshift(newTalent({ name: r.name, email: r.email, phone: r.phone, source: r.source, skills: r.skills, portfolio: r.portfolio, salaryMin: r.salaryMin, salaryMax: r.salaryMax, arrangement: r.arrangement || 'Any', notes: r.notes }))
            sum.added++
            sum.newTalents++
          }
        }
        set({ talents })
        if (API_ON) {
          const bt = new Map(beforeTalents.map((t) => [t.id, t]))
          void pushImport({ positions: [], talents: { create: talents.filter((t) => !bt.has(t.id)), update: talents.filter((t) => bt.has(t.id) && bt.get(t.id) !== t) }, candidates: { create: [], update: [], before: new Map() } }, () => undefined)
        }
        return sum
      },

      addPosition: (projectId) => {
        const id = mkId('pos-')
        const position: Position = {
          id, projectId, title: 'New position', department: '', level: 'Mid', headcount: 1, status: 'draft',
          arrangement: 'Hybrid', salaryMin: null, salaryMax: null, description: '', requirements: '', questions: [],
        }
        set((s) => ({ positions: [...s.positions, position] }))
        if (API_ON) pushPosition.create(position)
        return id
      },
      updatePosition: (id, patch) => {
        set((s) => ({ positions: s.positions.map((p) => (p.id === id ? { ...p, ...patch } : p)) }))
        if (API_ON) pushPosition.update(id, patch)
      },
      // Candidates keep their row (just without a position); share links stop pointing at it.
      deletePosition: (id) => {
        if (API_ON) pushPosition.remove(id)
        set((s) => ({
          positions: s.positions.filter((p) => p.id !== id),
          candidates: s.candidates.map((c) => (c.positionId === id ? { ...c, positionId: '' } : c)),
          // An empty list means "all positions": a link limited to only this position is switched off instead of opening up.
          shares: s.shares.map((x) => { if (!x.positionIds.includes(id)) return x; const positionIds = x.positionIds.filter((p) => p !== id); return { ...x, positionIds, enabled: x.enabled && positionIds.length > 0 } }),
        }))
      },
      upsertQuestion: (pid, q) => {
        set((s) => ({
          positions: s.positions.map((p) =>
            p.id !== pid
              ? p
              : { ...p, questions: p.questions.some((x) => x.id === q.id) ? p.questions.map((x) => (x.id === q.id ? q : x)) : [...p.questions, q] },
          ),
        }))
        if (API_ON) pushPosition.questions(pid, get().positions.find((p) => p.id === pid)?.questions ?? [], applyServerPosition)
      },
      deleteQuestion: (pid, qid) => {
        set((s) => ({
          positions: s.positions.map((p) => (p.id === pid ? { ...p, questions: p.questions.filter((q) => q.id !== qid) } : p)),
        }))
        if (API_ON) pushPosition.questions(pid, get().positions.find((p) => p.id === pid)?.questions ?? [], applyServerPosition)
      },

      addJobRole: (r) => {
        const title = r.title.trim().replace(/\s+/g, ' ')
        const dup = findRole(get().jobRoles, title)
        if (dup || !title || roleKey(title) === roleKey(PLACEHOLDER_TITLE)) return dup?.id ?? '' // never catalog the "New position" placeholder
        const s0 = get()
        const role: JobRole = {
          id: mkId('jr-'), department: '', level: '', description: '', createdAt: new Date().toISOString(),
          createdBy: s0.users.find((u) => u.id === s0.currentUserId)?.name ?? '', ...r, title,
        }
        set((s) => ({ jobRoles: [...s.jobRoles, role] }))
        if (API_ON) pushJobRole.create(role)
        return role.id
      },
      updateJobRole: (id, patch) => {
        const p = typeof patch.title === 'string' ? { ...patch, title: patch.title.trim().replace(/\s+/g, ' ') } : patch
        set((s) => ({ jobRoles: s.jobRoles.map((r) => (r.id === id ? { ...r, ...p } : r)) }))
        if (API_ON) pushJobRole.update(id, p)
      },
      deleteJobRole: (id) => {
        set((s) => ({ jobRoles: s.jobRoles.filter((r) => r.id !== id) }))
        if (API_ON) pushJobRole.remove(id)
      },

      updateRole: (id, patch) => set((s) => ({ roles: s.roles.map((r) => (r.id === id ? { ...r, ...patch } : r)) })),
      togglePermission: (roleId, p) =>
        set((s) => ({
          roles: s.roles.map((r) => (r.id === roleId ? { ...r, permissions: { ...r.permissions, [p]: !r.permissions[p] } } : r)),
        })),
      addRole: (name) =>
        set((s) => ({
          roles: [
            ...s.roles,
            { id: 'r-' + nanoid(5), name, description: '', permissions: Object.fromEntries(Object.keys(s.roles[0].permissions).map((k) => [k, false])) as Role['permissions'] },
          ],
        })),
      // Built-in roles and roles still in use are kept.
      deleteRole: (id) => set((s) => (ROLES.some((r) => r.id === id) || s.users.some((u) => u.roleId === id) ? {} : { roles: s.roles.filter((r) => r.id !== id) })),
      addUser: (u) => set((s) => ({ users: [...s.users, u] })),
      // Never remove the signed-in user or the last active admin; either would lock everybody out.
      deleteUser: (id) =>
        set((s) => {
          const u = s.users.find((x) => x.id === id)
          const admins = s.users.filter((x) => x.roleId === 'r-admin' && (!x.status || x.status === 'active'))
          if (!u || id === s.currentUserId || (u.roleId === 'r-admin' && admins.length <= 1)) return {}
          return { users: s.users.filter((x) => x.id !== id) }
        }),
      updateUser: (id, patch) => set((s) => ({ users: s.users.map((u) => (u.id === id ? { ...u, ...patch } : u)) })),

      addShare: (sh) => {
        const id = nanoid(10)
        set((s) => ({ shares: [...s.shares, { ...sh, id, createdAt: today(), views: 0 }] }))
        return id
      },
      updateShare: (id, patch) => set((s) => ({ shares: s.shares.map((x) => (x.id === id ? { ...x, ...patch } : x)) })),
      deleteShare: (id) => set((s) => ({ shares: s.shares.filter((x) => x.id !== id) })),
      bumpShare: (id) => set((s) => ({ shares: s.shares.map((x) => (x.id === id ? { ...x, views: x.views + 1 } : x)) })),
      // Keep whoever is signed in; registered users are re-added so nobody gets locked out.
      reset: () => set((s) => ({ ...seed(), currentUserId: s.currentUserId, users: [...USERS, ...s.users.filter((u) => !USERS.some((d) => d.id === u.id))] })),
    }),
    // Bump `version` and extend `migrate` when the shape changes; do not rename the key (that orphans people's data).
    { name: 'hiring-pipeline-v8', storage: appStorage, version: 11, migrate: (persisted, version) => {
      const v9 = (version < 9 ? migrateV9(persisted) : persisted) as Record<string, unknown>
      const v10 = version < 10 ? migrateV10(v9) : v9
      return (version < 11 ? migrateV11(v10) : v10) as unknown as State // never re-add roles someone deleted
    } },
  ),
)

// Microsoft settings belong to the signed-in account. When the account changes, load that person's own
// settings and drop the previous person's Microsoft sign-in from this tab.
let msSaveHook: (cfg: MsConfig) => void = () => {}
/** Lets the API layer persist the signed-in user's Microsoft settings (set by src/api/account.ts). */
export const onMsConfigSaved = (fn: (cfg: MsConfig) => void) => { msSaveHook = fn }
function msConfigSaved(cfg: MsConfig) { msSaveHook(cfg) }
{
  const s = useStore.getState()
  // One-time adoption: settings saved before they were per account belong to whoever is signed in now.
  if (!s.msConfigs[s.currentUserId]) useStore.setState({ msConfigs: { ...s.msConfigs, [s.currentUserId]: s.msConfig } })
  useStore.setState({ msConfig: withMsDefaults(useStore.getState().msConfig) })
  let lastUser = s.currentUserId
  useStore.subscribe((st) => {
    if (st.currentUserId === lastUser) return
    lastUser = st.currentUserId
    forgetMicrosoft()
    useStore.setState({ msConfig: withMsDefaults(st.msConfigs[st.currentUserId]) })
  })
}

export function useCurrentUser() {
  const user = useStore((s) => s.users.find((u) => u.id === s.currentUserId)!)
  const role = useStore((s) => s.roles.find((r) => r.id === user.roleId)!)
  return { user, role }
}

/** Safe without a signed-in user (someone who opened a share link): then nothing is allowed. */
export function useCan() {
  const role = useStore((s) => { const u = s.users.find((x) => x.id === s.currentUserId); return u && s.roles.find((r) => r.id === u.roleId) })
  return (p: Permission) => !!role?.permissions[p]
}
