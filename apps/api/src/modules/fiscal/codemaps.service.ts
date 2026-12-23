/**
 * GS 1.5.8: backward mapping of classification codes, so that any year can be compared with the year
 * before even when the chart changed.
 *
 * A code map says how a code of year Y relates to the code(s) of year Y-1: RENAMED (one to one), SPLIT
 * (one old code shared between several new ones – each with its share), MERGED (several old codes into
 * one) or EXCLUDED (the old code has no successor). Maps exist for every segment: revenue, economic,
 * functional, programme, fund, organisation and ledger account.
 *
 * The restatement report shows, for one segment, the actuals of year Y next to the actuals of Y-1
 * re-expressed in year Y's codes, in Syrian pounds or converted at the exchange rate of each year's end.
 */
import { db, tx } from "../../db/index.js";
import { AuthUser, badRequest, forbidden } from "../../lib/http.js";
import { audit } from "../audit/audit.service.js";
import { fxRate } from "../currency/currency.service.js";
import * as F from "./facts.js";

export const SEGMENTS = ["REVENUE", "ECONOMIC", "FUNCTIONAL", "PROGRAMME", "FUND", "ORG", "ACCOUNT"] as const;
type Segment = typeof SEGMENTS[number];
const KINDS = ["RENAMED", "SPLIT", "MERGED", "EXCLUDED"];
const VIEW = ["BUDGET_DIRECTOR", "TREASURY_HQ", "ACCOUNTANT", "ADMIN", "AUDITOR", "REVENUE_OFFICER", "TOP_MANAGEMENT", "SUPER_USER"];
const EDIT = ["BUDGET_DIRECTOR", "ACCOUNTANT", "ADMIN", "REVENUE_OFFICER"];

/** Amount by code for one segment over a period (SYP). */
function sourceSql(seg: Segment) {
  switch (seg) {
    case "REVENUE": return `SELECT code, SUM(amount)::float8 AS n FROM (${F.REVENUE_SQL}) x WHERE d BETWEEN $1 AND $2 GROUP BY 1`;
    case "ACCOUNT": return `SELECT split_part(account, ':', 1) || ':' || split_part(account, ':', 2) AS code, SUM(debit - credit)::float8 AS n FROM ledger_entries WHERE value_date BETWEEN $1 AND $2 AND source <> 'opening_balance' GROUP BY 1`;
    default: {
      const col = { ECONOMIC: "economic", FUNCTIONAL: "functional", PROGRAMME: "programme", FUND: "fund", ORG: "ministry_id" }[seg];
      return `SELECT ${col} AS code, SUM(central + local)::float8 AS n FROM (${F.EXPENDITURE_SQL}) x WHERE d BETWEEN $1 AND $2 AND ${col} IS NOT NULL GROUP BY 1`;
    }
  }
}

export async function listMaps(u: AuthUser, q: { segment?: string; year?: string }) {
  if (!VIEW.includes(u.role)) throw forbidden();
  const year = Number(q.year ?? new Date().getFullYear());
  return (await db().query(
    `SELECT id, segment, year, code, previous_code, kind, share::float8 AS share, note, created_by, created_at FROM code_maps
      WHERE year = $1 AND ($2::text IS NULL OR segment = $2) ORDER BY segment, previous_code, code NULLS LAST`, [year, q.segment || null])).rows;
}

/** Records how one old code relates to the new chart; the shares of a split must not exceed 1. */
export async function addMap(u: AuthUser, b: { segment?: string; year?: number; code?: string | null; previousCode?: string; kind?: string; share?: number; note?: string }) {
  if (!EDIT.includes(u.role)) throw forbidden();
  const segment = String(b?.segment ?? "") as Segment;
  if (!(SEGMENTS as readonly string[]).includes(segment)) throw badRequest("codemap.bad_segment");
  const kind = String(b?.kind ?? "RENAMED");
  if (!KINDS.includes(kind)) throw badRequest("codemap.bad_kind");
  const year = Number(b?.year ?? new Date().getFullYear());
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest("codemap.bad_year");
  const prev = String(b?.previousCode ?? "").trim(), code = kind === "EXCLUDED" ? null : String(b?.code ?? "").trim();
  if (!prev || (kind !== "EXCLUDED" && !code)) throw badRequest("codemap.codes_required");
  const share = kind === "SPLIT" ? Number(b?.share) : 1;
  if (!(share > 0 && share <= 1)) throw badRequest("codemap.bad_share");
  return tx(async c => {
    const used = Number((await c.query("SELECT COALESCE(SUM(share), 0)::float8 AS s FROM code_maps WHERE segment = $1 AND year = $2 AND previous_code = $3", [segment, year, prev])).rows[0].s);
    if (used + share > 1.00001) throw badRequest("codemap.shares_over_one", { used });
    const r = (await c.query(
      `INSERT INTO code_maps (segment, year, code, previous_code, kind, share, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT DO NOTHING RETURNING *`, [segment, year, code, prev, kind, share, b?.note ?? null, u.username])).rows[0];
    if (!r) throw badRequest("codemap.exists");
    await audit(c, { actor: u.username, action: "codemap.added", entity: "code_maps", entityId: r.id, data: { segment, year, code, previous: prev, kind, share } });
    return r;
  });
}
export async function removeMap(u: AuthUser, id: number) {
  if (!EDIT.includes(u.role)) throw forbidden();
  return tx(async c => {
    const r = (await c.query("DELETE FROM code_maps WHERE id = $1 RETURNING segment, year, code, previous_code", [id])).rows[0];
    if (!r) throw badRequest("codemap.unknown");
    await audit(c, { actor: u.username, action: "codemap.removed", entity: "code_maps", entityId: id, data: r });
    return { id, removed: true };
  });
}

