-- GRP 8 (HR), stage 4: recruitment and integration, careers and appraisal, training.
--  * Recruitment: the annual recruitment plan, recruitment requests with their analysis, job offers
--    linked to job sheets, the call for applications, candidates scored and ranked, the list of
--    successful candidates, and the hire (an HR action, approved and signed) that opens the file.
--  * Integration of non-tenured staff as tenured, at their request, as an HR case.
--  * Careers: career paths, appraisals (half-yearly or yearly), the advancement and aptitude lists,
--    the mobility plan and the succession plan for key jobs.
--  * Training: needs from ministries, the annual plan and its courses, registrations, attendance,
--    tests, completion (which updates skills) and course evaluations.

-- alerts may concern a ministry rather than one employee
ALTER TABLE hr_alerts ALTER COLUMN employee_no DROP NOT NULL;

-- integration as tenured is a case like the others
ALTER TABLE hr_cases DROP CONSTRAINT hr_cases_kind_check;
ALTER TABLE hr_cases ADD CONSTRAINT hr_cases_kind_check CHECK (kind IN ('RETIREMENT','RESIGNATION','DEATH','DISABILITY','END_OF_CONTRACT','DISMISSAL',
  'CANCEL_TERMINATION','CORRECTION','LAYOFF','LAYOFF_END','AVAILABILITY','AVAILABILITY_EXTENSION','AVAILABILITY_END','SECONDMENT','SECONDMENT_END','ASSIGNMENT','INTEGRATION'));

/* ---------------- recruitment ---------------- */

CREATE TABLE hr_recruitment_plans (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  job_code        TEXT NOT NULL REFERENCES hr_jobs(code),
  posts           INT NOT NULL CHECK (posts > 0),
  employment_type TEXT NOT NULL CHECK (employment_type IN ('TENURED','NON_TENURED','CONTRACT','INTERN')),
  monthly_cost    NUMERIC(20,2) NOT NULL DEFAULT 0,
  justification   TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by     TEXT,
  approved_at     TIMESTAMPTZ,
  UNIQUE (year, ministry_id, job_code, employment_type)
);

CREATE SEQUENCE hr_recruitment_seq;
CREATE TABLE hr_recruitment_requests (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  job_code        TEXT NOT NULL REFERENCES hr_jobs(code),
  positions       TEXT[] NOT NULL,                     -- the vacant, funded posts to fill
  employment_type TEXT NOT NULL CHECK (employment_type IN ('TENURED','NON_TENURED','CONTRACT','INTERN')),
  justification   TEXT NOT NULL,
  analysis        JSONB NOT NULL,                      -- opportunity diagnosis: plan, vacancies, cost, workforce
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','APPROVED','REJECTED')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_note   TEXT
);

CREATE TABLE hr_job_offers (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  request_id      INT NOT NULL REFERENCES hr_recruitment_requests(id),
  job_code        TEXT NOT NULL REFERENCES hr_jobs(code),
  title           TEXT NOT NULL,
  description     TEXT NOT NULL,
  requirements    TEXT NOT NULL,
  posts           INT NOT NULL CHECK (posts > 0),
  opens_on        DATE,
  closes_on       DATE,
  weights         JSONB NOT NULL DEFAULT '{"test":0.6,"interview":0.4}',
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','CLOSED','COMPLETED')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hr_candidates (
  id              SERIAL PRIMARY KEY,
  offer_id        INT NOT NULL REFERENCES hr_job_offers(id),
  national_id     TEXT NOT NULL,
  full_name_ar    TEXT NOT NULL,
  full_name_en    TEXT NOT NULL,
  birth_date      DATE,
  gender          TEXT,
  education       TEXT,
  qualification   TEXT,
  phone           TEXT,
  email           TEXT,
  eligible        BOOLEAN,                            -- screening against the requirements
  screening_note  TEXT,
  test_score      NUMERIC(5,2) CHECK (test_score BETWEEN 0 AND 100),
  interview_score NUMERIC(5,2) CHECK (interview_score BETWEEN 0 AND 100),
  total_score     NUMERIC(5,2),
  rank            INT,
  status          TEXT NOT NULL DEFAULT 'APPLIED' CHECK (status IN ('APPLIED','SHORTLISTED','NOT_ELIGIBLE','SELECTED','RESERVE','NOT_SELECTED','HIRED','WITHDRAWN')),
  hr_action_ref   TEXT,
  employee_no     TEXT,
  applied_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (offer_id, national_id)
);

/* ---------------- careers ---------------- */

