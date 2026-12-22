-- Commitments, stage 4 of the remaining build (FP 2).

-- FP 2.1: requisitions – the documents through which spending units enter commitments. A purchase
-- requisition commits funds for a purchase order; a travel requisition for travel expenses; a
-- general expense requisition for current expenses. A general expense requisition without funds is
-- kept as "commitment entered and awaiting funds" and committed later, when funds are available.
CREATE SEQUENCE requisition_seq;
CREATE TABLE requisitions (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('PURCHASE','TRAVEL','GENERAL')),
  year            INT NOT NULL,
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  spending_unit_id TEXT NOT NULL REFERENCES orgs(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  agency_id       TEXT REFERENCES orgs(id),
  supplier_id     INT NOT NULL REFERENCES suppliers(id),
  description     TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  currency        TEXT NOT NULL,
  details         JSONB NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL CHECK (status IN ('AWAITING_FUNDS','FUNDS_COMMITTED','DELETED')),
  commitment_id   INT REFERENCES commitments(id),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  committed_by    INT REFERENCES users(id),
  committed_at    TIMESTAMPTZ,
  deleted_by      INT REFERENCES users(id),
  deleted_at      TIMESTAMPTZ,
  delete_reason   TEXT
);
CREATE INDEX requisitions_status_idx ON requisitions (status, budget_line_id);

-- FP 2.1.5: purchase orders generated from purchase requisitions, numbered in their own series
CREATE SEQUENCE lpo_seq;
CREATE TABLE purchase_orders (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  requisition_id  INT NOT NULL UNIQUE REFERENCES requisitions(id),
  commitment_id   INT NOT NULL REFERENCES commitments(id),
  supplier_id     INT NOT NULL REFERENCES suppliers(id),
  amount          NUMERIC(20,2) NOT NULL,
  advance_amount  NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (advance_amount >= 0),
  advance_document_id INT REFERENCES documents(id),
  deliver_to      TEXT,
  deliver_by      DATE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- the vendor database follows its purchase orders
ALTER TABLE suppliers ADD COLUMN po_count INT NOT NULL DEFAULT 0;
ALTER TABLE suppliers ADD COLUMN po_total NUMERIC(20,2) NOT NULL DEFAULT 0;
ALTER TABLE suppliers ADD COLUMN last_po_ref TEXT;
ALTER TABLE suppliers ADD COLUMN last_po_at TIMESTAMPTZ;
-- a payee registered for a staff member's travel (not a trading supplier)
ALTER TABLE suppliers ADD COLUMN employee_no TEXT REFERENCES payroll_employees(employee_no);

-- FP 2.5.1: freezes of new commitments on a classification, optionally only for one spending unit
-- (its sub-warrant) or one agency (its sub-sub-warrant)
CREATE TABLE commitment_freezes (
  id              SERIAL PRIMARY KEY,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  fund            TEXT,
  economic        TEXT,                  -- a code, or its first digits
  programme       TEXT,
  spending_unit_id TEXT REFERENCES orgs(id),
  agency_id       TEXT REFERENCES orgs(id),
  reason          TEXT NOT NULL,
  frozen_by       INT NOT NULL REFERENCES users(id),
  frozen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  lifted_by       INT REFERENCES users(id),
  lifted_at       TIMESTAMPTZ,
  lift_reason     TEXT
);
