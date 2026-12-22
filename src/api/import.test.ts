import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Position } from '@/types'
import { waitMs } from './client'
import { pushImport } from './hr'
import { settled } from './sync'

afterEach(() => vi.unstubAllGlobals())
const pos = { id: 'p1', projectId: 'x', title: 'Designer', questions: [{ id: 'q', text: 'Why?' }] } as unknown as Position
const job = { positions: [pos], talents: { create: [], update: [] }, candidates: { create: [], update: [], before: new Map() } }

describe('import', () => {
  it('that creates a position finishes, so later saves are not blocked', async () => {
    const f = vi.fn(async (_url: string) => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', f)
    void pushImport(job, () => undefined)
    const done = await Promise.race([settled().then(() => true), new Promise((r) => setTimeout(() => r(false), 1000))])
    expect(done).toBe(true)
    expect(f.mock.calls.map((c) => c[0])).toEqual(['/projects/x/positions', '/positions/p1/questions'])
  })
  it('waits and repeats a request that was refused for coming too fast', async () => {
    let n = 0
    vi.stubGlobal('fetch', async () => (n++ ? new Response('{}', { status: 200 }) : new Response('{}', { status: 429, headers: { 'retry-after': '1' } })))
    const done = vi.fn()
    await pushImport({ ...job, positions: [{ ...pos, questions: [] }] }, done)
    expect(n).toBe(2)
    expect(done).toHaveBeenCalled()
    expect([waitMs('23', 0), waitMs(null, 0), waitMs('9999', 0)]).toEqual([23000, 10000, 60000])
  }, 5000)
})
