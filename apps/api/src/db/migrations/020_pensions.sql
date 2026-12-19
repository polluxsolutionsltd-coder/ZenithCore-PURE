-- GRP 8: civil service pensions.
--  * A pension case moves a retiring (or disabled) employee, or the survivor of a deceased
--    pensioner, to pension status. HR prepares it, a pension officer verifies it (never the
--    preparer) and Treasury HQ authorises payment: three levels. The employee's exit must
--    already be approved. The calculation (service, reference salary, rates of the dated
--    PENSION rule) is kept with the case.
--  * A provisional pension can be paid while the file is completed; finalising it sets the
--    final amount and pays the difference for the months already paid as arrears.
--  * Pensioners are paid by a monthly pension run: funds checked on the pensions budget line,
--    proof of life required at the interval of the PENSION rule, overpayments recovered by
--    deduction, lump sums (gratuity, arrears) paid in the month they are scheduled. Approval
--    posts to the ledger and prepares transfers per bank/wallet and cash for paymasters.
--  * A pensioner's death stops the pension from the following month; anything paid for later
--    months becomes an overpayment to recover, and a survivor case can follow.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER','STORES_OFFICER','PENSION_OFFICER'));

ALTER TABLE payroll_employees ADD COLUMN birth_date DATE;
ALTER TABLE payroll_employees ADD COLUMN exit_kind TEXT CHECK (exit_kind IN ('RETIREMENT','RESIGNATION','DEATH','DISABILITY','END_OF_CONTRACT','DISMISSAL','OTHER'));

CREATE SEQUENCE pension_case_seq;
CREATE TABLE pension_cases (
  id                SERIAL PRIMARY KEY,
  ref               TEXT NOT NULL UNIQUE,
  kind              TEXT NOT NULL CHECK (kind IN ('RETIREMENT','DISABILITY','SURVIVOR')),
  employee_no       TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  deceased_pensioner_id INT,                       -- SURVIVOR: the pensioner who died
  beneficiary_name  TEXT NOT NULL,
  beneficiary_national_id TEXT NOT NULL,
  relationship      TEXT,                          -- SURVIVOR: spouse, child…
  effective_date    DATE NOT NULL,                 -- first day the pension is due
  provisional       BOOLEAN NOT NULL DEFAULT FALSE,
  service_years     NUMERIC(6,2) NOT NULL,
  prior_service_years NUMERIC(6,2) NOT NULL DEFAULT 0,
  reference_salary  NUMERIC(20,2) NOT NULL,
  monthly_amount    NUMERIC(20,2) NOT NULL CHECK (monthly_amount >= 0),
  lump_sum          NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (lump_sum >= 0),
  calculation       JSONB NOT NULL,                -- inputs, rule and steps, shown to everyone who decides
  pay_method        TEXT NOT NULL CHECK (pay_method IN ('BANK','WALLET','CASH')),
  pay_channel       TEXT REFERENCES payroll_channels(code),
  account_no        TEXT,
  disbursement_centre TEXT,
  status            TEXT NOT NULL DEFAULT 'PREPARED' CHECK (status IN ('PREPARED','VERIFIED','APPROVED','REJECTED')),
  prepared_by       TEXT NOT NULL,
  prepared_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  verified_by       TEXT,
  verified_at       TIMESTAMPTZ,
  approved_by       TEXT,
  approved_at       TIMESTAMPTZ,
  rejected_by       TEXT,
  rejection_reason  TEXT
);

