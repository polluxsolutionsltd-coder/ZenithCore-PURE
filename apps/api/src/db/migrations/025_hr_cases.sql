-- GRP 8 (HR), stage 3: separations and staff movements as HR cases.
--  * Separations: retirement, resignation, death, disability, end of contract, dismissal; rights
--    calculated (separation premium, indemnity for paid leave not taken) and paid with the last pay.
--  * Cancellation of a termination; correction of an error in an approved act.
--  * Movements: lay-off, availability (leave of absence) and its extension and end, secondment to
--    a parastatal and the return from it, assignment to another post.
--  * Each case goes through a workflow (prepared, reviewed by MoF HR, approved and signed by the
--    ministry), each step within its deadline; certificates, orders and decrees are generated.
--  * Leavers' records stay on line for a set number of years, then are archived.

CREATE SEQUENCE hr_case_seq;
CREATE TABLE hr_cases (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('RETIREMENT','RESIGNATION','DEATH','DISABILITY','END_OF_CONTRACT','DISMISSAL',
                                               'CANCEL_TERMINATION','CORRECTION',
                                               'LAYOFF','LAYOFF_END','AVAILABILITY','AVAILABILITY_EXTENSION','AVAILABILITY_END',
                                               'SECONDMENT','SECONDMENT_END','ASSIGNMENT')),
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  effective_date  DATE NOT NULL,
  end_date        DATE,
  details         JSONB NOT NULL DEFAULT '{}',      -- reason, host body, target position, corrections…
  rights          JSONB,                            -- separations: premium, leave indemnity, the basis used
  linked_case_id  INT REFERENCES hr_cases(id),      -- extension, end, cancellation or correction of another case
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','REVIEWED','APPROVED','REJECTED','WITHDRAWN')),
  due_date        DATE,                             -- deadline of the step now awaited
  signature       TEXT,
  signed_payload  TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ
);
CREATE INDEX hr_cases_emp_idx ON hr_cases (employee_no);
CREATE INDEX hr_cases_status_idx ON hr_cases (status, due_date);

CREATE TABLE hr_case_steps (
  id              SERIAL PRIMARY KEY,
  case_id         INT NOT NULL REFERENCES hr_cases(id) ON DELETE CASCADE,
  step            TEXT NOT NULL CHECK (step IN ('SUBMIT','REVIEW','APPROVE','REJECT','WITHDRAW','RETURN')),
  actor           TEXT NOT NULL,
  note            TEXT,
  due_date        DATE,
  done_late       BOOLEAN NOT NULL DEFAULT FALSE,
  at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- leavers' records: on line for the retention period, then archived
ALTER TABLE payroll_employees ADD COLUMN archived_at TIMESTAMPTZ;
-- the status before a movement, restored when it ends
ALTER TABLE payroll_employees ADD COLUMN status_since DATE;
