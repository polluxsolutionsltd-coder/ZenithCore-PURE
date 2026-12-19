-- GRP 6: payroll engine.
--  * Pay elements: earnings (allowances, bonuses), deductions (social insurance, union dues,
--    loan recovery, court orders...) and employer contributions. Each has a calculation method
--    and dated rates: a new rate applies to payroll periods from its date, earlier periods keep
--    theirs. An element either applies to every employee or only to those it is assigned to.
--  * Employee assignments (from/to period, own amount or rate, a total for loan recovery) and
--    one-off variations for a period, approved by someone other than the person who entered them.
--  * Payroll calendar: cut-off and pay date per period; a closed period takes no more runs.
--  * Each employee is charged to a spending unit; the run charges every element to the budget
--    line of that unit and the element's economic code for the year, checks funds line by line
--    and leaves out the staff of a line that cannot pay them (rejection report).
--  * Approval posts the run to the ledger and prepares the transfers: net pay per bank or
--    wallet (with the list of credits for the bank), deductions to their payees, income tax to
--    revenue. Treasury sends each transfer to the Central Bank of Syria.

CREATE TABLE pay_elements (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  kind            TEXT NOT NULL CHECK (kind IN ('EARNING','DEDUCTION','EMPLOYER')),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  method          TEXT NOT NULL CHECK (method IN ('FIXED','PCT_BASIC','PCT_GROSS','PCT_PENSIONABLE','PER_EMPLOYEE')),
  applies_to_all  BOOLEAN NOT NULL DEFAULT FALSE,
  taxable         BOOLEAN NOT NULL DEFAULT TRUE,     -- earnings: counts towards taxable pay
  pensionable     BOOLEAN NOT NULL DEFAULT FALSE,    -- earnings: counts towards pensionable pay
  pre_tax         BOOLEAN NOT NULL DEFAULT FALSE,    -- deductions: taken off taxable pay
  economic        TEXT,                              -- earnings / employer: economic code charged (NULL = the salaries code)
  payee_name      TEXT,                              -- deductions / employer: who receives the money
  payee_iban      TEXT,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind <> 'EARNING' OR method <> 'PCT_GROSS')
);

CREATE TABLE pay_element_rates (
  element         TEXT NOT NULL REFERENCES pay_elements(code),
  effective_from  DATE NOT NULL,
  amount          NUMERIC(20,2) CHECK (amount >= 0),   -- FIXED
  rate            NUMERIC(9,6) CHECK (rate >= 0 AND rate <= 1), -- PCT_*
  cap             NUMERIC(20,2) CHECK (cap > 0),       -- most a month, if any
  note            TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (element, effective_from)
);

CREATE TABLE employee_pay_elements (
  id              SERIAL PRIMARY KEY,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  element         TEXT NOT NULL REFERENCES pay_elements(code),
  amount          NUMERIC(20,2) CHECK (amount >= 0),
  rate            NUMERIC(9,6) CHECK (rate >= 0 AND rate <= 1),
  from_period     TEXT NOT NULL CHECK (from_period ~ '^[0-9]{4}-[0-9]{2}$'),
  to_period       TEXT CHECK (to_period ~ '^[0-9]{4}-[0-9]{2}$'),
  total_limit     NUMERIC(20,2) CHECK (total_limit > 0),  -- e.g. a salary advance: stops once recovered
  reference       TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_by        TEXT,
  CHECK (to_period IS NULL OR to_period >= from_period)
);
CREATE INDEX employee_pay_elements_emp_idx ON employee_pay_elements (employee_no);

CREATE SEQUENCE payroll_variation_seq;
CREATE TABLE payroll_variations (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  period          TEXT NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  element         TEXT NOT NULL REFERENCES pay_elements(code),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT
);
CREATE INDEX payroll_variations_period_idx ON payroll_variations (period, status);

CREATE TABLE payroll_calendar (
  period          TEXT PRIMARY KEY CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  cutoff_date     DATE NOT NULL,
  pay_date        DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  updated_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (pay_date >= cutoff_date)
);

-- Banks and wallets salaries are paid through, with the account the Treasury credits.
CREATE TABLE payroll_channels (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,19}$'),
  kind            TEXT NOT NULL CHECK (kind IN ('BANK','WALLET')),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  settlement_iban TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE payroll_employees ADD COLUMN spending_unit_id TEXT REFERENCES orgs(id);
