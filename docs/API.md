# API guide

Base URL: `${VITE_API_URL}/api/v1`. Interactive reference with every schema: `GET /docs` (OpenAPI JSON at `/docs/json`).
This page explains the conventions; the OpenAPI document is the source of truth for fields.

## Authenticating

1. `POST /auth/login` with `{ "email", "password", "remember" }`. The response contains
   `{ accessToken, tokenType: "Bearer", expiresIn, user: { id, name, email, roleId, roleKey, status, permissions[] } }`
   and sets the `hf_refresh` cookie (httpOnly, SameSite=Strict, path `/api/v1/auth`).
2. Send `Authorization: Bearer <accessToken>` on every other call. Keep the access token in memory, not in localStorage.
3. Access tokens last 15 minutes. When a call returns 401 (or before expiry), call `POST /auth/refresh` with
   `credentials: "include"`. You get a new access token and a new cookie. The old cookie value is dead after one use,
   so never run two refreshes at once.
4. `POST /auth/logout` ends this login; `POST /auth/logout-all` ends every device.

Other auth endpoints: `register` (account is `pending` until an admin approves; the answer is the same whether or not
the email exists), `forgot-password` (always 202, emails a link `APP_URL/reset-password?token=...`), `reset-password`
(`{ token, password }`, single use, 30 min), `change-password` (`{ currentPassword, newPassword }`, signs out other
devices), `me`. Password rule: 8 to 128 characters with a letter and a number.

Errors to handle on login: `401 INVALID_CREDENTIALS` (wrong password, unknown email or temporarily locked, all look
the same), `403 ACCOUNT_PENDING`, `403 ACCOUNT_DISABLED`, `429 RATE_LIMITED`.

## Conventions

- JSON in, JSON out. Field names are camelCase, ids are UUIDs, dates are `yyyy-mm-dd`, timestamps are ISO 8601 UTC.
  Empty optional dates are `null` (the old mock used `""`). Money: see "Money and currencies" below.
- **Lists** return `{ data: [...], meta: { page, pageSize, total } }` and accept `page`, `pageSize` (max 200, candidates 500),
  `q` (text search) and resource specific filters (for example `?stage=`, `?status=`, `?archived=true|false|all`).
- **PATCH** changes only the fields you send. **PUT** on a sub-resource replaces it.
- **Permissions**: each route needs permissions listed in the OpenAPI summary and in `docs/ARCHITECTURE.md`. Missing
  permission gives `403`. Salary fields (`salaryMin`, `salaryMax`) come back as `null` without `salary.view`, and are
  ignored on write.
- Every response has `x-request-id`; send your own `x-request-id` (8 to 64 safe characters) to correlate logs.
- Responses are `Cache-Control: no-store`.

### Money and currencies

- Currencies: `IDR`, `USD`, `JPY`. Invoices, schedules and bank accounts carry a `currency` (default `IDR`).
- **JSON amounts are in the currency's normal unit**: `1500000` rupiah, `33.33` dollars, `15000` yen. The database keeps the
  smallest unit as a bigint (rupiah, USD cents, yen); the API converts at the boundary using the record's own currency.
  Never send cents.
- A value with more decimals than its currency has (`1.5` IDR, `0.005` USD, `100.5` JPY) is rejected with `400`; the
  server never rounds input silently. Computed values are rounded to the currency's smallest unit: a line is
  `round(qty x unitPrice)`, tax is `round(subtotal x taxPct / 100)`.
- Amounts of different currencies are never added together. List summaries are grouped per currency.
- Schedule `template` lines (jsonb) are stored exactly as sent, in the schedule currency's normal unit.
- Changing the `currency` of a record without payments keeps the face value of its amounts (lines, expected amount,
  recorded event amounts) and only relabels the unit. An invoice that has payments cannot change currency (`409 CURRENCY_LOCKED`).

