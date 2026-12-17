// Attendance data: the server when VITE_API_URL is set, otherwise this browser's store (same rules, same errors).
import type { AttendanceRecord } from '@/types'
import { API_ON, api, get, post } from './client'
import { useStore } from '@/store'
import { DEFAULT_RULES, buildReport, daysBetween, isStale, localDate, type DayRow, type Rules, type UserSummary } from '@/lib/attendance'

export interface TodayPerson { userId: string; name: string; email: string; state: 'in' | 'out' | 'not_in'; since: string | null; late: boolean }
export interface Report { rules: Rules; from: string; to: string; people: { id: string; name: string; email: string }[]; days: DayRow[]; summary: UserSummary[]; records: AttendanceRecord[] }

export interface AttendanceApi {
  rules(): Promise<Rules>
  me(from: string, to: string): Promise<{ current: AttendanceRecord | null; records: AttendanceRecord[]; startDate: string }>
  clockIn(note: string): Promise<AttendanceRecord>
  clockOut(note: string): Promise<AttendanceRecord>
  today(): Promise<{ date: string; people: TodayPerson[] }>
  report(from: string, to: string, userId?: string): Promise<Report>
  add(b: { userId: string; clockIn: string; clockOut: string; reason: string; noteIn?: string }): Promise<AttendanceRecord>
  correct(id: string, b: { clockIn?: string; clockOut?: string; reason: string }): Promise<AttendanceRecord>
  remove(id: string, reason: string): Promise<void>
}

// ---------- server ----------
let rulesCache: Promise<Rules> | null = null
const serverApi: AttendanceApi = {
  rules: () => (rulesCache ??= get<Rules>('/attendance/rules').catch((e) => { rulesCache = null; throw e })),
  me: (from, to) => get('/attendance/me', { from, to }),
  clockIn: (note) => post('/attendance/clock-in', { note }),
  clockOut: (note) => post('/attendance/clock-out', { note }),
  today: () => get('/attendance/today'),
  report: (from, to, userId) => get('/attendance/report', { from, to, userId }),
  add: (b) => post('/attendance', b),
  correct: (id, b) => api('PATCH', `/attendance/${id}`, b),
  remove: async (id, reason) => { await api('DELETE', `/attendance/${id}`, undefined, { query: { reason } }) },
}

// ---------- this browser (demo / no server) ----------
const R = DEFAULT_RULES
const st = () => useStore.getState()
const nowIso = () => new Date().toISOString()
const fail = (m: string): never => { throw new Error(m) }
const save = (list: AttendanceRecord[]) => useStore.setState({ attendance: list })
const nameOf = (userId: string) => st().users.find((u) => u.id === userId)?.name ?? 'Unknown'
const me = () => st().currentUserId
const can = (p: 'attendance.view' | 'attendance.manage') => {
  const s = st()
  const u = s.users.find((x) => x.id === s.currentUserId)
  return !!s.roles.find((r) => r.id === u?.roleId)?.permissions[p]
}
const make = (p: Partial<AttendanceRecord> & Pick<AttendanceRecord, 'userId' | 'clockIn'>): AttendanceRecord => ({
  id: crypto.randomUUID(), userName: nameOf(p.userId), clockOut: null, status: 'open', noteIn: '', noteOut: '', source: 'self', editedBy: null, editReason: '',
  ...p, workDate: localDate(p.clockIn, R.timeZone),
})
const checkRange = (from: string, to: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) fail('Use YYYY-MM-DD dates.')
  if (from > to) fail('"From" must be on or before "To".')
  if (daysBetween(from, to).length > 93) fail('Pick at most 93 days.')
}
const inRange = (from: string, to: string, ids?: string[]) => (st().attendance ?? []).filter((r) => r.workDate >= from && r.workDate <= to && (!ids || ids.includes(r.userId))).sort((a, b) => a.clockIn.localeCompare(b.clockIn))
const sweep = (userId: string) => { // a forgotten clock-out becomes "missed"
  const list = st().attendance ?? []
  if (list.some((r) => r.userId === userId && isStale(r, R, new Date()))) save(list.map((r) => (r.userId === userId && isStale(r, R, new Date()) ? { ...r, status: 'missed' as const } : r)))
}
const openOf = (userId: string) => (st().attendance ?? []).find((r) => r.userId === userId && r.status === 'open')
const checkSpan = (userId: string, clockIn: string, clockOut: string | null, excludeId?: string) => {
  const now = Date.now()
  const a = Date.parse(clockIn)
  if (Number.isNaN(a)) fail('Clock-in time is not valid.')
  if (a > now + 60_000) fail('Clock-in cannot be in the future.')
  if (clockOut) {
    const b = Date.parse(clockOut)
    if (Number.isNaN(b)) fail('Clock-out time is not valid.')
    if (b <= a) fail('Clock-out must be after clock-in.')
    if (b > now + 60_000) fail('Clock-out cannot be in the future.')
    if (b - a > 24 * 3600_000) fail('One record cannot be longer than 24 hours. Split it into two.')
  }
  const end = clockOut ?? nowIso()
  const clash = (st().attendance ?? []).find((o) => o.userId === userId && o.id !== excludeId && o.clockIn < end && (o.clockOut ?? (o.status === 'open' ? nowIso() : o.clockIn)) > clockIn)
  if (clash) fail(`These times overlap another record (${fmtLocal(clash.clockIn)} → ${clash.clockOut ? fmtLocal(clash.clockOut) : 'still open'}). Correct that one instead.`)
}
const fmtLocal = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: R.timeZone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
const notOwn = (userId: string) => { if (userId === me()) fail('You cannot correct your own attendance. Ask another HR person.') }
/** Browser mode: absences count from the first clock-in ever recorded here. */
const began = () => (st().attendance ?? []).reduce((m, r) => (r.workDate < m ? r.workDate : m), localDate(nowIso(), R.timeZone))
const reasonOk = (r: string) => { if (r.trim().length < 3) fail('Say why (at least 3 characters).') }
const noteOk = (n: string) => { if (n.length > 500) fail('Keep the note under 500 characters.') }

