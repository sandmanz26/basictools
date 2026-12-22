import { describe, expect, it } from 'vitest'
import { findRole, roleKey, roleUsage, rolesFromPositions } from './jobRoles'
import type { JobRole } from '@/types'

const role = (title: string): JobRole => ({ id: title, title, department: '', level: '', description: '', createdAt: '', createdBy: '' })

describe('job role catalog', () => {
  it('compares titles ignoring case and extra spaces', () => {
    expect(roleKey('  QA   Engineer ')).toBe('qa engineer')
    expect(findRole([role('QA Engineer')], 'qa engineer')?.id).toBe('QA Engineer')
    expect(findRole([role('QA Engineer')], '   ')).toBeUndefined()
  })

  it('backfills one role per distinct title, skipping blanks, the placeholder and titles already in the catalog', () => {
    let n = 0
    const out = rolesFromPositions(
      [
        { title: 'Frontend Engineer', department: 'Eng', level: 'Mid' },
        { title: 'frontend engineer', department: 'Other', level: 'Senior' },
        { title: 'New position', department: '', level: 'Mid' },
        { title: '  ', department: '', level: '' },
        { title: 'QA Engineer', department: 'Eng', level: 'Mid' },
        { title: 'Designer', department: 'Design', level: 'Junior' },
      ],
      [role('qa engineer')],
      () => 'id' + ++n,
      '2026-01-01T00:00:00.000Z',
    )
    expect(out.map((r) => [r.id, r.title, r.department, r.level])).toEqual([
      ['id1', 'Frontend Engineer', 'Eng', 'Mid'],
      ['id2', 'Designer', 'Design', 'Junior'],
    ])
  })

  it('counts projects, positions and open positions per title', () => {
    const use = roleUsage([
      { title: 'Dev', projectId: 'p1', status: 'open' },
      { title: 'dev', projectId: 'p1', status: 'closed' },
      { title: 'Dev', projectId: 'p2', status: 'open' },
    ])
    expect(use('DEV')).toEqual({ projects: 2, positions: 3, open: 2 })
    expect(use('Nobody')).toEqual({ projects: 0, positions: 0, open: 0 })
  })
})
