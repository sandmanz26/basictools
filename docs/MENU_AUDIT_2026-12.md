# Menu audit and restructure: December 2026

The owner asked for this on 2026-12-22. They wrote it in Bahasa Indonesia; the summary below is in English:

1. **Company data:** one menu that holds the master data.
2. **Clock in / clock out in the sidebar,** so people don't forget.
3. **Positions / roles are global,** and Admin, PM and HR can add new ones.
4. **PM can see a financial dashboard** across projects.
5. **Invoice reminders go into the Teams calendar or the laptop calendar,** with a button.
6. **"Projects & clients" was confusing,** so it had to be fixed.
7. **Audit the whole menu mapping.**

This file covers what was built, the new menu map, and the work that still needs a backend, Entra setup or SQL. That work is for the next AI or developer.

## 1. New menu map

**Rail:** Home · Hiring (HR) · Delivery (PM) · Marketing. Each page is listed with who can open it (`src/lib/access.ts`).

### Home (company-wide)

**Overview**
| Page | Route | Who can open it |
| --- | --- | --- |
| Dashboard | `/home` | everyone |
| Portfolio (was "All projects") | `/projects` | module.hr / module.pm |
| Attendance | `/attendance` | everyone |

**Company data (master data)**
| Page | Route | Who can open it |
| --- | --- | --- |
| Projects (was "Projects & clients", `/projects/manage` still redirects) | `/company/projects` | projects.manage / module.hr / module.pm, read-only without projects.manage |
| Clients (new) | `/company/clients` | projects.manage / module.pm / pm.invoice |
| Roles & positions (new, global role catalog) | `/company/roles` | positions.edit / module.hr / module.pm, editing needs positions.edit |
| Talent Pool | `/talent` | module.hr |

**Admin**
| Page | Route | Who can open it |
| --- | --- | --- |
| Users, roles & settings | `/settings` | everyone (tabs gated inside) |

### Hiring (HR), selected project

**Recruitment**
- Pipeline
- Openings & tests (`/hr/positions`, was "Positions & Tests"). These are this project's openings; the job titles come from the global catalog.

**Management**
- Share links
- Pipeline settings

### Delivery (PM)

**Across projects**
- Delivery overview (`/pm`, was "All projects")
- **Financial dashboard** (`/pm/finance`, new; needs pm.edit or pm.invoice)
- Billing & reminders
- **Invoices in (vendors)** (`/pm/bills`, added in round 2; needs pm.invoice). These are invoices vendors send us (invoice masuk).

**Selected project**
- Project info
- Progress timeline
- Meetings
- Invoices out (was "Invoices"). These are invoices we send to the client (invoice keluar).
- Project dashboard (was "Dashboard")
- Optional tools

**Management**
- PM settings

### Marketing
Unchanged.

### Sidebar footer, on every page
The **Clock in / Clock out** widget (`src/components/layout/ClockWidget.tsx`):
- It shows "In since 08:55 · 2h 10m" or "Not clocked in".
- On a workday, after start time plus the grace period, if nothing has been recorded it turns amber and says "You haven't clocked in today".
- It uses the same API as the Attendance page. The two stay in step through the `attendance-changed` window event.

### Why "Projects & clients" was confusing, and what changed
- It was called "Projects & clients", but it had **no client field**. It only had name, description and counts.
- It had a "Switch to this" button, which meant nothing on a Home page.
- Home "All projects" and PM "All projects" had the same label but were different pages.
- **Projects page now:** it has client (with autocomplete), PM, start and end dates and description. It has filters for status and client and a search box. It has "Open in Hiring" and "Open in Delivery" buttons. It shows outstanding invoices.
- **Clients page:** a new page. It groups projects by client and shows each client's active projects, budget, outstanding and overdue amounts, contacts (from stakeholders and invoice e-mails) and the last invoice. There is a **Rename** action that fixes or merges a client name across all of that client's projects. "Projects without a client" are listed last so someone fills them in.
- **Labels:** "Portfolio" and "Delivery overview" replace the two identical "All projects" labels.

## 2. What was built, by request

| # | Request | Status | Where |
| --- | --- | --- | --- |
| 1 | Company data menu | Done (frontend) | `AppShell.tsx` MODULES, `App.tsx` routes, `access.ts` |
| 2 | Clock in/out in the sidebar | Done | `ClockWidget.tsx`, `needsClockIn()` in `lib/attendance.ts` |
| 3 | Global positions / roles | Done; server endpoint + migration added, **SQL must be run on Supabase** | see `docs/TODO_job_roles.md`, `supabase/12_job_roles_incremental.sql` |
| 4 | PM financial dashboard | Done (frontend, reads existing data) | `pages/pm/PmFinance.tsx`, `lib/finance.ts` |
| 5 | Invoice reminder → Teams / laptop calendar | Done for "click a button"; **automatic reminders need a backend** | `components/pm/CalendarReminderButton.tsx`, `lib/calendarReminder.ts`, `docs/TODO_calendar_reminders.md`, `supabase/13_calendar_reminders_incremental.sql` (draft) |
| 6 | Projects & clients confusing | Done | `pages/ProjectsPage.tsx`, `pages/company/ClientsPage.tsx`, `lib/clients.ts` |
| 7 | Menu audit | Done | this file |
| 8 | (round 2) Invoices in / out | Invoices out already existed; **Invoices in added**, browser-only until the backend is built | `pages/pm/PmBills.tsx`, `lib/bills.ts`, `docs/TODO_invoices_in.md`, `supabase/15_invoices_in_incremental.sql` (draft) |

