/**
 * GS 1.5.9: the Role–Permission Matrix and the Approval Threshold Matrix, generated from the system's
 * own configuration so they are always current – never a document kept by hand.
 *
 *  - Role–Permission Matrix: for each module and role, the operations (Create, Read, Update, Delete)
 *    the role's accounts can perform. It comes from the route facts (found by calling every route as
 *    every role on a test database, published with the API reference), narrowed by the read-only and
 *    portal-only roles, with the access profiles that narrow individual accounts further, and – for
 *    the review – what each role actually did in the period (from the access trail).
 *  - Approval Threshold Matrix: who approves what, at which amount, from the effective-dated rules the
 *    Ministry maintains in the rule editor (payment route and visa, virements, procurement methods,
 *    cash limits, release tiers, contract variations). A change to a rule changes the matrix from its
 *    effective date; no vendor involvement.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "../../db/index.js";
import { AuthUser, forbidden } from "../../lib/http.js";
import { getRule } from "../rules/rules.service.js";
import { PORTAL_ONLY, READ_ONLY, moduleOf, operationOf } from "../users/groups.service.js";

const VIEW = ["ADMIN", "AUDITOR"];
const here = path.dirname(fileURLToPath(import.meta.url));
let facts: Record<string, { who: string | string[] }> | null = null;
function routeFacts() {
  if (!facts) facts = JSON.parse(fs.readFileSync(path.join(here, "../../api-docs/facts.generated.json"), "utf8")).routes;
  return facts!;
}
const OPS = "CRUD";
const order = (s: Set<string>) => [...s].sort((a, b) => OPS.indexOf(a) - OPS.indexOf(b)).join("");

export async function roleMatrix(u: AuthUser, q: { days?: string } = {}) {
  if (!VIEW.includes(u.role)) throw forbidden();
  const all = routeFacts();
  const roles = new Set<string>();
  const cell = new Map<string, Set<string>>(); // module|role -> ops
  const routes = new Map<string, number>();
  for (const [key, f] of Object.entries(all)) {
    const [method, p] = key.split(" ");
    if (!Array.isArray(f.who)) continue; // public, any signed-in account, partner keys: shown apart
    const mod = moduleOf(p);
    routes.set(mod, (routes.get(mod) ?? 0) + 1);
    const op = operationOf(method, p.replace(/:[a-zA-Z]+/g, "1"));
    for (const r of f.who) {
      roles.add(r);
      const k = `${mod}|${r}`;
      if (!cell.has(k)) cell.set(k, new Set());
      cell.get(k)!.add(op);
    }
  }
  const modules = [...routes.keys()].sort();
  const roleList = [...roles].sort();
  const days = Math.min(Math.max(Number(q.days ?? 90) || 90, 1), 400);
  const used = new Map<string, Set<string>>();
  for (const r of (await db().query(
    `SELECT role, module, mode FROM access_log WHERE ts > now() - ($1 || ' days')::interval AND status < 400 AND role IS NOT NULL AND mode <> 'SIGN_IN' GROUP BY 1,2,3`, [String(days)])).rows) {
    const k = `${r.module}|${r.role}`;
    if (!used.has(k)) used.set(k, new Set());
    used.get(k)!.add({ VIEW: "R", ADD: "C", MODIFY: "U", DELETE: "D" }[r.mode as string] ?? "R");
  }
  const rows = modules.map(m => ({
    module: m, routes: routes.get(m),
    rights: Object.fromEntries(roleList.map(r => [r, order(cell.get(`${m}|${r}`) ?? new Set())])),
    used: Object.fromEntries(roleList.map(r => [r, order(used.get(`${m}|${r}`) ?? new Set())])),
  }));
  const counts = (await db().query("SELECT role, COUNT(*)::int AS n FROM users WHERE active GROUP BY 1")).rows;
  const open = Object.entries(all).filter(([, f]) => !Array.isArray(f.who)).map(([k, f]) => ({ route: k, who: f.who }));
  return {
    generatedAt: new Date().toISOString(), days,
    roles: roleList.map(r => ({ role: r, accounts: counts.find((c: any) => c.role === r)?.n ?? 0,
      readOnly: READ_ONLY[r] ? { readsAs: READ_ONLY[r].as, limitedTo: READ_ONLY[r].paths ?? null } : null, portalOnly: !!PORTAL_ONLY[r] })),
    rows,
    profiles: (await db().query("SELECT code, name_en, name_ar, name_fr, rights, (SELECT COUNT(*)::int FROM users x WHERE x.access_profile = p.code) AS assigned FROM access_profiles p ORDER BY code")).rows,
    openRoutes: { public: open.filter(o => o.who === "public").length, signedIn: open.filter(o => o.who === "signed-in").length, partnerKey: open.filter(o => o.who === "api-key").length },
  };
}

/** One row of the threshold matrix: an amount band, who decides, and the rule it comes from. */
type Row = { area: string; rule: string; scope: string | null; effective_from: string; effective_to: string | null; from_amount: number | null; to_amount: number | null; authority: string; detail?: Record<string, any> };