ALTER TABLE payroll_employees ADD COLUMN pay_method TEXT NOT NULL DEFAULT 'BANK' CHECK (pay_method IN ('BANK','WALLET','CASH'));
ALTER TABLE payroll_employees ADD COLUMN pay_channel TEXT REFERENCES payroll_channels(code);
ALTER TABLE payroll_employees ADD COLUMN account_no TEXT;          -- IBAN, or wallet number
ALTER TABLE payroll_employees ADD COLUMN disbursement_centre TEXT;  -- CASH: where the paymaster pays

ALTER TABLE payroll_runs ADD COLUMN total_earnings NUMERIC(20,2);
ALTER TABLE payroll_runs ADD COLUMN total_deductions NUMERIC(20,2);
ALTER TABLE payroll_runs ADD COLUMN total_employer NUMERIC(20,2);
ALTER TABLE payroll_runs ADD COLUMN funds_check JSONB;
ALTER TABLE payroll_runs ADD COLUMN journal TEXT;
ALTER TABLE payroll_runs DROP CONSTRAINT payroll_runs_status_check;
ALTER TABLE payroll_runs ADD CONSTRAINT payroll_runs_status_check CHECK (status IN ('CALCULATED','APPROVED'));

ALTER TABLE payroll_run_lines ADD COLUMN basic NUMERIC(20,2);
ALTER TABLE payroll_run_lines ADD COLUMN taxable NUMERIC(20,2);
ALTER TABLE payroll_run_lines ADD COLUMN deductions NUMERIC(20,2);
ALTER TABLE payroll_run_lines ADD COLUMN employer NUMERIC(20,2);
ALTER TABLE payroll_run_lines ADD COLUMN budget_line_id TEXT;

-- What each employee got and gave, element by element (basic salary and income tax included).
CREATE TABLE payroll_run_items (
  run_id          INT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_no     TEXT NOT NULL,
  element         TEXT NOT NULL,     -- BASIC, TAX or a pay element
  kind            TEXT NOT NULL CHECK (kind IN ('EARNING','DEDUCTION','EMPLOYER')),
  amount          NUMERIC(20,2) NOT NULL,
  budget_line_id  TEXT,              -- earnings and employer contributions: the line charged
  variation_id    INT,
  PRIMARY KEY (run_id, employee_no, element, kind)
);

CREATE SEQUENCE payroll_transfer_seq;
CREATE TABLE payroll_transfers (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  run_id          INT NOT NULL REFERENCES payroll_runs(id),
  kind            TEXT NOT NULL CHECK (kind IN ('NET_PAY','DEDUCTION','EMPLOYER','CASH')),
  channel         TEXT,              -- NET_PAY: bank or wallet code; DEDUCTION/EMPLOYER: element
  beneficiary_name TEXT NOT NULL,
  beneficiary_iban TEXT,             -- NULL for cash paid at disbursement centres
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  employees       INT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'READY' CHECK (status IN ('READY','SENDING','SETTLED','REJECTED','SEND_FAILED','PAID_IN_CASH')),
  end_to_end_id   TEXT,
  cbs_reason      TEXT,
  sent_at         TIMESTAMPTZ,
  settled_at      TIMESTAMPTZ,
  UNIQUE (run_id, kind, channel)
);

-- Payroll approved for a line reserves it like a commitment does.
CREATE OR REPLACE FUNCTION line_reserved(line TEXT, exclude_doc INT DEFAULT -1) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(d.amount) FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                    WHERE d.budget_line_id = line AND d.id <> exclude_doc
                      AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                      AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE'))), 0)
       + COALESCE((SELECT SUM(k.amount) FROM commitments k WHERE k.budget_line_id = line AND k.status IN ('PENDING_VISA','ACTIVE')), 0)
       + COALESCE((SELECT SUM(i.amount) FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no
                    WHERE i.budget_line_id = line AND r.status = 'APPROVED' AND l.included AND i.kind IN ('EARNING','EMPLOYER')), 0)
$$;
CREATE INDEX payroll_run_items_line_idx ON payroll_run_items (budget_line_id) WHERE budget_line_id IS NOT NULL;
