-- FMIS 2: allotment release (warrants) and cash plan.
-- A budget line under release control can be spent only up to what has been
-- released to it; lines with no `released` value (NULL) are not under release
-- control and spend against their full allotment, as before. Newly enacted
-- budgets start with nothing released.

ALTER TABLE budget_lines ADD COLUMN released NUMERIC(20,2) CHECK (released >= 0);

CREATE SEQUENCE warrant_ref_seq;
CREATE TABLE warrants (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  year            INT NOT NULL,
  quarter         INT NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED','APPROVED','REJECTED')),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT
);

CREATE TABLE warrant_lines (
  id              SERIAL PRIMARY KEY,
  warrant_id      INT NOT NULL REFERENCES warrants(id) ON DELETE CASCADE,
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  UNIQUE (warrant_id, budget_line_id)
);

CREATE TABLE cash_plans (
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  year            INT NOT NULL,
  month           INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  updated_by      INT NOT NULL REFERENCES users(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ministry_id, year, month)
);
