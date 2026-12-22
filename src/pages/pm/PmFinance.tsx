import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowDown, ArrowUp, CalendarClock, CircleDollarSign, Download, FileText, Receipt, TriangleAlert, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/NativeSelect'
import { Card, Empty, HealthBadge, PageHeader, pageCls } from '@/components/pm/ui'
import { useStore } from '@/store'
import { money } from '@/lib/pm'
import { CURRENCIES, fmtTotals, type Totals } from '@/lib/money'
import { cashForecast, financeFlag, isEmptyTotals, monthlyFlow, projectFinance, summarize, type ProjectFinance } from '@/lib/finance'
import { localToday } from '@/lib/billing'
import { downloadCsv } from '@/lib/csv'
import { exportName } from '@/lib/importExport'
import { cn } from '@/lib/utils'
import type { Currency } from '@/types'

const th = 'border-b bg-muted px-3 py-2 text-left text-xs font-semibold whitespace-nowrap text-muted-foreground'
const FLAG_TONE = {
  red: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  green: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  muted: 'bg-muted text-muted-foreground',
} as const

type SortKey = 'name' | 'budget' | 'billed' | 'paid' | 'outstanding' | 'overdue' | 'cost' | 'margin'
/** Sorting needs one number: rupiah first, other currencies only break ties. Amounts are never added across currencies. */
const sortVal = (t: Totals) => [t.IDR ?? 0, t.USD ?? 0, t.JPY ?? 0]
const cmpTotals = (a: Totals, b: Totals) => { const x = sortVal(a), y = sortVal(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] }

function Kpi({ icon: Icon, label, value, sub, tone }: { icon: typeof Wallet; label: string; value: string; sub?: ReactNode; tone?: string }) {
  return (
    <Card>
      <div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="size-4" /> {label}</div>
      <div className={cn('mt-1 text-xl font-semibold tabular-nums', tone)}>{value}</div>
      {sub && <div className="mt-1 text-xs text-muted-foreground">{sub}</div>}
    </Card>
  )
}

