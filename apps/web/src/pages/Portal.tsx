/*
 * HR self-service portal (FP 8.27, 8.25.8, 8.2.1): what an official sees when they sign in, on a
 * computer or a phone – their record, leave, pay, requests, opportunities, attendance and
 * biometric enrolment – and, for a line manager, their team.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";

const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => today().slice(0, 7);
const lastMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
const Y = new Date().getFullYear();
const person = (lang: string, e: any) => (lang === "ar" ? e.full_name_ar : e.full_name_en) || e.full_name_ar || "";
const toneOf = (s: string) => ["APPROVED", "DONE", "ENDORSED", "VALIDATED", "SCHEDULED"].includes(s) ? "ok" : ["REJECTED", "REFUSED", "CANCELLED"].includes(s) ? "bad" : s === "WITHDRAWN" ? "" : "warn";

function useAct(after: () => void) {
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok?: string) => { setError(null); setMsg(null); try { const r = await fn(); if (ok) setMsg(ok); after(); return r; } catch (e) { setError(e); } };
  return { act, notes: <><ErrorNote error={error} />{msg && <div className="note ok" role="status">{msg}</div>}</> };
}
function Grid({ rows, cols, label, testid }: { rows: any[]; cols: [string, string, ((v: any, r: any) => React.ReactNode)?][]; label: string; testid?: string }) {
  const { t } = useI18n();
  if (!rows.length) return <p className="muted small" data-testid={testid}>{t("common.none")}</p>;
  return <div className="tbl" tabIndex={0} role="region" aria-label={label}><table data-testid={testid}>
    <thead><tr>{cols.map(([k, h]) => <th key={k} className="small">{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([k, , f]) => <td key={k} className={typeof r[k] === "number" ? "n small" : "small"}>{f ? f(r[k], r) : r[k] === null || r[k] === undefined ? "—" : String(r[k])}</td>)}</tr>)}</tbody>
  </table></div>;
}
const Chip = ({ s, k }: { s: string; k: string }) => { const { t } = useI18n(); return <span className={`chip ${toneOf(s)}`}>{t(`${k}${s}`)}</span>; };

const TABS = ["home", "record", "leave", "pay", "requests", "opportunities", "attendance", "enrolment", "team"] as const;
type Tab = typeof TABS[number];

export function PortalPage({ me }: { me: any }) {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState<Tab>("home");
  const tabs = TABS.filter(k => k !== "team" || me.is_manager);
  return (
    <section className="view portal">
      <h1>{t("pt.title", { name: lang === "ar" ? me.full_name_ar : me.full_name_en })}</h1>
      <p className="muted">{t("pt.help")}</p>
      <div className="seg scroll" role="tablist" aria-label={t("pt.title_short")}>
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`pt.tab_${k}`)}</button>)}
      </div>
      {tab === "home" && <Home go={setTab} />}
      {tab === "record" && <Record />}
      {tab === "leave" && <Leave />}
      {tab === "pay" && <Pay />}
      {tab === "requests" && <Requests />}
      {tab === "opportunities" && <Opportunities />}
      {tab === "attendance" && <Attendance />}
      {tab === "enrolment" && <Enrolment />}
      {tab === "team" && <Team />}
    </section>
  );
}

/* ---------------- home ---------------- */

function NewsList({ items }: { items: any[] }) {
  const { t, date } = useI18n();
  if (!items.length) return <p className="muted small">{t("common.none")}</p>;
  return <div className="stack" data-testid="news">{items.map(n => <article key={n.id} className="panel">
    <div className="row-between"><b>{n.title}</b><span className="chip quiet">{t(`pt.news_${n.kind}`)}{n.team_of ? ` · ${t("pt.my_team")}` : ""}</span></div>
    <div className="small">{n.body}</div>
    <div className="small muted">{date(n.published_at)}{n.event_on && <> · {t("pt.event_on", { d: n.event_on })}</>}</div>
  </article>)}</div>;
}

function Home({ go }: { go: (t: Tab) => void }) {
  const { t, money } = useI18n();
  const h = useAsync(() => get<any>("/api/portal/home"), []);
  if (!h.data) return <><ErrorNote error={h.error} /><Loading /></>;
  const d = h.data, annual = d.balance.find((b: any) => b.kind === "ANNUAL");
  return (
    <div className="stack">
      <div className="cards4" data-testid="portal-home">
        <button className="card" onClick={() => go("leave")}><div className="eyebrow">{t("pt.annual_left")}</div><div className="big">{annual ? annual.remaining : "—"}</div><div className="small muted">{t("pt.days")}</div></button>
        <button className="card" onClick={() => go("pay")}><div className="eyebrow">{t("pt.last_pay")}</div><div className="big">{d.lastPay ? money(d.lastPay.net) : "—"}</div><div className="small muted">{d.lastPay?.period ?? ""}</div></button>
        <button className="card" onClick={() => go("requests")}><div className="eyebrow">{t("pt.open_requests")}</div><div className="big">{d.openRequests.length + d.pendingLeave.length}</div></button>
        <button className="card" onClick={() => go("enrolment")}><div className="eyebrow">{t("pt.biometric")}</div><div className="big">{d.employee.biometric_enrolled ? "✓" : "✗"}</div><div className="small muted">{t(d.employee.biometric_enrolled ? "pt.enrolled" : "pt.not_enrolled")}</div></button>
      </div>
      {d.manager && <div className="note" role="status">{t("pt.manager_note", { n: d.teamSize, k: d.toEndorse })} <button className="btn small" onClick={() => go("team")}>{t("pt.tab_team")}</button></div>}
      <div className="eyebrow">{t("pt.news")}</div>
      <NewsList items={d.news} />
    </div>
  );
}

