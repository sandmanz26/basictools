import { useState } from 'react'
import { Check, Copy, ExternalLink, Globe, Lock, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { NativeSelect } from '@/components/NativeSelect'
import { MIN_SHARE_PASSWORD } from '@/api/share'
import { useCan, useStore } from '@/store'
import { useShareLinks } from './useShareLinks'
import type { ShareLink } from '@/types'

export const shareUrl = (id: string) => `${window.location.origin}/s/${id}`

function CopyBtn({ text }: { text: string }) {
  const [ok, setOk] = useState(false)
  return (
    <Button size="sm" variant="outline" onClick={() => { navigator.clipboard?.writeText(text); setOk(true); setTimeout(() => setOk(false), 1500) }}>
      {ok ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {ok ? 'Copied' : 'Copy link'}
    </Button>
  )
}

/** Links opened with a password: the current one is never shown, a new one can be set. */
function PasswordEdit({ busy, label, onSave, onCancel }: { busy: boolean; label: string; onSave: (pw: string) => Promise<boolean>; onCancel?: () => void }) {
  const [pw, setPw] = useState('')
  return (
    <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void onSave(pw).then((ok) => { if (ok) setPw('') }) }}>
      <Input className="h-8 w-44" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={label} aria-label={label} />
      <Button size="sm" type="submit" variant="outline" disabled={busy || pw.length < MIN_SHARE_PASSWORD}>Save password</Button>
      {onCancel && <Button size="sm" type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
    </form>
  )
}

export function ShareManager({ projectId }: { projectId: string }) {
  const { links, error, busy, add, update, remove } = useShareLinks(projectId)
  const positions = useStore((s) => s.positions)
  const allowed = useCan()
  const can = allowed('share.manage')
  const salary = allowed('salary.view')
  const projPositions = positions.filter((p) => p.projectId === projectId)
  const [draft, setDraft] = useState({ label: '', access: 'public' as ShareLink['access'], password: '', view: 'kanban' as ShareLink['view'], showSalary: false, showContact: false })
  const [locking, setLocking] = useState('') // link being switched to "Password", waiting for its password
  const needsPw = draft.access === 'password' && draft.password.length < MIN_SHARE_PASSWORD

  const create = async () => {
    if (needsPw) return
    if (await add({ ...draft, label: draft.label.trim() || 'Shared pipeline' })) setDraft((d) => ({ ...d, label: '', password: '' }))
  }

  return (
    <div className="space-y-5">
      {can && (
        <div className="space-y-3 rounded-xl border p-4">
          <div className="text-sm font-semibold">New share link</div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label>Name</Label><Input placeholder="e.g. Hiring managers" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></div>
            <div className="space-y-1">
              <Label>Access</Label>
              <NativeSelect className="w-full" value={draft.access} onChange={(v) => setDraft({ ...draft, access: v as ShareLink['access'] })} options={[{ value: 'public', label: 'Public – anyone with the link' }, { value: 'password', label: 'Private – password required' }]} />
            </div>
            {draft.access === 'password' && (
              <div className="space-y-1"><Label>Password</Label><Input value={draft.password} onChange={(e) => setDraft({ ...draft, password: e.target.value })} placeholder={`At least ${MIN_SHARE_PASSWORD} characters`} autoComplete="off" /></div>
            )}
            <div className="space-y-1">
              <Label>Default view</Label>
              <NativeSelect className="w-full" value={draft.view} onChange={(v) => setDraft({ ...draft, view: v as ShareLink['view'] })} options={[{ value: 'kanban', label: 'Kanban' }, { value: 'table', label: 'Table' }]} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-sm">
            <label className="flex items-center gap-2"><Switch disabled={!salary} checked={draft.showSalary} onCheckedChange={(v) => setDraft({ ...draft, showSalary: v })} /> Show expected salary</label>
            <label className="flex items-center gap-2"><Switch checked={draft.showContact} onCheckedChange={(v) => setDraft({ ...draft, showContact: v })} /> Show email / phone</label>
            <Button className="ml-auto" disabled={busy || needsPw} onClick={() => void create()}>Create link</Button>
          </div>
        </div>
      )}

      <div className="space-y-3">
        {error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</div>}
        {!links && !error && <div className="text-sm text-muted-foreground">Loading…</div>}
        {links?.length === 0 && <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No share links for this project yet.</div>}
        {links?.map((s) => (
          <div key={s.id} className="space-y-3 rounded-xl border p-4">
            <div className="flex flex-wrap items-center gap-2">
              {s.access === 'public' ? <Globe className="size-4 text-emerald-600" /> : <Lock className="size-4 text-amber-600" />}
              <span className="font-medium">{s.label}</span>
              <span className="text-xs text-muted-foreground">· {s.access === 'public' ? 'Public' : 'Password'} · {s.view} · {s.views} views</span>
              <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
                Active <Switch disabled={!can || busy} checked={s.enabled} onCheckedChange={(v) => void update(s.id, { enabled: v })} />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input readOnly value={shareUrl(s.token)} className="h-8 min-w-64 flex-1 font-mono text-xs" />
              <CopyBtn text={shareUrl(s.token)} />
              <Button size="sm" variant="outline" render={<a href={shareUrl(s.token)} target="_blank" rel="noreferrer" />}><ExternalLink className="size-3.5" /> Open</Button>
              {can && <Button size="icon-sm" variant="ghost" disabled={busy} aria-label="Delete this link" onClick={() => { if (confirm('Delete this link? People who have it can no longer open it.')) void remove(s.id) }}><Trash2 className="text-destructive" /></Button>}
            </div>
            {can && (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                <label className="flex items-center gap-2"><Switch disabled={busy || !salary} checked={s.showSalary} onCheckedChange={(v) => void update(s.id, { showSalary: v })} /> Salary</label>
                <label className="flex items-center gap-2"><Switch disabled={busy} checked={s.showContact} onCheckedChange={(v) => void update(s.id, { showContact: v })} /> Contact</label>
                <NativeSelect value={locking === s.id ? 'password' : s.access} onChange={(v) => { if (v === 'password' && !s.hasPassword) setLocking(s.id); else { setLocking(''); if (v !== s.access) void update(s.id, { access: v as ShareLink['access'] }) } }} options={[{ value: 'public', label: 'Public' }, { value: 'password', label: 'Password' }]} />
                {(s.access === 'password' || locking === s.id) && (
                  <PasswordEdit key={s.id + s.access} busy={busy} label={s.access === 'password' ? 'New password' : 'Set a password'} onCancel={locking === s.id ? () => setLocking('') : undefined}
                    onSave={async (password) => { const ok = await update(s.id, { access: 'password', password }); if (ok) setLocking(''); return ok }} />
                )}
                <NativeSelect
                  value={s.positionIds[0] ?? ''}
                  onChange={(v) => void update(s.id, { positionIds: v ? [v] : [] })}
                  options={[{ value: '', label: 'All positions' }, ...projPositions.map((p) => ({ value: p.id, label: p.title }))]}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
