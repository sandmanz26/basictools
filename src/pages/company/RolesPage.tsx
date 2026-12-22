import { useMemo, useState } from 'react'
import { Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { NativeSelect } from '@/components/NativeSelect'
import { Card, Empty, PageHeader, pageCls } from '@/components/pm/ui'
import { LEVELS } from '@/lib/constants'
import { findRole, PLACEHOLDER_TITLE, roleKey, roleUsage } from '@/lib/jobRoles'
import { toast } from '@/lib/toast'
import { useCan, useStore } from '@/store'
import type { JobRole } from '@/types'

const ALL = '__all__'
const NONE = '__none__'

/** Company data → Roles & positions: the company-wide role catalog that per-project positions pick their title from. */
export default function RolesPage() {
  const { jobRoles, positions, projects, deleteJobRole } = useStore()
  const canEdit = useCan()('positions.edit')
  const [q, setQ] = useState('')
  const [dept, setDept] = useState(ALL)
  const [editing, setEditing] = useState<JobRole | 'new' | null>(null)

  const usage = useMemo(() => roleUsage(positions), [positions])
  const departments = useMemo(() => [...new Set(jobRoles.map((r) => r.department.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [jobRoles])
  const projectName = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])

  const list = useMemo(() => {
    const k = q.trim().toLowerCase()
    return jobRoles
      .filter((r) => dept === ALL || (dept === NONE ? !r.department.trim() : r.department.trim() === dept))
      .filter((r) => !k || r.title.toLowerCase().includes(k) || r.department.toLowerCase().includes(k) || r.description.toLowerCase().includes(k))
      .sort((a, b) => a.title.localeCompare(b.title))
  }, [jobRoles, q, dept])

  // Position titles used in projects that are not in the catalog yet (typed before the catalog existed, or imported).
  const missing = useMemo(() => {
    const seen = new Set<string>()
    return positions.filter((p) => {
      const k = roleKey(p.title)
      if (!k || k === roleKey(PLACEHOLDER_TITLE) || seen.has(k) || findRole(jobRoles, p.title)) return false
      seen.add(k)
      return true
    })
  }, [positions, jobRoles])

  const remove = (r: JobRole) => {
    const u = usage(r.title)
    const note = u.positions ? `\n\n${u.positions} position(s) in ${u.projects} project(s) use this title. They keep their title; it just won't be suggested any more.` : ''
    if (!confirm(`Remove “${r.title}” from the role catalog?${note}`)) return
    deleteJobRole(r.id)
    toast(`“${r.title}” removed from the catalog`)
  }

  return (
    <div className={pageCls}>
      <div className="mx-auto max-w-5xl space-y-5">
        <PageHeader
          title="Roles & positions"
          desc="Company-wide list of job roles. Positions in each project pick their title from here, so the same role is named the same way everywhere."
          actions={canEdit && <Button onClick={() => setEditing('new')}><Plus /> New role</Button>}
        />
        {!canEdit && <div className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">Your role can view the catalog. Admin, HR and project managers can add or change roles.</div>}

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input aria-label="Search roles" placeholder="Search roles…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
          </div>
          <NativeSelect ariaLabel="Department" className="w-52" value={dept} onChange={setDept}
            options={[{ value: ALL, label: 'All departments' }, ...departments.map((d) => ({ value: d, label: d })), { value: NONE, label: 'No department' }]} />
        </div>

        {list.length === 0 ? (
          <Empty>{jobRoles.length === 0 ? 'No roles in the catalog yet.' : 'No roles match your search.'}</Empty>
        ) : (
          <div className="overflow-x-auto rounded-xl border bg-card">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium">Department</th>
                  <th className="px-3 py-2 font-medium">Level</th>
                  <th className="px-3 py-2 text-right font-medium">Projects</th>
                  <th className="px-3 py-2 text-right font-medium">Open positions</th>
                  {canEdit && <th className="w-20 px-3 py-2" />}
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const u = usage(r.title)
                  const where = [...new Set(positions.filter((p) => roleKey(p.title) === roleKey(r.title)).map((p) => projectName.get(p.projectId) ?? ''))].filter(Boolean).join(', ')
                  return (
                    <tr key={r.id} className="border-t hover:bg-muted/30">
                      <td className="px-3 py-2">
                        <div className="font-medium">{r.title}</div>
                        {r.description && <div className="line-clamp-1 text-xs text-muted-foreground">{r.description}</div>}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">{r.department || '—'}</td>
                      <td className="px-3 py-2 text-muted-foreground">{r.level || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums" title={where || undefined}>{u.projects}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{u.open}<span className="text-muted-foreground"> / {u.positions}</span></td>
                      {canEdit && (
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <Button variant="ghost" size="icon-sm" aria-label={`Edit ${r.title}`} onClick={() => setEditing(r)}><Pencil /></Button>
                          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${r.title}`} onClick={() => remove(r)}><Trash2 className="text-destructive" /></Button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}

        {canEdit && missing.length > 0 && (
          <Card title="Position titles not in the catalog" action={<Button size="sm" variant="outline" onClick={() => { missing.forEach((p) => useStore.getState().addJobRole({ title: p.title, department: p.department, level: p.level })); toast(`${missing.length} role(s) added to the catalog`) }}><Plus /> Add all</Button>}>
            <div className="flex flex-wrap gap-2">
              {missing.map((p) => (
                <button key={p.id} onClick={() => { useStore.getState().addJobRole({ title: p.title, department: p.department, level: p.level }); toast(`“${p.title}” added to the catalog`) }}
                  className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted">+ {p.title}</button>
              ))}
            </div>
          </Card>
        )}
      </div>
      {editing && <RoleDialog role={editing === 'new' ? null : editing} departments={departments} onClose={() => setEditing(null)} />}
    </div>
  )
}

function RoleDialog({ role, departments, onClose }: { role: JobRole | null; departments: string[]; onClose: () => void }) {
  const { jobRoles, addJobRole, updateJobRole } = useStore()
  const [title, setTitle] = useState(role?.title ?? '')
  const [department, setDepartment] = useState(role?.department ?? '')
  const [level, setLevel] = useState(role?.level ?? '')
  const [description, setDescription] = useState(role?.description ?? '')
  const dup = findRole(jobRoles, title)
  const clash = !!dup && dup.id !== role?.id
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    const t = title.trim()
    if (!t || clash) return
    const data = { title: t, department: department.trim(), level, description: description.trim() }
    if (role) updateJobRole(role.id, data)
    else addJobRole(data)
    toast(role ? `“${t}” saved` : `“${t}” added to the catalog`)
    onClose()
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{role ? 'Edit role' : 'New role'}</DialogTitle>
            <DialogDescription>{role ? 'Renaming a role does not rename positions that already use it.' : 'The role becomes available as a position title in every project.'}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="jr-title">Title</Label>
            <Input id="jr-title" autoFocus required maxLength={200} placeholder="e.g. Frontend Engineer" value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={clash} />
            {clash && <p className="text-xs text-destructive">“{dup?.title}” is already in the catalog.</p>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="jr-dept">Department</Label>
              <Input id="jr-dept" list="jr-depts" maxLength={120} placeholder="e.g. Engineering" value={department} onChange={(e) => setDepartment(e.target.value)} />
              <datalist id="jr-depts">{departments.map((d) => <option key={d} value={d} />)}</datalist>
            </div>
            <div className="space-y-1">
              <Label>Level</Label>
              <NativeSelect className="w-full" value={level} onChange={setLevel} options={[{ value: '', label: 'Any level' }, ...LEVELS.map((l) => ({ value: l, label: l }))]} />
            </div>
          </div>
          <div className="space-y-1"><Label htmlFor="jr-desc">Description</Label><Textarea id="jr-desc" rows={3} maxLength={10_000} placeholder="What this role does (optional)" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!title.trim() || clash}>{role ? 'Save' : 'Add role'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