export default function PmFinance() {
  const { projects, invoices, bills, budget, schedules, scheduleEvents, setProject } = useStore()
  const nav = useNavigate()
  const today = localToday()
  const [status, setStatus] = useState('active')
  const [client, setClient] = useState('')
  const [manager, setManager] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'outstanding', dir: -1 })

  const managers = useMemo(() => [...new Set(projects.map((p) => p.info.manager).filter(Boolean))].sort(), [projects])
  const clients = useMemo(() => [...new Set(projects.map((p) => p.info.client).filter(Boolean))].sort(), [projects])
  const scoped = useMemo(() => projects.filter((p) =>
    (status === 'all' || p.status === status) && (!client || p.info.client === client) && (!manager || p.info.manager === manager)), [projects, status, client, manager])
  const scopeIds = useMemo(() => new Set(scoped.map((p) => p.id)), [scoped])

  const rows = useMemo(() => {
    const list = scoped.map((p) => projectFinance(p, invoices, budget, today, bills))
    const val = (r: ProjectFinance): number | Totals | string => {
      switch (sort.key) {
        case 'name': return r.name.toLowerCase()
        case 'budget': return r.budget ?? 0
        case 'cost': return r.costActual
        default: return r[sort.key]
      }
    }
    return list.sort((a, b) => {
      const x = val(a), y = val(b)
      const c = typeof x === 'string' ? x.localeCompare(y as string) : typeof x === 'number' ? x - (y as number) : cmpTotals(x, y as Totals)
      return c * sort.dir || a.name.localeCompare(b.name)
    })
  }, [scoped, invoices, budget, today, sort, bills])

  const sum = summarize(rows)
  // Company-wide costs (no project) only belong in "out" while the view is not narrowed to some clients / PMs.
  const companyWide = !client && !manager && status !== 'archived'
  const f30 = cashForecast(30, today, invoices, schedules, scheduleEvents, projects, scopeIds, bills, companyWide)
  const f90 = cashForecast(90, today, invoices, schedules, scheduleEvents, projects, scopeIds, bills, companyWide)
  const months = monthlyFlow(invoices.filter((i) => scopeIds.has(i.projectId)), today)

  const filtered = !!(client || manager || status !== 'active')
  const open = (id: string) => { setProject(id); nav('/pm/invoices') }
  const sortBy = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 }))

  const exportRows = () => downloadCsv(exportName('project-finance'), [
    ['Project', 'State', 'Client', 'PM', 'Budget (IDR)', 'Billed', 'Paid', 'Outstanding', 'Overdue', 'Overdue invoices', 'Cost planned (IDR)', 'Cost actual (IDR)', 'Vendor invoices', 'Margin estimate', 'Flag'],
    ...rows.map((r) => [
      r.name, r.status, r.client, r.manager, r.budget ?? '', fmtTotals(r.billed), fmtTotals(r.paid), fmtTotals(r.outstanding), fmtTotals(r.overdue),
      r.overdueCount, r.costPlanned, r.costActual, fmtTotals(r.vendorCost), fmtTotals(r.margin), financeFlag(r).label,
    ]),
  ])

  const sortTh = (k: SortKey, children: ReactNode, right?: boolean) => (
    <th key={k} className={cn(th, right && 'text-right')} aria-sort={sort.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-foreground" onClick={() => sortBy(k)}>
        {children}{sort.key === k && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  )

  const costPct = sum.costPlanned ? Math.round((sum.costActual / sum.costPlanned) * 100) : null

  return (
    <div className={pageCls}>
      <div className="mx-auto max-w-7xl space-y-5">
        <PageHeader
          title="Financial dashboard"
          desc="Money across all projects: what was billed, collected, still owed and spent. Amounts stay in their own currency."
          actions={<Button variant="outline" disabled={rows.length === 0} onClick={exportRows}><Download /> Export ({rows.length})</Button>}
        />

        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect value={status} onChange={setStatus} ariaLabel="Project state" options={[{ value: 'active', label: 'Active projects' }, { value: 'archived', label: 'Archived' }, { value: 'all', label: 'All projects' }]} />
          <NativeSelect value={client} onChange={setClient} ariaLabel="Client" options={[{ value: '', label: 'Any client' }, ...clients.map((m) => ({ value: m, label: m }))]} />
          <NativeSelect value={manager} onChange={setManager} ariaLabel="Project manager" options={[{ value: '', label: 'Any PM' }, ...managers.map((m) => ({ value: m, label: m }))]} />
          {filtered && <Button variant="ghost" size="sm" onClick={() => { setStatus('active'); setClient(''); setManager('') }}>Clear</Button>}
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{rows.length} of {projects.length} projects</span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Kpi icon={CircleDollarSign} label="Contract value (budget)" value={money(sum.budget)} sub={`${sum.projects} project${sum.projects === 1 ? '' : 's'}`} />
          <Kpi icon={FileText} label="Billed" value={fmtTotals(sum.billed, true)} sub="sent and paid invoices" />
          <Kpi icon={Wallet} label="Collected" value={fmtTotals(sum.paid, true)} sub="received plus tax withheld" />
          <Kpi icon={Receipt} label="Outstanding" value={fmtTotals(sum.outstanding, true)} sub="still owed by clients" />
          <Kpi icon={TriangleAlert} label="Overdue" value={fmtTotals(sum.overdue, true)} tone={sum.overdueCount ? 'text-red-600' : undefined}
            sub={sum.overdueCount ? <span className="font-medium text-red-600">{sum.overdueCount} invoice{sum.overdueCount === 1 ? '' : 's'} past due</span> : 'none overdue'} />
          <Kpi icon={CircleDollarSign} label="Costs (actual / planned)" value={`${money(sum.costActual)} / ${money(sum.costPlanned)}`}
            tone={costPct != null && costPct > 100 ? 'text-amber-600' : undefined} sub={<>{costPct == null ? 'no budget lines' : `${costPct}% of planned spent`}{!isEmptyTotals(sum.vendorCost) && <> · vendor invoices {fmtTotals(sum.vendorCost, true)}</>}</>} />
          <Kpi icon={CalendarClock} label="Expected in, next 30 days" value={fmtTotals(f30.in, true)} sub={<>Out: {fmtTotals(f30.out, true)}{!companyWide && ' (these projects only)'}</>} />
          <Kpi icon={CalendarClock} label="Expected in, next 90 days" value={fmtTotals(f90.in, true)} sub={<>Out: {fmtTotals(f90.out, true)}{!companyWide && ' (these projects only)'}</>} />
        </div>

        <MonthChart months={months} />

        {rows.length === 0 ? <Empty>No projects match.</Empty> : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full min-w-[72rem] text-sm">
              <thead><tr>
                {sortTh('name', 'Project')}
                <th className={th}>Client / PM</th>
                {sortTh('budget', 'Budget', true)}
                {sortTh('billed', 'Billed', true)}
                {sortTh('paid', 'Paid', true)}
                {sortTh('outstanding', 'Outstanding', true)}
                {sortTh('overdue', 'Overdue', true)}
                {sortTh('cost', 'Cost actual / planned', true)}
                {sortTh('margin', 'Margin est.', true)}
                <th className={th}>Health</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const flag = financeFlag(r)
                  return (
                    <tr key={r.projectId} className="cursor-pointer border-t hover:bg-muted/30" onClick={() => open(r.projectId)} title="Open invoices">
                      <td className="px-3 py-2.5"><div className="font-medium">{r.name}{r.status === 'archived' && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">archived</span>}</div></td>
                      <td className="px-3 py-2.5"><div>{r.client || '—'}</div><div className="text-xs text-muted-foreground">PM {r.manager || '—'}</div></td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(r.budget)}{r.billedPct != null && <div className="text-xs text-muted-foreground">{Math.round(r.billedPct)}% billed</div>}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtTotals(r.billed, true)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtTotals(r.paid, true)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{fmtTotals(r.outstanding, true)}</td>
                      <td className={cn('px-3 py-2.5 text-right tabular-nums', r.overdueCount && 'font-medium text-red-600')}>
                        {r.overdueCount ? <>{fmtTotals(r.overdue, true)}<div className="text-xs">{r.overdueCount} invoice{r.overdueCount === 1 ? '' : 's'}</div></> : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {r.costPlanned || r.costActual ? <>{money(r.costActual)} / {money(r.costPlanned)}{r.costPct != null && <div className={cn('text-xs', r.costPct > 100 ? 'font-medium text-amber-600' : 'text-muted-foreground')}>{Math.round(r.costPct)}%</div>}</> : !isEmptyTotals(r.vendorCost) ? null : <span className="text-muted-foreground">—</span>}
                        {!isEmptyTotals(r.vendorCost) && <div className="text-xs text-muted-foreground">vendor inv. {fmtTotals(r.vendorCost, true)}</div>}
                      </td>
                      <td className={cn('px-3 py-2.5 text-right tabular-nums', (r.margin.IDR ?? 0) < 0 && 'text-red-600')}>{fmtTotals(r.margin, true)}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-col items-start gap-1">
                          <HealthBadge health={r.health} />
                          <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-medium', FLAG_TONE[flag.tone])}>{flag.label}</span>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Margin estimate = billed minus incoming (vendor) invoices booked on the project minus the actual cost on budget lines. Budget lines are in rupiah.
          Do not also enter a vendor invoice as a budget-line actual, or it is counted twice.
          Expected cash in counts open invoices by due date and invoices schedules still have to release (release date plus payment term);
          out counts open incoming invoices by due date and payable schedules that have no incoming invoice yet.
        </p>
      </div>
    </div>
  )
}

/** Billed vs collected for the last 6 months, one small chart per currency that has any activity. */
function MonthChart({ months }: { months: ReturnType<typeof monthlyFlow> }) {
  const used = CURRENCIES.map((c) => c.id).filter((c) => months.some((m) => (m.billed[c] ?? 0) || (m.collected[c] ?? 0)))
  const [cur, setCur] = useState<Currency | ''>('')
  const active = cur && used.includes(cur) ? cur : used[0]
  if (!active) return <Card title="Billed vs collected (last 6 months)"><div className="text-sm text-muted-foreground">No invoices in the last 6 months.</div></Card>
  const max = Math.max(1, ...months.flatMap((m) => [m.billed[active] ?? 0, m.collected[active] ?? 0]))
  const H = 120
  return (
    <Card
      title="Billed vs collected (last 6 months)"
      action={used.length > 1 && (
        <div className="flex gap-1" role="group" aria-label="Currency">
          {used.map((c) => <Button key={c} size="xs" variant={c === active ? 'default' : 'outline'} aria-pressed={c === active} onClick={() => setCur(c)}>{c}</Button>)}
        </div>
      )}
    >
      <div className="mb-2 flex gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-sky-500" /> Billed</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-emerald-500" /> Collected</span>
      </div>
      <div className="grid grid-cols-6 gap-3">
        {months.map((m) => {
          const b = m.billed[active] ?? 0, c = m.collected[active] ?? 0
          const tip = `${m.label}: billed ${fmtTotals({ [active]: b })}, collected ${fmtTotals({ [active]: c })}`
          return (
            <div key={m.month} className="flex flex-col items-center gap-1" title={tip} aria-label={tip}>
              <div className="flex w-full items-end justify-center gap-1" style={{ height: H }}>
                <div className="w-1/3 max-w-6 rounded-t bg-sky-500" style={{ height: `${(b / max) * 100}%`, minHeight: b ? 2 : 0 }} />
                <div className="w-1/3 max-w-6 rounded-t bg-emerald-500" style={{ height: `${(c / max) * 100}%`, minHeight: c ? 2 : 0 }} />
              </div>
              <div className="text-xs text-muted-foreground">{m.label}</div>
              <div className="text-[10px] text-muted-foreground tabular-nums">{fmtTotals({ [active]: b }, true)}</div>
            </div>
          )
        })}
      </div>
    </Card>
  )
}