### Round 2 (2026-12-22): logic review and fixes
An independent review of every new function found the following, and all of it was fixed, with tests in `src/lib/reviewFixes.test.ts` and `server/tests/job-roles.test.ts`:
- **`needsClockIn`** read Sunday as 0, but `workDays` uses 1 = Monday … 7 = Sunday. It now uses `isoWeekday`.
- **Job roles API:**
  - Two simultaneous creates with the same title gave a 500. The crud factory now has `onUnique`, which turns that into 409 `ROLE_EXISTS`.
  - Inner spaces are now collapsed on the server ("QA  Engineer" = "QA Engineer"), in the SQL backfill (`0008`, `12`), and in the store, which also never catalogs the "New position" placeholder.
  - `migrateV11` now runs only for data saved before v11, so deleted roles are not re-added on the next version bump.
  - With an older server, hydrate shows a catalog derived from the position titles instead of an empty one.
- **Calendar reminders:**
  - A past date becomes an "Overdue: …" follow-up at 09:00 tomorrow instead of an event that never rings.
  - Draft invoices get no reminder button.
  - Payment-due rows remind 1 day before.
  - The Graph event carries a `transactionId`, so a double click makes one event.
  - Monthly and quarterly schedules on the 29th–31st now fall back to the last day of the month in the .ics, as the app does.
- **Finance:**
  - "Out" no longer counts company-wide costs while the view is filtered to some clients or PMs; it says "(these projects only)".
  - The monthly chart counts the rest of an invoice marked paid with short payments, matching "Collected".
  - Vendor invoices are part of margin and cash out.

## 3. Owner / Entra work (done by hand)

1. **Calendars.ReadWrite (delegated).** The app registration "Hire FLow" in tenant PT. AICORE needs this permission so the **Teams / Outlook calendar** option can create events. Add it under API permissions, then grant admin consent if the tenant requires it. Without it the button shows a Microsoft consent or permission error. The .ics, Outlook web and Google options still work without it.
2. **Run `supabase/12_job_roles_incremental.sql` in the Supabase SQL editor.** It creates the `job_roles` table and fills it from existing positions. Without it the Roles page shows an API error once the new server code is deployed.
3. Nothing else is needed for items 1, 2, 4, 6 and 7.

## 4. Backlog for another AI / developer

- **Automatic calendar reminders, with no click.** This needs a server cron job with app-only Graph `Calendars.ReadWrite`, limited to staff mailboxes with an application access policy. It also needs stored event ids (for dedupe, updates and cancelling when an invoice is paid). The full plan is in `docs/TODO_calendar_reminders.md`; the draft SQL is in `supabase/13_calendar_reminders_incremental.sql`. Do **not** run 13 before that server code exists.
- **Client master table, optional.** Today a client is only the text in `projects.info.client`, and the Clients page derives everything from that. If the owner wants NPWP, billing address, client contacts and a client picker on invoices, use the draft `supabase/14_clients_incremental.sql`. It creates `clients`, adds `projects.client_id` and backfills it from the text. That also needs a server CRUD module, and the frontend should switch from `groupClients()` to the table. Do **not** run 14 before that code exists.
- **Clock-in reminder notification.** The amber sidebar state only shows while the app is open. A Teams or e-mail nudge at, say, 09:30 for people who have not clocked in would need the server cron (`server/src/jobs`) and the `attendance` table.
- **Financial dashboard on the server.** The dashboard computes in the browser from the loaded invoices and schedules. That is fine at today's volume. With thousands of invoices, add an aggregate endpoint.
- **Permissions.** Adding to the role catalog needs `positions.edit`. Admin, HR, PM and Hiring Manager have it by default, both in the app and on the server. Check the live roles in Settings → Users & roles: role permissions stored in the database are not changed by the code.
- **API docs.** Add `/api/v1/job-roles` to `docs/API.md`.
- **Invoices in on the server.** See `docs/TODO_invoices_in.md` and the draft `supabase/15_invoices_in_incremental.sql`. Do **not** run 15 before the server module exists.
- **Teams event dedupe across devices.** `transactionId` stops double clicks only. Real dedupe and update needs stored event ids; see `docs/TODO_calendar_reminders.md`.
