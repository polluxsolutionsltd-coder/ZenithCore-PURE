-- FMIS 1: general ledger and chart of accounts.
-- Every posting in ZenithCore already lands in ledger_entries under an account key
-- (EXP:2221, BANK:SY-CBS-TSA-0001, REV:1401, GOV:DAM:1401 ...). This adds:
--   * a chart of accounts over those keys (class, names, normal side), with rules
--     that classify keys the chart does not list yet, so nothing is ever unclassified;
--   * a value date on every entry, accounting periods that close, and journal
--     vouchers (manual entries) prepared by an accountant and approved by Treasury HQ.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT'));

ALTER TABLE ledger_entries ADD COLUMN value_date DATE;
UPDATE ledger_entries SET value_date = (posted_at AT TIME ZONE 'UTC')::date;
ALTER TABLE ledger_entries ALTER COLUMN value_date SET NOT NULL;
ALTER TABLE ledger_entries ALTER COLUMN value_date SET DEFAULT (now() AT TIME ZONE 'UTC')::date;
CREATE INDEX ledger_account_date_idx ON ledger_entries (account, value_date);

CREATE TABLE gl_accounts (
  code            TEXT PRIMARY KEY,                 -- the posting key, e.g. EXP:2221 or ADV:STAFF
  class           TEXT NOT NULL CHECK (class IN ('ASSET','LIABILITY','NET_ASSETS','REVENUE','EXPENSE')),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  manual          BOOLEAN NOT NULL DEFAULT TRUE,     -- journal vouchers may post to it
  active          BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE gl_periods (
  period          TEXT PRIMARY KEY CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  status          TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('CLOSED')),
  closed_by       INT NOT NULL REFERENCES users(id),
  closed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  debits          NUMERIC(20,2) NOT NULL,
  credits         NUMERIC(20,2) NOT NULL,
  signature       TEXT NOT NULL,
  signed_payload  TEXT NOT NULL
);

CREATE SEQUENCE jv_ref_seq;
CREATE TABLE journal_vouchers (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  value_date      DATE NOT NULL,
  description     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','POSTED','REJECTED')),
  reverses        INT REFERENCES journal_vouchers(id),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT
);

CREATE TABLE journal_voucher_lines (
  id              SERIAL PRIMARY KEY,
  voucher_id      INT NOT NULL REFERENCES journal_vouchers(id) ON DELETE CASCADE,
  account         TEXT NOT NULL REFERENCES gl_accounts(code),
  debit           NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit          NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  memo            TEXT,
  CHECK ((debit > 0) <> (credit > 0))
);
