-- GRP 8 (HR), stage 1: the organisation of the State, jobs and skills, the full staff record,
-- staff documents and the workforce.
--  * Organisational units below (and above) the ministries: institution, authority, ministry,
--    directorate, department, section, unit, each with its geographic location.
--  * Job families, jobs (standard job sheet: mission, activities, conditions, grade range,
--    category), bridges between jobs, the State's skills repository, the skills each job needs
--    and the skills each staff member holds, and staff experience.
--  * Positions carry their job, unit, category, location and funding; their occupancy history
--    is kept as they are filled and vacated.
--  * The staff record: personal data, employment type and status, education, managers; every
--    change is kept.
--  * Staff documents: scanned pages kept in the database (or an EDM address); each view or
--    print is logged, and a printed copy carries the name of who printed it and when.

CREATE TABLE hr_units (
  id              TEXT PRIMARY KEY CHECK (id ~ '^[A-Z0-9-]{3,30}$'),
  parent_id       TEXT REFERENCES hr_units(id),
  level           TEXT NOT NULL CHECK (level IN ('INSTITUTION','AUTHORITY','MINISTRY','DIRECTORATE','DEPARTMENT','SECTION','UNIT')),
  org_id          TEXT REFERENCES orgs(id),             -- the organisation it corresponds to, where there is one
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  governorate     TEXT REFERENCES governorates(code),
  location        TEXT,
  address         TEXT,
  hr_entity       BOOLEAN NOT NULL DEFAULT FALSE,       -- an HR managerial entity (manages its staff)
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hr_job_families (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL
);

CREATE TABLE hr_jobs (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),   -- job number
  family          TEXT NOT NULL REFERENCES hr_job_families(code),
  title_en        TEXT NOT NULL,
  title_ar        TEXT NOT NULL,
  title_fr        TEXT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('A','B','C','D','E')),  -- position category
  grade_min       TEXT REFERENCES hr_grades(code),
  grade_max       TEXT REFERENCES hr_grades(code),
  mission         TEXT NOT NULL,                       -- job description: purpose of the job
  activities      TEXT NOT NULL,                       -- main activities (standard job sheet)
  conditions      TEXT,                                -- working conditions
  qualifications  TEXT,                                -- education and experience required
  key_job         BOOLEAN NOT NULL DEFAULT FALSE,      -- key or strategic job (succession planning)
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- the job mapping: bridges from one job to another, and on what condition
CREATE TABLE hr_job_bridges (
  from_job        TEXT NOT NULL REFERENCES hr_jobs(code),
  to_job          TEXT NOT NULL REFERENCES hr_jobs(code),
  condition       TEXT NOT NULL,
  PRIMARY KEY (from_job, to_job),
  CHECK (from_job <> to_job)
);

CREATE TABLE hr_skills (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  category        TEXT NOT NULL CHECK (category IN ('TECHNICAL','MANAGERIAL','BEHAVIOURAL','LANGUAGE','DIGITAL')),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  description     TEXT
);
CREATE TABLE hr_job_skills (
  job             TEXT NOT NULL REFERENCES hr_jobs(code) ON DELETE CASCADE,
  skill           TEXT NOT NULL REFERENCES hr_skills(code),
  level           INT NOT NULL CHECK (level BETWEEN 1 AND 4),   -- 1 basic … 4 expert
  PRIMARY KEY (job, skill)
);
CREATE TABLE hr_employee_skills (
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  skill           TEXT NOT NULL REFERENCES hr_skills(code),
  level           INT NOT NULL CHECK (level BETWEEN 1 AND 4),
  source          TEXT NOT NULL CHECK (source IN ('DECLARED','ASSESSMENT','TRAINING','APPRAISAL')),
  assessed_on     DATE NOT NULL,
  recorded_by     TEXT NOT NULL,
  PRIMARY KEY (employee_no, skill)
);
CREATE TABLE hr_experiences (
  id              SERIAL PRIMARY KEY,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  kind            TEXT NOT NULL CHECK (kind IN ('INTERNAL_PROJECT','EXTERNAL_PROJECT','PREVIOUS_EMPLOYMENT','MISSION','OTHER')),
  title           TEXT NOT NULL,
  organisation    TEXT,
  date_from       DATE NOT NULL,
  date_to         DATE,
  description     TEXT,
  skills          TEXT[] NOT NULL DEFAULT '{}',
  recorded_by     TEXT NOT NULL,
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (date_to IS NULL OR date_to >= date_from)
);

ALTER TABLE hr_positions ADD COLUMN job_code TEXT REFERENCES hr_jobs(code);
ALTER TABLE hr_positions ADD COLUMN hr_unit TEXT REFERENCES hr_units(id);
ALTER TABLE hr_positions ADD COLUMN category TEXT CHECK (category IN ('A','B','C','D','E'));
ALTER TABLE hr_positions ADD COLUMN funded BOOLEAN NOT NULL DEFAULT TRUE;   -- unfunded positions cannot be filled
ALTER TABLE hr_positions ADD COLUMN governorate TEXT REFERENCES governorates(code);

