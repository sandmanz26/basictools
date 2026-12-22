import { fmtMoney, curOf } from '@/lib/money'
import { KIND_META, addDays, type AgendaItem } from '@/lib/billing'
import { balanceDue, invoiceTotal } from '@/lib/pm'
import { icsDate, icsEscape, icsFold, icsStamp } from '@/lib/ics'
import { billBalance, billNetPayable } from '@/lib/bills'
import type { Bill, Invoice, Schedule } from '@/types'

/**
 * One calendar reminder, independent of where it ends up: Teams/Outlook (Graph), a .ics file for the laptop
 * calendar, or an Outlook web / Google Calendar "new event" link.
 */
export interface Reminder {
  uid: string // stable per item, so re-importing the .ics updates instead of duplicating
  date: string // yyyy-mm-dd the thing is due
  title: string
  details: string // plain text, several lines
  daysBefore: number // extra reminder this many days before (0 = only on the day)
  time: string // 'HH:MM' local start of the event (the reminder pops at this time)
  durationMin: number
}

export const REMINDER_DAY_CHOICES = [0, 1, 3, 7] as const
const DEFAULT_TIME = '09:00'

const pad = (n: number) => String(n).padStart(2, '0')
const verbOf = (k: AgendaItem['kind']) => (k === 'collect' ? 'Payment due' : KIND_META[k].label)

/** Closest choice in REMINDER_DAY_CHOICES (e.g. a schedule's leadDays of 5 → 3). */
export function nearestDayChoice(n: number | undefined | null): number {
  const v = Math.max(0, n ?? 0)
  return [...REMINDER_DAY_CHOICES].reverse().find((c) => c <= v) ?? 0
}

function link(appUrl: string | undefined, path: string) {
  return appUrl ? `Open in HireFlow: ${appUrl.replace(/\/$/, '')}${path}` : ''
}

/** A row of the billing agenda (release an invoice, expect a payment, pay a bill, project start/end). */
/** Default "remind me N days before" for an agenda row: the schedule's lead time is for releasing / paying, not for a payment we wait for. */
export const agendaLeadDays = (it: AgendaItem) => (it.kind === 'collect' ? 1 : it.schedule?.leadDays ?? 1)

export function reminderFromAgenda(it: AgendaItem, projectName = '', daysBefore = agendaLeadDays(it), appUrl?: string): Reminder {
  const who = [it.party, it.title].filter(Boolean).join(' – ') || projectName || 'Billing'
  const details = [
    projectName && `Project: ${projectName}`,
    it.amount != null && `Amount: ${fmtMoney(it.amount, it.currency)}`,
    it.pic && `PIC: ${it.pic}`,
    it.event?.invoiceNo && `Invoice: ${it.event.invoiceNo}`,
    it.kind === 'pay' && it.schedule?.payTo?.bank && `Pay to: ${[it.schedule.payTo.bank, it.schedule.payTo.holder].filter(Boolean).join(' · ')}`,
    it.schedule?.notes,
    link(appUrl, '/pm/billing'),
  ].filter(Boolean).join('\n')
  return {
    uid: `${it.schedule ? `${it.schedule.id}-${it.scheduleDate ?? it.date}` : it.key}-${it.kind}@hireflow`,
    date: it.date, title: `${verbOf(it.kind)}: ${who}`, details, daysBefore: nearestDayChoice(daysBefore), time: DEFAULT_TIME, durationMin: 30,
  }
}

/** One occurrence of a schedule (e.g. its next date). */
export function reminderFromSchedule(s: Schedule, date: string, projectName = '', appUrl?: string): Reminder {
  const verb = s.kind === 'receivable' ? 'Release invoice' : 'Pay bill'
  const details = [
    projectName && `Project: ${projectName}`,
    s.amount != null && `Amount: ${fmtMoney(s.amount, s.currency ?? 'IDR')}`,
    s.pic && `PIC: ${s.pic}`,
    s.kind === 'receivable' && `Client pays within ${s.termDays} days`,
    s.notes,
    link(appUrl, '/pm/billing'),
  ].filter(Boolean).join('\n')
  return {
    uid: `${s.id}-${date}-${s.kind === 'receivable' ? 'release' : 'pay'}@hireflow`,
    date, title: `${verb}: ${[s.party, s.title].filter(Boolean).join(' – ') || 'Billing'}`, details, daysBefore: nearestDayChoice(s.leadDays), time: DEFAULT_TIME, durationMin: 30,
  }
}

/** Follow up an invoice on its due date. */
export function reminderFromInvoice(inv: Invoice, projectName = '', daysBefore = 1, appUrl?: string): Reminder {
  const c = curOf(inv)
  const owed = balanceDue(inv) || invoiceTotal(inv)
  const details = [
    `Invoice: ${inv.number}`,
    inv.clientName && `Client: ${inv.clientName}`,
    projectName && `Project: ${projectName}`,
    `Amount due: ${fmtMoney(owed, c)}`,
    inv.issueDate && `Issued: ${inv.issueDate}`,
    `Due: ${inv.dueDate}`,
    link(appUrl, `/pm/invoices?open=${inv.id}`),
  ].filter(Boolean).join('\n')
  return {
    uid: `inv-${inv.id}@hireflow`,
    date: inv.dueDate, title: `Invoice ${inv.number} due: ${inv.clientName || projectName || 'client'} (${fmtMoney(owed, c)})`,
    details, daysBefore: nearestDayChoice(daysBefore), time: DEFAULT_TIME, durationMin: 30,
  }
}

