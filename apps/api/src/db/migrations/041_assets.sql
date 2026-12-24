-- Stage 10: fixed assets (FP 9) – the full asset record, depreciation methods and adjustments, insurance,
-- templates, memorandum assets, asset transactions with approval and reversal, revaluation.

/* ---------- the asset record (FP 9.1) ---------- */
ALTER TABLE assets ADD COLUMN po_ref TEXT;                          -- 9.1.5 purchase order number
ALTER TABLE assets ADD COLUMN po_line INT CHECK (po_line > 0);      -- 9.1.6
ALTER TABLE assets ADD COLUMN invoice_ref TEXT;                     -- 9.1.7
ALTER TABLE assets ADD COLUMN invoice_line INT CHECK (invoice_line > 0); -- 9.1.8
ALTER TABLE assets ADD COLUMN supplier_id INT REFERENCES suppliers(id);
ALTER TABLE assets ADD COLUMN supplier_name TEXT;                   -- 9.1.11
ALTER TABLE assets ADD COLUMN last_valuation_date DATE;             -- 9.1.14
ALTER TABLE assets ADD COLUMN quantity NUMERIC(14,3) NOT NULL DEFAULT 1 CHECK (quantity > 0); -- 9.1.15 (at registration)
ALTER TABLE assets ADD COLUMN unit TEXT NOT NULL DEFAULT 'EA';      -- 9.1.16
ALTER TABLE assets ADD COLUMN transfer_date DATE;                   -- 9.1.17
ALTER TABLE assets ADD COLUMN transferred_from TEXT REFERENCES orgs(id); -- 9.1.18
ALTER TABLE assets ADD COLUMN disposed_to TEXT;                     -- 9.1.22
ALTER TABLE assets ADD COLUMN disposal_expenses NUMERIC(20,2) CHECK (disposal_expenses >= 0); -- 9.1.24
ALTER TABLE assets ADD COLUMN model TEXT;                           -- 9.1.26
ALTER TABLE assets ADD COLUMN serial_no TEXT;                       -- 9.1.27
ALTER TABLE assets ADD COLUMN condition TEXT NOT NULL DEFAULT 'GOOD' CHECK (condition IN ('GOOD','FAIR','POOR','UNSERVICEABLE'));
ALTER TABLE assets ADD COLUMN governorate TEXT;                     -- for the map of assets by location
-- depreciation (FP 9.2): straight line (SL) or reducing balance (RB, annual rate %); the basis is reset by a
-- revaluation, an adjustment or a partial change: what is left to depreciate and over how many months
ALTER TABLE assets ADD COLUMN method TEXT NOT NULL DEFAULT 'SL' CHECK (method IN ('SL','RB'));
ALTER TABLE assets ADD COLUMN rb_rate NUMERIC(6,3) CHECK (rb_rate > 0 AND rb_rate <= 100);
ALTER TABLE assets ADD COLUMN dep_basis NUMERIC(20,2);
ALTER TABLE assets ADD COLUMN dep_months INT CHECK (dep_months > 0);
-- insurance (FP 9.3)
ALTER TABLE assets ADD COLUMN insurer TEXT;
ALTER TABLE assets ADD COLUMN policy_no TEXT;
ALTER TABLE assets ADD COLUMN insured_value NUMERIC(20,2) CHECK (insured_value >= 0);
ALTER TABLE assets ADD COLUMN insured_from DATE;
ALTER TABLE assets ADD COLUMN insured_to DATE;
-- memorandum assets (FP 9.5.4): in the register for enquiry and reports, no depreciation, no ledger entries
ALTER TABLE assets ADD COLUMN memorandum BOOLEAN NOT NULL DEFAULT FALSE;
-- parts and merges (FP 9.5.7)
ALTER TABLE assets ADD COLUMN parent_id INT REFERENCES assets(id);
ALTER TABLE assets ADD COLUMN split_on DATE;                        -- a part split from another asset is in the register from this date
ALTER TABLE assets ADD COLUMN merged_into INT REFERENCES assets(id);
ALTER TABLE assets ADD COLUMN closed_on DATE;                       -- merged into another asset on
ALTER TABLE assets ADD COLUMN template_code TEXT;

