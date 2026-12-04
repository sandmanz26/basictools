import { API_ON } from '@/api/client'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { KeyRound, Lock, Pencil, Plus, Trash2, UserPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { NativeSelect } from '@/components/NativeSelect'
import { Badge } from '@/components/ui/badge'
import { PasswordInput, PasswordRules } from '@/components/auth/PasswordInput'
import { FormError, FormNote } from '@/components/auth/AuthLayout'
import { Field } from '@/components/pm/ui'
import { MicrosoftCard } from '@/components/MicrosoftCard'
import { useAdmin, type Admin, type AdminRole, type AdminUser } from '@/components/settings/useAdmin'
import { useAuth } from '@/auth'
import { passwordOk } from '@/lib/auth'
import { useCan, useCurrentUser, useStore } from '@/store'
import { PERMISSIONS } from '@/lib/constants'

export default function SettingsPage() {
  const { users, reset } = useStore()
  const [params, setParams] = useSearchParams()
  const can = useCan()
  const canRoles = can('roles.manage')

  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="mx-auto max-w-5xl space-y-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-muted-foreground">Users, roles and permissions, and your own account (password and Microsoft connection).</p>
        </div>
        {!canRoles && <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground"><Lock className="size-4" /> Users, roles and data tools are locked for your role. You can still manage your own account.</div>}
        <Tabs value={canRoles ? params.get('tab') ?? 'users' : 'account'} onValueChange={(v) => setParams({ tab: v as string })}>
          <TabsList>
            {canRoles && <TabsTrigger value="users">Users{!API_ON && users.some((u) => u.status === 'pending') && <span className="ml-1.5 size-2 rounded-full bg-red-600" />}</TabsTrigger>}
            {canRoles && <TabsTrigger value="roles">Roles & permissions</TabsTrigger>}
            <TabsTrigger value="account">My account</TabsTrigger>
            {canRoles && !API_ON && <TabsTrigger value="data">Demo data</TabsTrigger>}
          </TabsList>

          {canRoles && <AdminTabs />}

          <TabsContent value="account" className="space-y-4 pt-4">
            <ChangePassword />
            <div className="space-y-1">
              <p className="text-sm text-muted-foreground">Your Microsoft connection is saved for your account only. Other people set up their own.</p>
              <MicrosoftCard canEdit />
            </div>
          </TabsContent>

          {canRoles && !API_ON && <TabsContent value="data" className="space-y-3 pt-4">
            <p className="text-sm text-muted-foreground">Everything is stored in this browser (localStorage). There is no backend yet.</p>
            <Button variant="destructive" onClick={() => confirm('Reset all data to the demo set?') && reset()}>Reset demo data</Button>
          </TabsContent>}
        </Tabs>
      </div>
    </div>
  )
}

/** Users and Roles tabs. Loaded only for people with "Manage roles". */
function AdminTabs() {
  const admin = useAdmin()
  const [error, setError] = useState('')
  const act = async (p: Promise<string>) => setError(await p)
  return (
    <>
      <TabsContent value="users" className="space-y-3 pt-4">
        <FormError>{error}</FormError>
        <UsersTab admin={admin} act={act} />
      </TabsContent>
      <TabsContent value="roles" className="space-y-3 pt-4">
        <FormError>{error}</FormError>
        <RolesTab admin={admin} act={act} />
      </TabsContent>
    </>
  )
}

const STATUS_ORDER: Record<string, number> = { pending: 0, active: 1, disabled: 2 }

function UsersTab({ admin, act }: { admin: Admin; act: (p: Promise<string>) => void }) {
  const { user: me } = useCurrentUser()
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [renaming, setRenaming] = useState<AdminUser | null>(null)
  const roleName = (id: string) => admin.roles.find((r) => r.id === id)?.name ?? '—'
  const roleOptions = admin.roles.map((r) => ({ value: r.id, label: r.name }))
  const needle = q.trim().toLowerCase()
  const list = admin.users
    .filter((u) => !needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle) || roleName(u.roleId).toLowerCase().includes(needle))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.name.localeCompare(b.name))
  const pending = admin.users.filter((u) => u.status === 'pending').length

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input className="max-w-64" placeholder="Search name, email or role" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="text-sm text-muted-foreground">{admin.users.length} user{admin.users.length === 1 ? '' : 's'}{pending > 0 && ` · ${pending} waiting for approval`}</span>
        <Button className="ml-auto" onClick={() => setAdding(true)}><UserPlus /> Add user</Button>
      </div>
      <p className="text-xs text-muted-foreground">People who sign up themselves wait here until you approve them. Users you add here can sign in straight away with the starting password you give them.</p>
      <div className="divide-y rounded-xl border">
        {admin.loading && <div className="px-4 py-6 text-sm text-muted-foreground">Loading users…</div>}
        {!admin.loading && list.length === 0 && <div className="px-4 py-6 text-sm text-muted-foreground">No users match.</div>}
        {list.map((u) => {
          const self = u.id === me.id
          return (
            <div key={u.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="grid size-8 place-items-center rounded-full bg-muted text-xs font-semibold">{u.name[0]?.toUpperCase()}</div>
              <div className="min-w-48 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {u.name}{self && <span className="text-xs font-normal text-muted-foreground">(you)</span>}
                  {u.status === 'pending' && <Badge variant="secondary">Waiting for approval</Badge>}
                  {u.status === 'disabled' && <Badge variant="outline">Disabled</Badge>}
                  <button aria-label={`Rename ${u.name}`} className="text-muted-foreground hover:text-foreground" onClick={() => setRenaming(u)}><Pencil className="size-3.5" /></button>
                </div>
                <div className="text-xs text-muted-foreground">{u.email}{u.lastLoginAt ? ` · last sign-in ${new Date(u.lastLoginAt).toLocaleDateString()}` : ''}</div>
              </div>
              <NativeSelect ariaLabel={`Role of ${u.name}`} disabled={self} value={u.roleId} onChange={(v) => act(admin.setRole(u.id, v))} options={roleOptions} />
              {!self && (
                <div className="flex gap-1">
                  {u.status !== 'active' && <Button size="xs" onClick={() => act(admin.setStatus(u, 'active'))}>{u.status === 'pending' ? 'Approve' : 'Enable'}</Button>}
                  {u.status === 'active' && <Button size="xs" variant="outline" onClick={() => act(admin.setStatus(u, 'disabled'))}>Disable</Button>}
                  <Button size="xs" variant="ghost" className="text-destructive" onClick={() => confirm(`Remove ${u.name}? They will no longer be able to sign in.`) && act(admin.removeUser(u.id))}>Remove</Button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <AddUserDialog open={adding} onClose={() => setAdding(false)} admin={admin} />
      <NameDialog
        open={!!renaming} title="Rename user" initial={renaming?.name ?? ''}
        onClose={() => setRenaming(null)}
        onSave={async (name) => { const e = renaming ? await admin.renameUser(renaming.id, name) : ''; if (!e) setRenaming(null); return e }}
      />
    </>
  )
}

const randomPassword = () => {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ'
  const pick = (s: string, n: number) => Array.from(crypto.getRandomValues(new Uint32Array(n)), (x) => s[x % s.length]).join('')
  return pick(abc, 8) + pick('23456789', 3)
}

function AddUserDialog({ open, onClose, admin }: { open: boolean; onClose: () => void; admin: Admin }) {
  const fallbackRole = admin.roles.find((r) => /viewer/i.test(r.name))?.id ?? admin.roles[0]?.id ?? ''
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [roleId, setRoleId] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => { setName(''); setEmail(''); setRoleId(''); setPassword(''); setError(''); onClose() }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const err = await admin.createUser({ name: name.trim(), email: email.trim(), password, roleId: roleId || fallbackRole })
    setBusy(false)
    if (err) setError(err)
    else close()
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle>Add user</DialogTitle>
            <DialogDescription>The account is active right away. Share the starting password with them privately; they can change it under My account.</DialogDescription>
          </DialogHeader>
          <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></Field>
          <Field label="Role"><NativeSelect className="w-full" value={roleId || fallbackRole} onChange={setRoleId} options={admin.roles.map((r) => ({ value: r.id, label: r.name }))} /></Field>
          <Field label="Starting password">
            <div className="flex gap-2">
              <div className="flex-1"><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></div>
              <Button type="button" variant="outline" onClick={() => setPassword(randomPassword())}><KeyRound /> Generate</Button>
            </div>
          </Field>
          <PasswordRules value={password} />
          <FormError>{error}</FormError>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim() || !email.trim() || !passwordOk(password)}>{busy ? 'Adding…' : 'Add user'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function NameDialog({ open, title, initial, initialDesc, withDesc, onClose, onSave }: {
  open: boolean; title: string; initial: string; initialDesc?: string; withDesc?: boolean
  onClose: () => void; onSave: (name: string, description: string) => Promise<string>
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>{open && <NameForm title={title} initial={initial} initialDesc={initialDesc ?? ''} withDesc={!!withDesc} onClose={onClose} onSave={onSave} />}</DialogContent>
    </Dialog>
  )
}

function NameForm({ title, initial, initialDesc, withDesc, onClose, onSave }: { title: string; initial: string; initialDesc: string; withDesc: boolean; onClose: () => void; onSave: (name: string, description: string) => Promise<string> }) {
  const [name, setName] = useState(initial)
  const [desc, setDesc] = useState(initialDesc)
  const [error, setError] = useState('')
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setError(await onSave(name.trim(), desc.trim())) }}>
      <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
      <Field label="Name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {withDesc && <Field label="Description (optional)"><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What this role is for" /></Field>}
      <FormError>{error}</FormError>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!name.trim()}>Save</Button>
      </DialogFooter>
    </form>
  )
}

function RolesTab({ admin, act }: { admin: Admin; act: (p: Promise<string>) => void }) {
  const [editing, setEditing] = useState<AdminRole | 'new' | null>(null)
  const count = (id: string) => admin.users.filter((u) => u.roleId === id).length
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm text-muted-foreground">Turn on what each role may do. The Admin role always has everything.</p>
        <Button className="ml-auto" variant="outline" onClick={() => setEditing('new')}><Plus /> Add role</Button>
      </div>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-sm">
          <thead className="bg-muted/60">
            <tr>
              <th className="px-4 py-2.5 text-left font-medium">Permission</th>
              {admin.roles.map((r) => (
                <th key={r.id} className="min-w-28 px-3 py-2.5 text-center align-top font-medium">
                  <div>{r.name}</div>
                  <div className="text-[11px] font-normal text-muted-foreground">{count(r.id)} user{count(r.id) === 1 ? '' : 's'}</div>
                  {!r.isAdmin && (
                    <div className="mt-1 flex justify-center gap-1">
                      <button aria-label={`Edit ${r.name}`} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={() => setEditing(r)}><Pencil className="size-3.5" /></button>
                      {!r.isSystem && <button aria-label={`Delete ${r.name}`} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive" onClick={() => confirm(`Delete the role “${r.name}”?`) && act(admin.removeRole(r.id))}><Trash2 className="size-3.5" /></button>}
                    </div>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PERMISSIONS.map((p) => (
              <tr key={p.id} className="border-t">
                <td className="px-4 py-2.5"><div className="font-medium">{p.label}</div><div className="text-xs text-muted-foreground">{p.hint}</div></td>
                {admin.roles.map((r) => (
                  <td key={r.id} className="px-3 text-center">
                    <Switch aria-label={`${p.label} for ${r.name}`} checked={!!r.permissions[p.id]} disabled={r.isAdmin} onCheckedChange={() => act(admin.togglePermission(r, p.id))} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <NameDialog
        open={!!editing} withDesc
        title={editing === 'new' ? 'Add role' : 'Edit role'}
        initial={editing && editing !== 'new' ? editing.name : ''}
        initialDesc={editing && editing !== 'new' ? editing.description : ''}
        onClose={() => setEditing(null)}
        onSave={async (name, description) => {
          const e = editing === 'new' ? await admin.createRole(name, description) : editing ? await admin.editRole(editing.id, { name, description }) : ''
          if (!e) setEditing(null)
          return e
        }}
      />
    </>
  )
}


function ChangePassword() {
  const changePassword = useAuth((s) => s.changePassword)
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setDone(false); setError('')
    if (next !== again) return setError('New passwords do not match.')
    setBusy(true)
    const r = await changePassword(cur, next).catch((err: Error) => ({ ok: false as const, error: err.message }))
    setBusy(false)
    if (r.ok) { setDone(true); setCur(''); setNext(''); setAgain('') } else setError(r.error)
  }
  return (
    <form onSubmit={submit} className="max-w-sm space-y-3 rounded-xl border p-4">
      <div className="text-sm font-semibold">Change password</div>
      <Field label="Current password"><PasswordInput value={cur} onChange={setCur} autoComplete="current-password" /></Field>
      <Field label="New password"><PasswordInput value={next} onChange={setNext} autoComplete="new-password" /></Field>
      <PasswordRules value={next} />
      <Field label="Repeat new password"><PasswordInput value={again} onChange={setAgain} autoComplete="new-password" /></Field>
      <FormError>{error}</FormError>
      {done && <FormNote>Password updated.</FormNote>}
      <Button type="submit" disabled={busy || !cur || !passwordOk(next) || next !== again}>{busy ? 'Saving…' : 'Update password'}</Button>
    </form>
  )
}
