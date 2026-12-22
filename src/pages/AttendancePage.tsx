import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, Download, LogIn, LogOut, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { NativeSelect } from '@/components/NativeSelect'
import { Card, Field } from '@/components/pm/ui'
import { FormError } from '@/components/auth/AuthLayout'
import { attendanceApi, type Report, type TodayPerson } from '@/api/attendance'
import { ApiError } from '@/api/client'
import { DEFAULT_RULES, buildReport, fmtClock, fmtMinutes, localDate, localToIso, sessionMinutes, type DayRow, type Rules } from '@/lib/attendance'
import { downloadCsv } from '@/lib/csv'
import { useCan, useCurrentUser } from '@/store'
import type { AttendanceRecord } from '@/types'
import { ATTENDANCE_CHANGED, notifyAttendanceChanged } from '@/components/layout/ClockWidget'

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong. Try again.')
const addDays = (day: string, n: number) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const fmtDay = (day: string) => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' })

function useRules() {
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES)
  useEffect(() => { void attendanceApi.rules().then(setRules).catch(() => undefined) }, [])
  return rules
}
function useNow(ms = 1000) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t) }, [ms])
  return now
}

/** Load again after a clock in/out anywhere on the screen (sidebar or this page). */
function useAttendanceChanged(load: () => Promise<void>) {
  useEffect(() => { const f = () => void load(); window.addEventListener(ATTENDANCE_CHANGED, f); return () => window.removeEventListener(ATTENDANCE_CHANGED, f) }, [load])
}

export default function AttendancePage() {
  const can = useCan()
  const canView = can('attendance.view')
  const canManage = can('attendance.manage')
  const rules = useRules()
  const [params, setParams] = useSearchParams()
  const tab = canView ? params.get('tab') ?? 'me' : 'me'
  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="mx-auto max-w-6xl space-y-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Attendance</h1>
          <p className="text-sm text-muted-foreground">
            Clock in when you start and clock out when you finish. Work starts at {rules.workStart} ({rules.graceMinutes} min grace), {rules.workHours} hours a day, time zone {rules.timeZone}.
          </p>
        </div>
        <Tabs value={tab} onValueChange={(v) => setParams({ tab: v as string })}>
          <TabsList>
            <TabsTrigger value="me">My attendance</TabsTrigger>
            {canView && <TabsTrigger value="today">Team today</TabsTrigger>}
            {canView && <TabsTrigger value="report">Report</TabsTrigger>}
          </TabsList>
          <TabsContent value="me" className="space-y-4 pt-4"><MyAttendance rules={rules} /></TabsContent>
          {canView && <TabsContent value="today" className="pt-4"><TeamToday rules={rules} /></TabsContent>}
          {canView && <TabsContent value="report" className="pt-4"><ReportTab rules={rules} canManage={canManage} /></TabsContent>}
        </Tabs>
      </div>
    </div>
  )
}

