import { describe, expect, it } from 'vitest'
import { ROLES } from '@/data/mock'
import { canOpen } from './access'

const opens = (name: string, path: string) => { const r = ROLES.find((x) => x.name === name)!; return canOpen((p) => !!r.permissions[p], path) }

describe('HR and PM only open their own module', () => {
  it('HR Recruiter', () => {
    for (const p of ['/hr', '/hr/positions', '/hr/sharing', '/hr/settings', '/talent', '/company/roles', '/company/projects', '/attendance']) expect(opens('HR Recruiter', p), p).toBe(true)
    for (const p of ['/pm', '/pm/info', '/pm/finance', '/pm/invoices', '/projects', '/company/clients', '/mkt']) expect(opens('HR Recruiter', p), p).toBe(false)
  })
  it('Project Manager', () => {
    for (const p of ['/pm', '/pm/info', '/pm/finance', '/projects', '/company/projects', '/company/clients', '/attendance']) expect(opens('Project Manager', p), p).toBe(true)
    for (const p of ['/hr', '/hr/positions', '/hr/sharing', '/talent', '/company/roles', '/mkt']) expect(opens('Project Manager', p), p).toBe(false)
  })
})
