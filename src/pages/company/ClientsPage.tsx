import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Building2, Pencil, Plus, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Card, Empty, PageHeader, pageCls } from '@/components/pm/ui'
import { billedTotals, effectiveStatus, money, outstanding } from '@/lib/pm'
import { fmtTotals } from '@/lib/money'
import { fmtDate } from '@/lib/constants'
import { cn } from '@/lib/utils'
import { useCan, useStore } from '@/store'
import { NONE, groupClients, type ClientRow } from '@/lib/clients'

/** Company data → Clients: who we work for, their projects, and what they still owe. */
export default function ClientsPage() {
  const { projects, invoices, updateInfo } = useStore()
  const canManage = useCan()('projects.manage')
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [renaming, setRenaming] = useState<ClientRow | null>(null)
  const [newName, setNewName] = useState('')
  const all = useMemo(() => groupClients(projects, invoices), [projects, invoices])
  const rows = all.filter((r) => !q || `${r.name} ${r.projects.map((p) => p.name).join(' ')}`.toLowerCase().includes(q.toLowerCase()))
  const named = all.filter((r) => r.name !== NONE)

  const rename = () => {
    if (!renaming || !newName.trim()) return
    for (const p of renaming.projects) updateInfo(p.id, { client: newName.trim() })
    setRenaming(null)
  }

  return (
    <div className={pageCls}>
      <div className="mx-auto max-w-6xl space-y-5">
        <PageHeader
          title="Clients"
          desc="Every client and the projects done for them. A client is set on each project (Company data → Projects)."
          actions={canManage && <Button onClick={() => nav('/company/projects')}><Plus /> New project for a client</Button>}
        />
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 w-64 pl-8" placeholder="Search client or project…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{named.length} clients · {projects.length} projects</span>
        </div>

        {rows.length === 0 ? <Empty>No clients match.</Empty> : (
          <div className="grid gap-4 md:grid-cols-2">
            {rows.map((r) => {
              const active = r.projects.filter((p) => p.status === 'active')
              const overdue = r.invoices.filter((i) => effectiveStatus(i) === 'overdue').length
              const value = active.reduce((a, p) => a + (p.info.budget ?? 0), 0)
              const last = r.invoices.map((i) => i.issueDate).filter(Boolean).sort().at(-1)
              return (
                <Card key={r.name || 'none'} className={cn(r.name === NONE && 'border-dashed')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Building2 className="size-4 shrink-0 text-muted-foreground" />
                      <div className="truncate text-base font-semibold">{r.name || 'Projects without a client'}</div>
                    </div>
                    {canManage && r.name !== NONE && (
                      <Button size="sm" variant="ghost" aria-label={`Rename ${r.name}`} onClick={() => { setRenaming(r); setNewName(r.name) }}><Pencil className="size-3.5" /> Rename</Button>
                    )}
                  </div>
                  {r.name === NONE && <p className="mt-1 text-xs text-muted-foreground">Open each project and fill in its client so billing and reports group correctly.</p>}
                  <div className="mt-3 grid grid-cols-3 gap-2 text-sm">
                    <div className="rounded-lg bg-muted/40 p-2"><div className="font-semibold tabular-nums">{active.length}<span className="text-xs font-normal text-muted-foreground"> / {r.projects.length}</span></div><div className="text-xs text-muted-foreground">active projects</div></div>
                    <div className="rounded-lg bg-muted/40 p-2"><div className="truncate font-semibold tabular-nums">{value ? money(value) : '—'}</div><div className="text-xs text-muted-foreground">budget (active)</div></div>
                    <div className="rounded-lg bg-muted/40 p-2"><div className={cn('truncate font-semibold tabular-nums', overdue && 'text-red-600')}>{r.invoices.length ? fmtTotals(outstanding(r.invoices), true) : '—'}</div><div className="text-xs text-muted-foreground">{overdue ? `outstanding · ${overdue} overdue` : 'outstanding'}</div></div>
                  </div>
                  <div className="mt-3 space-y-1">
                    {r.projects.map((p) => (
                      <Link key={p.id} to={`/company/projects?id=${p.id}`} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted">
                        <span className={cn('size-1.5 rounded-full', p.status === 'active' ? 'bg-emerald-500' : 'bg-muted-foreground/40')} />
                        <span className="truncate">{p.name}</span>
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{p.info.manager ? `PM ${p.info.manager}` : p.status}</span>
                      </Link>
                    ))}
                  </div>
                  {(r.contacts.length > 0 || r.invoices.length > 0) && (
                    <div className="mt-3 space-y-0.5 border-t pt-2 text-xs text-muted-foreground">
                      {r.contacts.length > 0 && <div className="truncate">Contacts: {r.contacts.slice(0, 3).join(', ')}{r.contacts.length > 3 && ` +${r.contacts.length - 3}`}</div>}
                      {r.invoices.length > 0 && <div>Billed {fmtTotals(billedTotals(r.invoices), true)} · {r.invoices.length} invoices{last && ` · last ${fmtDate(last)}`}</div>}
                    </div>
                  )}
                </Card>
              )
            })}
          </div>
        )}
      </div>

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename client</DialogTitle>
            <DialogDescription>Changes the client on {renaming?.projects.length} project{renaming?.projects.length === 1 ? '' : 's'}. Use it to fix spelling or merge two names into one. Invoices already issued keep the name printed on them.</DialogDescription>
          </DialogHeader>
          <Input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && rename()} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
            <Button disabled={!newName.trim()} onClick={rename}>Rename</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
