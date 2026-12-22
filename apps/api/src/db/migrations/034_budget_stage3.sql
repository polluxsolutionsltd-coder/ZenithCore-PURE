-- Budget preparation and funds release, stage 3 of the remaining build (FP 1).

-- FP 1.1.5: the register of classification codes, one row per code of each segment, with
-- descriptions in three languages. A code in use can be deactivated but not deleted.
CREATE TABLE bc_codes (
  segment       TEXT NOT NULL CHECK (segment IN ('FUND','ECONOMIC','FUNCTIONAL','PROGRAMME')),
  code          TEXT NOT NULL CHECK (code ~ '^[A-Z0-9]{1,12}$'),
  parent_code   TEXT,
  name_en       TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by    TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (segment, code)
);

-- FP 1.2.1: planning dimensions – NDP pillars, MTSS themes, programmes, projects, components and
-- activities – and the key performance indicators of programmes, with yearly targets and actuals.
CREATE TABLE plan_elements (
  id            SERIAL PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('PILLAR','THEME','PROGRAMME','PROJECT','COMPONENT','ACTIVITY')),
  code          TEXT NOT NULL CHECK (code ~ '^[A-Z0-9.-]{1,20}$'),
  parent_id     INT REFERENCES plan_elements(id),
  ministry_id   TEXT REFERENCES orgs(id),
  name_en       TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  objective_en  TEXT, objective_ar TEXT, objective_fr TEXT,
  start_year    INT NOT NULL,
  end_year      INT NOT NULL CHECK (end_year >= start_year),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by    TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, code)
);
CREATE TABLE plan_kpis (
  id            SERIAL PRIMARY KEY,
  element_id    INT NOT NULL REFERENCES plan_elements(id),
  code          TEXT NOT NULL UNIQUE,
  name_en       TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  unit          TEXT NOT NULL,
  baseline      NUMERIC(20,2),
  baseline_year INT
);
CREATE TABLE plan_kpi_values (
  kpi_id        INT NOT NULL REFERENCES plan_kpis(id),
  year          INT NOT NULL,
  target        NUMERIC(20,2),
  actual        NUMERIC(20,2),
  note          TEXT,
  updated_by    TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (kpi_id, year)
);
-- a budget request line may be tied to the activity it finances
ALTER TABLE budget_submission_lines ADD COLUMN activity_id INT REFERENCES plan_elements(id);
ALTER TABLE budget_lines ADD COLUMN activity_id INT REFERENCES plan_elements(id);
-- mission statement of each ministry or agency, for the Budget Book (FP 1.6.2)
CREATE TABLE org_missions (
  org_id        TEXT NOT NULL REFERENCES orgs(id),
  year          INT NOT NULL,
  mission_en    TEXT NOT NULL, mission_ar TEXT NOT NULL, mission_fr TEXT NOT NULL,
  updated_by    TEXT NOT NULL,
  PRIMARY KEY (org_id, year)
);

