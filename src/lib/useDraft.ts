import { useEffect, useRef, useState } from 'react'

/**
 * Edit a copy of saved data. Nothing reaches the store until `save()` is called, so people can't
 * leave a half-finished change behind by accident. `resetKey` identifies which record is being edited.
 */
export function useDraft<T>(source: T, resetKey: string, commit: (draft: T) => void) {
  const [draft, setDraft] = useState<T>(source)
  const key = useRef(resetKey)
  const seen = useRef(JSON.stringify(source))
  const saved = useRef(false)
  // Follow the saved data while nothing is being edited: it may still be loading from the server when the page opens,
  // and saving an outdated copy would overwrite it. Unsaved edits are kept.
  useEffect(() => {
    const now = JSON.stringify(source)
    if (key.current === resetKey && now === seen.current) return
    const before = seen.current
    const follow = key.current !== resetKey || saved.current
    key.current = resetKey; seen.current = now; saved.current = false
    setDraft((d) => (follow || JSON.stringify(d) === before ? source : d))
  }, [resetKey, source])

  const dirty = JSON.stringify(draft) !== JSON.stringify(source)

  // Warn before closing / reloading the tab with unsaved work.
  useEffect(() => {
    if (!dirty) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  return {
    draft,
    set: (patch: Partial<T>) => { saved.current = false; setDraft((d) => ({ ...d, ...patch })) },
    replace: setDraft,
    dirty,
    save: () => { saved.current = true; commit(draft) },
    discard: () => setDraft(source),
  }
}