/* ---------------- my record ---------------- */

function Record() {
  const { t, money, name, lang } = useI18n();
  const r = useAsync(() => get<any>("/api/portal/record"), []);
  const { act, notes } = useAct(() => r.reload());
  const [ch, setCh] = useState<Record<string, string>>({});
  const [cm, setCm] = useState<Record<number, string>>({});
  if (!r.data) return <><ErrorNote error={r.error} /><Loading /></>;
  const p = r.data.personal, e = r.data.employment;
  const F = ({ k, v }: { k: string; v: any }) => <div><div className="small muted">{t(k)}</div><div>{v ?? "—"}</div></div>;
  const send = () => {
    const changes: Record<string, any> = {};
    for (const [k, v] of Object.entries(ch)) if (k !== "reason" && v !== "") changes[k] = k === "children" ? Number(v) : v;
    return act(() => post("/api/portal/requests", { kind: "DATA_CHANGE", details: { changes, reason: ch.reason } }), t("pt.request_sent"));
  };
  return (
    <div className="stack">
      {notes}
      <div className="panel"><div className="eyebrow">{t("pt.personal")}</div>
        <div className="grid4" data-testid="my-personal">
          <F k="field.employee_no" v={<span className="mono">{p.employee_no}</span>} /><F k="pt.national_id" v={<span className="mono">{p.national_id}</span>} />
          <F k="pt.name" v={person(lang, p)} /><F k="pt.birth" v={p.birth_date} />
          <F k="pt.marital" v={p.marital_status ? t(`hro.ms_${p.marital_status}`) : null} /><F k="pt.children" v={p.children} />
          <F k="pt.education" v={p.education ? t(`hro.ed_${p.education}`) : null} /><F k="pt.qualification" v={p.qualification} />
          <F k="pt.phone" v={p.phone} /><F k="pt.email" v={p.email} /><F k="pt.address" v={p.address} /><F k="pt.governorate" v={p.governorate} />
        </div></div>
      <div className="panel"><div className="eyebrow">{t("pt.employment")}</div>
        <div className="grid4" data-testid="my-employment">
          <F k="field.ministry" v={e.position ? name(e.position) : e.ministry_id} /><F k="pt.unit" v={e.position ? name(e.position, "unit_") : null} />
          <F k="pt.position" v={e.position ? `${e.position.id} · ${name(e.position, "title_")}` : null} /><F k="pt.grade" v={e.grade} />
          <F k="pt.hired" v={e.hire_date} /><F k="hrt.type" v={t(`hro.et_${e.employment_type}`)} /><F k="pt.basic" v={money(e.monthly_gross)} />
          <F k="pt.manager" v={e.line_manager ? `${person(lang, e.line_manager)} (${e.line_manager.employee_no})` : null} />
        </div></div>
      <details className="panel"><summary>{t("pt.ask_change")}</summary>
        <p className="small muted">{t("pt.ask_change_help")}</p>
        <div className="grid4" data-testid="change-form">
          <Field label={t("pt.phone")}><input dir="ltr" value={ch.phone ?? ""} onChange={x => setCh({ ...ch, phone: x.target.value })} /></Field>
          <Field label={t("pt.email")}><input dir="ltr" value={ch.email ?? ""} onChange={x => setCh({ ...ch, email: x.target.value })} /></Field>
          <Field label={t("pt.address")}><input value={ch.address ?? ""} onChange={x => setCh({ ...ch, address: x.target.value })} /></Field>
          <Field label={t("pt.marital")}><select value={ch.maritalStatus ?? ""} onChange={x => setCh({ ...ch, maritalStatus: x.target.value })}><option value="">—</option>{["SINGLE", "MARRIED", "DIVORCED", "WIDOWED"].map(k => <option key={k} value={k}>{t(`hro.ms_${k}`)}</option>)}</select></Field>
          <Field label={t("pt.children")}><input inputMode="numeric" value={ch.children ?? ""} onChange={x => setCh({ ...ch, children: x.target.value })} /></Field>
          <Field label={t("pt.qualification")}><input value={ch.qualification ?? ""} onChange={x => setCh({ ...ch, qualification: x.target.value })} /></Field>
        </div>
        <Field label={t("pt.reason")}><input value={ch.reason ?? ""} onChange={x => setCh({ ...ch, reason: x.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={send}>{t("pt.send_change")}</button></div>
      </details>
      <div className="eyebrow">{t("pt.skills")}</div>
      <Grid label={t("pt.skills")} rows={r.data.skills} cols={[["skill", t("pt.skill"), (v, x) => `${v} · ${name(x)}`], ["level", t("pt.level")], ["source", t("pt.source"), v => t(`pt.src_${v}`)], ["assessed_on", t("pt.date")]]} />
      <div className="eyebrow">{t("pt.training")}</div>
      <Grid label={t("pt.training")} rows={r.data.training} cols={[["code", t("hrt.course"), (v, x) => `${v} · ${name(x, "title_")}`], ["starts_on", t("pt.from")], ["ends_on", t("pt.to")], ["status", t("pay.status"), v => <Chip s={v} k="hrt.es_" />], ["test_score", t("hrt.test")]]} />
      <div className="eyebrow">{t("pt.appraisals")}</div>
      {!r.data.appraisals.length ? <p className="muted small">{t("common.none")}</p> : r.data.appraisals.map((a: any) => <article key={a.id} className="panel stack" data-testid={`appraisal-${a.period}`}>
        <div className="row-between"><b>{a.period}</b><span>{t("hrt.rating")} <b>{a.rating}</b> · <Chip s={a.status} k="hrt.as_" /></span></div>
        <div className="small">{t("hrt.objectives")} {a.objectives} · {t("hrt.competencies")} {a.competencies}{a.potential && <> · {t("hrt.potential")} {t(`hrt.pot_${a.potential}`)}</>}{a.interview_on && <> · {t("pt.interview_on", { d: a.interview_on })}</>}</div>
        {a.strengths && <div className="small">{t("hrt.strengths")}: {a.strengths}</div>}
        {a.improvements && <div className="small">{t("hrt.improvements")}: {a.improvements}</div>}
        {a.employee_comment ? <div className="small"><b>{t("pt.my_comment")}</b>: {a.employee_comment}</div>
          : <div className="ctrl"><input aria-label={t("pt.my_comment")} placeholder={t("pt.my_comment")} value={cm[a.id] ?? ""} onChange={x => setCm({ ...cm, [a.id]: x.target.value })} />
            <button className="btn small" onClick={() => act(() => post(`/api/portal/appraisals/${a.id}/comment`, { comment: cm[a.id] }), t("hro.saved"))}>{t("pt.add_comment")}</button></div>}
      </article>)}
      {r.data.paths.length > 0 && <><div className="eyebrow">{t("pt.paths")}</div>
        <Grid label={t("pt.paths")} rows={r.data.paths} cols={[["path", t("hrt.path"), (v, x) => `${v} · ${name(x)}`], ["step", t("hrt.step")], ["since", t("pt.since")],
          ["agreed_by_employee", t("hrt.agreed"), (v, x) => v ? "✓" : <button className="btn small" onClick={() => act(() => post(`/api/portal/paths/${x.path}/agree`), t("hro.saved"))}>{t("pt.agree")}</button>]]} /></>}
      {r.data.changes.length > 0 && <><div className="eyebrow">{t("pt.changes")}</div>
        <Grid label={t("pt.changes")} rows={r.data.changes} cols={[["field", t("pt.field")], ["old_value", t("pt.old")], ["new_value", t("pt.new")], ["reason", t("pt.reason")]]} /></>}
    </div>
  );
}

/* ---------------- leave ---------------- */

function Leave() {
  const { t } = useI18n();
  const l = useAsync(() => get<any>("/api/portal/leave"), []);
  const { act, notes } = useAct(() => l.reload());
  const [f, setF] = useState<Record<string, string>>({ kind: "ANNUAL" });
  const [x, setX] = useState<Record<string, string>>({ from: "09:00", to: "11:00" });
  if (!l.data) return <><ErrorNote error={l.error} /><Loading /></>;
  return (
    <div className="stack">
      {notes}
      <Grid label={t("pt.balance")} testid="my-balance" rows={l.data.balance} cols={[["kind", t("pt.kind"), v => t(`hr.leave_${v}`)], ["entitled", t("hr.entitled")], ["used", t("hr.used")], ["pending", t("pt.pending")], ["remaining", t("hr.remaining")]]} />
      <div className="panel form" data-testid="leave-form">
        <div className="eyebrow">{t("pt.ask_leave")}</div>
        <div className="grid4">
          <Field label={t("pt.kind")}><select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{l.data.kinds.map((k: string) => <option key={k} value={k}>{t(`hr.leave_${k}`)}</option>)}</select></Field>
          <Field label={t("pt.from")}><input type="date" value={f.from ?? ""} onChange={e => setF({ ...f, from: e.target.value })} /></Field>
          <Field label={t("pt.to")}><input type="date" value={f.to ?? ""} onChange={e => setF({ ...f, to: e.target.value })} /></Field>
          <Field label={t("pt.note")}><input value={f.note ?? ""} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/portal/leave", f), t("pt.leave_sent"))}>{t("pt.send_leave")}</button></div>
      </div>
      <div className="panel form" data-testid="exit-form">
        <div className="eyebrow">{t("pt.exit_auth")}</div>
        <p className="small muted">{t("pt.exit_help")}</p>
        <div className="grid4">
          <Field label={t("pt.date")}><input type="date" value={x.date ?? ""} onChange={e => setX({ ...x, date: e.target.value })} /></Field>
          <Field label={t("pt.from")}><input type="time" value={x.from} onChange={e => setX({ ...x, from: e.target.value })} /></Field>
          <Field label={t("pt.to")}><input type="time" value={x.to} onChange={e => setX({ ...x, to: e.target.value })} /></Field>
          <Field label={t("pt.reason")}><input value={x.reason ?? ""} onChange={e => setX({ ...x, reason: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/portal/requests", { kind: "EXIT_AUTH", details: x }), t("pt.request_sent"))}>{t("pt.send_exit")}</button></div>
      </div>
      <div className="eyebrow">{t("pt.my_leave")}</div>
      <Grid label={t("pt.my_leave")} testid="my-leave" rows={l.data.requests} cols={[["ref", t("prl.ref"), v => <span className="mono">{v}</span>], ["kind", t("pt.kind"), v => t(`hr.leave_${v}`)], ["from_date", t("pt.from")], ["to_date", t("pt.to")], ["days", t("pt.days")],
        ["manager_status", t("pt.manager_step"), (v, r) => v ? <><Chip s={v} k="pt.ms_" />{r.manager_note && <div className="small">{r.manager_note}</div>}</> : "—"],
        ["status", t("pay.status"), (v, r) => <><Chip s={v} k="hr.status_" />{r.decision_reason && <div className="small">{r.decision_reason}</div>}{v === "SUBMITTED" && <button className="btn small" onClick={() => act(() => post(`/api/portal/leave/${r.id}/withdraw`))}>{t("pt.withdraw")}</button>}</>]]} />
    </div>
  );
}

/* ---------------- pay ---------------- */

function Pay() {
  const { t, money, name } = useI18n();
  const s = useAsync(() => get<any[]>("/api/portal/payslips"), []);
  const r = useAsync(() => get<any>("/api/portal/pay-rules"), []);
  return (
    <div className="stack">
      <ErrorNote error={s.error || r.error} />
      <div className="eyebrow">{t("pt.payslips")}</div>
      {!s.data ? <Loading /> : <Grid label={t("pt.payslips")} testid="my-payslips" rows={s.data} cols={[["period", t("pt.period")], ["gross", t("pt.gross"), v => money(v)], ["deductions", t("pt.deductions"), v => money(v)], ["net", t("pt.net"), v => <b>{money(v)}</b>],
        ["run_id", "", (v, x) => x.included ? <PrintButton form="payslip" id={`${v}`} compact path={`/api/portal/payslips/${v}/print`} /> : <span className="small">{t("pt.not_paid")}</span>]]} />}
      <div className="eyebrow">{t("pt.pay_rules")}</div>
      <p className="small muted">{t("pt.pay_rules_help")}</p>
      {r.data && <>
        <div className="small">{t("pt.basic")}: <b>{money(r.data.basic)}</b> · {t("pt.grade")} {r.data.grade ?? "—"}</div>
        <Grid label={t("pt.pay_rules")} testid="pay-rules" rows={r.data.elements} cols={[["code", t("pt.element"), (v, x) => `${name(x)}`], ["kind", t("pt.kind"), v => t(`pt.ek_${v}`)],
          ["method", t("pt.how"), (v, x) => x.mine?.amount != null ? money(x.mine.amount) : x.mine?.rate != null ? `${Math.round(x.mine.rate * 1000) / 10}%` : x.rate?.amount != null ? money(x.rate.amount) : x.rate?.rate != null ? `${Math.round(x.rate.rate * 1000) / 10}% (${t(`pt.m_${v}`)})` : t(`pt.m_${v}`)],
          ["taxable", t("pt.taxable"), v => v ? "✓" : "—"], ["mine", t("pt.until"), v => v?.total_limit ? t("pt.limit", { a: money(v.total_limit) }) : v?.to_period ?? "—"]]} />
        {r.data.tax && <div className="small">{t("pt.tax_rule", { ex: money(r.data.tax.exemption) })} {r.data.tax.brackets.map((b: any, i: number) => <span key={i} className="chip quiet">{b.upTo ? `≤ ${money(b.upTo)}` : "+"} · {Math.round(b.rate * 1000) / 10}%</span>)}</div>}
      </>}
    </div>
  );
}

/* ---------------- requests ---------------- */

function Requests() {
  const { t, money, date } = useI18n();
  const l = useAsync(() => get<any[]>("/api/portal/requests"), []);
  const { act, notes } = useAct(() => l.reload());
  const [kind, setKind] = useState("DOCUMENT");
  const [d, setD] = useState<Record<string, string>>({ document: "WORK" });
  const send = () => {
    const details: any = { ...d };
    if (details.amount) details.amount = Number(details.amount);
    if (details.months) details.months = Number(details.months);
    return act(() => post("/api/portal/requests", { kind, details }), t("pt.request_sent"));
  };
  const summary = (r: any) => r.kind === "DOCUMENT" ? t(`pt.doc_${r.details.document}`) : r.kind === "LOAN" ? `${money(r.details.amount)} / ${r.details.months} · ${money(r.details.monthly)}`
    : r.kind === "ADVANCE" ? money(r.details.amount) : r.kind === "EXIT_AUTH" ? `${r.details.date} ${r.details.from}–${r.details.to}` : r.kind === "TRAINING" ? r.details.course
    : r.kind === "DATA_CHANGE" ? Object.keys(r.details.changes).map(k => t(`pt.f_${k}`)).join(", ") : "";
  return (
    <div className="stack">
      {notes}
      <div className="panel form" data-testid="request-form">
        <div className="eyebrow">{t("pt.new_request")}</div>
        <div className="grid4">
          <Field label={t("pt.kind")}><select value={kind} onChange={e => { setKind(e.target.value); setD(e.target.value === "DOCUMENT" ? { document: "WORK" } : {}); }}>
            {["DOCUMENT", "ADVANCE", "LOAN"].map(k => <option key={k} value={k}>{t(`pt.rk_${k}`)}</option>)}</select></Field>
          {kind === "DOCUMENT" && <><Field label={t("pt.document")}><select value={d.document} onChange={e => setD({ ...d, document: e.target.value })}>{["WORK", "SALARY", "SERVICE_RECORD"].map(k => <option key={k} value={k}>{t(`pt.doc_${k}`)}</option>)}</select></Field>
            <Field label={t("pt.purpose")}><input value={d.purpose ?? ""} onChange={e => setD({ ...d, purpose: e.target.value })} /></Field></>}
          {(kind === "ADVANCE" || kind === "LOAN") && <Field label={t("pt.amount")}><input inputMode="numeric" value={d.amount ?? ""} onChange={e => setD({ ...d, amount: e.target.value })} /></Field>}
          {kind === "LOAN" && <><Field label={t("pt.months")}><input inputMode="numeric" value={d.months ?? ""} onChange={e => setD({ ...d, months: e.target.value })} /></Field>
            <Field label={t("pt.purpose")}><input value={d.purpose ?? ""} onChange={e => setD({ ...d, purpose: e.target.value })} /></Field></>}
          {kind === "ADVANCE" && <Field label={t("pt.reason")}><input value={d.reason ?? ""} onChange={e => setD({ ...d, reason: e.target.value })} /></Field>}
        </div>
        <p className="small muted">{t(`pt.rk_help_${kind}`)}</p>
        <div className="ctrl"><button className="btn primary" onClick={send}>{t("pt.send_request")}</button></div>
      </div>
      <div className="eyebrow">{t("pt.my_requests")}</div>
      {!l.data ? <Loading /> : <Grid label={t("pt.my_requests")} testid="my-requests" rows={l.data} cols={[["ref", t("prl.ref"), v => <span className="mono">{v}</span>], ["kind", t("pt.kind"), v => t(`pt.rk_${v}`)], ["details", t("pt.what"), (_, r) => summary(r)],
        ["filed_at", t("pt.date"), v => date(v)],
        ["status", t("pay.status"), (v, r) => <><Chip s={v} k="pt.rs_" />{(r.manager_note || r.decision_note) && <div className="small">{r.decision_note ?? r.manager_note}</div>}
          {["WITH_MANAGER", "WITH_HR"].includes(v) && <button className="btn small" onClick={() => act(() => post(`/api/portal/requests/${r.id}/withdraw`))}>{t("pt.withdraw")}</button>}
          {v === "DONE" && r.kind === "DOCUMENT" && <PrintButton form={`doc-${r.id}`} id={r.id} compact path={`/api/portal/requests/${r.id}/print`} />}</>]]} />}
    </div>
  );
}

/* ---------------- opportunities ---------------- */

function Opportunities() {
  const { t, name } = useI18n();
  const o = useAsync(() => get<any>("/api/portal/opportunities"), []);
  const { act, notes } = useAct(() => o.reload());
  const [why, setWhy] = useState<Record<number, string>>({});
  if (!o.data) return <><ErrorNote error={o.error} /><Loading /></>;
  return (
    <div className="stack">
      {notes}
      <div className="eyebrow">{t("pt.next_step")}</div>
      {!o.data.path.length ? <p className="muted small">{t("pt.no_path")}</p> : o.data.path.map((p: any) => <div key={p.path} className="panel small" data-testid="next-step">
        <b>{name(p)}</b> · {t("hrt.step")} {p.step}{p.seq ? <> → <b>{p.job_code} · {name(p, "title_")}</b>
          <div>{t("pt.cond_years", { n: p.min_years, have: p.years })} {p.conditions.years ? "✓" : "✗"} · {p.min_rating != null && <>{t("pt.cond_rating", { n: p.min_rating, have: p.last_rating ?? "—" })} {p.conditions.rating ? "✓" : "✗"} · </>}
            {p.training && <>{t("pt.cond_training", { c: p.training })} {p.conditions.training ? "✓" : "✗"}</>}</div></> : <> · {t("pt.path_top")}</>}
      </div>)}
      <div className="eyebrow">{t("pt.courses")}</div>
      <Grid label={t("pt.courses")} testid="open-courses" rows={o.data.courses} cols={[["code", t("hrt.course"), (v, x) => <><b>{v}</b> · {name(x, "title_")}<div className="small muted">{x.provider}{x.location ? ` · ${x.location}` : ""}</div></>],
        ["starts_on", t("pt.from")], ["ends_on", t("pt.to")], ["seats_left", t("pt.seats_left")],
        ["id", "", (v, x) => x.enrolled ? <span className="chip ok">{t("pt.enrolled_course")}</span> : x.seats_left > 0 ? <div className="ctrl"><input aria-label={t("pt.why_course")} placeholder={t("pt.why_course")} value={why[v] ?? ""} onChange={e => setWhy({ ...why, [v]: e.target.value })} />
          <button className="btn small" onClick={() => act(() => post("/api/portal/requests", { kind: "TRAINING", details: { courseId: v, reason: why[v] } }), t("pt.request_sent"))}>{t("pt.ask_course")}</button></div> : t("pt.full")]]} />
      <div className="eyebrow">{t("pt.calls")}</div>
      {!o.data.offers.length ? <p className="muted small">{t("common.none")}</p> : o.data.offers.map((x: any) => <article key={x.ref} className="panel small" data-testid="open-call">
        <div className="row-between"><b>{x.title}</b><span className="mono">{x.ref}</span></div>
        <div>{x.description}</div><div><b>{t("hrt.requirements")}</b>: {x.requirements}</div>
        <div className="muted">{x.ministry_id} · {x.job_code} · {t("hrt.posts")} {x.posts} · {t("pt.closes", { d: x.closes_on ?? "—" })}</div>
      </article>)}
      <div className="eyebrow">{t("pt.vacant")}</div>
      <Grid label={t("pt.vacant")} rows={o.data.vacant} cols={[["id", t("pt.position"), v => <span className="mono">{v}</span>], ["title_en", t("hro.title"), (_, x) => name(x, "title_")], ["grade", t("pt.grade")], ["job_code", t("hro.job")]]} />
    </div>
  );
}

/* ---------------- attendance ---------------- */

export function DayCodes({ days }: { days: any[] }) {
  const { t } = useI18n();
  return <div className="tbl" tabIndex={0} role="region" aria-label={t("pt.tab_attendance")}><table className="days"><thead><tr>
    <th className="small">{t("pt.date")}</th><th className="small">{t("pay.status")}</th><th className="small">{t("pt.in")}</th><th className="small">{t("pt.out")}</th><th className="small">{t("pt.late_min")}</th><th className="small">{t("pt.overtime_min")}</th></tr></thead>
    <tbody>{days.filter(d => d.code !== "F").map(d => <tr key={d.day} className={`dc-${d.code}`}><td className="small mono">{d.day}</td>
      <td className="small"><span className={`chip ${d.code === "A" ? "bad" : d.code === "P" ? "ok" : "quiet"}`}>{t(`pt.dc_${d.code}`)}</span>{d.leave && <> {t(`hr.leave_${d.leave}`)}</>}{d.course && <> {d.course}</>}{d.status && <> {d.status}</>}{d.manual && <> · {t("pt.sheet")}</>}</td>
      <td className="small mono">{d.in ?? "—"}</td><td className="small mono">{d.out ?? (d.incomplete ? "?" : "—")}</td>
      <td className="n small">{d.late + d.early - d.excused || "—"}</td><td className="n small">{d.overtime || "—"}</td></tr>)}</tbody></table></div>;
}
export function AttendanceSummary({ m }: { m: any }) {
  const { t, money } = useI18n();
  return <div className="cards4" data-testid="att-summary">
    <div className="card"><div className="eyebrow">{t("pt.present")}</div><div className="big">{m.present_days}/{m.working_days}</div></div>
    <div className="card"><div className="eyebrow">{t("pt.justified")}</div><div className="big">{m.justified_days}</div></div>
    <div className="card"><div className="eyebrow">{t("pt.absent")}</div><div className="big">{m.absent_days}</div><div className="small muted">{m.absence_deduction ? `− ${money(m.absence_deduction)}` : ""}</div></div>
    <div className="card"><div className="eyebrow">{t("pt.late_over")}</div><div className="big">{m.late_minutes} / {m.overtime_hours}</div><div className="small muted">{m.late_deduction ? `− ${money(m.late_deduction)} ` : ""}{m.overtime_pay ? `+ ${money(m.overtime_pay)}` : ""}</div></div>
  </div>;
}
function Attendance() {
  const { t } = useI18n();
  const [p, setP] = useState(thisMonth());
  const a = useAsync(() => get<any>(`/api/portal/attendance?period=${p}`), [p]);
  return (
    <div className="stack">
      <div className="ctrl"><Field label={t("pt.period")}><input type="month" value={p} onChange={e => setP(e.target.value || thisMonth())} /></Field></div>
      <ErrorNote error={a.error} />
      {!a.data ? <Loading /> : !a.data.covered ? <p className="muted">{t("pt.att_not_covered")}</p> : <>
        <p className="small muted">{t("pt.att_rule", { s: a.data.rule.start, e: a.data.rule.end, g: a.data.rule.graceMinutes })} {a.data.status === "VALIDATED" && <span className="chip ok">{t("pt.validated")}</span>}</p>
        <AttendanceSummary m={a.data} />
        <DayCodes days={a.data.days} />
      </>}
    </div>
  );
}

/* ---------------- biometric enrolment ---------------- */

function Enrolment() {
  const { t, date } = useI18n();
  const e = useAsync(() => get<any>("/api/portal/enrolment"), []);
  const { act, notes } = useAct(() => e.reload());
  const [f, setF] = useState<Record<string, string>>({});
  if (!e.data) return <><ErrorNote error={e.error} /><Loading /></>;
  const open = e.data.appointments.find((a: any) => ["REQUESTED", "SCHEDULED"].includes(a.status));
  return (
    <div className="stack">
      {notes}
      <p className="small muted">{t("pt.enrol_help")}</p>
      <div className={`note ${e.data.enrolled ? "ok" : "warn"}`} data-testid="enrol-status">{e.data.enrolled ? t("pt.enrolled_on", { d: date(e.data.enrolments[0]?.captured_at) }) : t("pt.not_enrolled_long")}
        {e.data.lastVerification && <> · {t("pt.last_check", { d: date(e.data.lastVerification.verified_at) })}</>}</div>
      {!open && <div className="panel form" data-testid="book-form">
        <div className="eyebrow">{t("pt.book")}</div>
        <div className="grid4">
          <Field label={t("pt.station")}><select value={f.stationId ?? ""} onChange={x => setF({ ...f, stationId: x.target.value })}><option value="">—</option>{e.data.stations.map((s: any) => <option key={s.id} value={s.id}>{s.name} – {s.location}</option>)}</select></Field>
          <Field label={t("pt.preferred")}><input type="date" min={today()} value={f.preferredOn ?? ""} onChange={x => setF({ ...f, preferredOn: x.target.value })} /></Field>
          <Field label={t("pt.phone")}><input dir="ltr" value={f.phone ?? ""} onChange={x => setF({ ...f, phone: x.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/portal/enrolment/appointments", f), t("pt.booked"))}>{t("pt.book_btn")}</button></div>
      </div>}
      <Grid label={t("pt.appointments")} testid="my-appointments" rows={e.data.appointments} cols={[["ref", t("prl.ref"), v => <span className="mono">{v}</span>], ["station_id", t("pt.station")], ["preferred_on", t("pt.preferred")],
        ["scheduled_at", t("pt.scheduled"), v => v ? date(v) : "—"], ["status", t("pay.status"), (v, x) => <><Chip s={v} k="pt.as_" />{["REQUESTED", "SCHEDULED"].includes(v) && <button className="btn small" onClick={() => act(() => post(`/api/portal/enrolment/appointments/${x.id}/cancel`))}>{t("pt.cancel")}</button>}</>]]} />
    </div>
  );
}

/* ---------------- my team (line managers) ---------------- */

function Team() {
  const { t, lang, name } = useI18n();
  const team = useAsync(() => get<any[]>("/api/portal/team"), []);
  const reqs = useAsync(() => get<any>("/api/portal/team/requests"), []);
  const evals = useAsync(() => get<any[]>("/api/portal/team/evaluations"), []);
  const dev = useAsync(() => get<any>("/api/portal/team/development"), []);
  const [p, setP] = useState(lastMonth());
  const sch = useAsync(() => get<any>(`/api/portal/team/schedule?period=${p}`), [p]);
  const reload = () => { team.reload(); reqs.reload(); evals.reload(); sch.reload(); };
  const { act, notes } = useAct(reload);
  const [note, setNote] = useState<Record<string, string>>({});
  const [iv, setIv] = useState<Record<string, string>>({ period: `${Y}-Y`, potential: "MEDIUM", interviewOn: today() });
  const [memo, setMemo] = useState<Record<string, string>>({});
  const [sheet, setSheet] = useState<Record<string, string>>({ in: "08:00", out: "15:30" });
  const members = team.data ?? [];
  const sel = (v: string, on: (x: string) => void, label: string) => <select aria-label={label} value={v} onChange={e => on(e.target.value)}><option value="">—</option>{members.map(m => <option key={m.employee_no} value={m.employee_no}>{m.employee_no} · {person(lang, m)}</option>)}</select>;
  const decideBtns = (url: string, key: string, endorseLabel: string) => <div className="ctrl">
    <input aria-label={t("pt.note")} placeholder={t("pt.note")} value={note[key] ?? ""} onChange={e => setNote({ ...note, [key]: e.target.value })} />
    <button className="btn small primary" onClick={() => act(() => post(url, { decision: "endorse", note: note[key] }), t("hro.saved"))}>{endorseLabel}</button>
    <button className="btn small danger" onClick={() => act(() => post(url, { decision: "refuse", note: note[key] }), t("hro.saved"))}>{t("pt.refuse")}</button></div>;
  return (
    <div className="stack">
      {notes}
      <div className="eyebrow">{t("pt.team_today")}</div>
      {!team.data ? <Loading /> : <Grid label={t("pt.team_today")} testid="team-today" rows={members} cols={[["employee_no", t("hro.employee_no"), (v, x) => <><span className="mono">{v}</span> {person(lang, x)}</>],
        ["title_en", t("pt.position"), (_, x) => name(x, "title_")], ["today", t("pt.today"), (v, x) => v ? <span className={`chip ${v === "A" ? "bad" : v === "P" ? "ok" : "quiet"}`}>{t(`pt.dc_${v}`)}{x.in ? ` ${x.in}` : ""}</span> : "—"],
        ["lastRating", t("hrt.rating"), (v, x) => v ? `${v} (${x.lastPeriod})` : "—"]]} />}

      <div className="eyebrow">{t("pt.to_endorse")}</div>
      {reqs.data && <>
        {reqs.data.leave.filter((l: any) => l.status === "SUBMITTED" && l.manager_status === "PENDING").map((l: any) => <article key={`l${l.id}`} className="panel stack" data-testid={`endorse-${l.ref}`}>
          <div><b className="mono">{l.ref}</b> · {person(lang, l)} · <b>{t(`hr.leave_${l.kind}`)}</b> · {l.from_date} → {l.to_date} · {t("hr.days_n", { n: String(l.days) })}{l.note && <> · {l.note}</>}</div>
          {decideBtns(`/api/portal/team/leave/${l.id}/endorse`, `l${l.id}`, t("pt.endorse"))}</article>)}
        {reqs.data.requests.filter((r: any) => r.status === "WITH_MANAGER").map((r: any) => <article key={`r${r.id}`} className="panel stack" data-testid={`endorse-${r.ref}`}>
          <div><b className="mono">{r.ref}</b> · {person(lang, r)} · <b>{t(`pt.rk_${r.kind}`)}</b> · <span className="small">{r.kind === "EXIT_AUTH" ? `${r.details.date} ${r.details.from}–${r.details.to} · ${r.details.reason}` : r.kind === "DATA_CHANGE" ? Object.entries(r.details.changes).map(([k, v]) => `${t(`pt.f_${k}`)}: ${v}`).join(", ") : r.details.reason ?? r.details.purpose ?? ""}</span></div>
          {decideBtns(`/api/portal/team/requests/${r.id}/decide`, `r${r.id}`, r.kind === "EXIT_AUTH" ? t("pt.authorise") : r.kind === "DATA_CHANGE" ? t("pt.validate_data") : t("pt.endorse"))}</article>)}
        {!reqs.data.leave.some((l: any) => l.status === "SUBMITTED" && l.manager_status === "PENDING") && !reqs.data.requests.some((r: any) => r.status === "WITH_MANAGER") && <p className="muted small">{t("common.none")}</p>}
      </>}

      <div className="row-between"><div className="eyebrow">{t("pt.schedule")}</div><Field label={t("pt.period")}><input type="month" value={p} onChange={e => setP(e.target.value || lastMonth())} /></Field></div>
      {sch.data && <div className="tbl" tabIndex={0} role="region" aria-label={t("pt.schedule")}><table className="sched" data-testid="team-schedule"><thead><tr><th className="small">{t("hro.employee_no")}</th>
        {sch.data.members[0]?.days.map((d: any) => <th key={d.day} className="small n">{Number(d.day.slice(8))}</th>)}</tr></thead>
        <tbody>{sch.data.members.map((m: any) => <tr key={m.employee_no}><td className="small">{person(lang, m)}</td>{m.days.map((d: any) => <td key={d.day} className={`small dc dc-${d.code}`} title={`${d.day} ${t(`pt.dc_${d.code}`)}${d.in ? ` ${d.in}–${d.out ?? "?"}` : ""}`}>{d.code === "F" ? "" : d.code}</td>)}</tr>)}</tbody></table></div>}
      {sch.data && <p className="small muted">{["P", "A", "L", "T", "S", "W", "H"].map(c => `${c} = ${t(`pt.dc_${c}`)}`).join(" · ")}</p>}
      {sch.data && <div className="grid2">
        <div><div className="eyebrow">{t("pt.absences")}</div><Grid label={t("pt.absences")} testid="team-absences" rows={sch.data.absences} cols={[["day", t("pt.date")], ["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`]]} /></div>
        <details><summary className="eyebrow">{t("pt.lateness")} ({sch.data.late.length})</summary><Grid label={t("pt.lateness")} rows={sch.data.late} cols={[["day", t("pt.date")], ["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`], ["minutes", t("pt.late_min")]]} /></details>
      </div>}

      <details className="panel"><summary>{t("pt.sheet_title")}</summary>
        <p className="small muted">{t("pt.sheet_help")}</p>
        <div className="grid4" data-testid="sheet-form">
          <Field label={t("hro.employee_no")}>{sel(sheet.employeeNo ?? "", v => setSheet({ ...sheet, employeeNo: v }), t("hro.employee_no"))}</Field>
          <Field label={t("pt.date")}><input type="date" max={today()} value={sheet.day ?? ""} onChange={e => setSheet({ ...sheet, day: e.target.value })} /></Field>
          <Field label={t("pt.in")}><input type="time" value={sheet.in} onChange={e => setSheet({ ...sheet, in: e.target.value })} /></Field>
          <Field label={t("pt.out")}><input type="time" value={sheet.out} onChange={e => setSheet({ ...sheet, out: e.target.value })} /></Field>
        </div>
        <Field label={t("pt.reason")}><input value={sheet.reason ?? ""} onChange={e => setSheet({ ...sheet, reason: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/portal/team/attendance", sheet), t("hro.saved"))}>{t("pt.record_sheet")}</button></div>
      </details>

      <details className="panel" data-testid="interview"><summary>{t("pt.interview")}</summary>
        <div className="grid4">
          <Field label={t("hro.employee_no")}>{sel(iv.employeeNo ?? "", v => setIv({ ...iv, employeeNo: v }), t("hro.employee_no"))}</Field>
          <Field label={t("hrt.period")}><select value={iv.period} onChange={e => setIv({ ...iv, period: e.target.value })}>{[`${Y}-H1`, `${Y}-H2`, `${Y}-Y`].map(x => <option key={x}>{x}</option>)}</select></Field>
          <Field label={t("hrt.objectives")}><select value={iv.objectives ?? ""} onChange={e => setIv({ ...iv, objectives: e.target.value })}><option value="">—</option>{[1, 2, 3, 4, 5].map(x => <option key={x}>{x}</option>)}</select></Field>
          <Field label={t("hrt.competencies")}><select value={iv.competencies ?? ""} onChange={e => setIv({ ...iv, competencies: e.target.value })}><option value="">—</option>{[1, 2, 3, 4, 5].map(x => <option key={x}>{x}</option>)}</select></Field>
          <Field label={t("hrt.potential")}><select value={iv.potential} onChange={e => setIv({ ...iv, potential: e.target.value })}>{["HIGH", "MEDIUM", "LOW"].map(x => <option key={x} value={x}>{t(`hrt.pot_${x}`)}</option>)}</select></Field>
          <Field label={t("pt.interview_date")}><input type="date" max={today()} value={iv.interviewOn} onChange={e => setIv({ ...iv, interviewOn: e.target.value })} /></Field>
          <Field label={t("hrt.strengths")}><input value={iv.strengths ?? ""} onChange={e => setIv({ ...iv, strengths: e.target.value })} /></Field>
          <Field label={t("hrt.improvements")}><input value={iv.improvements ?? ""} onChange={e => setIv({ ...iv, improvements: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/portal/team/interviews", { ...iv, objectives: Number(iv.objectives), competencies: Number(iv.competencies) }), t("pt.interview_saved"))}>{t("pt.record_interview")}</button></div>
      </details>
      <div className="eyebrow">{t("pt.evaluations")}</div>
      {evals.data && <Grid label={t("pt.evaluations")} testid="team-evals" rows={evals.data} cols={[["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`], ["period", t("hrt.period")], ["rating", t("hrt.rating")],
        ["potential", t("hrt.potential"), v => v ? t(`hrt.pot_${v}`) : "—"], ["status", t("pay.status"), v => <Chip s={v} k="hrt.as_" />], ["employee_comment", t("pt.their_comment")]]} />}

      <div className="eyebrow">{t("pt.development")}</div>
      {dev.data && <Grid label={t("pt.development")} testid="team-dev" rows={dev.data.team} cols={[["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`], ["job_code", t("hro.job")],
        ["paths", t("pt.next_step"), v => !v.length ? "—" : v.map((p: any) => p.seq ? `${p.job_code} (${[p.conditions.years, p.conditions.rating, p.conditions.training].filter(Boolean).length}/3)` : t("pt.path_top")).join(", ")]]} />}
      {dev.data && <p className="small">{t("pt.vacant")}: {dev.data.vacant.length ? dev.data.vacant.map((v: any) => `${v.id} (${v.job_code ?? "—"})`).join(", ") : t("common.none")}</p>}

      <details className="panel" data-testid="memo-form"><summary>{t("pt.memo")}</summary>
        <Field label={t("pt.memo_title")}><input value={memo.title ?? ""} onChange={e => setMemo({ ...memo, title: e.target.value })} /></Field>
        <Field label={t("pt.memo_body")}><textarea rows={3} value={memo.body ?? ""} onChange={e => setMemo({ ...memo, body: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/portal/team/memos", memo), t("pt.published"))}>{t("pt.publish")}</button></div>
      </details>
    </div>
  );
}
