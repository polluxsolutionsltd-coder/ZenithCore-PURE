/*
 * GRP 6 – payroll: runs (calculate, funds check, approve, transfers), pay elements and
 * their dated rates, variations (four eyes), the payroll calendar and biometric enrolment.
 */
import React, { useState } from "react";
import { EnrolmentDesk } from "./HRPortal";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";
import { downloadCsv } from "./Governance";
import { Analysis, Checks, Groups, Increases, Reference, Reports } from "./PayrollMore";

const TABS = ["runs", "checks", "elements", "variations", "groups", "calendar", "reports", "analysis", "increases", "reference", "enrolment"] as const;
type Tab = typeof TABS[number];
/** Which tabs a role sees (each screen's data is also checked by the server). */
const tabsFor = (role: string): Tab[] => role === "BUDGET_DIRECTOR" ? ["analysis", "increases", "reports", "reference"]
  : role === "MINISTRY_APPROVER" ? ["variations", "groups", "checks", "reports", "reference"]
  : role === "TREASURY_HQ" ? ["runs", "checks", "reports", "analysis", "increases", "reference", "calendar"]
  : [...TABS];
const thisMonth = () => new Date().toISOString().slice(0, 7);
const tone = (s: string) => ["APPROVED", "SETTLED", "PAID_IN_CASH"].includes(s) ? "ok" : ["REJECTED", "SEND_FAILED"].includes(s) ? "bad" : "warn";

