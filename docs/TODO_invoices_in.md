# Invoices in (invoice masuk / vendor bills): backend to-do

Added 2026-12-22 at the owner's request: "check whether we have incoming and outgoing invoices; if not, add them".

## What exists now

| | Outgoing: **Invoices out** (invoice keluar) | Incoming: **Invoices in** (invoice masuk) |
| --- | --- | --- |
| Where | PM → Selected project → Invoices out (`/pm/invoices`) | PM → Across projects → Invoices in (vendors) (`/pm/bills`) |
| Type | `Invoice` (`src/types.ts`) | `Bill` (`src/types.ts`) |
| Money logic | `src/lib/pm.ts` (invoiceTotal, balanceDue, effectiveStatus …) | `src/lib/bills.ts` (billTotal, billNetPayable, billBalance, effectiveBillStatus …), tests in `src/lib/bills.test.ts` |
| Store | `invoices`, `addPayment` / `removePayment` | `bills`, `addBill` / `updateBill` / `deleteBill` / `addBillPayment` / `removeBillPayment` |
| Saved where | browser store (server endpoints exist but are not wired; see `docs/FRONTEND_MIGRATION.md`) | **browser store only**, no server table yet |

### How an incoming invoice works
- **Fields:**
  - the vendor and their invoice number;
  - the project, or company-wide;
  - category and description;
  - invoice date, received date and due date;
  - currency and subtotal;
  - **PPN %**, added on top;
  - **PPh withheld %**, which we keep back from the subtotal and pay to the tax office ourselves;
  - the vendor's bank details, notes, and files (FilesCard: vendor PDF, faktur pajak, transfer proof).
- **Money:**
  - total = subtotal + PPN;
  - to transfer = total − PPh;
  - balance = to transfer − payments, never below 0.
- **Statuses:**
  - **Stored:** `received` → `approved` (Approve for payment; records who and when) → `paid`, plus `void`.
  - **Derived, never stored:** `overdue` (past due with money still owed) and `partly_paid`.
- **Payments:** it closes by itself when the payments cover the amount to transfer, and reopens when a payment is removed. Void is only possible while nothing has been paid.
- **Duplicate warning:** it warns when the same vendor and invoice number are already recorded (ignoring case and spaces).
- **From Billing:** a payable schedule row has a **Record invoice** button. It opens the form filled from the schedule and stores `scheduleKey`. Paying the bill marks that schedule occurrence paid; removing the payment reopens it.
- **Calendar:** there is a reminder button per open bill, the same menu as outgoing invoices (Teams/Outlook, .ics, Outlook web, Google).
- **Financial dashboard (`/pm/finance`):**
  - Vendor invoices booked on a project are subtracted from the margin, per currency.
  - Expected cash **out** counts open bills by due date. A payable schedule occurrence that already has a bill is not counted again.

## Backend work (for the backend agent)

1. **Database:**
   - Run `supabase/15_invoices_in_incremental.sql`, and add the same as a drizzle migration `server/drizzle/0009_bills.sql` plus `server/src/db/schema.ts` (`bills`, `bill_payments`, enum `bill_status`, `file_owner` value `'bill'`).
   - Money is bigint in the smallest currency unit, as `docs/API.md` describes.
2. **API** in `server/src/modules/bills/` (follow `server/src/modules/invoices/`). All routes need `pm.invoice` for read and write:
   - `GET /bills` with `?projectId=` (`none` for company-wide), `?status=`, `?vendor=`, `?q=`, `?dueBefore=`; `GET /bills/:id`; `POST /bills`; `PATCH /bills/:id`; `DELETE /bills/:id`.
   - **Deleting:** only allowed while no payments exist; otherwise answer 409 and tell the user to void it instead.
   - **Approve and void:** `POST /bills/:id/approve` sets approved_by and approved_at from the session user. `POST /bills/:id/void` returns 409 if payments exist.
   - **Payments:** `POST /bills/:id/payments` and `DELETE /bills/:id/payments/:paymentId` recompute the status: `paid` when the payments cover total − PPh, back to `approved` or `received` otherwise.
   - **Duplicates:** map unique violations to 409, with `BILL_DUPLICATE` for the vendor + number index and `BILL_SCHEDULE_TAKEN` for the `schedule_key` index. `server/src/modules/crud/factory.ts` now has `onUnique` if the crud factory is reused.
   - **Audit:** write every mutation to the audit log (`lib/audit.ts`).
   - **Schedule sync:** when a bill with `schedule_key` becomes paid or reopens, update `schedule_events.paid_at` and `paid_amount` the same way invoices do in `invoices/service.ts`.
3. **SPA wiring:** add `src/api/bills.ts` (list/push like `src/api/hr.ts`) and hydrate `bills` after sign-in. Then remove `bills` from the demo-only store keys.
   - Do this together with wiring outgoing invoices and schedules (FRONTEND_MIGRATION step 8). Otherwise invoices-in would be on the server while invoices-out stay in the browser.
4. **Optional:**
   - **Separate permission:** a `pm.bills.approve` permission, if the owner wants approval separated from data entry (today `pm.invoice` does both).
   - **Faktur pajak details:** store the tax invoice number (NSFP) and vendor NPWP for the tax report.
   - **Reporting:** an aggregate endpoint for the dashboard once there are thousands of bills.

## Not done on purpose
- **No OCR or e-mail inbox import of vendor PDFs.** It could come later through Graph: read a shared AP mailbox, then upload to SharePoint.
- **No approval workflow beyond one step.**
