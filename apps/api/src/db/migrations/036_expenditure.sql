-- Expenditure and accounts payable, stage 5 of the remaining build (FP 4).

-- FP 4.1.1: the Item Master – commonly procured items coded on UNSPSC, with indicative prices used to
-- cost budget requests and compared with the prices actually paid.
CREATE TABLE item_master (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[0-9]{8}$'),   -- UNSPSC commodity code
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  unit            TEXT NOT NULL,
  economic        TEXT CHECK (economic ~ '^[0-9]{4}$'),            -- usual economic code
  indicative_price NUMERIC(20,2) NOT NULL CHECK (indicative_price >= 0),
  currency        TEXT NOT NULL DEFAULT 'SYP',
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  price_set_by    INT REFERENCES users(id),
  price_set_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE item_price_history (
  id              SERIAL PRIMARY KEY,
  code            TEXT NOT NULL REFERENCES item_master(code),
  price           NUMERIC(20,2) NOT NULL,
  set_by          INT REFERENCES users(id),
  set_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason          TEXT
);
-- a budget request line costed from the Item Master (kept by the line's key: lines are saved as a set)
CREATE TABLE budget_costings (
  submission_id   INT NOT NULL REFERENCES budget_submissions(id) ON DELETE CASCADE,
  spending_unit_id TEXT NOT NULL,
  economic        TEXT NOT NULL,
  fund            TEXT NOT NULL,
  item_code       TEXT NOT NULL REFERENCES item_master(code),
  quantity        NUMERIC(20,3) NOT NULL CHECK (quantity > 0),
  unit_price      NUMERIC(20,2) NOT NULL,
  amount          NUMERIC(20,2) NOT NULL,
  PRIMARY KEY (submission_id, spending_unit_id, economic, fund, item_code)
);

-- vendor details the enquiry searches on (FP 4.3.6)
ALTER TABLE suppliers ADD COLUMN short_name TEXT;
ALTER TABLE suppliers ADD COLUMN registration_no TEXT;
ALTER TABLE suppliers ADD COLUMN address TEXT;
ALTER TABLE suppliers ADD COLUMN mobile TEXT;

-- FP 4.2.1: the supplier portal – a supplier's own users see and lodge their claims
ALTER TABLE users ADD COLUMN supplier_id INT REFERENCES suppliers(id);
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER','STORES_OFFICER','PENSION_OFFICER','DEBT_OFFICER','EMPLOYEE',
   'DEV_PARTNER','TOP_MANAGEMENT','SUPER_USER','SUPPLIER'));
ALTER TABLE users ADD CONSTRAINT users_supplier_check CHECK (role <> 'SUPPLIER' OR supplier_id IS NOT NULL);

-- FP 4.2.1: invoices (claims) registered against a purchase order or a general expense requisition
CREATE SEQUENCE invoice_seq;
CREATE TABLE invoices (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  year            INT NOT NULL,
  supplier_id     INT NOT NULL REFERENCES suppliers(id),
  invoice_no      TEXT NOT NULL,
  invoice_date    DATE NOT NULL,
  due_date        DATE NOT NULL,
  payment_method  TEXT NOT NULL CHECK (payment_method IN ('EFT','CHEQUE','CASH')),
  commitment_id   INT NOT NULL REFERENCES commitments(id),
  purchase_order_id INT REFERENCES purchase_orders(id),
  requisition_id  INT REFERENCES requisitions(id),
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  advance_offset  NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (advance_offset >= 0),
  net             NUMERIC(20,2) NOT NULL CHECK (net >= 0),
  lines           JSONB NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL CHECK (status IN ('LODGED','REGISTERED','REJECTED','CANCELLED')),
  via_portal      BOOLEAN NOT NULL DEFAULT FALSE,
  document_id     INT REFERENCES documents(id),
  lodged_by       INT REFERENCES users(id),
  lodged_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  registered_by   INT REFERENCES users(id),
  registered_at   TIMESTAMPTZ,
  reject_reason   TEXT,
  UNIQUE (supplier_id, invoice_no)
);
CREATE INDEX invoices_commitment_idx ON invoices (commitment_id, status);
ALTER TABLE commitments ADD COLUMN claim_registered_at TIMESTAMPTZ;   -- status "Claim registered"
ALTER TABLE commitments ADD COLUMN paid_at_close NUMERIC(20,2);       -- what had been paid when a contract was cancelled
ALTER TABLE commitments ADD COLUMN funding_basis TEXT NOT NULL DEFAULT 'RELEASED' CHECK (funding_basis IN ('RELEASED','ALLOTMENT'));
ALTER TABLE documents ADD COLUMN invoice_id INT REFERENCES invoices(id);
ALTER TABLE documents ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'EFT' CHECK (payment_method IN ('EFT','CHEQUE','CASH'));

