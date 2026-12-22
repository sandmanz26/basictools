import { useState } from 'react'
import { CloudUpload, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { API_ON } from '@/api/client'
import { discardLocal, localCount, uploadLocal } from '@/api/upload'
import { toast } from '@/lib/toast'
import { today } from '@/lib/constants'
import { useCan, useStore } from '@/store'

const plural = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '')

/** Leads and billing used to be saved per browser. When this browser still holds some, offer to move them to the shared database. */
export function LocalDataBanner() {
  const local = useStore((s) => s.localOnly)
  const can = useCan()
  const [step, setStep] = useState('')
  const [problems, setProblems] = useState<string[]>([])
  const [error, setError] = useState('')
  const [hidden, setHidden] = useState(false)
  const may = { leads: can('mkt.edit'), billing: can('pm.invoice') }
  const n = localCount(local)
  const parts = [
    ...(may.leads ? [plural(n.leads, 'lead')] : []),
    ...(may.billing ? [plural(n.invoices, 'invoice'), plural(n.schedules, 'billing schedule'), n.profile ? 'the invoice template' : ''] : []),
  ].filter(Boolean)
  if (!API_ON || !local || hidden || (!parts.length && !step)) return null

  const upload = async () => {
    setError(''); setProblems([]); setStep('Starting…')
    try {
      const left = await uploadLocal(may, setStep)
      setProblems(left)
      if (!left.length) toast('Uploaded. Your team can see these records now.')
    } catch (e) { setError(`${e instanceof Error ? e.message : 'The upload stopped.'} What was already uploaded is safe; press Upload to continue.`) } finally { setStep('') }
  }
  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(local, null, 2)], { type: 'application/json' }))
    a.download = `browser-only-data-${today()}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const discard = () => { if (confirm(`Delete ${parts.join(', ')} from this browser? They are not in the shared database, so this cannot be undone.`)) discardLocal() }

  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b border-sky-300 bg-sky-50 px-4 py-2 text-sm text-sky-950 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-100">
      <CloudUpload className="size-4 shrink-0" />
      <div className="min-w-60 flex-1">
        <b>Only saved in this browser:</b> {parts.join(', ') || 'finishing'}. Upload them so your team can see them and they are not lost.
        {step && <div aria-live="polite" className="text-xs">{step}</div>}
        {error && <div role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</div>}
        {problems.length > 0 && <ul className="mt-1 list-disc pl-4 text-xs">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      </div>
      <Button size="sm" disabled={!!step} onClick={() => void upload()}>{step ? <Loader2 className="animate-spin" /> : <CloudUpload />} Upload</Button>
      <Button size="sm" variant="outline" disabled={!!step} onClick={download}>Download a copy</Button>
      <Button size="sm" variant="ghost" disabled={!!step} onClick={discard}>Discard</Button>
      <Button size="sm" variant="ghost" disabled={!!step} onClick={() => setHidden(true)}>Later</Button>
    </div>
  )
}
