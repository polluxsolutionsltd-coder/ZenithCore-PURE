-- Staff data groups and who may change them (RFP 3.10.2, 3.13):
--   G1 organisational and functional – amended directly by P2 (central HR records), others informed;
--   G2 personal, educational and service – amended directly by P4 (the employing ministry), others informed;
--   G3 official and sovereign – P4 requests, P1 (central administration) approves; any change affects legal status;
--   G4 transfers between ministries – P2 requests, P1 approves; never from within a ministry.
-- P3 (governorate development directorates, audit) is informed of every change.

ALTER TABLE users ADD COLUMN hr_authority TEXT CHECK (hr_authority IN ('P1','P2','P3','P4'));

-- the G2 data of the RFP not yet held, and the date of tenure (G3)
ALTER TABLE payroll_employees ADD COLUMN university TEXT;
ALTER TABLE payroll_employees ADD COLUMN graduation_year INT CHECK (graduation_year IS NULL OR graduation_year BETWEEN 1940 AND 2100);
ALTER TABLE payroll_employees ADD COLUMN grade_average NUMERIC(5,2);
ALTER TABLE payroll_employees ADD COLUMN disability TEXT;
ALTER TABLE payroll_employees ADD COLUMN housing TEXT;
ALTER TABLE payroll_employees ADD COLUMN mobile_wallet TEXT;
ALTER TABLE payroll_employees ADD COLUMN tenured_on DATE;

CREATE SEQUENCE hr_record_request_seq;
CREATE TABLE hr_record_requests (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  data_group      TEXT NOT NULL CHECK (data_group IN ('G3')),
  changes         JSONB NOT NULL,
  reason          TEXT NOT NULL,
  requested_by    TEXT NOT NULL,
  requested_party TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','WITHDRAWN')),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX hr_record_requests_open_idx ON hr_record_requests (status) WHERE status = 'PENDING';