-- FP 4.2.1: increasing a purchase order's commitment for a difference in quantity or price, approved
CREATE TABLE commitment_increases (
  id              SERIAL PRIMARY KEY,
  commitment_id   INT NOT NULL REFERENCES commitments(id),
  invoice_no      TEXT,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  proposed_by     INT NOT NULL REFERENCES users(id),
  proposed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT
);

-- FP 4.3.7, 4.3.10, 4.3.11: contract funding types, cancellation, re-registration in a new year
ALTER TABLE contracts DROP CONSTRAINT contracts_status_check;
ALTER TABLE contracts ADD CONSTRAINT contracts_status_check CHECK (status IN ('ACTIVE','COMPLETED','CLOSED','TERMINATED','CANCELLED','CARRIED_FORWARD'));
ALTER TABLE contracts ADD COLUMN funding_type TEXT NOT NULL DEFAULT 'CURRENT' CHECK (funding_type IN ('CURRENT','YEARLY','LONG_TERM'));
ALTER TABLE contracts ADD COLUMN total_value NUMERIC(20,2);           -- all years; the original amount is this registration's
ALTER TABLE contracts ADD COLUMN carried_from_id INT REFERENCES contracts(id);
ALTER TABLE contracts ADD COLUMN paid_before NUMERIC(20,2) NOT NULL DEFAULT 0; -- paid under earlier registrations
CREATE TABLE contract_years (
  contract_id     INT NOT NULL REFERENCES contracts(id),
  year            INT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (contract_id, year)
);

-- FP 4.5.x: payment orders – method, cancellation, cheques, cash
ALTER TABLE payment_orders ADD COLUMN method TEXT NOT NULL DEFAULT 'EFT' CHECK (method IN ('EFT','CHEQUE','CASH'));
ALTER TABLE payment_orders ADD COLUMN cancelled_at TIMESTAMPTZ;
ALTER TABLE payment_orders ADD COLUMN cancelled_by INT REFERENCES users(id);
ALTER TABLE payment_orders ADD COLUMN cancel_code TEXT CHECK (cancel_code IN ('MISTAKE','ACCOUNT_FROZEN','INVALID_DATA','ADMINISTRATIVE','AUTH_REVERSED'));
ALTER TABLE payment_orders ADD COLUMN cancel_reason TEXT;
ALTER TABLE payment_orders ADD COLUMN completed_year INT;            -- marked at year end (FP 4.6.2)

