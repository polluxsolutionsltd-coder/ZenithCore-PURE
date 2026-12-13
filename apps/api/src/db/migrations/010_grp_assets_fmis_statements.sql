-- GRP 4: fixed assets and stores; FMIS 4: financial statements and year-end close.
--  * Fixed assets come from settled capital payments (or the legacy register). Their
--    cost and depreciation post to memorandum accounts (FA:<class>, ACD:<class> and
--    NET:FIXED-ASSETS) that balance among themselves, so the cash-basis statements are
--    unaffected while the ledger still carries the register.
--  * Stores: items per ministry, with receipts (optionally against a commitment), issues
--    at weighted average cost and count adjustments.
--  * Year-end close: closes revenue and expenditure into accumulated surplus/deficit,
--    carries open commitments forward to next year's matching budget line, and locks
--    the year (signed).

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER','STORES_OFFICER'));

CREATE SEQUENCE asset_tag_seq;
CREATE TABLE assets (
  id              SERIAL PRIMARY KEY,
  tag             TEXT NOT NULL UNIQUE,
  class           TEXT NOT NULL,
  description     TEXT NOT NULL,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  unit_id         TEXT REFERENCES orgs(id),
  location        TEXT NOT NULL,
  custodian       TEXT,
  cost            NUMERIC(20,2) NOT NULL CHECK (cost > 0),
  acquired_on     DATE NOT NULL,
  life_years      INT NOT NULL CHECK (life_years > 0),
  opening_depreciation NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (opening_depreciation >= 0),
  depreciated_to  TEXT NOT NULL CHECK (depreciated_to ~ '^[0-9]{4}-[0-9]{2}$'),  -- last month depreciated
  source          TEXT NOT NULL CHECK (source IN ('PAYMENT','LEGACY')),
  document_id     INT REFERENCES documents(id),
  status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISPOSAL_REQUESTED','DISPOSED')),
  disposal_reason TEXT,
  disposal_proceeds NUMERIC(20,2),
  disposal_requested_by INT REFERENCES users(id),
  disposed_on     DATE,
  disposed_by     INT REFERENCES users(id),
  disposal_signature TEXT,
  disposal_payload TEXT,
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (opening_depreciation <= cost)
);
CREATE INDEX assets_document_idx ON assets (document_id);

CREATE TABLE depreciation_runs (
  period          TEXT PRIMARY KEY CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  run_by          INT NOT NULL REFERENCES users(id),
  run_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  total           NUMERIC(20,2) NOT NULL,
  assets          INT NOT NULL,
  signature       TEXT NOT NULL,
  signed_payload  TEXT NOT NULL
);
CREATE TABLE depreciation_lines (
  period          TEXT NOT NULL REFERENCES depreciation_runs(period),
  asset_id        INT NOT NULL REFERENCES assets(id),
  months          INT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (period, asset_id)
);

CREATE TABLE stock_items (
  id              SERIAL PRIMARY KEY,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  code            TEXT NOT NULL,
  name            TEXT NOT NULL,
  unit            TEXT NOT NULL,
  reorder_level   NUMERIC(20,2) NOT NULL DEFAULT 0,
  created_by      INT NOT NULL REFERENCES users(id),
  UNIQUE (ministry_id, code)
);
CREATE SEQUENCE stock_ref_seq;
CREATE TABLE stock_moves (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  item_id         INT NOT NULL REFERENCES stock_items(id),
  kind            TEXT NOT NULL CHECK (kind IN ('RECEIPT','ISSUE','ADJUST')),
  qty             NUMERIC(20,2) NOT NULL CHECK (qty <> 0),
  value           NUMERIC(20,2) NOT NULL,
  commitment_id   INT REFERENCES commitments(id),
  issued_to       TEXT REFERENCES orgs(id),
  note            TEXT,
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX stock_moves_item_idx ON stock_moves (item_id);

ALTER TABLE commitments ADD COLUMN carried_from INT REFERENCES commitments(id);

CREATE TABLE gl_years (
  year            INT PRIMARY KEY,
  closed_by       INT NOT NULL REFERENCES users(id),
  closed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  revenue         NUMERIC(20,2) NOT NULL,
  expenditure     NUMERIC(20,2) NOT NULL,
  carried         INT NOT NULL,
  lapsed          INT NOT NULL,
  signature       TEXT NOT NULL,
  signed_payload  TEXT NOT NULL
);