CREATE TABLE hr_position_occupancy (
  id              SERIAL PRIMARY KEY,
  position_id     TEXT NOT NULL REFERENCES hr_positions(id),
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  start_date      DATE NOT NULL,
  end_date        DATE,
  action_ref      TEXT
);
CREATE INDEX hr_position_occupancy_idx ON hr_position_occupancy (position_id, start_date);

-- the full staff record
ALTER TABLE payroll_employees ADD COLUMN gender TEXT CHECK (gender IN ('F','M'));
ALTER TABLE payroll_employees ADD COLUMN marital_status TEXT CHECK (marital_status IN ('SINGLE','MARRIED','DIVORCED','WIDOWED'));
ALTER TABLE payroll_employees ADD COLUMN children INT CHECK (children >= 0);
ALTER TABLE payroll_employees ADD COLUMN birth_place TEXT;
ALTER TABLE payroll_employees ADD COLUMN nationality TEXT;
ALTER TABLE payroll_employees ADD COLUMN education TEXT CHECK (education IN ('PRIMARY','SECONDARY','VOCATIONAL','BACHELOR','MASTER','DOCTORATE'));
ALTER TABLE payroll_employees ADD COLUMN qualification TEXT;
ALTER TABLE payroll_employees ADD COLUMN address TEXT;
ALTER TABLE payroll_employees ADD COLUMN governorate TEXT REFERENCES governorates(code);
ALTER TABLE payroll_employees ADD COLUMN phone TEXT;
ALTER TABLE payroll_employees ADD COLUMN email TEXT;
ALTER TABLE payroll_employees ADD COLUMN taxpayer_no TEXT;
ALTER TABLE payroll_employees ADD COLUMN civil_service_no TEXT;
ALTER TABLE payroll_employees ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'TENURED' CHECK (employment_type IN ('TENURED','NON_TENURED','CONTRACT','INTERN'));
ALTER TABLE payroll_employees ADD COLUMN contract_end DATE;
ALTER TABLE payroll_employees ADD COLUMN status_code TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE payroll_employees ADD COLUMN line_manager TEXT REFERENCES payroll_employees(employee_no);
ALTER TABLE payroll_employees ADD COLUMN operational_manager TEXT REFERENCES payroll_employees(employee_no);
ALTER TABLE payroll_employees ADD COLUMN position_since DATE;

-- employee status codes and descriptions (payroll reference data)
CREATE TABLE hr_status_codes (
  code            TEXT PRIMARY KEY,
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  paid            BOOLEAN NOT NULL                     -- whether staff with this status are paid
);

CREATE TABLE hr_record_changes (
  id              BIGSERIAL PRIMARY KEY,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  field           TEXT NOT NULL,
  old_value       TEXT,
  new_value       TEXT,
  reason          TEXT NOT NULL,
  changed_by      TEXT NOT NULL,
  changed_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX hr_record_changes_idx ON hr_record_changes (employee_no, changed_at);

CREATE SEQUENCE hr_document_seq;
CREATE TABLE hr_documents (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  employee_no     TEXT NOT NULL REFERENCES payroll_employees(employee_no),
  kind            TEXT NOT NULL CHECK (kind IN ('CIVIL_SERVICE_ID','EMPLOYMENT_LETTER','PROMOTION_LETTER','BIRTH_CERTIFICATE','DEGREE','PROFESSIONAL_QUALIFICATION','NATIONAL_ID','OTHER')),
  title           TEXT NOT NULL,
  storage         TEXT NOT NULL CHECK (storage IN ('DATABASE','EDM')),
  edm_address     TEXT,                                -- the document in an Electronic Document Management system
  pages           INT NOT NULL DEFAULT 0,
  sha256          TEXT,
  uploaded_by     TEXT NOT NULL,
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((storage = 'EDM') = (edm_address IS NOT NULL))
);
CREATE TABLE hr_document_pages (
  document_id     INT NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
  page_no         INT NOT NULL,
  jpeg_b64        TEXT NOT NULL,                       -- scanned page (JPEG), base64
  PRIMARY KEY (document_id, page_no)
);
CREATE TABLE hr_document_access (
  id              BIGSERIAL PRIMARY KEY,
  document_id     INT NOT NULL REFERENCES hr_documents(id) ON DELETE CASCADE,
  action          TEXT NOT NULL CHECK (action IN ('VIEW','PRINT')),
  username        TEXT NOT NULL,
  full_name       TEXT,
  at              TIMESTAMPTZ NOT NULL DEFAULT now()
);