export function PayrollPage({ role, orgId }: { role: string; orgId?: string }) {
  const { t } = useI18n();
  const tabs = tabsFor(role);
  const [tab, setTab] = useState<Tab>(tabs[0]);
  return (
    <section className="view">
      <h1>{t("pr.title")}</h1>
      <p className="muted">{t("prl.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`prl.tab_${k}`)}</button>)}
      </div>
      {tab === "runs" && <Runs role={role} />}
      {tab === "elements" && <Elements role={role} />}
      {tab === "variations" && <Variations role={role} />}
      {tab === "calendar" && <Calendar role={role} />}
      {tab === "enrolment" && <><Enrolment role={role} /><EnrolmentDesk role={role} orgId={orgId} /></>}
      {tab === "checks" && <Checks role={role} />}
      {tab === "groups" && <Groups role={role} />}
      {tab === "reports" && <Reports />}
      {tab === "analysis" && <Analysis role={role} />}
      {tab === "increases" && <Increases role={role} orgId={orgId} />}
      {tab === "reference" && <Reference role={role} orgId={orgId} />}
    </section>
  );
}

function Runs({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const runs = useAsync(() => get<any[]>("/api/payroll/runs"), []);
  const [sel, setSel] = useState<number | null>(null);
  const run = useAsync(() => (sel ? get(`/api/payroll/runs/${sel}`) : Promise.resolve(null)), [sel]);
  const [f, setF] = useState<Record<string, string>>({ period: thisMonth(), ministryId: "MIN-0203", scope: "MINISTRY", runNo: "", list: "" });
  const [error, setError] = useState<any>(null);
  const act = async (fn: () => Promise<any>) => { setError(null); try { await fn(); runs.reload(); run.reload(); } catch (err) { setError(err); } };
  return (
    <div className="stack">
      {["HR_OFFICER", "ADMIN"].includes(role) && (
        <div className="ctrl">
          <input type="month" aria-label={t("pr.period")} value={f.period} onChange={e => setF({ ...f, period: e.target.value })} />
          <select aria-label={t("field.ministry")} value={f.ministryId} onChange={e => setF({ ...f, ministryId: e.target.value })}><option>MIN-0203</option><option>MIN-0410</option></select>
          <select aria-label={t("prm.run_no")} value={f.runNo} onChange={e => setF({ ...f, runNo: e.target.value })}><option value="">{t("prm.run_auto")}</option>{[1, 2, 3, 4].map(n => <option key={n} value={n}>{t("prm.run_n", { n })}</option>)}</select>
          <select aria-label={t("prm.scope")} value={f.scope} onChange={e => setF({ ...f, scope: e.target.value })}>{["MINISTRY", "UNITS", "EMPLOYEES"].map(k => <option key={k} value={k}>{t(`prm.sc_${k}`)}</option>)}</select>
          {f.scope !== "MINISTRY" && <input dir="ltr" aria-label={t(`prm.sc_${f.scope}`)} placeholder={f.scope === "UNITS" ? "SU-0203-01" : "EMP-00003,EMP-00005"} value={f.list} onChange={e => setF({ ...f, list: e.target.value })} />}
          <button className="btn primary" onClick={() => act(async () => {
            const items = f.list.split(",").map(x => x.trim()).filter(Boolean);
            const body: any = { period: f.period, ministryId: f.ministryId, scope: f.scope, ...(f.runNo ? { runNo: Number(f.runNo) } : {}), ...(f.scope === "UNITS" ? { units: items } : f.scope === "EMPLOYEES" ? { employees: items } : {}) };
            setSel((await post("/api/payroll/runs", body)).id);
          })}>{t("pr.calculate")}</button>
        </div>
      )}
      <ErrorNote error={error || runs.error} />
      <div className="tbl"><table>
        <thead><tr><th>{t("pr.period")}</th><th>{t("prm.run_no")}</th><th>{t("field.ministry")}</th><th className="n">{t("pr.employees")}</th><th className="n">{t("pr.excluded")}</th><th className="n">{t("pr.gross")}</th><th className="n">{t("pr.total")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{(runs.data ?? []).map(r => (
          <tr key={r.id} className={`clickable ${sel === r.id ? "selected" : ""}`} onClick={() => setSel(r.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(r.id)}>
            <td className="mono">{r.period}</td><td>{r.run_no ?? 1}{r.scope && r.scope !== "MINISTRY" && <div className="small muted">{t(`prm.sc_${r.scope}`)}</div>}</td><td>{name(r)}</td><td className="n">{r.employees}</td><td className="n">{r.excluded}</td><td className="n">{money(r.total_gross)}</td><td className="n">{money(r.total_net)}</td>
            <td><span className={`chip ${tone(r.status)}`}>{t(`pr.status_${r.status}`)}</span></td>
          </tr>
        ))}</tbody>
      </table></div>
      {run.data ? <RunDetail run={run.data} role={role} act={act} /> : <div className="panel muted">{t("pr.pick")}</div>}
    </div>
  );
}

function RunDetail({ run, role, act }: { run: any; role: string; act: (fn: () => Promise<any>) => void }) {
  const { t, money, num, pct, name } = useI18n();
  const short = (run.funds_check ?? []).filter((f: any) => !f.ok);
  const [slip, setSlip] = useState<string | null>(null);
  const report = (kind: string) => downloadCsv(`/api/payroll/runs/${run.id}/reports/${kind}`, `payroll-${run.period}-${run.ministry_id}-${kind}`);
  return (
    <div className="panel stack" data-testid="payroll-run">
      <div className="row-between"><b className="mono">{run.period} · {run.ministry_id} · {t("prm.run_n", { n: run.run_no ?? 1 })}</b>
        {run.status === "CALCULATED" && role === "TREASURY_HQ" && <button className="btn primary" onClick={() => act(() => post(`/api/payroll/runs/${run.id}/approve`))}>{t("pr.approve")}</button>}</div>
      <div className="small muted">{t("pr.prepared", { who: run.created_by })}{run.approved_by && ` · ${t("pr.approved_by", { who: run.approved_by })}`}{run.journal && ` · ${t("prl.journal", { j: run.journal })}`}</div>
      <dl className="facts">
        <dt>{t("pr.gross")}</dt><dd>{money(run.total_gross)}</dd>
        <dt>{t("prl.deductions")}</dt><dd>{money(run.total_deductions)}</dd>
        <dt>{t("pr.tax")}</dt><dd>{money(run.total_tax)}</dd>
        <dt>{t("pr.net")}</dt><dd><b>{money(run.total_net)}</b></dd>
        <dt>{t("prl.employer")}</dt><dd>{money(run.total_employer)}</dd>
      </dl>
      {short.length > 0 && <div className="note bad" role="alert" data-testid="funds-short">
        <b>{t("prl.funds_short")}</b>
        <ul>{short.map((f: any) => <li key={f.line}><span className="mono">{f.line}</span>: {t("prl.funds_line", { required: money(f.required), available: money(f.available) })}</li>)}</ul>
      </div>}
      {run.tax_rule && <div className="note syria small" data-testid="tax-rule"><span className="chip syria">{t("sy.badge")}</span> {t("pr.tax_rule", { exemption: run.tax_rule.exemption, bands: run.tax_rule.brackets.map((b: any) => `${b.upTo === null ? "∞" : num(b.upTo)} @ ${pct(b.rate)}`).join(" · ") })}</div>}
      {run.consistency && <div className={`note small ${run.consistency.warnings ? "warn" : "ok"}`} data-testid="run-consistency">{t("prm.run_checked", { w: run.consistency.warnings })}</div>}
      <div className="row-end ctrl">
        <PrintButton form="payroll-register" id={run.id} label={t("prm.print_register")} path={`/api/payroll/print/register?run=${run.id}`} compact />
        {short.length > 0 && <PrintButton form="payroll-rejection" id={run.id} label={t("prm.print_rejection")} path={`/api/payroll/print/rejection?run=${run.id}`} compact />}
        {["register", "cost", "rejection", "exceptions"].map(k => <button key={k} className="btn" onClick={() => report(k).catch(() => undefined)}>{t(`prl.report_${k}`)}</button>)}
      </div>
      <div className="eyebrow">{t("prl.by_element")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("prl.element")}</th><th>{t("prl.kind")}</th><th className="n">{t("pr.employees")}</th><th className="n">{t("prl.amount")}</th></tr></thead>
        <tbody>{run.elements.map((e: any) => (
          <tr key={`${e.kind}${e.element}`}><td>{e.element === "BASIC" ? t("prl.basic") : e.element === "TAX" ? t("pr.tax") : name(e)}</td><td>{t(`prl.kind_${e.kind}`)}</td><td className="n">{e.employees}</td><td className="n">{money(e.amount)}</td></tr>
        ))}</tbody>
      </table></div>
      <Variance runId={run.id} />
      {run.transfers.length > 0 && <Transfers transfers={run.transfers} role={role} act={act} />}
      <div className="eyebrow">{t("prl.lines")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("int.employee")}</th><th className="n">{t("prl.basic")}</th><th className="n">{t("pr.gross")}</th><th className="n">{t("prl.deductions")}</th><th className="n">{t("pr.tax")}</th><th className="n">{t("pr.net")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{run.lines.map((l: any) => (
          <tr key={l.employee_no}><td><button className="link mono" onClick={() => setSlip(slip === l.employee_no ? null : l.employee_no)}>{l.employee_no}</button> · <span lang="ar">{l.full_name_ar}</span></td>
            <td className="n">{money(l.basic ?? l.gross)}</td><td className="n">{money(l.gross)}</td><td className="n">{money(l.deductions)}</td><td className="n">{money(l.tax)}</td><td className="n">{money(l.net)}</td>
            <td>{l.included ? <span className="chip ok">{t("pr.included")}</span> : <span className="chip bad">{t(`moad.${l.exclusion}`)}</span>}
              {l.days_paid !== null && l.days_paid !== undefined && l.days_paid < l.days_in_period && <div className="small muted">{t("prm.days_paid", { d: l.days_paid, of: l.days_in_period })}</div>}</td>
            <td><PrintButton form="payslip" id={`${run.id}:${l.employee_no}`} label={t("print.payslip")} compact /></td></tr>
        ))}</tbody>
      </table></div>
      {run.linesShown < run.linesTotal && <div className="small muted" data-testid="run-lines-shown">{t("pr.lines_shown", { n: num(run.linesShown), total: num(run.linesTotal) })}</div>}
      {slip && <Payslip runId={run.id} employeeNo={slip} />}
    </div>
  );
}

function Variance({ runId }: { runId: number }) {
  const { t, money, num } = useI18n();
  const [open, setOpen] = useState(false);
  const v = useAsync(() => open ? get<any>(`/api/payroll/runs/${runId}/variance`) : Promise.resolve(null), [open, runId]);
  return (
    <details onToggle={e => setOpen((e.target as HTMLDetailsElement).open)} data-testid="run-variance">
      <summary>{t("prm.variance")}</summary>
      {open && !v.data ? <Loading /> : v.data && <div className="stack">
        <div className="small">{t("prm.variance_summary", { prev: v.data.previousPeriod ?? "—", n: num(v.data.employees), pn: num(v.data.previousEmployees), net: money(v.data.net), pnet: money(v.data.previousNet), pct: v.data.netChangePct ?? "—" })}</div>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("prm.variance")}><table>
          <thead><tr><th>{t("int.employee")}</th><th>{t("prm.change")}</th><th className="n">{t("prm.previous_net")}</th><th className="n">{t("pr.net")}</th><th className="n">{t("prm.difference")}</th></tr></thead>
          <tbody>{v.data.lines.slice(0, 200).map((l: any) => <tr key={l.employee_no}><td><span className="mono">{l.employee_no}</span> · <span lang="ar">{l.full_name_ar}</span></td><td><span className={`chip ${l.change === "CHANGED" ? "warn" : "quiet"}`}>{t(`prm.vc_${l.change}`)}</span></td>
            <td className="n">{money(l.previous_net)}</td><td className="n">{money(l.net)}</td><td className="n">{money(l.difference)}</td></tr>)}</tbody>
        </table></div>
      </div>}
    </details>
  );
}

function Payslip({ runId, employeeNo }: { runId: number; employeeNo: string }) {
  const { t, money, name } = useI18n();
  const s = useAsync(() => get(`/api/payroll/runs/${runId}/employees/${employeeNo}`), [runId, employeeNo]);
  if (!s.data) return <Loading />;
  return (
    <div className="panel stack" data-testid="payslip-detail">
      <div className="eyebrow">{t("prl.payslip_of", { no: employeeNo })}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("prl.element")}</th><th>{t("prl.kind")}</th><th>{t("prl.line")}</th><th className="n">{t("prl.amount")}</th></tr></thead>
        <tbody>{s.data.items.map((i: any) => (
          <tr key={`${i.kind}${i.element}`}><td>{i.element === "BASIC" ? t("prl.basic") : i.element === "TAX" ? t("pr.tax") : name(i)}{i.variation_id && <span className="chip quiet">{t("prl.variation")}</span>}</td>
            <td>{t(`prl.kind_${i.kind}`)}</td><td className="mono small">{i.budget_line_id ?? "—"}</td><td className="n">{money(i.kind === "DEDUCTION" ? -i.amount : i.amount)}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Transfers({ transfers, role, act }: { transfers: any[]; role: string; act: (fn: () => Promise<any>) => void }) {
  const { t, money } = useI18n();
  const [note, setNote] = useState("");
  return (
    <div className="stack" data-testid="payroll-transfers">
      <div className="eyebrow">{t("prl.transfers")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("prl.ref")}</th><th>{t("prl.kind")}</th><th>{t("prl.beneficiary")}</th><th className="n">{t("pr.employees")}</th><th className="n">{t("prl.amount")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{transfers.map(x => (
          <tr key={x.id}><td className="mono">{x.ref}</td><td>{t(`prl.t_${x.kind}`)}</td><td>{x.beneficiary_name}{x.beneficiary_iban && <div className="small mono" dir="ltr">{x.beneficiary_iban}</div>}</td>
            <td className="n">{x.employees}</td><td className="n">{money(x.amount)}</td>
            <td><span className={`chip ${tone(x.status)}`}>{t(`prl.ts_${x.status}`)}</span>{x.cbs_reason && <div className="small">{x.cbs_reason}</div>}</td>
            <td className="ctrl">
              <button className="btn" onClick={() => downloadCsv(`/api/payroll/transfers/${x.id}/detail`, x.ref).catch(() => undefined)}>{t(x.kind === "CASH" ? "prl.pay_sheet" : x.kind === "NET_PAY" ? "prl.bank_file" : "prl.contributors")}</button>
              {x.kind === "CASH" && <PrintButton form="payroll-paysheet" id={x.id} label={t("prm.print_paysheet")} path={`/api/payroll/print/paysheet?transfer=${x.id}`} compact />}
              {role === "TREASURY_HQ" && x.kind !== "CASH" && ["READY", "SEND_FAILED"].includes(x.status) && <button className="btn primary" onClick={() => act(() => post(`/api/payroll/transfers/${x.id}/send`))}>{t("prl.send")}</button>}
              {["TREASURY_HQ", "REGIONAL_TREASURY"].includes(role) && x.kind === "CASH" && x.status === "READY" && <>
                <input aria-label={t("prl.cash_note")} placeholder={t("prl.cash_note")} value={note} onChange={e => setNote(e.target.value)} />
                <button className="btn primary" onClick={() => act(() => post(`/api/payroll/transfers/${x.id}/cash-paid`, { note }))}>{t("prl.cash_paid")}</button></>}
            </td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Elements({ role }: { role: string }) {
  const { t, money, pct, name } = useI18n();
  const els = useAsync(() => get<any[]>("/api/payroll/elements"), []);
  const [rate, setRate] = useState<Record<string, string>>({});
  const [error, setError] = useState<any>(null);
  const can = role === "ADMIN" || role === "HR_OFFICER";
  const show = (e: any, r: any) => !r ? "—" : e.method === "FIXED" ? money(r.amount) : `${pct(r.rate)}${r.cap ? ` (≤ ${money(r.cap)})` : ""}`;
  const save = async (e: any) => {
    setError(null);
    const v = Number(rate[`${e.code}:v`]), from = rate[`${e.code}:from`];
    try { await post(`/api/payroll/elements/${e.code}/rates`, { effectiveFrom: from ? `${from}-01` : "", ...(e.method === "FIXED" ? { amount: v } : { rate: v / 100 }), note: rate[`${e.code}:note`] }); setRate({}); els.reload(); } catch (err) { setError(err); }
  };
  return (
    <div className="stack">
      <p className="small muted">{t("prl.elements_help")}</p>
      <ErrorNote error={error || els.error} />
      {!els.data ? <Loading /> : <div className="tbl"><table>
        <thead><tr><th>{t("prl.element")}</th><th>{t("prl.kind")}</th><th>{t("prl.method")}</th><th>{t("prl.applies")}</th><th>{t("prl.current")}</th><th>{t("prl.next")}</th><th>{t("prl.payee")}</th>{can && <th>{t("prl.new_rate")}</th>}</tr></thead>
        <tbody>{els.data.map(e => (
          <tr key={e.code}><td><b className="mono">{e.code}</b> · {name(e)}{!e.active && <span className="chip quiet">{t("prl.inactive")}</span>}</td>
            <td>{t(`prl.kind_${e.kind}`)}</td><td>{t(`prl.m_${e.method}`)}{e.kind === "EARNING" && <div className="small muted">{[e.taxable ? t("prl.taxable") : t("prl.not_taxable"), e.pensionable && t("prl.pensionable")].filter(Boolean).join(" · ")}</div>}</td>
            <td>{e.applies_to_all ? t("prl.all_staff") : t("prl.assigned")}</td>
            <td>{show(e, e.current)}{e.current && <div className="small muted">{t("prl.since", { d: e.current.effective_from })}</div>}</td>
            <td>{e.next ? <>{show(e, e.next)}<div className="small muted">{t("prl.since", { d: e.next.effective_from })}</div></> : "—"}</td>
            <td className="small">{e.payee_name ?? (e.economic ? t("prl.charged_to", { code: e.economic }) : "—")}</td>
            {can && <td>{e.method !== "PER_EMPLOYEE" && <div className="ctrl">
              <input type="month" aria-label={t("prl.from")} value={rate[`${e.code}:from`] ?? ""} onChange={x => setRate({ ...rate, [`${e.code}:from`]: x.target.value })} />
              <input dir="ltr" inputMode="decimal" size={8} aria-label={e.method === "FIXED" ? t("prl.amount") : t("prl.rate_pct")} placeholder={e.method === "FIXED" ? t("prl.amount") : "%"} value={rate[`${e.code}:v`] ?? ""} onChange={x => setRate({ ...rate, [`${e.code}:v`]: x.target.value })} />
              <button className="btn" onClick={() => save(e)}>{t("prl.set")}</button></div>}</td>}
          </tr>
        ))}</tbody>
      </table></div>}
    </div>
  );
}

function Variations({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/payroll/variations"), []);
  const els = useAsync(() => get<any[]>("/api/payroll/elements"), []);
  const [f, setF] = useState<Record<string, string>>({ period: thisMonth() });
  const [error, setError] = useState<any>(null);
  const [reason, setReason] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { await post("/api/payroll/variations", { ...f, amount: Number(f.amount) }); setF({ period: f.period }); list.reload(); } catch (err) { setError(err); }
  };
  const decide = async (id: number, decision: string) => { setError(null); try { await post(`/api/payroll/variations/${id}/decision`, { decision, reason }); setReason(""); list.reload(); } catch (err) { setError(err); } };
  return (
    <div className="stack">
      <p className="small muted">{t("prl.variations_help")}</p>
      {role === "HR_OFFICER" && <form className="panel form" onSubmit={submit} data-testid="new-variation">
        <div className="grid2">
          <Field label={t("hr.employee")}><input required dir="ltr" value={f.employeeNo ?? ""} onChange={e => setF({ ...f, employeeNo: e.target.value })} placeholder="EMP-00003" /></Field>
          <Field label={t("pr.period")}><input type="month" required value={f.period} onChange={e => setF({ ...f, period: e.target.value })} /></Field>
          <Field label={t("prl.element")}><select required value={f.element ?? ""} onChange={e => setF({ ...f, element: e.target.value })}><option value="" />{(els.data ?? []).filter(x => x.active).map(x => <option key={x.code} value={x.code}>{x.code} · {name(x)}</option>)}</select></Field>
          <Field label={t("prl.amount")}><input required dir="ltr" inputMode="decimal" value={f.amount ?? ""} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>
        </div>
        <Field label={t("prl.reason")}><input required value={f.reason ?? ""} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="row-end"><button className="btn primary">{t("prl.submit_variation")}</button></div>
      </form>}
      <ErrorNote error={error || list.error} />
      {role === "MINISTRY_APPROVER" && <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>}
      <div className="tbl"><table>
        <thead><tr><th>{t("prl.ref")}</th><th>{t("pr.period")}</th><th>{t("int.employee")}</th><th>{t("prl.element")}</th><th className="n">{t("prl.amount")}</th><th>{t("prl.reason")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{(list.data ?? []).map(v => (
          <tr key={v.id}><td className="mono">{v.ref}</td><td className="mono">{v.period}</td><td><span className="mono">{v.employee_no}</span> · <span lang="ar">{v.full_name_ar}</span></td>
            <td>{name(v)}</td><td className="n">{money(v.amount)}</td><td className="small">{v.reason}<div className="muted">{v.created_by} · {date(v.created_at)}</div></td>
            <td><span className={`chip ${tone(v.status)}`}>{t(`prl.vs_${v.status}`)}</span>{v.decided_by && <div className="small muted">{v.decided_by}</div>}</td>
            <td>{role === "MINISTRY_APPROVER" && v.status === "PENDING" && <div className="ctrl">
              <button className="btn primary" onClick={() => decide(v.id, "approve")}>{t("prl.approve")}</button>
              <button className="btn danger" onClick={() => decide(v.id, "reject")}>{t("gl.reject")}</button></div>}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Calendar({ role }: { role: string }) {
  const { t } = useI18n();
  const cal = useAsync(() => get<any[]>("/api/payroll/calendar"), []);
  const [error, setError] = useState<any>(null);
  const can = role === "ADMIN" || role === "HR_OFFICER";
  const [runs, setRuns] = useState<Record<string, string>>({});
  const allow = async (c: any) => { setError(null); try { await post(`/api/payroll/calendar/${c.period}/runs`, { runsAllowed: Number(runs[c.period] ?? c.runs_allowed), reason: runs[`${c.period}:why`] ?? "" }); setRuns({}); cal.reload(); } catch (e) { setError(e); } };
  const toggle = async (c: any) => { setError(null); try { await post(`/api/payroll/calendar/${c.period}`, { cutoffDate: c.cutoff_date, payDate: c.pay_date, status: c.status === "OPEN" ? "CLOSED" : "OPEN" }); cal.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      <ErrorNote error={error || cal.error} />
      <div className="tbl"><table>
        <thead><tr><th>{t("pr.period")}</th><th>{t("prl.cutoff")}</th><th>{t("prl.pay_date")}</th><th className="n">{t("prl.approved_runs")}</th><th className="n">{t("prm.runs_allowed")}</th><th>{t("pay.status")}</th>{can && <th></th>}</tr></thead>
        <tbody>{(cal.data ?? []).map(c => (
          <tr key={c.period}><td className="mono">{c.period}</td><td className="mono">{c.cutoff_date}</td><td className="mono">{c.pay_date}</td><td className="n">{c.approved_runs}</td>
            <td className="n">{c.runs_allowed ?? 1}</td>
            <td><span className={`chip ${c.status === "OPEN" ? "ok" : "quiet"}`}>{t(`prl.cal_${c.status}`)}</span></td>
            {can && <td><div className="ctrl"><button className="btn" onClick={() => toggle(c)}>{t(c.status === "OPEN" ? "prl.close" : "prl.reopen")}</button>
              <select aria-label={t("prm.runs_allowed")} value={runs[c.period] ?? String(c.runs_allowed ?? 1)} onChange={e => setRuns({ ...runs, [c.period]: e.target.value })}>{[1, 2, 3, 4].map(n => <option key={n}>{n}</option>)}</select>
              <input aria-label={t("prl.reason")} placeholder={t("prl.reason")} value={runs[`${c.period}:why`] ?? ""} onChange={e => setRuns({ ...runs, [`${c.period}:why`]: e.target.value })} />
              <button className="btn" onClick={() => allow(c)}>{t("prl.set")}</button></div></td>}</tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Enrolment({ role }: { role: string }) {
  const { t, num, date } = useI18n();
  const ov = useAsync(() => get<any>("/api/biometrics/overview"), []);
  const cases = useAsync(() => get<any[]>("/api/biometrics/cases"), []);
  const act = useAsync(() => get<any[]>("/api/biometrics/activity"), []);
  const stations = useAsync(() => get<any[]>("/api/biometrics/stations"), []);
  const emps = useAsync(() => get<any[]>("/api/payroll/employees?limit=200"), []);
  const cfg = useAsync(() => get<any>("/api/config"), []);
  const [error, setError] = useState<any>(null);
  const [reason, setReason] = useState<Record<number, string>>({});
  const reload = () => { ov.reload(); cases.reload(); act.reload(); emps.reload(); };
  const decide = async (id: number, decision: string) => {
    setError(null);
    try { await post(`/api/biometrics/cases/${id}/decision`, { decision, reason: reason[id] ?? "" }); setReason({}); reload(); } catch (e) { setError(e); }
  };
  const o = ov.data, rule = o?.rule;
  const mofHr = role === "HR_OFFICER" || role === "ADMIN";
  return (
    <div className="stack">
      <p className="small muted">{t("bio.help")}</p>
      <ErrorNote error={error || ov.error} />
      {o && <dl className="facts" data-testid="bio-overview">
        <dt>{t("bio.enrolled")}</dt><dd><b>{num(o.enrolled)}</b> / {num(o.total)}</dd>
        <dt>{t("bio.open_cases")}</dt><dd>{o.open_cases > 0 ? <span className="chip bad">{num(o.open_cases)}</span> : num(0)}</dd>
        <dt>{t("bio.confirmed")}</dt><dd>{num(o.confirmed)}</dd>
        <dt>{t("bio.proof_due")}</dt><dd>{num(o.proof_of_life_due)}</dd>
        <dt>{t("bio.no_match")}</dt><dd>{num(o.no_match_30d)}</dd>
      </dl>}
      {rule && <div className="note small" data-testid="bio-rule">{rule.requiredForPay ? t("bio.rule_on", { months: rule.proofOfLifeMonths ?? "—" }) : t("bio.rule_off")} {t("bio.rule_quality", { q: rule.minQuality })}</div>}

      <div className="eyebrow">{t("bio.cases")}</div>
      <div className="tbl"><table data-testid="bio-cases">
        <thead><tr><th>{t("prl.ref")}</th><th>{t("bio.enrolled_person")}</th><th>{t("bio.matched")}</th><th className="n">{t("bio.score")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{(cases.data ?? []).map(k => (
          <tr key={k.id}><td className="mono">{k.ref}<div className="small muted">{k.station_id} · {date(k.opened_at)}</div></td>
            <td><span className="mono">{k.employee_no}</span> · <span lang="ar">{k.full_name_ar}</span><div className="small muted">{k.ministry_id} · {k.national_id}</div></td>
            <td><span className="mono">{k.matched_employee_no}</span> · <span lang="ar">{k.matched_name}</span><div className="small muted">{k.matched_ministry} · {k.matched_national_id}</div></td>
            <td className="n">{(k.score * 100).toFixed(1)}%</td>
            <td><span className={`chip ${k.status === "OPEN" ? "warn" : k.status === "CONFIRMED" ? "bad" : "ok"}`}>{t(`bio.case_${k.status}`)}</span>
              {k.decision_reason && <div className="small">{k.decision_reason}<div className="muted">{k.decided_by}</div></div>}</td>
            <td>{k.status === "OPEN" && mofHr && <div className="stack">
              <input aria-label={t("prl.reason")} placeholder={t("bio.decision_reason")} value={reason[k.id] ?? ""} onChange={e => setReason({ ...reason, [k.id]: e.target.value })} />
              <div className="ctrl"><button className="btn" onClick={() => decide(k.id, "clear")}>{t("bio.clear")}</button>
                <button className="btn danger" onClick={() => decide(k.id, "confirm")}>{t("bio.confirm")}</button></div></div>}</td></tr>
        ))}</tbody>
      </table></div>
      {!(cases.data ?? []).length && <div className="small muted">{t("bio.no_cases")}</div>}

      {cfg.data?.demoMode && ["HR_OFFICER", "ADMIN"].includes(role) && <StationSim stations={stations.data ?? []} employees={emps.data ?? []} onDone={reload} />}

      <div className="eyebrow">{t("bio.activity")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("bio.when")}</th><th>{t("prl.kind")}</th><th>{t("int.employee")}</th><th>{t("bio.station")}</th><th>{t("bio.outcome")}</th><th>{t("prl.ref")}</th></tr></thead>
        <tbody>{(act.data ?? []).map(a => (
          <tr key={a.kind + a.ref}><td className="small">{date(a.at)}</td><td>{t(`bio.k_${a.kind}`)}</td>
            <td><span className="mono">{a.employee_no}</span> · <span lang="ar">{a.full_name_ar}</span></td><td className="mono small">{a.station_id ?? "—"}</td>
            <td><span className={`chip ${["ENROLLED", "MATCH"].includes(a.outcome) ? "ok" : a.outcome === "SUPERSEDED" ? "quiet" : "bad"}`}>{t(`bio.o_${a.outcome}`)}</span>
              {a.quality !== null && a.quality !== undefined && <span className="small muted"> · {t("bio.quality", { q: a.quality })}</span>}</td>
            <td className="mono small">{a.ref}</td></tr>
        ))}</tbody>
      </table></div>

      <div className="eyebrow">{t("bio.not_enrolled_list")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("int.employee")}</th><th>{t("field.ministry")}</th></tr></thead>
        <tbody>{(emps.data ?? []).filter(e => !e.biometric_enrolled).map(e => (
          <tr key={e.employee_no}><td><span className="mono">{e.employee_no}</span> · <span lang="ar">{e.full_name_ar}</span></td><td>{e.ministry_id}</td></tr>
        ))}</tbody>
      </table></div>

      <div className="eyebrow">{t("bio.stations")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("bio.station")}</th><th>{t("bio.location")}</th><th className="n">{t("bio.enrolments")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{(stations.data ?? []).map(s => (
          <tr key={s.id}><td><b className="mono">{s.id}</b> · {s.name}</td><td>{s.location}</td><td className="n">{s.enrolments}</td>
            <td><span className={`chip ${s.active ? "ok" : "quiet"}`}>{t(s.active ? "bio.active" : "prl.inactive")}</span></td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

/** Demonstration only: what a real station and identification system would send. */
function StationSim({ stations, employees, onDone }: { stations: any[]; employees: any[]; onDone: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState<Record<string, string>>({ action: "enrol", outcome: "clean" });
  const [out, setOut] = useState<any>(null);
  const [error, setError] = useState<any>(null);
  const outcomes = f.action === "enrol" ? ["clean", "duplicate", "poor"] : ["match", "no_match"];
  const run = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setOut(null);
    try { setOut(await post("/api/demo/biometric-station", f)); onDone(); } catch (err) { setError(err); onDone(); }
  };
  return (
    <form className="panel form stack sim" onSubmit={run} data-testid="station-sim">
      <div className="row-between"><b>{t("bio.sim_title")}</b><span className="chip warn">{t("bio.sim_badge")}</span></div>
      <p className="small muted">{t("bio.sim_help")}</p>
      <div className="grid2">
        <Field label={t("bio.station")}><select required value={f.stationId ?? ""} onChange={e => setF({ ...f, stationId: e.target.value })}><option value="" />{stations.filter(s => s.active).map(s => <option key={s.id} value={s.id}>{s.id}</option>)}</select></Field>
        <Field label={t("int.employee")}><select required value={f.employeeNo ?? ""} onChange={e => setF({ ...f, employeeNo: e.target.value })}><option value="" />{employees.map(x => <option key={x.employee_no} value={x.employee_no}>{x.employee_no} · {x.full_name_ar}{x.biometric_enrolled ? " ✓" : ""}</option>)}</select></Field>
        <Field label={t("bio.sim_action")}><select value={f.action} onChange={e => setF({ ...f, action: e.target.value, outcome: e.target.value === "enrol" ? "clean" : "match" })}>
          <option value="enrol">{t("bio.sim_enrol")}</option><option value="verify">{t("bio.sim_verify")}</option></select></Field>
        <Field label={t("bio.sim_outcome")}><select value={f.outcome} onChange={e => setF({ ...f, outcome: e.target.value })}>{outcomes.map(o => <option key={o} value={o}>{t(`bio.sim_${o}`)}</option>)}</select></Field>
        {f.outcome === "duplicate" && <Field label={t("bio.matched")}><select required value={f.matchEmployeeNo ?? ""} onChange={e => setF({ ...f, matchEmployeeNo: e.target.value })}><option value="" />{employees.filter(x => x.biometric_enrolled && x.employee_no !== f.employeeNo).map(x => <option key={x.employee_no} value={x.employee_no}>{x.employee_no} · {x.full_name_ar}</option>)}</select></Field>}
      </div>
      <div className="row-end"><button className="btn primary">{t("bio.sim_send")}</button></div>
      <ErrorNote error={error} />
      {out && <pre className="small mono" dir="ltr" data-testid="sim-result">{JSON.stringify(out.response, null, 2)}</pre>}
    </form>
  );
}
