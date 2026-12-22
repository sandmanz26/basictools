import { fmtMoney } from '@/lib/money'
import type { Project, Schedule } from '@/types'
import { repeatLabel } from '@/lib/billing'

/** RFC 5545 TEXT escaping: backslash, semicolon, comma and line breaks. */
export const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
const esc = icsEscape
/** yyyy-mm-dd → yyyymmdd */
export const icsDate = (d: string) => d.replace(/-/g, '')
const compact = icsDate
/** DTSTAMP value (UTC, no milliseconds). */
export const icsStamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')

/** Fold content lines longer than 75 octets (RFC 5545 §3.1); continuation lines start with a space. */
export function icsFold(line: string): string {
  const bytes = new TextEncoder().encode(line)
  if (bytes.length <= 75) return line
  const out: string[] = []
  let cur = ''
  let size = 0
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length
    if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ''; size = 0 }
    cur += ch
    size += n
  }
  out.push(cur)
  return out.join('\r\n ')
}

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

/** First calendar date on/after `start` that matches the schedule (RFC 5545 needs DTSTART to be an actual occurrence). */
function firstDate(s: Schedule, occ: string | undefined): string {
  return occ ?? s.startDate
}

/**
 * Day of month like the app does it: 0 = last day; 29–31 fall back to the month's last day when the month is shorter
 * (calendars would otherwise skip e.g. February). "The last of 28…31 that exists" = BYMONTHDAY list + BYSETPOS=-1.
 */
export function byMonthDay(day: number): string {
  if (day === 0) return 'BYMONTHDAY=-1'
  if (day <= 28) return `BYMONTHDAY=${day}`
  return `BYMONTHDAY=${Array.from({ length: day - 27 }, (_, i) => 28 + i).join(',')};BYSETPOS=-1`
}

function rrule(s: Schedule): string {
  const until = s.endDate ? `;UNTIL=${compact(s.endDate)}` : ''
  switch (s.frequency) {
    case 'weekly': return `FREQ=WEEKLY;BYDAY=${DAYS[s.weekday ?? new Date(s.startDate + 'T00:00:00').getDay()]}${until}`
    case 'biweekly': return `FREQ=WEEKLY;INTERVAL=2;BYDAY=${DAYS[s.weekday ?? new Date(s.startDate + 'T00:00:00').getDay()]}${until}`
    case 'monthly': return `FREQ=MONTHLY;${byMonthDay(s.day)}${until}`
    case 'quarterly': return `FREQ=MONTHLY;INTERVAL=3;${byMonthDay(s.day)}${until}`
    case 'yearly': return `FREQ=YEARLY${until}`
    default: return ''
  }
}

/**
 * Calendar file (.ics) with one repeating all-day event per active schedule and alarms
 * (on the day and N days before), so reminders reach Google / Outlook / Apple Calendar even when this app is closed.
 */
export function schedulesToIcs(list: Schedule[], projects: Project[], firstOccurrence: (s: Schedule) => string): string {
  const stamp = icsStamp()
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ainz Internal Tool//Billing reminders//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Billing reminders']
  for (const s of list.filter((x) => x.active)) {
    const start = firstDate(s, firstOccurrence(s))
    if (!start) continue
    const project = projects.find((p) => p.id === s.projectId)?.name
    const verb = s.kind === 'receivable' ? 'Release invoice' : 'Pay bill'
    const summary = `${verb}: ${[s.party, s.title].filter(Boolean).join(' – ')}`
    const desc = [
      project && `Project: ${project}`, s.amount != null && `Amount: ${fmtMoney(s.amount, s.currency ?? 'IDR')}`, s.pic && `PIC: ${s.pic}`,
      s.frequency !== 'once' && `Repeats: ${repeatLabel(s)}`, s.kind === 'receivable' && `Client pays within ${s.termDays} days`, s.notes,
    ].filter(Boolean).join('\n')
    const next = new Date(start + 'T00:00:00')
    next.setDate(next.getDate() + 1)
    const end = `${next.getFullYear()}${String(next.getMonth() + 1).padStart(2, '0')}${String(next.getDate()).padStart(2, '0')}`
    lines.push(
      'BEGIN:VEVENT', `UID:${s.id}@hireflow`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${compact(start)}`, `DTEND;VALUE=DATE:${end}`,
      ...(rrule(s) ? [`RRULE:${rrule(s)}`] : []), `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc(desc)}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(summary)}`, 'TRIGGER:PT9H', 'END:VALARM', // 09:00 on the day
    )
    if (s.leadDays > 0) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(`In ${s.leadDays} days – ${summary}`)}`, `TRIGGER:-P${s.leadDays - 1}DT15H`, 'END:VALARM') // 09:00, N days before (midnight minus N-1 days and 15 hours)
    lines.push('END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(icsFold).join('\r\n')
}

export function downloadIcs(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}


