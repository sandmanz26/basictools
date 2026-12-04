-- Ainz Internal Tool: round 4 for a database that ALREADY has migrations 0000-0003 (00_schema.sql + 05_round3_incremental.sql).
-- Adds migration 0004: each user keeps their own Microsoft connection settings (Azure app id, tenant, SharePoint folder).
-- Safe to run more than once. Contains no password and no secret.
-- Run in the Supabase SQL editor: click in the editor, Cmd+A, Run.

alter table users add column if not exists ms_settings jsonb default '{}'::jsonb not null;
