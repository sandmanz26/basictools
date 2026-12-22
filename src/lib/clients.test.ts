import { describe, expect, it } from 'vitest'
import { groupClients, NONE } from '@/lib/clients'
import { needsClockIn, DEFAULT_RULES } from '@/lib/attendance'
import type { Invoice, Project } from '@/types'

const proj = (id: string, client: string, contact = ''): Project => ({
  id, name: id, description: '', status: 'active', createdAt: '2026-12-01', stages: [], pmStages: [],
  info: { client, stakeholders: contact ? [{ id: 's', name: 'Budi', role: '', influence: 'low', contact }] : [] } as unknown as Project['info'],
  pmFeatures: {} as Project['pmFeatures'],
})

describe('groupClients', () => {
  it('groups case-insensitively, collects invoices and contacts, puts "no client" last', () => {
    const rows = groupClients(
      [proj('a', 'Accurate', 'budi@acc.id'), proj('b', ' accurate '), proj('c', ''), proj('d', 'Bank X')],
      [{ id: 'i1', projectId: 'b', clientEmail: 'ap@acc.id' } as Invoice],
    )
    expect(rows.map((r) => r.name)).toEqual(['Accurate', 'Bank X', NONE])
    expect(rows[0].projects.map((p) => p.id)).toEqual(['a', 'b'])
    expect(rows[0].invoices).toHaveLength(1)
    expect(rows[0].contacts).toEqual(['Budi <budi@acc.id>', 'ap@acc.id'])
  })
})

describe('needsClockIn', () => {
  const R = DEFAULT_RULES // Asia/Jakarta, 09:00 + 15 min, Mon–Fri
  const at = (iso: string) => new Date(iso)
  it('nudges on a workday after start + grace with nothing recorded', () => {
    expect(needsClockIn(R, at('2026-12-21T02:20:00Z'), null, false)).toBe(true) // Mon 09:20 WIB
    expect(needsClockIn(R, at('2026-12-21T02:10:00Z'), null, false)).toBe(false) // 09:10, still in grace
  })
  it('stays quiet when clocked in, already worked, or on the weekend', () => {
    expect(needsClockIn(R, at('2026-12-21T03:00:00Z'), { id: 'x' }, false)).toBe(false)
    expect(needsClockIn(R, at('2026-12-21T03:00:00Z'), null, true)).toBe(false)
    expect(needsClockIn(R, at('2026-12-20T03:00:00Z'), null, false)).toBe(false) // Sunday
  })
})
