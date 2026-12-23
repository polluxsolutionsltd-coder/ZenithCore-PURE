-- Stage 9 (GS 1.5.x, 1.6.1, IN 1.1.16): system-wide requirements.

/* ---------- sessions, workstations, access log, change capture (GS 1.5.10) ---------- */

CREATE TABLE sessions (
  sid             TEXT PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id),
  workstation     TEXT,
  ip              TEXT,
  remote          BOOLEAN NOT NULL DEFAULT FALSE,
  method          TEXT NOT NULL DEFAULT 'PASSWORD' CHECK (method IN ('PASSWORD','SSO')),
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at        TIMESTAMPTZ,
  end_reason      TEXT
);
CREATE INDEX sessions_user_idx ON sessions (user_id, started_at DESC);

CREATE TABLE workstations (
  id              TEXT PRIMARY KEY,                -- the identifier the browser keeps, or the address when it sends none
  first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_ip         TEXT,
  label           TEXT,
  failed_in_row   INT NOT NULL DEFAULT 0,
  locked_at       TIMESTAMPTZ,
  locked_reason   TEXT,
  unlocked_by     TEXT,
  unlocked_at     TIMESTAMPTZ
);

CREATE TABLE access_log (
  id              BIGSERIAL PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id         INT,
  username        TEXT,
  role            TEXT,
  workstation     TEXT,
  ip              TEXT,
  method          TEXT NOT NULL,
  path            TEXT NOT NULL,
  function        TEXT NOT NULL,                  -- the route, e.g. /api/commitments/:id
  module          TEXT NOT NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('VIEW','ADD','MODIFY','DELETE','SIGN_IN')),
  status          INT NOT NULL,
  ms              INT,
  correlation_id  TEXT
);
CREATE INDEX access_log_ts_idx ON access_log (ts);
CREATE INDEX access_log_user_idx ON access_log (username, ts DESC);

CREATE TABLE data_changes (
  id              BIGSERIAL PRIMARY KEY,
  ts              TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  table_name      TEXT NOT NULL,
  row_key         TEXT,
  op              TEXT NOT NULL CHECK (op IN ('ADD','MODIFY','DELETE')),
  before          JSONB,
  after           JSONB,
  actor           TEXT NOT NULL,
  ip              TEXT,
  workstation     TEXT,
  function        TEXT,
  correlation_id  TEXT
);
CREATE INDEX data_changes_ts_idx ON data_changes (ts);
CREATE INDEX data_changes_row_idx ON data_changes (table_name, row_key);

-- who, where and through which function: set by the application in each transaction (zc.ctx)
CREATE FUNCTION zc_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ctx JSONB := COALESCE(NULLIF(current_setting('zc.ctx', true), '')::jsonb, '{}'::jsonb);
  o JSONB; n JSONB; b JSONB := NULL; a JSONB := NULL; k TEXT; v JSONB;
BEGIN
  -- masking a training copy (IN 1.1.16) must not copy the personal values it removes into the trail
  IF current_setting('zc.masking', true) = 'on' THEN IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW; END IF;
  IF TG_OP IN ('UPDATE','DELETE') THEN o := to_jsonb(OLD); END IF;
  IF TG_OP IN ('UPDATE','INSERT') THEN n := to_jsonb(NEW); END IF;
  IF TG_OP = 'UPDATE' THEN
    b := '{}'::jsonb; a := '{}'::jsonb;
    FOR k, v IN SELECT * FROM jsonb_each(n) LOOP
      IF (o -> k) IS DISTINCT FROM v THEN b := b || jsonb_build_object(k, o -> k); a := a || jsonb_build_object(k, v); END IF;
    END LOOP;
    IF a = '{}'::jsonb THEN RETURN NEW; END IF;
  ELSIF TG_OP = 'INSERT' THEN a := n; ELSE b := o; END IF;
  -- secrets are never copied into the trail
  b := b - ARRAY['password_hash','totp_secret','recovery_codes','private_key_enc','key_hash','previous_key_hash','secret_enc','token_hash','key_enc'];
  a := a - ARRAY['password_hash','totp_secret','recovery_codes','private_key_enc','key_hash','previous_key_hash','secret_enc','token_hash','key_enc'];
  INSERT INTO data_changes (table_name, row_key, op, before, after, actor, ip, workstation, function, correlation_id)
  VALUES (TG_TABLE_NAME, COALESCE(n ->> 'id', o ->> 'id', n ->> 'ref', o ->> 'ref', n ->> 'code', o ->> 'code', n ->> 'key', o ->> 'key'),
          CASE TG_OP WHEN 'INSERT' THEN 'ADD' WHEN 'UPDATE' THEN 'MODIFY' ELSE 'DELETE' END, b, a,
          COALESCE(ctx ->> 'actor', 'system'), ctx ->> 'ip', ctx ->> 'workstation', ctx ->> 'function', ctx ->> 'correlation');
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- tables not captured: the logs themselves, high-volume technical tables and transient state
CREATE TABLE zc_capture_excluded (table_name TEXT PRIMARY KEY);
INSERT INTO zc_capture_excluded VALUES ('audit_log'),('data_changes'),('access_log'),('sessions'),('workstations'),('notifications'),('outbound_messages'),
  ('schema_migrations'),('integration_messages'),('sso_states'),('print_log'),('zc_capture_excluded'),('webhook_deliveries'),('system_state'),
  -- generated in bulk from records that are themselves captured, or holding file content
  ('regional_batch_records'),('local_ledger_entries'),('ledger_entries'),('gl_archives'),('hr_document_pages'),('migration_rows'),
  ('payroll_run_lines'),('payroll_run_items'),('pension_run_lines'),('depreciation_lines'),('att_clockings'),('budget_line_totals'),('cash_history'),('password_history');