const localApi: AttendanceApi = {
  rules: async () => R,
  me: async (from, to) => { checkRange(from, to); sweep(me()); return { current: openOf(me()) ?? null, records: inRange(from, to, [me()]), startDate: began() } },
  clockIn: async (note) => {
    noteOk(note)
    sweep(me())
    if (openOf(me())) fail('You are already clocked in. Clock out first.')
    const r = make({ userId: me(), clockIn: nowIso(), noteIn: note.trim() })
    save([...(st().attendance ?? []), r])
    return r
  },
  clockOut: async (note) => {
    noteOk(note)
    const open = openOf(me())
    if (!open) fail('You are not clocked in.')
    if (isStale(open!, R, new Date())) {
      sweep(me())
      fail(`Your clock-in from ${open!.workDate} is more than ${R.maxShiftHours} hours old, so it was marked as a missed clock-out. Ask HR to correct it, then clock in again.`)
    }
    const done = { ...open!, clockOut: nowIso(), status: 'closed' as const, noteOut: note.trim() }
    save((st().attendance ?? []).map((r) => (r.id === done.id ? done : r)))
    return done
  },
  today: async () => {
    if (!can('attendance.view')) fail('You do not have permission to see team attendance.')
    const now = new Date()
    const date = localDate(now.toISOString(), R.timeZone)
    const people = st().users.filter((u) => (u.status ?? 'active') === 'active').sort((a, b) => a.name.localeCompare(b.name))
    const recs = inRange(date, date)
    const { days } = buildReport(recs, people.map((p) => p.id), date, date, R, now)
    return {
      date,
      people: people.map((p) => {
        const mine = recs.filter((r) => r.userId === p.id)
        const open = mine.find((r) => r.status === 'open' && !isStale(r, R, now))
        return { userId: p.id, name: p.name, email: p.email, state: open ? 'in' : mine.length ? 'out' : 'not_in', since: open?.clockIn ?? mine.at(-1)?.clockOut ?? null, late: !!days.find((d) => d.userId === p.id)?.late }
      }),
    }
  },
  report: async (from, to, userId) => {
    if (!can('attendance.view')) fail('You do not have permission to see team attendance.')
    checkRange(from, to)
    const people = st().users.filter((u) => (userId ? u.id === userId : (u.status ?? 'active') === 'active')).sort((a, b) => a.name.localeCompare(b.name))
    const recs = inRange(from, to, people.map((p) => p.id))
    return { rules: R, from, to, people: people.map((p) => ({ id: p.id, name: p.name, email: p.email })), ...buildReport(recs, people.map((p) => p.id), from, to, R, new Date(), Object.fromEntries(people.map((p) => [p.id, began()]))), records: recs }
  },
  add: async (b) => {
    if (!can('attendance.manage')) fail('You do not have permission to correct attendance.')
    reasonOk(b.reason); notOwn(b.userId)
    if (!st().users.some((u) => u.id === b.userId)) fail('That person does not exist.')
    checkSpan(b.userId, b.clockIn, b.clockOut)
    const r = make({ userId: b.userId, clockIn: b.clockIn, clockOut: b.clockOut, status: 'closed', noteIn: b.noteIn ?? '', source: 'hr', editedBy: me(), editReason: b.reason.trim() })
    save([...(st().attendance ?? []), r])
    return r
  },
  correct: async (id, b) => {
    if (!can('attendance.manage')) fail('You do not have permission to correct attendance.')
    reasonOk(b.reason)
    const cur = (st().attendance ?? []).find((r) => r.id === id) ?? fail('That record no longer exists.')
    notOwn(cur.userId)
    const clockIn = b.clockIn ?? cur.clockIn
    const clockOut = b.clockOut ?? cur.clockOut
    if (!clockOut && cur.status !== 'open') fail('Add the clock-out time for a missed clock-out.')
    checkSpan(cur.userId, clockIn, clockOut, cur.id)
    const next: AttendanceRecord = { ...cur, clockIn, clockOut, status: clockOut ? 'closed' : cur.status, source: 'hr', editedBy: me(), editReason: b.reason.trim(), workDate: localDate(clockIn, R.timeZone) }
    save((st().attendance ?? []).map((r) => (r.id === id ? next : r)))
    return next
  },
  remove: async (id, reason) => {
    if (!can('attendance.manage')) fail('You do not have permission to correct attendance.')
    reasonOk(reason)
    const cur = (st().attendance ?? []).find((r) => r.id === id) ?? fail('That record no longer exists.')
    notOwn(cur.userId)
    save((st().attendance ?? []).filter((r) => r.id !== id))
  },
}

export const attendanceApi: AttendanceApi = API_ON ? serverApi : localApi
/** Only for tests of the browser-only rules. */
export const _localAttendanceApi = localApi
