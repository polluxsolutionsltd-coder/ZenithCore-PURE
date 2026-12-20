/** Shared helpers of the debt and aid module: roles, checks, the DEBT rule, ledger posting. */
import { db, Db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { getRule } from "../rules/rules.service.js";

export const OFFICER = "DEBT_OFFICER";
/** Who may read the register and the reports. */
export const VIEWERS = ["DEBT_OFFICER", "TREASURY_HQ", "BUDGET_DIRECTOR", "ACCOUNTANT", "AUDITOR", "ADMIN"];
export const KINDS = ["BUDGET_LOAN", "ON_LENDING", "GUARANTEE", "GRANT", "GOVERNMENT_LOAN", "SECURITY"] as const;
/** Kinds the government owes (its own debt); guarantees are contingent, grants are not repaid. */
export const DIRECT_DEBT = ["BUDGET_LOAN", "ON_LENDING", "SECURITY"];
/** Kinds where a borrower owes the government. */
export const LENDING_KINDS = ["ON_LENDING", "GOVERNMENT_LOAN"];

export const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const isDate = (d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
export const isCur = (c: any) => typeof c === "string" && /^[A-Z]{3}$/.test(c);
export const today = () => new Date().toISOString().slice(0, 10);
export const num = (n: any) => typeof n === "number" ? n : Number(String(n ?? "").replace(/,/g, ""));
export const pos = (n: any) => Number.isFinite(num(n)) && num(n) > 0;
export const text = (s: any, min = 2) => typeof s === "string" && s.trim().length >= min;
export const dstr = (d: any) => d == null ? null : (d instanceof Date ? d : new Date(d)).toISOString().slice(0, 10);

export function mustView(u: AuthUser) { if (!VIEWERS.includes(u.role)) throw forbidden(); }
export function mustOfficer(u: AuthUser) { if (u.role !== OFFICER) throw forbidden(); }

export interface DebtRule {
  tsaAccount: string; fxAccount: string; interestRevenueCode: string; discountRate: number;
  termYears: { short: number; medium: number };
  thresholds: { debtToGdp: number; pvDebtToGdp: number; debtServiceToRevenue: number; externalDebtToExports: number; interestToRevenue: number };
  strategy: { maxFxShare: number; maxVariableShare: number; maxShortTermShare: number; minAtmYears: number; maxMaturingIn1Year: number };
}
export async function debtRule(c: Db = db(), date?: string): Promise<DebtRule> {
  const r = await getRule("DEBT", [null], date, c);
  if (!r) throw conflict("debt.no_rule");
  return r as DebtRule;
}
/** SYP per unit of a currency on a date, from the FX_RATE rule (any currency with a rate). */
export async function sypRate(c: Db, currency: string, date?: string): Promise<number> {
  if (currency === "SYP") return 1;
  const r = await getRule("FX_RATE", [currency], date, c);
  if (!r?.sypPerUnit) throw badRequest("currency.no_rate", { currency });
  return Number(r.sypPerUnit);
}
export async function baseRateFn(c: Db, name: string | null) {
  if (!name) return () => 0;
  const rows = (await c.query("SELECT effective_from::text AS d, value FROM rules WHERE key = 'DEBT_BASE_RATE' AND scope = $1 ORDER BY effective_from", [name])).rows;
  return (date: string) => { let v = 0; for (const r of rows) if (String(r.d).slice(0, 10) <= date) v = Number(r.value.rate); return v; };
}

export async function instrument(c: Db, id: number, lock = false) {
  const i = (await c.query(`SELECT * FROM debt_instruments WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`, [id])).rows[0];
  if (!i) throw notFound();
  return i;
}
export async function tranche(c: Db, id: number) {
  const t = (await c.query("SELECT t.*, i.kind, i.borrower_no, i.status AS instrument_status, i.id AS iid FROM debt_tranches t JOIN debt_instruments i ON i.id = t.instrument_id WHERE t.id = $1", [id])).rows[0];
  if (!t) throw notFound();
  return t;
}
/** Commitment of a tranche after additions and cancellations. */
export async function netCommitment(c: Db, trancheId: number) {
  const r = (await c.query(
    `SELECT t.commitment + COALESCE(SUM(x.amount) FILTER (WHERE x.kind = 'ADDITION'), 0) - COALESCE(SUM(x.amount) FILTER (WHERE x.kind = 'CANCELLATION'), 0) AS n
       FROM debt_tranches t LEFT JOIN debt_tranche_changes x ON x.tranche_id = t.id WHERE t.id = $1 GROUP BY t.commitment`, [trancheId])).rows[0];
  return Number(r?.n ?? 0);
}

/** Ledger accounts of an instrument: what the government owes (DEBT) and what is owed to it (LOAN). */
export const debtAccount = (borrowerNo: string) => `DEBT:${borrowerNo}`;
export const loanAccount = (borrowerNo: string) => `LOAN:${borrowerNo}`;

export async function post(c: Db, journal: string, valueDate: string, lines: { account: string; debit?: number; credit?: number; line?: string | null; fc?: { currency: string; amount: number } | null }[], source: string, ref: string, memo: string) {
  const d = r2(lines.reduce((s, l) => s + (l.debit ?? 0), 0)), k = r2(lines.reduce((s, l) => s + (l.credit ?? 0), 0));
  if (d !== k) throw new Error(`unbalanced debt journal ${journal}: ${d} / ${k}`);
  for (const l of lines) {
    for (const [col, v] of [["debit", l.debit], ["credit", l.credit]] as const) {
      if (!v || r2(v) === 0) continue;
      await c.query(`INSERT INTO ledger_entries (journal, account, budget_line_id, ${col}, source, source_ref, memo, value_date, fc_currency, fc_amount) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [journal, l.account, l.line ?? null, r2(v), source, ref, memo, valueDate, l.fc?.currency ?? null, l.fc ? r2(l.fc.amount) : null]);
    }
  }
}

export function seqRef(prefix: string, n: number | string) { return `${prefix}-${new Date().getUTCFullYear()}-${String(n).padStart(6, "0")}`; }
