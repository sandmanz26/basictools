import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Archive, ArchiveRestore, Copy, FolderKanban, Plus, Search, SquareKanban, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect } from '@/components/NativeSelect'
import { cn } from '@/lib/utils'
import { canOpen } from '@/lib/access'
import { effectiveStatus, outstanding } from '@/lib/pm'
import { fmtTotals } from '@/lib/money'
import { fmtDate } from '@/lib/constants'
import { useCan, useStore } from '@/store'
import type { Project } from '@/types'

/**
 * Company data → Projects: the one place to create, rename, archive and delete projects and to say
 * which client each one is for. Hiring (HR) and Delivery (PM) are workspaces that open a project from here.
 */
export default function ProjectsPage() {
  const { projects, candidates, positions, invoices, activeProjectId, setProject, addProject, updateProject, updateInfo, deleteProject, duplicateProject } = useStore()
  const can = useCan()
  const canManage = can('projects.manage')
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'active' | 'archived' | 'all'>('active')
  const [clientFilter, setClientFilter] = useState(params.get('client') ?? '')
  const [newName, setNewName] = useState('')
  const [newClient, setNewClient] = useState(params.get('client') ?? '')

  const clients = useMemo(() => [...new Set(projects.map((p) => p.info.client.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [projects])
  const rows = projects.filter((p) =>
    (status === 'all' || p.status === status) && (!clientFilter || p.info.client.trim() === clientFilter) &&
    (!q || `${p.name} ${p.info.client} ${p.info.manager}`.toLowerCase().includes(q.toLowerCase())))
  const selId = params.get('id') ?? activeProjectId
  const project: Project | undefined = projects.find((p) => p.id === selId) ?? rows[0] ?? projects[0]
  const select = (id: string) => setParams((p) => { const n = new URLSearchParams(p); n.set('id', id); return n }, { replace: true })
  const countC = (id: string) => candidates.filter((c) => c.projectId === id && !c.archived).length
  const countP = (id: string) => positions.filter((x) => x.projectId === id).length
  const open = (id: string, to: string) => { setProject(id); nav(to) }

  const create = () => {
    if (!newName.trim()) return
    const id = addProject(newName.trim(), '')
    if (newClient.trim()) updateInfo(id, { client: newClient.trim() })
    setNewName(''); select(id)
  }

  return (
    <div className="flex h-full">
      <div className="flex w-80 shrink-0 flex-col border-r">
        <div className="space-y-2 p-4 pb-3">
          <div>
            <h1 className="font-semibold">Projects</h1>
            <p className="text-xs text-muted-foreground">Master list. Each project belongs to a client and opens in Hiring and Delivery.</p>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 pl-8" placeholder="Search project, client, PM…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <NativeSelect className="flex-1" value={status} onChange={(v) => setStatus(v as typeof status)} options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }, { value: 'all', label: 'All' }]} />
            <NativeSelect className="flex-1" value={clientFilter} onChange={setClientFilter} options={[{ value: '', label: 'Any client' }, ...clients.map((c) => ({ value: c, label: c }))]} />
          </div>
        </div>
        <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-2">
          {rows.length === 0 && <div className="px-3 py-6 text-center text-sm text-muted-foreground">No projects match.</div>}
          {rows.map((p) => (
            <button key={p.id} onClick={() => select(p.id)} className={cn('w-full rounded-lg px-3 py-2 text-left hover:bg-muted', project?.id === p.id && 'bg-muted')}>
              <div className="flex items-center gap-2 text-sm font-medium">
                <span className="truncate">{p.name}</span>
                {p.status === 'archived' && <span className="ml-auto rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">archived</span>}
              </div>
              <div className="truncate text-xs text-muted-foreground">{p.info.client || 'No client'} · {countC(p.id)} candidates · {countP(p.id)} positions</div>
            </button>
          ))}
        </div>
        {canManage && (
          <div className="space-y-2 border-t p-3">
            <div className="text-xs font-medium text-muted-foreground">New project</div>
            <Input className="h-8" placeholder="Project name" value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
            <div className="flex gap-2">
              <Input className="h-8" list="client-names" placeholder="Client (optional)" value={newClient} onChange={(e) => setNewClient(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
              <Button size="sm" disabled={!newName.trim()} onClick={create}><Plus /> Add</Button>
            </div>
          </div>
        )}
        <datalist id="client-names">{clients.map((c) => <option key={c} value={c} />)}</datalist>
      </div>

      <div className="min-w-0 flex-1 overflow-y-auto p-6">
        {!project ? (
          <div className="text-sm text-muted-foreground">{canManage ? 'No projects yet. Add the first one with the box on the left.' : 'No projects yet.'}</div>
        ) : (
          <div className="mx-auto max-w-4xl space-y-5">
            {!canManage && <div className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">Read only: your role can’t manage projects.</div>}
            <div className="flex flex-wrap items-start gap-3">
              <Input disabled={!canManage} aria-label="Project name" value={project.name} onChange={(e) => updateProject(project.id, { name: e.target.value })} className="h-10 min-w-60 flex-1 border-0 px-0 text-xl font-semibold shadow-none focus-visible:ring-0" />
              <div className="flex gap-2">
                {canOpen(can, '/hr') && <Button variant="outline" size="sm" disabled={project.status !== 'active'} onClick={() => open(project.id, '/hr')}><FolderKanban /> Open in Hiring</Button>}
                {canOpen(can, '/pm/info') && <Button variant="outline" size="sm" disabled={project.status !== 'active'} onClick={() => open(project.id, '/pm/info')}><SquareKanban /> Open in Delivery</Button>}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="pj-client">Client</Label>
                <Input id="pj-client" list="client-names" disabled={!canManage} placeholder="Which company is this for?" value={project.info.client} onChange={(e) => updateInfo(project.id, { client: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pj-pm">Project manager</Label>
                <Input id="pj-pm" disabled={!canManage} value={project.info.manager} onChange={(e) => updateInfo(project.id, { manager: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pj-start">Start date</Label>
                <Input id="pj-start" type="date" disabled={!canManage} value={project.info.startDate} onChange={(e) => updateInfo(project.id, { startDate: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="pj-end">End date</Label>
                <Input id="pj-end" type="date" disabled={!canManage} value={project.info.endDate} onChange={(e) => updateInfo(project.id, { endDate: e.target.value })} />
              </div>
            </div>
            <div className="space-y-1"><Label htmlFor="pj-desc">Description</Label><Textarea id="pj-desc" disabled={!canManage} rows={3} value={project.description} onChange={(e) => updateProject(project.id, { description: e.target.value })} /></div>

            <ProjectStats project={project} candidates={countC(project.id)} positions={countP(project.id)} invoices={invoices.filter((i) => i.projectId === project.id)} />

            {canManage && (
              <div className="flex flex-wrap gap-2 border-t pt-4">
                <Button variant="outline" onClick={() => select(duplicateProject(project.id))}><Copy /> Duplicate (stages + positions)</Button>
                <Button variant="outline" onClick={() => updateProject(project.id, { status: project.status === 'active' ? 'archived' : 'active' })}>
                  {project.status === 'active' ? <Archive /> : <ArchiveRestore />} {project.status === 'active' ? 'Archive project' : 'Restore project'}
                </Button>
                <Button variant="destructive" disabled={projects.length <= 1} onClick={() => { if (confirm(`Delete “${project.name}” with all its candidates, positions and share links?`)) { deleteProject(project.id); select(projects.find((p) => p.id !== project.id)!.id) } }}>
                  <Trash2 /> Delete project
                </Button>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Archived projects disappear from the workspace switcher but keep all their data. Budget, phase and stakeholders are edited in Delivery → Project info.</p>
          </div>
        )}
      </div>
    </div>
  )
}

function ProjectStats({ project, candidates, positions, invoices }: { project: Project; candidates: number; positions: number; invoices: ReturnType<typeof useStore.getState>['invoices'] }) {
  const overdue = invoices.filter((i) => effectiveStatus(i) === 'overdue').length
  const tiles = [
    { label: 'Candidates', value: String(candidates) },
    { label: 'Positions', value: String(positions) },
    { label: 'Outstanding invoices', value: invoices.length ? fmtTotals(outstanding(invoices), true) : '—', tone: overdue ? 'text-red-600' : '' , sub: overdue ? `${overdue} overdue` : `${invoices.length} invoices` },
    { label: 'Created', value: fmtDate(project.createdAt) },
  ]
  return (
    <div className="grid grid-cols-2 gap-3 text-sm xl:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-xl border p-3">
          <div className={cn('text-lg font-semibold break-words tabular-nums', t.tone)}>{t.value}</div>
          <div className="text-xs text-muted-foreground">{t.label}{t.sub && ` · ${t.sub}`}</div>
        </div>
      ))}
    </div>
  )
}
