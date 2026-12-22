import { describe, expect, it } from 'vitest'
import { googleCalendarLink, localRange, nearestDayChoice, outlookWebLink, reminderFromAgenda, reminderFromInvoice, reminderFromSchedule, reminderToGraphEvent, reminderToIcs, type Reminder } from '@/lib/calendarReminder'
import { icsEscape, icsFold } from '@/lib/ics'
import type { AgendaItem } from '@/lib/billing'
import type { Invoice, Schedule } from '@/types'

const schedule: Schedule = {
  id: 'sc-1', kind: 'receivable', projectId: 'p1', party: 'PT Maju; Jaya', title: 'Monthly fee', amount: 1500000, frequency: 'monthly', day: 25,
  startDate: '2026-01-25', endDate: '', leadDays: 5, termDays: 14, pic: 'Rina', notes: '', active: true, currency: 'IDR',
}

const invoice: Invoice = {
  id: 'inv1', projectId: 'p1', number: 'INV-2026-007', clientName: 'PT Maju', clientEmail: 'ap@maju.co.id', issueDate: '2026-12-01', dueDate: '2026-12-31',
  items: [{ id: 'a', description: 'Fee', qty: 1, unitPrice: 1000000 }], taxPct: 11, status: 'sent', notes: '', sentAt: '', currency: 'IDR',
}

const base: Reminder = { uid: 'x@hireflow', date: '2026-12-31', title: 'Pay bill: Vendor, Inc', details: 'Line 1\nLine 2', daysBefore: 3, time: '09:00', durationMin: 30 }

describe('calendar reminders', () => {
  it('snaps lead days to the offered choices', () => {
    expect(nearestDayChoice(5)).toBe(3)
    expect(nearestDayChoice(0)).toBe(0)
    expect(nearestDayChoice(14)).toBe(7)
    expect(nearestDayChoice(undefined)).toBe(0)
  })

  it('builds a reminder from an invoice due date', () => {
    const r = reminderFromInvoice(invoice, 'Website revamp', 3, 'https://app.example.com/')
    expect(r.date).toBe('2026-12-31')
    expect(r.title).toContain('INV-2026-007')
    expect(r.title).toContain('Rp 1.110.000')
    expect(r.details).toContain('Project: Website revamp')
    expect(r.details).toContain('https://app.example.com/pm/invoices?open=inv1')
    expect(r.uid).toBe('inv-inv1@hireflow')
    expect(r.daysBefore).toBe(3)
  })

  it('builds reminders from a schedule occurrence and an agenda row', () => {
    const s = reminderFromSchedule(schedule, '2026-12-25', 'Website revamp')
    expect(s.title).toBe('Release invoice: PT Maju; Jaya – Monthly fee')
    expect(s.daysBefore).toBe(3)
    expect(s.uid).toBe('sc-1-2026-12-25-release@hireflow')
    const item: AgendaItem = { key: 'k', kind: 'collect', date: '2027-01-08', state: 'later', daysLeft: 17, title: 'Monthly fee', party: 'PT Maju', projectId: 'p1', amount: 1500000, currency: 'IDR', pic: 'Rina', schedule, scheduleDate: '2026-12-25' }
    const a = reminderFromAgenda(item, 'Website revamp', 1)
    expect(a.title).toBe('Payment due: PT Maju – Monthly fee')
    expect(a.date).toBe('2027-01-08')
    expect(a.details).toContain('PIC: Rina')
    expect(a.uid).toBe('sc-1-2026-12-25-collect@hireflow')
  })

  it('computes the local time range, crossing midnight', () => {
    expect(localRange(base)).toEqual({ start: '2026-12-31T09:00:00', end: '2026-12-31T09:30:00' })
    expect(localRange({ ...base, time: '23:45' })).toEqual({ start: '2026-12-31T23:45:00', end: '2027-01-01T00:15:00' })
  })

  it('writes a valid single-event .ics with two alarms', () => {
    const ics = reminderToIcs(base, new Date('2026-12-22T01:02:03Z'))
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true)
    expect(ics).toContain('DTSTART:20261231T090000')
    expect(ics).toContain('DTEND:20261231T093000')
    expect(ics).toContain('DTSTAMP:20261222T010203Z')
    expect(ics).toContain('SUMMARY:Pay bill: Vendor\\, Inc')
    expect(ics).toContain('DESCRIPTION:Line 1\\nLine 2')
    expect(ics).toContain('TRIGGER:PT0M')
    expect(ics).toContain('TRIGGER:-P3D')
    expect(ics.match(/BEGIN:VALARM/g)).toHaveLength(2)
    expect(reminderToIcs({ ...base, daysBefore: 0 }).match(/BEGIN:VALARM/g)).toHaveLength(1)
  })

  it('escapes and folds ics text', () => {
    expect(icsEscape('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne')
    const long = 'DESCRIPTION:' + 'x'.repeat(200)
    const folded = icsFold(long)
    expect(folded.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true)
    expect(folded.replace(/\r\n /g, '')).toBe(long)
  })

  it('builds a Graph event body without attendees or a Teams meeting', () => {
    const ev = reminderToGraphEvent(base, 'Asia/Jakarta')
    expect(ev.start).toEqual({ dateTime: '2026-12-31T09:00:00', timeZone: 'Asia/Jakarta' })
    expect(ev.end.dateTime).toBe('2026-12-31T09:30:00')
    expect(ev.isReminderOn).toBe(true)
    expect(ev.reminderMinutesBeforeStart).toBe(3 * 1440)
    expect(ev.showAs).toBe('free')
    expect(ev.categories).toEqual(['Billing'])
    expect(ev.attendees).toEqual([])
    expect(ev.isOnlineMeeting).toBe(false)
  })

  it('builds Outlook web and Google Calendar links', () => {
    const o = new URL(outlookWebLink(base))
    expect(o.origin + o.pathname).toBe('https://outlook.office.com/calendar/deeplink/compose')
    expect(o.searchParams.get('subject')).toBe(base.title)
    expect(o.searchParams.get('startdt')).toMatch(/^2026-12-31T09:00:00[+-]\d\d:\d\d$/)
    const g = new URL(googleCalendarLink(base, 'Asia/Jakarta'))
    expect(g.searchParams.get('action')).toBe('TEMPLATE')
    expect(g.searchParams.get('dates')).toBe('20261231T090000/20261231T093000')
    expect(g.searchParams.get('ctz')).toBe('Asia/Jakarta')
  })
})
