-- GRP 5: contract management (first version).
--  * A contract is registered on an active commitment (usually from a procurement award):
--    kind, dates, a schedule of milestones that adds up to the commitment, and the terms
--    for an advance, retention and a performance guarantee.
--  * The spending unit accepts each milestone (signed certificate) before it can be paid;
--    payment requests are raised from the contract, net of retention and advance recovery,
--    and follow the normal approval chain drawn on the commitment.
--  * Variations (amount, time) are proposed by the procurement officer and approved by the
--    ministry (signed), within a cumulative limit; an approved amount change moves the
--    commitment and the milestone schedule together.
--  * Guarantees are recorded with their expiry; alerts warn before they lapse.
--  * Closure records the supplier's performance; termination is signed and releases the
--    undrawn commitment.

CREATE SEQUENCE contract_ref_seq;
CREATE TABLE contracts (
  id               SERIAL PRIMARY KEY,
  ref              TEXT NOT NULL UNIQUE,
  commitment_id    INT NOT NULL UNIQUE REFERENCES commitments(id),
  procurement_id   INT REFERENCES procurements(id),
  supplier_id      INT NOT NULL REFERENCES suppliers(id),
  ministry_id      TEXT NOT NULL REFERENCES orgs(id),
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  title            TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('GOODS','WORKS','SERVICES','CONSULTING')),
  signed_on        DATE NOT NULL,
  start_date       DATE NOT NULL,
  end_date         DATE NOT NULL,
  original_amount  NUMERIC(20,2) NOT NULL CHECK (original_amount > 0),
  currency         TEXT NOT NULL,
  advance_pct      NUMERIC(5,2) NOT NULL DEFAULT 0,
  retention_pct    NUMERIC(5,2) NOT NULL DEFAULT 0,
  performance_pct  NUMERIC(5,2) NOT NULL DEFAULT 0,
  defects_days     INT NOT NULL DEFAULT 0 CHECK (defects_days >= 0),
  status           TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','CLOSED','TERMINATED')),
  completed_on     DATE,
  rating_quality   INT CHECK (rating_quality BETWEEN 1 AND 5),
  rating_time      INT CHECK (rating_time BETWEEN 1 AND 5),
  rating_compliance INT CHECK (rating_compliance BETWEEN 1 AND 5),
  rating_note      TEXT,
  closed_by        INT REFERENCES users(id),
  closed_at        TIMESTAMPTZ,
  close_reason     TEXT,
  signature        TEXT,
  signed_payload   TEXT,
  created_by       INT NOT NULL REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (start_date <= end_date AND signed_on <= start_date)
);
CREATE INDEX contracts_ministry_idx ON contracts (ministry_id, status);
CREATE INDEX contracts_supplier_idx ON contracts (supplier_id);

CREATE TABLE contract_milestones (
  id               SERIAL PRIMARY KEY,
  contract_id      INT NOT NULL REFERENCES contracts(id),
  seq              INT NOT NULL,
  description      TEXT NOT NULL,
  due_date         DATE NOT NULL,
  amount           NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  status           TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','CANCELLED')),
  accepted_by      INT REFERENCES users(id),
  accepted_at      TIMESTAMPTZ,
  accepted_on      DATE,
  acceptance_note  TEXT,
  signature        TEXT,
  signed_payload   TEXT,
  added_by_variation INT,
  UNIQUE (contract_id, seq)
);

-- Payment requests raised from a contract. A request that is rejected no longer counts.
CREATE TABLE contract_payments (
  id               SERIAL PRIMARY KEY,
  contract_id      INT NOT NULL REFERENCES contracts(id),
  kind             TEXT NOT NULL CHECK (kind IN ('ADVANCE','MILESTONE','RETENTION')),
  milestone_id     INT REFERENCES contract_milestones(id),
  gross            NUMERIC(20,2) NOT NULL,
  retention        NUMERIC(20,2) NOT NULL DEFAULT 0,
  advance_recovery NUMERIC(20,2) NOT NULL DEFAULT 0,
  net              NUMERIC(20,2) NOT NULL CHECK (net > 0),
  document_id      INT NOT NULL UNIQUE REFERENCES documents(id),
  created_by       INT NOT NULL REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX contract_payments_contract_idx ON contract_payments (contract_id);

CREATE TABLE contract_variations (
  id               SERIAL PRIMARY KEY,
  contract_id      INT NOT NULL REFERENCES contracts(id),
  seq              INT NOT NULL,
  amount_change    NUMERIC(20,2) NOT NULL DEFAULT 0,
  new_end_date     DATE,
  milestone_id     INT REFERENCES contract_milestones(id),
  new_milestone_description TEXT,
  new_milestone_due DATE,
  reason           TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED','APPROVED','REJECTED')),
  proposed_by      INT NOT NULL REFERENCES users(id),
  proposed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by       INT REFERENCES users(id),
  decided_at       TIMESTAMPTZ,
  decision_reason  TEXT,
  signature        TEXT,
  signed_payload   TEXT,
  UNIQUE (contract_id, seq)
);

CREATE TABLE contract_guarantees (
  id               SERIAL PRIMARY KEY,
  contract_id      INT NOT NULL REFERENCES contracts(id),
  kind             TEXT NOT NULL CHECK (kind IN ('PERFORMANCE','ADVANCE','WARRANTY')),
  issuer           TEXT NOT NULL,
  number           TEXT NOT NULL,
  amount           NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  expiry           DATE NOT NULL,
  status           TEXT NOT NULL DEFAULT 'VALID' CHECK (status IN ('VALID','RELEASED','CALLED')),
  recorded_by      INT NOT NULL REFERENCES users(id),
  recorded_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_by      INT REFERENCES users(id),
  released_at      TIMESTAMPTZ,
  note             TEXT,
  UNIQUE (contract_id, kind, number)
);

-- One alert per subject and day, so the periodic check does not repeat itself.
CREATE TABLE contract_alerts_sent (
  contract_id      INT NOT NULL REFERENCES contracts(id),
  key              TEXT NOT NULL,
  subject_id       INT NOT NULL,
  day              DATE NOT NULL,
  PRIMARY KEY (contract_id, key, subject_id, day)
);