-- FP 4.5.9: cheque numbers, per bank account and year, from a starting number set by the user
CREATE TABLE cheque_registers (
  id              SERIAL PRIMARY KEY,
  bank_account    TEXT NOT NULL,
  year            INT NOT NULL,
  first_no        BIGINT NOT NULL CHECK (first_no > 0),
  next_no         BIGINT NOT NULL,
  bank_code       TEXT NOT NULL,
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (bank_account, year)
);
CREATE SEQUENCE cheque_batch_seq;
CREATE TABLE cheque_batches (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  register_id     INT NOT NULL REFERENCES cheque_registers(id),
  printer         TEXT NOT NULL,
  printed_by      INT NOT NULL REFERENCES users(id),
  printed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE cheques (
  id              SERIAL PRIMARY KEY,
  register_id     INT REFERENCES cheque_registers(id),
  bank_account    TEXT NOT NULL,
  cheque_no       BIGINT NOT NULL,
  batch_id        INT REFERENCES cheque_batches(id),
  manual          BOOLEAN NOT NULL DEFAULT FALSE,
  payment_order_id INT NOT NULL REFERENCES payment_orders(id),
  payee           TEXT NOT NULL,
  payee_address   TEXT,
  amount          NUMERIC(20,2) NOT NULL,
  currency        TEXT NOT NULL,
  bank_code       TEXT NOT NULL,
  unit_id         TEXT NOT NULL REFERENCES orgs(id),
  status          TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','CLEARED','VOID')),
  issued_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  cleared_on      DATE,
  void_reason     TEXT,
  UNIQUE (bank_account, cheque_no)
);

-- FP 4.5.15: cash disbursement authorisations to banks (remote spending units)
CREATE TABLE bank_branches (
  code            TEXT PRIMARY KEY,
  bank_name       TEXT NOT NULL,
  address         TEXT NOT NULL,
  governorate     TEXT,
  link_reliable   BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE SEQUENCE cash_advice_seq;
CREATE TABLE cash_advices (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  payment_order_id INT NOT NULL UNIQUE REFERENCES payment_orders(id),
  branch_code     TEXT NOT NULL REFERENCES bank_branches(code),
  advice_date     DATE NOT NULL,
  release_date    DATE NOT NULL,
  collector_name  TEXT NOT NULL,
  collector_id_no TEXT NOT NULL,
  employee_no     TEXT REFERENCES payroll_employees(employee_no),
  amount          NUMERIC(20,2) NOT NULL,
  currency        TEXT NOT NULL,
  purpose         TEXT NOT NULL,
  agency_id       TEXT NOT NULL REFERENCES orgs(id),
  status          TEXT NOT NULL DEFAULT 'PREPARED' CHECK (status IN ('PREPARED','TRANSMITTED','PRINTED','CANCELLED')),
  channel         TEXT CHECK (channel IN ('ELECTRONIC','COURIER')),
  prepared_by     INT NOT NULL REFERENCES users(id),
  prepared_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_by         INT REFERENCES users(id),
  sent_at         TIMESTAMPTZ
);

-- FP 4.5.16: freezes of payments, by vendor, invoice, unit, classification, amount, or all
CREATE TABLE payment_freezes (
  id              SERIAL PRIMARY KEY,
  supplier_id     INT REFERENCES suppliers(id),
  invoice_no      TEXT,
  spending_unit_id TEXT REFERENCES orgs(id),
  economic        TEXT,
  min_amount      NUMERIC(20,2),
  all_claims      BOOLEAN NOT NULL DEFAULT FALSE,
  reason          TEXT NOT NULL,
  frozen_by       INT NOT NULL REFERENCES users(id),
  frozen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  lifted_by       INT REFERENCES users(id),
  lifted_at       TIMESTAMPTZ,
  lift_reason     TEXT
);

-- FP 4.6.2: year end – invoices moved off line keep a summary; balances carried to the new year
CREATE TABLE invoices_archive (
  id              INT PRIMARY KEY,
  year            INT NOT NULL,
  record          JSONB NOT NULL,
  archived_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_by     INT NOT NULL REFERENCES users(id)
);
CREATE TABLE expenditure_year_summary (
  year            INT NOT NULL,
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  supplier_id     INT NOT NULL REFERENCES suppliers(id),
  invoices        INT NOT NULL,
  invoiced        NUMERIC(20,2) NOT NULL,
  paid            NUMERIC(20,2) NOT NULL,
  PRIMARY KEY (year, spending_unit_id, supplier_id)
);
CREATE TABLE year_end_runs (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('MARK','PURGE','CARRY')),
  result          JSONB NOT NULL,
  run_by          INT NOT NULL REFERENCES users(id),
  run_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (year, kind)
);
CREATE TABLE year_opening_balances (
  year            INT NOT NULL,
  account         TEXT NOT NULL,
  balance         NUMERIC(20,2) NOT NULL,
  PRIMARY KEY (year, account)
);

-- the supplier portal's users form their own group
INSERT INTO user_groups (code, name_en, name_ar, name_fr, roles, read_only, sort) VALUES
 ('SUPPLIERS', 'Suppliers (claims portal)', 'الموردون (بوابة المطالبات)', 'Fournisseurs (portail des réclamations)', '{SUPPLIER}', false, 13);
