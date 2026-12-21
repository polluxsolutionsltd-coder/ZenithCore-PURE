/*
 * GRP 8 – payroll, stage 2 screens: checks before a run (consistency, changes since the last
 * run, contract ends), variations for groups, period reports, wage-bill analysis with models
 * and simulations, salary increase sessions, and the payroll reference data.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";
import { downloadCsv } from "./Governance";

const thisMonth = () => new Date().toISOString().slice(0, 7);
const yearStart = () => `${new Date().getFullYear()}-01`;
const list = (s: string) => s.split(",").map(x => x.trim()).filter(Boolean);
const MINISTRIES = ["MIN-0203", "MIN-0410"];

function useAct(after: () => void) {
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok?: string) => { setError(null); setMsg(null); try { const r = await fn(); if (ok) setMsg(ok); after(); return r; } catch (e) { setError(e); } };
  return { act, notes: <><ErrorNote error={error} />{msg && <div className="note ok" role="status">{msg}</div>}</> };
}
function Grid({ rows, cols, label, testid }: { rows: any[]; cols: [string, string, ((v: any, r: any) => React.ReactNode)?][]; label: string; testid?: string }) {
  const { t } = useI18n();
  if (!rows.length) return <p className="muted small">{t("common.none")}</p>;
  return <div className="tbl" tabIndex={0} role="region" aria-label={label}><table data-testid={testid}>
    <thead><tr>{cols.map(([k, h]) => <th key={k} className="small">{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([k, , f]) => <td key={k} className={typeof r[k] === "number" ? "n small" : "small"}>{f ? f(r[k], r) : r[k] === null || r[k] === undefined ? "—" : String(r[k])}</td>)}</tr>)}</tbody>
  </table></div>;
}

/* ---------------- checks before a run ---------------- */

export function Checks({ role }: { role: string }) {
  const { t, money, date, day } = useI18n();
  const [f, setF] = useState({ ministryId: "MIN-0203", period: thisMonth() });
  const [check, setCheck] = useState<any>(null);
  const [changes, setChanges] = useState<any>(null);
  const ends = useAsync(() => get<any[]>("/api/payroll/alerts/contract-end"), []);
  const { act, notes } = useAct(() => undefined);
  return (
    <div className="stack">
      <p className="small muted">{t("prm.checks_help")}</p>
      <div className="ctrl">
        <select aria-label={t("field.ministry")} value={f.ministryId} onChange={e => setF({ ...f, ministryId: e.target.value })}>{MINISTRIES.map(m => <option key={m}>{m}</option>)}</select>
        <input type="month" aria-label={t("pr.period")} value={f.period} onChange={e => setF({ ...f, period: e.target.value })} />
        <button className="btn primary" onClick={() => act(() => get(`/api/payroll/consistency?ministryId=${f.ministryId}&period=${f.period}`).then(setCheck))}>{t("prm.run_check")}</button>
        <button className="btn" onClick={() => act(() => get(`/api/payroll/changes?ministryId=${f.ministryId}`).then(setChanges))}>{t("prm.show_changes")}</button>
      </div>
      {notes}
      {check && <div className="panel stack" data-testid="consistency">
        <div className="row-between"><b>{t("prm.check_title", { ministry: check.ministryId, period: check.period })}</b>
          <PrintButton form="payroll-consistency" id={check.period} label={t("prm.print")} path={`/api/payroll/print/consistency?ministryId=${check.ministryId}&period=${check.period}`} compact /></div>
        {check.ok ? <div className="note ok" role="status">{t("prm.check_ok", { n: check.employees, w: check.warnings })}</div>
          : <div className="note bad" role="alert">{t("prm.check_blocked", { n: check.blocking })}</div>}
        <Grid label={t("prm.findings")} testid="findings" rows={check.findings} cols={[
          ["check", t("prm.check"), v => t(`prm.ck_${v}`)], ["severity", t("prm.effect"), v => <span className={`chip ${v === "BLOCKING" ? "bad" : "warn"}`}>{t(`prm.sev_${v}`)}</span>],
          ["employee_no", t("prm.subject"), (v, r) => v ?? r.subject ?? "—"], ["detail", t("prm.details"), v => Object.entries(v).map(([k, x]) => `${k}: ${x ?? "—"}`).join(" · ")]]} />
      </div>}
      {changes && <div className="panel stack" data-testid="changes">
        <div className="row-between"><b>{t("prm.changes_title", { since: date(changes.since) })}</b>
          <div className="ctrl"><button className="btn" onClick={() => downloadCsv(`/api/payroll/changes?ministryId=${changes.ministryId}`, "payroll-changes").catch(() => undefined)}>CSV</button>
            <PrintButton form="payroll-changes" id={changes.ministryId} label={t("prm.print")} path={`/api/payroll/print/changes?ministryId=${changes.ministryId}`} compact /></div></div>
        <Grid label={t("prm.changes")} rows={changes.changes} cols={[["at", t("prm.when"), v => date(v)], ["actor", t("prm.who")], ["level", t("prm.level"), v => t(`prm.lv_${v}`)],
          ["action", t("prm.change")], ["employee_no", t("prm.employee"), (v, r) => v ? `${v} ${r.employee_name ?? ""}` : "—"], ["detail", t("prm.details")]]} />
      </div>}
      <div className="eyebrow">{t("prm.contract_ends")}</div>
      <p className="small muted">{t("prm.contract_ends_help")}</p>
      {!ends.data ? <Loading /> : <Grid label={t("prm.contract_ends")} testid="contract-ends" rows={ends.data} cols={[
        ["employee_no", t("prm.employee"), (v, r) => `${v} · ${r.full_name_ar}`], ["ministry_id", t("field.ministry")], ["contract_end", t("prm.contract_end"), (v, r) => <>{day(v)}{r.overdue && <span className="chip bad">{t("prm.overdue")}</span>}</>],
        ["daysPaidInLastMonth", t("prm.days_last_month"), (v, r) => `${v} / ${r.daysInLastMonth}`], ["proratedBasic", t("prm.prorated_basic"), v => money(v)], ["nextRunPeriod", t("prm.next_run")]]} />}
      {role === "HR_OFFICER" && <p className="small muted">{t("prm.contract_ends_action")}</p>}
    </div>
  );
}

