-- Security: two-step sign-in (TOTP) with recovery codes, password history and age,
-- sign-out of every session, and last sign-in for the access review.
ALTER TABLE users ADD COLUMN totp_secret TEXT;              -- encrypted; set at enrolment, active once totp_enabled_at is set
ALTER TABLE users ADD COLUMN totp_enabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN totp_last_counter BIGINT;      -- a code is accepted once
ALTER TABLE users ADD COLUMN recovery_codes JSONB;          -- hashes of unused one-time codes
ALTER TABLE users ADD COLUMN password_changed_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE users ADD COLUMN sessions_valid_after TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ;

CREATE TABLE password_history (
  user_id     INT NOT NULL REFERENCES users(id),
  hash        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX password_history_user_idx ON password_history (user_id, created_at DESC);
