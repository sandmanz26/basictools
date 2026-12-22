# Calendar reminders for invoices (Teams / Outlook / laptop)

Owner request: "connect invoice reminders to the Teams calendar, with a button that creates a reminder in the Teams calendar or the laptop calendar."

The Teams calendar is the user's Exchange Online (Outlook) calendar. An event created with Microsoft Graph `POST /me/events` shows up in Teams, Outlook desktop, Outlook web and the Outlook mobile app.

## What works now (frontend only, no backend change)

**"Add reminder" button** (calendar icon, `src/components/pm/CalendarReminderButton.tsx`):

| Where | What it reminds |
|---|---|
| PM → Billing & reminders → Reminders tab, every row | The agenda item: release an invoice, payment due, pay a bill, project start/end |
| PM → Billing & reminders → Schedules tab, every active schedule | The schedule's next date |
| PM → project → Invoices, every unpaid invoice row | The invoice due date (amount still owed) |
| PM → project → Invoices → open an invoice | The same, labelled "Due-date reminder" |

In the menu the user picks how many days early to be reminded (on the day, 1, 3 or 7 days before; a schedule starts from its own "remind me N days before" value), then one of these:

- **Teams / Outlook calendar**: creates the event straight away through Graph (`createReminderEvent` in `src/lib/microsoft.ts`). The event is 09:00–09:30 in the browser's time zone, shown as *free*, category *Billing*, no attendees, no Teams meeting link, and the reminder is on. Outlook keeps one reminder per event, so it pops N days before (or at 09:00 on the day). A toast confirms, and the menu shows an "Open the event" link (`webLink`). If Microsoft is not set up or not connected, the menu says so and offers "Connect Microsoft".
- **Laptop calendar (.ics)**: downloads one event with two alarms (09:00 on the day and N days before). Opening it adds it to Apple Calendar, Outlook desktop or Google Calendar (import). No sign-in needed.
- **Outlook web** / **Google**: open a prefilled "new event" form. The user presses Save.

The old "All schedules to calendar (.ics)" button (one repeating event per schedule) still works. In that export, semicolons are now escaped properly and the early alarm now fires at 09:00 N days before (it used to fire a day early). Long lines are folded as RFC 5545 requires.

Code: `src/lib/calendarReminder.ts` (reminder model, .ics, Graph body, links) with tests in `src/lib/calendarReminder.test.ts`.

### Limits of the button-only version

- **No dedupe.** Clicking twice creates two Teams events. The app does not remember the event id, and there is no store or table for it yet. A re-imported .ics replaces the earlier one, because the UID is stable per item (`inv-<id>@hireflow`, `<scheduleId>-<date>-<kind>@hireflow`).
- **No sync.** If the due date changes or the invoice is paid, the calendar event stays. The user deletes it by hand.
- **Only the person who clicks** gets the event. There are no attendees on purpose, so clients are never invited by accident.

## What Entra (Azure AD) needs

For the Teams / Outlook option, the app registration that is already used for Mail.Send and Meetings needs:

1. Entra admin center → App registrations → *your app* → **API permissions** → Add → Microsoft Graph → **Delegated** → `Calendars.ReadWrite`. The Meetings page already asks for this when scheduling meetings, so it may be there already.
2. If the tenant blocks user consent: **Grant admin consent for <tenant>** (needs a Global Admin or Privileged Role Admin). Otherwise each user approves it in the popup the first time.
3. The user must have an Exchange Online mailbox (a Microsoft 365 licence with email). Without one Graph answers `MailboxNotEnabledForRESTAPI`, and the toast explains it.

No new redirect URI and no new secret are needed.

## What needs a backend: automatic reminders without clicking

Goal: every unpaid invoice and every upcoming billing date appears in the right person's Teams calendar by itself, moves when the date changes, and disappears when paid or skipped.

1. **Entra, app-only permission.** Add an *Application* permission `Calendars.ReadWrite` and grant admin consent. Strongly recommended: limit it to the staff who use the tool with an Exchange **application access policy** or, on newer tenants, **RBAC for Applications** (`New-ManagementRoleAssignment -App … -Role "Application Calendars.ReadWrite" -CustomResourceScope …`). Otherwise the app can write to every mailbox in the tenant.
2. **Secret.** A client secret or (better) a certificate for the server only, in the server env (for example `MS_APP_CLIENT_ID`, `MS_APP_TENANT_ID`, `MS_APP_CLIENT_SECRET`). Never in the frontend, never in git.
3. **Tables.** Run `supabase/13_calendar_reminders_incremental.sql` (draft) together with the server change:
   - `calendar_reminders`: one row per item per person, with the Graph event id, iCalUId, status and last error. Unique indexes stop duplicates.
   - `calendar_reminder_prefs`: per-user opt-in (on/off, days before, which kinds, only items where I am PIC).
4. **Cron job** (same place as `server/src/jobs/broadcast-worker.ts`, for example every 15 minutes):
   - Build the wanted list: unpaid invoices (due date, balance) plus schedule occurrences in the next 60 days (same logic as `buildAgenda` in `src/lib/billing.ts`), filtered by each user's prefs.
   - Compare with `calendar_reminders`:
     - new → `POST /users/{mailbox}/events` and store the id;
     - date or amount changed → `PATCH /users/{mailbox}/events/{id}`;
     - paid, skipped, deleted or opted out → `DELETE /users/{mailbox}/events/{id}` and mark `cancelled`.
   - Reuse the event shape of `reminderToGraphEvent()` (free, category Billing, no attendees). Set `transactionId` to the row id so a retry after a timeout does not create a second event.
   - Back off on 429 (respect `Retry-After`) and record `last_error`.
5. **API + UI.**
   - A "Teams calendar" section in the user's settings for the prefs.
   - The button can then call the server ("remember this one") instead of Graph directly, so manual and automatic reminders share the same row and never double up.
   - Show "In your calendar" on rows that already have an event.
6. **Optional: shared billing calendar.** Instead of each person's calendar, write to a shared mailbox or Microsoft 365 group calendar (`/groups/{id}/calendar/events`) that finance and PMs subscribe to in Teams.

## Not possible / out of scope

- A web app cannot write into the laptop's calendar app silently. The .ics download, which the user opens, is the standard way.
- Teams channel calendars are SharePoint lists, not Exchange calendars, and Graph cannot write to them. Use a group calendar (option 6) instead.