CREATE SEQUENCE pensioner_seq;
CREATE TABLE pensioners (
  id                SERIAL PRIMARY KEY,
  pension_no        TEXT NOT NULL UNIQUE,
  case_id           INT NOT NULL REFERENCES pension_cases(id),
  kind              TEXT NOT NULL,
  employee_no       TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  name              TEXT NOT NULL,
  national_id       TEXT NOT NULL,
  start_period      TEXT NOT NULL CHECK (start_period ~ '^[0-9]{4}-[0-9]{2}$'),
  end_period        TEXT CHECK (end_period ~ '^[0-9]{4}-[0-9]{2}$'),
  provisional       BOOLEAN NOT NULL DEFAULT FALSE,
  status            TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','DECEASED','ENDED')),
  status_reason     TEXT,
  death_date        DATE,
  life_certified_on DATE,                          -- last paper life certificate (survivors, or where biometrics cannot be used)
  pay_method        TEXT NOT NULL CHECK (pay_method IN ('BANK','WALLET','CASH')),
  pay_channel       TEXT REFERENCES payroll_channels(code),
  account_no        TEXT,
  disbursement_centre TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE pension_cases ADD CONSTRAINT pension_cases_deceased_fk FOREIGN KEY (deceased_pensioner_id) REFERENCES pensioners(id);

-- the monthly amount over time: first award, finalisation of a provisional pension, indexation
CREATE TABLE pension_amounts (
  pensioner_id      INT NOT NULL REFERENCES pensioners(id),
  from_period       TEXT NOT NULL CHECK (from_period ~ '^[0-9]{4}-[0-9]{2}$'),
  amount            NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  reason            TEXT NOT NULL,
  created_by        TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (pensioner_id, from_period)
);

CREATE SEQUENCE pension_lump_seq;
CREATE TABLE pension_lump_sums (
  id                SERIAL PRIMARY KEY,
  ref               TEXT NOT NULL UNIQUE,
  pensioner_id      INT NOT NULL REFERENCES pensioners(id),
  kind              TEXT NOT NULL CHECK (kind IN ('GRATUITY','ARREARS','DEATH_GRANT')),
  amount            NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  period            TEXT NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),   -- paid with that month's run
  note              TEXT,
  run_id            INT,                                                  -- the approved run that paid it
  created_by        TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE SEQUENCE pension_overpayment_seq;
CREATE TABLE pension_overpayments (
  id                SERIAL PRIMARY KEY,
  ref               TEXT NOT NULL UNIQUE,
  pensioner_id      INT NOT NULL REFERENCES pensioners(id),
  reason            TEXT NOT NULL CHECK (reason IN ('PAID_AFTER_DEATH','CALCULATION_ERROR','OTHER')),
  amount            NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  monthly_recovery  NUMERIC(20,2) CHECK (monthly_recovery > 0),           -- by deduction from the pension, if still paid
  note              TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RECOVERED','WRITTEN_OFF')),
  created_by        TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by         TEXT,
  closed_at         TIMESTAMPTZ
);
CREATE TABLE pension_recoveries (
  id                SERIAL PRIMARY KEY,
  overpayment_id    INT NOT NULL REFERENCES pension_overpayments(id),
  source            TEXT NOT NULL CHECK (source IN ('DEDUCTION','REFUND')),
  amount            NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  run_id            INT,
  reference         TEXT,
  recorded_by       TEXT NOT NULL,
  recorded_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pension_runs (
  id                SERIAL PRIMARY KEY,
  period            TEXT NOT NULL UNIQUE CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  status            TEXT NOT NULL CHECK (status IN ('CALCULATED','APPROVED')),
  pensioners        INT NOT NULL,
  excluded          INT NOT NULL,
  total_pension     NUMERIC(20,2) NOT NULL,
  total_lump_sums   NUMERIC(20,2) NOT NULL,
  total_recovered   NUMERIC(20,2) NOT NULL,
  total_net         NUMERIC(20,2) NOT NULL,
  budget_line_id    TEXT,
  funds_check       JSONB,
  journal           TEXT,
  created_by        TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by       TEXT,
  approved_at       TIMESTAMPTZ
);
CREATE TABLE pension_run_lines (
  run_id            INT NOT NULL REFERENCES pension_runs(id) ON DELETE CASCADE,
  pensioner_id      INT NOT NULL REFERENCES pensioners(id),
  pension           NUMERIC(20,2) NOT NULL,
  lump_sums         NUMERIC(20,2) NOT NULL,
  recovery          NUMERIC(20,2) NOT NULL,
  net               NUMERIC(20,2) NOT NULL,
  included          BOOLEAN NOT NULL,
  exclusion         TEXT,
  PRIMARY KEY (run_id, pensioner_id)
);

CREATE SEQUENCE pension_transfer_seq;
CREATE TABLE pension_transfers (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  run_id          INT NOT NULL REFERENCES pension_runs(id),
  kind            TEXT NOT NULL CHECK (kind IN ('NET_PAY','CASH')),
  channel         TEXT,
  beneficiary_name TEXT NOT NULL,
  beneficiary_iban TEXT,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  employees       INT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'READY' CHECK (status IN ('READY','SENDING','SETTLED','REJECTED','SEND_FAILED','PAID_IN_CASH')),
  end_to_end_id   TEXT,
  cbs_reason      TEXT,
  sent_at         TIMESTAMPTZ,
  settled_at      TIMESTAMPTZ,
  UNIQUE (run_id, kind, channel)
);

-- approved pension runs reserve the pensions line like commitments do
CREATE OR REPLACE FUNCTION line_reserved(line TEXT, exclude_doc INT DEFAULT -1) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(d.amount) FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                    WHERE d.budget_line_id = line AND d.id <> exclude_doc
                      AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                      AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE'))), 0)
       + COALESCE((SELECT SUM(k.amount) FROM commitments k WHERE k.budget_line_id = line AND k.status IN ('PENDING_VISA','ACTIVE')), 0)
       + COALESCE((SELECT SUM(i.amount) FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no
                    WHERE i.budget_line_id = line AND r.status = 'APPROVED' AND l.included AND i.kind IN ('EARNING','EMPLOYER')), 0)
       + COALESCE((SELECT SUM(l.pension + l.lump_sums) FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id
                    WHERE r.budget_line_id = line AND r.status = 'APPROVED' AND l.included), 0)
$$;

-- bank reconciliation also matches salary and pension transfers (by end-to-end ID and amount)
ALTER TABLE bank_statement_lines ADD COLUMN matched_transfer_ref TEXT;
