-- Printed forms: every print of an official form is recorded, so the first is marked
-- "original" and later ones "copy n", and a printed form can be verified from its code.
CREATE TABLE print_log (
  id          BIGSERIAL PRIMARY KEY,
  form        TEXT NOT NULL,          -- payment-request, payment-order, commitment, warrant, purchase-order, payslip, receipt
  object_id   TEXT NOT NULL,          -- id of the record printed (payslip: run id / employee number)
  ref         TEXT NOT NULL,          -- the number printed on the form
  copy_no     INTEGER NOT NULL,
  lang        TEXT NOT NULL,
  code        TEXT NOT NULL,          -- verification code printed on the form
  fingerprint TEXT NOT NULL,          -- SHA-256 of the facts the form states
  facts       JSONB NOT NULL,         -- those facts (shown when the code is checked)
  pdf_sha256  TEXT NOT NULL,
  printed_by  INTEGER NOT NULL REFERENCES users(id),
  printed_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (form, object_id, copy_no)
);
CREATE INDEX print_log_code_idx ON print_log (code);
CREATE INDEX print_log_ref_idx ON print_log (form, ref);
