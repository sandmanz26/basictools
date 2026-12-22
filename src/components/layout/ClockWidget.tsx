import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { LogIn, LogOut } from 'lucide-react'
import { attendanceApi } from '@/api/attendance'
import { ApiError } from '@/api/client'
import { DEFAULT_RULES, fmtClock, fmtMinutes, localDate, needsClockIn, sessionMinutes, type Rules } from '@/lib/attendance'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import type { AttendanceRecord } from '@/types'

/** Fired after any clock in/out so the sidebar widget and the Attendance page stay in step. */
export const ATTENDANCE_CHANGED = 'attendance-changed'
export const notifyAttendanceChanged = () => window.dispatchEvent(new Event(ATTENDANCE_CHANGED))

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong. Try again.')

/**
 * Always-visible clock in / clock out at the bottom of the sidebar, so nobody has to remember to open
 * the Attendance page. Uses the same API as the page (server time decides; 409s refresh the state).
 */
export function ClockWidget() {
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES)
  const [current, setCurrent] = useState<AttendanceRecord | null | undefined>(undefined)
  const [workedToday, setWorkedToday] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => new Date())

  useEffect(() => { void attendanceApi.rules().then(setRules).catch(() => undefined) }, [])
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t) }, [])

  const load = useCallback(async () => {
    const day = localDate(new Date().toISOString(), rules.timeZone)
    try {
      const r = await attendanceApi.me(day, day)
      setCurrent(r.current)
      setFailed(false)
      setWorkedToday(r.records.some((x) => x.workDate === day))
    } catch { setFailed(true) } // keep the last known state; the widget offers a retry
  }, [rules.timeZone])

  useEffect(() => {
    void load()
    const onChange = () => void load()
    window.addEventListener(ATTENDANCE_CHANGED, onChange)
    const onFocus = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onFocus)
    return () => { window.removeEventListener(ATTENDANCE_CHANGED, onChange); document.removeEventListener('visibilitychange', onFocus) }
  }, [load])

  const act = async (kind: 'in' | 'out') => {
    setBusy(true)
    try {
      const r = kind === 'in' ? await attendanceApi.clockIn('') : await attendanceApi.clockOut('')
      toast(kind === 'in' ? `Clocked in at ${fmtClock(r.clockIn, rules.timeZone)}` : `Clocked out at ${fmtClock(r.clockOut, rules.timeZone)}`)
    } catch (e) { toast(errText(e), 'error') }
    notifyAttendanceChanged()
    setBusy(false)
  }

  if (failed) {
    return (
      <div className="flex items-center gap-2 border-t px-3 py-3 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">Attendance could not be loaded.</span>
        <button type="button" className="font-medium text-foreground hover:underline" onClick={() => void load()}>Try again</button>
      </div>
    )
  }
  if (current === undefined) return null // still loading
  const nudge = needsClockIn(rules, now, current, workedToday)

  return (
    <div className={cn('border-t px-3 py-3', nudge && 'bg-amber-50 dark:bg-amber-950/40')}>
      <div className="flex items-center gap-2 text-xs">
        <span className={cn('size-2 shrink-0 rounded-full', current ? 'bg-emerald-500' : nudge ? 'bg-amber-500' : 'bg-muted-foreground/40')} />
        <Link to="/attendance" className="min-w-0 flex-1 truncate text-muted-foreground hover:text-foreground">
          {current
            ? <>In since <b className="font-medium text-foreground">{fmtClock(current.clockIn, rules.timeZone)}</b> · {fmtMinutes(sessionMinutes(current, now))}</>
            : nudge ? <span className="font-medium text-amber-800 dark:text-amber-300">You haven’t clocked in today</span> : 'Not clocked in'}
        </Link>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void act(current ? 'out' : 'in')}
        className={cn(
          'mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors disabled:opacity-60',
          current ? 'border bg-background hover:bg-muted' : 'bg-primary text-primary-foreground hover:bg-primary/90',
        )}
      >
        {current ? <LogOut className="size-4" /> : <LogIn className="size-4" />}
        {busy ? 'Saving…' : current ? 'Clock out' : 'Clock in'}
      </button>
    </div>
  )
}
