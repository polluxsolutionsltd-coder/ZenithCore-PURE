-- Data migration from the legacy systems: every committed load is a batch, with the file's
-- hash (so the same file is not loaded twice), control totals, a reconciliation after the
-- load, and the state of every row before it was written, so the latest batch of a kind can
-- be rolled back while nothing has come to depend on it.

CREATE TABLE migration_batches (
  id              SERIAL PRIMARY KEY,
  kind            TEXT NOT NULL,
  file_name       TEXT,
  file_sha256     TEXT NOT NULL,
  rows            INT NOT NULL,
  loaded          INT NOT NULL,
  old_pounds      BOOLEAN NOT NULL DEFAULT FALSE,
  as_of           DATE,
  controls        JSONB,
  reconciliation  JSONB,
  status          TEXT NOT NULL CHECK (status IN ('COMMITTED','ROLLED_BACK')),
  created_by      INT NOT NULL REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  rolled_back_by  INT REFERENCES users(id),
  rolled_back_at  TIMESTAMPTZ,
  rollback_reason TEXT
);
CREATE INDEX migration_batches_kind_idx ON migration_batches (kind, status);

CREATE TABLE migration_rows (
  seq             BIGSERIAL,        -- load order: a rollback undoes in reverse
  batch_id        INT NOT NULL REFERENCES migration_batches(id),
  key             TEXT NOT NULL,
  before          JSONB,            -- the row as it was before the load; NULL = it did not exist
  PRIMARY KEY (batch_id, key)
);

-- assets brought from the legacy register keep their legacy reference
ALTER TABLE assets ADD COLUMN legacy_ref TEXT UNIQUE;