ALTER TABLE assets DROP CONSTRAINT assets_status_check;
ALTER TABLE assets ADD CONSTRAINT assets_status_check CHECK (status IN ('ACTIVE','DISPOSAL_REQUESTED','DISPOSED','RETIRED','MERGED'));
ALTER TABLE assets DROP CONSTRAINT assets_source_check;
ALTER TABLE assets ADD CONSTRAINT assets_source_check CHECK (source IN ('PAYMENT','LEGACY','SPLIT','MANUAL'));

UPDATE assets a SET governorate = COALESCE((SELECT governorate FROM orgs WHERE id = a.unit_id), (SELECT governorate FROM orgs WHERE id = a.ministry_id));

/* ---------- templates (FP 9.5.3) ---------- */
CREATE TABLE asset_templates (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{2,30}$'),
  name_en TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  class           TEXT NOT NULL,
  description     TEXT NOT NULL,
  unit            TEXT NOT NULL DEFAULT 'EA',
  life_years      INT CHECK (life_years > 0),        -- else the class's life
  method          TEXT NOT NULL DEFAULT 'SL' CHECK (method IN ('SL','RB')),
  rb_rate         NUMERIC(6,3),
  model           TEXT,
  insurer         TEXT,
  memorandum      BOOLEAN NOT NULL DEFAULT FALSE,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* ---------- asset transactions (FP 9.5.7, 9.5.8, 9.2.6, 9.4.4) ---------- */
CREATE SEQUENCE asset_txn_seq;
CREATE TABLE asset_transactions (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  asset_id        INT NOT NULL REFERENCES assets(id),
  kind            TEXT NOT NULL CHECK (kind IN ('DISPOSAL','PARTIAL_DISPOSAL','RETIRE','REINSTATE','TRANSFER','MERGE','MERGED_INTO','SPLIT_OUT',
                                                'REVALUE','RECLASSIFY','ADJUST_DEP','REVERSAL')),
  status          TEXT NOT NULL CHECK (status IN ('REQUESTED','APPROVED','REJECTED')),
  params          JSONB NOT NULL DEFAULT '{}',
  reason          TEXT,
  effective_date  DATE,                              -- set on approval
  gross_delta     NUMERIC(20,2) NOT NULL DEFAULT 0,  -- change to the gross carrying amount
  acc_delta       NUMERIC(20,2) NOT NULL DEFAULT 0,  -- change to accumulated depreciation
  qty_delta       NUMERIC(14,3) NOT NULL DEFAULT 0,
  related_asset_id INT REFERENCES assets(id),
  reverses_id     INT REFERENCES asset_transactions(id),
  reversed_by     INT REFERENCES asset_transactions(id),
  parent_txn_id   INT REFERENCES asset_transactions(id),  -- the request this movement belongs to
  journal         TEXT,
  requested_by    INT NOT NULL REFERENCES users(id),
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      INT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT
);
CREATE INDEX asset_txn_asset_idx ON asset_transactions (asset_id, status, effective_date);
-- one open request at a time per asset
CREATE UNIQUE INDEX asset_txn_one_open ON asset_transactions (asset_id) WHERE status = 'REQUESTED';

-- current values of every asset: gross carrying amount, accumulated depreciation, quantity
CREATE VIEW asset_values AS
SELECT a.id,
       (a.cost + COALESCE(t.g, 0))::numeric(20,2) AS gross,
       (a.opening_depreciation + COALESCE(d.dep, 0) + COALESCE(t.ac, 0))::numeric(20,2) AS accumulated,
       (a.quantity + COALESCE(t.q, 0))::numeric(14,3) AS qty
  FROM assets a
  LEFT JOIN (SELECT asset_id, SUM(gross_delta) g, SUM(acc_delta) ac, SUM(qty_delta) q FROM asset_transactions WHERE status = 'APPROVED' GROUP BY asset_id) t ON t.asset_id = a.id
  LEFT JOIN (SELECT asset_id, SUM(amount) dep FROM depreciation_lines GROUP BY asset_id) d ON d.asset_id = a.id;

SELECT zc_capture_all();
