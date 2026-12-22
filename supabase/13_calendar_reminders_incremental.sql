-- Ainz Internal Tool: calendar reminders (Teams / Outlook) — DRAFT, not used by the app yet.
-- Today the "Add reminder" button creates the event from the browser and does not remember it.
-- This table is for the server follow-up in docs/TODO_calendar_reminders.md: a cron job that creates/updates/cancels
-- the Outlook event itself (app-only Graph permission) and keeps the event id so it never duplicates.
-- Run only together with that server change. Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

do $$ begin
  create type calendar_reminder_source as enum ('invoice', 'schedule_occurrence');
exception when duplicate_object then null; end $$;

do $$ begin
  create type calendar_reminder_status as enum ('pending', 'created', 'updated', 'cancelled', 'failed');
exception when duplicate_object then null; end $$;

create table if not exists calendar_reminders (
  id uuid primary key default gen_random_uuid() not null,
  source calendar_reminder_source not null,
  invoice_id uuid,                                   -- source = 'invoice'
  schedule_id uuid,                                  -- source = 'schedule_occurrence'
  occurrence_date date,                              -- the schedule date, same as schedule_events key `${schedule_id}:${date}`
  kind varchar(20) default '' not null,              -- release | collect | pay | due
  user_id uuid not null,                             -- whose calendar the event lives in
  mailbox varchar(320) not null,                     -- that user's UPN / email, used in /users/{mailbox}/events
  remind_on date not null,                           -- the due date the event sits on
  days_before smallint default 1 not null check (days_before between 0 and 30),
  graph_event_id varchar(512) default '' not null,   -- Microsoft Graph event id ('' until created)
  graph_ical_uid varchar(512) default '' not null,   -- iCalUId, stable across moves; also matches the .ics UID scheme
  web_link varchar(2000) default '' not null,
  status calendar_reminder_status default 'pending' not null,
  last_error text default '' not null,
  attempts integer default 0 not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint calendar_reminders_source_ck check (
    (source = 'invoice' and invoice_id is not null)
    or (source = 'schedule_occurrence' and schedule_id is not null and occurrence_date is not null)
  )
);

do $$ begin
  alter table calendar_reminders add constraint calendar_reminders_invoice_id_fk foreign key (invoice_id) references public.invoices(id) on delete cascade;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table calendar_reminders add constraint calendar_reminders_schedule_id_fk foreign key (schedule_id) references public.schedules(id) on delete cascade;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table calendar_reminders add constraint calendar_reminders_user_id_fk foreign key (user_id) references public.users(id) on delete cascade;
exception when duplicate_object then null; end $$;

-- One event per thing per person: the cron upserts on these instead of creating duplicates.
create unique index if not exists calendar_reminders_invoice_user_uq on calendar_reminders (invoice_id, user_id) where source = 'invoice';
create unique index if not exists calendar_reminders_occurrence_user_uq on calendar_reminders (schedule_id, occurrence_date, kind, user_id) where source = 'schedule_occurrence';
create index if not exists calendar_reminders_status_idx on calendar_reminders (status, remind_on);

-- Per-user opt-in: which billing items a person wants in their Teams calendar automatically.
create table if not exists calendar_reminder_prefs (
  user_id uuid primary key not null,
  enabled boolean default false not null,
  days_before smallint default 1 not null check (days_before between 0 and 30),
  include_invoices boolean default true not null,     -- unpaid invoices on their due date
  include_releases boolean default true not null,     -- schedule: release an invoice
  include_payables boolean default false not null,    -- schedule: pay a vendor bill
  only_my_pic boolean default true not null,          -- only items where the user is PIC / project manager
  updated_at timestamp with time zone default now() not null
);
do $$ begin
  alter table calendar_reminder_prefs add constraint calendar_reminder_prefs_user_id_fk foreign key (user_id) references public.users(id) on delete cascade;
exception when duplicate_object then null; end $$;

alter table calendar_reminders enable row level security;
alter table calendar_reminder_prefs enable row level security;
grant select, insert, update, delete on calendar_reminders to hireflow_api;
grant select, insert, update, delete on calendar_reminder_prefs to hireflow_api;

-- Checks (select one line, Run):
--   select status, count(*) from calendar_reminders group by 1;
--   select count(*) from calendar_reminder_prefs where enabled;
