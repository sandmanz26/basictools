import { useStore } from '@/store'
import { fetchCandidates, fetchJobRoles, fetchPositions, fetchProjects, fetchStatuses, fetchTalents } from './hr'
import { flushAll, newId } from './sync'
import { clearShared, hydrateShared } from './hydrateShared'
import { rolesFromPositions } from '@/lib/jobRoles'
import { setResync } from './status'
import { ApiError } from './client'

/** Someone without HR access gets 403 on these lists: that just means an empty list for them. */
const orEmpty = <T>(p: Promise<T[]>): Promise<T[]> => p.catch((e) => { if (e instanceof ApiError && e.status === 403) return []; throw e })

/** Replace projects, positions, talents and candidates in the store with what the server has. */
export async function hydrateHr(): Promise<void> {
  flushAll()
  // Role catalog: a server without /job-roles yet (null) gets a catalog built from the position titles, for display.
  const [projects, talents, statuses, jobRoles] = await Promise.all([fetchProjects(), orEmpty(fetchTalents()), fetchStatuses().catch(() => null), orEmpty(fetchJobRoles()).catch(() => null)])
  const perProject = await Promise.all(projects.map(async (p) => [await orEmpty(fetchPositions(p.id)), await orEmpty(fetchCandidates(p.id))] as const))
  const positions = perProject.flatMap(([pos]) => pos)
  useStore.setState((s) => {
    const files = new Map(s.projects.map((p) => [p.id, p.files]))
    const merged = projects.map((p) => (files.get(p.id) ? { ...p, files: files.get(p.id) } : p))
    const active = merged.some((p) => p.id === s.activeProjectId) ? s.activeProjectId : (merged.find((p) => p.status === 'active') ?? merged[0])?.id ?? ''
    return {
      projects: merged,
      positions,
      candidates: perProject.flatMap(([, c]) => c),
      talents,
      ...(statuses ? { statuses } : {}),
      jobRoles: jobRoles ?? rolesFromPositions(positions, [], newId),
      activeProjectId: active,
    }
  })
}

/** Forget the cached HR data (sign-out, or before the first load after sign-in). */
export const clearHr = () => useStore.setState({ projects: [], positions: [], candidates: [], talents: [], jobRoles: [], activeProjectId: '' })

/** Everything the server keeps: projects and HR, then leads and billing. */
export async function hydrateAll(): Promise<void> {
  const r = await Promise.allSettled([hydrateHr(), hydrateShared()])
  const bad = r.find((x) => x.status === 'rejected')
  if (bad) throw bad.reason
}
export const clearAll = () => { clearHr(); clearShared() }

setResync(hydrateAll)
