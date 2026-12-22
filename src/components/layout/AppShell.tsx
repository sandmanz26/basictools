import { Toaster } from '@/components/feedback/Toaster'
import { API_ON } from '@/api/client'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  BriefcaseBusiness, Building2, ChartColumn, ClipboardCheck, ChevronRight, CalendarRange, ClipboardList, FolderCog, FolderKanban, Gauge, Info, LayoutGrid, Link2, LogOut,
  BellRing, Inbox, CalendarCheck, Clock, CalendarClock, House, ChartGantt, Crown, FlaskConical, Lock, TriangleAlert, Mail, Megaphone, Receipt, Send, Settings, ShieldAlert, SlidersHorizontal, SquareKanban, UserSearch, Users, UsersRound, Wallet, type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useCan, useCurrentUser, useStore } from '@/store'
import { useAutoDrafts, useBillingAlerts } from '@/lib/alerts'
import { useBroadcastAutoResume } from '@/lib/broadcast'
import { useStorageFailed } from '@/lib/safeStorage'
import { useAuth } from '@/auth'
import { useApiStatus } from '@/api/status'
import { LocalDataBanner } from '@/components/layout/LocalDataBanner'
import { canOpen, needsProject } from '@/lib/access'
import { NativeSelect } from '@/components/NativeSelect'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Permission, PmFeature } from '@/types'
import { BrandLogo, BRAND_NAME } from '@/components/brand/BrandLogo'
import { VersionInfo } from '@/components/layout/VersionInfo'
import { ClockWidget } from '@/components/layout/ClockWidget'

interface NavItem { to: string; label: string; icon: LucideIcon; end?: boolean; feature?: PmFeature | 'any' }
interface Module {
  id: 'home' | 'hr' | 'pm' | 'mkt'
  icon: LucideIcon // first-layer rail shows an icon only; the title is the tooltip
  title: string
  base: string
  perm: Permission | null
  needsProject: boolean
  sections: { label: string; items: NavItem[] }[]
  /** Extra path prefixes that belong to this module (Home owns several global pages). */
  match?: string[]
  /** One line under the title saying what kind of data this is. */
  scope?: string
}

export const MODULES: Module[] = [
  {
    id: 'home', icon: House, title: 'Home', base: '/home', perm: null, needsProject: false,
    match: ['/projects', '/company', '/talent', '/attendance', '/settings'],
    scope: 'Company-wide · not tied to one project',
    sections: [
      { label: 'Overview', items: [
        { to: '/home', label: 'Dashboard', icon: LayoutGrid, end: true },
        { to: '/projects', label: 'Portfolio', icon: Crown, end: true },
        { to: '/attendance', label: 'Attendance', icon: Clock },
      ] },
      { label: 'Company data', items: [
        { to: '/company/projects', label: 'Projects', icon: FolderCog },
        { to: '/company/clients', label: 'Clients', icon: Building2 },
        { to: '/company/roles', label: 'Roles & positions', icon: BriefcaseBusiness },
        { to: '/talent', label: 'Talent Pool', icon: Users },
      ] },
      { label: 'Admin', items: [{ to: '/settings', label: 'Users, roles & settings', icon: Settings }] },
    ],
  },
  {
    id: 'hr', icon: UserSearch, title: 'Hiring (HR)', base: '/hr', perm: 'module.hr', needsProject: true,
    sections: [
      { label: 'Recruitment', items: [
        { to: '/hr', label: 'Pipeline', icon: FolderKanban, end: true },
        { to: '/hr/positions', label: 'Openings & tests', icon: ClipboardCheck },
      ] },
      { label: 'Management', items: [
        { to: '/hr/sharing', label: 'Share links', icon: Link2 },
        { to: '/hr/settings', label: 'Pipeline settings', icon: SlidersHorizontal },
      ] },
    ],
  },
  {
    id: 'pm', icon: SquareKanban, title: 'Delivery (PM)', base: '/pm', perm: 'module.pm', needsProject: true,
    sections: [
      { label: 'Across projects', items: [
        { to: '/pm', label: 'Delivery overview', icon: LayoutGrid, end: true },
        { to: '/pm/finance', label: 'Financial dashboard', icon: ChartColumn },
        { to: '/pm/billing', label: 'Billing & reminders', icon: BellRing },
        { to: '/pm/bills', label: 'Invoices in (vendors)', icon: Inbox },
      ] },
      { label: 'Selected project', items: [
        { to: '/pm/info', label: 'Project info', icon: Info },
        { to: '/pm/progress', label: 'Progress timeline', icon: ChartGantt },
        { to: '/pm/meetings', label: 'Meetings', icon: CalendarClock },
        { to: '/pm/invoices', label: 'Invoices out', icon: Receipt },
        { to: '/pm/dashboard', label: 'Project dashboard', icon: Gauge, feature: 'any' },
        { to: '/pm/updates', label: 'Status updates', icon: Megaphone, feature: 'updates' },
        { to: '/pm/board', label: 'Work board', icon: ClipboardList, feature: 'board' },
        { to: '/pm/timeline', label: 'Timeline', icon: CalendarRange, feature: 'timeline' },
        { to: '/pm/risks', label: 'Risks & issues', icon: ShieldAlert, feature: 'risks' },
        { to: '/pm/team', label: 'Team', icon: UsersRound, feature: 'team' },
        { to: '/pm/budget', label: 'Budget', icon: Wallet, feature: 'budget' },
      ] },
      { label: 'Management', items: [{ to: '/pm/settings', label: 'PM settings', icon: SlidersHorizontal }] },
    ],
  },
  {
    id: 'mkt', icon: Megaphone, title: 'Marketing', base: '/mkt', perm: 'module.mkt', needsProject: false,
    scope: 'Company-wide leads and outreach',
    sections: [
      { label: 'Sales', items: [
        { to: '/mkt', label: 'Lead pipeline', icon: FolderKanban, end: true },
        { to: '/mkt/email', label: 'Email outreach', icon: Mail },
        { to: '/mkt/broadcast', label: 'Broadcast', icon: Send },
        { to: '/mkt/meetings', label: 'Meetings & follow-up', icon: CalendarCheck },
      ] },
      { label: 'Management', items: [{ to: '/mkt/settings', label: 'Microsoft & stages', icon: SlidersHorizontal }, { to: '/mkt/test', label: 'Microsoft test lab', icon: FlaskConical }] },
    ],
  },
]

