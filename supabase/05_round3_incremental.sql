-- HireFlow: round 3 for a database that ALREADY has 00_schema.sql (migrations 0000-0002).
-- Adds migration 0003: email attachments (stored in Postgres), website + logo on the invoice template,
-- a bank account on billing schedules, a unique Outlook id per project meeting and an index for the sent-email history.
-- Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.
-- Do NOT also run 00_schema.sql (that is only for an empty project).

create table if not exists email_attachments (
  id uuid primary key default gen_random_uuid() not null,
  name varchar(255) not null,
  content_type varchar(120) not null,
  size integer not null,
  data bytea not null,
  sha256 varchar(64) not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null
);

alter table billing_profile add column if not exists website varchar(200) default '' not null;
alter table billing_profile add column if not exists logo_data text default '' not null;
alter table schedules add column if not exists bank_id uuid;

do $$ begin
  alter table email_attachments add constraint email_attachments_created_by_users_id_fk
    foreign key (created_by) references public.users(id) on delete set null on update no action;
exception when duplicate_object then null; end $$;

do $$ begin
  alter table schedules add constraint schedules_bank_id_bank_accounts_id_fk
    foreign key (bank_id) references public.bank_accounts(id) on delete set null on update no action;
exception when duplicate_object then null; end $$;

create unique index if not exists project_meetings_outlook_uq on project_meetings using btree (project_id, outlook_id) where outlook_id <> '';
create index if not exists sent_emails_sent_at_idx on sent_emails using btree (sent_at);

-- New tables must be locked down like the rest (the API connects as hireflow_api, which bypasses RLS).
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
  end loop;
end $$;

-- hireflow_api needs rights on the new table (default privileges may already cover it; this is harmless).
grant select, insert, update, delete on all tables in schema public to hireflow_api;
grant usage, select on all sequences in schema public to hireflow_api;

-- Checks (select one line, Run):
--   select tablename, rowsecurity from pg_tables where schemaname = 'public' order by 1;   -- every row true, 37 tables
--   select column_name from information_schema.columns where table_name = 'schedules' and column_name = 'bank_id';   -- 1 row
