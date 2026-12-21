/*
 * GRP 8 – HR, stage 3 screens: separations and staff movements as cases with their workflow
 * and deadlines, the documents they produce, retirements coming up, and leavers.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";

const SEPARATIONS = ["RETIREMENT", "RESIGNATION", "DEATH", "DISABILITY", "END_OF_CONTRACT", "DISMISSAL"];
const MOVEMENTS = ["LAYOFF", "LAYOFF_END", "AVAILABILITY", "AVAILABILITY_EXTENSION", "AVAILABILITY_END", "SECONDMENT", "SECONDMENT_END", "ASSIGNMENT"];
const OTHER = ["CANCEL_TERMINATION", "CORRECTION", "INTEGRATION"];
const LINKED: Record<string, string[]> = { CANCEL_TERMINATION: SEPARATIONS, LAYOFF_END: ["LAYOFF"], AVAILABILITY_EXTENSION: ["AVAILABILITY", "AVAILABILITY_EXTENSION"], AVAILABILITY_END: ["AVAILABILITY", "AVAILABILITY_EXTENSION"], SECONDMENT_END: ["SECONDMENT"], CORRECTION: [...SEPARATIONS, ...MOVEMENTS] };
const NEEDS_END = ["AVAILABILITY", "AVAILABILITY_EXTENSION", "SECONDMENT"];
const DOCS: Record<string, string[]> = {
  RETIREMENT: ["order"], RESIGNATION: ["certificate", "order"], DEATH: ["order"], DISABILITY: ["order"], END_OF_CONTRACT: ["certificate", "order"], DISMISSAL: ["order"],
  CANCEL_TERMINATION: ["order"], CORRECTION: ["order"], LAYOFF: ["certificate", "order"], LAYOFF_END: ["order"], AVAILABILITY: ["order"], AVAILABILITY_EXTENSION: ["certificate", "order"],
  AVAILABILITY_END: ["certificate", "order"], SECONDMENT: ["certificate", "order"], SECONDMENT_END: ["certificate", "order"], ASSIGNMENT: ["certificate", "decree"], INTEGRATION: ["certificate", "order"],
};
const today = () => new Date().toISOString().slice(0, 10);

export function Cases({ role, orgId }: { role: string; orgId?: string }) {
  const { t, date, day, lang } = useI18n();
  const cases = useAsync(() => get<any[]>("/api/hr/cases"), []);
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [f, setF] = useState<Record<string, string>>({ kind: "RESIGNATION", effectiveDate: today() });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const act = async (fn: () => Promise<any>, ok?: string) => { setError(null); setMsg(null); try { await fn(); if (ok) setMsg(ok); cases.reload(); } catch (e) { setError(e); } };
  const mof = role === "HR_OFFICER" && orgId === "MOF";
  const linkable = (cases.data ?? []).filter(k => k.status === "APPROVED" && k.employee_no === f.employeeNo && (LINKED[f.kind] ?? []).includes(k.kind));
  const submit = () => act(() => post("/api/hr/cases", {
    kind: f.kind, employeeNo: f.employeeNo, effectiveDate: f.effectiveDate, endDate: f.endDate || undefined, linkedCaseId: f.linkedCaseId ? Number(f.linkedCaseId) : undefined,
    details: { reason: f.reason, hostBody: f.hostBody || undefined, positionId: f.positionId || undefined, requestedOn: f.requestedOn || undefined,
      ...(f.kind === "CORRECTION" ? { changes: f.field && f.value ? { [f.field]: f.value } : undefined, effectiveDate: f.newDate || undefined } : {}) },
  }).then(() => setF({ kind: f.kind, effectiveDate: today() })), t("hrc.submitted"));
  const can = (k: any) => [
    mof && k.status === "SUBMITTED" && "REVIEW", role === "MINISTRY_APPROVER" && k.status === "REVIEWED" && k.ministry_id === orgId && "APPROVE",
    ((mof && k.status === "SUBMITTED") || (role === "MINISTRY_APPROVER" && k.status === "REVIEWED" && k.ministry_id === orgId)) && "REJECT",
    role === "HR_OFFICER" && ["SUBMITTED", "REVIEWED"].includes(k.status) && "WITHDRAW",
  ].filter(Boolean) as string[];
  return (
    <div className="stack">
      <p className="small muted">{t("hrc.help")}</p>
      <ErrorNote error={error} />{msg && <div className="note ok" role="status">{msg}</div>}
      {role === "HR_OFFICER" && <div className="panel form" data-testid="new-case">
        <div className="eyebrow">{t("hrc.new_case")}</div>
        <div className="grid4">
          <Field label={t("hrc.kind")}><select value={f.kind} onChange={set("kind")}>
            <optgroup label={t("hrc.separations")}>{SEPARATIONS.map(k => <option key={k} value={k}>{t(`hrc.k_${k}`)}</option>)}</optgroup>
            <optgroup label={t("hrc.movements")}>{MOVEMENTS.map(k => <option key={k} value={k}>{t(`hrc.k_${k}`)}</option>)}</optgroup>
            <optgroup label={t("hrc.other")}>{OTHER.map(k => <option key={k} value={k}>{t(`hrc.k_${k}`)}</option>)}</optgroup>
          </select></Field>
          <Field label={t("hrc.employee_no")}><input dir="ltr" placeholder="EMP-00003" value={f.employeeNo ?? ""} onChange={e => setF({ ...f, employeeNo: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("hrc.effective")}><input type="date" value={f.effectiveDate} onChange={set("effectiveDate")} /></Field>
          {(NEEDS_END.includes(f.kind) || f.kind === "LAYOFF") && <Field label={t("hrc.end")}><input type="date" value={f.endDate ?? ""} onChange={set("endDate")} /></Field>}
          {LINKED[f.kind] && <Field label={t("hrc.linked")}><select value={f.linkedCaseId ?? ""} onChange={set("linkedCaseId")}><option value="">—</option>
            {linkable.map(k => <option key={k.id} value={k.id}>{k.ref} · {t(`hrc.k_${k.kind}`)}</option>)}</select></Field>}
          {["SECONDMENT"].includes(f.kind) && <Field label={t("hrc.host")}><input value={f.hostBody ?? ""} onChange={set("hostBody")} /></Field>}
          {["ASSIGNMENT", "AVAILABILITY_END", "SECONDMENT_END"].includes(f.kind) && <Field label={t("hrc.position")}><input dir="ltr" placeholder="POS-0203-V01" value={f.positionId ?? ""} onChange={e => setF({ ...f, positionId: e.target.value.toUpperCase() })} /></Field>}
          {f.kind === "INTEGRATION" && <Field label={t("hrc.request_date")}><input type="date" value={f.requestedOn ?? ""} onChange={set("requestedOn")} /></Field>}
          {f.kind === "CORRECTION" && <>
            <Field label={t("hrc.field")}><select value={f.field ?? ""} onChange={set("field")}><option value="">—</option>{["birthDate", "fullNameAr", "fullNameEn", "gender", "education", "civilServiceNo", "taxpayerNo", "employmentType", "contractEnd"].map(x => <option key={x} value={x}>{t(`hro.f_${x}`) !== `hro.f_${x}` ? t(`hro.f_${x}`) : x}</option>)}</select></Field>
            <Field label={t("hrc.value")}><input value={f.value ?? ""} onChange={set("value")} /></Field>
            <Field label={t("hrc.new_date")}><input type="date" value={f.newDate ?? ""} onChange={set("newDate")} /></Field>
          </>}
        </div>
        <Field label={t("hrc.reason")}><input value={f.reason ?? ""} onChange={set("reason")} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={submit}>{t("hrc.submit")}</button></div>
      </div>}
      <Field label={t("hrc.step_note")}><input value={note} onChange={e => setNote(e.target.value)} /></Field>
      {!cases.data ? <Loading /> : cases.data.length === 0 ? <p className="muted small">{t("common.none")}</p> : cases.data.map(k => (
        <article key={k.id} className="panel stack" data-testid={`case-${k.ref}`}>
          <div className="row-between">
            <div><b className="mono">{k.ref}</b> · {t(`hrc.k_${k.kind}`)} · <span className="mono">{k.employee_no}</span> {lang === "ar" ? k.full_name_ar : k.full_name_en || k.full_name_ar}</div>
            <span className={`chip ${k.status === "APPROVED" ? "ok" : ["REJECTED", "WITHDRAWN"].includes(k.status) ? "bad" : "warn"}`}>{t(`hrc.s_${k.status}`)}</span>
          </div>
          <div className="small">{t("hrc.effective")}: {day(k.effective_date)}{k.end_date && <> · {t("hrc.end")}: {day(k.end_date)}</>}{k.linked_ref && <> · {t("hrc.linked")}: <span className="mono">{k.linked_ref}</span></>}
            {k.details?.hostBody && <> · {k.details.hostBody}</>}{k.details?.positionId && <> · <span className="mono">{k.details.positionId}</span></>} · {k.details?.reason}</div>
          {k.rights && Number(k.rights.total) > 0 && <div className="small" data-testid="rights">{t("hrc.rights", { years: k.rights.yearsOfService, premium: k.rights.premium, leave: k.rights.leaveIndemnity, total: k.rights.total })}</div>}
          {k.due_date && ["SUBMITTED", "REVIEWED"].includes(k.status) && <div className={`small ${k.overdue ? "bad" : "muted"}`}>{t(k.status === "SUBMITTED" ? "hrc.review_due" : "hrc.approve_due", { d: day(k.due_date) })}{k.overdue && ` · ${t("prm.overdue")}`}</div>}
          <ol className="small">{k.steps.map((s: any, i: number) => <li key={i}>{t(`hrc.st_${s.step}`)} · {s.actor} · {date(s.at)}{s.note ? ` · ${s.note}` : ""}{s.done_late ? ` · ${t("hrc.late")}` : ""}</li>)}</ol>
          <div className="ctrl">
            {can(k).map(s => <button key={s} className={`btn ${s === "REJECT" || s === "WITHDRAW" ? "danger" : "primary"}`} onClick={() => act(() => post(`/api/hr/cases/${k.id}/step`, { step: s, note }).then(() => setNote("")))}>{t(`hrc.do_${s}`)}</button>)}
            {(DOCS[k.kind] ?? []).filter(d => d !== "certificate" || k.status === "APPROVED").map(d =>
              <PrintButton key={d} form={`hr-${d}`} id={k.id} label={t(`hrc.doc_${d}`)} path={`/api/hr/print/case?id=${k.id}&form=${d}`} compact />)}
          </div>
        </article>
      ))}
    </div>
  );
}

export function Retirements() {
  const { t, day, lang, name } = useI18n();
  const [months, setMonths] = useState("12");
  const r = useAsync(() => get<any[]>(`/api/hr/retirements?months=${months}`), [months]);
  const lv = useAsync(() => get<any>("/api/hr/leavers"), []);
  const [archived, setArchived] = useState<any>(null);
  return (
    <div className="stack">
      <p className="small muted">{t("hrc.retire_help")}</p>
      <div className="ctrl">
        <select aria-label={t("hrc.horizon")} value={months} onChange={e => setMonths(e.target.value)}>{["6", "12", "24"].map(m => <option key={m} value={m}>{t("hrc.months_n", { n: Number(m) })}</option>)}</select>
        <PrintButton form="hr-statement" id="statement" label={t("hrc.print_statement")} path="/api/hr/print/statement" compact />
      </div>
      {!r.data ? <Loading /> : r.data.length === 0 ? <p className="muted small">{t("common.none")}</p> :
        <div className="tbl" tabIndex={0} role="region" aria-label={t("hrc.retirements")}><table data-testid="retirements">
          <thead><tr><th>{t("hrc.employee_no")}</th><th>{t("field.ministry")}</th><th>{t("hro.designation")}</th><th>{t("hro.birth")}</th><th>{t("hrc.retires_on")}</th><th className="n">{t("hrc.days_left")}</th><th></th></tr></thead>
          <tbody>{r.data.map(x => <tr key={x.employee_no}><td><span className="mono">{x.employee_no}</span> {lang === "ar" ? x.full_name_ar : x.full_name_en || x.full_name_ar}</td><td>{x.ministry_id}</td><td>{name(x, "title_")}</td>
            <td>{day(x.birth_date)}</td><td>{day(x.retires_on)}{x.days_left < 0 ? <span className="chip bad">{t("hrc.past_age")}</span> : x.noticeDue && <span className="chip warn">{t("hrc.notice_due")}</span>}</td><td className="n">{x.days_left}</td>
            <td><PrintButton form="hr-notice" id={x.employee_no} label={t("hrc.print_notice")} path={`/api/hr/print/notice?employee=${x.employee_no}`} compact /></td></tr>)}</tbody>
        </table></div>}
      <div className="eyebrow">{t("hrc.leavers")}</div>
      {lv.data && <p className="small muted">{t("hrc.leavers_help", { n: lv.data.retentionYears })}</p>}
      {lv.data && <div className="tbl" tabIndex={0} role="region" aria-label={t("hrc.leavers")}><table data-testid="leavers">
        <thead><tr><th>{t("hrc.employee_no")}</th><th>{t("field.ministry")}</th><th>{t("hrc.left_on")}</th><th>{t("hrc.kind")}</th><th>{t("hrc.online_until")}</th><th></th></tr></thead>
        <tbody>{lv.data.rows.map((x: any) => <tr key={x.employee_no}><td><span className="mono">{x.employee_no}</span> {lang === "ar" ? x.full_name_ar : x.full_name_en || x.full_name_ar}</td><td>{x.ministry_id}</td>
          <td>{day(x.exit_date)}</td><td>{x.exit_kind ? t(`hrc.k_${x.exit_kind}`) : "—"}</td><td>{day(x.online_until)}</td>
          <td><PrintButton form="hr-attestation" id={x.employee_no} label={t("hrc.attestation")} path={`/api/hr/print/attestation?employee=${x.employee_no}`} compact /></td></tr>)}</tbody>
      </table></div>}
      <div className="ctrl"><button className="btn" onClick={() => get<any>("/api/hr/leavers?archived=1").then(setArchived).catch(() => undefined)}>{t("hrc.show_archived")}</button></div>
      {archived && <p className="small">{archived.rows.length ? archived.rows.map((x: any) => `${x.employee_no} (${x.exit_date})`).join(" · ") : t("common.none")}</p>}
    </div>
  );
}
