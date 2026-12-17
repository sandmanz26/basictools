-- Ainz Internal Tool: attendance (clock in / clock out) for a database that ALREADY has migrations 0000-0004
-- (00_schema.sql + 05_round3_incremental.sql + 07_user_ms_settings_incremental.sql).
-- Adds migration 0005: the attendance table, and the two new permissions for the built-in Admin and HR roles.
-- Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

do $$ begin
  create type public.attendance_status as enum ('open', 'closed', 'missed');
exception when duplicate_object then null; end $$;

create table if not exists attendance (
  id uuid primary key default gen_random_uuid() not null,
  user_id uuid not null,
  clock_in timestamp with time zone not null,
  clock_out timestamp with time zone,
  status attendance_status default 'open' not null,
  note_in varchar(500) default '' not null,
  note_out varchar(500) default '' not null,
  source varchar(10) default 'self' not null,
  edited_by uuid,
  edit_reason varchar(500) default '' not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint attendance_out_after_in check (clock_out is null or clock_out > clock_in)
);

do $$ begin
  alter table attendance add constraint attendance_user_id_users_id_fk
    foreign key (user_id) references public.users(id) on delete cascade on update no action;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table attendance add constraint attendance_edited_by_users_id_fk
    foreign key (edited_by) references public.users(id) on delete set null on update no action;
exception when duplicate_object then null; end $$;

create unique index if not exists attendance_one_open_uq on attendance using btree (user_id) where status = 'open';
create index if not exists attendance_user_in_idx on attendance using btree (user_id, clock_in);
create index if not exists attendance_in_idx on attendance using btree (clock_in);

-- New permissions: Admin and HR get both. Other roles stay without them until an admin turns them on in Settings.
insert into role_permissions (role_id, permission)
select r.id, p from roles r, unnest(array['attendance.view', 'attendance.manage']) as p
where r.key in ('admin', 'hr')
on conflict do nothing;

-- Lock the new table down like the rest (the API connects as hireflow_api, which bypasses RLS).
alter table attendance enable row level security;
grant select, insert, update, delete on attendance to hireflow_api;

-- Checks (select one line, Run):
--   select count(*) from attendance;                                                     -- 0 on a fresh run
--   select r.key, rp.permission from role_permissions rp join roles r on r.id = rp.role_id where rp.permission like 'attendance.%';
