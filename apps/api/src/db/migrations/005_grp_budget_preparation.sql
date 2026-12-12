-- GRP module 1: budget preparation.
-- The Ministry of Finance issues a budget call for a coming year with a ceiling
-- per ministry; each ministry submits its proposed lines within the ceiling; the
-- Budget Directorate reviews (approves line amounts, or returns the submission
-- with a reason); enactment turns the approved lines into that year's budget
-- lines for execution.

CREATE TABLE budget_calls (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  deadline        DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','ENACTED')),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  enacted_by      INT REFERENCES users(id),
  enacted_at      TIMESTAMPTZ,
  enactment_ref   TEXT,                -- the budget law or decree number, typed by the Budget Directorate
  signature       TEXT,
  signed_payload  TEXT
);

CREATE TABLE budget_ceilings (
  call_id         INT NOT NULL REFERENCES budget_calls(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  PRIMARY KEY (call_id, ministry_id)
);

CREATE TABLE budget_submissions (
  id              SERIAL PRIMARY KEY,
  call_id         INT NOT NULL REFERENCES budget_calls(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','RETURNED','APPROVED')),
  version         INT NOT NULL DEFAULT 1,
  submitted_by    INT REFERENCES users(id),
  submitted_at    TIMESTAMPTZ,
  late            BOOLEAN NOT NULL DEFAULT FALSE,
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT,
  UNIQUE (call_id, ministry_id)
);

CREATE TABLE budget_submission_lines (
  id              SERIAL PRIMARY KEY,
  submission_id   INT NOT NULL REFERENCES budget_submissions(id) ON DELETE CASCADE,
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  fund            TEXT NOT NULL DEFAULT '01',
  economic        TEXT NOT NULL CHECK (economic ~ '^[0-9]{4}$'),
  functional      TEXT NOT NULL,
  programme       TEXT NOT NULL,
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  approved_amount NUMERIC(20,2) CHECK (approved_amount >= 0),
  justification   TEXT NOT NULL,
  UNIQUE (submission_id, spending_unit_id, economic, fund)
);
