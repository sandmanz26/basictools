import { Info } from 'lucide-react'
import { salutationVars } from '@/lib/salutation'
import type { Lead } from '@/types'

/** Explains {{greeting}} and warns how many recipients will get the neutral "Bapak/Ibu". */
export function SalutationHint({ recipients, text }: { recipients: Lead[]; text: string }) {
  const usesName = /\{\{\s*(name|firstName)\s*\}\}/.test(text)
  const usesGreeting = /\{\{\s*(greeting|salutation)\s*\}\}/.test(text)
  const unknown = recipients.filter((l) => salutationVars(l.name, l.salutation).salutation === 'Bapak/Ibu').length
  return (
    <div className="space-y-1 rounded-md bg-muted/60 px-2.5 py-2 text-xs text-muted-foreground">
      <div className="flex gap-1.5"><Info className="mt-0.5 size-3.5 shrink-0" /><span>Tip: start with <code className="rounded bg-background px-1">Yth. {'{{greeting}}'},</code> → “Yth. Ibu Sari,” / “Yth. Bapak Budi,”. Contacts without Bapak/Ibu get the polite “Bapak/Ibu”.</span></div>
      {usesGreeting && unknown > 0 && <div className="pl-5 text-amber-700">{unknown} of {recipients.length} recipients have no Bapak/Ibu set and will be greeted “Bapak/Ibu”. Set it in the lead list (column “Bapak/Ibu”).</div>}
      {usesName && !usesGreeting && <div className="pl-5 text-amber-700">This email greets people by bare name. Consider {'{{greeting}}'} instead.</div>}
    </div>
  )
}
