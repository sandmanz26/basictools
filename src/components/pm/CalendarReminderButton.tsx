import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarPlus, Download, ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useStore } from '@/store'
import { useMicrosoft } from '@/lib/useMicrosoft'
import { createReminderEvent } from '@/lib/microsoft'
import { downloadIcs } from '@/lib/ics'
import { REMINDER_DAY_CHOICES, forUpcoming, googleCalendarLink, icsFileName, outlookWebLink, reminderToGraphEvent, reminderToIcs, type Reminder } from '@/lib/calendarReminder'
import { fmtDate } from '@/lib/constants'
import { localToday } from '@/lib/billing'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

interface Props {
  reminder: Reminder | null // null = nothing to remind (button disabled)
  label?: string // default "Add reminder"; '' = icon only
  size?: 'default' | 'xs' | 'sm' | 'icon-xs' | 'icon-sm'
  variant?: 'outline' | 'ghost'
  className?: string
}

/**
 * "Add reminder": put an invoice / billing date in the Teams (Outlook) calendar via Microsoft Graph,
 * download it as .ics for the laptop calendar, or open Outlook web / Google Calendar prefilled.
 */
export function CalendarReminderButton({ reminder: given, label = 'Add reminder', size, variant = 'outline', className }: Props) {
  const iconOnly = !label
  const reminder = given && forUpcoming(given, localToday())
  return (
    <Popover>
      <PopoverTrigger
        disabled={!reminder}
        render={<Button size={size ?? (iconOnly ? 'icon-sm' : 'sm')} variant={variant} className={className} title={reminder ? 'Add a reminder to your calendar' : 'No date to remind'} />}
      >
        <CalendarPlus />{!iconOnly && ` ${label}`}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        {reminder && <ReminderPanel reminder={reminder} />}
      </PopoverContent>
    </Popover>
  )
}

/** Rendered only while the popover is open, so the Microsoft account is looked up once per click, not per row. */
function ReminderPanel({ reminder }: { reminder: Reminder }) {
  const cfg = useStore((s) => s.msConfig)
  const ms = useMicrosoft()
  const [days, setDays] = useState(reminder.daysBefore)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<{ webLink: string } | null>(null)
  const r: Reminder = { ...reminder, daysBefore: days }

  const toTeams = async () => {
    setBusy(true)
    try {
      const ev = await createReminderEvent(cfg, reminderToGraphEvent(r))
      setCreated(ev)
      toast(`Added to your Teams / Outlook calendar for ${fmtDate(r.date)}${days ? `, reminder ${days} day${days === 1 ? '' : 's'} before` : ''}.`, 'success', 5000)
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not add the reminder.', 'error', 9000)
    } finally { setBusy(false) }
  }

  const ics = () => {
    downloadIcs(icsFileName(r), reminderToIcs(r))
    toast('Calendar file downloaded. Open it to add the reminder to Apple Calendar, Outlook or Google.', 'info', 5000)
  }

  return (
    <div className="space-y-3">
      <div>
        <div className="font-medium leading-snug">{r.title}</div>
        <div className="text-xs text-muted-foreground">{fmtDate(r.date)} · {r.time}</div>
      </div>

      <div className="space-y-1">
        <div className="text-xs font-medium text-muted-foreground">Remind me</div>
        <div className="flex gap-1">
          {REMINDER_DAY_CHOICES.map((d) => (
            <button key={d} type="button" onClick={() => { setDays(d); setCreated(null) }}
              className={cn('flex-1 rounded-md border px-1.5 py-1 text-xs', d === days ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}>
              {d === 0 ? 'On the day' : `${d} day${d === 1 ? '' : 's'} before`}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-muted-foreground">Add to</div>
        {created ? (
          <div className="rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300">
            Added to your Teams / Outlook calendar.{' '}
            {created.webLink && <a href={created.webLink} target="_blank" rel="noreferrer" className="font-medium underline">Open the event</a>}
          </div>
        ) : !ms.configured ? (
          <div className="rounded-md border px-2.5 py-2 text-xs text-muted-foreground">
            <b className="text-foreground">Teams / Outlook calendar</b>: Microsoft is not set up yet. <Link to="/pm/settings" className="underline">Open Microsoft settings</Link>.
          </div>
        ) : !ms.account ? (
          <div className="space-y-1.5 rounded-md border px-2.5 py-2 text-xs text-muted-foreground">
            <div><b className="text-foreground">Teams / Outlook calendar</b>: connect your Microsoft account first. You may be asked to allow calendar access.</div>
            <Button size="xs" onClick={ms.connect} disabled={ms.busy}>{ms.busy && <Loader2 className="animate-spin" />} Connect Microsoft</Button>
            {ms.error && <div className="whitespace-pre-line text-red-600">{ms.error}</div>}
          </div>
        ) : (
          <Button className="w-full justify-start" size="sm" disabled={busy} onClick={() => void toTeams()}>
            {busy ? <Loader2 className="animate-spin" /> : <CalendarPlus />} Teams / Outlook calendar
          </Button>
        )}
        <Button className="w-full justify-start" size="sm" variant="outline" onClick={ics}><Download /> Laptop calendar (.ics)</Button>
        <div className="grid grid-cols-2 gap-1.5">
          <Button size="sm" variant="outline" nativeButton={false} render={<a href={outlookWebLink(r)} target="_blank" rel="noreferrer" />}><ExternalLink /> Outlook web</Button>
          <Button size="sm" variant="outline" nativeButton={false} render={<a href={googleCalendarLink(r)} target="_blank" rel="noreferrer" />}><ExternalLink /> Google</Button>
        </div>
        <p className="text-[11px] leading-snug text-muted-foreground">
          Teams adds it straight away (one reminder, {days ? `${days} day${days === 1 ? '' : 's'} before` : 'on the day'}). The .ics file also reminds you on the day. Outlook web and Google open a prefilled event you save yourself.
        </p>
      </div>
    </div>
  )
}
