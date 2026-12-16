-- International fiscal reporting and the three-year budget.

-- Bridge from the national chart to GFSM 2014 (economic) and COFOG (functional).
-- Effective-dated: a change of mapping applies from its date and earlier years keep theirs.
CREATE TABLE gfs_map (
  scheme          TEXT NOT NULL CHECK (scheme IN ('EXPENSE','REVENUE','FUNCTION')),
  national_code   TEXT NOT NULL,
  gfs_code        TEXT NOT NULL,
  effective_from  DATE NOT NULL,
  note            TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scheme, national_code, effective_from)
);

-- Medium-term expenditure framework (MTEF): a budget call can cover three years, the
-- budget year and two outer years. The fiscal framework sets revenue and the expenditure
-- ceiling for each year; ministries get a ceiling for each year; enactment appropriates
-- the first year and keeps the outer years as forward estimates, the next round's baseline.
ALTER TABLE budget_calls ADD COLUMN mtef BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE mtef_framework (
  call_id         INT PRIMARY KEY REFERENCES budget_calls(id),
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED')),
  note            TEXT,
  updated_by      INT REFERENCES users(id),
  updated_at      TIMESTAMPTZ,
  approved_by     INT REFERENCES users(id),
  approved_at     TIMESTAMPTZ,
  approval_ref    TEXT,               -- e.g. the Council of Ministers decision
  signature       TEXT,
  signed_payload  TEXT
);
CREATE TABLE mtef_framework_years (
  call_id         INT NOT NULL REFERENCES mtef_framework(call_id) ON DELETE CASCADE,
  year            INT NOT NULL,
  revenue         NUMERIC(20,2) NOT NULL CHECK (revenue >= 0),
  expenditure     NUMERIC(20,2) NOT NULL CHECK (expenditure > 0),
  gdp             NUMERIC(22,2) CHECK (gdp > 0),
  inflation       NUMERIC(7,2),
  exchange_rate   NUMERIC(16,4) CHECK (exchange_rate > 0),
  PRIMARY KEY (call_id, year)
);
-- ceilings for the two outer years (the budget year's stays in budget_ceilings)
CREATE TABLE mtef_ceilings (
  call_id         INT NOT NULL REFERENCES budget_calls(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  year            INT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (call_id, ministry_id, year)
);
ALTER TABLE budget_submission_lines
  ADD COLUMN amount_y2   NUMERIC(20,2) CHECK (amount_y2 >= 0),
  ADD COLUMN amount_y3   NUMERIC(20,2) CHECK (amount_y3 >= 0),
  ADD COLUMN approved_y2 NUMERIC(20,2) CHECK (approved_y2 >= 0),
  ADD COLUMN approved_y3 NUMERIC(20,2) CHECK (approved_y3 >= 0);

CREATE TABLE forward_estimates (
  id               SERIAL PRIMARY KEY,
  source_call_id   INT NOT NULL REFERENCES budget_calls(id),
  year             INT NOT NULL,
  ministry_id      TEXT NOT NULL REFERENCES orgs(id),
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  fund             TEXT NOT NULL,
  economic         TEXT NOT NULL,
  functional       TEXT NOT NULL,
  programme        TEXT NOT NULL,
  name_en          TEXT NOT NULL,
  name_ar          TEXT NOT NULL,
  name_fr          TEXT NOT NULL,
  amount           NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  UNIQUE (source_call_id, year, spending_unit_id, economic, fund)
);
CREATE INDEX forward_estimates_year_idx ON forward_estimates (year, ministry_id);