/* ---------------- variations for a group ---------------- */

export function Groups({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const batches = useAsync(() => get<any[]>("/api/payroll/variation-batches"), []);
  const els = useAsync(() => get<any[]>("/api/payroll/elements"), []);
  const { act, notes } = useAct(() => batches.reload());
  const [f, setF] = useState<Record<string, string>>({ period: thisMonth(), ministryId: "MIN-0203", method: "AMOUNT" });
  const [reason, setReason] = useState("");
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = () => act(() => post("/api/payroll/variation-batches", {
    period: f.period, ministryId: f.ministryId, element: f.element, method: f.method, value: f.method === "AMOUNT" ? Number(f.value) : Number(f.value) / 100, reason: f.reason,
    criteria: { units: list(f.units ?? ""), grades: list(f.grades ?? ""), jobs: list(f.jobs ?? ""), categories: list(f.categories ?? ""), employees: list(f.employees ?? "") },
  }), t("prm.batch_sent"));
  return (
    <div className="stack">
      <p className="small muted">{t("prm.groups_help")}</p>
      {notes}
      {role === "HR_OFFICER" && <div className="panel form" data-testid="new-batch">
        <div className="grid4">
          <Field label={t("pr.period")}><input type="month" value={f.period} onChange={set("period")} /></Field>
          <Field label={t("field.ministry")}><select value={f.ministryId} onChange={set("ministryId")}>{MINISTRIES.map(m => <option key={m}>{m}</option>)}</select></Field>
          <Field label={t("prl.element")}><select value={f.element ?? ""} onChange={set("element")}><option value="" />{(els.data ?? []).filter(x => x.active).map(x => <option key={x.code} value={x.code}>{x.code} · {name(x)}</option>)}</select></Field>
          <Field label={t("prm.method")}><select value={f.method} onChange={set("method")}><option value="AMOUNT">{t("prm.m_AMOUNT")}</option><option value="PCT_BASIC">{t("prm.m_PCT_BASIC")}</option></select></Field>
          <Field label={f.method === "AMOUNT" ? t("prl.amount") : t("prl.rate_pct")}><input dir="ltr" inputMode="decimal" value={f.value ?? ""} onChange={set("value")} /></Field>
          <Field label={t("prm.units")}><input dir="ltr" placeholder="SU-0203-01" value={f.units ?? ""} onChange={set("units")} /></Field>
          <Field label={t("prm.grades")}><input dir="ltr" placeholder="1A,2A" value={f.grades ?? ""} onChange={set("grades")} /></Field>
          <Field label={t("prm.categories")}><input dir="ltr" placeholder="B,C" value={f.categories ?? ""} onChange={set("categories")} /></Field>
          <Field label={t("prm.jobs")}><input dir="ltr" placeholder="NURSE-ICU" value={f.jobs ?? ""} onChange={set("jobs")} /></Field>
          <Field label={t("prm.employees")}><input dir="ltr" placeholder="EMP-00003,EMP-00005" value={f.employees ?? ""} onChange={set("employees")} /></Field>
        </div>
        <Field label={t("prl.reason")}><input value={f.reason ?? ""} onChange={set("reason")} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={submit}>{t("prm.send_batch")}</button></div>
      </div>}
      {role === "MINISTRY_APPROVER" && <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>}
      {!batches.data ? <Loading /> : <Grid label={t("prm.batches")} testid="batches" rows={batches.data} cols={[
        ["ref", t("prl.ref")], ["period", t("pr.period")], ["ministry_id", t("field.ministry")], ["element", t("prl.element"), (v, r) => `${v} · ${name(r)}`],
        ["value", t("prm.value"), (v, r) => r.method === "AMOUNT" ? money(v) : `${(v * 100).toFixed(2)}%`], ["criteria", t("prm.selection"), v => Object.entries(v).map(([k, x]) => `${k}: ${(x as string[]).join(",")}`).join(" · ") || t("prm.all_staff")],
        ["employees", t("pr.employees")], ["total", t("prl.amount"), v => money(v)], ["reason", t("prl.reason"), (v, r) => <>{v}<div className="muted">{r.created_by} · {date(r.created_at)}</div></>],
        ["status", t("pay.status"), (v, r) => <>{<span className={`chip ${v === "APPROVED" ? "ok" : v === "REJECTED" ? "bad" : "warn"}`}>{t(`prl.vs_${v}`)}</span>}
          {role === "MINISTRY_APPROVER" && v === "PENDING" && <div className="ctrl"><button className="btn primary" onClick={() => act(() => post(`/api/payroll/variation-batches/${r.id}/decision`, { decision: "approve", reason }))}>{t("prl.approve")}</button>
            <button className="btn danger" onClick={() => act(() => post(`/api/payroll/variation-batches/${r.id}/decision`, { decision: "reject", reason }))}>{t("gl.reject")}</button></div>}</>]]} />}
    </div>
  );
}

/* ---------------- reports ---------------- */

export function Reports() {
  const { t, money, name } = useI18n();
  const [f, setF] = useState({ from: yearStart(), to: thisMonth(), ministries: "" });
  const qs = `from=${f.from}&to=${f.to}&ministries=${encodeURIComponent(f.ministries)}`;
  const pay = useAsync(() => get<any[]>(`/api/payroll/reports/pay-by-period?${qs}`), [qs]);
  const ded = useAsync(() => get<any[]>(`/api/payroll/reports/deductions-by-period?${qs}`), [qs]);
  const centres = useAsync(() => get<any[]>("/api/payroll/reports/centres"), []);
  const codes = useAsync(() => get<any[]>("/api/payroll/reports/cost-codes"), []);
  const el = (r: any) => r.element === "BASIC" ? t("prl.basic") : r.element === "TAX" ? t("pr.tax") : name(r);
  return (
    <div className="stack">
      <div className="ctrl">
        <input type="month" aria-label={t("prm.from")} value={f.from} onChange={e => setF({ ...f, from: e.target.value })} />
        <input type="month" aria-label={t("prm.to")} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} />
        <input dir="ltr" aria-label={t("prm.ministries")} placeholder="MIN-0203,MIN-0410" value={f.ministries} onChange={e => setF({ ...f, ministries: e.target.value })} />
      </div>
      <div className="row-between"><div className="eyebrow">{t("prm.pay_by_period")}</div><button className="btn" onClick={() => downloadCsv(`/api/payroll/reports/pay-by-period?${qs}`, "pay-by-period").catch(() => undefined)}>CSV</button></div>
      <ErrorNote error={pay.error} />
      {pay.data && <Grid label={t("prm.pay_by_period")} testid="pay-by-period" rows={pay.data} cols={[["ministry_id", t("field.ministry")], ["period", t("pr.period")], ["element", t("prl.element"), (_, r) => el(r)], ["employees", t("pr.employees")], ["amount", t("prl.amount"), v => money(v)]]} />}
      <div className="row-between"><div className="eyebrow">{t("prm.deductions_by_period")}</div><button className="btn" onClick={() => downloadCsv(`/api/payroll/reports/deductions-by-period?${qs}`, "deductions-by-period").catch(() => undefined)}>CSV</button></div>
      {ded.data && <Grid label={t("prm.deductions_by_period")} rows={ded.data} cols={[["ministry_id", t("field.ministry")], ["period", t("pr.period")], ["element", t("prl.element"), (_, r) => el(r)], ["employees", t("pr.employees")], ["amount", t("prl.amount"), v => money(v)]]} />}
      <div className="row-between"><div className="eyebrow">{t("prm.centres")}</div><button className="btn" onClick={() => downloadCsv("/api/payroll/reports/centres", "disbursement-centres").catch(() => undefined)}>CSV</button></div>
      {centres.data && <Grid label={t("prm.centres")} testid="centres" rows={centres.data} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, r) => name(r)], ["address", t("prm.address")], ["treasury_office", t("prm.treasury"), (_, r) => name({ name_en: r.treasury_en, name_ar: r.treasury_ar, name_fr: r.treasury_fr }) || "—"],
        ["paymaster", t("prm.paymaster")], ["employees", t("pr.employees")]]} />}
      <div className="row-between"><div className="eyebrow">{t("prm.cost_codes")}</div><button className="btn" onClick={() => downloadCsv("/api/payroll/reports/cost-codes", "cost-codes").catch(() => undefined)}>CSV</button></div>
      {codes.data && <Grid label={t("prm.cost_codes")} testid="cost-codes" rows={codes.data} cols={[["cost_code", t("prm.cost_code")], ["ministry_id", t("field.ministry"), (_, r) => name({ name_en: r.ministry_en, name_ar: r.ministry_ar, name_fr: r.ministry_fr })], ["address", t("prm.address")],
        ["spending_unit_id", t("prm.unit")], ["economic", t("prm.economic")], ["warrants", t("prm.warrants")], ["allotment", t("prm.allotment"), v => money(v)]]} />}
    </div>
  );
}

