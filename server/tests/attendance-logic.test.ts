import { describe, expect, it } from 'vitest'
import { buildReport, isStale, localDate, type Rules, type Session } from '../src/modules/attendance/logic.js'

const rules: Rules = { timeZone: 'Asia/Jakarta', workStart: '09:00', graceMinutes: 15, workHours: 8, maxShiftHours: 16, workDays: [1, 2, 3, 4, 5] }
// Jakarta is UTC+7: 09:00 local = 02:00Z.
const s = (id: string, inZ: string, outZ: string | null, status: Session['status'] = outZ ? 'closed' : 'open'): Session => ({ id, userId: 'u', clockIn: inZ, clockOut: outZ, status })
const NOW = new Date('2026-12-18T12:00:00Z') // Friday 19:00 Jakarta

describe('attendance rules', () => {
  it('uses the local date, so a 06:30 Jakarta clock-in belongs to that day, not the UTC day before', () => {
    expect(localDate('2026-12-14T23:30:00Z', 'Asia/Jakarta')).toBe('2026-12-15')
  })

  it('on time, late within grace, late, short day and overtime', () => {
    const { days } = buildReport([
      s('a', '2026-12-14T02:00:00Z', '2026-12-14T10:00:00Z'), // Mon 09:00-17:00, exactly 8h
      s('b', '2026-12-15T02:10:00Z', '2026-12-15T10:30:00Z'), // Tue 09:10 within grace
      s('c', '2026-12-16T02:40:00Z', '2026-12-16T08:00:00Z'), // Wed 09:40 late, 5h20 short
      s('d', '2026-12-17T01:30:00Z', '2026-12-17T12:30:00Z'), // Thu 08:30-19:30 = 11h, 3h overtime
    ], ['u'], '2026-12-14', '2026-12-17', rules, NOW)
    const by = Object.fromEntries(days.map((d) => [d.date, d]))
    expect(by['2026-12-14']).toMatchObject({ late: false, short: false, workedMinutes: 480, overtimeMinutes: 0 })
    expect(by['2026-12-15']).toMatchObject({ late: false, lateMinutes: 0 })
    expect(by['2026-12-16']).toMatchObject({ late: true, lateMinutes: 40, short: true, workedMinutes: 320 })
    expect(by['2026-12-17']).toMatchObject({ overtimeMinutes: 180 })
  })

  it('counts absent work days, not weekends or days still to come', () => {
    const { days, summary } = buildReport([s('a', '2026-12-14T02:00:00Z', '2026-12-14T10:00:00Z')], ['u'], '2026-12-12', '2026-12-25', rules, NOW)
    expect(days.find((d) => d.date === '2026-12-13')?.status).toBe('day_off') // Sunday
    expect(days.find((d) => d.date === '2026-12-15')?.status).toBe('absent')
    expect(days.some((d) => d.date === '2026-12-21')).toBe(false) // future
    expect(summary[0]).toMatchObject({ presentDays: 1, absentDays: 3 }) // Tue, Wed, Thu; Fri is today and not over
  })

  it('does not count absences before attendance began for that person', () => {
    const { summary } = buildReport([], ['u'], '2026-12-07', '2026-12-17', rules, NOW, { u: '2026-12-16' })
    expect(summary[0]?.absentDays).toBe(2) // Wed 16 and Thu 17 only
  })

  it('missed clock-outs count no hours and are flagged; a stale open session counts as missed', () => {
    const { days, summary } = buildReport([
      s('m', '2026-12-15T02:00:00Z', null, 'missed'),
      s('o', '2026-12-16T02:00:00Z', null, 'open'), // still open 2 days later
    ], ['u'], '2026-12-15', '2026-12-16', rules, NOW)
    expect(days.every((d) => d.missingOut && d.workedMinutes === 0 && !d.short)).toBe(true)
    expect(summary[0]?.missingOut).toBe(2)
    expect(isStale(s('x', '2026-12-18T01:00:00Z', null), rules, NOW)).toBe(false)
    expect(isStale(s('y', '2026-12-17T01:00:00Z', null), rules, NOW)).toBe(true)
  })

  it('adds up several sessions in a day (break) and counts an open one as working, not short', () => {
    const { days } = buildReport([
      s('a', '2026-12-18T02:00:00Z', '2026-12-18T05:00:00Z'),
      s('b', '2026-12-18T06:00:00Z', null),
    ], ['u'], '2026-12-18', '2026-12-18', rules, NOW)
    expect(days[0]).toMatchObject({ sessions: 2, status: 'working', short: false, workedMinutes: 180 + 360 })
  })
})
