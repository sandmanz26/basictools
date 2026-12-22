import { describe, expect, it } from 'vitest'
import { toSharedView } from './share'

describe('shared view', () => {
  it('fills what the server keeps back with blanks', () => {
    const v = toSharedView({ label: 'x', view: 'table', showSalary: false, showContact: false, project: { name: 'P', stages: [] }, positions: [{ id: 'p', title: 'Dev' }], candidates: [{ id: 'c', name: 'A', positionId: null, rounds: { hr: { date: '2026-12-01', time: '', result: 'pass' } } }] })
    expect(v.candidates[0]).toMatchObject({ name: 'A', positionId: '', email: '', notes: '', source: '', salaryMin: null, archived: false })
    expect(v.candidates[0].rounds.hr).toMatchObject({ result: 'pass', interviewer: '', notes: '' })
    expect(v.positions[0]).toMatchObject({ title: 'Dev', salaryMin: null })
  })
})
