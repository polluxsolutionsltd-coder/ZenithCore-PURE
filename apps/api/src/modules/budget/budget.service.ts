import { Db, db } from "../../db/index.js";
import { AuthUser, notFound } from "../../lib/http.js";

/**
 * Statuses whose amount is reserved against the budget line. What a line has reserved
 * is computed in SQL by line_reserved() (migration 009), which also counts open
 * commitments; keep the two lists the same.
 */
export const RESERVING = ["SUBMITTED", "AWAITING_VISA", "AWAITING_RTO", "AWAITING_HQ", "AUTHORISED"];

export async function orgOf(c: Db, id: string) {
  const r = await c.query("SELECT * FROM orgs WHERE id = $1", [id]);
  if (!r.rows[0]) throw notFound("org.not_found");
  return r.rows[0];
}

/** SQL fragment + values limiting budget lines/documents to what the user may see. */
export function scopeFilter(u: AuthUser, alias: string, start: number): { sql: string; vals: any[] } {
  switch (u.role) {
    case "SPENDING_UNIT": return { sql: `${alias}.spending_unit_id = $${start}`, vals: [u.orgId] };
    case "MINISTRY_APPROVER":
      return { sql: `${alias}.ministry_id = $${start}`, vals: [u.orgId] };
    case "FIN_CONTROLLER":
      return { sql: `${alias}.ministry_id = (SELECT parent_id FROM orgs WHERE id = $${start})`, vals: [u.orgId] };
    case "REGIONAL_TREASURY":
      return { sql: `${alias}.spending_unit_id IN (SELECT id FROM orgs WHERE governorate = (SELECT governorate FROM orgs WHERE id = $${start}))`, vals: [u.orgId] };
    default: return { sql: "TRUE", vals: [] }; // Treasury HQ, admin, auditor
  }
}

/**
 * Funds available on a line. Under release control (released not NULL) only what has been released
 * to the spending unit can be spent. What the unit has passed on to subordinate agencies by
 * sub-sub-warrants (FP 1.5.1) and they have not yet used is theirs: spending in the agency's name
 * draws on its allocation, other spending on what is left.
 */
export async function lineAvailability(c: Db, lineId: string, excludeDocId?: number, agencyId?: string | null) {
  const r = await c.query(
    `SELECT b.allotment::numeric AS allotment, b.released::numeric AS released, line_reserved(b.id, $2) AS reserved,
            line_allocated_unspent(b.id) AS held,
            CASE WHEN $3::text IS NULL THEN NULL ELSE agency_allocated(b.id, $3) END AS agency_allocated,
            CASE WHEN $3::text IS NULL THEN NULL ELSE agency_reserved(b.id, $3, $2) END AS agency_reserved
       FROM budget_lines b WHERE b.id = $1`,
    [lineId, excludeDocId ?? -1, agencyId ?? null],
  );
  if (!r.rows[0]) throw notFound("budget.line_not_found");
  const allotment = Number(r.rows[0].allotment), reserved = Number(r.rows[0].reserved), held = Number(r.rows[0].held);
  const released = r.rows[0].released === null ? null : Number(r.rows[0].released);
  const ceiling = released === null ? allotment : Math.min(released, allotment);
  if (agencyId) {
    const own = Number(r.rows[0].agency_allocated) - Number(r.rows[0].agency_reserved);
    const others = held - Math.max(own, 0);
    return { allotment, released, reserved, held, agencyAllocated: Number(r.rows[0].agency_allocated), agencyUnspent: Math.round(own * 100) / 100, available: Math.round(Math.min(own, ceiling - reserved - others) * 100) / 100 };
  }
  return { allotment, released, reserved, held, available: Math.round((ceiling - reserved - held) * 100) / 100 };
}

/** Lines of the given year, or by default every year up to the current one (future budgets are prepared, not yet spendable). */
export async function listLines(u: AuthUser, year?: number) {
  const f = scopeFilter(u, "b", 2);
  const yearSql = year && Number.isInteger(year) ? "b.year = $1" : "b.year <= $1";
  // what each line holds, grouped once per source (the arithmetic of line_reserved)
  const r = await db().query(
    `WITH bl AS (SELECT * FROM budget_lines b WHERE ${yearSql} AND ${f.sql}),
          d AS (SELECT d.budget_line_id AS id, SUM(d.amount) AS amt FROM documents d LEFT JOIN commitments k ON k.id = d.commitment_id
                 WHERE d.budget_line_id IN (SELECT id FROM bl) AND d.status IN ('SUBMITTED','AWAITING_VISA','AWAITING_RTO','AWAITING_HQ','AUTHORISED')
                   AND (k.id IS NULL OR k.status NOT IN ('PENDING_VISA','ACTIVE')) GROUP BY d.budget_line_id),
          k AS (SELECT k.budget_line_id AS id, SUM(k.amount) AS amt FROM commitments k
                 WHERE k.budget_line_id IN (SELECT id FROM bl) AND k.status IN ('PENDING_VISA','ACTIVE') GROUP BY k.budget_line_id),
          -- approved payroll and pension runs, and debt payments (as in line_reserved)
          o AS (SELECT i.budget_line_id AS id, SUM(i.amount) AS amt FROM payroll_run_items i JOIN payroll_runs r ON r.id = i.run_id JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no
                 WHERE i.budget_line_id IN (SELECT id FROM bl) AND r.status = 'APPROVED' AND l.included AND i.kind IN ('EARNING','EMPLOYER') GROUP BY 1
                UNION ALL SELECT r.budget_line_id, SUM(l.pension + l.lump_sums) FROM pension_run_lines l JOIN pension_runs r ON r.id = l.run_id
                 WHERE r.budget_line_id IN (SELECT id FROM bl) AND r.status = 'APPROVED' AND l.included GROUP BY 1
                UNION ALL SELECT x.budget_line_id, SUM(x.amount_syp) FROM debt_payment_request_lines x JOIN debt_payment_requests p ON p.id = x.request_id
                 WHERE x.budget_line_id IN (SELECT id FROM bl) AND p.status IN ('PREPARED','AUTHORISED','SENDING','SEND_FAILED','SETTLED') GROUP BY 1),
          os AS (SELECT id, SUM(amt) AS amt FROM o GROUP BY id)
     SELECT b.*, b.allotment::float8 AS allotment, b.original_allotment::float8 AS original_allotment, b.released::float8 AS released, b.warranted::float8 AS warranted,
            (COALESCE(d.amt, 0) + COALESCE(k.amt, 0) + COALESCE(os.amt, 0))::float8 AS reserved,
            CASE WHEN EXISTS (SELECT 1 FROM sub_warrant_lines x WHERE x.budget_line_id = b.id) THEN line_allocated_unspent(b.id)::float8 ELSE 0 END AS held
       FROM bl b LEFT JOIN d ON d.id = b.id LEFT JOIN k ON k.id = b.id LEFT JOIN os ON os.id = b.id ORDER BY b.id`,
    [year && Number.isInteger(year) ? year : new Date().getFullYear(), ...f.vals],
  );
  return r.rows.map(x => ({ ...x, available: (x.released === null ? x.allotment : Math.min(x.released, x.allotment)) - x.reserved - x.held }));
}
