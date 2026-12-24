-- Stage 11: stores and inventory (FP 10) – stores (warehouses), store duties, and the store documents that go
-- through submission, review, approval and finalisation before stock moves: receipts against purchase orders
-- (goods receipt notes), requests from units, issues, transfers between stores, and adjustments.

/* ---------- stores (warehouses) of a ministry ---------- */
CREATE TABLE stores (
  id              SERIAL PRIMARY KEY,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  code            TEXT NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name_en TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  location        TEXT,
  governorate     TEXT,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (ministry_id, code)
);
-- every ministry with stock gets its main store; existing movements belong to it
INSERT INTO stores (ministry_id, code, name_en, name_ar, name_fr, governorate)
SELECT DISTINCT i.ministry_id, 'MAIN', 'Main store', 'المستودع الرئيسي', 'Magasin principal', o.governorate
  FROM stock_items i JOIN orgs o ON o.id = i.ministry_id;

ALTER TABLE stock_moves ADD COLUMN store_id INT REFERENCES stores(id);
UPDATE stock_moves m SET store_id = s.id FROM stock_items i JOIN stores s ON s.ministry_id = i.ministry_id AND s.code = 'MAIN' WHERE i.id = m.item_id;
ALTER TABLE stock_moves ALTER COLUMN store_id SET NOT NULL;
ALTER TABLE stock_moves ADD COLUMN doc_id INT;
ALTER TABLE stock_moves ADD COLUMN purchase_order_id INT REFERENCES purchase_orders(id);
ALTER TABLE stock_moves DROP CONSTRAINT stock_moves_kind_check;
ALTER TABLE stock_moves ADD CONSTRAINT stock_moves_kind_check CHECK (kind IN ('RECEIPT','ISSUE','ADJUST','TRANSFER_OUT','TRANSFER_IN'));
CREATE INDEX stock_moves_store_idx ON stock_moves (store_id, item_id);

ALTER TABLE stock_items ADD COLUMN item_code TEXT;          -- the national item master code, used to match purchase order lines
ALTER TABLE stock_items ADD COLUMN category TEXT;

/* ---------- who does what in each ministry's stores (FP 10.1–10.5) ---------- */
CREATE TABLE store_duties (
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  duty            TEXT NOT NULL CHECK (duty IN ('STORES_REVIEWER','STORES_APPROVER','HEAD_ADMIN','PROCUREMENT_HEAD','CHIEF_STORES','FINANCE_CONTROLLER')),
  user_id         INT NOT NULL REFERENCES users(id),
  assigned_by     TEXT NOT NULL,
  assigned_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ministry_id, duty, user_id)
);

/* ---------- store documents ---------- */
CREATE SEQUENCE store_doc_seq;
CREATE TABLE store_docs (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('RECEIPT','REQUEST','ISSUE','TRANSFER','ADJUSTMENT')),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  store_id        INT REFERENCES stores(id),
  to_store_id     INT REFERENCES stores(id),                 -- transfers
  unit_id         TEXT REFERENCES orgs(id),                  -- requesting unit / unit issued to
  purchase_order_id INT REFERENCES purchase_orders(id),      -- receipts
  delivery_note   TEXT,                                      -- receipts: the supplier's delivery note
  request_id      INT REFERENCES store_docs(id),             -- an issue fulfils a request
  status          TEXT NOT NULL CHECK (status IN ('DRAFT','SUBMITTED','REVIEWED','APPROVED','FINALIZED','REJECTED','CANCELLED')),
  next_step       INT NOT NULL DEFAULT 0,                    -- index in the workflow of the kind
  note            TEXT,
  auto            BOOLEAN NOT NULL DEFAULT FALSE,            -- created automatically from purchasing (FP 10.1.1)
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by    INT REFERENCES users(id),
  submitted_at    TIMESTAMPTZ,
  finalized_at    TIMESTAMPTZ
);
CREATE INDEX store_docs_ministry_idx ON store_docs (ministry_id, kind, status);

CREATE TABLE store_doc_lines (
  id              SERIAL PRIMARY KEY,
  doc_id          INT NOT NULL REFERENCES store_docs(id),
  line_no         INT NOT NULL,
  item_id         INT REFERENCES stock_items(id),
  po_line         INT,                                       -- receipts: the purchase order line
  description     TEXT,
  qty             NUMERIC(20,2) NOT NULL,                    -- received / requested / issued / transferred; adjustments: the difference
  counted_qty     NUMERIC(20,2),                             -- adjustments
  unit_cost       NUMERIC(20,4),                             -- receipts
  note            TEXT,
  UNIQUE (doc_id, line_no)
);

CREATE TABLE store_doc_steps (
  id              SERIAL PRIMARY KEY,
  doc_id          INT NOT NULL REFERENCES store_docs(id),
  step            TEXT NOT NULL,                             -- SUBMIT, REVIEW, APPROVE, FINALIZE
  decision        TEXT NOT NULL CHECK (decision IN ('SUBMIT','DONE','REJECT','RETURN','CANCEL')),
  user_id         INT NOT NULL REFERENCES users(id),
  duty            TEXT,
  note            TEXT,
  at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  signature       TEXT,
  signed_payload  TEXT
);
CREATE INDEX store_doc_steps_doc_idx ON store_doc_steps (doc_id);

SELECT zc_capture_all();