export async function thresholdMatrix(u: AuthUser, q: { date?: string } = {}) {
  if (![...VIEW, "BUDGET_DIRECTOR", "TREASURY_HQ", "FIN_CONTROLLER"].includes(u.role)) throw forbidden();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date ?? "") ? q.date! : new Date().toISOString().slice(0, 10);
  // every rule in force on the date, global and scoped
  const rules = (await db().query(
    `SELECT key, scope, value, effective_from::text, effective_to::text FROM rules r
      WHERE key = ANY($1) AND effective_from <= $2 AND (effective_to IS NULL OR effective_to >= $2)
        AND effective_from = (SELECT MAX(effective_from) FROM rules x WHERE x.key = r.key AND x.scope IS NOT DISTINCT FROM r.scope AND x.effective_from <= $2)
      ORDER BY key, scope NULLS FIRST`,
    [["WORKFLOW_ROUTE", "VISA_THRESHOLD", "VIREMENT_LIMITS", "PROCUREMENT_METHOD", "CASH_LIMIT_MONTHLY", "FUNDS_RELEASE_TIERS", "CONTRACT_MANAGEMENT"], date])).rows;
  const rows: Row[] = [];
  const base = (r: any) => ({ rule: r.key, scope: r.scope, effective_from: r.effective_from, effective_to: r.effective_to });
  const visa = (await getRule("VISA_THRESHOLD", [], date))?.amount ?? null;
  const hasRoute = rules.some((r: any) => r.key === "WORKFLOW_ROUTE" && !r.scope);
  if (!hasRoute) rows.push({ area: "payment_route", rule: "WORKFLOW_ROUTE", scope: null, effective_from: "", effective_to: null, from_amount: 0, to_amount: null,
    authority: "MINISTRY → VISA → RTO → HQ", detail: { default: true } });
  for (const r of rules) {
    const v = r.value;
    switch (r.key) {
      case "WORKFLOW_ROUTE":
        rows.push({ area: "payment_route", ...base(r), from_amount: 0, to_amount: null, authority: (Array.isArray(v) ? v : v?.steps ?? []).join(" → ") });
        break;
      case "VISA_THRESHOLD":
        rows.push({ area: "visa", ...base(r), from_amount: 0, to_amount: v.amount, authority: "MINISTRY_APPROVER", detail: { visa: false } });
        rows.push({ area: "visa", ...base(r), from_amount: v.amount, to_amount: null, authority: "FIN_CONTROLLER", detail: { visa: true } });
        break;
      case "VIREMENT_LIMITS":
        rows.push({ area: "virement", ...base(r), from_amount: 0, to_amount: v.ministryMaxAmount, authority: "MINISTRY_APPROVER", detail: { sameChapter: true, maxShare: v.ministryMaxShare } });
        rows.push({ area: "virement", ...base(r), from_amount: v.ministryMaxAmount, to_amount: null, authority: "BUDGET_DIRECTOR", detail: { orAcrossChapters: true } });
        if (v.protectedChapters?.length) rows.push({ area: "virement", ...base(r), from_amount: null, to_amount: null, authority: "NONE", detail: { protectedChapters: v.protectedChapters.join(", ") } });
        break;
      case "PROCUREMENT_METHOD": {
        let from = 0;
        for (const b of v.bands ?? []) {
          rows.push({ area: "procurement", ...base(r), from_amount: from, to_amount: b.upTo, authority: b.method, detail: { minBids: b.minBids, minDays: b.minDays } });
          from = b.upTo ?? from;
        }
        break;
      }
      case "CASH_LIMIT_MONTHLY":
        rows.push({ area: "cash_limit", ...base(r), from_amount: 0, to_amount: v.amount, authority: "REGIONAL_TREASURY", detail: { perMonth: true } });
        break;
      case "FUNDS_RELEASE_TIERS":
        rows.push({ area: "release_tiers", ...base(r), from_amount: null, to_amount: null, authority: `${v.tiers}`, detail: { tiers: v.tiers } });
        break;
      case "CONTRACT_MANAGEMENT":
        rows.push({ area: "contract_variation", ...base(r), from_amount: null, to_amount: null, authority: "BUDGET_DIRECTOR", detail: { variationLimitPct: v.variationLimitPct, maxAdvancePct: v.maxAdvancePct } });
        break;
    }
  }
  return { date, visaThreshold: visa, rows };
}
