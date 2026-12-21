-- Revenue, stage 1 of the remaining build (FP 3.2.2, 3.3.3, 3.4.5).
--
--  * Fee services and the certificates or licences issued for them (FP 3.2.2): each government
--    service with an administrative fee is defined with its non-tax revenue code, fee and the
--    document it gives (certificate or licence, with or without an expiry). Once the fee is paid
--    on an official receipt, the document is issued once for that receipt, carries a code anyone
--    can check, and is printed, emailed or sent by SMS.
--  * Outbound messages: emails and SMS go through a queue, sent by the government gateways
--    (HTTP adapters); retried with back-off; in the demonstration a sandbox stands in.
--  * Revenue fiscal years (FP 3.3.3): the next year is opened with the control-account balances
--    carried forward while the previous year stays open for late postings; once its postings are
--    complete the administrator closes it, and from then on the database refuses any change to
--    the revenue book of a closed year (view and report only).
--  * Districts below governorates, with the tax offices they hold (FP 3.4.5).

CREATE TABLE fee_services (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z0-9-]{3,20}$'),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  revenue_code    TEXT NOT NULL REFERENCES revenue_codes(code),
  fee             NUMERIC(20,2) NOT NULL CHECK (fee > 0),
  document_kind   TEXT NOT NULL CHECK (document_kind IN ('CERTIFICATE','LICENCE')),
  validity_months INT CHECK (validity_months IS NULL OR validity_months BETWEEN 1 AND 120),
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE SEQUENCE fee_document_seq START 1000;
CREATE TABLE fee_documents (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  service_code    TEXT NOT NULL REFERENCES fee_services(code),
  receipt_ref     TEXT NOT NULL UNIQUE REFERENCES receipts(ref),
  holder_name     TEXT NOT NULL,
  holder_id       TEXT,
  holder_tin      TEXT REFERENCES taxpayers(tin),
  phone           TEXT,
  email           TEXT,
  details         TEXT,
  issued_on       DATE NOT NULL,
  valid_until     DATE,
  verify_code     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED','REVOKED')),
  revoke_reason   TEXT,
  revoked_by      TEXT,
  revoked_at      TIMESTAMPTZ,
  office_id       TEXT NOT NULL REFERENCES orgs(id),
  issued_by       TEXT NOT NULL,
  issued_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE outbound_messages (
  id              SERIAL PRIMARY KEY,
  channel         TEXT NOT NULL CHECK (channel IN ('EMAIL','SMS')),
  recipient       TEXT NOT NULL,
  subject         TEXT,
  body            TEXT NOT NULL,
  entity          TEXT,
  entity_ref      TEXT,
  status          TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','FAILED')),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error      TEXT,
  provider        TEXT,
  provider_ref    TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at         TIMESTAMPTZ
);
CREATE INDEX outbound_messages_due_idx ON outbound_messages (next_attempt_at) WHERE status = 'QUEUED';

CREATE TABLE districts (
  code            TEXT PRIMARY KEY CHECK (code ~ '^[A-Z]{3}-[0-9]{2}$'),
  governorate     TEXT NOT NULL REFERENCES governorates(code),
  name_en         TEXT NOT NULL,
  name_ar         TEXT NOT NULL,
  name_fr         TEXT NOT NULL,
  seat_en         TEXT,
  seat_ar         TEXT,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  CHECK (substr(code, 1, 3) = governorate)
);
ALTER TABLE tax_offices ADD COLUMN district TEXT REFERENCES districts(code);

CREATE TABLE revenue_years (
  year            INT PRIMARY KEY CHECK (year BETWEEN 2000 AND 2100),
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  opened_by       TEXT NOT NULL,
  opened_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  carried         JSONB,                       -- what the rollover carried (reference data counts)
  closed_by       TEXT,
  closed_at       TIMESTAMPTZ,
  close_note      TEXT,
  close_checks    JSONB
);
CREATE TABLE revenue_year_balances (
  year            INT NOT NULL REFERENCES revenue_years(year),
  account_code    TEXT NOT NULL REFERENCES revenue_control_accounts(code),
  opening         NUMERIC(20,2) NOT NULL,
  final           BOOLEAN NOT NULL DEFAULT FALSE,  -- provisional until the previous year is closed
  closing         NUMERIC(20,2),
  PRIMARY KEY (year, account_code)
);

-- the revenue book of a closed year cannot change (FP 3.3.3)
CREATE FUNCTION revenue_year_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND EXISTS (SELECT 1 FROM revenue_years WHERE year = EXTRACT(YEAR FROM OLD.value_date)::int AND status = 'CLOSED') THEN
    RAISE EXCEPTION 'zc:revenue.year_closed';
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') AND EXISTS (SELECT 1 FROM revenue_years WHERE year = EXTRACT(YEAR FROM NEW.value_date)::int AND status = 'CLOSED') THEN
    RAISE EXCEPTION 'zc:revenue.year_closed';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revenue_entries_year_guard BEFORE INSERT OR UPDATE OR DELETE ON revenue_entries FOR EACH ROW EXECUTE FUNCTION revenue_year_guard();
