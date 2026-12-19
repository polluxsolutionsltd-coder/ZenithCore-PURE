-- GRP 7: biometric enrolment and proof of life.
-- Fingerprints and faces are captured at enrolment stations and matched by the biometric
-- identification system (ABIS, a third-party product), which checks every new person against
-- everyone already enrolled. ZenithCore never holds a biometric template: the ABIS reports
-- results through the partner API (API key, Idempotency-Key, correlation ID):
--   * an enrolment: who, at which station, which modalities, image quality, and any other
--     enrolled employee the person matched (a possible duplicate or ghost worker);
--   * a verification (proof of life): the person presented and matched, or did not.
-- A possible duplicate opens a case that Ministry of Finance HR investigates: cleared (different
-- people) or confirmed (the record is a duplicate). Payroll uses the dated BIOMETRIC rule:
-- once enrolment is required, unenrolled staff, open cases, confirmed duplicates and overdue
-- proof of life are left out of the run and listed.

CREATE TABLE biometric_stations (
  id              TEXT PRIMARY KEY CHECK (id ~ '^[A-Z0-9][A-Z0-9-]{3,30}$'),
  name            TEXT NOT NULL,
  org_id          TEXT NOT NULL REFERENCES orgs(id),
  location        TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE biometric_enrolments (
  id              SERIAL PRIMARY KEY,
  enrolment_ref   TEXT NOT NULL UNIQUE,            -- the ABIS's own reference (or MANUAL-/LEGACY-…)
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  station_id      TEXT REFERENCES biometric_stations(id),
  source          TEXT NOT NULL CHECK (source IN ('ABIS','MANUAL','LEGACY')),
  modalities      TEXT[] NOT NULL DEFAULT '{}',
  quality         INT CHECK (quality BETWEEN 0 AND 100),
  captured_at     TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ENROLLED','DUPLICATE_SUSPECTED','DUPLICATE_CONFIRMED','SUPERSEDED')),
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id  TEXT,
  recorded_by     TEXT NOT NULL,                   -- the partner client, or the user for a manual record
  note            TEXT
);
CREATE INDEX biometric_enrolments_emp_idx ON biometric_enrolments (employee_no, status);

CREATE SEQUENCE biometric_case_seq;
CREATE TABLE biometric_cases (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  enrolment_id    INT NOT NULL REFERENCES biometric_enrolments(id),
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),  -- the person just enrolled
  matched_employee_no TEXT NOT NULL REFERENCES payroll_employees(employee_no), -- the enrolled record they matched
  score           NUMERIC(5,4) NOT NULL CHECK (score > 0 AND score <= 1),
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLEARED','CONFIRMED')),
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  CHECK (employee_no <> matched_employee_no)
);
CREATE INDEX biometric_cases_open_idx ON biometric_cases (employee_no) WHERE status = 'OPEN';

CREATE TABLE biometric_verifications (
  id              SERIAL PRIMARY KEY,
  verification_ref TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  station_id      TEXT NOT NULL REFERENCES biometric_stations(id),
  purpose         TEXT NOT NULL CHECK (purpose IN ('PROOF_OF_LIFE','PAYDAY')),
  result          TEXT NOT NULL CHECK (result IN ('MATCH','NO_MATCH')),
  score           NUMERIC(5,4) CHECK (score >= 0 AND score <= 1),
  verified_at     TIMESTAMPTZ NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  correlation_id  TEXT,
  recorded_by     TEXT NOT NULL
);
CREATE INDEX biometric_verifications_emp_idx ON biometric_verifications (employee_no, verified_at DESC);

-- staff already marked as enrolled before this version keep a record of it
INSERT INTO biometric_enrolments (enrolment_ref, employee_no, source, captured_at, status, recorded_by, note)
SELECT 'LEGACY-' || employee_no, employee_no, 'LEGACY', COALESCE(biometric_at, now()), 'ENROLLED', 'migration', biometric_ref
  FROM payroll_employees WHERE biometric_enrolled;
