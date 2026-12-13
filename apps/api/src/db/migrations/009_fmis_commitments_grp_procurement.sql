-- FMIS 3: commitment control, and GRP 3: procurement.
--  * A commitment (a contract or purchase order) reserves its full amount on a budget
--    line from the moment it is raised, and needs the Financial Controller's visa before
--    it can be paid against. Payment requests drawn on a commitment consume it instead of
--    reserving the line a second time.
--  * Procurement takes a spending unit's request through the method its estimate calls
--    for (PROCUREMENT_METHOD rule), records bids from registered suppliers, and on the
--    ministry's award raises the commitment for the winning bid.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER'));

CREATE SEQUENCE supplier_ref_seq;
CREATE TABLE suppliers (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  tax_id          TEXT NOT NULL UNIQUE,
  iban            TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED')),
  status_reason   TEXT,
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE SEQUENCE procurement_ref_seq;
CREATE TABLE procurements (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  year            INT NOT NULL,
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  title           TEXT NOT NULL,
  estimate        NUMERIC(20,2) NOT NULL CHECK (estimate > 0),
  method          TEXT NOT NULL,
  min_bids        INT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('REQUESTED','OPEN','AWARD_PROPOSED','AWARDED','CANCELLED')),
  closing_date    DATE,
  proposed_bid_id INT,
  justification   TEXT,
  proposed_by     INT REFERENCES users(id),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT,
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE bids (
  id              SERIAL PRIMARY KEY,
  procurement_id  INT NOT NULL REFERENCES procurements(id),
  supplier_id     INT NOT NULL REFERENCES suppliers(id),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  compliant       BOOLEAN NOT NULL,
  note            TEXT,
  recorded_by     INT NOT NULL REFERENCES users(id),
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (procurement_id, supplier_id)
);
ALTER TABLE procurements ADD CONSTRAINT procurements_bid_fk FOREIGN KEY (proposed_bid_id) REFERENCES bids(id);

CREATE SEQUENCE commitment_ref_seq;
CREATE TABLE commitments (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  year            INT NOT NULL,
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  supplier_id     INT NOT NULL REFERENCES suppliers(id),
  procurement_id  INT REFERENCES procurements(id),
  description     TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  currency        TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('PENDING_VISA','ACTIVE','REFUSED','CLOSED','CANCELLED')),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  visa_by         INT REFERENCES users(id),
  visa_at         TIMESTAMPTZ,
  visa_reason     TEXT,
  signature       TEXT,
  signed_payload  TEXT,
  closed_by       INT REFERENCES users(id),
  closed_at       TIMESTAMPTZ,
  close_reason    TEXT
);
CREATE INDEX commitments_line_idx ON commitments (budget_line_id, status);

ALTER TABLE documents ADD COLUMN commitment_id INT REFERENCES commitments(id);
CREATE INDEX documents_commitment_idx ON documents (commitment_id);

-- What is reserved on a line: payment requests in a reserving status that are not drawn
-- on an open commitment, plus the full amount of open commitments (pending visa or active).
-- The statuses match RESERVING in budget.service.ts.
CREATE FUNCTION line_reserved(line TEXT, exclude_doc INT DEFAULT -1) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(d.amount) FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                    WHERE d.budget_line_id = line AND d.id <> exclude_doc
                      AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                      AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE'))), 0)
       + COALESCE((SELECT SUM(k.amount) FROM commitments k WHERE k.budget_line_id = line AND k.status IN ('PENDING_VISA','ACTIVE')), 0)
$$;

-- What has been drawn on a commitment by payment requests in a reserving status.
CREATE FUNCTION commitment_consumed(cid INT, exclude_doc INT DEFAULT -1) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(d.amount), 0) FROM documents d
   WHERE d.commitment_id = cid AND d.id <> exclude_doc
     AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
$$;
