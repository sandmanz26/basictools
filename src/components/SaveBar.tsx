import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Save, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toast } from '@/lib/toast'

/**
 * Sticky bar shown while there are unsaved edits. Edits only apply after pressing Save.
 * After saving it briefly confirms "Saved" (and shows a toast) so people know it worked.
 */
export function SaveBar({ dirty, onSave, onDiscard, label = 'You have unsaved changes', savedText = 'Changes saved' }: { dirty: boolean; onSave: () => void | Promise<unknown>; onDiscard: () => void; label?: string; savedText?: string }) {
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const [saving, setSaving] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => { if (dirty) setSavedAt(null) }, [dirty])

  const save = async () => {
    setSaving(true)
    try {
      await onSave()
      setSavedAt(new Date())
      toast(savedText)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setSavedAt(null), 4000)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not save', 'error', 5000)
    } finally { setSaving(false) }
  }

  if (!dirty && savedAt) {
    return (
      <div role="status" className="sticky bottom-0 z-30 -mx-6 mt-6 flex items-center gap-2 border-t bg-emerald-50/95 px-6 py-3 text-sm font-medium text-emerald-700 backdrop-blur">
        <CheckCircle2 className="size-4" /> Saved · {savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </div>
    )
  }
  if (!dirty) return null
  return (
    <div role="status" className="sticky bottom-0 z-30 -mx-6 mt-6 flex flex-wrap items-center gap-3 border-t bg-background/95 px-6 py-3 backdrop-blur">
      <span className="flex items-center gap-2 text-sm font-medium"><span className="size-2 rounded-full bg-amber-500" /> {label}</span>
      <span className="text-xs text-muted-foreground">Nothing is applied until you save.</span>
      <div className="ml-auto flex gap-2">
        <Button variant="outline" disabled={saving} onClick={onDiscard}><Undo2 /> Discard</Button>
        <Button disabled={saving} onClick={save}><Save /> {saving ? 'Saving…' : 'Save changes'}</Button>
      </div>
    </div>
  )
}