/**
 * Year Y against Y-1 restated in Y's codes. Up to a month (or the whole year): the same months of both
 * years are compared. Currency: SYP, or another currency at each year's closing rate.
 */
export async function restatement(u: AuthUser, q: { segment?: string; year?: string; month?: string; currency?: string }) {
  if (!VIEW.includes(u.role)) throw forbidden();
  const segment = String(q.segment ?? "ECONOMIC") as Segment;
  if (!(SEGMENTS as readonly string[]).includes(segment)) throw badRequest("codemap.bad_segment");
  const year = Number(q.year ?? new Date().getFullYear()), month = Math.min(Math.max(Number(q.month ?? 12) || 12, 1), 12);
  const py = year - 1;
  const cur = String(q.currency ?? "SYP").toUpperCase();
  const toY = F.monthEnd(year, month), toP = F.monthEnd(py, month);
  const c = db();
  // each year's amounts converted at that year's closing rate for the period (an honest like-for-like in a foreign currency)
  // a year with no rate recorded at its end uses the earliest rate on record after it (shown in the answer)
  const fallback: number[] = [];
  const rateAt = async (d: string, y: number) => {
    try { return await fxRate(cur, d, c); } catch {
      const r = (await c.query("SELECT (value->>'sypPerUnit')::float8 AS v FROM rules WHERE key = 'FX_RATE' AND scope = $1 ORDER BY effective_from LIMIT 1", [cur])).rows[0];
      if (!r) throw badRequest("currency.no_rate", { currency: cur });
      fallback.push(y);
      return r.v as number;
    }
  };
  const rateY = await rateAt(toY, year), rateP = await rateAt(toP, py);
  const sql = sourceSql(segment);
  const now = new Map<string, number>((await c.query(sql, [`${year}-01-01`, toY])).rows.map((r: any) => [String(r.code), Number(r.n) / rateY]));
  const before = new Map<string, number>((await c.query(sql, [`${py}-01-01`, toP])).rows.map((r: any) => [String(r.code), Number(r.n) / rateP]));
  const maps = (await c.query("SELECT code, previous_code, kind, share::float8 AS share FROM code_maps WHERE segment = $1 AND year = $2", [segment, year])).rows;
  const restated = new Map<string, number>(), via = new Map<string, Set<string>>(), excluded: any[] = [];
  const mapped = new Set(maps.map((m: any) => m.previous_code));
  for (const [k, v] of before) {
    if (!mapped.has(k)) { restated.set(k, (restated.get(k) ?? 0) + v); continue; }
    for (const m of maps.filter((x: any) => x.previous_code === k)) {
      if (!m.code) { excluded.push({ previous_code: k, amount: F.money(v * m.share) }); continue; }
      restated.set(m.code, (restated.get(m.code) ?? 0) + v * m.share);
      if (!via.has(m.code)) via.set(m.code, new Set());
      via.get(m.code)!.add(`${k}${m.share < 1 ? ` (${Math.round(m.share * 100)}%)` : ""}`);
    }
  }
  const codes = [...new Set([...now.keys(), ...restated.keys()])].sort();
  const rows = codes.map(k => {
    const a = F.money(now.get(k) ?? 0), b = F.money(restated.get(k) ?? 0);
    return { code: k, from_codes: via.has(k) ? [...via.get(k)!].join(", ") : null, current: a, previous_restated: b, change: F.money(a - b), change_pct: b ? Math.round((a - b) / Math.abs(b) * 1000) / 10 : null };
  }).filter(r => r.current || r.previous_restated);
  const sum = (k: "current" | "previous_restated") => F.money(rows.reduce((s, r) => s + r[k], 0));
  return { segment, year, month, previousYear: py, currency: cur, rates: { [year]: rateY, [py]: rateP }, rateFallback: fallback, rows, excluded,
    totals: { current: sum("current"), previous_restated: sum("previous_restated"), previous_as_recorded: F.money([...before.values()].reduce((s, v) => s + v, 0)) } };
}
