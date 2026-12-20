-- FMIS 6 (and FP 5.3.1): debt and aid management.
--  * One register for every agreement: budget loans, on-lent loans, guarantees, grants,
--    loans given by the government and government securities. The Debt Management
--    Department (DMD) records an agreement; another DMD officer validates it (never the one
--    who recorded it). Tranches carry the terms; additions and cancellations, waivers and
--    moratoria, and fees are kept with their dates.
--  * Disbursements (actual) and the drawdown plan; obligations (amounts due) generated from
--    the terms or entered by hand, with the lender's actual billing beside the calculation;
--    payments related to obligations (several per obligation: paid, rescheduled, written off).
--  * Debt service is paid through the Treasury: a payment request prepared by the DMD and
--    authorised by Treasury HQ goes to the Central Bank as a credit transfer; settlement
--    posts to the ledger and records the payment against the obligation.
--  * Guarantees are contingent liabilities kept apart; a call is verified by the DMD and
--    paid by the Treasury, and the payment liquidates the contingent liability.
--  * Loans given by the government: disbursed through the Treasury, invoiced on the
--    repayment dates (receivables), repayment advices posted to the loanee's account.
--  * Schedules are versioned: a revision keeps the earlier ones.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER','STORES_OFFICER','PENSION_OFFICER','DEBT_OFFICER'));

-- grants received are revenue (GFS 13): they join the revenue book as debt receipts
ALTER TABLE revenue_codes DROP CONSTRAINT IF EXISTS revenue_codes_kind_check;
ALTER TABLE revenue_codes ADD CONSTRAINT revenue_codes_kind_check CHECK (kind IN ('TAX','NON_TAX','GRANT'));
ALTER TABLE revenue_entries DROP CONSTRAINT IF EXISTS revenue_entries_source_check;
ALTER TABLE revenue_entries ADD CONSTRAINT revenue_entries_source_check
  CHECK (source IN ('RECEIPT','PAYMENT_ORDER','COLLECTOR','FX_ADVICE','REFUND','RECLASSIFICATION','OFFICE_TRANSFER','DEBT_RECEIPT'));