-- FP 1.4.1 / 1.4.3: any number of budget versions (scenarios) per budget call – draft, executive,
-- negotiated, parliamentary, final… – each a full set of lines; frozen versions are kept for good.
CREATE TABLE budget_versions (
  id            SERIAL PRIMARY KEY,
  call_id       INT NOT NULL REFERENCES budget_calls(id),
  number        INT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('DRAFT','EXECUTIVE','NEGOTIATED','PARLIAMENTARY','FINAL','OTHER')),
  label         TEXT NOT NULL,
  parent_id     INT REFERENCES budget_versions(id),
  status        TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','FROZEN')),
  legal_ref     TEXT,
  note          TEXT,
  created_by    TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  frozen_by     TEXT,
  frozen_at     TIMESTAMPTZ,
  UNIQUE (call_id, number)
);
CREATE TABLE budget_version_lines (
  id            SERIAL PRIMARY KEY,
  version_id    INT NOT NULL REFERENCES budget_versions(id) ON DELETE CASCADE,
  ministry_id   TEXT NOT NULL REFERENCES orgs(id),
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  fund          TEXT NOT NULL, economic TEXT NOT NULL, functional TEXT NOT NULL, programme TEXT NOT NULL,
  activity_id   INT REFERENCES plan_elements(id),
  name_en       TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  amount        NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  amount_y2     NUMERIC(20,2) CHECK (amount_y2 >= 0),
  amount_y3     NUMERIC(20,2) CHECK (amount_y3 >= 0),
  UNIQUE (version_id, spending_unit_id, economic, fund)
);
CREATE TABLE budget_version_changes (
  id            SERIAL PRIMARY KEY,
  version_id    INT NOT NULL REFERENCES budget_versions(id) ON DELETE CASCADE,
  line_id       INT NOT NULL,
  field         TEXT NOT NULL CHECK (field IN ('amount','amount_y2','amount_y3')),
  old_value     NUMERIC(20,2), new_value NUMERIC(20,2),
  reason        TEXT NOT NULL,
  changed_by    TEXT NOT NULL,
  changed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE budget_calls ADD COLUMN enacted_version_id INT REFERENCES budget_versions(id);

-- FP 1.4.1 / 1.4.2: monthly apportionment of each line (default: one twelfth each month, the
-- remainder in December), and revisions of apportionments – redistribution between spending
-- units within a classification, and supplementary budgets – prepared and approved.
CREATE TABLE budget_line_months (
  budget_line_id TEXT NOT NULL REFERENCES budget_lines(id),
  month          INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount         NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  updated_by     TEXT NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (budget_line_id, month)
);
CREATE SEQUENCE budget_revision_seq;
CREATE TABLE budget_revisions (
  id            SERIAL PRIMARY KEY,
  ref           TEXT NOT NULL UNIQUE,
  kind          TEXT NOT NULL CHECK (kind IN ('REDISTRIBUTION','SUPPLEMENTARY')),
  year          INT NOT NULL,
  ministry_id   TEXT REFERENCES orgs(id),
  legal_ref     TEXT,
  reason        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','APPROVED','REJECTED')),
  prepared_by   INT NOT NULL REFERENCES users(id),
  prepared_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by    INT REFERENCES users(id),
  decided_at    TIMESTAMPTZ,
  decision_note TEXT
);
CREATE TABLE budget_revision_lines (
  revision_id   INT NOT NULL REFERENCES budget_revisions(id) ON DELETE CASCADE,
  budget_line_id TEXT NOT NULL REFERENCES budget_lines(id),
  delta         NUMERIC(20,2) NOT NULL CHECK (delta <> 0),
  PRIMARY KEY (revision_id, budget_line_id)
);

-- FP 1.5: three tiers of funds release. Treasury warrants credit what is warranted to a ministry
-- (budget_lines.warranted); with three tiers the ministry then issues sub-warrants to its spending
-- units (budget_lines.released, what they may spend), and a spending unit may issue sub-sub-warrants
-- to subordinate agencies. Withdrawals (negative warrants) at every tier, within what is unspent.
ALTER TABLE budget_lines ADD COLUMN warranted NUMERIC(20,2) CHECK (warranted >= 0);
UPDATE budget_lines SET warranted = released WHERE released IS NOT NULL;
ALTER TABLE warrants ADD COLUMN kind TEXT NOT NULL DEFAULT 'ISSUE' CHECK (kind IN ('ISSUE','WITHDRAWAL'));
ALTER TABLE warrants ADD COLUMN printed_count INT NOT NULL DEFAULT 0;

CREATE SEQUENCE sub_warrant_seq;
CREATE TABLE sub_warrants (
  id            SERIAL PRIMARY KEY,
  ref           TEXT NOT NULL UNIQUE,
  tier          INT NOT NULL CHECK (tier IN (2, 3)),   -- 2: ministry to spending unit; 3: spending unit to agency
  kind          TEXT NOT NULL DEFAULT 'ISSUE' CHECK (kind IN ('ISSUE','WITHDRAWAL')),
  year          INT NOT NULL,
  month         INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  issuer_id     TEXT NOT NULL REFERENCES orgs(id),
  recipient_id  TEXT NOT NULL REFERENCES orgs(id),
  note          TEXT,
  status        TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','APPROVED','REJECTED')),
  batch_ref     TEXT,                                  -- sub-warrants prepared together
  created_by    INT NOT NULL REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by    INT REFERENCES users(id),
  decided_at    TIMESTAMPTZ,
  decision_reason TEXT,
  signature     TEXT,
  signed_payload TEXT
);
CREATE TABLE sub_warrant_lines (
  sub_warrant_id INT NOT NULL REFERENCES sub_warrants(id) ON DELETE CASCADE,
  budget_line_id TEXT NOT NULL REFERENCES budget_lines(id),
  amount         NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (sub_warrant_id, budget_line_id)
);
CREATE INDEX sub_warrant_lines_line_idx ON sub_warrant_lines (budget_line_id);
-- spending drawn on a sub-sub-warrant names the agency it was allocated to
ALTER TABLE commitments ADD COLUMN agency_id TEXT REFERENCES orgs(id);
ALTER TABLE documents ADD COLUMN agency_id TEXT REFERENCES orgs(id);

-- FP 1.5.5: expenditure forecasts of spending units, by line and month (the funds requirement)
CREATE TABLE expenditure_forecasts (
  budget_line_id TEXT NOT NULL REFERENCES budget_lines(id),
  month          INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount         NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  updated_by     TEXT NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (budget_line_id, month)
);

-- what is reserved on a line under the sub-sub-warrants of one agency
CREATE OR REPLACE FUNCTION agency_reserved(line TEXT, agency TEXT, exclude_doc INT DEFAULT -1) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(d.amount) FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                    WHERE d.budget_line_id = line AND d.agency_id = agency AND d.id <> exclude_doc
                      AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                      AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE'))), 0)
       + COALESCE((SELECT SUM(k.amount) FROM commitments k WHERE k.budget_line_id = line AND k.agency_id = agency AND k.status IN ('PENDING_VISA','ACTIVE')), 0)
$$;
-- net amount of approved sub-sub-warrants of a line to an agency (issues less withdrawals)
CREATE OR REPLACE FUNCTION agency_allocated(line TEXT, agency TEXT) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(CASE WHEN s.kind = 'ISSUE' THEN x.amount ELSE -x.amount END), 0)
    FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
   WHERE x.budget_line_id = line AND s.tier = 3 AND s.recipient_id = agency AND s.status = 'APPROVED'
$$;
-- what agencies still hold on a line: allocated to them and not yet reserved by them (not available to the unit itself)
CREATE OR REPLACE FUNCTION line_allocated_unspent(line TEXT) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(GREATEST(agency_allocated(line, a.recipient_id) - agency_reserved(line, a.recipient_id), 0)), 0)
    FROM (SELECT DISTINCT s.recipient_id FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
           WHERE x.budget_line_id = line AND s.tier = 3 AND s.status = 'APPROVED') a
$$;
