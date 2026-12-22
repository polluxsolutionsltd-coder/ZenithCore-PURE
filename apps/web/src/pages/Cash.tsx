/*
 * FP 5 – stage 6: cash management and the Treasury Single Account. Expenditure plans (funds and cash
 * requirements), the cash-flow forecast beside the plan, revenue forecasts, the cash management reports
 * and the year-end rollover.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";
import { downloadCsv } from "./Governance";

const TABS: Record<string, string[]> = {
  TREASURY_HQ: ["plans", "forecast", "revenue", "reports", "rollover"],
  MINISTRY_APPROVER: ["plans", "forecast", "reports"],
  SPENDING_UNIT: ["plans"],
  BUDGET_DIRECTOR: ["plans", "forecast", "revenue", "reports"],
  REGIONAL_TREASURY: ["revenue", "reports"],
  REVENUE_OFFICER: ["revenue", "reports"],
  ACCOUNTANT: ["reports", "rollover"],
  TOP_MANAGEMENT: ["forecast", "reports", "rollover"],
  AUDITOR: ["plans", "forecast", "revenue", "reports", "rollover"],
  ADMIN: ["plans", "forecast", "revenue", "reports", "rollover"],
};
export const cashTabs = (role: string) => TABS[role] ?? [];
const YEAR = new Date().getFullYear();
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

export function CashPage({ role, tab: initial }: { role: string; tab?: string }) {
  const { t } = useI18n();
  const tabs = cashTabs(role);
  const tab = initial && tabs.includes(initial) ? initial : tabs[0];
  return (
    <section className="view">
      <h1>{t("cash.title")}</h1>
      <p className="muted">{t("cash.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/cash/${k}`)}>{t(`cash.tab_${k}`)}</button>)}
      </div>
      {tab === "plans" && <Plans role={role} />}
      {tab === "forecast" && <Forecast role={role} />}
      {tab === "revenue" && <Revenue role={role} />}
      {tab === "reports" && <Reports role={role} />}
      {tab === "rollover" && <Rollover role={role} />}
    </section>
  );
}

const useMonthName = () => {
  const { lang } = useI18n();
  return (m: number) => new Date(Date.UTC(2000, m - 1, 1)).toLocaleDateString(lang === "ar" ? "ar-SY" : lang, { month: "short", timeZone: "UTC" });
};

/* ---------------- expenditure plans ---------------- */

