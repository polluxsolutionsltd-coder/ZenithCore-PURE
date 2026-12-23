-- Stage 7 (GS 1.1, 1.2, 1.4): accounting core.
--   * accounting calendars: user-defined periods (month, quarter, week or custom) per fiscal year,
--     consecutive with no gap or overlap, and an open-ended adjustment period after the last one;
--   * chart maintenance: accounts retired from a year on, summary levels for roll-up;
--   * regional batches: aggregated daily data from treasury systems in the regions, with control
--     totals, record counts and hashes per section (central / local), posted to the central ledger
--     and to the local ledgers of the governorates;
--   * daily close: a signed daily trial balance per day, with the TSA position from the cash
--     control accounts and the balance on the Central Bank's daily statement;
--   * fiscal years: prepared ahead, two kept open until the former is closed; monthly revenue
--     totals, opening balances carried forward, archive / purge / restore of a locked year.
-- A guard on ledger_entries refuses postings into a closed day, period or year (the last line of
-- defence behind the checks in the services).

CREATE TABLE gl_calendars (
  year            INT PRIMARY KEY,
  frequency       TEXT NOT NULL CHECK (frequency IN ('MONTH','QUARTER','WEEK','CUSTOM')),
  confirmed_by    INT NOT NULL REFERENCES users(id),
  confirmed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE gl_calendar_periods (
  year            INT NOT NULL REFERENCES gl_calendars(year) ON DELETE CASCADE,
  period_no       INT NOT NULL CHECK (period_no BETWEEN 1 AND 999),   -- 999 = adjustment period
  key             TEXT NOT NULL UNIQUE,                               -- 2027-P01 ... 2027-ADJ
  name            TEXT NOT NULL,
  start_date      DATE NOT NULL,
  end_date        DATE,                                               -- NULL: open-ended (adjustment period)
  adjustment      BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (year, period_no),
  CHECK (adjustment OR end_date IS NOT NULL),
  CHECK (end_date IS NULL OR end_date >= start_date)
);

-- period keys may now be calendar periods and adjustment periods as well as months
ALTER TABLE gl_periods DROP CONSTRAINT gl_periods_period_check;
ALTER TABLE gl_periods ADD CONSTRAINT gl_periods_period_check CHECK (period ~ '^[0-9]{4}-([0-9]{2}|P[0-9]{2,3}|ADJ)$');

-- entries posted in an adjustment period (value-dated the last day of the year they adjust)
ALTER TABLE ledger_entries ADD COLUMN gl_period TEXT;
ALTER TABLE journal_vouchers ADD COLUMN adjustment BOOLEAN NOT NULL DEFAULT FALSE;

-- chart maintenance
ALTER TABLE gl_accounts ADD COLUMN retired_from INT;          -- not postable in this year and later
ALTER TABLE gl_accounts ADD COLUMN updated_by INT REFERENCES users(id);
ALTER TABLE gl_accounts ADD COLUMN updated_at TIMESTAMPTZ;

-- the period key of a date: the confirmed calendar's period, or the month
CREATE FUNCTION gl_period_key(d DATE) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT key FROM gl_calendar_periods p WHERE p.year = EXTRACT(YEAR FROM d)::int AND NOT p.adjustment
                    AND d BETWEEN p.start_date AND p.end_date LIMIT 1), to_char(d, 'YYYY-MM'))
$$;

/* ---------------- Regional batches (GS 1.2) ---------------- */

CREATE TABLE regional_batches (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,                 -- RB-DAM-2026-00012
  governorate     TEXT NOT NULL,
  batch_no        TEXT NOT NULL,
  posting_date    DATE NOT NULL,
  hash            TEXT NOT NULL,                        -- SHA-256 of the whole batch as sent
  status          TEXT NOT NULL CHECK (status IN ('VALID','REJECTED','POSTED')),
  errors          JSONB NOT NULL DEFAULT '[]',
  received_by     INT NOT NULL REFERENCES users(id),
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_by       INT REFERENCES users(id),
  posted_at       TIMESTAMPTZ,
  central_debits  NUMERIC(20,2), central_credits NUMERIC(20,2),
  local_debits    NUMERIC(20,2), local_credits   NUMERIC(20,2),
  exceptions      JSONB,                                -- report produced at the end of posting
  UNIQUE (governorate, batch_no)
);

CREATE TABLE regional_batch_sections (
  batch_id        INT NOT NULL REFERENCES regional_batches(id) ON DELETE CASCADE,
  section         TEXT NOT NULL CHECK (section IN ('CENTRAL','LOCAL')),
  debit_total     NUMERIC(20,2) NOT NULL,
  credit_total    NUMERIC(20,2) NOT NULL,
  record_count    INT NOT NULL,
  hash            TEXT NOT NULL,
  PRIMARY KEY (batch_id, section)
);