/* ---------------- analysis, models and simulations ---------------- */

const GROUPS = ["ministry", "period", "category", "employment_type", "grade", "job", "gender", "unit"];
export function Analysis({ role }: { role: string }) {
  const { t, money } = useI18n();
  const [f, setF] = useState({ from: yearStart(), to: thisMonth(), groupBy: "category", ministry: "" });
  const wb = useAsync(() => get<any>(`/api/payroll/analysis/wage-bill?from=${f.from}&to=${f.to}&groupBy=${f.groupBy}${f.ministry ? `&ministry=${f.ministry}` : ""}`), [f.from, f.to, f.groupBy, f.ministry]);
  return (
    <div className="stack">
      <p className="small muted">{t("prm.analysis_help")}</p>
      <div className="ctrl">
        <input type="month" aria-label={t("prm.from")} value={f.from} onChange={e => setF({ ...f, from: e.target.value })} />
        <input type="month" aria-label={t("prm.to")} value={f.to} onChange={e => setF({ ...f, to: e.target.value })} />
        <select aria-label={t("prm.group_by")} value={f.groupBy} onChange={e => setF({ ...f, groupBy: e.target.value })}>{GROUPS.map(g => <option key={g} value={g}>{t(`prm.g_${g}`)}</option>)}</select>
        <select aria-label={t("field.ministry")} value={f.ministry} onChange={e => setF({ ...f, ministry: e.target.value })}><option value="">{t("prm.all_ministries")}</option>{MINISTRIES.map(m => <option key={m}>{m}</option>)}</select>
      </div>
      <ErrorNote error={wb.error} />
      {wb.data && <>
        <div className="kpis"><div className="kpi"><span>{t("prm.wage_bill")}</span><b>{money(wb.data.total)}</b><small>{t("prm.cost_note")}</small></div></div>
        <Grid label={t("prm.wage_bill")} testid="wage-bill" rows={wb.data.rows} cols={[["k", t(`prm.g_${wb.data.groupBy}`)], ["employees", t("pr.employees")], ["gross", t("pr.gross"), v => money(v)], ["deductions", t("prl.deductions"), v => money(v)],
          ["tax", t("pr.tax"), v => money(v)], ["net", t("pr.net"), v => money(v)], ["employer", t("prl.employer"), v => money(v)], ["cost", t("prm.cost"), v => money(v)], ["share", t("prm.share"), v => v === null ? "—" : `${v}%`]]} />
      </>}
      <Simulations />
      <Models role={role} />
    </div>
  );
}