### Error format

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "The request is not valid.", "requestId": "…", "details": [ { "path": "body.email", "message": "Invalid email" } ] } }
```

Codes: `VALIDATION_ERROR` 400, `BAD_REQUEST` 400, `UNAUTHORIZED` 401, `INVALID_CREDENTIALS` 401, `FORBIDDEN` 403,
`NOT_FOUND` 404, `CONFLICT` and specific 409s (`DUPLICATE_CANDIDATE`, `DUPLICATE_NUMBER`, `NOT_PENDING`, `STATUS_IN_USE`,
`ALREADY_STARTED`, `BAD_STATE`, `CURRENCY_LOCKED`, `BANK_IN_USE`, `SUPPRESSED`, `LAST_ADMIN`, `ROLE_IN_USE`, `NOTHING_TO_RESCHEDULE`), `PAYLOAD_TOO_LARGE` 413,
`RATE_LIMITED` 429, `INTERNAL_ERROR` 500 (no internals in production). Branch on `code`, show `message`.

### Limits

Global rate limit per IP (default 300 per minute), stricter on `/auth/*` and the public share endpoint
(default 10 per minute), body limit 1 MB, bulk imports at most 5,000 records per call (send several calls).

## Endpoints

`:id` is a UUID. "perm" is what the caller needs (any of, when separated by "or").

### Auth (no bearer unless noted)
`POST /auth/register`, `/auth/login`, `/auth/refresh` (cookie), `/auth/logout` (cookie), `/auth/forgot-password`,
`/auth/reset-password`; with bearer: `POST /auth/logout-all`, `GET /auth/me`, `POST /auth/change-password`.

### Users and roles (`roles.manage`)
`GET /users` (`status`, `roleId`, `q`), `GET|PATCH|DELETE /users/:id`, `POST /users/:id/approve` (optional `roleId`),
`POST /users/:id/disable`, `POST /users/:id/enable`, `PUT /users/:id/role`.
`GET|POST /roles`, `PATCH|DELETE /roles/:id` (permissions are a map of the 15 permission ids to booleans; the Admin role
is locked; a role in use cannot be deleted).

### Projects (`module.hr` or `module.pm`; write `projects.manage`)
`GET|POST /projects`, `GET|PATCH|DELETE /projects/:id`, `DELETE /projects/:id/stages/:stageId?moveTo=`,
`DELETE /projects/:id/pm-stages/:stageId?moveTo=`. PATCH of PM fields (`info`, `pmFeatures`, `pmFields`, `pmStages`)
also works with `pm.edit`. Archive with `{ "status": "archived" }`.
Project statuses: `GET|PUT /settings/project-statuses`, `POST /settings/project-statuses/remap`.

### Positions
`GET|POST /projects/:id/positions`, `GET|PATCH|DELETE /positions/:id` (`positions.edit`),
`PUT /positions/:id/questions` replaces the question bank (`tests.edit`; answer keys are hidden from others).

### Talent pool (`module.hr`; write `candidates.edit`)
`GET|POST /talents`, `GET|PATCH|DELETE /talents/:id`, `POST /talents/import`
(`{ records: [...], onDuplicate: "merge" | "skip" }` -> `{ total, created, merged, skipped }`; matches by email, then phone,
then name).

### Candidates (`module.hr`; write `candidates.edit`, delete `candidates.delete`)
`GET|POST /projects/:id/candidates`, `POST /projects/:id/candidates/from-talents`, `GET|PATCH|DELETE /candidates/:id`,
`POST /candidates/:id/move`, `POST /candidates/:id/archive`, `PATCH /candidates/:id/rounds/:key`,
`PUT /candidates/:id/rounds/:key/result` (pass advances, fail goes to the lost stage),
`POST /candidates/:id/rounds/:key/reschedule` (`{ reason }`; the old attempt moves to `history`).

### Share links (`share.manage`)
`GET|POST /projects/:id/share-links`, `PATCH|DELETE /share-links/:id`, `POST /share-links/:id/rotate`.
Public, no login: `POST /public/share/:token` with `{ "password": "…" }` when the link is password protected.
Answers `401 SHARE_PASSWORD_REQUIRED` / `SHARE_PASSWORD_INVALID`, `404` for unknown or disabled links. Only whitelisted
fields are returned; salary and contact only when the link allows them.

### Project management (`module.pm`; write `pm.edit`; budget read also `pm.invoice`)
For each of `tasks`, `milestones`, `risks`, `members`, `budget-items`, `status-updates`:
`GET|POST /projects/:id/<name>`, `GET|PATCH|DELETE /<name>/:id`. Tasks filter by `stage`, `assignee`, `priority`;
risks by `kind`, `status`; milestones by `status`.

### Billing (`pm.invoice`)
`GET|POST /invoices` (`projectId`, `status` including derived `overdue`, `currency`, `q`, `summary=true`), `GET|PATCH|DELETE /invoices/:id`,
`POST /invoices/:id/status` (`draft|sent|paid`), `POST /invoices/draft-due` (idempotent; `{ today? }`).
`GET|POST /schedules`, `GET|PATCH|DELETE /schedules/:id`, `GET /schedules/:id/occurrences?from=&to=`,
`PUT|DELETE /schedules/:id/occurrences/:date` (progress: `issuedAt`, `paidAt`, `skipped`, `paidAmount`, `withheld`, `paidNote`),
`POST /schedules/:id/occurrences/:date/invoice` (create the draft for that occurrence, or return the existing one).

Invoice responses include `effectiveStatus`, `currency`, `bankId`, `items` (`unitPrice` in the currency's normal unit),
`subtotal`, `taxAmount`, `total`, `payments`, `receivedTotal`, `withheldTotal`, `balanceDue` and `attachments`.
Create/PATCH accept `currency` (IDR|USD|JPY) and `bankId` (must exist, `null` clears). `taxPct` left out on create uses
the billing profile's `defaultTaxPct`. `GET /invoices?summary=true` adds `summary: { <currency>: { count, billed, outstanding, paid } }`
over everything the filters match (not just the page): billed = non-draft totals, outstanding = balance due of sent/overdue invoices,
paid = total of paid invoices plus received + withheld on the others.

**Payments**: `POST /invoices/:id/payments` `{ date, amount, withheld = 0, note = "" }` and
`DELETE /invoices/:id/payments/:paymentId`; both answer with the whole invoice (201 / 200).
- `amount` is what landed in the bank, `withheld` is tax the client withheld (PPh); both count toward the invoice.
- `balanceDue = max(0, total - received - withheld)`. An invoice marked paid before payments existed (no payment rows) has balance 0.
- After a payment, balance <= 0 turns the invoice `paid` with `paidAt` = the last payment date (an overpayment is allowed), and closes
  its recurring billing reminder (event `paidAt`, `paidAmount` = received total, `withheld` = withheld total), like "mark paid".
- Removing a payment: if the invoice is no longer covered (or has no payments left) a `paid` invoice goes back to `sent`, `paidAt`
  is cleared and the reminder reopens; if it is still covered it stays paid and `paidAt` moves to the new last payment date.
- Draft invoices cannot receive payments (`409 BAD_STATE`). All of it runs in one transaction that locks the invoice row.

**Schedules** also take `currency`, `bankId` (receivable: our account), `payTo` `{ bank, account, holder }` (payable: the vendor's
account, stored exactly in that shape or `null`), `amount` in the currency's normal unit. `termDays` left out on create uses the billing
profile's `defaultTermDays`. A draft created from a schedule copies currency and bank, and takes tax from the template, else the
profile's `defaultTaxPct`. `GET .../occurrences` returns per date `{ date, event, amount, currency }` where `amount` is what to collect:
the balance due of the occurrence's invoice if it has one (a partly paid invoice asks for the rest), else the schedule's amount.
Event reads (`event`, PUT answer) include `paidAmount`, `withheld`, `paidNote`, `attachments`. Resetting an occurrence (`DELETE`) also removes its links.

**Billing profile**: `GET|PUT /billing-profile`. Fields: `company, address, email, phone, website, taxId, bankName, bankAccount,
bankHolder, paymentNote, defaultTaxPct, defaultTermDays, footer, signerName, signerTitle, logo`; `PUT` is partial. `GET` also returns
`banks: BankAccount[]` (read-only, a `banks` in the PUT body is ignored; manage them under `/bank-accounts`).
`logo` is a data URL (`data:image/png|jpeg|webp;base64,...`, at most 300 KB decoded; `""` removes it). The file type is decided by
its first bytes, never by the declared type: anything that is not really PNG, JPEG or WebP (SVG, GIF, HTML, text) is `400`, and the stored URL carries the detected type.

### Bank accounts (read `module.pm`; write `pm.invoice`)
`GET|POST /bank-accounts`, `GET|PATCH|DELETE /bank-accounts/:id`. Fields: `bank, number, holder, currency, swift, branch`.
Deleting an account that invoices or schedules point at is blocked with `409 BANK_IN_USE` and `details: { invoices, schedules }`
(counts). `DELETE /bank-accounts/:id?force=true` deletes it anyway: those records keep working with `bankId: null`, and the answer says how
many were detached: `{ ok: true, detached: { invoices, schedules } }`.

### Document links (read `module.pm`; write `pm.edit` for projects, `pm.invoice` for the rest)
SharePoint or any `http(s)` URL; the server never stores file bytes.
`GET /file-refs?ownerType=&ownerId=` (both required), `POST /file-refs`, `PATCH|DELETE /file-refs/:id`.
- `ownerType`: `project | invoice | schedule | schedule_event`. `ownerId` is a uuid, or `"<scheduleId>:<yyyy-mm-dd>"` for an event.
  The owner must exist (`404`); a malformed id is `400`.
- Body: `name` (1-300), `url` (`http`/`https` only: `javascript:`, `data:`, `ftp:` and relative URLs are `400`),
  `category` (`nda|agreement|sow|invoice|tax|other`, default `other`), `source` (`sharepoint|link`, default `link`), `size` (bytes, optional).
- Response: `{ id, ownerType, ownerId, name, url, category, size, source, addedAt, addedBy (user name), addedById }`.
- The same objects come back read-only as `files` on `GET /projects/:id` and as `attachments` on invoices, schedules and schedule events.
  They are written only through `/file-refs` (an `attachments` or `files` key in an invoice/schedule/project body is ignored).
- Deleting a project, invoice, schedule or occurrence also deletes its links.

### Marketing (`module.mkt`; write `mkt.edit`)
`GET|POST /leads`, `GET|PATCH|DELETE /leads/:id`, `POST /leads/import` (skips existing emails),
`GET|POST /lead-columns`, `GET|PATCH|DELETE /lead-columns/:id`, `GET|POST /email-templates`,
`GET|PATCH|DELETE /email-templates/:id`, `GET|PUT /settings/mkt-stages`.
One-off email (`mkt.send`): `GET|POST /leads/:id/emails` (optional `attachmentIds`, see below).

### Broadcasts (`module.mkt`; write `mkt.send`)
`GET|POST /broadcasts`, `GET|PATCH|DELETE /broadcasts/:id` (patch only while draft),
`POST /broadcasts/audience-preview`, `POST /broadcasts/:id/start`, `/pause` (optional `{ reason, resumeAt }`), `/resume`,
`/cancel`, `/retry-failed`, `/test-send` (to yourself only), `GET /broadcasts/:id/recipients?status=`.
Optional per-broadcast limits on create: `dailyCap`, `windowStart`, `windowEnd`. Server-wide caps live in the environment.
`GET|POST /suppressions`, `DELETE /suppressions/:email`.
Public: `GET|POST /unsubscribe/:token` (HTML; POST is the RFC 8058 one-click).

### Project meetings (read `module.pm`; write `pm.edit`)
`GET|POST /projects/:id/meetings`, `GET|PATCH|DELETE /meetings/:id`. Fields: `title`, `date`, `startTime`/`endTime` (`HH:mm` or `""`,
end must be after start), `attendees[]`, `summary`, `decisions`, `location`, `joinUrl` (http/https or `""`), `outlookId`,
`status` (`planned|held|cancelled`); `POST` accepts a client made `id`. Every meeting carries `number` ("Meeting #n": the project's
non-cancelled meetings ordered by date, start time, creation; `null` when cancelled). The same `outlookId` twice in one project is a `409`.
The list takes `status`, `from`, `to`, `q`, `page`, `pageSize` and also returns `summary`
`{ held, planned, cancelled, firstDate, lastDate, nextPlanned, peopleCount }` for the whole project (a non-cancelled meeting is
held when its status is `held` or its day has come; `?today=yyyy-mm-dd` overrides the day).

### Meeting follow-ups (`mkt.send`, per user)
`GET /meeting-followups`, `PUT /meeting-followups/:outlookId` (`{ status: done|skipped, sent? }`), `DELETE /meeting-followups/:outlookId` (undo).

### Email attachments (`mkt.send`)
`POST /email-attachments` with JSON `{ name, contentType, base64 }` returns `{ id, name, size, type }`.
`GET /email-attachments/:id` (metadata), `GET /email-attachments/:id/content` (download: `Content-Disposition: attachment`,
`nosniff`; uploader or `mkt.send`), `DELETE /email-attachments/:id` (`409` while a broadcast uses it).
Allowed: pdf, docx, xlsx, pptx, png, jpg/jpeg, zip, txt, csv. Programs and scripts (exe, bat, cmd, js, vbs, scr, msi, com, ps1, sh, jar, ...)
are refused. The extension, the declared MIME type and the first bytes of the file must agree (`400` otherwise). File names are
stripped of paths and control characters.

**Storage and limits.** There is no object storage: the bytes live in Postgres (`email_attachments.data`, `bytea`). One file is at
most **3 MB** decoded (`413` with a message pointing to SharePoint/OneDrive links), and everything attached to one email or broadcast
is at most **3 MB in total** (`413`), because Graph's sendMail request is about 4 MB and base64 adds a third. Uploads are JSON, so
the Vercel request body limit (4.5 MB) is respected. Uploads never attached to a broadcast are removed after 7 days.

Use them: `attachments: [id, ...]` (or `[{ id }]`) on `POST|PATCH /broadcasts` (drafts only; responses list
`attachments: [{ id, name, size, type }]`), and `attachmentIds: [id, ...]` on `POST /leads/:id/emails` (the file names are
recorded in the sent email's `attachments`). Every broadcast message and the test send carry the files. If a file is gone when the
worker sends, the broadcast pauses with a `pausedReason` and nothing is sent without it. Deleting a broadcast deletes its files unless
another broadcast still uses them.

### Sent history (`module.mkt` or `mkt.send`)
`GET /sent-emails`: one list of one-off emails and broadcast deliveries (sent or failed), newest first. Row: `id`,
`source` (`single|broadcast`), `broadcastId`, `broadcastName`, `to`, `leadId`, `leadName`, `company`, `subject`, `status`, `error`,
`sentAt`, `sentBy`, `attachments[]`. Filters: `from`, `to` (days, inclusive, read in the IANA zone `tz`, default `UTC`), `status`,
`type`, `broadcastId`, `q` (address, subject, company, lead name; `%` and `_` are literal), `page`, `pageSize` (max 200).
The response has `meta.total` and `totals: { total, sent, failed }` for the filtered set. A failed broadcast delivery is dated by its
last update (it has no send time); `sentBy` of a broadcast delivery is the broadcast's creator.
`GET /sent-emails/export.csv`: same filters, at most 50,000 rows, cells starting with `= + - @`, tab or CR get a leading `'`.

### Health
`GET /healthz` (process is up), `GET /readyz` (database reachable). Not under `/api/v1`.
