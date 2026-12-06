import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { FormError, FormNote } from '@/components/auth/AuthLayout'
import { msLoginConfig, useAuth } from '@/auth'

/**
 * "Sign in with Microsoft" button plus the "or with email" divider. Sits above the normal email/password form
 * on the sign-in and sign-up pages; shows nothing unless the server has it switched on.
 */
export function MicrosoftSignIn({ to = '/', remember = true, label = 'Sign in with Microsoft' }: { to?: string; remember?: boolean; label?: string }) {
  const nav = useNavigate()
  const loginMicrosoft = useAuth((s) => s.loginMicrosoft)
  const [on, setOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  useEffect(() => { let live = true; void msLoginConfig().then((c) => live && setOn(c.enabled)); return () => { live = false } }, [])
  if (!on) return null

  const go = async () => {
    setBusy(true); setError(''); setNote('')
    const r = await loginMicrosoft(remember)
    setBusy(false)
    if (r.ok) nav(to, { replace: true })
    else if ('pending' in r) setNote(r.error)
    else setError(r.error)
  }
  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={() => void go()}>
        <svg viewBox="0 0 21 21" className="size-4" aria-hidden="true"><path fill="#f25022" d="M1 1h9v9H1z" /><path fill="#7fba00" d="M11 1h9v9h-9z" /><path fill="#00a4ef" d="M1 11h9v9H1z" /><path fill="#ffb900" d="M11 11h9v9h-9z" /></svg>
        {busy ? 'Waiting for Microsoft…' : label}
      </Button>
      {note && <FormNote>{note}</FormNote>}
      <FormError>{error}</FormError>
      <div className="flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />or with email<span className="h-px flex-1 bg-border" /></div>
    </div>
  )
}
