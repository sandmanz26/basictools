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
