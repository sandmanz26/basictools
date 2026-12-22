import type { Permission } from '@/types'

/**
 * Who may open which page. A page opens when the role has ANY of the listed permissions;
 * otherwise the page is locked (see <Locked/>). Longest matching prefix wins.
 */
export const ROUTE_ACCESS: Record<string, Permission[]> = {
  '/projects': ['module.hr', 'module.pm'],
  '/company/projects': ['projects.manage', 'module.hr', 'module.pm'],
  '/company/clients': ['projects.manage', 'module.pm', 'pm.invoice'],
  '/company/roles': ['positions.edit', 'module.hr', 'module.pm'],

  '/talent': ['module.hr'],
  '/hr': ['module.hr'],
  '/hr/sharing': ['share.manage'],
  '/hr/settings': ['projects.manage'],

  '/pm': ['module.pm'],
  '/pm/budget': ['pm.edit', 'pm.invoice'],
  '/pm/billing': ['pm.invoice'],
  '/pm/finance': ['pm.edit', 'pm.invoice'],
  '/pm/bills': ['pm.invoice'],
  '/pm/invoices': ['pm.invoice'],
  '/pm/settings': ['pm.edit'],

  '/mkt': ['module.mkt'],
  '/mkt/settings': ['mkt.edit'],
  '/mkt/test': ['mkt.send'],
  '/mkt/meetings': ['mkt.send'],
}

export function requiredFor(path: string): Permission[] | null {
  const key = Object.keys(ROUTE_ACCESS)
    .filter((k) => path === k || path.startsWith(k + '/'))
    .sort((a, b) => b.length - a.length)[0]
  return key ? ROUTE_ACCESS[key] : null
}

export const canOpen = (can: (p: Permission) => boolean, path: string) => {
  const need = requiredFor(path)
  return !need || need.some(can)
}

/** First page the role may open, used for the landing redirect. */
export function homeFor(_can?: (p: Permission) => boolean) {
  return '/home'
}

/** PM pages that cover every project (no project picker). */
const PM_COMPANY_WIDE = ['/pm/billing', '/pm/finance', '/pm/bills']

/** Pages that work on the selected project (they show the project picker). Home pages, the project list, billing and finance do not. */
export const needsProject = (path: string) =>
  path === '/hr' || path.startsWith('/hr/') || (path.startsWith('/pm/') && !PM_COMPANY_WIDE.includes(path))

