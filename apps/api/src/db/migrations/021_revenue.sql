-- FMIS revenue management (FP 3).
--  * Reference data: revenue codes (tax / non-tax, central / local / shared, sharing automatic or
--    manual), governorates entitled to shares, tax offices, collectors of public monies,
--    revenue-collecting banks, the revenue control accounts, taxpayers with their TIN.
--  * Revenue plans: annual and monthly, central and per governorate, revised with history.
--  * Collections from every source, one way of posting:
--      - official receipts issued in the system (existing),
--      - electronic payment orders from the banks (file or payment system): posted to Cash
--        Control / Shared Revenue – Receipts ("posted and awaiting sharing"), wrong recipient
--        account to Incorrect Receipts, unknown code to Unclassified receipts for referral,
--      - collector statements for cash collected by collectors,
--      - foreign-currency receipts advised by the Central Bank (converted at the day's rate),
--    then the daily sharing run splits Shared Revenue – Receipts between central revenue and
--    each governorate at the dated REVENUE_SHARING rates (codes shared manually wait).
--  * Refunds (four eyes), reclassification between codes and transfers between tax offices,
--    every one posted and listed.

ALTER TABLE revenue_codes ADD COLUMN kind TEXT NOT NULL DEFAULT 'TAX' CHECK (kind IN ('TAX','NON_TAX'));
ALTER TABLE revenue_codes ADD COLUMN budget TEXT NOT NULL DEFAULT 'SHARED' CHECK (budget IN ('CENTRAL','LOCAL','SHARED'));
ALTER TABLE revenue_codes ADD COLUMN sharing TEXT NOT NULL DEFAULT 'AUTO' CHECK (sharing IN ('AUTO','MANUAL'));
ALTER TABLE revenue_codes ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE revenue_codes ADD COLUMN unclassified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE governorates (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  entitled        BOOLEAN NOT NULL DEFAULT TRUE,     -- receives revenue shares
  treasury_iban   TEXT                                -- account the governorate's share is paid to
);

CREATE TABLE tax_offices (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]{3,20}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  active          BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE revenue_collectors (
  collector_no    TEXT PRIMARY KEY CHECK (collector_no ~ '^[A-Z0-9-]{3,20}$'),
  name            TEXT NOT NULL,
  national_id     TEXT NOT NULL,
  office_id       TEXT NOT NULL REFERENCES orgs(id),
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  appointed_on    DATE NOT NULL,
  ended_on        DATE,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE revenue_banks (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9]{2,12}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  address         TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- the revenue control accounts and the ledger account each one is kept in
CREATE TABLE revenue_control_accounts (
  code            TEXT PRIMARY KEY,
  account         TEXT NOT NULL,          -- ledger account, e.g. DEP:SHARED_RECEIPTS
  sub_account     TEXT,
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL
);

CREATE TABLE taxpayers (
  tin             TEXT PRIMARY KEY CHECK (tin ~ '^[0-9]{10}$'),
  class           TEXT NOT NULL CHECK (class IN ('INDIVIDUAL','SOLE_TRADER','COMPANY','NGO','PUBLIC_BODY')),
  name            TEXT NOT NULL,
  identity_no     TEXT NOT NULL,            -- national ID or commercial registration
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  tax_office      TEXT NOT NULL REFERENCES tax_offices(code),
  registered_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  registered_by   TEXT NOT NULL,
  UNIQUE (class, identity_no)
);
CREATE SEQUENCE tin_seq START 100001;

CREATE TABLE tax_assessments (
  id              SERIAL PRIMARY KEY,
  tin             TEXT NOT NULL REFERENCES taxpayers(tin),
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  period          TEXT NOT NULL,            -- e.g. 2026 or 2026-Q3
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  due_date        DATE NOT NULL,
  reference       TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tin, revenue_code, period)
);

ALTER TABLE receipts ADD COLUMN payer_tin TEXT REFERENCES taxpayers(tin);

-- revenue plans: one row per code, year, governorate (NULL = central) and version
CREATE TABLE revenue_plans (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  governorate     TEXT REFERENCES governorates(code),
  version         INT NOT NULL,
  current         BOOLEAN NOT NULL DEFAULT TRUE,
  annual          NUMERIC(20,2) NOT NULL CHECK (annual >= 0),
  months          NUMERIC(20,2)[] NOT NULL CHECK (array_length(months, 1) = 12),
  reason          TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX revenue_plans_current_idx ON revenue_plans (year, revenue_code, COALESCE(governorate, '-')) WHERE current;

-- electronic payment orders from the banks
CREATE SEQUENCE revenue_file_seq;
CREATE TABLE revenue_po_files (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  bank_code       TEXT NOT NULL REFERENCES revenue_banks(code),
  source          TEXT NOT NULL CHECK (source IN ('PAYMENT_SYSTEM','DIRECT')),
  file_date       DATE NOT NULL,
  file_name       TEXT,
  sha256          TEXT NOT NULL UNIQUE,      -- the same file is never imported twice
  records         INT NOT NULL,
  total           NUMERIC(20,2) NOT NULL,
  status          TEXT NOT NULL DEFAULT 'IMPORTED' CHECK (status IN ('IMPORTED','POSTED','SHARED')),
  imported_by     TEXT NOT NULL,
  imported_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_by       TEXT,
  posted_at       TIMESTAMPTZ,
  correlation_id  TEXT
);
CREATE TABLE revenue_payment_orders (
  id              SERIAL PRIMARY KEY,
  file_id         INT NOT NULL REFERENCES revenue_po_files(id),
  po_number       TEXT NOT NULL,
  bank_ref        TEXT NOT NULL,
  value_date      DATE NOT NULL,
  payer_name      TEXT NOT NULL,
  payer_tin       TEXT,
  payer_bank      TEXT NOT NULL,
  payer_account   TEXT NOT NULL,
  recipient_bank  TEXT NOT NULL,
  recipient_account TEXT NOT NULL,
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  given_code      TEXT NOT NULL,              -- the code as sent by the bank
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  tax_office      TEXT REFERENCES tax_offices(code),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  bank_code       TEXT NOT NULL REFERENCES revenue_banks(code),
  status          TEXT NOT NULL CHECK (status IN ('VALID','UNCLASSIFIED','INCORRECT_RECIPIENT')),
  UNIQUE (bank_code, po_number)               -- a payment order is never counted twice
);
CREATE INDEX revenue_payment_orders_file_idx ON revenue_payment_orders (file_id);

-- cash collected by collectors of public monies
CREATE SEQUENCE collector_statement_seq;
CREATE TABLE collector_statements (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  collector_no    TEXT NOT NULL REFERENCES revenue_collectors(collector_no),
  statement_no    TEXT NOT NULL,
  statement_date  DATE NOT NULL,
  total           NUMERIC(20,2) NOT NULL,
  banked_amount   NUMERIC(20,2),               -- confirmed against the bank deposit slip
  bank_slip       TEXT,
  status          TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED')),
  entered_by      TEXT NOT NULL,
  entered_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (collector_no, statement_no)
);
CREATE TABLE collector_statement_lines (
  statement_id    INT NOT NULL REFERENCES collector_statements(id),
  line_no         INT NOT NULL,
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  collected_on    DATE NOT NULL,
  payer_name      TEXT NOT NULL,
  payer_tin       TEXT,
  receipt_no      TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  method          TEXT NOT NULL DEFAULT 'CASH' CHECK (method IN ('CASH','CHEQUE')),
  PRIMARY KEY (statement_id, line_no)
);

-- foreign-currency revenues converted and advised by the Central Bank
CREATE TABLE revenue_fx_advices (
  id              SERIAL PRIMARY KEY,
  advice_ref      TEXT NOT NULL UNIQUE,
  value_date      DATE NOT NULL,
  currency        TEXT NOT NULL,
  foreign_amount  NUMERIC(20,2) NOT NULL CHECK (foreign_amount > 0),
  rate            NUMERIC(20,6) NOT NULL CHECK (rate > 0),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  payer_name      TEXT NOT NULL,
  recorded_by     TEXT NOT NULL,
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- refunds of revenue (requested, then approved by someone else, which posts them)
CREATE SEQUENCE revenue_refund_seq;
CREATE TABLE revenue_refunds (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  payer_name      TEXT NOT NULL,
  payer_tin       TEXT REFERENCES taxpayers(tin),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  original_ref    TEXT NOT NULL,                -- the receipt or payment order refunded
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','APPROVED','REJECTED')),
  requested_by    TEXT NOT NULL,
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT
);

/*
 * Every collection, refund and correction in one place, with its share: the base of every
 * revenue report. Collections wait for the sharing run (PENDING); manual codes wait for a
 * manual split (MANUAL); payment orders to a wrong account are never revenue (INCORRECT).
 */
CREATE SEQUENCE revenue_sharing_run_seq;
CREATE TABLE revenue_entries (
  id              BIGSERIAL PRIMARY KEY,
  source          TEXT NOT NULL CHECK (source IN ('RECEIPT','PAYMENT_ORDER','COLLECTOR','FX_ADVICE','REFUND','RECLASSIFICATION','OFFICE_TRANSFER')),
  source_ref      TEXT NOT NULL,
  value_date      DATE NOT NULL,
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  governorate     TEXT REFERENCES governorates(code),
  tax_office      TEXT REFERENCES tax_offices(code),
  bank_code       TEXT REFERENCES revenue_banks(code),
  collector_no    TEXT REFERENCES revenue_collectors(collector_no),
  payer_tin       TEXT,
  amount          NUMERIC(20,2) NOT NULL,       -- negative for refunds and the "from" side of a correction
  central         NUMERIC(20,2),
  local           NUMERIC(20,2),
  share_status    TEXT NOT NULL CHECK (share_status IN ('PENDING','MANUAL','SHARED','INCORRECT','NONE')),
  sharing_run     TEXT,
  shared_at       TIMESTAMPTZ,
  note            TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX revenue_entries_date_idx ON revenue_entries (value_date, revenue_code);
CREATE INDEX revenue_entries_pending_idx ON revenue_entries (share_status) WHERE share_status IN ('PENDING','MANUAL');
CREATE INDEX revenue_entries_source_idx ON revenue_entries (source, source_ref);

-- receipts already issued join the book as shared at issue
INSERT INTO revenue_entries (source, source_ref, value_date, revenue_code, governorate, payer_tin, amount, central, local, share_status, shared_at, created_by)
SELECT 'RECEIPT', r.ref, r.issued_at::date, r.revenue_code, NULL, NULL, r.amount, COALESCE(r.central_amount, r.amount), COALESCE(r.governorate_amount, 0), 'SHARED', r.issued_at, 'migration'
  FROM receipts r WHERE r.status = 'ISSUED';
