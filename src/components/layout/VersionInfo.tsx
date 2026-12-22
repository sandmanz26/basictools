import { useEffect, useState } from 'react'
import { APP_COMMIT, builtLabel, fetchServerCommit } from '@/lib/version'

/** Version code for the account menu: web build commit (+ build time) and the API server's commit. */
export function VersionInfo() {
  const [server, setServer] = useState<string | null>(null)
  useEffect(() => { let on = true; fetchServerCommit().then((c) => { if (on) setServer(c) }); return () => { on = false } }, [])
  const built = builtLabel()
  const mismatch = !!server && server !== 'dev' && APP_COMMIT !== 'dev' && server !== APP_COMMIT
  return (
    <div className="px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground" title="Compare with the latest commit on GitHub (main)">
      <div>Version <span className="font-mono text-foreground">{APP_COMMIT}</span>{built && <> · built {built}</>}</div>
      <div>Server <span className="font-mono">{server === null ? '…' : server || 'unknown'}</span>{mismatch && <span className="text-amber-600"> · differs, reload the page</span>}</div>
    </div>
  )
}
