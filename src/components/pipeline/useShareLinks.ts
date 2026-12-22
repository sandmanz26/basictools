import { useCallback, useEffect, useState } from 'react'
import { API_ON } from '@/api/client'
import { createShare, listShares, removeShare, updateShare, type ShareInput, type SharePatch, type ShareRow } from '@/api/share'
import { useStore } from '@/store'

const text = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.')

/** Share links of one project: from the server, or from this browser in demo mode. Every action resolves to true when it was saved. */
export function useShareLinks(projectId: string) {
  const st = useStore()
  const [rows, setRows] = useState<ShareRow[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!API_ON) return
    let live = true
    setRows(null)
    listShares(projectId).then((r) => { if (live) { setRows(r); setError('') } }, (e) => { if (live) setError(text(e)) })
    return () => { live = false }
  }, [projectId])

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await fn(); return true } catch (e) { setError(text(e)); return false } finally { setBusy(false) }
  }, [])

  if (!API_ON) {
    const ok = Promise.resolve(true)
    return {
      links: st.shares.filter((s) => s.projectId === projectId).map(({ password, ...s }): ShareRow => ({ ...s, token: s.id, hasPassword: !!password })),
      error: '', busy: false,
      add: (b: ShareInput) => { st.addShare({ ...b, password: b.password ?? '', projectId, positionIds: [], enabled: true }); return ok },
      update: (id: string, p: SharePatch) => { st.updateShare(id, p); return ok },
      remove: (id: string) => { st.deleteShare(id); return ok },
    }
  }
  return {
    links: rows, error, busy,
    add: (b: ShareInput) => run(async () => { const r = await createShare(projectId, b); setRows((l) => [...(l ?? []), r]) }),
    update: (id: string, p: SharePatch) => run(async () => { const r = await updateShare(id, p); setRows((l) => (l ?? []).map((x) => (x.id === id ? r : x))) }),
    remove: (id: string) => run(async () => { await removeShare(id); setRows((l) => (l ?? []).filter((x) => x.id !== id)) }),
  }
}
