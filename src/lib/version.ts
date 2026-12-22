/** Version code of this build: short git commit + build time (set in vite.config.ts). */
export const APP_COMMIT = typeof __APP_COMMIT__ === 'string' ? __APP_COMMIT__ : 'dev'
export const APP_BUILT_AT = typeof __APP_BUILT_AT__ === 'string' ? __APP_BUILT_AT__ : ''

export function builtLabel(iso = APP_BUILT_AT): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Commit the API server runs, from /api/healthz ('' if unknown). */
export async function fetchServerCommit(): Promise<string> {
  try {
    const r = await fetch('/api/healthz', { cache: 'no-store' })
    if (!r.ok) return ''
    const j = (await r.json()) as { commit?: string }
    return j.commit ?? ''
  } catch { return '' }
}
