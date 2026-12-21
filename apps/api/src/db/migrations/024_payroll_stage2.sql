-- GRP 8 (payroll), stage 2: completing payroll.
--  * Several runs in a month when the calendar allows it, each with its run number, for a whole
--    ministry, some of its spending units or selected employees. A later run of the same month
--    pays only the staff not yet paid that month (new hires, staff left out for lack of funds…).
--  * The data consistency check before each run; when essential data is missing the run stops.
--  * Pay is pro-rated for the days worked when a contract ends, an employee leaves or joins in
--    the month; contract ends before the next pay date are raised in advance.
--  * Reference data: disbursement centres (with their treasury office), leave codes, the
--    manpower ceiling per ministry and year; positions are reclassified or abolished.
--  * Variations entered for a group of employees at once and approved together.
--  * Compensation models (a set of pay elements assigned together), wage-bill simulations
--    that can be saved and compared, and salary increase sessions with a workflow.

-- runs
ALTER TABLE payroll_runs ADD COLUMN run_no INT NOT NULL DEFAULT 1 CHECK (run_no BETWEEN 1 AND 9);
ALTER TABLE payroll_runs ADD COLUMN scope TEXT NOT NULL DEFAULT 'MINISTRY' CHECK (scope IN ('MINISTRY','UNITS','EMPLOYEES'));
ALTER TABLE payroll_runs ADD COLUMN scope_list TEXT[];
ALTER TABLE payroll_runs ADD COLUMN consistency JSONB;
ALTER TABLE payroll_runs DROP CONSTRAINT payroll_runs_period_ministry_id_key;
ALTER TABLE payroll_runs ADD CONSTRAINT payroll_runs_period_ministry_run_key UNIQUE (period, ministry_id, run_no);
ALTER TABLE payroll_calendar ADD COLUMN runs_allowed INT NOT NULL DEFAULT 1 CHECK (runs_allowed BETWEEN 1 AND 9);
ALTER TABLE payroll_run_lines ADD COLUMN days_paid INT;
ALTER TABLE payroll_run_lines ADD COLUMN days_in_period INT;

-- disbursement centres (cash pay), each attached to a treasury office
CREATE TABLE payroll_disbursement_centres (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]{3,20}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  address         TEXT NOT NULL,
  governorate     TEXT REFERENCES governorates(code),
  treasury_office TEXT REFERENCES orgs(id),
  paymaster       TEXT,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- centres recorded so far as free text become coded centres
INSERT INTO payroll_disbursement_centres (code, name_en, name_ar, name_fr, address, created_by)
SELECT 'DC-' || lpad(row_number() OVER (ORDER BY t)::text, 3, '0'), t, t, t, t, 'migration'
  FROM (SELECT DISTINCT disbursement_centre AS t FROM payroll_employees WHERE disbursement_centre IS NOT NULL) x;
UPDATE payroll_employees e SET disbursement_centre = d.code FROM payroll_disbursement_centres d WHERE d.created_by = 'migration' AND d.name_en = e.disbursement_centre;
-- staff paid out of a chargeable services account carry an asterisk on the pay sheet
ALTER TABLE payroll_employees ADD COLUMN chargeable_services BOOLEAN NOT NULL DEFAULT FALSE;

-- leave codes (entitlements stay in the dated LEAVE rule)
CREATE TABLE hr_leave_types (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z_]{2,20}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  paid            BOOLEAN NOT NULL DEFAULT TRUE,
  active          BOOLEAN NOT NULL DEFAULT TRUE
);

-- manpower ceiling: positions a ministry may hold in a year
CREATE TABLE hr_manpower_ceilings (
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  year            INT NOT NULL,
  ceiling         INT NOT NULL CHECK (ceiling >= 0),
  reference       TEXT,
  set_by          TEXT NOT NULL,
  set_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ministry_id, year)
);
ALTER TABLE hr_positions ADD COLUMN abolished_on DATE;
ALTER TABLE hr_positions ADD COLUMN abolished_reason TEXT;

-- variations for a group of employees, approved together
CREATE SEQUENCE payroll_variation_batch_seq;
CREATE TABLE payroll_variation_batches (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  period          TEXT NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  element         TEXT NOT NULL REFERENCES pay_elements(code),
  criteria        JSONB NOT NULL,
  method          TEXT NOT NULL CHECK (method IN ('AMOUNT','PCT_BASIC')),
  value           NUMERIC(20,6) NOT NULL CHECK (value > 0),
  employees       INT NOT NULL,
  total           NUMERIC(20,2) NOT NULL,
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT
);
ALTER TABLE payroll_variations ADD COLUMN batch_id INT REFERENCES payroll_variation_batches(id);

-- alerts raised once (contract ends before the next pay date, …)
CREATE TABLE hr_alerts (
  id              SERIAL PRIMARY KEY,
  kind            TEXT NOT NULL,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  due_date        DATE NOT NULL,
  ministry_id     TEXT,
  raised_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, employee_no, due_date)
);

-- compensation models: pay elements assembled and assigned together
CREATE TABLE pay_models (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_-]{1,29}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  description     TEXT,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE pay_model_elements (
  model           TEXT NOT NULL REFERENCES pay_models(code) ON DELETE CASCADE,
  element         TEXT NOT NULL REFERENCES pay_elements(code),
  amount          NUMERIC(20,2) CHECK (amount >= 0),
  rate            NUMERIC(9,6) CHECK (rate >= 0 AND rate <= 1),
  PRIMARY KEY (model, element)
);
ALTER TABLE employee_pay_elements ADD COLUMN model TEXT REFERENCES pay_models(code);

-- wage-bill simulations, saved for comparison
CREATE SEQUENCE payroll_simulation_seq;
CREATE TABLE payroll_simulations (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  base_period     TEXT NOT NULL,
  scope           JSONB NOT NULL,
  assumptions     JSONB NOT NULL,
  result          JSONB NOT NULL,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- salary increase sessions: prepared by MoF HR, costed against the budget, approved, applied
CREATE SEQUENCE pay_increase_seq;
CREATE TABLE pay_increase_sessions (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  effective_period TEXT NOT NULL CHECK (effective_period ~ '^[0-9]{4}-[0-9]{2}$'),
  simulation_id   INT REFERENCES payroll_simulations(id),
  rule            JSONB NOT NULL,                      -- { pct, categories?, grades?, ministries?, raiseScales }
  employees       INT NOT NULL DEFAULT 0,
  monthly_cost    NUMERIC(20,2) NOT NULL DEFAULT 0,    -- added monthly gross
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','COSTED','APPROVED','APPLIED','REJECTED')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE pay_increase_steps (
  id              SERIAL PRIMARY KEY,
  session_id      INT NOT NULL REFERENCES pay_increase_sessions(id) ON DELETE CASCADE,
  step            TEXT NOT NULL CHECK (step IN ('SUBMIT','COST','APPROVE','APPLY','REJECT')),
  actor           TEXT NOT NULL,
  note            TEXT,
  due_date        DATE,
  signature       TEXT,
  at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