CREATE TABLE regional_batch_records (
  id              BIGSERIAL PRIMARY KEY,
  batch_id        INT NOT NULL REFERENCES regional_batches(id) ON DELETE CASCADE,
  section         TEXT NOT NULL CHECK (section IN ('CENTRAL','LOCAL')),
  line_no         INT NOT NULL,
  posting_date    DATE NOT NULL,
  code            TEXT NOT NULL,                        -- budget classification or account number, as sent
  account         TEXT,                                 -- the ledger key it maps to
  debit           NUMERIC(20,2) NOT NULL,
  credit          NUMERIC(20,2) NOT NULL,
  ytd_commitments NUMERIC(20,2),
  ytd_warrants    NUMERIC(20,2),                        -- local budgets: warrants as held by the region
  doc_ref         TEXT
);
CREATE INDEX regional_records_batch_idx ON regional_batch_records (batch_id);

-- the local ledgers of the governorates (local budgets), fed by the LOCAL sections
CREATE TABLE local_ledger_entries (
  id              BIGSERIAL PRIMARY KEY,
  governorate     TEXT NOT NULL,
  account         TEXT NOT NULL,
  value_date      DATE NOT NULL,
  debit           NUMERIC(20,2) NOT NULL DEFAULT 0,
  credit          NUMERIC(20,2) NOT NULL DEFAULT 0,
  batch_id        INT NOT NULL REFERENCES regional_batches(id),
  doc_ref         TEXT,
  posted_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX local_ledger_idx ON local_ledger_entries (governorate, account, value_date);

/* ---------------- Daily close (GS 1.2.7) ---------------- */

CREATE TABLE gl_days (
  day             DATE PRIMARY KEY,
  closed_by       INT NOT NULL REFERENCES users(id),
  closed_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  debits          NUMERIC(20,2) NOT NULL,              -- progressive (year to date) totals
  credits         NUMERIC(20,2) NOT NULL,
  day_debits      NUMERIC(20,2) NOT NULL,
  day_credits     NUMERIC(20,2) NOT NULL,
  tsa_balance     NUMERIC(20,2) NOT NULL,              -- cash control accounts added up
  cbs_balance     NUMERIC(20,2),                       -- from the Central Bank's daily statement
  digest          TEXT NOT NULL,                       -- SHA-256 of the trial balance as closed
  signature       TEXT NOT NULL,
  signed_payload  TEXT NOT NULL
);

/* ---------------- Fiscal years (GS 1.4) ---------------- */

CREATE TABLE gl_open_years (
  year            INT PRIMARY KEY,
  opened_by       INT NOT NULL REFERENCES users(id),
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired         TEXT[] NOT NULL DEFAULT '{}'
);

CREATE TABLE gl_revenue_months (
  year            INT NOT NULL,
  code            TEXT NOT NULL,
  month           INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  collected       NUMERIC(20,2) NOT NULL,
  refunded        NUMERIC(20,2) NOT NULL,
  PRIMARY KEY (year, code, month)
);

CREATE TABLE gl_opening_balances (
  year            INT NOT NULL,
  account         TEXT NOT NULL,
  balance         NUMERIC(20,2) NOT NULL,
  PRIMARY KEY (year, account)
);

CREATE TABLE gl_archives (
  year            INT PRIMARY KEY,
  status          TEXT NOT NULL CHECK (status IN ('PURGED','RESTORED')),
  rows            INT NOT NULL,
  summary_rows    INT NOT NULL,
  sha256          TEXT NOT NULL,
  data            TEXT NOT NULL,                       -- base64 of the gzip of the detail entries, as JSON
  purged_by       INT NOT NULL REFERENCES users(id),
  purged_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  restored_by     INT REFERENCES users(id),
  restored_at     TIMESTAMPTZ
);

/* ---------------- The guard ---------------- */

CREATE FUNCTION ledger_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  IF current_setting('zc.ledger_bypass', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    IF EXISTS (SELECT 1 FROM gl_years WHERE year = EXTRACT(YEAR FROM OLD.value_date)::int) THEN
      RAISE EXCEPTION 'zc:ledger.year_closed';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  r := NEW;
  IF r.source = 'year_end' THEN RETURN NEW; END IF;            -- the closing entries themselves
  IF EXISTS (SELECT 1 FROM gl_years WHERE year = EXTRACT(YEAR FROM r.value_date)::int) THEN
    RAISE EXCEPTION 'zc:ledger.year_closed';
  END IF;
  IF r.gl_period LIKE '%-ADJ' THEN
    IF EXISTS (SELECT 1 FROM gl_periods WHERE period = r.gl_period) THEN RAISE EXCEPTION 'zc:ledger.period_closed'; END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM gl_days WHERE day = r.value_date) THEN
    RAISE EXCEPTION 'zc:ledger.day_closed';
  END IF;
  IF EXISTS (SELECT 1 FROM gl_periods WHERE period = gl_period_key(r.value_date)) THEN
    RAISE EXCEPTION 'zc:ledger.period_closed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_entries_close_guard BEFORE INSERT OR UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_close_guard();
