-- Running totals per budget line, kept by the database itself in the same transaction as
-- each change. The load test showed that adding up a ministry's half-million requests on
-- every budget execution report took most of the database's time at national volumes;
-- with these totals the report reads one row per line.
--   in_approval: requests on their way (submitted, at the visa, at the treasury office or HQ)
--   authorised:  requests authorised
--   paid:        payment orders settled with the Central Bank (amount in the order's currency)
CREATE TABLE budget_line_totals (
  budget_line_id  TEXT PRIMARY KEY REFERENCES budget_lines(id),
  in_approval     NUMERIC(20,2) NOT NULL DEFAULT 0,
  authorised      NUMERIC(20,2) NOT NULL DEFAULT 0,
  paid            NUMERIC(20,2) NOT NULL DEFAULT 0
);

CREATE FUNCTION blt_add(line TEXT, d_in NUMERIC, d_auth NUMERIC, d_paid NUMERIC) RETURNS void LANGUAGE sql AS $$
  INSERT INTO budget_line_totals AS t (budget_line_id, in_approval, authorised, paid) VALUES (line, d_in, d_auth, d_paid)
  ON CONFLICT (budget_line_id) DO UPDATE SET in_approval = t.in_approval + EXCLUDED.in_approval,
    authorised = t.authorised + EXCLUDED.authorised, paid = t.paid + EXCLUDED.paid
$$;

CREATE FUNCTION blt_documents() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED') THEN
    PERFORM blt_add(OLD.budget_line_id, CASE WHEN OLD.status = 'AUTHORISED' THEN 0 ELSE -OLD.amount END, CASE WHEN OLD.status = 'AUTHORISED' THEN -OLD.amount ELSE 0 END, 0);
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') AND NEW.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED') THEN
    PERFORM blt_add(NEW.budget_line_id, CASE WHEN NEW.status = 'AUTHORISED' THEN 0 ELSE NEW.amount END, CASE WHEN NEW.status = 'AUTHORISED' THEN NEW.amount ELSE 0 END, 0);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER documents_blt AFTER INSERT OR DELETE OR UPDATE OF status, amount, budget_line_id ON documents
  FOR EACH ROW EXECUTE FUNCTION blt_documents();

CREATE FUNCTION blt_payment_orders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE line TEXT;
BEGIN
  IF TG_OP IN ('UPDATE','DELETE') AND OLD.status = 'SETTLED' AND OLD.document_id IS NOT NULL THEN
    SELECT budget_line_id INTO line FROM documents WHERE id = OLD.document_id;
    PERFORM blt_add(line, 0, 0, -OLD.amount);
  END IF;
  IF TG_OP IN ('INSERT','UPDATE') AND NEW.status = 'SETTLED' AND NEW.document_id IS NOT NULL THEN
    SELECT budget_line_id INTO line FROM documents WHERE id = NEW.document_id;
    PERFORM blt_add(line, 0, 0, NEW.amount);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER payment_orders_blt AFTER INSERT OR DELETE OR UPDATE OF status, amount, document_id ON payment_orders
  FOR EACH ROW EXECUTE FUNCTION blt_payment_orders();

-- what is already there
INSERT INTO budget_line_totals (budget_line_id, in_approval, authorised, paid)
SELECT b.id, COALESCE(d.in_approval, 0), COALESCE(d.authorised, 0), COALESCE(p.paid, 0)
  FROM budget_lines b
  LEFT JOIN (SELECT budget_line_id,
                    SUM(amount) FILTER (WHERE status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ')) AS in_approval,
                    SUM(amount) FILTER (WHERE status = 'AUTHORISED') AS authorised
               FROM documents GROUP BY budget_line_id) d ON d.budget_line_id = b.id
  LEFT JOIN (SELECT d.budget_line_id, SUM(p.amount) AS paid FROM payment_orders p JOIN documents d ON d.id = p.document_id
              WHERE p.status = 'SETTLED' GROUP BY d.budget_line_id) p ON p.budget_line_id = b.id;
