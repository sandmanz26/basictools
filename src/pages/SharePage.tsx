import { useCallback, useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Lock, ShieldX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PipelineView } from '@/components/pipeline/PipelineView'
import { API_ON, ApiError } from '@/api/client'
import { openShare, type SharedView } from '@/api/share'
import { useStore } from '@/store'

/** What a client sees. With a server the data comes from the link itself, so it opens on any device without signing in. */
export default function SharePage() {
  const { token = '' } = useParams()
  return API_ON ? <ServerShare key={token} token={token} /> : <LocalShare key={token} token={token} />
}

function ServerShare({ token }: { token: string }) {
  const [data, setData] = useState<SharedView | null>(null)
  const [state, setState] = useState<'loading' | 'locked' | 'gone' | 'error'>('loading')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (password?: string) => {
    setBusy(true)
    try { setData(await openShare(token, password)) } catch (e) {
      const a = e instanceof ApiError ? e : null
      if (a?.status === 401) { setState('locked'); setErr(password ? 'Wrong password, try again.' : '') }
      else if (a?.status === 404 || a?.status === 400) setState('gone')
      else if (password) setErr(a?.message ?? 'Something went wrong. Try again.')
      else { setState('error'); setErr(a?.message ?? 'Something went wrong. Try again.') }
    }
    setBusy(false)
  }, [token])
  useEffect(() => { void load() }, [load])

  if (data) return <Shared data={data} />
  if (state === 'gone') return <Gone />
  if (state === 'locked') return <Unlock error={err} busy={busy} onSubmit={(pw) => void load(pw)} onEdit={() => setErr('')} />
  if (state === 'error')
    return <Notice title="This page could not be loaded" text={err}><Button variant="outline" disabled={busy} onClick={() => void load()}>Try again</Button></Notice>
  return <div className="grid h-screen place-items-center text-sm text-muted-foreground">Loading…</div>
}

/** Demo mode: links live in this browser. */
function LocalShare({ token }: { token: string }) {
  const { shares, candidates, positions, projects, bumpShare } = useStore()
  const share = shares.find((x) => x.id === token)
  const [unlocked, setUnlocked] = useState(false)
  const [err, setErr] = useState('')
  const open = !!share && share.enabled && (share.access === 'public' || unlocked)
  useEffect(() => { if (open) bumpShare(token) }, [open, token, bumpShare])

  if (!share || !share.enabled) return <Gone />
  if (!open) return <Unlock error={err} busy={false} onSubmit={(pw) => (pw === share.password ? setUnlocked(true) : setErr('Wrong password, try again.'))} onEdit={() => setErr('')} />
  const project = projects.find((p) => p.id === share.projectId)
  const inScope = (id: string) => !share.positionIds.length || share.positionIds.includes(id)
  return (
    <Shared data={{
      projectName: project?.name ?? '', stages: project?.stages ?? [], view: share.view, showSalary: share.showSalary, showContact: share.showContact,
      positions: positions.filter((p) => p.projectId === share.projectId && inScope(p.id)),
      candidates: candidates.filter((c) => c.projectId === share.projectId && !c.archived && inScope(c.positionId)),
    }} />
  )
}

function Shared({ data }: { data: SharedView }) {
  return (
    <div className="flex h-screen flex-col gap-3 p-5">
      <div>
        <div className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Shared view · read only</div>
        <h1 className="text-xl font-semibold tracking-tight">{data.projectName}</h1>
      </div>
      <div className="min-h-0 flex-1">
        <PipelineView candidates={data.candidates} positions={data.positions} stages={data.stages} initialView={data.view} mode={{ readOnly: true, external: true, showSalary: data.showSalary, showContact: data.showContact }} />
      </div>
    </div>
  )
}

function Notice({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="grid h-screen place-items-center p-6 text-center">
      <div className="space-y-2">
        <ShieldX className="mx-auto size-10 text-muted-foreground" />
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
        {children}
      </div>
    </div>
  )
}
const Gone = () => <Notice title="This link isn’t available" text="It may have been disabled or deleted by the owner." />

function Unlock({ error, busy, onSubmit, onEdit }: { error: string; busy: boolean; onSubmit: (pw: string) => void; onEdit: () => void }) {
  const [pw, setPw] = useState('')
  return (
    <div className="grid h-screen place-items-center p-6">
      <form className="w-full max-w-sm space-y-4 rounded-2xl border p-6" onSubmit={(e) => { e.preventDefault(); if (pw) onSubmit(pw) }}>
        <div className="space-y-1">
          <Lock className="size-6" />
          <h1 className="text-lg font-semibold">Hiring pipeline</h1>
          <p className="text-sm text-muted-foreground">This view is private. Enter the password to continue.</p>
        </div>
        <Input autoFocus type="password" aria-label="Password" placeholder="Password" value={pw} aria-invalid={!!error} onChange={(e) => { setPw(e.target.value); onEdit() }} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={busy || !pw}>{busy ? 'Checking…' : 'Unlock'}</Button>
      </form>
    </div>
  )
}
