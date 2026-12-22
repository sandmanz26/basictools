# Company role catalog ("Roles & positions") — status and remaining work

Owner request: position / role titles should be **global** (company master data), and Admin, PM and HR can add new ones themselves.

## Design

- **Catalog** = `JobRole { id, title, department, level, description, createdAt, createdBy }` — company-wide, lives under *Company data → Roles & positions* (`/company/roles`, page `src/pages/company/RolesPage.tsx`).
- **Positions stay per project** (headcount, status, salary, tests, form links). A position *picks* its title from the catalog but keeps its own copy of the text. There is no foreign key: deleting or renaming a catalog role never changes or breaks a position.
- Permission: `positions.edit` to add / edit / delete (Admin, HR Recruiter, Project Manager and Hiring Manager have it, in the web app's `src/data/mock.ts` and in the server's `server/src/domain/permissions.ts`). Anyone with `module.hr`, `module.pm` or `positions.edit` can read the catalog; everyone else sees it read-only in the UI.
- Titles are unique case-insensitively (`"QA Engineer"` = `"  qa engineer"`).

## Done

Frontend
- `src/types.ts`: `JobRole`.
- `src/lib/jobRoles.ts` (+ `jobRoles.test.ts`): `roleKey`, `findRole`, `rolesFromPositions` (backfill), `roleUsage` (projects / positions / open positions per title).
- `src/store.ts`: `jobRoles` slice with `addJobRole` (no duplicates, returns the existing id), `updateJobRole`, `deleteJobRole`. Persist version **10 → 11**: `migrateV11` backfills the catalog from the titles of the positions already saved in the browser. Demo seed builds the catalog from the demo positions.
- `src/api/hr.ts`: `toJobRole`, `fetchJobRoles`, `pushJobRole.create/update/remove`. `src/api/hydrate.ts` loads `/job-roles` on sign-in (an older server without the endpoint keeps the browser copy) and `clearHr` empties it.
- `src/pages/company/RolesPage.tsx`: list with search, department filter, usage counts (projects, open/total positions), add / edit / delete dialog, and a "Position titles not in the catalog" card with one-click / "Add all".
- `src/pages/hr/PositionsPage.tsx`: title field suggests catalog titles (datalist); picking one fills an empty department and the level; a typed title that is not in the catalog shows **Add to catalog**.
- `src/components/pipeline/PositionCell.tsx` (`+ New position…` dialog): title suggests catalog titles, copies department/level from the picked role, and "Also add to the company role catalog" (on by default) for new titles.

Backend (real, not browser-only)
- `server/src/db/schema.ts`: `job_roles` table, unique index on `lower(title)`.
- `server/drizzle/0008_job_roles.sql` (+ meta snapshot/journal): creates the table and backfills it from distinct `positions.title`.
- `server/src/modules/crud/routes.ts`: `registerCrud` for `/api/v1/job-roles` (list with `?q=` and `?department=`, get, create with optional browser UUID `id`, patch, delete, all audited). Duplicate title → `409 ROLE_EXISTS`.
- `server/tests/job-roles.test.ts`: CRUD, case-insensitive uniqueness, deleting a role leaves positions alone, permissions (HR/PM write, marketing/viewer 403, anonymous 401).
- `supabase/00_schema.sql` regenerated with `bash supabase/build-schema.sh`.

## To do (for the next AI / developer)

1. **Run the SQL on Supabase (production)**: open `supabase/12_job_roles_incremental.sql` in the Supabase SQL editor, Cmd+A, Run. It is idempotent (safe to repeat) and has no secrets. Requires 08–10 (or `11_run_08_09_10_combined.sql`) to have been run first. Check with `select count(*) from job_roles;`.
   - Local / Docker Postgres instead: `cd server && npm run db:migrate` (applies `0008_job_roles.sql`).
2. **Deploy the server** (Vercel/Fastify) so `/api/v1/job-roles` exists. Until it does, the web app keeps the catalog in the browser only (per browser, not shared) and the sync calls fail with a sync error toast for catalog edits.
3. **Route + menu** (parent task): route `/company/roles` → `src/pages/company/RolesPage.tsx` (default export) and put it under *Company data*; add `'/company/roles': []` or `['module.hr', 'module.pm', 'positions.edit']` (any-of) to `ROUTE_ACCESS` in `src/lib/access.ts` as fits the menu audit.
4. Document the endpoint in `docs/API.md` (`GET/POST /job-roles`, `GET/PATCH/DELETE /job-roles/:id`, read: `module.hr|module.pm|positions.edit`, write: `positions.edit`, `409 ROLE_EXISTS`).
5. Optional follow-ups (not done on purpose):
   - Link positions to the catalog with a nullable `positions.job_role_id uuid references job_roles(id) on delete set null`, so renaming a role can offer "also rename N positions". Today they match by title text only.
   - Candidate import (`importCandidates` with "create positions") does not add new titles to the catalog; the Roles page's "Position titles not in the catalog" card covers that.
   - Make "department" its own master-data list (Company data → Departments) instead of free text.