CREATE TABLE debt_lenders (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  name            TEXT NOT NULL,                     -- legal name
  kind            TEXT NOT NULL CHECK (kind IN ('MULTILATERAL','BILATERAL','COMMERCIAL','BONDHOLDERS','DOMESTIC_BANK','CENTRAL_BANK','OTHER')),
  residency       TEXT NOT NULL CHECK (residency IN ('EXTERNAL','DOMESTIC')),
  country         TEXT,
  address         TEXT,
  contact         TEXT,
  particulars     TEXT,
  pay_name        TEXT,                              -- account the debt service is paid to
  pay_iban        TEXT,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE debt_instruments (
  id              SERIAL PRIMARY KEY,
  borrower_no     TEXT NOT NULL UNIQUE,              -- the government's number, unique per loan
  lender_no       TEXT,                              -- the lender's number
  kind            TEXT NOT NULL CHECK (kind IN ('BUDGET_LOAN','ON_LENDING','GUARANTEE','GRANT','GOVERNMENT_LOAN','SECURITY')),
  lender_code     TEXT REFERENCES debt_lenders(code), -- NULL for loans given by the government
  borrower_name   TEXT NOT NULL,                     -- MoF for direct loans; the enterprise for guarantees and on-lent loans
  borrower_particulars TEXT,
  beneficiary     TEXT,                              -- the enterprise or entity (on-lending, guarantee, government loan)
  beneficiary_iban TEXT,
  signed_on       DATE NOT NULL,
  effective_on    DATE,
  currency        TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  syp_rate        NUMERIC(20,6) NOT NULL CHECK (syp_rate > 0),   -- rate entered at registration
  amount_syp      NUMERIC(20,2) NOT NULL,                        -- calculated
  purpose         TEXT NOT NULL,                     -- loan purpose or project name
  economic_purpose TEXT,                             -- purpose by economic classification
  term            TEXT NOT NULL CHECK (term IN ('SHORT','MEDIUM','LONG')),
  residency       TEXT NOT NULL CHECK (residency IN ('EXTERNAL','DOMESTIC')),
  description     TEXT,
  -- budget classifications: receipts, repayments, interest, fees (and calls on guarantees, disbursements of loans given)
  receipt_class   TEXT,                              -- revenue code (grants) or financing code (loans)
  principal_line  TEXT REFERENCES budget_lines(id),
  interest_line   TEXT REFERENCES budget_lines(id),
  fees_line       TEXT REFERENCES budget_lines(id),
  -- guarantees
  guaranteed_share NUMERIC(6,4) CHECK (guaranteed_share > 0 AND guaranteed_share <= 1),
  call_probability NUMERIC(6,4) CHECK (call_probability >= 0 AND call_probability <= 1),
  status          TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','VALIDATED','CLOSED','CANCELLED')),
  closed_on       DATE,
  closure_note    TEXT,
  source          TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL','IMPORT','DMFAS')),
  external_ref    TEXT,
  recorded_by     TEXT NOT NULL,
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  validated_by    TEXT,
  validated_at    TIMESTAMPTZ,
  signature       TEXT,
  signed_payload  TEXT,
  version         INT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX debt_instruments_external_uq ON debt_instruments (source, external_ref) WHERE external_ref IS NOT NULL;

-- spending lines financed by an aid agreement (status of aid allotment)
CREATE TABLE debt_instrument_lines (
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id) ON DELETE CASCADE,
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  PRIMARY KEY (instrument_id, budget_line_id)
);

CREATE TABLE debt_tranches (
  id              SERIAL PRIMARY KEY,
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id) ON DELETE CASCADE,
  tranche_no      TEXT NOT NULL,                     -- tranche identifier
  currency        TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  pool_name       TEXT,                              -- currency pool, if the loan is converted to one
  use_pool        BOOLEAN NOT NULL DEFAULT FALSE,    -- calculations in pool units rather than the tranche currency
  disb_from       DATE,
  disb_to         DATE,                              -- disbursement period
  status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FULLY_DISBURSED','SUSPENDED','CANCELLED','CLOSED')),
  status_changed_on DATE,
  amount_changed_on DATE,
  commitment      NUMERIC(20,2) NOT NULL CHECK (commitment > 0),   -- original amount allocated to the tranche
  purpose_code    TEXT,                              -- lender's category
  purpose         TEXT,
  amount_allocated NUMERIC(20,2),
  special_account TEXT REFERENCES bank_accounts(id),
  payment_type    TEXT NOT NULL DEFAULT 'PRINCIPAL_AND_INTEREST' CHECK (payment_type IN ('PRINCIPAL_AND_INTEREST','INTEREST_ONLY')),
  interest_model  TEXT NOT NULL DEFAULT 'FIXED' CHECK (interest_model IN ('FIXED','DISBURSEMENT_RATE','VARIABLE','NONE')),
  interest_rate   NUMERIC(9,6) NOT NULL DEFAULT 0,   -- % a year (FIXED); margin for VARIABLE
  base_rate       TEXT,                              -- reference rate of a variable-rate tranche (DEBT_BASE_RATE rule scope)
  day_count       TEXT NOT NULL DEFAULT 'ACT_360' CHECK (day_count IN ('ACT_360','ACT_365','30_360')),
  repayment_method TEXT NOT NULL DEFAULT 'EQUAL_PRINCIPAL' CHECK (repayment_method IN ('EQUAL_PRINCIPAL','ANNUITY','BULLET')),
  first_repayment DATE,
  instalments     INT CHECK (instalments > 0),
  frequency_months INT NOT NULL DEFAULT 6 CHECK (frequency_months IN (1,3,6,12)),
  onlend_margin   NUMERIC(9,6) NOT NULL DEFAULT 0,   -- % a year added for the on-lent side
  description     TEXT,
  UNIQUE (instrument_id, tranche_no)
);

