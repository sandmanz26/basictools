import { CheckCircle2, Info, X, XCircle } from 'lucide-react'
import { useToasts } from '@/lib/toast'
import { cn } from '@/lib/utils'

const icon = { success: CheckCircle2, error: XCircle, info: Info }
const tone = { success: 'text-emerald-600', error: 'text-red-600', info: 'text-sky-600' }

export function Toaster() {
  const { items, dismiss } = useToasts()
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-16 z-[100] flex w-80 flex-col gap-2">
      {items.map((t) => {
        const I = icon[t.tone]
        return (
          <div key={t.id} role="status" className="pointer-events-auto flex items-start gap-2 rounded-lg border bg-background px-3 py-2.5 text-sm shadow-lg animate-in fade-in slide-in-from-bottom-2">
            <I className={cn('mt-0.5 size-4 shrink-0', tone[t.tone])} />
            <span className="flex-1">{t.text}</span>
            <button aria-label="Dismiss" className="text-muted-foreground hover:text-foreground" onClick={() => dismiss(t.id)}><X className="size-4" /></button>
          </div>
        )
      })}
    </div>
  )
}