function Simulations() {
  const { t, money, date } = useI18n();
  const sims = useAsync(() => get<any[]>("/api/payroll/simulations"), []);
  const [f, setF] = useState<Record<string, string>>({ basePeriod: thisMonth(), globalPct: "5" });
  const [res, setRes] = useState<any>(null);
  const [sel, setSel] = useState<number[]>([]);
  const [cmp, setCmp] = useState<any>(null);
  const { act, notes } = useAct(() => sims.reload());
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const assumptions = () => {
    const a: any = {};
    if (f.globalPct) a.globalPct = Number(f.globalPct) / 100;
    if (f.hcCategory && (f.hcCount || f.hcPct)) a.headcount = [{ category: f.hcCategory, ...(f.hcCount ? { count: Number(f.hcCount) } : { pct: Number(f.hcPct) / 100 }) }];
    if (f.payCategory && f.payPct) a.averagePay = [{ category: f.payCategory, pct: Number(f.payPct) / 100 }];
    if (f.elAction && f.element) a.elements = [{ action: f.elAction, element: f.element, ...(f.elAmount ? { amount: Number(f.elAmount) } : {}), ...(f.elPct ? { pct: Number(f.elPct) / 100 } : {}), ...(f.elCategory ? { category: f.elCategory } : {}) }];
    return a;
  };
  const run = (save: boolean) => act(async () => setRes(await post("/api/payroll/simulations", { name: f.name, basePeriod: f.basePeriod, assumptions: assumptions(), save })), save ? t("prm.sim_saved") : undefined);
  return (
    <div className="panel stack" data-testid="simulations">
      <div className="eyebrow">{t("prm.simulations")}</div>
      <p className="small muted">{t("prm.sim_help")}</p>
      {notes}
      <div className="grid4">
        <Field label={t("prm.sim_name")}><input value={f.name ?? ""} onChange={set("name")} /></Field>
        <Field label={t("prm.base_period")}><input type="month" value={f.basePeriod} onChange={set("basePeriod")} /></Field>
        <Field label={t("prm.global_pct")}><input dir="ltr" inputMode="decimal" value={f.globalPct ?? ""} onChange={set("globalPct")} /></Field>
        <Field label={t("prm.hc_category")}><input dir="ltr" placeholder="B" value={f.hcCategory ?? ""} onChange={set("hcCategory")} /></Field>
        <Field label={t("prm.hc_count")}><input dir="ltr" inputMode="numeric" value={f.hcCount ?? ""} onChange={set("hcCount")} /></Field>
        <Field label={t("prm.hc_pct")}><input dir="ltr" inputMode="decimal" value={f.hcPct ?? ""} onChange={set("hcPct")} /></Field>
        <Field label={t("prm.pay_category")}><input dir="ltr" placeholder="C" value={f.payCategory ?? ""} onChange={set("payCategory")} /></Field>
        <Field label={t("prm.pay_pct")}><input dir="ltr" inputMode="decimal" value={f.payPct ?? ""} onChange={set("payPct")} /></Field>
        <Field label={t("prm.el_action")}><select value={f.elAction ?? ""} onChange={set("elAction")}><option value="">—</option>{["ADD", "REMOVE", "CHANGE"].map(a => <option key={a} value={a}>{t(`prm.ea_${a}`)}</option>)}</select></Field>
        <Field label={t("prl.element")}><input dir="ltr" placeholder="COLA" value={f.element ?? ""} onChange={e => setF({ ...f, element: e.target.value.toUpperCase() })} /></Field>
        <Field label={t("prm.el_amount")}><input dir="ltr" inputMode="decimal" value={f.elAmount ?? ""} onChange={set("elAmount")} /></Field>
        <Field label={t("prm.el_pct")}><input dir="ltr" inputMode="decimal" value={f.elPct ?? ""} onChange={set("elPct")} /></Field>
      </div>
      <div className="ctrl"><button className="btn" onClick={() => run(false)}>{t("prm.simulate")}</button><button className="btn primary" onClick={() => run(true)}>{t("prm.simulate_save")}</button></div>
      {res && <div className="stack" data-testid="sim-result">
        <div className="kpis">
          <div className="kpi"><span>{t("prm.baseline_annual")}</span><b>{money(res.baseline.total.annualCost)}</b></div>
          <div className="kpi"><span>{t("prm.scenario_annual")}</span><b>{money(res.scenario.total.annualCost)}</b></div>
          <div className="kpi"><span>{t("prm.delta")}</span><b>{money(res.delta.annualCost)}</b><small>{res.delta.pct === null ? "" : `${res.delta.pct}%`} · {t("prm.staff_delta", { n: res.delta.employees })}</small></div>
        </div>
        <Grid label={t("prm.simulations")} rows={res.scenario.rows.map((r: any) => ({ ...r, base: res.baseline.rows.find((b: any) => b.category === r.category)?.annualCost ?? 0 }))}
          cols={[["category", t("prm.g_category")], ["employees", t("pr.employees")], ["base", t("prm.baseline_annual"), v => money(v)], ["annualCost", t("prm.scenario_annual"), v => money(v)]]} />
      </div>}
      <div className="eyebrow">{t("prm.saved_sims")}</div>
      {sims.data && <Grid label={t("prm.saved_sims")} testid="saved-sims" rows={sims.data} cols={[
        ["id", "", (v) => <input type="checkbox" aria-label={t("prm.pick_compare")} checked={sel.includes(v)} onChange={() => setSel(sel.includes(v) ? sel.filter(x => x !== v) : [...sel, v])} />],
        ["ref", t("prl.ref")], ["name", t("prm.sim_name")], ["base_period", t("prm.base_period")], ["delta", t("prm.delta"), v => `${money(v?.annualCost)} (${v?.pct ?? "—"}%)`], ["created_by", t("prm.who"), (v, r) => `${v} · ${date(r.created_at)}`]]} />}
      <div className="ctrl"><button className="btn" disabled={sel.length < 2} onClick={() => act(async () => setCmp(await get(`/api/payroll/simulations/compare?ids=${sel.join(",")}`)))}>{t("prm.compare")}</button></div>
      {cmp && <Grid label={t("prm.compare")} testid="sim-compare" rows={cmp.byCategory} cols={[["category", t("prm.g_category")], ["baseline", t("prm.baseline_annual"), v => money(v)],
        ...cmp.simulations.map((s: any) => [s.ref, `${s.ref} · ${s.name}`, (v: any) => money(v)] as [string, string, (v: any) => string])]} />}
    </div>
  );
}