-- additions to and cancellations of the amount, status changes
CREATE TABLE debt_tranche_changes (
  id              SERIAL PRIMARY KEY,
  tranche_id      INT NOT NULL REFERENCES debt_tranches(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('ADDITION','CANCELLATION','STATUS')),
  change_date     DATE NOT NULL,
  amount          NUMERIC(20,2),
  status          TEXT,
  reason          TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- initial charges and fees, each with its kind of calculation
CREATE TABLE debt_fees (
  id              SERIAL PRIMARY KEY,
  tranche_id      INT NOT NULL REFERENCES debt_tranches(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  charge          TEXT NOT NULL CHECK (charge IN ('FRONT_END','COMMITMENT','MANAGEMENT','GUARANTEE','SERVICE','OTHER')),
  calculation     TEXT NOT NULL CHECK (calculation IN ('FLAT','PCT_OF_COMMITMENT','PCT_UNDISBURSED_PA','PCT_OUTSTANDING_PA')),
  rate            NUMERIC(9,6),                      -- % (once) or % a year
  amount          NUMERIC(20,2),                     -- FLAT
  side            TEXT NOT NULL DEFAULT 'BORROWING' CHECK (side IN ('BORROWING','LENDING'))
);

-- waivers and moratoria
CREATE TABLE debt_reliefs (
  id              SERIAL PRIMARY KEY,
  tranche_id      INT NOT NULL REFERENCES debt_tranches(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('MORATORIUM_PRINCIPAL','MORATORIUM_ALL','WAIVER_INTEREST','WAIVER_FEES')),
  date_from       DATE NOT NULL,
  date_to         DATE NOT NULL CHECK (date_to >= date_from),
  note            TEXT NOT NULL,
  created_by      TEXT NOT NULL
);

-- schedule revisions (drawdown plan and obligations): each revision is kept
CREATE TABLE debt_revisions (
  id              SERIAL PRIMARY KEY,
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('DRAWDOWN','SERVICE')),
  rev_no          INT NOT NULL,
  reason          TEXT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('CALCULATED','MANUAL','IMPORT','DMFAS')),
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (instrument_id, kind, rev_no)
);

CREATE TABLE debt_drawdowns (
  id              SERIAL PRIMARY KEY,
  revision_id     INT NOT NULL REFERENCES debt_revisions(id) ON DELETE CASCADE,
  tranche_id      INT NOT NULL REFERENCES debt_tranches(id) ON DELETE CASCADE,
  due_date        DATE NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0)   -- tranche currency
);

CREATE SEQUENCE debt_disb_seq;
CREATE TABLE debt_disbursements (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  tranche_id      INT NOT NULL REFERENCES debt_tranches(id),
  side            TEXT NOT NULL DEFAULT 'BORROWING' CHECK (side IN ('BORROWING','LENDING')),
  value_date      DATE NOT NULL,
  currency        TEXT NOT NULL,                     -- disbursement currency
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),         -- in the disbursement currency
  amount_outstanding NUMERIC(20,2) NOT NULL CHECK (amount_outstanding >= 0), -- forms principal outstanding (tranche currency)
  amount_received NUMERIC(20,2) NOT NULL CHECK (amount_received >= 0),       -- received (disbursement currency), for the account balances
  rate_tranche_disb NUMERIC(20,8) NOT NULL DEFAULT 1, -- tranche currency per disbursement currency unit
  rate_tranche_pool NUMERIC(20,8),                    -- pool units per tranche currency unit
  rate_domestic   NUMERIC(20,6) NOT NULL,             -- SYP per tranche currency unit
  amount_syp      NUMERIC(20,2) NOT NULL,
  direct_payment  BOOLEAN NOT NULL DEFAULT FALSE,     -- paid by the lender straight to the supplier / end user
  special_account TEXT REFERENCES bank_accounts(id),
  interest_rate   NUMERIC(9,6),
  request_no      TEXT,
  request_date    DATE,
  receiver        TEXT,
  purpose         TEXT,
  record_type     TEXT NOT NULL DEFAULT 'ACTUAL' CHECK (record_type IN ('ACTUAL','BALANCE')),
  status          TEXT NOT NULL DEFAULT 'RECORDED' CHECK (status IN ('RECORDED','PAYMENT_REQUESTED','REVERSED')),
  bank_line_id    BIGINT REFERENCES bank_statement_lines(id),  -- the credit on the bank statement it was matched to
  payment_request_id INT,                              -- loans given: the Treasury payment that disbursed it
  journal         TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX debt_disb_tranche_idx ON debt_disbursements (tranche_id, value_date);

