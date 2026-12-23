-- Stage 8 (FP 7): fiscal reporting, the Transparency Portal and analytics.
--   * Sub-warrants of three types, as the reports analyse them: AUTHORIZED (an issue), RECOVERED (a
--     withdrawal) and OFFSET – funds moved between classifications of the same recipient within one
--     approval (lines signed, netting to zero).
--   * The watch list: classifications of revenue and expenditure the Treasury monitors continuously.
--   * Revenue code correspondence between years, for comparisons when a classification changed.

ALTER TABLE sub_warrants DROP CONSTRAINT sub_warrants_kind_check;
ALTER TABLE sub_warrants ADD CONSTRAINT sub_warrants_kind_check CHECK (kind IN ('ISSUE','WITHDRAWAL','OFFSET'));
ALTER TABLE sub_warrant_lines DROP CONSTRAINT sub_warrant_lines_amount_check;
ALTER TABLE sub_warrant_lines ADD CONSTRAINT sub_warrant_lines_amount_check CHECK (amount <> 0);

-- net amount of approved sub-sub-warrants of a line to an agency (issues less withdrawals, offsets signed)
CREATE OR REPLACE FUNCTION agency_allocated(line TEXT, agency TEXT) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(CASE WHEN s.kind = 'WITHDRAWAL' THEN -x.amount ELSE x.amount END), 0)
    FROM sub_warrant_lines x JOIN sub_warrants s ON s.id = x.sub_warrant_id
   WHERE x.budget_line_id = line AND s.tier = 3 AND s.recipient_id = agency AND s.status = 'APPROVED'
$$;

CREATE TABLE fiscal_watchlist (
  code            TEXT PRIMARY KEY,                 -- a ledger key: REV:1201, EXP:2221, or a category REV:12 / EXP:22
  label_en        TEXT,
  added_by        INT NOT NULL REFERENCES users(id),
  added_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE revenue_code_map (
  year            INT NOT NULL,                     -- the year of the current code
  code            TEXT NOT NULL REFERENCES revenue_codes(code),
  previous_code   TEXT NOT NULL REFERENCES revenue_codes(code),  -- the corresponding code in year - 1
  note            TEXT,
  created_by      INT REFERENCES users(id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (year, code, previous_code)
);

-- revenue taken over from the legacy system at go-live (totals by classification, governorate and day)
ALTER TABLE revenue_entries DROP CONSTRAINT revenue_entries_source_check;
ALTER TABLE revenue_entries ADD CONSTRAINT revenue_entries_source_check
  CHECK (source IN ('RECEIPT','PAYMENT_ORDER','COLLECTOR','FX_ADVICE','REFUND','RECLASSIFICATION','OFFICE_TRANSFER','DEBT_RECEIPT','MIGRATED'));
