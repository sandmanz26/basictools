-- Ainz Internal Tool: 08 + 09 + 10 in one paste (attendance, CV, salutation/HR guards). Safe to run more than once; no secrets.
-- Supabase SQL editor: paste all, Run. Then run the check at the bottom.

-- ===== 08_attendance_incremental.sql =====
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

-- ===== 09_cv_incremental.sql =====
-- Ainz Internal Tool: CV on talents (link and/or uploaded file) for a database that ALREADY has migrations 0000-0005
-- (run 08_attendance_incremental.sql first). Adds migration 0006.
-- Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

create table if not exists cv_files (
  id uuid primary key default gen_random_uuid() not null,
  name varchar(255) not null,
  content_type varchar(120) not null,
  size integer not null,
  data bytea not null,
  sha256 varchar(64) not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null
);

alter table talents add column if not exists cv_url varchar(1000) default '' not null;
alter table talents add column if not exists cv_file_id uuid;
alter table talents add column if not exists cv_file_name varchar(255) default '' not null;

do $$ begin
  alter table talents add constraint talents_cv_file_id_cv_files_id_fk foreign key (cv_file_id) references public.cv_files(id) on delete set null;
exception when duplicate_object then null; end $$;

alter table cv_files enable row level security;
grant select, insert, update, delete on cv_files to hireflow_api;

-- Checks (select one line, Run):
--   select count(*) from cv_files;
--   select column_name from information_schema.columns where table_name = 'talents' and column_name like 'cv_%';

-- ===== 10_salutation_hr_guards_incremental.sql =====
-- Ainz Internal Tool: migration 0007 for a database that ALREADY has 0000-0006 (run 09_cv_incremental.sql first).
-- 1) leads.salutation ("Bapak" / "Ibu" for email greetings)
-- 2) one candidate row per person per project (unique index), so double clicks can't create duplicates.
-- Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

alter table leads add column if not exists salutation varchar(10) default '' not null;

-- The index can only be created when no duplicates exist yet. If some exist, nothing is deleted:
-- a NOTICE is raised and the index is skipped. List them with the check query below, merge/delete by hand, run again.
do $$
begin
  if exists (
    select 1 from candidates where talent_id is not null
    group by project_id, talent_id having count(*) > 1
  ) then
    raise notice 'Duplicate candidates found: unique index NOT created. Run the check query at the bottom, clean up, then run this file again.';
  else
    create unique index if not exists candidates_project_talent_uq on candidates using btree (project_id, talent_id) where talent_id is not null;
  end if;
end $$;

-- Checks (select one line, Run):
--   select column_name from information_schema.columns where table_name = 'leads' and column_name = 'salutation';
--   select indexname from pg_indexes where indexname = 'candidates_project_talent_uq';
--   select project_id, talent_id, count(*), array_agg(id) from candidates where talent_id is not null group by 1, 2 having count(*) > 1;

-- ===== Check (should return 3 rows: attendance, cv_files, salutation) =====
select 'attendance' as ok where to_regclass('public.attendance') is not null union all select 'cv_files' where to_regclass('public.cv_files') is not null union all select 'salutation' from information_schema.columns where table_name='leads' and column_name='salutation';
