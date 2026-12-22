// The write queue and list reader shared by every synced module (HR, leads, billing).
import { get } from './client'
import { reportSyncError } from './status'

export type Rec = Record<string, unknown>
interface Page<T> { data: T[]; meta: { page: number; pageSize: number; total: number } }

export const newId = () => crypto.randomUUID()
/** Records made before a module was connected to the server have short ids; the server only knows UUIDs. */
export const isUuid = (id: string | undefined | null): id is string => !!id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

let ready = false
/** False until leads and billing were loaded for the signed-in person. Background jobs must wait for it. */
export const sharedReady = () => ready
export const setSharedReady = (v: boolean) => { ready = v }

export const nullIfEmpty = (o: Rec, keys: readonly string[]): Rec => {
  const out = { ...o }
  for (const k of keys) if (k in out && out[k] === '') out[k] = null
  return out
}

// ---------- write queue: every save runs in order (a candidate is never saved before its project); quick edits to one record are merged ----------
let chain: Promise<unknown> = Promise.resolve()
const pending = new Map<string, { entity: string; patch: Rec; timer: ReturnType<typeof setTimeout>; send: (p: Rec) => Promise<unknown> }>()

let writes = 0
/** Goes up with every change made on this screen; lets a reload notice that something was edited while it was loading. */
export const writeCount = () => writes
/** Send what is waiting and resolve once every save so far has finished. Never await this inside a queued job. */
export async function settled() { flushAll(); await chain }

const run = (fn: () => Promise<unknown>) => {
  writes++
  const next = chain.then(fn).catch(reportSyncError)
  chain = next
  return next
}
export function enqueue(entity: string, fn: () => Promise<unknown>): Promise<unknown> {
  flushEntity(entity)
  return run(fn)
}

function flush(key: string) {
  const p = pending.get(key)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(key)
  void run(() => p.send(p.patch))
}
function flushEntity(entity: string) { for (const [k, v] of [...pending]) if (v.entity === entity) flush(k) }
export function flushAll() { for (const k of [...pending.keys()]) flush(k) }
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushAll)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll() })
}

const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Merge rapid edits of one record (typing) into one request. */
export function debounced(entity: string, kind: string, patchObj: Rec, send: (p: Rec) => Promise<unknown>) {
  writes++
  const key = `${entity}|${kind}`
  const cur = pending.get(key)
  if (cur) clearTimeout(cur.timer)
  const merged: Rec = { ...(cur?.patch ?? {}) }
  // Nested objects (info, pmFeatures, ...) merge one level so two quick edits of different fields both survive.
  for (const [k, v] of Object.entries(patchObj)) merged[k] = isObj(v) && isObj(merged[k]) ? { ...(merged[k] as Rec), ...v } : v
  pending.set(key, { entity, patch: merged, send, timer: setTimeout(() => flush(key), 600) })
}

/** Run jobs with a small concurrency limit (bulk imports). */
export async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<unknown>) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) { const x = items[i++]; if (x !== undefined) await fn(x) } }))
}

// ---------- reading ----------
export async function listAll<T>(path: string, pageSize: number, extra: Rec = {}): Promise<T[]> {
  const out: T[] = []
  for (let page = 1; ; page++) {
    const r = await get<Page<T>>(path, { page, pageSize, ...extra } as Record<string, string | number>)
    out.push(...r.data)
    if (out.length >= r.meta.total || r.data.length === 0) return out
  }
}