/** Pay an incoming invoice (vendor bill) on its due date. */
export function reminderFromBill(b: Bill, projectName = '', daysBefore = 3, appUrl?: string): Reminder {
  const c = curOf(b)
  const owed = billBalance(b) || billNetPayable(b)
  const details = [
    `Vendor invoice: ${b.number || '(no number)'}`,
    `Vendor: ${b.vendor}`,
    projectName && `Project: ${projectName}`,
    `Amount to transfer: ${fmtMoney(owed, c)}`,
    b.payTo?.bank && `Pay to: ${[b.payTo.bank, b.payTo.account, b.payTo.holder].filter(Boolean).join(' · ')}`,
    `Due: ${b.dueDate}`,
    link(appUrl, `/pm/bills?open=${b.id}`),
  ].filter(Boolean).join('\n')
  return {
    uid: `bill-${b.id}@hireflow`,
    date: b.dueDate, title: `Pay ${b.vendor}${b.number ? ` ${b.number}` : ''} (${fmtMoney(owed, c)})`,
    details, daysBefore: nearestDayChoice(daysBefore), time: DEFAULT_TIME, durationMin: 30,
  }
}

/** Local wall-clock start/end, 'yyyy-mm-ddTHH:MM:00'. */
export function localRange(r: Reminder): { start: string; end: string } {
  const [h, m] = r.time.split(':').map(Number)
  const startMin = h * 60 + m
  const endMin = startMin + r.durationMin
  const endDate = endMin >= 1440 ? addDays(r.date, 1) : r.date
  const e = endMin % 1440
  return { start: `${r.date}T${pad(h)}:${pad(m)}:00`, end: `${endDate}T${pad(Math.floor(e / 60))}:${pad(e % 60)}:00` }
}

/** "+07:00" style offset of the browser on that local date/time. */
function offsetOf(local: string): string {
  const off = -new Date(local).getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const a = Math.abs(off)
  return `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}

export const browserTimeZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}

/**
 * A single-event calendar file. The time has no zone ("floating"), so it shows at 09:00 wherever the laptop is.
 * Alarms: at the start, and `daysBefore` days earlier at the same time.
 */
export function reminderToIcs(r: Reminder, now = new Date()): string {
  const { start, end } = localRange(r)
  const dt = (s: string) => s.replace(/[-:]/g, '')
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Ainz Internal Tool//Billing reminder//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:${r.uid}`, `DTSTAMP:${icsStamp(now)}`, `DTSTART:${dt(start)}`, `DTEND:${dt(end)}`,
    `SUMMARY:${icsEscape(r.title)}`, `DESCRIPTION:${icsEscape(r.details)}`, 'CATEGORIES:Billing', 'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(r.title)}`, 'TRIGGER:PT0M', 'END:VALARM',
  ]
  if (r.daysBefore > 0) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(`In ${r.daysBefore} day${r.daysBefore === 1 ? '' : 's'} – ${r.title}`)}`, `TRIGGER:-P${r.daysBefore}D`, 'END:VALARM')
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return lines.map(icsFold).join('\r\n')
}

export const icsFileName = (r: Reminder) => `reminder-${icsDate(r.date)}-${r.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}.ics`

/** Body for Graph `POST /me/events`: a private, free-time reminder with no attendees and no Teams meeting. */
export interface GraphReminderEvent {
  subject: string
  body: { contentType: 'text'; content: string }
  start: { dateTime: string; timeZone: string }
  end: { dateTime: string; timeZone: string }
  isReminderOn: true
  reminderMinutesBeforeStart: number
  showAs: 'free'
  categories: string[]
  isOnlineMeeting: false
  attendees: []
  transactionId: string // Graph ignores a repeat POST with the same id, so a double click makes one event
}

export function reminderToGraphEvent(r: Reminder, timeZone = browserTimeZone()): GraphReminderEvent {
  const { start, end } = localRange(r)
  return {
    subject: r.title,
    body: { contentType: 'text', content: r.details },
    start: { dateTime: start, timeZone },
    end: { dateTime: end, timeZone },
    isReminderOn: true,
    // Outlook keeps one reminder per event: the early one when asked for, else at the start.
    reminderMinutesBeforeStart: r.daysBefore * 24 * 60,
    showAs: 'free',
    categories: ['Billing'],
    isOnlineMeeting: false,
    attendees: [],
    transactionId: `${r.uid}|${r.date}|${r.daysBefore}`,
  }
}

/**
 * A reminder whose date has already passed would never ring. Turn it into a follow-up for tomorrow 09:00
 * (today's 09:00 may be over too), and say when it was really due.
 */
export function forUpcoming(r: Reminder, today: string): Reminder {
  if (r.date >= today) return r
  return {
    ...r, uid: r.uid.replace('@', '-followup@'), date: addDays(today, 1), daysBefore: 0,
    title: `Overdue: ${r.title}`, details: [`Was due ${r.date}.`, r.details].filter(Boolean).join('\n'),
  }
}

/** Outlook on the web "new event" form, prefilled. The user still presses Save. */
export function outlookWebLink(r: Reminder): string {
  const { start, end } = localRange(r)
  const q = new URLSearchParams({
    path: '/calendar/action/compose', rru: 'addevent', subject: r.title, body: r.details,
    startdt: start + offsetOf(start), enddt: end + offsetOf(end), allday: 'false',
  })
  return `https://outlook.office.com/calendar/deeplink/compose?${q.toString()}`
}

/** Google Calendar "new event" form, prefilled. */
export function googleCalendarLink(r: Reminder, timeZone = browserTimeZone()): string {
  const { start, end } = localRange(r)
  const dt = (s: string) => s.replace(/[-:]/g, '')
  const q = new URLSearchParams({ action: 'TEMPLATE', text: r.title, details: r.details, dates: `${dt(start)}/${dt(end)}`, ctz: timeZone })
  return `https://calendar.google.com/calendar/render?${q.toString()}`
}
