// Company role catalog helpers (pure, no store access so they can be unit tested and used by the persist migration).
import type { JobRole, Position } from '@/types'

/** Titles compare case- and space-insensitively ("  qa engineer" is "QA Engineer"). */
export const roleKey = (title: string) => title.trim().replace(/\s+/g, ' ').toLowerCase()

/** The placeholder title a freshly added position gets; never worth putting in the catalog. */
export const PLACEHOLDER_TITLE = 'New position'

export const findRole = (roles: JobRole[], title: string) => {
  const k = roleKey(title)
  return k ? roles.find((r) => roleKey(r.title) === k) : undefined
}

/**
 * Catalog entries for position titles that are not in the catalog yet (one per distinct title, first position wins
 * for department and level). Used for the demo seed and to backfill people's saved data.
 */
export function rolesFromPositions(positions: Pick<Position, 'title' | 'department' | 'level'>[], existing: JobRole[], mkId: () => string, now = new Date().toISOString()): JobRole[] {
  const seen = new Set(existing.map((r) => roleKey(r.title)))
  const out: JobRole[] = []
  for (const p of positions) {
    const k = roleKey(p.title ?? '')
    if (!k || k === roleKey(PLACEHOLDER_TITLE) || seen.has(k)) continue
    seen.add(k)
    out.push({ id: mkId(), title: p.title.trim().replace(/\s+/g, ' '), department: p.department ?? '', level: p.level ?? '', description: '', createdAt: now, createdBy: '' })
  }
  return out
}

/** How the catalog is used: projects and positions per title (open ones counted separately). */
export function roleUsage(positions: Pick<Position, 'title' | 'projectId' | 'status'>[]) {
  const m = new Map<string, { projects: Set<string>; positions: number; open: number }>()
  for (const p of positions) {
    const k = roleKey(p.title)
    if (!k) continue
    const u = m.get(k) ?? { projects: new Set<string>(), positions: 0, open: 0 }
    u.projects.add(p.projectId)
    u.positions++
    if (p.status === 'open') u.open++
    m.set(k, u)
  }
  return (title: string) => {
    const u = m.get(roleKey(title))
    return { projects: u?.projects.size ?? 0, positions: u?.positions ?? 0, open: u?.open ?? 0 }
  }
}
