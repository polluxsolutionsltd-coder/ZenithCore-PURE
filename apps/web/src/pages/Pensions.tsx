/*
 * GRP 8 – pensions: cases (HR prepares, pension officer verifies, Treasury authorises),
 * pensioners, monthly pension runs with transfers, forecast and reports.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";

const TABS = ["cases", "pensioners", "runs", "forecast"] as const;
const thisMonth = () => new Date().toISOString().slice(0, 7);
const nextMonthFirst = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); };
const tone = (s: string) => ["APPROVED", "ACTIVE", "SETTLED", "PAID_IN_CASH", "RECOVERED"].includes(s) ? "ok" : ["REJECTED", "DECEASED", "SEND_FAILED", "WRITTEN_OFF"].includes(s) ? "bad" : "warn";

export function PensionsPage({ role }: { role: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<typeof TABS[number]>("cases");
  return (
    <section className="view">
      <h1>{t("pen.title")}</h1>
      <p className="muted">{t("pen.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`pen.tab_${k}`)}</button>)}
      </div>
      {tab === "cases" && <Cases role={role} />}
      {tab === "pensioners" && <Pensioners role={role} />}
      {tab === "runs" && <Runs role={role} />}
      {tab === "forecast" && <Forecast />}
    </section>
  );
}

function Cases({ role }: { role: string }) {
  const { t, money, num } = useI18n();
  const cases = useAsync(() => get<any[]>("/api/pensions/cases"), []);
  const [sel, setSel] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<any>(null);
  const act = async (fn: () => Promise<any>) => { setError(null); try { await fn(); setReason(""); cases.reload(); } catch (e) { setError(e); } };
  const k = (cases.data ?? []).find(c => c.id === sel);
  return (
    <div className="stack">
      {role === "HR_OFFICER" && <NewCase onDone={() => cases.reload()} />}
      <ErrorNote error={error || cases.error} />
      <div className="tbl"><table data-testid="pension-cases">
        <thead><tr><th>{t("prl.ref")}</th><th>{t("pen.kind")}</th><th>{t("pen.beneficiary")}</th><th>{t("pen.effective")}</th><th className="n">{t("pen.service")}</th><th className="n">{t("pen.monthly")}</th><th className="n">{t("pen.lump_sum")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{(cases.data ?? []).map(c => (
          <tr key={c.id} className={`clickable ${sel === c.id ? "selected" : ""}`} onClick={() => setSel(c.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(c.id)}>
            <td className="mono">{c.ref}</td><td>{t(`pen.k_${c.kind}`)}{c.provisional && <span className="chip quiet">{t("pen.provisional")}</span>}</td>
            <td><span lang="ar">{c.beneficiary_name}</span><div className="small mono">{c.employee_no}</div></td><td className="mono">{c.effective_date}</td>
            <td className="n">{num(c.service_years)}</td><td className="n">{money(c.monthly_amount)}</td><td className="n">{money(c.lump_sum)}</td>
            <td><span className={`chip ${tone(c.status)}`}>{t(`pen.cs_${c.status}`)}</span></td></tr>
        ))}</tbody>
      </table></div>
      {k ? (
        <div className="panel stack" data-testid="pension-case">
          <div className="row-between"><b className="mono">{k.ref}</b><span className={`chip ${tone(k.status)}`}>{t(`pen.cs_${k.status}`)}</span></div>
          <div className="small muted">{t("pen.trail", { prepared: k.prepared_by, verified: k.verified_by ?? "—", approved: k.approved_by ?? "—" })}</div>
          {k.kind !== "SURVIVOR" && <div className={`note small ${k.still_employed ? "warn" : ""}`}>{k.still_employed ? t("pen.still_employed") : t("pen.exited", { date: k.exit_date, kind: k.exit_kind ?? "—" })}</div>}
          <div className="eyebrow">{t("pen.calculation")}</div>
          <p className="small">{t("pen.reference", { amount: money(k.reference_salary), basis: k.calculation?.reference?.basis ?? "" })}</p>
          <ol className="small mono" dir="ltr">{(k.calculation?.steps ?? []).map((s: string, i: number) => <li key={i}>{s}</li>)}</ol>
          <div className="small muted">{t("pen.rule_sample")}</div>
          {k.rejection_reason && <div className="note bad small">{k.rejection_reason}</div>}
          {((k.status === "PREPARED" && role === "PENSION_OFFICER") || (k.status === "VERIFIED" && role === "TREASURY_HQ")) && <div className="ctrl">
            <input aria-label={t("prl.reason")} placeholder={t("pen.reject_reason")} value={reason} onChange={e => setReason(e.target.value)} />
            <button className="btn primary" onClick={() => act(() => post(`/api/pensions/cases/${k.id}/${k.status === "PREPARED" ? "verify" : "approve"}`, { decision: k.status === "PREPARED" ? "verify" : "approve" }))}>
              {t(k.status === "PREPARED" ? "pen.verify" : "pen.approve")}</button>
            <button className="btn danger" onClick={() => act(() => post(`/api/pensions/cases/${k.id}/${k.status === "PREPARED" ? "verify" : "approve"}`, { decision: "reject", reason }))}>{t("gl.reject")}</button>
          </div>}
        </div>
      ) : <div className="panel muted">{t("pen.pick_case")}</div>}
    </div>
  );
}

function NewCase({ onDone }: { onDone: () => void }) {
  const { t, money } = useI18n();
  const [f, setF] = useState<Record<string, any>>({ kind: "RETIREMENT", effectiveDate: nextMonthFirst(), payMethod: "BANK", payChannel: "CBOS" });
  const [out, setOut] = useState<any>(null);
  const [error, setError] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { setOut(await post("/api/pensions/cases", { ...f, priorServiceYears: f.priorServiceYears ? Number(f.priorServiceYears) : undefined })); onDone(); } catch (err) { setError(err); }
  };
  return (
    <form className="panel form stack" onSubmit={submit} data-testid="new-pension-case">
      <b>{t("pen.new_case")}</b>
      <div className="grid2">
        <Field label={t("pen.kind")}><select value={f.kind} onChange={set("kind")}>{["RETIREMENT", "DISABILITY", "SURVIVOR"].map(k => <option key={k} value={k}>{t(`pen.k_${k}`)}</option>)}</select></Field>
        <Field label={t("pen.effective")}><input type="date" required value={f.effectiveDate} onChange={set("effectiveDate")} /></Field>
        {f.kind === "SURVIVOR" ? <>
          <Field label={t("pen.deceased_no")}><input required dir="ltr" value={f.deceasedPensionNo ?? ""} onChange={set("deceasedPensionNo")} placeholder="PEN-000001" /></Field>
          <Field label={t("pen.beneficiary")}><input required value={f.beneficiaryName ?? ""} onChange={set("beneficiaryName")} /></Field>
          <Field label={t("pen.beneficiary_nid")}><input required dir="ltr" value={f.beneficiaryNationalId ?? ""} onChange={set("beneficiaryNationalId")} /></Field>
          <Field label={t("pen.relationship")}><input required value={f.relationship ?? ""} onChange={set("relationship")} /></Field>
        </> : <>
          <Field label={t("hr.employee")}><input required dir="ltr" value={f.employeeNo ?? ""} onChange={set("employeeNo")} placeholder="EMP-00037" /></Field>
          <Field label={t("pen.prior_service")}><input dir="ltr" inputMode="decimal" value={f.priorServiceYears ?? ""} onChange={set("priorServiceYears")} /></Field>
        </>}
        <Field label={t("pen.pay_method")}><select value={f.payMethod} onChange={e => setF({ ...f, payMethod: e.target.value, payChannel: e.target.value === "WALLET" ? "SHAMCASH" : e.target.value === "BANK" ? "CBOS" : undefined })}>
          {["BANK", "WALLET", "CASH"].map(m => <option key={m} value={m}>{t(`pen.m_${m}`)}</option>)}</select></Field>
        {f.payMethod === "BANK" && <Field label={t("pen.bank")}><select value={f.payChannel} onChange={set("payChannel")}><option value="CBOS">CBOS</option><option value="REB">REB</option></select></Field>}
        {f.payMethod === "CASH"
          ? <Field label={t("pen.centre")}><input required value={f.disbursementCentre ?? ""} onChange={set("disbursementCentre")} /></Field>
          : <Field label={t("pen.account")}><input required dir="ltr" value={f.accountNo ?? ""} onChange={set("accountNo")} /></Field>}
      </div>
      <label className="row"><input type="checkbox" checked={!!f.provisional} onChange={e => setF({ ...f, provisional: e.target.checked })} /> {t("pen.provisional_help")}</label>
      <div className="row-end"><button className="btn primary">{t("pen.prepare")}</button></div>
      <ErrorNote error={error} />
      {out && <div className="note ok" data-testid="case-prepared">{t("pen.prepared", { ref: out.ref, monthly: money(out.monthly), lump: money(out.lumpSum) })}</div>}
    </form>
  );
}

function Pensioners({ role }: { role: string }) {
  const { t, money } = useI18n();
  const list = useAsync(() => get<any[]>("/api/pensions/pensioners"), []);
  const [sel, setSel] = useState<string | null>(null);
  return (
    <div className="stack">
      <ErrorNote error={list.error} />
      <div className="tbl"><table data-testid="pensioners">
        <thead><tr><th>{t("pen.no")}</th><th>{t("pen.beneficiary")}</th><th>{t("pen.kind")}</th><th className="n">{t("pen.monthly")}</th><th>{t("pen.last_seen")}</th><th className="n">{t("pen.owed")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{(list.data ?? []).map(p => (
          <tr key={p.pension_no} className={`clickable ${sel === p.pension_no ? "selected" : ""}`} onClick={() => setSel(p.pension_no)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(p.pension_no)}>
            <td className="mono">{p.pension_no}</td><td><span lang="ar">{p.name}</span><div className="small mono">{p.employee_no}</div></td>
            <td>{t(`pen.k_${p.kind}`)}{p.provisional && <span className="chip quiet">{t("pen.provisional")}</span>}</td><td className="n">{money(p.amount)}</td>
            <td className="mono small">{p.last_seen ?? "—"}</td><td className="n">{p.owed > 0 ? money(p.owed) : "—"}</td>
            <td><span className={`chip ${tone(p.status)}`}>{t(`pen.ps_${p.status}`)}</span></td></tr>
        ))}</tbody>
      </table></div>
      {sel ? <PensionerDetail key={sel} no={sel} role={role} onChange={() => list.reload()} /> : <div className="panel muted">{t("pen.pick_pensioner")}</div>}
    </div>
  );
}

function PensionerDetail({ no, role, onChange }: { no: string; role: string; onChange: () => void }) {
  const { t, money } = useI18n();
  const d = useAsync(() => get<any>(`/api/pensions/pensioners/${no}`), [no]);
  const [f, setF] = useState<Record<string, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); setF({}); d.reload(); onChange(); } catch (e) { setError(e); } };
  if (!d.data) return <Loading />;
  const p = d.data, officer = role === "PENSION_OFFICER", open = ["ACTIVE", "SUSPENDED"].includes(p.status);
  return (
    <div className="panel stack" data-testid="pensioner-detail">
      <div className="row-between"><b className="mono">{p.pension_no} · <span lang="ar">{p.name}</span></b><span className={`chip ${tone(p.status)}`}>{t(`pen.ps_${p.status}`)}</span></div>
      {p.status_reason && <div className="small muted">{p.status_reason}</div>}
      <div className="grid2">
        <div><div className="eyebrow">{t("pen.amounts")}</div>
          <ul className="small">{p.amounts.map((a: any) => <li key={a.from_period}><span className="mono">{a.from_period}</span>: {money(a.amount)} – {a.reason}</li>)}</ul></div>
        <div><div className="eyebrow">{t("pen.lump_sums")}</div>
          <ul className="small">{p.lumpSums.length ? p.lumpSums.map((l: any) => <li key={l.ref}>{t(`pen.l_${l.kind}`)} {money(l.amount)} · {l.paid_in ? t("pen.paid_in", { p: l.paid_in }) : t("pen.due_in", { p: l.period })}</li>) : <li>—</li>}</ul></div>
      </div>
      <div className="eyebrow">{t("pen.overpayments")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("prl.ref")}</th><th>{t("prl.reason")}</th><th className="n">{t("prl.amount")}</th><th className="n">{t("pen.recovered")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{p.overpayments.map((o: any) => (
          <tr key={o.ref}><td className="mono">{o.ref}</td><td className="small">{t(`pen.o_${o.reason}`)} – {o.note}</td><td className="n">{money(o.amount)}</td><td className="n">{money(o.recovered)}</td>
            <td><span className={`chip ${tone(o.status)}`}>{t(`pen.os_${o.status}`)}</span></td>
            <td>{o.status === "OPEN" && ["PENSION_OFFICER", "TREASURY_HQ"].includes(role) && <div className="ctrl">
              <input dir="ltr" size={9} aria-label={t("prl.amount")} placeholder={t("prl.amount")} value={f[`r:${o.ref}`] ?? ""} onChange={e => setF({ ...f, [`r:${o.ref}`]: e.target.value })} />
              <input size={14} aria-label={t("pen.reference_doc")} placeholder={t("pen.reference_doc")} value={f[`d:${o.ref}`] ?? ""} onChange={e => setF({ ...f, [`d:${o.ref}`]: e.target.value })} />
              <button className="btn" onClick={() => act(() => post(`/api/pensions/overpayments/${o.ref}/refund`, { amount: Number(f[`r:${o.ref}`]), reference: f[`d:${o.ref}`] }), t("pen.done"))}>{t("pen.refund")}</button>
              {role === "TREASURY_HQ" && <button className="btn danger" onClick={() => act(() => post(`/api/pensions/overpayments/${o.ref}/write-off`, { reason: f[`d:${o.ref}`] }), t("pen.done"))}>{t("pen.write_off")}</button>}
            </div>}</td></tr>
        ))}</tbody>
      </table></div>
      <div className="eyebrow">{t("pen.payments")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("pr.period")}</th><th className="n">{t("pen.monthly")}</th><th className="n">{t("pen.lump_sums")}</th><th className="n">{t("pen.recovery")}</th><th className="n">{t("pr.net")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{p.payments.map((r: any) => (
          <tr key={r.period}><td className="mono">{r.period}</td><td className="n">{money(r.pension)}</td><td className="n">{money(r.lump_sums)}</td><td className="n">{money(r.recovery)}</td><td className="n">{money(r.net)}</td>
            <td>{r.included ? <span className="chip ok">{t("pr.included")}</span> : <span className="chip bad">{t(`moad.${r.exclusion}`)}</span>}</td></tr>
        ))}</tbody>
      </table></div>
      <ErrorNote error={error} />{msg && <div className="note ok">{msg}</div>}
      {officer && open && <div className="stack" data-testid="pensioner-actions">
        {p.provisional && <div className="ctrl"><input aria-label={t("prl.reason")} placeholder={t("pen.final_reason")} value={f.final ?? ""} onChange={e => setF({ ...f, final: e.target.value })} />
          <button className="btn primary" onClick={() => act(() => post(`/api/pensions/pensioners/${no}/finalise`, { reason: f.final }), t("pen.done"))}>{t("pen.finalise")}</button></div>}
        <div className="ctrl"><input type="date" aria-label={t("pen.life_date")} value={f.lifeDate ?? ""} onChange={e => setF({ ...f, lifeDate: e.target.value })} />
          <input aria-label={t("pen.reference_doc")} placeholder={t("pen.reference_doc")} value={f.lifeRef ?? ""} onChange={e => setF({ ...f, lifeRef: e.target.value })} />
          <button className="btn" onClick={() => act(() => post(`/api/pensions/pensioners/${no}/life-certificate`, { date: f.lifeDate, reference: f.lifeRef }), t("pen.done"))}>{t("pen.life_certificate")}</button></div>
        <div className="ctrl"><input type="date" aria-label={t("pen.death_date")} value={f.deathDate ?? ""} onChange={e => setF({ ...f, deathDate: e.target.value })} />
          <input aria-label={t("pen.certificate")} placeholder={t("pen.certificate")} value={f.cert ?? ""} onChange={e => setF({ ...f, cert: e.target.value })} />
          <button className="btn danger" onClick={() => act(() => post(`/api/pensions/pensioners/${no}/death`, { deathDate: f.deathDate, certificate: f.cert }), t("pen.done"))}>{t("pen.record_death")}</button></div>
      </div>}
    </div>
  );
}

function Runs({ role }: { role: string }) {
  const { t, money } = useI18n();
  const runs = useAsync(() => get<any[]>("/api/pensions/runs"), []);
  const [sel, setSel] = useState<number | null>(null);
  const run = useAsync(() => (sel ? get<any>(`/api/pensions/runs/${sel}`) : Promise.resolve(null)), [sel]);
  const [period, setPeriod] = useState(thisMonth());
  const [note, setNote] = useState("");
  const [error, setError] = useState<any>(null);
  const act = async (fn: () => Promise<any>) => { setError(null); try { await fn(); runs.reload(); run.reload(); } catch (e) { setError(e); } };
  const r = run.data;
  return (
    <div className="stack">
      {role === "PENSION_OFFICER" && <div className="ctrl">
        <input type="month" aria-label={t("pr.period")} value={period} onChange={e => setPeriod(e.target.value)} />
        <button className="btn primary" onClick={() => act(async () => setSel((await post("/api/pensions/runs", { period })).id))}>{t("pen.calculate")}</button></div>}
      <ErrorNote error={error || runs.error} />
      <div className="tbl"><table>
        <thead><tr><th>{t("pr.period")}</th><th className="n">{t("pen.paid")}</th><th className="n">{t("pr.excluded")}</th><th className="n">{t("pen.monthly")}</th><th className="n">{t("pen.lump_sums")}</th><th className="n">{t("pen.recovery")}</th><th className="n">{t("pr.net")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{(runs.data ?? []).map(x => (
          <tr key={x.id} className={`clickable ${sel === x.id ? "selected" : ""}`} onClick={() => setSel(x.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(x.id)}>
            <td className="mono">{x.period}</td><td className="n">{x.pensioners}</td><td className="n">{x.excluded}</td><td className="n">{money(x.total_pension)}</td><td className="n">{money(x.total_lump_sums)}</td>
            <td className="n">{money(x.total_recovered)}</td><td className="n">{money(x.total_net)}</td><td><span className={`chip ${tone(x.status)}`}>{t(`pr.status_${x.status}`)}</span></td></tr>
        ))}</tbody>
      </table></div>
      {r && <div className="panel stack" data-testid="pension-run">
        <div className="row-between"><b className="mono">{r.period}</b>
          {r.status === "CALCULATED" && role === "TREASURY_HQ" && <button className="btn primary" onClick={() => act(() => post(`/api/pensions/runs/${r.id}/approve`))}>{t("pr.approve")}</button>}</div>
        <div className="small muted">{t("pr.prepared", { who: r.created_by })}{r.approved_by && ` · ${t("pr.approved_by", { who: r.approved_by })}`}{r.journal && ` · ${t("prl.journal", { j: r.journal })}`}</div>
        {r.funds_check && <div className={`note small ${r.funds_check.ok ? "" : "bad"}`}>{t("pen.funds", { line: r.funds_check.line, required: money(r.funds_check.required), available: money(r.funds_check.available) })}</div>}
        {r.transfers.length > 0 && <div className="tbl"><table data-testid="pension-transfers">
          <thead><tr><th>{t("prl.ref")}</th><th>{t("prl.beneficiary")}</th><th className="n">{t("pen.paid")}</th><th className="n">{t("prl.amount")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
          <tbody>{r.transfers.map((x: any) => (
            <tr key={x.id}><td className="mono">{x.ref}</td><td>{x.beneficiary_name}</td><td className="n">{x.employees}</td><td className="n">{money(x.amount)}</td>
              <td><span className={`chip ${tone(x.status)}`}>{t(`prl.ts_${x.status}`)}</span></td>
              <td className="ctrl"><button className="btn" onClick={() => downloadCsv(`/api/pensions/transfers/${x.id}/detail`, x.ref).catch(() => undefined)}>{t(x.kind === "CASH" ? "prl.pay_sheet" : "prl.bank_file")}</button>
                {role === "TREASURY_HQ" && x.kind !== "CASH" && ["READY", "SEND_FAILED"].includes(x.status) && <button className="btn primary" onClick={() => act(() => post(`/api/pensions/transfers/${x.id}/send`))}>{t("prl.send")}</button>}
                {role === "TREASURY_HQ" && x.kind === "CASH" && x.status === "READY" && <><input aria-label={t("prl.cash_note")} placeholder={t("prl.cash_note")} value={note} onChange={e => setNote(e.target.value)} />
                  <button className="btn primary" onClick={() => act(() => post(`/api/pensions/transfers/${x.id}/cash-paid`, { note }))}>{t("prl.cash_paid")}</button></>}</td></tr>
          ))}</tbody>
        </table></div>}
        <div className="tbl"><table>
          <thead><tr><th>{t("pen.no")}</th><th>{t("pen.beneficiary")}</th><th className="n">{t("pen.monthly")}</th><th className="n">{t("pen.lump_sums")}</th><th className="n">{t("pen.recovery")}</th><th className="n">{t("pr.net")}</th><th>{t("pay.status")}</th></tr></thead>
          <tbody>{r.lines.map((l: any) => (
            <tr key={l.pension_no}><td className="mono">{l.pension_no}</td><td lang="ar">{l.name}</td><td className="n">{money(l.pension)}</td><td className="n">{money(l.lump_sums)}</td><td className="n">{money(l.recovery)}</td><td className="n">{money(l.net)}</td>
              <td>{l.included ? <span className="chip ok">{t("pr.included")}</span> : <span className="chip bad">{t(`moad.${l.exclusion}`)}</span>}</td></tr>
          ))}</tbody>
        </table></div>
      </div>}
    </div>
  );
}

function Forecast() {
  const { t, money } = useI18n();
  const f = useAsync(() => get<any>("/api/pensions/forecast?years=5"), []);
  if (!f.data) return <Loading />;
  return (
    <div className="stack" data-testid="pension-forecast">
      <p className="small muted">{t("pen.forecast_help")}</p>
      <div className="tbl"><table>
        <thead><tr><th>{t("pen.year")}</th><th className="n">{t("pen.existing")}</th><th className="n">{t("pen.new_pensions")}</th><th className="n">{t("pen.gratuities")}</th><th className="n">{t("pen.total")}</th><th className="n">{t("pen.new_retirees")}</th></tr></thead>
        <tbody>{f.data.years.map((y: any) => (
          <tr key={y.year}><td className="mono">{y.year}</td><td className="n">{money(y.existing)}</td><td className="n">{money(y.newPensions)}</td><td className="n">{money(y.gratuities)}</td><td className="n"><b>{money(y.total)}</b></td><td className="n">{y.newRetirees}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}
