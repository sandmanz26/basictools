// Pure attendance rules: which local day a session belongs to, lateness, short days, overtime, absences.
// Same rules as server/src/modules/attendance/logic.ts; keep the two in step.

export interface Rules {
  timeZone: string
  workStart: string // HH:MM local
  graceMinutes: number
  workHours: number
  maxShiftHours: number
  workDays: number[] // 1 = Monday … 7 = Sunday
}

export interface Session {
  id: string
  userId: string
  clockIn: string // ISO
  clockOut: string | null
  status: 'open' | 'closed' | 'missed'
}

const parts = (iso: string, tz: string) => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
  const p = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]))
  return p as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'weekday', string>
}
/** YYYY-MM-DD of an instant in the attendance time zone. */
export const localDate = (iso: string, tz: string) => { const p = parts(iso, tz); return `${p.year}-${p.month}-${p.day}` }
/** Minutes after local midnight. */
export const localMinutes = (iso: string, tz: string) => { const p = parts(iso, tz); return Number(p.hour) * 60 + Number(p.minute) }
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Calendar days from..to inclusive (YYYY-MM-DD, no time zone involved). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10))
  return out
}
const isoWeekday = (day: string) => ((new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1

/** Minutes a session counts for. Missed sessions count 0 (nobody knows when the person left). Open ones count up to now. */
export function sessionMinutes(s: Session, now: Date): number {
  if (s.status === 'missed') return 0
  const end = s.clockOut ? Date.parse(s.clockOut) : now.getTime()
  return Math.max(0, Math.round((end - Date.parse(s.clockIn)) / 60000))
}

/** An open session is stale (a forgotten clock-out) once it is older than maxShiftHours. */
export const isStale = (s: Pick<Session, 'clockIn' | 'status'>, rules: Pick<Rules, 'maxShiftHours'>, now: Date) =>
  s.status === 'open' && now.getTime() - Date.parse(s.clockIn) > rules.maxShiftHours * 3600_000

export interface DayRow {
  userId: string
  date: string
  firstIn: string | null
  lastOut: string | null
  sessions: number
  workedMinutes: number
  late: boolean
  lateMinutes: number
  short: boolean
  overtimeMinutes: number
  missingOut: boolean
  open: boolean
  status: 'present' | 'absent' | 'day_off' | 'working'
}

export interface UserSummary {
  userId: string
  workDays: number
  presentDays: number
  absentDays: number
  lateDays: number
  shortDays: number
  missingOut: number
  workedMinutes: number
  overtimeMinutes: number
  averageMinutes: number
}

/**
 * Day-by-day rows and a per-person summary for a date range. Absences only count for days that are over and on or
 * after `startDates[userId]` (when attendance began for that person: tracking start or account creation), so nobody is
 * marked absent for the time before the feature existed.
 */
export function buildReport(sessions: Session[], userIds: string[], from: string, to: string, rules: Rules, now: Date, startDates: Record<string, string> = {}) {
  const today = localDate(now.toISOString(), rules.timeZone)
  const byKey = new Map<string, Session[]>()
  for (const s of sessions) {
    const k = `${s.userId}|${localDate(s.clockIn, rules.timeZone)}`
    byKey.set(k, [...(byKey.get(k) ?? []), s])
  }
  const start = toMin(rules.workStart)
  const target = rules.workHours * 60
  const days: DayRow[] = []
  for (const userId of userIds) {
    for (const date of daysBetween(from, to)) {
      const list = (byKey.get(`${userId}|${date}`) ?? []).sort((a, b) => a.clockIn.localeCompare(b.clockIn))
      const workDay = rules.workDays.includes(isoWeekday(date))
      if (!list.length) {
        if (date > today) continue
        if (startDates[userId] && date < startDates[userId]!) continue
        days.push({ userId, date, firstIn: null, lastOut: null, sessions: 0, workedMinutes: 0, late: false, lateMinutes: 0, short: false, overtimeMinutes: 0, missingOut: false, open: false, status: workDay && date < today ? 'absent' : 'day_off' })
        continue
      }
      const first = list[0]!
      const open = list.some((s) => s.status === 'open' && !isStale(s, rules, now))
      const missingOut = list.some((s) => s.status === 'missed' || isStale(s, rules, now))
      const worked = list.reduce((n, s) => n + (isStale(s, rules, now) ? 0 : sessionMinutes(s, now)), 0)
      const inMin = localMinutes(first.clockIn, rules.timeZone)
      const lateMinutes = workDay ? Math.max(0, inMin - start) : 0
      const late = workDay && lateMinutes > rules.graceMinutes
      const outs = list.map((s) => s.clockOut).filter((x): x is string => !!x).sort()
      const done = !open
      days.push({
        userId, date, firstIn: first.clockIn, lastOut: outs.at(-1) ?? null, sessions: list.length, workedMinutes: worked,
        late, lateMinutes: late ? lateMinutes : 0,
        short: workDay && done && !missingOut && worked < target && date < today, // only once the day is over
        overtimeMinutes: done ? Math.max(0, worked - target) : 0,
        missingOut, open, status: open ? 'working' : 'present',
      })
    }
  }
  const summary: UserSummary[] = userIds.map((userId) => {
    const mine = days.filter((d) => d.userId === userId)
    const present = mine.filter((d) => d.status === 'present' || d.status === 'working')
    const worked = present.reduce((n, d) => n + d.workedMinutes, 0)
    return {
      userId,
      workDays: mine.filter((d) => d.status !== 'day_off').length,
      presentDays: present.length,
      absentDays: mine.filter((d) => d.status === 'absent').length,
      lateDays: mine.filter((d) => d.late).length,
      shortDays: mine.filter((d) => d.short).length,
      missingOut: mine.filter((d) => d.missingOut).length,
      workedMinutes: worked,
      overtimeMinutes: mine.reduce((n, d) => n + d.overtimeMinutes, 0),
      averageMinutes: present.length ? Math.round(worked / present.length) : 0,
    }
  })
  return { days, summary }
}

/** Used in browser-only mode and until the server's rules have loaded. Same defaults as the server config. */
export const DEFAULT_RULES: Rules = { timeZone: 'Asia/Jakarta', workStart: '09:00', graceMinutes: 15, workHours: 8, maxShiftHours: 16, workDays: [1, 2, 3, 4, 5] }

export const fmtMinutes = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
/** HH:MM of an instant in the attendance time zone. */
export const fmtClock = (iso: string | null, tz: string) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)) : '—')
/** Local YYYY-MM-DD + HH:MM in the attendance zone → ISO instant (for HR corrections typed in local time). */
export function localToIso(date: string, time: string, tz: string): string {
  const guess = Date.parse(`${date}T${time}:00Z`)
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess))
  const g = Object.fromEntries(p.map((x) => [x.type, x.value]))
  const shown = Date.parse(`${g.year}-${g.month}-${g.day}T${g.hour}:${g.minute}:00Z`)
  return new Date(guess - (shown - guess)).toISOString()
}

/** Should we nudge the user to clock in? Workday, past start + grace, nothing recorded today. */
export function needsClockIn(rules: Rules, now: Date, current: unknown | null, workedToday: boolean): boolean {
  if (current || workedToday) return false
  const day = new Date(localDate(now.toISOString(), rules.timeZone) + 'T00:00:00Z').getUTCDay()
  if (!rules.workDays.includes(day)) return false
  const [h, m] = rules.workStart.split(':').map(Number)
  return localMinutes(now.toISOString(), rules.timeZone) >= h * 60 + m + rules.graceMinutes
}