/** Label that appears to the right of a rail button on hover or keyboard focus. */
function RailTip({ label, children }: { label: React.ReactNode; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="right" sideOffset={10}>{label}</TooltipContent>
    </Tooltip>
  )
}

export function AppShell() {
  const { pathname } = useLocation()
  const nav = useNavigate()
  const can = useCan()
  const { projects, activeProjectId, setProject } = useStore()
  const logout = useAuth((s) => s.logout)
  const { user, role } = useCurrentUser()
  const billingAlerts = useBillingAlerts()
  useAutoDrafts(can('pm.invoice'))
  useBroadcastAutoResume()
  const storageFailed = useStorageFailed()
  const syncError = useApiStatus((s) => s.error)
  const within = (p: string) => pathname === p || pathname.startsWith(p + '/')
  const current = MODULES.find((m) => within(m.base) || m.match?.some(within))
  const onProjectPage = needsProject(pathname)
  const activeProject = projects.find((p) => p.id === activeProjectId)
  // Every module stays in the rail; the ones this role can't open are shown locked.
  const locked = (path: string) => !canOpen(can, path)
  const features = (projects.find((p) => p.id === activeProjectId) ?? projects[0])?.pmFeatures
  const shown = (n: NavItem) => !n.feature || (n.feature === 'any' ? !!features && Object.values(features).some(Boolean) : !!features?.[n.feature])
  const sections = (current?.sections ?? []).map((sec) => ({ ...sec, items: sec.items.filter(shown) })).filter((sec) => sec.items.length)
  const crumb = current?.sections.flatMap((x) => x.items).filter((n) => (n.end ? pathname === n.to : within(n.to))).sort((x, y) => y.to.length - x.to.length)[0]?.label
  const initials = user.name.split(/[\s(]/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

  return (
    <div className="flex h-screen bg-background text-foreground">
      {/* Layer 1: modules */}
      <aside className="flex w-14 shrink-0 flex-col items-center border-r bg-background py-3">
        <RailTip label={BRAND_NAME}>
          <div className="mb-3 grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
            <BrandLogo className="size-4" />
          </div>
        </RailTip>
        <div className="mb-3 h-px w-6 bg-border" />
        <div className="flex flex-col items-center gap-1.5">
          {MODULES.map((m, i) => (<div key={m.id} className="flex flex-col items-center gap-1.5">
            {i === 1 && <div className="my-1.5 h-px w-6 bg-border" aria-hidden />}
            <RailTip label={<>{m.title}{locked(m.base) && ' (locked)'}{m.id === 'pm' && billingAlerts > 0 && ` · ${billingAlerts} billing item${billingAlerts === 1 ? '' : 's'} need action`}</>}>
              <button
                aria-label={m.title}
                onClick={() => nav(m.base)}
                className={cn(
                  'relative grid size-9 place-items-center rounded-lg transition-colors',
                  current?.id === m.id ? 'bg-primary/10 text-foreground ring-2 ring-foreground' : 'bg-muted text-muted-foreground hover:bg-muted/70',
                  locked(m.base) && 'opacity-50',
                )}
              >
                <m.icon className="size-[18px]" />
                {locked(m.base) && <Lock className="absolute -right-1 -bottom-1 size-3 rounded-full bg-background p-0.5 text-muted-foreground ring-1 ring-border" />}
                {m.id === 'pm' && billingAlerts > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 grid min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] leading-4 font-semibold text-white">{billingAlerts}</span>
                )}
              </button>
            </RailTip>
          </div>))}
        </div>
        <div className="mt-auto flex flex-col items-center gap-2">
          <div className="my-1 h-px w-6 bg-border" />
          <DropdownMenu>
            <RailTip label={<>{user.name} · {role.name}</>}>
              <DropdownMenuTrigger render={<button aria-label={`Account menu for ${user.name}`} className="grid size-9 place-items-center rounded-full bg-muted text-xs font-semibold hover:bg-muted/70" />}>
                {initials}
              </DropdownMenuTrigger>
            </RailTip>
            <DropdownMenuContent side="right" align="end" className="min-w-56">
              <div className="px-2 py-1.5">
                <div className="text-sm font-medium">{user.name}</div>
                <div className="text-xs text-muted-foreground">{user.email} · {role.name}</div>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => nav('/settings?tab=account')}><Settings /> Account & password</DropdownMenuItem>
              <DropdownMenuItem onClick={() => { logout(); nav('/login', { replace: true }) }}><LogOut /> Sign out</DropdownMenuItem>
              <DropdownMenuSeparator />
              <VersionInfo />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {/* Layer 2: pages of the selected module */}
      {current && (
        <aside className="flex w-60 shrink-0 flex-col border-r bg-sidebar">
          <div className="border-b px-4 py-4">
            <div className="text-[15px] font-semibold tracking-tight">{current.title}</div>
            {current.needsProject && onProjectPage ? (
              <div className="mt-2 space-y-1">
                <div className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">Project workspace</div>
                <NativeSelect
                  className="w-full"
                  value={activeProjectId}
                  onChange={setProject}
                  options={projects.filter((p) => p.status === 'active').map((p) => ({ value: p.id, label: p.name }))}
                />
              </div>
            ) : <div className="mt-0.5 text-xs text-muted-foreground">{current.scope ?? 'Across all projects'}</div>}
          </div>
          <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
            {sections.map((sec) => (
              <div key={sec.label} className="space-y-1">
                <div className="px-2 pb-1 text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">{sec.label}</div>
                {sec.items.map((n) => (
                  <NavLink
                    key={n.to}
                    to={n.to}
                    end={n.end}
                    className={({ isActive }) =>
                      cn('flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground', locked(n.to) && 'opacity-60', isActive && 'bg-muted font-medium text-foreground')
                    }
                  >
                    <n.icon className="size-4" /> {n.label}
                    {locked(n.to) && <Lock className="ml-auto size-3.5 opacity-60" />}
                  </NavLink>
                ))}
              </div>
            ))}
          </nav>
          <ClockWidget />
          {!API_ON && <div className="border-t px-4 py-2 text-xs text-muted-foreground">Demo mode · data stays in this browser</div>}
        </aside>
      )}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {storageFailed && (
          <div role="alert" className="flex items-center gap-2 border-b border-red-300 bg-red-50 px-4 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
            <TriangleAlert className="size-4 shrink-0" />
            <span><b>Your browser storage is full or blocked.</b> Recent changes are not being saved and will be lost on reload. Export what you need (CSV) now; large lists need the server database.</span>
          </div>
        )}
        <LocalDataBanner />
        {syncError && (
          <div role="alert" className="flex items-center gap-2 border-b border-red-300 bg-red-50 px-4 py-2 text-sm text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100">
            <TriangleAlert className="size-4 shrink-0" />
            <span className="flex-1">{syncError}</span>
            <button type="button" onClick={() => useApiStatus.getState().clear()} className="rounded px-2 py-0.5 text-xs font-medium underline underline-offset-4">Dismiss</button>
          </div>
        )}
        {current && current.id !== 'home' && (
          <div className="flex h-9 shrink-0 items-center gap-1.5 border-b px-5 text-xs text-muted-foreground">
            {current.needsProject && onProjectPage && activeProject ? (
              <><span className="font-medium text-foreground">{activeProject.name}</span><ChevronRight className="size-3" /></>
            ) : <><span>Company-wide</span><ChevronRight className="size-3" /></>}
            <span>{current.title}</span>
            {crumb && <><ChevronRight className="size-3" /><span className="text-foreground">{crumb}</span></>}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-hidden"><Outlet /></div>
      </main>
      <Toaster />
    </div>
  )
}
