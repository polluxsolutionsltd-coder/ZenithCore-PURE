-- GRP 2: HR management, built on the payroll staff list (payroll_employees is the
-- employee master). Adds the establishment (grades and authorised positions), HR
-- actions that change an employee's record only once approved, and leave.

CREATE TABLE hr_grades (
  code            TEXT PRIMARY KEY,
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  min_gross       NUMERIC(20,2) NOT NULL CHECK (min_gross > 0),
  max_gross       NUMERIC(20,2) NOT NULL,
  CHECK (max_gross >= min_gross)
);

CREATE TABLE hr_positions (
  id              TEXT PRIMARY KEY,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  unit_id         TEXT REFERENCES orgs(id),
  title_en        TEXT NOT NULL,
  title_ar        TEXT NOT NULL,
  title_fr        TEXT NOT NULL,
  grade           TEXT NOT NULL REFERENCES hr_grades(code),
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE payroll_employees ADD COLUMN full_name_en TEXT;
ALTER TABLE payroll_employees ADD COLUMN grade TEXT REFERENCES hr_grades(code);
ALTER TABLE payroll_employees ADD COLUMN hire_date DATE;
ALTER TABLE payroll_employees ADD COLUMN exit_date DATE;
ALTER TABLE payroll_employees ADD COLUMN exit_reason TEXT;
CREATE UNIQUE INDEX payroll_position_idx ON payroll_employees (position_id) WHERE active AND position_id IS NOT NULL;

CREATE SEQUENCE hr_action_seq;
CREATE TABLE hr_actions (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('HIRE','PROMOTION','TRANSFER','EXIT')),
  employee_no     TEXT REFERENCES payroll_employees(employee_no),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),      -- the ministry that approves
  payload         JSONB NOT NULL,
  effective_date  DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','APPROVED','REJECTED')),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT
);

CREATE SEQUENCE leave_ref_seq;
CREATE TABLE leave_requests (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  kind            TEXT NOT NULL,
  from_date       DATE NOT NULL,
  to_date         DATE NOT NULL,
  days            INT NOT NULL CHECK (days > 0),
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','APPROVED','REJECTED')),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  CHECK (to_date >= from_date)
);
