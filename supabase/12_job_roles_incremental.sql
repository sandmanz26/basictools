-- Ainz Internal Tool: company role catalog ("Roles & positions" under Company data) for a database that ALREADY has
-- migrations 0000-0007 (run 08, 09 and 10 first, or 11_run_08_09_10_combined.sql). Adds migration 0008 (job_roles).
-- Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

create table if not exists job_roles (
  id uuid primary key default gen_random_uuid() not null,
  title varchar(200) not null,
  department varchar(120) default '' not null,
  level varchar(60) default '' not null,
  description text default '' not null,
  created_by varchar(200) default '' not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

-- One catalog entry per title, case-insensitive ("QA Engineer" = "qa engineer"). The API answers 409 ROLE_EXISTS.
create unique index if not exists job_roles_title_uq on job_roles using btree (lower(title));

-- Same lockdown as every other table: RLS on with no policies (anon/authenticated see nothing),
-- the API connects as hireflow_api and does its own permission checks (read: module.hr / module.pm / positions.edit,
-- write: positions.edit).
alter table job_roles enable row level security;
grant select, insert, update, delete on job_roles to hireflow_api;

-- Backfill: one catalog role per distinct position title that already exists (first position wins for department/level).
-- Positions are NOT linked to the catalog; they keep their own title text, so deleting a role never breaks a position.
insert into job_roles (title, department, level)
select distinct on (lower(regexp_replace(trim(title), '\s+', ' ', 'g'))) regexp_replace(trim(title), '\s+', ' ', 'g'), department, level
from positions
where trim(title) <> '' and lower(trim(title)) <> 'new position'
order by lower(regexp_replace(trim(title), '\s+', ' ', 'g')), created_at
on conflict do nothing;

-- No new permission rows: the catalog reuses the existing 'positions.edit' permission
-- (Admin, HR Recruiter, Project Manager and Hiring Manager already have it).

-- Checks (select one line, Run):
--   select count(*) from job_roles;
--   select title, department, level from job_roles order by title;
