/*
 * HR side of stage 5: the portal's requests waiting for HR, news and memos, portal accounts;
 * attendance (monthly tally, validation into payroll, file import, attendance sheet); and the
 * remote enrolment desk (appointments, start-up validation).
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { AttendanceSummary, DayCodes } from "./Portal";

const lastMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
const person = (lang: string, e: any) => (lang === "ar" ? e.full_name_ar : e.full_name_en) || e.full_name_ar || "";
const toneOf = (s: string) => ["APPROVED", "DONE", "VALIDATED", "SCHEDULED"].includes(s) ? "ok" : ["REJECTED", "CANCELLED"].includes(s) ? "bad" : s === "WITHDRAWN" ? "" : "warn";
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

/* ---------------- portal: requests, news, accounts ---------------- */

export function PortalAdmin({ role, orgId }: { role: string; orgId?: string }) {
  const { t, lang, money, date } = useI18n();
  const reqs = useAsync(() => get<any[]>("/api/hr/portal/requests"), []);
  const news = useAsync(() => get<any[]>("/api/hr/portal/news"), []);
  const acc = useAsync(() => get<any>("/api/hr/portal/accounts"), []);
  const reload = () => { reqs.reload(); news.reload(); acc.reload(); };
  const { act, notes } = useAct(reload);
  const hr = role === "HR_OFFICER";
  const [note, setNote] = useState<Record<number, string>>({});
  const [n, setN] = useState<Record<string, string>>({ kind: "NEWS" });
  const [one, setOne] = useState("");
  const [opened, setOpened] = useState<any[] | null>(null);
  const what = (r: any) => r.kind === "DOCUMENT" ? t(`pt.doc_${r.details.document}`) : r.kind === "LOAN" ? `${money(r.details.amount)} / ${r.details.months} → ${money(r.details.monthly)}`
    : r.kind === "ADVANCE" ? money(r.details.amount) : r.kind === "EXIT_AUTH" ? `${r.details.date} ${r.details.from}–${r.details.to}` : r.kind === "TRAINING" ? r.details.course
    : r.kind === "DATA_CHANGE" ? Object.entries(r.details.changes).map(([k, v]) => `${t(`pt.f_${k}`)}: ${v}`).join(", ") : "";
  const open = async (body: any) => { const r = await act(() => post<any>("/api/hr/portal/accounts", body), t("pt.accounts_opened")); if (r) setOpened(r.opened); };
  return (
    <div className="stack">
      <p className="small muted">{t("pt.hr_help")}</p>
      {notes}
      <div className="eyebrow">{t("pt.hr_queue")}</div>
      {!reqs.data ? <Loading /> : <Grid label={t("pt.hr_queue")} testid="hr-portal-requests" rows={reqs.data} cols={[["ref", t("prl.ref"), v => <span className="mono">{v}</span>],
        ["employee_no", t("hro.employee_no"), (v, x) => <><span className="mono">{v}</span> {person(lang, x)}</>], ["kind", t("pt.kind"), v => t(`pt.rk_${v}`)], ["details", t("pt.what"), (_, x) => <>{what(x)}{x.details.reason && <div className="small muted">{x.details.reason}</div>}{x.details.purpose && <div className="small muted">{x.details.purpose}</div>}</>],
        ["manager_by", t("pt.manager_step"), (v, x) => v ? `${v}${x.manager_note ? ` – ${x.manager_note}` : ""}` : "—"], ["filed_at", t("pt.date"), v => date(v)],
        ["status", t("pay.status"), (v, x) => <><span className={`chip ${toneOf(v)}`}>{t(`pt.rs_${v}`)}</span>{x.decision_note && <div className="small">{x.decision_note}</div>}
          {hr && v === "WITH_HR" && <div className="ctrl"><input aria-label={t("pt.note")} placeholder={t("pt.note")} value={note[x.id] ?? ""} onChange={e => setNote({ ...note, [x.id]: e.target.value })} />
            <button className="btn small primary" onClick={() => act(() => post(`/api/hr/portal/requests/${x.id}/decide`, { decision: "approve", note: note[x.id] }), t("hro.saved"))}>{t(`pt.do_${x.kind}`)}</button>
            <button className="btn small danger" onClick={() => act(() => post(`/api/hr/portal/requests/${x.id}/decide`, { decision: "reject", note: note[x.id] }), t("hro.saved"))}>{t("gl.reject")}</button></div>}</>]]} />}

      <div className="eyebrow">{t("pt.news")}</div>
      {hr && <div className="panel form" data-testid="news-form">
        <div className="grid4">
          <Field label={t("pt.kind")}><select value={n.kind} onChange={e => setN({ ...n, kind: e.target.value })}>{["NEWS", "MEMO", "EVENT"].map(k => <option key={k} value={k}>{t(`pt.news_${k}`)}</option>)}</select></Field>
          <Field label={t("pt.memo_title")}><input value={n.title ?? ""} onChange={e => setN({ ...n, title: e.target.value })} /></Field>
          {n.kind === "EVENT" && <Field label={t("pt.event_date")}><input type="date" value={n.eventOn ?? ""} onChange={e => setN({ ...n, eventOn: e.target.value })} /></Field>}
          {orgId === "MOF" && <Field label={t("field.ministry")}><select value={n.ministryId ?? ""} onChange={e => setN({ ...n, ministryId: e.target.value })}><option value="">{t("pt.everyone")}</option><option value="MIN-0203">MIN-0203</option><option value="MIN-0410">MIN-0410</option></select></Field>}
        </div>
        <Field label={t("pt.memo_body")}><textarea rows={2} value={n.body ?? ""} onChange={e => setN({ ...n, body: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/hr/portal/news", n), t("pt.published"))}>{t("pt.publish")}</button></div>
      </div>}
      {news.data && <Grid label={t("pt.news")} testid="hr-news" rows={news.data} cols={[["kind", t("pt.kind"), v => t(`pt.news_${v}`)], ["title", t("pt.memo_title")], ["ministry_id", t("field.ministry"), v => v ?? t("pt.everyone")],
        ["published_at", t("pt.date"), v => date(v)], ["expires_on", "", (v, x) => v && v < new Date().toISOString().slice(0, 10) ? t("pt.withdrawn") : hr ? <button className="btn small" onClick={() => act(() => post(`/api/hr/portal/news/${x.id}/withdraw`))}>{t("pt.withdraw")}</button> : ""]]} />}

      <div className="eyebrow">{t("pt.accounts")}</div>
      {acc.data && <p className="small" data-testid="accounts-summary">{t("pt.accounts_line", { a: acc.data.withAccount, n: acc.data.total })}</p>}
      {hr && <div className="ctrl">
        <input aria-label={t("hro.employee_no")} placeholder="EMP-00005" dir="ltr" value={one} onChange={e => setOne(e.target.value.toUpperCase())} />
        <button className="btn" onClick={() => open({ employeeNo: one })}>{t("pt.open_one")}</button>
        {orgId !== "MOF" && <button className="btn" onClick={() => open({ ministryId: orgId })}>{t("pt.open_all")}</button>}
      </div>}
      {opened && opened.length > 0 && <div className="panel" data-testid="opened"><div className="note warn">{t("pt.passwords_once")}</div>
        <Grid label={t("pt.accounts")} rows={opened} cols={[["employee_no", t("hro.employee_no")], ["full_name_ar", t("pt.name"), (_, x) => person(lang, x)], ["username", t("pt.username"), v => <span className="mono">{v}</span>], ["temporaryPassword", t("pt.temp_password"), v => <span className="mono">{v}</span>]]} /></div>}
      {acc.data && <details><summary>{t("pt.accounts_list")}</summary>
        <Grid label={t("pt.accounts_list")} rows={acc.data.rows} cols={[["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`], ["username", t("pt.username"), v => v ?? "—"], ["must_change_password", t("pt.first_signin"), (v, x) => x.username ? (v ? t("pt.not_yet") : "✓") : "—"]]} /></details>}
    </div>
  );
}

/* ---------------- attendance ---------------- */

export function AttendanceAdmin({ role }: { role: string }) {
  const { t, lang, money, date } = useI18n();
  const [p, setP] = useState(lastMonth());
  const m = useAsync(() => get<any>(`/api/hr/attendance/months?period=${p}`), [p]);
  const { act, notes } = useAct(() => m.reload());
  const hr = role === "HR_OFFICER";
  const [emp, setEmp] = useState<string | null>(null);
  const days = useAsync(() => emp ? get<any>(`/api/hr/attendance/employees/${emp}?period=${p}`) : Promise.resolve(null), [emp, p]);
  const [csv, setCsv] = useState(""), [batch, setBatch] = useState("");
  const [imp, setImp] = useState<any>(null);
  const [sh, setSh] = useState<Record<string, string>>({ in: "08:00", out: "15:30" });
  const load = async () => {
    const rows = csv.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^employee/i.test(l)).map(l => { const [employeeNo, at, direction] = l.split(/[,;\t]/).map(x => x.trim()); return { employeeNo, at, direction: direction || undefined }; });
    const r = await act(() => post<any>("/api/hr/attendance/import", { batch, rows }));
    if (r) setImp(r);
  };
  const r = m.data;
  return (
    <div className="stack">
      <p className="small muted">{t("pt.att_hr_help")}</p>
      {notes}
      <div className="ctrl">
        <Field label={t("pt.period")}><input type="month" value={p} onChange={e => setP(e.target.value || lastMonth())} /></Field>
        {hr && <button className="btn" onClick={() => act(() => post("/api/hr/attendance/months/compute", { period: p }), t("pt.computed"))}>{t("pt.compute")}</button>}
        {hr && <button className="btn primary" onClick={() => act(() => post("/api/hr/attendance/months/validate", { period: p }), t("pt.validated_msg"))}>{t("pt.validate_month")}</button>}
      </div>
      {r && <p className="small">{r.rule ? t("pt.att_rule_hr", { s: r.rule.start, e: r.rule.end, g: r.rule.graceMinutes, tol: r.rule.lateToleranceMinutes, rate: String(r.rule.overtimeRate), cov: r.covered.join(", "), pay: r.payPeriod }) : t("pt.no_att_rule")}</p>}
      {!r ? <Loading /> : <Grid label={t("pt.tab_attendance")} testid="att-months" rows={r.rows} cols={[["employee_no", t("hro.employee_no"), (v, x) => <button className="btn link" onClick={() => setEmp(v)}><span className="mono">{v}</span> {person(lang, x)}</button>],
        ["present_days", t("pt.present"), (v, x) => `${v}/${x.working_days}`], ["justified_days", t("pt.justified")], ["absent_days", t("pt.absent")], ["late_minutes", t("pt.late_min")], ["overtime_hours", t("pt.overtime_h")],
        ["absence_deduction", t("pt.deduct"), (v, x) => money(v + x.late_deduction)], ["overtime_pay", t("pt.overtime_pay"), v => money(v)],
        ["status", t("pay.status"), (v, x) => <><span className={`chip ${toneOf(v)}`}>{t(`pt.mst_${v}`)}</span>{x.no_data && <span className="chip warn">{t("pt.no_data")}</span>}</>]]} />}
      {emp && days.data && <div className="panel stack" data-testid="att-days"><div className="row-between"><b className="mono">{emp}</b><button className="btn small" onClick={() => setEmp(null)}>{t("common.close")}</button></div>
        {days.data.covered ? <><AttendanceSummary m={days.data} /><DayCodes days={days.data.days} /></> : <p className="muted">{t("pt.att_not_covered")}</p>}</div>}
      {hr && <details className="panel"><summary>{t("pt.import")}</summary>
        <p className="small muted">{t("pt.import_help")}</p>
        <div className="ctrl"><input aria-label={t("pt.batch")} placeholder={t("pt.batch")} dir="ltr" value={batch} onChange={e => setBatch(e.target.value)} /></div>
        <textarea aria-label={t("pt.import")} rows={4} dir="ltr" placeholder={"EMP-00009,2026-12-20T08:02:00+03:00,IN\nEMP-00009,2026-12-20T15:31:00+03:00,OUT"} value={csv} onChange={e => setCsv(e.target.value)} />
        <div className="ctrl"><button className="btn" onClick={load}>{t("pt.load")}</button></div>
        {imp && <div className={`note ${imp.errors.length ? "warn" : "ok"}`}>{imp.errors.length ? t("pt.import_errors", { n: imp.errors.length }) + " " + imp.errors.slice(0, 5).map((e: any) => `#${e.row} ${t(`pt.ie_${e.error}`)}`).join(", ") : t("pt.import_ok", { n: imp.loaded })}</div>}
      </details>}
      {hr && <details className="panel"><summary>{t("pt.sheet_title")}</summary>
        <p className="small muted">{t("pt.sheet_help")}</p>
        <div className="grid4">
          <Field label={t("hro.employee_no")}><input dir="ltr" value={sh.employeeNo ?? ""} onChange={e => setSh({ ...sh, employeeNo: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("pt.date")}><input type="date" value={sh.day ?? ""} onChange={e => setSh({ ...sh, day: e.target.value })} /></Field>
          <Field label={t("pt.in")}><input type="time" value={sh.in} onChange={e => setSh({ ...sh, in: e.target.value })} /></Field>
          <Field label={t("pt.out")}><input type="time" value={sh.out} onChange={e => setSh({ ...sh, out: e.target.value })} /></Field>
        </div>
        <Field label={t("pt.reason")}><input value={sh.reason ?? ""} onChange={e => setSh({ ...sh, reason: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/hr/attendance/manual", sh), t("hro.saved"))}>{t("pt.record_sheet")}</button></div>
      </details>}
    </div>
  );
}

/* ---------------- remote enrolment desk ---------------- */

export function EnrolmentDesk({ role, orgId }: { role: string; orgId?: string }) {
  const { t, lang, date } = useI18n();
  const ap = useAsync(() => get<any[]>("/api/biometrics/appointments"), []);
  const su = useAsync(() => get<any>("/api/biometrics/startup"), []);
  const reload = () => { ap.reload(); su.reload(); };
  const { act, notes } = useAct(reload);
  const hr = role === "HR_OFFICER", mof = hr && orgId === "MOF";
  const [at, setAt] = useState<Record<number, string>>({});
  const [picked, setPicked] = useState<number[]>([]);
  const [vnote, setVnote] = useState("");
  return (
    <div className="stack" data-testid="enrolment-desk">
      {notes}
      <div className="eyebrow">{t("pt.appointments")}</div>
      <p className="small muted">{t("pt.desk_help")}</p>
      {!ap.data ? <Loading /> : <Grid label={t("pt.appointments")} testid="appointments" rows={ap.data} cols={[["ref", t("prl.ref"), v => <span className="mono">{v}</span>], ["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`],
        ["channel", t("pt.channel"), v => t(`pt.ch_${v}`)], ["station_name", t("pt.station"), (v, x) => <>{v}<div className="small muted">{x.location}</div></>], ["preferred_on", t("pt.preferred")], ["phone", t("pt.phone")],
        ["status", t("pay.status"), (v, x) => <><span className={`chip ${toneOf(v)}`}>{t(`pt.as_${v}`)}</span>{x.scheduled_at && <div className="small">{date(x.scheduled_at)}</div>}
          {hr && ["REQUESTED", "SCHEDULED"].includes(v) && <div className="ctrl"><input type="datetime-local" aria-label={t("pt.scheduled")} value={at[x.id] ?? ""} onChange={e => setAt({ ...at, [x.id]: e.target.value })} />
            <button className="btn small" onClick={() => act(() => post(`/api/biometrics/appointments/${x.id}/schedule`, { at: new Date(at[x.id]).toISOString() }), t("hro.saved"))}>{t("pt.schedule_btn")}</button>
            <button className="btn small danger" onClick={() => act(() => post(`/api/biometrics/appointments/${x.id}/cancel`))}>{t("pt.cancel")}</button></div>}</>]]} />}
      <div className="eyebrow">{t("pt.startup")}</div>
      <p className="small muted">{t("pt.startup_help")}</p>
      {su.data && <Grid label={t("pt.startup")} testid="startup" rows={su.data.rows} cols={[
        ["id", "", (v, x) => mof && !x.issues.includes("open_case") ? <input type="checkbox" aria-label={x.employee_no} checked={picked.includes(v)} onChange={e => setPicked(e.target.checked ? [...picked, v] : picked.filter(i => i !== v))} /> : ""],
        ["employee_no", t("hro.employee_no"), (v, x) => `${v} · ${person(lang, x)}`], ["source", t("pt.source"), v => t(`pt.bs_${v}`)], ["quality", t("pt.quality")], ["captured_at", t("pt.date"), v => date(v)],
        ["issues", t("pt.checks"), v => v.length ? v.map((i: string) => <span key={i} className={`chip ${i === "open_case" ? "bad" : "warn"}`}>{t(`pt.iss_${i}`)}</span>) : <span className="chip ok">{t("pt.iss_none")}</span>]]} />}
      {mof && su.data && su.data.rows.length > 0 && <div className="ctrl">
        <button className="btn small" onClick={() => setPicked(su.data.rows.filter((x: any) => !x.issues.length).map((x: any) => x.id))}>{t("pt.pick_clean")}</button>
        <input aria-label={t("pt.note")} placeholder={t("pt.validation_note")} value={vnote} onChange={e => setVnote(e.target.value)} />
        <button className="btn primary" disabled={!picked.length} onClick={async () => { await act(() => post("/api/biometrics/startup/validate", { ids: picked, note: vnote }), t("pt.validated_n", { n: picked.length })); setPicked([]); }}>{t("pt.validate_sel", { n: picked.length })}</button>
      </div>}
    </div>
  );
}
