-- Cash management and the Treasury Single Account, stage 6 of the remaining build (FP 5).

-- FP 5.1.1: the monthly expenditure plan of each budget classification (budget line): planned commitments
-- (funds requirement) and planned cash expenditure (cash requirement) for 12 months. Classifications for
-- overseas transactions are planned in their currency and recorded in local currency at the rate of the day
-- the plan was compiled.
CREATE TABLE expenditure_plans (
  budget_line_id  TEXT NOT NULL REFERENCES budget_lines(id),
  month           INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  funds           NUMERIC(20,2) NOT NULL CHECK (funds >= 0),   -- local currency (SYP)
  cash            NUMERIC(20,2) NOT NULL CHECK (cash >= 0),    -- local currency (SYP)
  fc_currency     TEXT CHECK (fc_currency ~ '^[A-Z]{3}$'),
  fc_funds        NUMERIC(20,2),
  fc_cash         NUMERIC(20,2),
  fx_rate         NUMERIC(20,8),
  rate_date       DATE,
  updated_by      INT NOT NULL REFERENCES users(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (budget_line_id, month)
);

-- FP 5.1.3: monthly revenue forecasts by revenue classification, from each governorate treasury, the Revenue
-- Department and the Central Treasury; the controlling bank account is the TSA unless changed; receipts from
-- overseas (grants, borrowing) in their currency and in local currency.
CREATE TABLE revenue_forecasts (
  id              SERIAL PRIMARY KEY,
  year            INT NOT NULL,
  source          TEXT NOT NULL CHECK (source IN ('GOVERNORATE','REVENUE_DEPT','CENTRAL_TREASURY')),
  governorate     TEXT REFERENCES governorates(code),
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  month           INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  amount          NUMERIC(20,2) NOT NULL CHECK (amount >= 0),  -- local currency (SYP)
  fc_currency     TEXT CHECK (fc_currency ~ '^[A-Z]{3}$'),
  fc_amount       NUMERIC(20,2),
  fx_rate         NUMERIC(20,8),
  bank_account    TEXT NOT NULL REFERENCES bank_accounts(id),
  updated_by      INT NOT NULL REFERENCES users(id),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((source = 'GOVERNORATE') = (governorate IS NOT NULL))
);
CREATE UNIQUE INDEX revenue_forecasts_key ON revenue_forecasts (year, source, COALESCE(governorate, '-'), revenue_code, month);

-- FP 5.3.5: year-end rollover – the bank accounts' balances become the new year's opening balances; plans and
-- forecasts copied at the user's discretion. One database keyed by fiscal year; nothing is deleted.
CREATE TABLE cash_years (
  year            INT PRIMARY KEY,
  rolled_by       INT NOT NULL REFERENCES users(id),
  rolled_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  result          JSONB NOT NULL
);
CREATE TABLE bank_opening_balances (
  year            INT NOT NULL,
  account_id      TEXT NOT NULL REFERENCES bank_accounts(id),
  balance         NUMERIC(20,2) NOT NULL,
  PRIMARY KEY (year, account_id)
);

-- Monthly cash actuals of past years taken over from the legacy systems (data migration), by ministry and
-- economic category: with the live payments they train the cash-flow forecasting model and keep five years
-- of plan-against-actual history.
CREATE TABLE cash_history (
  year            INT NOT NULL,
  ministry_id     TEXT NOT NULL REFERENCES orgs(id),
  category        TEXT NOT NULL CHECK (category ~ '^[0-9]{2}$'),   -- economic category (GFSM 2014)
  month           INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  cash            NUMERIC(20,2) NOT NULL CHECK (cash >= 0),
  source          TEXT NOT NULL DEFAULT 'IMPORT',
  PRIMARY KEY (year, ministry_id, category, month)
);
