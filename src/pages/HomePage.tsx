import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowRight, BellRing, BriefcaseBusiness, Clock, FolderKanban, Megaphone, SquareKanban, Users } from 'lucide-react'
import { attendanceApi } from '@/api/attendance'
import { ATTENDANCE_CHANGED } from '@/components/layout/ClockWidget'
import { DEFAULT_RULES, fmtClock } from '@/lib/attendance'
import { useBillingAlerts } from '@/lib/alerts'
import { canOpen } from '@/lib/access'
import { cn } from '@/lib/utils'
import { useCan, useCurrentUser, useStore } from '@/store'
import type { AttendanceRecord } from '@/types'

/** Company-wide start page: what needs attention today, across every project. */
export default function HomePage() {
  const { user } = useCurrentUser()
  const can = useCan()
  const nav = useNavigate()
  const { projects, positions, talents, candidates, setProject } = useStore()
  const billing = useBillingAlerts()
  const [clock, setClock] = useState<AttendanceRecord | null | undefined>(undefined)
  useEffect(() => {
    const load = () => void attendanceApi.me(today(), today()).then((r) => setClock(r.current)).catch(() => setClock(undefined))
    load()
    window.addEventListener(ATTENDANCE_CHANGED, load) // clocked in or out from the sidebar
    return () => window.removeEventListener(ATTENDANCE_CHANGED, load)
  }, [])

  const active = projects.filter((p) => p.status === 'active')
  const openPositions = positions.filter((p) => p.status === 'open' && active.some((a) => a.id === p.projectId))
  const greeting = new Date().getHours() < 11 ? 'Good morning' : new Date().getHours() < 15 ? 'Good afternoon' : 'Good evening'
  const goWorkspace = (projectId: string, path: string) => { setProject(projectId); nav(path) }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{greeting}, {user.name.split(' ')[0]}</h1>
          <p className="text-sm text-muted-foreground">Company-wide overview. Pick a project below to open its workspace.</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile to="/attendance" icon={Clock} label="My attendance"
            value={clock === undefined ? '—' : clock ? `In since ${fmtClock(clock.clockIn, DEFAULT_RULES.timeZone)}` : 'Not clocked in'}
            tone={clock ? 'text-emerald-700' : clock === null ? 'text-amber-700' : ''} cta={clock ? 'Clock out' : 'Clock in'} />
          {canOpen(can, '/talent') && <Tile to="/talent" icon={Users} label="Talent Pool" value={`${talents.length} people`} cta="Open pool" />}
          {canOpen(can, '/hr') && <Tile icon={BriefcaseBusiness} label="Open positions" value={`${openPositions.length} across ${new Set(openPositions.map((p) => p.projectId)).size} projects`} />}
          {can('pm.invoice') && <Tile to="/pm/billing" icon={BellRing} label="Billing" value={billing ? `${billing} need action` : 'All clear'} tone={billing ? 'text-red-700' : ''} cta="Review" />}
        </div>

        <section className="space-y-2">
          <div className="flex items-end justify-between">
            <h2 className="text-sm font-semibold">Project workspaces</h2>
            {canOpen(can, '/projects') && <Link to="/projects" className="text-xs text-muted-foreground hover:text-foreground">Portfolio →</Link>}
          </div>
          {active.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No active projects yet.{can('projects.manage') && <> <Link className="underline" to="/company/projects">Create one</Link>.</>}</div>
          ) : (
            <div className="overflow-hidden rounded-lg border">
              {active.map((p, i) => {
                const cands = candidates.filter((c) => c.projectId === p.id && !c.archived).length
                const pos = positions.filter((x) => x.projectId === p.id && x.status === 'open').length
                return (
                  <div key={p.id} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', i > 0 && 'border-t')}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{p.name}</div>
                      <div className="truncate text-xs text-muted-foreground">{p.info?.client || p.description || '—'}{canOpen(can, '/hr') && <> · {pos} open positions · {cands} candidates</>}</div>
                    </div>
                    <div className="flex gap-1.5">
                      {canOpen(can, '/hr') && <WsButton icon={FolderKanban} label="Hiring" onClick={() => goWorkspace(p.id, '/hr')} />}
                      {canOpen(can, '/pm/info') && <WsButton icon={SquareKanban} label="Delivery" onClick={() => goWorkspace(p.id, '/pm/info')} />}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {canOpen(can, '/mkt') && (
          <Link to="/mkt" className="flex items-center gap-3 rounded-lg border px-4 py-3 text-sm hover:bg-muted/50">
            <Megaphone className="size-4 text-muted-foreground" /><span className="flex-1"><b className="font-medium">Marketing</b> <span className="text-muted-foreground">· leads, outreach and broadcasts (company-wide)</span></span><ArrowRight className="size-4 text-muted-foreground" />
          </Link>
        )}
      </div>
    </div>
  )
}

const today = () => new Date().toLocaleDateString('en-CA')

function Tile({ to, icon: I, label, value, tone, cta }: { to?: string; icon: React.ElementType; label: string; value: string; tone?: string; cta?: string }) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><I className="size-3.5" /> {label}</div>
      <div className={cn('mt-1 text-[15px] font-semibold', tone)}>{value}</div>
      {cta && to && <div className="mt-2 text-xs text-muted-foreground group-hover:text-foreground">{cta} →</div>}
    </>
  )
  return to ? <Link to={to} className="group rounded-lg border p-3.5 hover:bg-muted/40">{body}</Link> : <div className="rounded-lg border p-3.5">{body}</div>
}

function WsButton({ icon: I, label, onClick }: { icon: React.ElementType; label: string; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted"><I className="size-3.5" /> {label}</button>
}