CREATE SEQUENCE debt_invoice_seq;
CREATE TABLE debt_obligations (
  id              SERIAL PRIMARY KEY,
  tranche_id      INT NOT NULL REFERENCES debt_tranches(id) ON DELETE CASCADE,
  side            TEXT NOT NULL DEFAULT 'BORROWING' CHECK (side IN ('BORROWING','LENDING')),
  revision_id     INT REFERENCES debt_revisions(id),
  current         BOOLEAN NOT NULL DEFAULT TRUE,     -- false once superseded by a later revision
  period_from     DATE,
  period_to       DATE,
  due_date        DATE NOT NULL,
  principal       NUMERIC(20,2) NOT NULL DEFAULT 0,  -- tranche currency, calculated (or entered)
  interest        NUMERIC(20,2) NOT NULL DEFAULT 0,
  fees            NUMERIC(20,2) NOT NULL DEFAULT 0,
  waived          NUMERIC(20,2) NOT NULL DEFAULT 0,  -- interest or fees waived in the period
  rate_tranche_pool NUMERIC(20,8),
  repayment_currency TEXT,
  rate_payment_tranche NUMERIC(20,8),                -- payment currency per tranche currency unit
  invoice_no      TEXT,                              -- billing information
  invoice_date    DATE,
  billed_principal NUMERIC(20,2),
  billed_interest NUMERIC(20,2),
  billed_fees     NUMERIC(20,2),
  billing_source  TEXT CHECK (billing_source IN ('PAPER','FILE','ISSUED')),
  calc_note       TEXT,
  manual          BOOLEAN NOT NULL DEFAULT FALSE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX debt_obl_due_idx ON debt_obligations (due_date) WHERE current;
CREATE INDEX debt_obl_tranche_idx ON debt_obligations (tranche_id, side, current);

CREATE TABLE debt_obligation_fees (
  obligation_id   INT NOT NULL REFERENCES debt_obligations(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL
);

-- the Treasury payment: debt service to a lender, a call on a guarantee, a disbursement of a loan given
CREATE SEQUENCE debt_pr_seq;
CREATE TABLE debt_payment_requests (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  purpose         TEXT NOT NULL CHECK (purpose IN ('DEBT_SERVICE','GUARANTEE_CALL','LOAN_DISBURSEMENT')),
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id),
  obligation_id   INT REFERENCES debt_obligations(id),
  tranche_id      INT REFERENCES debt_tranches(id),
  currency        TEXT NOT NULL,                     -- currency paid
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  principal       NUMERIC(20,2) NOT NULL DEFAULT 0,  -- tranche currency components
  interest        NUMERIC(20,2) NOT NULL DEFAULT 0,
  fees            NUMERIC(20,2) NOT NULL DEFAULT 0,
  fx_rate         NUMERIC(20,6) NOT NULL,            -- SYP per unit of the currency paid
  amount_syp      NUMERIC(20,2) NOT NULL,
  debit_account   TEXT NOT NULL REFERENCES bank_accounts(id),
  beneficiary_name TEXT NOT NULL,
  beneficiary_iban TEXT NOT NULL,
  value_date      DATE NOT NULL,
  note            TEXT,
  status          TEXT NOT NULL DEFAULT 'PREPARED' CHECK (status IN ('PREPARED','AUTHORISED','SENDING','SEND_FAILED','SETTLED','REJECTED','DECLINED','CANCELLED')),
  prepared_by     TEXT NOT NULL,
  prepared_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  decision_reason TEXT,
  signature       TEXT,
  signed_payload  TEXT,
  end_to_end_id   TEXT,
  cbs_reason      TEXT,
  sent_at         TIMESTAMPTZ,
  settled_at      TIMESTAMPTZ,
  journal         TEXT
);
-- each budget line the payment is charged to (funds reserved from preparation)
CREATE TABLE debt_payment_request_lines (
  request_id      INT NOT NULL REFERENCES debt_payment_requests(id) ON DELETE CASCADE,
  component       TEXT NOT NULL CHECK (component IN ('PRINCIPAL','INTEREST','FEES','CALL','DISBURSEMENT')),
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  amount_syp      NUMERIC(20,2) NOT NULL CHECK (amount_syp >= 0),
  PRIMARY KEY (request_id, component)
);

CREATE SEQUENCE debt_pay_seq;
CREATE TABLE debt_payments (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  obligation_id   INT NOT NULL REFERENCES debt_obligations(id),
  value_date      DATE NOT NULL,                     -- payment value date
  type            TEXT NOT NULL CHECK (type IN ('PAID','RESCHEDULED','WRITTEN_OFF')),
  principal       NUMERIC(20,2) NOT NULL DEFAULT 0,  -- tranche currency
  interest        NUMERIC(20,2) NOT NULL DEFAULT 0,
  fees            NUMERIC(20,2) NOT NULL DEFAULT 0,
  currency        TEXT NOT NULL,                     -- currency paid
  amount          NUMERIC(20,2) NOT NULL,            -- amount paid in that currency
  amount_syp      NUMERIC(20,2) NOT NULL DEFAULT 0,
  po_no           TEXT,                              -- payment order number and date
  po_date         DATE,
  bank_account    TEXT,                              -- account paid from (borrowing) or paid into (lending)
  request_id      INT REFERENCES debt_payment_requests(id),
  bank_line_id    BIGINT REFERENCES bank_statement_lines(id),
  note            TEXT,
  journal         TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX debt_payments_obl_idx ON debt_payments (obligation_id);

-- arrears registered with the accounts
CREATE TABLE debt_arrears (
  id              SERIAL PRIMARY KEY,
  obligation_id   INT NOT NULL REFERENCES debt_obligations(id),
  as_of           DATE NOT NULL,
  days_overdue    INT NOT NULL,
  principal       NUMERIC(20,2) NOT NULL,
  interest        NUMERIC(20,2) NOT NULL,
  fees            NUMERIC(20,2) NOT NULL,
  amount_syp      NUMERIC(20,2) NOT NULL,
  registered_by   TEXT NOT NULL,
  registered_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (obligation_id, as_of)
);

-- calls on guarantees: requested by the beneficiary's lender / beneficiary, verified by the DMD, paid by the Treasury
CREATE SEQUENCE debt_call_seq;
CREATE TABLE debt_guarantee_calls (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id),
  obligation_id   INT REFERENCES debt_obligations(id),
  requested_on    DATE NOT NULL,
  currency        TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  reason          TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','VERIFIED','REJECTED','PAID')),
  recorded_by     TEXT NOT NULL,
  verified_by     TEXT,
  verified_at     TIMESTAMPTZ,
  decision_reason TEXT,
  request_id      INT REFERENCES debt_payment_requests(id),
  recovery_obligation_id INT REFERENCES debt_obligations(id)  -- what the beneficiary now owes the government
);

-- aid received outside the Treasury (in kind, paid directly by the donor): memorandum items
CREATE TABLE debt_aid_memo (
  id              SERIAL PRIMARY KEY,
  instrument_id   INT REFERENCES debt_instruments(id),
  donor           TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('IN_KIND','DIRECT_PAYMENT','TECHNICAL_ASSISTANCE')),
  value_date      DATE NOT NULL,
  description     TEXT NOT NULL,
  ministry_id     TEXT REFERENCES orgs(id),
  currency        TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL CHECK (amount > 0),
  amount_syp      NUMERIC(20,2) NOT NULL,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- assets acquired or built with aid money, as reported by the beneficiary entity
CREATE TABLE debt_aid_asset_reports (
  id              SERIAL PRIMARY KEY,
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id),
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  as_of           DATE NOT NULL,
  value_syp       NUMERIC(20,2) NOT NULL CHECK (value_syp >= 0),
  note            TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- the accounts receivable side: expected disbursements from lenders, instalments invoiced to loanees,
-- recoveries of guarantee calls
CREATE TABLE debt_receivables (
  id              SERIAL PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('EXPECTED_DISBURSEMENT','LOAN_INSTALMENT','GUARANTEE_RECOVERY')),
  instrument_id   INT NOT NULL REFERENCES debt_instruments(id),
  drawdown_id     INT REFERENCES debt_drawdowns(id),
  obligation_id   INT REFERENCES debt_obligations(id),
  due_date        DATE NOT NULL,
  currency        TEXT NOT NULL,
  amount          NUMERIC(20,2) NOT NULL,
  received        NUMERIC(20,2) NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PARTLY_RECEIVED','RECEIVED','SUPERSEDED')),
  transferred_by  TEXT NOT NULL,
  transferred_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX debt_receivables_dd_uq ON debt_receivables (drawdown_id) WHERE drawdown_id IS NOT NULL;
CREATE UNIQUE INDEX debt_receivables_obl_uq ON debt_receivables (obligation_id) WHERE obligation_id IS NOT NULL;

-- annual borrowing ceilings set by the budget law
CREATE TABLE debt_ceilings (
  year            INT NOT NULL,
  category        TEXT NOT NULL CHECK (category IN ('EXTERNAL','DOMESTIC','GUARANTEES')),
  amount_syp      NUMERIC(20,2) NOT NULL CHECK (amount_syp >= 0),
  law_ref         TEXT,
  set_by          TEXT NOT NULL,
  set_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (year, category)
);

-- macro-economic figures used for the indicators (GDP, exports, revenue, reserves)
CREATE TABLE debt_macro (
  year            INT PRIMARY KEY,
  gdp             NUMERIC(24,2) NOT NULL CHECK (gdp > 0),
  exports         NUMERIC(24,2) NOT NULL CHECK (exports >= 0),
  revenue         NUMERIC(24,2) NOT NULL CHECK (revenue >= 0),
  reserves        NUMERIC(24,2) NOT NULL CHECK (reserves >= 0),  -- in SYP equivalent
  source          TEXT NOT NULL,
  set_by          TEXT NOT NULL,
  set_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- forecasts sent to the Budget Directorate for the coming budget
CREATE TABLE debt_budget_proposals (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('INTEREST','PRINCIPAL','FEES','GUARANTEE_CALLS','ONLENDING_OUT','ONLENDING_IN','AID_INFLOW','LOAN_INFLOW')),
  economic        TEXT,
  amount_syp      NUMERIC(20,2) NOT NULL,
  basis           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'SENT' CHECK (status IN ('SENT','ACCEPTED','RETURNED','SUPERSEDED')),
  sent_by         TEXT NOT NULL,
  sent_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by      TEXT,
  decided_at      TIMESTAMPTZ,
  accepted_amount NUMERIC(20,2),
  decision_reason TEXT
);

-- debt service, calls and loan disbursements authorised by the Treasury reserve their budget lines
CREATE OR REPLACE FUNCTION line_reserved(line TEXT, exclude_doc INT DEFAULT -1) RETURNS NUMERIC LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(d.amount) FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                    WHERE d.budget_line_id = line AND d.id <> exclude_doc
                      AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                      AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE'))), 0)
       + COALESCE((SELECT SUM(k.amount) FROM commitments k WHERE k.budget_line_id = line AND k.status IN ('PENDING_VISA','ACTIVE')), 0)
       + COALESCE((SELECT SUM(i.amount) FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no
                    WHERE i.budget_line_id = line AND r.status = 'APPROVED' AND l.included AND i.kind IN ('EARNING','EMPLOYER')), 0)
       + COALESCE((SELECT SUM(l.pension + l.lump_sums) FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id
                    WHERE r.budget_line_id = line AND r.status = 'APPROVED' AND l.included), 0)
       + COALESCE((SELECT SUM(x.amount_syp) FROM debt_payment_request_lines x JOIN debt_payment_requests p ON p.id = x.request_id
                    WHERE x.budget_line_id = line AND p.status IN ('PREPARED','AUTHORISED','SENDING','SEND_FAILED','SETTLED')), 0)
$$;

-- bank reconciliation also matches debt payments (debits) and disbursements received (credits)