function Models({ role }: { role: string }) {
  const { t, name, pct, money } = useI18n();
  const models = useAsync(() => get<any[]>("/api/payroll/models"), []);
  const [ap, setAp] = useState<Record<string, string>>({ fromPeriod: thisMonth() });
  const { act, notes } = useAct(() => models.reload());
  return (
    <div className="panel stack" data-testid="models">
      <div className="eyebrow">{t("prm.models")}</div>
      <p className="small muted">{t("prm.models_help")}</p>
      {notes}
      {models.data && <Grid label={t("prm.models")} rows={models.data} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, r) => name(r)],
        ["elements", t("prm.elements"), v => v.map((e: any) => `${e.element}${e.rate !== null ? ` ${pct(e.rate)}` : e.amount !== null ? ` ${money(e.amount)}` : ""}`).join(" · ")], ["employees", t("pr.employees")]]} />}
      {role === "HR_OFFICER" && <div className="ctrl">
        <select aria-label={t("prm.models")} value={ap.model ?? ""} onChange={e => setAp({ ...ap, model: e.target.value })}><option value="">{t("prm.models")}</option>{(models.data ?? []).map(m => <option key={m.code} value={m.code}>{m.code}</option>)}</select>
        <input type="month" aria-label={t("prm.from")} value={ap.fromPeriod} onChange={e => setAp({ ...ap, fromPeriod: e.target.value })} />
        <input dir="ltr" aria-label={t("prm.employees")} placeholder="EMP-00004,EMP-00008" value={ap.employees ?? ""} onChange={e => setAp({ ...ap, employees: e.target.value })} />
        <button className="btn" onClick={() => act(() => post(`/api/payroll/models/${ap.model}/apply`, { fromPeriod: ap.fromPeriod, criteria: { employees: list(ap.employees ?? "") } }), t("prm.model_applied"))}>{t("prm.apply_model")}</button>
      </div>}
    </div>
  );
}

