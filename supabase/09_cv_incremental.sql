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
