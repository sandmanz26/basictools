// Share links over the API. The page a client opens gets only what the server sends for that link; nothing is filtered in the browser.
import type { Candidate, Position, ShareLink, Stage } from '@/types'
import { api, del, get, patch, post } from './client'
import type { Rec } from './sync'

/** A link as the management screen needs it. The password itself is never sent back, only whether there is one. */
export interface ShareRow extends Omit<ShareLink, 'password'> { token: string; hasPassword: boolean }
export type ShareInput = Pick<ShareLink, 'label' | 'access' | 'view' | 'showSalary' | 'showContact'> & { password?: string }
export type SharePatch = Partial<ShareInput & Pick<ShareLink, 'enabled' | 'positionIds'>>
export const MIN_SHARE_PASSWORD = 6

export const listShares = async (projectId: string) => (await get<{ data: ShareRow[] }>(`/projects/${projectId}/share-links`)).data
export const createShare = (projectId: string, b: ShareInput) => post<ShareRow>(`/projects/${projectId}/share-links`, { ...b, password: b.access === 'password' ? b.password : undefined })
export const updateShare = (id: string, b: SharePatch) => patch<ShareRow>(`/share-links/${id}`, b)
export const removeShare = (id: string) => del(`/share-links/${id}`)

export interface SharedView { projectName: string; view: ShareLink['view']; showSalary: boolean; showContact: boolean; stages: Stage[]; positions: Position[]; candidates: Candidate[] }

/** Fill the fields the server keeps internal (notes, source, score...) with blanks so the normal pipeline view can show the rest. */
export function toSharedView(r: Rec): SharedView {
  const project = r.project as { name: string; stages: Stage[] }
  return {
    projectName: project.name, stages: project.stages, view: r.view as ShareLink['view'], showSalary: !!r.showSalary, showContact: !!r.showContact,
    positions: (r.positions as Rec[]).map((p) => ({ projectId: '', headcount: 1, salaryMin: null, salaryMax: null, description: '', requirements: '', questions: [], ...p }) as unknown as Position),
    candidates: (r.candidates as Rec[]).map((c) => ({
      projectId: '', talentId: '', email: '', phone: '', source: '', screeningScore: null, salaryMin: null, salaryMax: null, archived: false, rejectReason: '', notes: '',
      ...c, positionId: c.positionId ?? '',
      rounds: Object.fromEntries(Object.entries(c.rounds as Record<string, Rec>).map(([k, x]) => [k, { interviewer: '', notes: '', ...x }])),
    }) as unknown as Candidate),
  }
}
/** Open a link as a visitor: no session is sent. */
export const openShare = async (token: string, password?: string) => toSharedView(await api<Rec>('POST', `/public/share/${encodeURIComponent(token)}`, password ? { password } : {}, { auth: false }))