/* ---------------- salary increase sessions ---------------- */

export function Increases({ role, orgId }: { role: string; orgId?: string }) {
  const { t, money, date, day } = useI18n();
  const sessions = useAsync(() => get<any[]>("/api/payroll/increases"), []);
  const [f, setF] = useState<Record<string, string>>({ effectivePeriod: thisMonth(), pct: "5" });
  const [note, setNote] = useState("");
  const { act, notes } = useAct(() => sessions.reload());
  const mof = role === "HR_OFFICER" && orgId === "MOF";
  const step = (id: number, s: string) => act(() => post(`/api/payroll/increases/${id}/step`, { step: s, note }).then(() => setNote("")));
  const can = (s: any) => [mof && s.status === "DRAFT" && "SUBMIT", role === "BUDGET_DIRECTOR" && s.status === "SUBMITTED" && "COST", role === "TREASURY_HQ" && s.status === "COSTED" && "APPROVE",
    mof && s.status === "APPROVED" && "APPLY", ["BUDGET_DIRECTOR", "TREASURY_HQ"].includes(role) && ["SUBMITTED", "COSTED"].includes(s.status) && "REJECT"].filter(Boolean) as string[];
  return (
    <div className="stack">
      <p className="small muted">{t("prm.increases_help")}</p>
      {notes}
      {mof && <div className="panel form" data-testid="new-increase">
        <div className="grid4">
          <Field label={t("prm.title")}><input value={f.title ?? ""} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
          <Field label={t("prm.effective")}><input type="month" value={f.effectivePeriod} onChange={e => setF({ ...f, effectivePeriod: e.target.value })} /></Field>
          <Field label={t("prm.increase_pct")}><input dir="ltr" inputMode="decimal" value={f.pct} onChange={e => setF({ ...f, pct: e.target.value })} /></Field>
          <Field label={t("prm.categories")}><input dir="ltr" placeholder="A,B" value={f.categories ?? ""} onChange={e => setF({ ...f, categories: e.target.value })} /></Field>
        </div>
        <label className="small"><input type="checkbox" checked={f.raiseScales === "1"} onChange={e => setF({ ...f, raiseScales: e.target.checked ? "1" : "" })} /> {t("prm.raise_scales")}</label>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/payroll/increases", { title: f.title, effectivePeriod: f.effectivePeriod,
          rule: { pct: Number(f.pct) / 100, categories: list(f.categories ?? "").length ? list(f.categories!) : undefined, raiseScales: f.raiseScales === "1" } }), t("prm.increase_created"))}>{t("prm.open_session")}</button></div>
      </div>}
      <Field label={t("prm.step_note")}><input value={note} onChange={e => setNote(e.target.value)} /></Field>
      {!sessions.data ? <Loading /> : sessions.data.map(s => (
        <article key={s.id} className="panel stack" data-testid={`increase-${s.ref}`}>
          <div className="row-between"><div><b className="mono">{s.ref}</b> · {s.title} · {t("prm.from_period", { p: s.effective_period })}</div>
            <span className={`chip ${s.status === "APPLIED" ? "ok" : s.status === "REJECTED" ? "bad" : "warn"}`}>{t(`prm.is_${s.status}`)}</span></div>
          <div className="small">{t("prm.increase_summary", { pct: (s.rule.pct * 100).toFixed(2), n: s.employees, cost: money(s.monthly_cost) })}{s.rule.raiseScales ? ` · ${t("prm.raise_scales")}` : ""}</div>
          {s.nextDue && <div className={`small ${s.overdue ? "bad" : "muted"}`}>{t("prm.due", { d: day(s.nextDue) })}{s.overdue && ` · ${t("prm.overdue")}`}</div>}
          <ol className="small">{s.steps.map((x: any, i: number) => <li key={i}>{t(`prm.st_${x.step}`)} · {x.actor} · {date(x.at)}{x.note ? ` · ${x.note}` : ""}{x.signature ? ` · ✒ ${x.signature.slice(0, 16)}` : ""}</li>)}</ol>
          {can(s).length > 0 && <div className="ctrl">{can(s).map(k => <button key={k} className={`btn ${k === "REJECT" ? "danger" : "primary"}`} onClick={() => step(s.id, k)}>{t(`prm.do_${k}`)}</button>)}</div>}
        </article>
      ))}
    </div>
  );
}

