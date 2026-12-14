-- Indexes for national volumes, found by the load test (scripts/load): about 1.2 million
-- payment requests a year, 1.1 million payment orders, 4.7 million audit entries and
-- 1.5 million employees. Each one serves a query that otherwise scanned a whole table.

-- lists of requests, newest first, for each kind of user
CREATE INDEX documents_unit_updated_idx     ON documents (spending_unit_id, updated_at DESC);
CREATE INDEX documents_ministry_updated_idx ON documents (ministry_id, updated_at DESC);
CREATE INDEX documents_rto_updated_idx      ON documents (rto_id, updated_at DESC);
CREATE INDEX documents_updated_idx          ON documents (updated_at DESC);
CREATE INDEX documents_creator_updated_idx  ON documents (created_by, updated_at DESC);
-- work waiting at a step (inboxes): a small part of the table, so a partial index
CREATE INDEX documents_pending_idx ON documents (status, ministry_id, rto_id, updated_at DESC)
  WHERE status IN ('DRAFT','SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ');
-- the budget check: what each line already holds
CREATE INDEX documents_line_reserving_idx ON documents (budget_line_id) INCLUDE (amount, commitment_id)
  WHERE status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED');

-- payment orders by request (budget execution, payment history) and by date (reports)
CREATE INDEX payment_orders_document_idx ON payment_orders (document_id);
CREATE INDEX payment_orders_created_idx  ON payment_orders (created_at);
CREATE INDEX payment_orders_status_idx   ON payment_orders (status) WHERE status NOT IN ('SETTLED','CANCELLED');

-- notifications: personal, then by role and organisation
CREATE INDEX notifications_user_idx ON notifications (recipient_user_id, id DESC);
CREATE INDEX notifications_role_idx ON notifications (recipient_role, recipient_org_id, id DESC) WHERE recipient_user_id IS NULL;
CREATE INDEX notifications_document_idx ON notifications (document_id);

-- approvals by person (segregation of duties, delegation history)
CREATE INDEX approvals_actor_idx ON approvals (actor_id);

-- audit search by person, action and date
CREATE INDEX audit_actor_idx  ON audit_log (actor, id DESC);
CREATE INDEX audit_action_idx ON audit_log (action text_pattern_ops, id DESC);
CREATE INDEX audit_ts_idx     ON audit_log (ts);

-- ledger by budget line (budget versus actual) and by posting date (statements)
CREATE INDEX ledger_line_idx   ON ledger_entries (budget_line_id) WHERE budget_line_id IS NOT NULL;
CREATE INDEX ledger_posted_idx ON ledger_entries (posted_at);

-- budget lines by unit and by ministry (every scoped screen)
CREATE INDEX budget_lines_unit_idx     ON budget_lines (spending_unit_id, year);
CREATE INDEX budget_lines_ministry_idx ON budget_lines (ministry_id, year);

-- payroll by ministry
CREATE INDEX payroll_employees_ministry_idx ON payroll_employees (ministry_id) WHERE active;
CREATE INDEX orgs_governorate_idx ON orgs (governorate, kind);
