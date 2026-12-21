-- RFP 2.18: offline devices and their queues (sync dashboard), and the exception queue where an
-- offline item the server refused – or the user discarded – is kept with both versions for review.
CREATE TABLE offline_devices (
  user_id         INT NOT NULL REFERENCES users(id),
  device_id       TEXT NOT NULL CHECK (length(device_id) BETWEEN 4 AND 80),
  pending         INT NOT NULL DEFAULT 0,
  oldest_queued_at TIMESTAMPTZ,
  sent_total      INT NOT NULL DEFAULT 0,
  failed_total    INT NOT NULL DEFAULT 0,
  last_sync_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_agent      TEXT,
  PRIMARY KEY (user_id, device_id)
);
CREATE TABLE offline_exceptions (
  id              SERIAL PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id),
  device_id       TEXT NOT NULL,
  client_ref      TEXT NOT NULL,
  path            TEXT NOT NULL,
  body            JSONB NOT NULL,          -- the version captured offline
  server_version  JSONB,                   -- what the server holds for the same reference, if anything
  error           TEXT NOT NULL,
  reason          TEXT NOT NULL CHECK (reason IN ('REFUSED','DISCARDED')),
  captured_at     TIMESTAMPTZ NOT NULL,
  reported_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','DROPPED')),
  decided_by      TEXT, decided_at TIMESTAMPTZ, note TEXT,
  UNIQUE (user_id, client_ref, reason)
);