/* ---------------- reference data ---------------- */

export function Reference({ role, orgId }: { role: string; orgId?: string }) {
  const { t, name, money } = useI18n();
  const ref = useAsync(() => get<any>("/api/payroll/reference"), []);
  const [c, setC] = useState<Record<string, string>>({});
  const [lv, setLv] = useState<Record<string, string>>({});
  const { act, notes } = useAct(() => ref.reload());
  const mof = role === "ADMIN" || (role === "HR_OFFICER" && orgId === "MOF");
  if (!ref.data) return <><ErrorNote error={ref.error} /><Loading /></>;
  const r = ref.data;
  return (
    <div className="stack" data-testid="payroll-reference">
      <p className="small muted">{t("prm.reference_help")}</p>
      {notes}
      <div className="eyebrow">{t("prm.position_controls")}</div>
      <Grid label={t("prm.position_controls")} rows={r.positionControls} cols={[["ministry_id", t("field.ministry"), (_, x) => name(x)], ["positions", t("prm.positions")], ["ceiling", t("prm.ceiling")]]} />
      <div className="eyebrow">{t("prm.pay_methods")}</div>
      <Grid label={t("prm.pay_methods")} rows={r.payMethods} cols={[["code", t("prm.code")], ["method", t("prm.method"), v => t(`prm.pm_${v}`)]]} />
      <div className="eyebrow">{t("prm.centres")}</div>
      <Grid label={t("prm.centres")} rows={r.centres} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)], ["address", t("prm.address")], ["treasury_office", t("prm.treasury")], ["paymaster", t("prm.paymaster")], ["active", t("prm.active"), v => v ? "✓" : "—"]]} />
      {mof && <div className="ctrl" data-testid="new-centre">
        {(["code", "nameAr", "nameEn", "nameFr", "address", "treasuryOffice", "paymaster"] as const).map(k => <input key={k} aria-label={t(`prm.c_${k}`)} placeholder={t(`prm.c_${k}`)} dir={["code", "treasuryOffice"].includes(k) ? "ltr" : undefined} value={c[k] ?? ""} onChange={e => setC({ ...c, [k]: k === "code" ? e.target.value.toUpperCase() : e.target.value })} />)}
        <button className="btn" onClick={() => act(() => post("/api/payroll/centres", c), t("hro.saved"))}>{t("common.save")}</button>
      </div>}
      <div className="eyebrow">{t("prm.treasury_offices")}</div>
      <Grid label={t("prm.treasury_offices")} rows={r.treasuryOffices} cols={[["id", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)], ["governorate", t("hro.governorate")]]} />
      <div className="eyebrow">{t("prm.leave_codes")}</div>
      <Grid label={t("prm.leave_codes")} rows={r.leaveTypes} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)], ["paid", t("prm.paid"), v => v ? "✓" : "—"]]} />
      {mof && <div className="ctrl" data-testid="new-leave-type">
        {(["code", "nameAr", "nameEn", "nameFr"] as const).map(k => <input key={k} aria-label={t(`prm.c_${k}`)} placeholder={t(`prm.c_${k}`)} dir={k === "code" ? "ltr" : undefined} value={lv[k] ?? ""} onChange={e => setLv({ ...lv, [k]: k === "code" ? e.target.value.toUpperCase() : e.target.value })} />)}
        <label className="small"><input type="checkbox" checked={lv.paid !== "0"} onChange={e => setLv({ ...lv, paid: e.target.checked ? "1" : "0" })} /> {t("prm.paid")}</label>
        <button className="btn" onClick={() => act(() => post("/api/payroll/leave-types", { ...lv, paid: lv.paid !== "0" }), t("hro.saved"))}>{t("common.save")}</button>
      </div>}
      <div className="eyebrow">{t("prm.pay_scales")}</div>
      <Grid label={t("prm.pay_scales")} rows={r.payScales} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)], ["min_gross", t("prm.min"), v => money(v)], ["max_gross", t("prm.max"), v => money(v)]]} />
      <div className="eyebrow">{t("prm.status_codes")}</div>
      <Grid label={t("prm.status_codes")} rows={r.statusCodes} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)], ["paid", t("prm.paid"), v => v ? "✓" : "—"]]} />
      <div className="eyebrow">{t("prm.institutions")}</div>
      <Grid label={t("prm.institutions")} rows={r.institutions} cols={[["id", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)], ["governorate", t("hro.governorate")], ["address", t("prm.address")]]} />
    </div>
  );
}