// ---------------- my clock ----------------
function MyAttendance({ rules }: { rules: Rules }) {
  const { user } = useCurrentUser()
  const now = useNow()
  const today = localDate(now.toISOString(), rules.timeZone)
  const from = addDays(today, -30)
  const [data, setData] = useState<{ current: AttendanceRecord | null; records: AttendanceRecord[]; startDate: string } | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const load = useCallback(async () => {
    try { setData(await attendanceApi.me(from, today)); setError('') } catch (e) { setError(errText(e)) }
  }, [from, today])
  useEffect(() => { void load() }, [load])
  useAttendanceChanged(load)

  const act = async (kind: 'in' | 'out') => {
    setBusy(true); setError(''); setDone('')
    try {
      const r = kind === 'in' ? await attendanceApi.clockIn(note) : await attendanceApi.clockOut(note)
      setNote('')
      setDone(kind === 'in' ? `Clocked in at ${fmtClock(r.clockIn, rules.timeZone)}.` : `Clocked out at ${fmtClock(r.clockOut, rules.timeZone)}. Worked ${fmtMinutes(sessionMinutes(r, new Date()))} this session.`)
    } catch (e) { setError(errText(e)) }
    await load() // always refresh: a 409 may have changed things (e.g. a missed clock-out)
    notifyAttendanceChanged() // keep the sidebar clock in step
    setBusy(false)
  }

  const cur = data?.current ?? null
  const { days } = useMemo(() => buildReport((data?.records ?? []).map((r) => ({ ...r, userId: 'me' })), ['me'], from, today, rules, now, { me: data?.startDate ?? today }), [data, from, today, rules, now])
  const rows = days.filter((d) => d.sessions > 0 || d.status === 'absent').reverse()
  const todayRow = days.find((d) => d.date === today)
  const recsByDay = (d: string) => (data?.records ?? []).filter((r) => r.workDate === d)

  return (
    <>
      <Card>
        <div className="flex flex-wrap items-center gap-6">
          <div>
            <div className="text-xs text-muted-foreground">{new Intl.DateTimeFormat('en-GB', { timeZone: rules.timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(now)}</div>
            <div className="font-mono text-4xl font-semibold tabular-nums">{new Intl.DateTimeFormat('en-GB', { timeZone: rules.timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(now)}</div>
          </div>
          <div className="min-w-56 flex-1 space-y-1">
            {!data ? <div className="text-sm text-muted-foreground">Loading…</div> : cur ? (
              <>
                <div className="flex items-center gap-2 text-sm font-medium"><span className="size-2.5 rounded-full bg-emerald-500" /> Clocked in since {fmtClock(cur.clockIn, rules.timeZone)}</div>
                <div className="text-sm text-muted-foreground">Working for <span className="font-mono tabular-nums">{fmtMinutes(sessionMinutes(cur, now))}</span>{todayRow?.late && <> · <span className="text-amber-700 dark:text-amber-400">late by {todayRow.lateMinutes} min</span></>}</div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-sm font-medium"><span className="size-2.5 rounded-full bg-muted-foreground/40" /> Not clocked in</div>
                <div className="text-sm text-muted-foreground">{todayRow && todayRow.sessions > 0 ? `Today so far: ${fmtMinutes(todayRow.workedMinutes)}` : 'Nothing recorded today yet.'}</div>
              </>
            )}
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Input className="h-10 w-full sm:w-56" maxLength={500} placeholder={cur ? 'Note (optional), e.g. leaving early' : 'Note (optional), e.g. WFH, client site'} value={note} onChange={(e) => setNote(e.target.value)} disabled={busy || !data} />
            {cur
              ? <Button size="lg" variant="outline" disabled={busy || !data} onClick={() => void act('out')}><LogOut /> {busy ? 'Saving…' : 'Clock out'}</Button>
              : <Button size="lg" disabled={busy || !data} onClick={() => void act('in')}><LogIn /> {busy ? 'Saving…' : 'Clock in'}</Button>}
          </div>
        </div>
        {done && <div role="status" className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">{done}</div>}
        {error && <div role="alert" className="mt-3 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{error}</div>}
      </Card>

      <p className="text-xs text-muted-foreground">This is the attendance of <b className="font-medium text-foreground">{user.name}</b> ({user.email}). Each account has its own clock.</p>

      <Card title="Last 30 days">
        {rows.length === 0 ? <div className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">No attendance yet.</div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground"><tr><th className="py-2 pr-3 font-medium">Day</th><th className="pr-3 font-medium">In</th><th className="pr-3 font-medium">Out</th><th className="pr-3 font-medium">Worked</th><th className="font-medium">Notes</th></tr></thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.date} className="border-t align-top">
                    <td className="py-2 pr-3 whitespace-nowrap">{fmtDay(d.date)}</td>
                    <td className="pr-3 py-2 font-mono tabular-nums">{fmtClock(d.firstIn, rules.timeZone)}</td>
                    <td className="pr-3 py-2 font-mono tabular-nums">{d.open ? 'working' : fmtClock(d.lastOut, rules.timeZone)}</td>
                    <td className="pr-3 py-2 font-mono tabular-nums">{d.sessions ? fmtMinutes(d.workedMinutes) : '—'}</td>
                    <td className="py-2"><DayFlags d={d} records={recsByDay(d.date)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  )
}

function DayFlags({ d, records }: { d: DayRow; records: AttendanceRecord[] }) {
  const notes = records.flatMap((r) => [r.noteIn, r.noteOut]).filter(Boolean)
  return (
    <div className="flex flex-wrap items-center gap-1">
      {d.status === 'absent' && <Badge variant="destructive">Absent</Badge>}
      {d.late && <Badge variant="secondary" className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300">Late {d.lateMinutes}m</Badge>}
      {d.short && <Badge variant="secondary">Short day</Badge>}
      {d.overtimeMinutes > 0 && <Badge variant="secondary">+{fmtMinutes(d.overtimeMinutes)} overtime</Badge>}
      {d.missingOut && <Badge variant="destructive">Missed clock-out</Badge>}
      {records.some((r) => r.source === 'hr') && <Badge variant="outline" title={records.map((r) => r.editReason).filter(Boolean).join('; ')}>Corrected by HR</Badge>}
      {d.sessions > 1 && <span className="text-xs text-muted-foreground">{d.sessions} sessions</span>}
      {notes.length > 0 && <span className="text-xs text-muted-foreground">{notes.join(' · ')}</span>}
    </div>
  )
}

// ---------------- team today ----------------
function TeamToday({ rules }: { rules: Rules }) {
  const [data, setData] = useState<{ date: string; people: TodayPerson[] } | null>(null)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<'all' | 'in' | 'out' | 'not_in'>('all')
  const load = useCallback(async () => { try { setData(await attendanceApi.today()); setError('') } catch (e) { setError(errText(e)) } }, [])
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t) }, [load])
  useAttendanceChanged(load)
  const count = (s: TodayPerson['state']) => data?.people.filter((p) => p.state === s).length ?? 0
  const list = (data?.people ?? []).filter((p) => filter === 'all' || p.state === filter)
  const tiles: { key: typeof filter; label: string; n: number }[] = [
    { key: 'all', label: 'Everyone', n: data?.people.length ?? 0 }, { key: 'in', label: 'In now', n: count('in') },
    { key: 'out', label: 'Left', n: count('out') }, { key: 'not_in', label: 'Not in yet', n: count('not_in') },
  ]
  return (
    <div className="space-y-3">
      <FormError>{error}</FormError>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((t) => (
          <button key={t.key} onClick={() => setFilter(t.key)} className={`rounded-xl border p-3 text-left transition-colors ${filter === t.key ? 'border-foreground' : 'hover:bg-muted/50'}`}>
            <div className="text-xs text-muted-foreground">{t.label}</div>
            <div className="text-2xl font-semibold tabular-nums">{t.n}</div>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{data ? fmtDay(data.date) : 'Loading…'} · refreshes every minute</span>
        <Button size="xs" variant="ghost" onClick={() => void load()}><RefreshCw /> Refresh</Button>
      </div>
      <div className="divide-y rounded-xl border">
        {list.length === 0 && <div className="px-4 py-6 text-sm text-muted-foreground">{data ? 'Nobody here.' : 'Loading…'}</div>}
        {list.map((p) => (
          <div key={p.userId} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
            <span className={`size-2.5 rounded-full ${p.state === 'in' ? 'bg-emerald-500' : p.state === 'out' ? 'bg-sky-500' : 'bg-muted-foreground/30'}`} />
            <div className="min-w-40 flex-1"><div className="font-medium">{p.name}</div><div className="text-xs text-muted-foreground">{p.email}</div></div>
            <span className="text-muted-foreground">{p.state === 'in' ? `In since ${fmtClock(p.since, rules.timeZone)}` : p.state === 'out' ? `Left at ${fmtClock(p.since, rules.timeZone)}` : 'Not clocked in'}</span>
            {p.late && <Badge variant="secondary" className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300">Late</Badge>}
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------------- report ----------------
function ReportTab({ rules, canManage }: { rules: Rules; canManage: boolean }) {
  const today = localDate(new Date().toISOString(), rules.timeZone)
  const [from, setFrom] = useState(today.slice(0, 8) + '01')
  const [to, setTo] = useState(today)
  const [person, setPerson] = useState('')
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const [editing, setEditing] = useState<AttendanceRecord | 'new' | null>(null)
  const [deleting, setDeleting] = useState<AttendanceRecord | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try { setReport(await attendanceApi.report(from, to, person || undefined)); setError('') } catch (e) { setError(errText(e)) }
    setLoading(false)
  }, [from, to, person])
  useEffect(() => { void load() }, [load])
  useAttendanceChanged(load)

  const people = report?.people ?? []
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? '—'
  const [allPeople, setAllPeople] = useState<{ id: string; name: string }[]>([])
  useEffect(() => { if (!person && report) setAllPeople(report.people) }, [person, report])

  const download = (kind: 'summary' | 'days') => {
    if (!report) return
    const rows = kind === 'summary'
      ? report.summary.map((s) => ({ Name: nameOf(s.userId), Email: people.find((p) => p.id === s.userId)?.email ?? '', 'Work days': s.workDays, Present: s.presentDays, Absent: s.absentDays, Late: s.lateDays, 'Short days': s.shortDays, 'Missed clock-out': s.missingOut, 'Worked (h)': (s.workedMinutes / 60).toFixed(2), 'Average per day (h)': (s.averageMinutes / 60).toFixed(2), 'Overtime (h)': (s.overtimeMinutes / 60).toFixed(2) }))
      : report.days.map((d) => ({ Name: nameOf(d.userId), Date: d.date, Status: d.status, 'First in': fmtClock(d.firstIn, rules.timeZone), 'Last out': fmtClock(d.lastOut, rules.timeZone), Sessions: d.sessions, 'Worked (h)': (d.workedMinutes / 60).toFixed(2), 'Late (min)': d.lateMinutes, 'Short day': d.short ? 'yes' : '', 'Overtime (h)': (d.overtimeMinutes / 60).toFixed(2), 'Missed clock-out': d.missingOut ? 'yes' : '' }))
    if (!rows.length) return
    const head = Object.keys(rows[0]!)
    downloadCsv(`attendance-${kind}-${from}-to-${to}.csv`, [head, ...rows.map((r) => head.map((h) => (r as Record<string, string | number>)[h]))])
  }

  const totals = report?.summary.reduce((t, s) => ({ present: t.present + s.presentDays, absent: t.absent + s.absentDays, late: t.late + s.lateDays, missed: t.missed + s.missingOut }), { present: 0, absent: 0, late: 0, missed: 0 })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="From"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Person"><NativeSelect className="w-52" value={person} onChange={setPerson} options={[{ value: '', label: 'Everyone' }, ...allPeople.map((p) => ({ value: p.id, label: p.name }))]} /></Field>
        <div className="ml-auto flex flex-wrap gap-2">
          {canManage && <Button variant="outline" onClick={() => setEditing('new')}><Plus /> Add record</Button>}
          <Button variant="outline" disabled={!report} onClick={() => download('summary')}><Download /> Summary CSV</Button>
          <Button variant="outline" disabled={!report} onClick={() => download('days')}><Download /> Daily CSV</Button>
        </div>
      </div>
      <FormError>{error}</FormError>
      {totals && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[['Days present', totals.present], ['Days absent', totals.absent], ['Late arrivals', totals.late], ['Missed clock-outs', totals.missed]].map(([l, n]) => (
            <div key={l} className="rounded-xl border p-3"><div className="text-xs text-muted-foreground">{l}</div><div className="text-2xl font-semibold tabular-nums">{n}</div></div>
          ))}
        </div>
      )}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-sm">
          <thead className="bg-muted/60 text-left text-xs">
            <tr>{['Name', 'Present', 'Absent', 'Late', 'Short', 'Missed out', 'Worked', 'Avg / day', 'Overtime'].map((h, i) => <th key={h} className={`px-3 py-2.5 font-medium ${i ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {loading && !report && <tr><td colSpan={9} className="px-3 py-6 text-muted-foreground">Loading…</td></tr>}
            {report?.summary.length === 0 && <tr><td colSpan={9} className="px-3 py-6 text-muted-foreground">Nobody in this range.</td></tr>}
            {report?.summary.map((s) => (
              <SummaryRow key={s.userId} s={s} name={nameOf(s.userId)} expanded={open === s.userId} onToggle={() => setOpen(open === s.userId ? null : s.userId)}
                days={report.days.filter((d) => d.userId === s.userId && (d.sessions > 0 || d.status === 'absent'))}
                records={report.records} rules={rules} canManage={canManage} onEdit={setEditing} onDelete={setDeleting} />
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">Absent = a work day ({rules.workDays.length} days a week) with no clock-in, counted only once the day is over. Missed clock-outs count no hours until HR corrects them. Click a name for the day-by-day detail.</p>

      {editing && <RecordDialog record={editing === 'new' ? null : editing} people={allPeople} rules={rules} defaultPerson={person} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load() }} />}
      {deleting && <DeleteDialog record={deleting} rules={rules} onClose={() => setDeleting(null)} onDone={() => { setDeleting(null); void load() }} />}
    </div>
  )
}

function SummaryRow({ s, name, expanded, onToggle, days, records, rules, canManage, onEdit, onDelete }: {
  s: Report['summary'][number]; name: string; expanded: boolean; onToggle: () => void; days: DayRow[]; records: AttendanceRecord[]; rules: Rules
  canManage: boolean; onEdit: (r: AttendanceRecord) => void; onDelete: (r: AttendanceRecord) => void
}) {
  const num = (n: number, warn = false) => <td className={`px-3 py-2 text-right tabular-nums ${warn && n > 0 ? 'font-medium text-amber-700 dark:text-amber-400' : ''}`}>{n}</td>
  return (
    <>
      <tr className="cursor-pointer border-t hover:bg-muted/40" onClick={onToggle}>
        <td className="px-3 py-2 font-medium">{expanded ? '▾' : '▸'} {name}</td>
        {num(s.presentDays)}{num(s.absentDays, true)}{num(s.lateDays, true)}{num(s.shortDays, true)}{num(s.missingOut, true)}
        <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtMinutes(s.workedMinutes)}</td>
        <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtMinutes(s.averageMinutes)}</td>
        <td className="px-3 py-2 text-right font-mono tabular-nums">{fmtMinutes(s.overtimeMinutes)}</td>
      </tr>
      {expanded && (
        <tr className="border-t bg-muted/20"><td colSpan={9} className="px-3 py-2">
          {days.length === 0 ? <div className="py-2 text-sm text-muted-foreground">Nothing in this range.</div> : (
            <table className="w-full text-sm">
              <tbody>
                {days.slice().reverse().map((d) => {
                  const recs = records.filter((r) => r.userId === s.userId && r.workDate === d.date)
                  return (
                    <tr key={d.date} className="border-b align-top last:border-0">
                      <td className="w-32 py-2 whitespace-nowrap">{fmtDay(d.date)}</td>
                      <td className="py-2">
                        {recs.length === 0 ? <DayFlags d={d} records={[]} /> : (
                          <div className="space-y-1">
                            {recs.map((r) => (
                              <div key={r.id} className="flex flex-wrap items-center gap-2">
                                <span className="font-mono tabular-nums">{fmtClock(r.clockIn, rules.timeZone)} → {r.status === 'open' ? 'now' : r.status === 'missed' ? '??:??' : fmtClock(r.clockOut, rules.timeZone)}</span>
                                {canManage && <>
                                  <Button size="icon-xs" variant="ghost" aria-label="Correct this record" onClick={() => onEdit(r)}><Pencil /></Button>
                                  <Button size="icon-xs" variant="ghost" aria-label="Delete this record" onClick={() => onDelete(r)}><Trash2 className="text-destructive" /></Button>
                                </>}
                              </div>
                            ))}
                            <DayFlags d={d} records={recs} />
                          </div>
                        )}
                      </td>
                      <td className="w-24 py-2 text-right font-mono tabular-nums">{d.sessions ? fmtMinutes(d.workedMinutes) : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </td></tr>
      )}
    </>
  )
}

function RecordDialog({ record, people, rules, defaultPerson, onClose, onSaved }: { record: AttendanceRecord | null; people: { id: string; name: string }[]; rules: Rules; defaultPerson: string; onClose: () => void; onSaved: () => void }) {
  const tz = rules.timeZone
  const today = localDate(new Date().toISOString(), tz)
  const [userId, setUserId] = useState(record?.userId ?? defaultPerson ?? '')
  const [date, setDate] = useState(record?.workDate ?? today)
  const [inT, setInT] = useState(record ? fmtClock(record.clockIn, tz) : rules.workStart)
  const [outDate, setOutDate] = useState(record?.clockOut ? localDate(record.clockOut, tz) : record?.workDate ?? today)
  const [outT, setOutT] = useState(record?.clockOut ? fmtClock(record.clockOut, tz) : '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const missed = record?.status === 'missed'
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      const clockIn = localToIso(date, inT, tz)
      const clockOut = outT ? localToIso(outDate, outT, tz) : undefined
      if (record) await attendanceApi.correct(record.id, { clockIn, clockOut, reason })
      else {
        if (!clockOut) throw new Error('Enter the clock-out time.')
        await attendanceApi.add({ userId, clockIn, clockOut, reason })
      }
      onSaved()
    } catch (err) { setError(errText(err)) }
    setBusy(false)
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={save} className="space-y-3">
          <DialogHeader>
            <DialogTitle>{record ? `Correct ${record.userName}’s record` : 'Add a record'}</DialogTitle>
            <DialogDescription>{record ? (missed ? 'This is a missed clock-out. Enter when they actually left.' : 'Change the times. The person sees that HR corrected it, and the change is logged.') : 'For someone who forgot to clock in. Times are in ' + tz + '.'}</DialogDescription>
          </DialogHeader>
          {!record && <Field label="Person"><NativeSelect className="w-full" value={userId} onChange={setUserId} placeholder="Choose a person" options={people.map((p) => ({ value: p.id, label: p.name }))} /></Field>}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Clock-in date"><Input type="date" max={today} value={date} onChange={(e) => { setDate(e.target.value); if (!record) setOutDate(e.target.value) }} /></Field>
            <Field label="Clock-in time"><Input type="time" value={inT} onChange={(e) => setInT(e.target.value)} /></Field>
            <Field label="Clock-out date"><Input type="date" max={today} value={outDate} onChange={(e) => setOutDate(e.target.value)} /></Field>
            <Field label="Clock-out time"><Input type="time" value={outT} onChange={(e) => setOutT(e.target.value)} /></Field>
          </div>
          <Field label="Reason (required, kept in the log)"><Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to clock out, confirmed by team lead" /></Field>
          <FormError>{error}</FormError>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || reason.trim().length < 3 || (!record && !userId) || !inT}>{busy ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteDialog({ record, rules, onClose, onDone }: { record: AttendanceRecord; rules: Rules; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete this record?</DialogTitle>
          <DialogDescription>{record.userName}, {fmtDay(record.workDate)}, {fmtClock(record.clockIn, rules.timeZone)} → {fmtClock(record.clockOut, rules.timeZone)}. This cannot be undone; the deletion is logged.</DialogDescription>
        </DialogHeader>
        <Field label="Reason (required)"><Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Duplicate entry" /></Field>
        <FormError>{error}</FormError>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={busy || reason.trim().length < 3} onClick={async () => { setBusy(true); setError(''); try { await attendanceApi.remove(record.id, reason); onDone() } catch (e) { setError(errText(e)) } setBusy(false) }}>{busy ? 'Deleting…' : 'Delete'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

