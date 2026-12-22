-- Ainz Internal Tool: client master table (DRAFT — not used by the app yet).
-- Today a client is only the text field projects.info->>'client'; the Clients page groups projects by it.
-- This table is for the follow-up described in docs/MENU_AUDIT_2026-12.md §4 (client contacts, NPWP, billing address).
-- Run only together with the server + frontend change that reads it. Safe to run more than once. No secrets.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

create table if not exists clients (
  id uuid primary key default gen_random_uuid() not null,
  name varchar(255) not null,
  legal_name varchar(255) default '' not null,
  tax_id varchar(64) default '' not null,          -- NPWP
  billing_address text default '' not null,
  billing_email varchar(255) default '' not null,
  contacts jsonb default '[]'::jsonb not null,      -- [{ name, role, email, phone }]
  notes text default '' not null,
  archived boolean default false not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
create unique index if not exists clients_name_lower_uq on clients (lower(name));

alter table projects add column if not exists client_id uuid;
do $$ begin
  alter table projects add constraint projects_client_id_clients_id_fk foreign key (client_id) references public.clients(id) on delete set null;
exception when duplicate_object then null; end $$;

-- Backfill: one client per distinct (case-insensitive) projects.info->>'client', then link projects.
insert into clients (name)
select distinct on (lower(trim(info->>'client'))) trim(info->>'client')
from projects
where coalesce(trim(info->>'client'), '') <> ''
on conflict do nothing;

update projects p set client_id = c.id
from clients c
where p.client_id is null and lower(trim(p.info->>'client')) = lower(c.name);

alter table clients enable row level security;
grant select, insert, update, delete on clients to hireflow_api;

-- Checks (select one line, Run):
--   select count(*) from clients;
--   select count(*) filter (where client_id is null) as unlinked, count(*) from projects;