function Plans({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const [year, setYear] = useState(YEAR);
  const list = useAsync(() => get<any[]>(`/api/cash/expenditure-plans?year=${year}`), [year]);
  const [edit, setEdit] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [warn, setWarn] = useState<any[]>([]);
  const [error, setError] = useState<any>(null);
  const mn = useMonthName();
  const can = ["MINISTRY_APPROVER", "SPENDING_UNIT", "TREASURY_HQ"].includes(role);
  const open = (l: any) => {
    const fc = l.overseas;
    setEdit({ line: l, currency: l.months[0]?.fc_currency ?? (l.currency !== "SYP" ? l.currency : "USD"),
      funds: l.months.map((m: any) => String(fc ? m.fc_funds ?? 0 : m.funds ?? 0)), cash: l.months.map((m: any) => String(fc ? m.fc_cash ?? 0 : m.cash ?? 0)) });
    setMsg(null); setWarn([]); setError(null);
  };
  const save = async () => {
    setError(null);
    try {
      const r = await post<any>("/api/cash/expenditure-plans", { budgetLineId: edit.line.id, funds: edit.funds.map(Number), cash: edit.cash.map(Number), currency: edit.line.overseas ? edit.currency : undefined });
      setMsg(t("cash.plan_saved", { line: edit.line.id })); setWarn(r.warnings); setEdit(null); list.reload();
    } catch (e) { setError(e); }
  };
  const sum = (a: string[]) => a.reduce((s, v) => s + (Number(v) || 0), 0);
  return (
    <div className="stack">
      <p className="small muted">{t("cash.plans_help")}</p>
      <div className="ctrl"><Field label={t("ct.year")}><select value={year} onChange={e => setYear(Number(e.target.value))}>{[YEAR, YEAR + 1].map(y => <option key={y} value={y}>{y}</option>)}</select></Field></div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      {warn.length > 0 && <div className="note warn" role="status" data-testid="plan-warnings">{warn.map((w, i) => <div key={i}>{t(`warn.${w.code}`, { ...w.params, month: w.params?.month ? mn(w.params.month) : undefined })}</div>)}</div>}
      <ErrorNote error={error || list.error} />
      {edit && <div className="panel stack" data-testid="plan-form">
        <div className="eyebrow">{edit.line.id} · {name(edit.line)}</div>
        {edit.line.overseas && <div className="ctrl"><span className="small">{t("cash.overseas_help")}</span>
          <Field label={t("cash.currency")}><select value={edit.currency} onChange={e => setEdit({ ...edit, currency: e.target.value })}>{["USD", "EUR", "SAR", "AED", "CNY", "KWD"].map(c => <option key={c}>{c}</option>)}</select></Field></div>}
        <div className="tbl"><table>
          <thead><tr><th>{t("cash.month")}</th><th className="n">{t("cash.funds")}</th><th className="n">{t("cash.cash")}</th></tr></thead>
          <tbody>{MONTHS.map(m => <tr key={m}><th scope="row">{mn(m)}</th>
            {(["funds", "cash"] as const).map(k => <td key={k} className="n"><input className="n" style={{ width: "10em" }} dir="ltr" aria-label={`${t(`cash.${k}`)} ${mn(m)}`} value={edit[k][m - 1]}
              onChange={e => { const a = [...edit[k]]; a[m - 1] = e.target.value; setEdit({ ...edit, [k]: a }); }} /></td>)}</tr>)}
            <tr className="total"><th scope="row">{t("rep.total")}</th><td className="n"><b>{money(sum(edit.funds))}</b></td><td className="n"><b>{money(sum(edit.cash))}</b></td></tr></tbody></table></div>
        <p className="small muted">{t("cash.allotment_is", { amount: money(edit.line.allotment, edit.line.currency) })}</p>
        <div className="ctrl"><button className="btn primary" onClick={save}>{t("cash.save_plan")}</button><button className="btn ghost" onClick={() => setEdit(null)}>{t("common.cancel")}</button></div>
      </div>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="expenditure-plans">
        <thead><tr><th>{t("field.line")}</th><th className="n">{t("field.allotment")}</th><th className="n">{t("cash.funds")}</th><th className="n">{t("cash.cash")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{list.data.map(l => <tr key={l.id} data-testid={`plan-${l.id}`}>
          <td><span className="mono">{l.id}</span> · {name(l)}{l.overseas && <> <span className="chip">{t("cash.overseas")}</span></>}<div className="small muted">{l.ministry_id}</div></td>
          <td className="n">{money(l.allotment, l.currency)}</td><td className="n">{money(l.totals.funds)}</td><td className="n">{money(l.totals.cash)}</td>
          <td>{l.planned ? (l.warnings.length ? <span className="chip warn">{t("cash.check_plan")}</span> : <span className="chip ok">{t("cash.planned")}</span>) : <span className="chip">{t("cash.not_planned")}</span>}</td>
          <td>{can && <button className="btn small" onClick={() => open(l)}>{t(l.planned ? "cash.edit" : "cash.enter")}</button>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}

/* ---------------- the forecast beside the plan ---------------- */

function Forecast({ role }: { role: string }) {
  const { t, money } = useI18n();
  const [year, setYear] = useState(YEAR);
  const [ministry, setMinistry] = useState(role === "MINISTRY_APPROVER" ? "" : "MIN-0203");
  const ministries = useAsync(() => role === "MINISTRY_APPROVER" ? Promise.resolve([]) : get<any[]>("/api/releases/ministries").catch(() => []), [role]);
  const f = useAsync(() => get<any>(`/api/cash/forecast?year=${year}${ministry ? `&ministry=${ministry}` : ""}`), [year, ministry]);
  const mn = useMonthName();
  return (
    <div className="stack">
      <p className="small muted">{t("cash.forecast_help")}</p>
      <div className="grid3">
        <Field label={t("ct.year")}><select value={year} onChange={e => setYear(Number(e.target.value))}>{[YEAR, YEAR + 1].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
        {role !== "MINISTRY_APPROVER" && <Field label={t("fz.ministry")}><select value={ministry} onChange={e => setMinistry(e.target.value)}><option value="">{t("cash.all_ministries")}</option>
          {(ministries.data ?? []).map((m: any) => <option key={m.id} value={m.id}>{m.id} · {m.name_en}</option>)}</select></Field>}
      </div>
      <ErrorNote error={f.error} />
      {!f.data ? <Loading /> : <>
        <div className="note" data-testid="forecast-method">
          <b>{t(`cash.method_${f.data.method}`)}</b> · {t("cash.trained_on", { years: f.data.trainedOn.years.join(", ") || "—", months: f.data.trainedOn.months })}
          {f.data.corrected && <> · {t("cash.corrected")}</>}
          <div className="small">{t("cash.annual_line", { forecast: money(f.data.annual.forecast), plan: money(f.data.annual.plan) })} · {t("cash.lines_planned", { n: f.data.lines.planned, of: f.data.lines.total })}{f.data.annual.trendPerYear !== null && <> · {t("cash.trend", { trend: money(f.data.annual.trendPerYear) })}</>}</div>
          <div className="small muted">{t("cash.advisory")}</div>
        </div>
        <ForecastChart data={f.data.months} />
        <div className="tbl" tabIndex={0} role="region" aria-label={t("cash.tab_forecast")}><table data-testid="forecast">
          <thead><tr><th>{t("cash.month")}</th><th className="n">{t("cash.plan")}</th><th className="n">{t("cash.forecast")}</th><th className="n">{t("cash.band")}</th><th className="n">{t("cash.actual")}</th></tr></thead>
          <tbody>{f.data.months.map((m: any) => <tr key={m.month}><td>{mn(m.month)}</td><td className="n">{money(m.plan)}</td><td className="n">{money(m.forecast)}</td>
            <td className="n small">{money(m.low)} – {money(m.high)}</td><td className="n">{m.actual === null ? "—" : money(m.actual)}</td></tr>)}</tbody></table></div>
      </>}
    </div>
  );
}

/** Plan, forecast with its 90% band, and actuals, month by month. Values are in the table below for every reader. */
function ForecastChart({ data }: { data: any[] }) {
  const { t, money, lang } = useI18n();
  const mn = useMonthName();
  const [hover, setHover] = useState<number | null>(null);
  const compact = (v: number) => new Intl.NumberFormat(lang === "ar" ? "ar-SY" : lang, { notation: "compact", maximumFractionDigits: 1 }).format(v);
  const W = 720, H = 240, L = 64, R = 16, T = 16, B = 28;
  const max = Math.max(1, ...data.flatMap(m => [m.plan, m.high, m.actual ?? 0]));
  const x = (i: number) => L + (i * (W - L - R)) / 11, y = (v: number) => T + (H - T - B) * (1 - v / max);
  const path = (k: string) => data.map((m, i) => `${i ? "L" : "M"}${x(i)},${y(m[k])}`).join(" ");
  const band = `${data.map((m, i) => `${i ? "L" : "M"}${x(i)},${y(m.high)}`).join(" ")} ${[...data].reverse().map((m, j) => `L${x(11 - j)},${y(m.low)}`).join(" ")} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => f * max);
  return (
    <figure className="panel" data-testid="forecast-chart" style={{ margin: 0 }}>
      <div className="ctrl small" aria-hidden="true">
        <span><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="var(--indigo)" strokeWidth="2" strokeDasharray="5 3" /></svg> {t("cash.plan")}</span>
        <span><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="var(--accent)" strokeWidth="2" /></svg> {t("cash.forecast")}</span>
        <span><svg width="14" height="10"><rect width="14" height="10" fill="var(--accent-soft)" /></svg> {t("cash.band")}</span>
        <span><svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="var(--ink)" stroke="var(--surface)" strokeWidth="2" /></svg> {t("cash.actual")}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={t("cash.chart_label")} onMouseLeave={() => setHover(null)}>
        {ticks.map((v, i) => <g key={i}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth="1" />
          <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="10" fill="var(--muted)">{compact(v)}</text></g>)}
        {data.map((m, i) => <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--muted)">{mn(m.month)}</text>)}
        <path d={band} fill="var(--accent-soft)" />
        <path d={path("plan")} fill="none" stroke="var(--indigo)" strokeWidth="2" strokeDasharray="5 3" />
        <path d={path("forecast")} fill="none" stroke="var(--accent)" strokeWidth="2" />
        {data.map((m, i) => m.actual !== null && <circle key={i} cx={x(i)} cy={y(m.actual)} r="4" fill="var(--ink)" stroke="var(--surface)" strokeWidth="2" />)}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--muted)" strokeWidth="1" />}
        {data.map((_, i) => <rect key={i} x={x(i) - (W - L - R) / 22} y={T} width={(W - L - R) / 11} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
      {hover !== null && <figcaption className="small" role="status">{mn(data[hover].month)}: {t("cash.plan")} {money(data[hover].plan)} · {t("cash.forecast")} {money(data[hover].forecast)} ({money(data[hover].low)} – {money(data[hover].high)}){data[hover].actual !== null && <> · {t("cash.actual")} {money(data[hover].actual)}</>}</figcaption>}
    </figure>
  );
}

/* ---------------- revenue forecasts ---------------- */

function Revenue({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const [year, setYear] = useState(YEAR);
  const list = useAsync(() => get<any[]>(`/api/cash/revenue-forecasts?year=${year}`), [year]);
  const codes = useAsync(() => get<any[]>("/api/revenue-codes").catch(() => []), []);
  const accounts = useAsync(() => get<any[]>("/api/bank-accounts").catch(() => []), []);
  const [f, setF] = useState({ source: "CENTRAL_TREASURY", governorate: "", revenueCode: "", currency: "", bankAccount: "", months: Array(12).fill("") as string[] });
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const mn = useMonthName();
  const can = ["TREASURY_HQ", "REGIONAL_TREASURY", "REVENUE_OFFICER"].includes(role);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setError(null); setMsg(null); try { setMsg(ok(await fn())); list.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      <p className="small muted">{t("cash.revenue_help")}</p>
      <div className="ctrl"><Field label={t("ct.year")}><select value={year} onChange={e => setYear(Number(e.target.value))}>{[YEAR, YEAR + 1].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
        {["TREASURY_HQ", "REVENUE_OFFICER"].includes(role) && <button className="btn" onClick={() => act(() => post<any>("/api/cash/revenue-forecasts/import-plans", { year }), r => t("cash.imported", { n: r.codes }))}>{t("cash.import_plans")}</button>}</div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {can && <form className="panel form" data-testid="revenue-form" onSubmit={e => { e.preventDefault(); act(() => post<any>("/api/cash/revenue-forecasts", { year, source: role === "TREASURY_HQ" ? f.source : undefined, governorate: f.governorate || undefined, revenueCode: f.revenueCode, currency: f.currency || undefined, bankAccount: f.bankAccount || undefined, months: f.months.map(v => Number(v) || 0) }), r => t("cash.forecast_saved", { code: r.revenueCode, total: money(r.total) })); }}>
        <div className="eyebrow">{t("cash.revenue_new")}</div>
        <div className="grid3">
          {role === "TREASURY_HQ" && <Field label={t("cash.source")}><select value={f.source} onChange={e => setF({ ...f, source: e.target.value })}>{["CENTRAL_TREASURY", "REVENUE_DEPT", "GOVERNORATE"].map(s => <option key={s} value={s}>{t(`cash.src_${s}`)}</option>)}</select></Field>}
          {role === "TREASURY_HQ" && f.source === "GOVERNORATE" && <Field label={t("cash.governorate")}><input dir="ltr" required value={f.governorate} onChange={e => setF({ ...f, governorate: e.target.value.toUpperCase() })} /></Field>}
          <Field label={t("cash.revenue_code")}><select required value={f.revenueCode} onChange={e => setF({ ...f, revenueCode: e.target.value })}><option value="" />{(codes.data ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.code} · {name(c)}</option>)}</select></Field>
          <Field label={t("cash.currency")} hint={t("cash.currency_hint")}><select value={f.currency} onChange={e => setF({ ...f, currency: e.target.value })}><option value="">SYP</option>{["USD", "EUR", "SAR", "AED", "KWD"].map(c => <option key={c}>{c}</option>)}</select></Field>
          <Field label={t("ap.bank_account")} hint={t("cash.tsa_default")}><select value={f.bankAccount} onChange={e => setF({ ...f, bankAccount: e.target.value })}><option value="">{t("cash.tsa")}</option>{(accounts.data ?? []).map((a: any) => <option key={a.id} value={a.id}>{a.id}</option>)}</select></Field>
        </div>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("cash.revenue_new")}><table><thead><tr>{MONTHS.map(m => <th key={m} className="n">{mn(m)}</th>)}</tr></thead>
          <tbody><tr>{MONTHS.map(m => <td key={m}><input className="n" style={{ width: "7.5em" }} dir="ltr" aria-label={`${t("cash.forecast")} ${mn(m)}`} value={f.months[m - 1]} onChange={e => { const a = [...f.months]; a[m - 1] = e.target.value; setF({ ...f, months: a }); }} /></td>)}</tr></tbody></table></div>
        <div className="ctrl"><button className="btn primary">{t("cash.save_forecast")}</button></div>
      </form>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("cash.tab_revenue")}><table data-testid="revenue-forecasts">
        <thead><tr><th>{t("cash.source")}</th><th>{t("cash.revenue_code")}</th><th>{t("ap.bank_account")}</th><th className="n">{t("rep.total")}</th><th className="n">{t("cash.in_currency")}</th></tr></thead>
        <tbody>{list.data.map((r, i) => <tr key={i}><td>{t(`cash.src_${r.source}`)}{r.governorate && <> · <span className="mono">{r.governorate}</span></>}</td>
          <td><span className="mono">{r.revenue_code}</span> · {name(r)}</td><td className="mono small">{r.bank_account}</td><td className="n">{money(r.total)}</td>
          <td className="n">{r.fc_currency ? `${money(r.fc_total)} ${r.fc_currency} @ ${r.fx_rate}` : "—"}</td></tr>)}</tbody></table></div>}
    </div>
  );
}

/* ---------------- reports ---------------- */

const REPORTS = ["revenue_forecast", "funds_requirement", "cash_requirement", "financial_position", "cash_availability", "bank_month", "bank_year", "unspent_summary", "unspent_detail", "daily_withdrawals", "ytd_receipts"];
const MONTHLY = ["financial_position", "cash_availability", "bank_month", "daily_withdrawals", "ytd_receipts"];
const NUMERIC_TEXT = new Set(["level", "code", "name", "ministry", "classification", "economic", "section", "category", "account", "day", "institution", "region", "opening_source"]);

function Reports({ role }: { role: string }) {
  const { t, money, lang } = useI18n();
  const [report, setReport] = useState("revenue_forecast");
  const [year, setYear] = useState(YEAR), [month, setMonth] = useState(new Date().getMonth() + 1), [regions, setRegions] = useState("");
  const qs = `year=${year}${MONTHLY.includes(report) ? `&month=${month}` : ""}${regions && ["daily_withdrawals", "ytd_receipts"].includes(report) ? `&regions=${regions}` : ""}&lang=${lang}`;
  const rep = useAsync(() => get<any>(`/api/cash/reports/${report}?${qs}`), [report, qs]);
  const mn = useMonthName();
  const head = (c: string) => /^m\d+(_in|_out)?$/.test(c) ? `${mn(Number(c.match(/\d+/)![0]))}${c.endsWith("_in") ? " +" : c.endsWith("_out") ? " −" : ""}` : t(`cashrep.col_${c}`);
  const cell = (c: string, v: any) => v === null || v === undefined ? "—" : NUMERIC_TEXT.has(c) ? (c === "level" ? t(`cashrep.level_${v}`) : c === "section" ? t(`cashrep.sec_${v}`) : c === "name" && ["TOTAL", "SURPLUS", "DEFICIT"].includes(v) ? t(`cashrep.${v}`) : v) : c === "utilisation_pct" ? `${v}%` : typeof v === "number" ? money(v) : v;
  void role;
  return (
    <div className="stack">
      <div className="grid3">
        <Field label={t("ap.report")}><select value={report} onChange={e => setReport(e.target.value)}>{REPORTS.map(r => <option key={r} value={r}>{t(`cashrep.r_${r}`)}</option>)}</select></Field>
        <Field label={t("ct.year")}><select value={year} onChange={e => setYear(Number(e.target.value))}>{[YEAR - 1, YEAR, YEAR + 1].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
        {MONTHLY.includes(report) && <Field label={t("cash.month")}><select value={month} onChange={e => setMonth(Number(e.target.value))}>{MONTHS.map(m => <option key={m} value={m}>{mn(m)}</option>)}</select></Field>}
        {["daily_withdrawals", "ytd_receipts"].includes(report) && <Field label={t("cash.regions")} hint={t("cash.regions_hint")}><input dir="ltr" value={regions} onChange={e => setRegions(e.target.value.toUpperCase())} placeholder="DAM,ALE" /></Field>}
      </div>
      <p className="small muted">{t(`cashrep.h_${report}`)}</p>
      <div className="ctrl">
        <button className="btn" onClick={() => downloadCsv(`/api/cash/reports/${report}?${qs}`, `cash-${report}-${year}`)}>{t("ap.csv")}</button>
        <PrintButton form="export" id={report} compact label={t("ap.hard_copy")} path={`/api/cash/reports/${report}?${qs}&format=pdf&title=${encodeURIComponent(t(`cashrep.r_${report}`))}`} />
      </div>
      <ErrorNote error={rep.error} />
      {!rep.data || rep.data.report !== report ? <Loading /> : <>
        {rep.data.meta?.balance !== undefined && <p data-testid="position"><b>{t(rep.data.meta.balance >= 0 ? "cashrep.SURPLUS" : "cashrep.DEFICIT")}: {money(rep.data.meta.balance)}</b></p>}
        {!rep.data.rows.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t(`cashrep.r_${report}`)}><table data-testid="cash-report" data-report={report}>
          <thead><tr>{rep.data.columns.map((c: string) => <th key={c} className={NUMERIC_TEXT.has(c) ? "" : "n"}>{head(c)}</th>)}</tr></thead>
          <tbody>{rep.data.rows.map((r: any, i: number) => <tr key={i} className={["total", "category", "ministry", "institution"].includes(r.level) || ["OPENING", "CLOSING", "TOTAL"].includes(r.day ?? r.region ?? r.name) ? "total" : ""}>
            {rep.data.columns.map((c: string) => <td key={c} className={NUMERIC_TEXT.has(c) ? (c === "code" || c === "account" || c === "classification" ? "mono" : "") : "n"}>{cell(c, r[c])}</td>)}</tr>)}</tbody></table></div>}
        {report === "cash_availability" && rep.data.meta?.details && <div className="stack small">{rep.data.meta.details.filter((d: any) => d.receipts.length || d.loans.length || d.payments.length).map((d: any) => <div key={d.account}>
          <b className="mono">{d.account}</b>: {d.receipts.map((x: any) => `${x.code} ${money(x.amount)}`).join(" · ")}{d.loans.length > 0 && <> · {t("cashrep.col_loans")}: {d.loans.map((x: any) => `${x.ref} ${money(x.amount_fc)} ${x.currency}`).join(" · ")}</>}
          {d.payments.length > 0 && <> · {t("cashrep.col_payments")}: {d.payments.map((x: any) => `${x.category} ${money(x.amount)}`).join(" · ")}</>}</div>)}</div>}
      </>}
    </div>
  );
}

/* ---------------- year-end rollover and history ---------------- */

function Rollover({ role }: { role: string }) {
  const { t, money } = useI18n();
  const hist = useAsync(() => get<any>("/api/cash/history"), []);
  const [copyPlans, setCopyPlans] = useState(true), [copyForecasts, setCopyForecasts] = useState(true);
  const [res, setRes] = useState<any>(null);
  const [error, setError] = useState<any>(null);
  return (
    <div className="stack">
      <p className="small muted">{t("cash.rollover_help")}</p>
      {role === "TREASURY_HQ" && <div className="panel stack" data-testid="rollover-form">
        <div className="eyebrow">{t("cash.rollover_title", { from: String(YEAR), to: String(YEAR + 1) })}</div>
        <label className="ctrl"><input type="checkbox" checked={copyPlans} onChange={e => setCopyPlans(e.target.checked)} /> {t("cash.copy_plans")}</label>
        <label className="ctrl"><input type="checkbox" checked={copyForecasts} onChange={e => setCopyForecasts(e.target.checked)} /> {t("cash.copy_forecasts")}</label>
        <div className="ctrl"><button className="btn primary" onClick={async () => { setError(null); try { setRes(await post("/api/cash/rollover", { year: YEAR, copyPlans, copyForecasts })); hist.reload(); } catch (e) { setError(e); } }}>{t("cash.rollover")}</button></div>
      </div>}
      <ErrorNote error={error || hist.error} />
      {res && <div className="note ok" role="status" data-testid="rollover-result">
        {t("cash.rolled", { to: String(res.toYear), accounts: res.balances.length, forecasts: res.forecasts, plans: res.plans.copied })}
        {res.plans.noLine.length > 0 && <div className="small">{t("cash.no_line", { n: res.plans.noLine.length })}</div>}
        {res.provisional && <div className="small">{t("cash.provisional")}</div>}
        <ul className="small">{res.balances.filter((b: any) => b.balance).map((b: any) => <li key={b.account}><span className="mono">{b.account}</span>: {money(b.balance)}</li>)}</ul>
      </div>}
      <div className="eyebrow">{t("cash.history", { n: hist.data?.retentionYears ?? 5 })}</div>
      {hist.data && <div className="tbl" tabIndex={0} role="region" aria-label={t("cash.history", { n: hist.data?.retentionYears ?? 5 })}><table data-testid="cash-history">
        <thead><tr><th>{t("ct.year")}</th><th className="n">{t("cash.funds")}</th><th className="n">{t("cash.plan")} ({t("cash.cash")})</th><th className="n">{t("cash.actual")}</th><th className="n">{t("cash.revenue_forecast")}</th><th>{t("cash.status")}</th></tr></thead>
        <tbody>{hist.data.years.map((y: any) => <tr key={y.year}><td>{y.year}</td><td className="n">{money(y.plannedFunds)}</td><td className="n">{money(y.plannedCash)}</td>
          <td className="n">{money(y.actualCash)} <span className="small muted">{y.actualCash ? t(`cash.from_${y.source}`) : ""}</span></td><td className="n">{money(y.revenueForecast)}</td>
          <td>{y.rolledOver ? <span className="chip ok">{t("cash.rolled_over")}</span> : ""}</td></tr>)}</tbody></table></div>}
    </div>
  );
}
