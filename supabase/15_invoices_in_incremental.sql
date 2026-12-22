-- Ainz Internal Tool: incoming invoices / "Invoices in" (invoice masuk, vendor bills) — DRAFT for the backend agent.
-- The web app has the page (PM → Invoices in, /pm/bills) but, like outgoing invoices and billing schedules today,
-- keeps the data in the browser store. Run this only together with the server module described in
-- docs/TODO_invoices_in.md (drizzle migration + /api/v1/bills endpoints + SPA wiring). Safe to run more than once. No secrets.
-- Money follows docs/API.md: bigint in the smallest unit of the currency (IDR rupiah, USD cents, JPY yen).

do $$ begin
  create type bill_status as enum ('received', 'approved', 'paid', 'void');
exception when duplicate_object then null; end $$;

create table if not exists bills (
  id uuid primary key default gen_random_uuid() not null,
  project_id uuid,                                   -- null = company-wide cost (rent, software …)
  vendor varchar(200) not null,
  number varchar(80) default '' not null,            -- the vendor's own invoice number
  description text default '' not null,
  category varchar(80) default 'Other' not null,
  issue_date date not null,
  received_date date not null,
  due_date date,
  currency char(3) default 'IDR' not null,
  subtotal bigint not null,                          -- before PPN, smallest currency unit
  tax_pct numeric(5,2) default 11 not null,          -- PPN added on top
  wht_pct numeric(5,2) default 0 not null,           -- PPh we withhold from the subtotal and pay to the tax office
  status bill_status default 'received' not null,    -- 'overdue' / 'partly paid' are derived, never stored
  approved_by uuid,
  approved_at timestamp with time zone,
  pay_to jsonb,                                      -- { bank, account, holder }
  schedule_key varchar(80),                          -- `${scheduleId}:${yyyy-mm-dd}` when made from a payable schedule
  notes text default '' not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint bills_amounts_ok check (subtotal >= 0 and tax_pct between 0 and 100 and wht_pct between 0 and 100),
  constraint bills_due_after_issue check (due_date is null or due_date >= issue_date)
);

create table if not exists bill_payments (
  id uuid primary key default gen_random_uuid() not null,
  bill_id uuid not null,
  paid_on date not null,
  amount bigint not null,                            -- what we transferred
  note text default '' not null,
  created_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint bill_payments_positive check (amount > 0)
);

do $$ begin
  alter table bills add constraint bills_project_id_projects_id_fk foreign key (project_id) references public.projects(id) on delete set null;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table bills add constraint bills_approved_by_users_id_fk foreign key (approved_by) references public.users(id) on delete set null;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table bills add constraint bills_created_by_users_id_fk foreign key (created_by) references public.users(id) on delete set null;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table bill_payments add constraint bill_payments_bill_id_bills_id_fk foreign key (bill_id) references public.bills(id) on delete cascade;
exception when duplicate_object then null; end $$;

create index if not exists bills_project_idx on bills (project_id);
create index if not exists bills_status_due_idx on bills (status, due_date);
create index if not exists bill_payments_bill_idx on bill_payments (bill_id);
-- The same vendor invoice must not be entered twice (void ones excluded; empty numbers allowed).
create unique index if not exists bills_vendor_number_uq on bills (lower(regexp_replace(trim(vendor), '\s+', ' ', 'g')), lower(trim(number)))
  where status <> 'void' and trim(number) <> '';
-- One live bill per payable schedule occurrence.
create unique index if not exists bills_schedule_key_uq on bills (schedule_key) where schedule_key is not null and status <> 'void';

-- Attachments (vendor PDF, faktur pajak, transfer proof) go in file_refs with owner_type 'bill'.
do $$ begin
  alter type file_owner add value if not exists 'bill';
exception when others then null; end $$;

alter table bills enable row level security;
alter table bill_payments enable row level security;
grant select, insert, update, delete on bills, bill_payments to hireflow_api;

-- No new permission: the API should use 'pm.invoice' to read and write, like outgoing invoices.

-- Checks (select one line, Run):
--   select count(*) from bills;
--   select enum_range(null::bill_status);