/** Attaches the capture trigger to every table that has none yet (also run after later migrations). */
CREATE FUNCTION zc_capture_all() RETURNS INT LANGUAGE plpgsql AS $$
DECLARE t TEXT; n INT := 0;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
            WHERE s.nspname = current_schema() AND c.relkind = 'r'
              AND c.relname NOT IN (SELECT table_name FROM zc_capture_excluded)
              AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = c.oid AND g.tgname = 'zc_capture') LOOP
    EXECUTE format('CREATE TRIGGER zc_capture AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION zc_capture()', t);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- the trails are read-only: no one, administrators included, can change or delete an entry
CREATE FUNCTION zc_read_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'access_log' AND TG_OP = 'DELETE' AND current_setting('zc.retention', true) = 'on' THEN RETURN OLD; END IF;
  -- a masked training or test copy starts with empty trails (they hold production's personal data);
  -- never on a database marked as production
  IF current_setting('zc.masking', true) = 'on' AND NOT EXISTS (SELECT 1 FROM system_state WHERE key = 'environment' AND value = 'production') THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'zc:audit.read_only';
END $$;
CREATE TRIGGER audit_log_read_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION zc_read_only();
CREATE TRIGGER data_changes_read_only BEFORE UPDATE OR DELETE ON data_changes FOR EACH ROW EXECUTE FUNCTION zc_read_only();
CREATE TRIGGER access_log_read_only BEFORE UPDATE OR DELETE ON access_log FOR EACH ROW EXECUTE FUNCTION zc_read_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION zc_read_only();
CREATE TRIGGER data_changes_no_truncate BEFORE TRUNCATE ON data_changes FOR EACH STATEMENT EXECUTE FUNCTION zc_read_only();
CREATE TRIGGER access_log_no_truncate BEFORE TRUNCATE ON access_log FOR EACH STATEMENT EXECUTE FUNCTION zc_read_only();

/* ---------- single sign-on (GS 1.5.3) ---------- */

ALTER TABLE users ADD COLUMN sso_subject TEXT UNIQUE;
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN mobile TEXT;
ALTER TABLE users ADD COLUMN notify_email BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN notify_sms BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE sso_states (
  state           TEXT PRIMARY KEY,
  verifier        TEXT NOT NULL,
  nonce           TEXT NOT NULL,
  workstation     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* ---------- messaging templates (GS 1.5.6) ---------- */

CREATE TABLE message_templates (
  id              SERIAL PRIMARY KEY,
  event           TEXT NOT NULL,                   -- a notification key, e.g. document.awaiting_visa
  channel         TEXT NOT NULL CHECK (channel IN ('EMAIL','SMS')),
  lang            TEXT NOT NULL CHECK (lang IN ('ar','en','fr')),
  subject         TEXT,
  body            TEXT NOT NULL,
  attach_form     TEXT,                            -- the printed form attached to an e-mail (e.g. payment-request)
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (event, channel, lang)
);
ALTER TABLE outbound_messages ADD COLUMN attachments JSONB NOT NULL DEFAULT '[]';
ALTER TABLE outbound_messages ADD COLUMN template_id INT REFERENCES message_templates(id);
ALTER TABLE outbound_messages ADD COLUMN user_id INT REFERENCES users(id);

/* ---------- PKI: RSA signatures and the certificate register (GS 1.5.14) ---------- */

CREATE TABLE pki_ca (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  cert_pem        TEXT NOT NULL,
  key_enc         TEXT NOT NULL,                   -- AES-256-GCM, sandbox CA only; production uses the national CA
  serial_next     BIGINT NOT NULL DEFAULT 1000,
  crl_number      INT NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE user_keys ADD COLUMN certificate TEXT;
ALTER TABLE user_keys ADD COLUMN cert_serial TEXT;
ALTER TABLE user_keys ADD COLUMN not_after TIMESTAMPTZ;

CREATE TABLE user_key_history (
  fingerprint     TEXT PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id),
  algorithm       TEXT NOT NULL,
  public_key      TEXT NOT NULL,
  certificate     TEXT,
  retired_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  reason          TEXT NOT NULL
);

CREATE TABLE certificates (
  id              SERIAL PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('USER_SIGNING','TLS','VPN','DOT1X','PARTNER','OTHER')),
  subject         TEXT NOT NULL,
  owner           TEXT NOT NULL,                   -- the unit responsible for it
  serial          TEXT NOT NULL,
  issuer          TEXT NOT NULL,
  not_before      TIMESTAMPTZ NOT NULL,
  not_after       TIMESTAMPTZ NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ACTIVE','REVOKED','SUPERSEDED')),
  cert_pem        TEXT NOT NULL,
  sha256          TEXT NOT NULL,
  user_id         INT REFERENCES users(id),
  replaced_by     INT REFERENCES certificates(id),
  revoked_at      TIMESTAMPTZ,
  revoked_reason  TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (issuer, serial)
);

/* ---------- electronic document management (GS 1.5.13) ---------- */

CREATE TABLE edm_documents (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,            -- EDM-2026-000123
  object_id       TEXT NOT NULL,                   -- the object on the content server
  sha256          TEXT NOT NULL,
  filename        TEXT NOT NULL,
  mime            TEXT NOT NULL,
  size            INT NOT NULL,
  title           TEXT NOT NULL,
  doc_type        TEXT NOT NULL CHECK (doc_type IN ('INVOICE','LPO','CONTRACT','BILL','SANCTION','RECEIPT','PAYMENT','WARRANT','CORRESPONDENCE','OTHER')),
  doc_date        DATE NOT NULL,
  year            INT NOT NULL,
  month           INT NOT NULL,
  ministry_id     TEXT REFERENCES orgs(id),
  department      TEXT,
  entity          TEXT,                            -- the transaction it belongs to: commitment, contract, invoice, document ...
  entity_ref      TEXT,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  scanned         BOOLEAN NOT NULL DEFAULT FALSE,
  uploaded_by     INT NOT NULL REFERENCES users(id),
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX edm_entity_idx ON edm_documents (entity, entity_ref);
CREATE INDEX edm_meta_idx ON edm_documents (year, month, doc_type, ministry_id);

/* ---------- service desk (GS 1.6.1) ---------- */

CREATE TABLE sd_groups (
  code            TEXT PRIMARY KEY,
  name_en TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  members         TEXT[] NOT NULL DEFAULT '{}',    -- usernames
  lead            TEXT                             -- escalations go to the lead
);

CREATE TABLE sd_tickets (
  id              SERIAL PRIMARY KEY,
  ref             TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('INCIDENT','REQUEST')),
  requester_id    INT NOT NULL REFERENCES users(id),
  module          TEXT NOT NULL,
  category        TEXT NOT NULL,
  impact          TEXT NOT NULL CHECK (impact IN ('HIGH','MEDIUM','LOW')),
  urgency         TEXT NOT NULL CHECK (urgency IN ('HIGH','MEDIUM','LOW')),
  priority        TEXT NOT NULL CHECK (priority IN ('P1','P2','P3','P4')),
  subject         TEXT NOT NULL,
  description     TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('NEW','ASSIGNED','IN_PROGRESS','WAITING','RESOLVED','CLOSED')),
  group_code      TEXT NOT NULL REFERENCES sd_groups(code),
  assignee        TEXT,
  response_due    TIMESTAMPTZ NOT NULL,
  resolve_due     TIMESTAMPTZ NOT NULL,
  responded_at    TIMESTAMPTZ,
  resolved_at     TIMESTAMPTZ,
  closed_at       TIMESTAMPTZ,
  escalation      INT NOT NULL DEFAULT 0,
  reminded_at     TIMESTAMPTZ,
  resolution      TEXT,
  kb_article      INT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX sd_tickets_status_idx ON sd_tickets (status, resolve_due);

CREATE TABLE sd_events (
  id              SERIAL PRIMARY KEY,
  ticket_id       INT NOT NULL REFERENCES sd_tickets(id),
  ts              TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor           TEXT NOT NULL,
  kind            TEXT NOT NULL,
  note            TEXT,
  status          TEXT,
  public          BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE kb_articles (
  id              SERIAL PRIMARY KEY,
  module          TEXT NOT NULL,
  title_en TEXT NOT NULL, title_ar TEXT NOT NULL, title_fr TEXT NOT NULL,
  body_en TEXT NOT NULL, body_ar TEXT NOT NULL, body_fr TEXT NOT NULL,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  published       BOOLEAN NOT NULL DEFAULT TRUE,
  views           INT NOT NULL DEFAULT 0,
  helpful         INT NOT NULL DEFAULT 0,
  deflected       INT NOT NULL DEFAULT 0,          -- users who found their answer instead of raising a ticket
  updated_by      TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* ---------- backward mapping of codes (GS 1.5.8) ---------- */

CREATE TABLE code_maps (
  id              SERIAL PRIMARY KEY,
  segment         TEXT NOT NULL CHECK (segment IN ('REVENUE','ECONOMIC','FUNCTIONAL','PROGRAMME','FUND','ORG','ACCOUNT')),
  year            INT NOT NULL,                    -- the year of the current code
  code            TEXT,                            -- NULL when the old code was excluded
  previous_code   TEXT NOT NULL,                   -- the code in year - 1
  kind            TEXT NOT NULL CHECK (kind IN ('RENAMED','SPLIT','MERGED','EXCLUDED')),
  share           NUMERIC(7,4) NOT NULL DEFAULT 1 CHECK (share > 0 AND share <= 1),
  note            TEXT,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (segment, year, code, previous_code)
);
INSERT INTO code_maps (segment, year, code, previous_code, kind, note, created_by)
  SELECT 'REVENUE', m.year, m.code, m.previous_code, 'RENAMED', m.note, COALESCE(u.username, 'system') FROM revenue_code_map m LEFT JOIN users u ON u.id = m.created_by;
DROP TABLE revenue_code_map;

/* ---------- interoperability (GS 1.5.5) ---------- */

CREATE TABLE interfaces (
  code            TEXT PRIMARY KEY,
  name_en TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  counterpart     TEXT NOT NULL,
  direction       TEXT NOT NULL CHECK (direction IN ('IN','OUT','BOTH')),
  protocol        TEXT NOT NULL,
  standard        TEXT,
  endpoints       TEXT[] NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL CHECK (status IN ('LIVE','SANDBOX_TESTED','READY','AWAITING_COUNTERPART')),
  notes           TEXT
);

CREATE TABLE webhook_subscriptions (
  id              SERIAL PRIMARY KEY,
  client_id       TEXT NOT NULL,                   -- api_clients.id
  events          TEXT[] NOT NULL,                 -- e.g. reference.*, payment.settled
  url             TEXT NOT NULL,
  secret_enc      TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE webhook_deliveries (
  id              BIGSERIAL PRIMARY KEY,
  subscription_id INT NOT NULL REFERENCES webhook_subscriptions(id),
  event           TEXT NOT NULL,
  payload         JSONB NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('QUEUED','SENT','FAILED')),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error      TEXT,
  sent_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* small persistent markers for background jobs (e.g. the last change already announced to partners) */
CREATE TABLE system_state (
  key             TEXT PRIMARY KEY,
  value           TEXT NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* ---------- calendar feeds (GS 1.5.7) ---------- */

CREATE TABLE calendar_feeds (
  user_id         INT PRIMARY KEY REFERENCES users(id),
  token_hash      TEXT NOT NULL UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

/* ---------- masking and access reviews (IN 1.1.16) ---------- */

CREATE TABLE masking_runs (
  id              SERIAL PRIMARY KEY,
  run_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  run_by          TEXT NOT NULL,
  target          TEXT NOT NULL,                   -- the database masked (never production)
  tables          JSONB NOT NULL,                  -- table -> rows masked
  verified        BOOLEAN NOT NULL,
  findings        JSONB NOT NULL DEFAULT '[]'
);

CREATE TABLE access_reviews (
  id              SERIAL PRIMARY KEY,
  scope           TEXT NOT NULL CHECK (scope IN ('BACKUP','USERS')),
  period          TEXT NOT NULL,                   -- e.g. 2026-Q4
  reviewer_id     INT NOT NULL REFERENCES users(id),
  accounts        JSONB NOT NULL,                  -- [{account, access, decision: KEEP|REVOKE, note}]
  findings        TEXT,
  next_due        DATE NOT NULL,
  signature       TEXT NOT NULL,
  signed_payload  TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

SELECT zc_capture_all();