CREATE TABLE hr_career_paths (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_-]{1,29}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  description     TEXT,
  created_by      TEXT NOT NULL
);
CREATE TABLE hr_career_steps (
  path            TEXT NOT NULL REFERENCES hr_career_paths(code) ON DELETE CASCADE,
  seq             INT NOT NULL,
  job_code        TEXT NOT NULL REFERENCES hr_jobs(code),
  min_years       NUMERIC(4,1) NOT NULL DEFAULT 0,      -- years in the previous step
  min_rating      NUMERIC(3,1),                         -- last appraisal at least
  training        TEXT,                                 -- course required, if any
  PRIMARY KEY (path, seq)
);
CREATE TABLE hr_employee_paths (
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  path            TEXT NOT NULL REFERENCES hr_career_paths(code),
  step            INT NOT NULL,
  since           DATE NOT NULL,
  agreed_by_employee BOOLEAN NOT NULL DEFAULT FALSE,    -- the employee has seen and agreed the path
  PRIMARY KEY (employee_no, path)
);

CREATE TABLE hr_appraisals (
  id              SERIAL PRIMARY KEY,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  period          TEXT NOT NULL CHECK (period ~ '^[0-9]{4}-(H1|H2|Y)$'),
  objectives      NUMERIC(3,1) NOT NULL CHECK (objectives BETWEEN 1 AND 5),
  competencies    NUMERIC(3,1) NOT NULL CHECK (competencies BETWEEN 1 AND 5),
  rating          NUMERIC(3,1) NOT NULL CHECK (rating BETWEEN 1 AND 5),
  strengths       TEXT,
  improvements    TEXT,
  potential       TEXT CHECK (potential IN ('HIGH','MEDIUM','LOW')),
  appraiser       TEXT NOT NULL,
  employee_comment TEXT,
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','VALIDATED','RETURNED')),
  validated_by    TEXT,
  validated_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_no, period)
);

CREATE TABLE hr_mobility_plans (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED')),
  created_by      TEXT NOT NULL,
  approved_by     TEXT,
  UNIQUE (year, ministry_id)
);
CREATE TABLE hr_mobility_items (
  id              SERIAL PRIMARY KEY,
  plan_id         INT NOT NULL REFERENCES hr_mobility_plans(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('VACANCY','NEW_POSITION','SUCCESSION','PROMOTION')),
  position_id     TEXT REFERENCES hr_positions(id),
  job_code        TEXT REFERENCES hr_jobs(code),
  employee_no     TEXT REFERENCES payroll_employees(employee_no),
  planned_for     TEXT,                                -- month
  course_id       INT,                                 -- the training that prepares the move
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED','DONE','CANCELLED'))
);

CREATE TABLE hr_successors (
  position_id     TEXT NOT NULL REFERENCES hr_positions(id),
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  readiness       TEXT NOT NULL CHECK (readiness IN ('READY_NOW','ONE_TWO_YEARS','THREE_YEARS_PLUS')),
  note            TEXT,
  added_by        TEXT NOT NULL,
  added_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (position_id, employee_no)
);

/* ---------------- training ---------------- */

CREATE TABLE hr_training_needs (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  skill           TEXT REFERENCES hr_skills(code),
  topic           TEXT NOT NULL,
  staff           INT NOT NULL CHECK (staff > 0),
  priority        TEXT NOT NULL CHECK (priority IN ('HIGH','MEDIUM','LOW')),
  justification   TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','PLANNED','DEFERRED')),
  course_id       INT,
  submitted_by    TEXT NOT NULL,
  submitted_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hr_training_plans (
  year            INT PRIMARY KEY,
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED')),
  budget          NUMERIC(20,2),
  approved_by     TEXT,
  approved_at     TIMESTAMPTZ
);
CREATE TABLE hr_courses (
  id              SERIAL PRIMARY KEY,
  code            TEXT NOT NULL UNIQUE,
  year            INT NOT NULL REFERENCES hr_training_plans(year),
  title_en        TEXT NOT NULL,
  title_ar        TEXT NOT NULL,
  title_fr        TEXT NOT NULL,
  skill           TEXT REFERENCES hr_skills(code),
  skill_level     INT CHECK (skill_level BETWEEN 1 AND 4),
  provider        TEXT NOT NULL,
  starts_on       DATE NOT NULL,
  ends_on         DATE NOT NULL,
  days            INT NOT NULL CHECK (days > 0),
  seats           INT NOT NULL CHECK (seats > 0),
  cost_per_seat   NUMERIC(20,2) NOT NULL DEFAULT 0,
  pass_mark       NUMERIC(5,2) NOT NULL DEFAULT 50,
  location        TEXT,
  created_by      TEXT NOT NULL
);
CREATE TABLE hr_enrolments (
  id              SERIAL PRIMARY KEY,
  course_id       INT NOT NULL REFERENCES hr_courses(id),
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  status          TEXT NOT NULL DEFAULT 'REGISTERED' CHECK (status IN ('REGISTERED','COMPLETED','FAILED','ABSENT','WITHDRAWN')),
  days_attended   INT,
  test_score      NUMERIC(5,2) CHECK (test_score BETWEEN 0 AND 100),
  completed_on    DATE,
  evaluation      INT CHECK (evaluation BETWEEN 1 AND 5),
  feedback        TEXT,
  registered_by   TEXT NOT NULL,
  registered_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (course_id, employee_no)
);
