-- HR stage 5: the employee self-service portal, attendance, and remote biometric enrolment.
--
--  * Portal (FP 8.27, 8.25.8): every public employee can have a user account (role EMPLOYEE) tied
--    to their staff record. They see their own data, leave, payslips, training offers and calls
--    for applications, and file requests (leave, exit authorisation, training, loan, advance,
--    administrative documents, changes to their personal data). A line manager (an employee whom
--    others report to) endorses their team's requests and sees the team's schedule and absences.
--    HR then decides and carries out what the request asks. Nothing changes on the staff record
--    or the payroll without HR, as before.
--  * News, memos and events published by HR (to everyone or a ministry) or by a manager (to the team).
--  * Attendance (FP 8.3): clockings from the biometric terminals (partner API), from files of
--    terminals that are not connected, or entered by hand where an office has no terminal. The
--    monthly tally counts days present, justified (leave, training, exit authorisations, or a
--    status such as secondment) and unjustified absences, late minutes and overtime under the
--    dated ATTENDANCE rule; HR validates the month and the deductions and overtime become
--    approved payroll variations.
--  * Remote enrolment (FP 8.2.1): an official (or HR for them) books an appointment at an
--    enrolment station through the portal; a hire is booked at the MoAD station automatically;
--    MoF HR validates the enrolments of the start-up campaign.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER','STORES_OFFICER','PENSION_OFFICER','DEBT_OFFICER','EMPLOYEE'));
ALTER TABLE users ADD COLUMN employee_no TEXT UNIQUE REFERENCES payroll_employees(employee_no);
ALTER TABLE users ADD CONSTRAINT users_employee_check CHECK (role <> 'EMPLOYEE' OR employee_no IS NOT NULL);

-- leave filed by the official, by their manager, or by HR; the manager endorses before the ministry decides
ALTER TABLE leave_requests ADD COLUMN filed_via TEXT NOT NULL DEFAULT 'HR' CHECK (filed_via IN ('HR','SELF','MANAGER'));
ALTER TABLE leave_requests ADD COLUMN manager_status TEXT CHECK (manager_status IN ('PENDING','ENDORSED','REFUSED'));
ALTER TABLE leave_requests ADD COLUMN manager_by TEXT;
ALTER TABLE leave_requests ADD COLUMN manager_at TIMESTAMPTZ;
ALTER TABLE leave_requests ADD COLUMN manager_note TEXT;
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_status_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_status_check CHECK (status IN ('SUBMITTED','APPROVED','REJECTED','WITHDRAWN'));

CREATE SEQUENCE hr_request_seq;
CREATE TABLE hr_requests (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  kind            TEXT NOT NULL CHECK (kind IN ('EXIT_AUTH','TRAINING','LOAN','ADVANCE','DOCUMENT','DATA_CHANGE')),
  details         JSONB NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('WITH_MANAGER','WITH_HR','APPROVED','DONE','REJECTED','WITHDRAWN')),
  filed_by        TEXT NOT NULL,
  filed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  manager_no      TEXT REFERENCES payroll_employees(employee_no),
  manager_by      TEXT,
  manager_at      TIMESTAMPTZ,
  manager_note    TEXT,
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT,
  result          JSONB
);
CREATE INDEX hr_requests_emp_idx ON hr_requests (employee_no, status);
CREATE INDEX hr_requests_mgr_idx ON hr_requests (manager_no) WHERE status = 'WITH_MANAGER';

CREATE TABLE hr_news (
  id              SERIAL PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('NEWS','MEMO','EVENT')),
  title           TEXT NOT NULL,
  body            TEXT NOT NULL,
  ministry_id     TEXT REFERENCES orgs(id),                 -- null: everyone
  team_of         TEXT REFERENCES payroll_employees(employee_no), -- a manager's memo to their team
  event_on        DATE,
  expires_on      DATE,
  published_by    TEXT NOT NULL,
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- the official's comment on their appraisal (annual interview) and who recorded it
ALTER TABLE hr_appraisals ADD COLUMN interview_on DATE;

-- attendance
CREATE TABLE att_clockings (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  station_id      TEXT REFERENCES biometric_stations(id),
  clocked_at      TIMESTAMPTZ NOT NULL,
  direction       TEXT CHECK (direction IN ('IN','OUT')),
  source          TEXT NOT NULL CHECK (source IN ('TERMINAL','IMPORT','MANUAL')),
  batch           TEXT,
  reason          TEXT,
  recorded_by     TEXT NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (source <> 'MANUAL' OR reason IS NOT NULL)
);
CREATE INDEX att_clockings_emp_idx ON att_clockings (employee_no, clocked_at);

CREATE TABLE att_months (
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  period          TEXT NOT NULL CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  working_days    INT NOT NULL,
  present_days    INT NOT NULL,
  justified_days  INT NOT NULL,
  absent_days     INT NOT NULL,
  late_minutes    INT NOT NULL,
  overtime_hours  NUMERIC(6,1) NOT NULL,
  absence_deduction NUMERIC(20,2) NOT NULL DEFAULT 0,
  late_deduction  NUMERIC(20,2) NOT NULL DEFAULT 0,
  overtime_pay    NUMERIC(20,2) NOT NULL DEFAULT 0,
  days            JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','VALIDATED')),
  computed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by    TEXT,
  validated_at    TIMESTAMPTZ,
  variations      TEXT[],
  PRIMARY KEY (employee_no, period)
);

-- remote enrolment: appointments at an enrolment station
CREATE SEQUENCE bio_appointment_seq;
CREATE TABLE bio_appointments (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  channel         TEXT NOT NULL CHECK (channel IN ('PORTAL','HR','RECRUITMENT')),
  station_id      TEXT NOT NULL REFERENCES biometric_stations(id),
  preferred_on    DATE NOT NULL,
  phone           TEXT,
  status          TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','SCHEDULED','DONE','CANCELLED')),
  scheduled_at    TIMESTAMPTZ,
  note            TEXT,
  requested_by    TEXT NOT NULL,
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  handled_by      TEXT
);
CREATE UNIQUE INDEX bio_appointments_open_idx ON bio_appointments (employee_no) WHERE status IN ('REQUESTED','SCHEDULED');

ALTER TABLE biometric_enrolments ADD COLUMN validated_by TEXT;
ALTER TABLE biometric_enrolments ADD COLUMN validated_at TIMESTAMPTZ;
ALTER TABLE biometric_enrolments ADD COLUMN validation_note TEXT;
