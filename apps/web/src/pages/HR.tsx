/*
 * GRP 2 – HR management: establishment, employees, HR actions, leave.
 * HR officers prepare; the ministry approves (signed); payroll follows the record.
 */
import React, { useState } from "react";
import { AttendanceAdmin, PortalAdmin } from "./HRPortal";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { DataGroups, Jobs, Listings, Organisation, StaffRecord, Workforce } from "./HROrg";
import { Cases, Retirements } from "./HRCases";
import { Careers, HireDocs, LeaveMonitor, Recruitment, Training } from "./HRTalent";
import { LeaveChain, LeaveDecide, LeaveFields, useLeaveKinds } from "./LeaveParts";

const TABS = ["actions", "portal", "recruitment", "cases", "retirements", "careers", "training", "establishment", "employees", "leave", "attendance", "organisation", "records", "jobs", "workforce", "reports"] as const;
const KINDS = ["HIRE", "PROMOTION", "TRANSFER", "EXIT"] as const;
const tone = (s: string) => s === "APPROVED" ? "ok" : s === "REJECTED" ? "bad" : "warn";
const person = (lang: string, e: any) => (lang === "ar" ? e.full_name_ar : e.full_name_en) || e.full_name_ar || e.full_name_en || "";

export function HRPage({ role, orgId }: { role: string; orgId?: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<typeof TABS[number]>("actions");
  return (
    <section className="view">
      <h1>{t("hr.title")}</h1>
      <p className="muted">{t("hr.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`hr.tab_${k}`)}</button>)}
      </div>
      {tab === "actions" && <Actions role={role} />}
      {tab === "establishment" && <Establishment role={role} />}
      {tab === "employees" && <Employees role={role} />}
      {tab === "leave" && <Leave role={role} />}
      {tab === "cases" && <Cases role={role} orgId={orgId} />}
      {tab === "recruitment" && <Recruitment role={role} orgId={orgId} />}
      {tab === "careers" && <Careers role={role} orgId={orgId} />}
      {tab === "training" && <Training role={role} orgId={orgId} />}
      {tab === "retirements" && <Retirements />}
      {tab === "organisation" && <Organisation role={role} orgId={orgId} />}
      {tab === "records" && <DataGroups />}
      {tab === "jobs" && <Jobs role={role} orgId={orgId} />}
      {tab === "workforce" && <Workforce />}
      {tab === "reports" && <Listings />}
      {tab === "portal" && <PortalAdmin role={role} orgId={orgId} />}
      {tab === "attendance" && <AttendanceAdmin role={role} />}
    </section>
  );
}

function Decide({ url, onDone }: { url: string; onDone: (e?: any) => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const go = async (decision: string) => { try { await post(url, { decision, reason }); onDone(); } catch (e) { onDone(e); } };
  return (
    <div className="row-end ctrl">
      <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>
      <button className="btn primary" onClick={() => go("approve")}>✒ {t("hr.approve")}</button>
      <button className="btn danger" onClick={() => go("reject")}>{t("gl.reject")}</button>
    </div>
  );
}

function Actions({ role }: { role: string }) {
  const { t, money, name, date, lang } = useI18n();
  const list = useAsync(() => get<any[]>("/api/hr/actions"), []);
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const describe = (a: any) => {
    const p = a.payload;
    if (a.kind === "HIRE") return t("hr.d_hire", { name: lang === "ar" ? p.hire.fullNameAr : p.hire.fullNameEn, position: p.hire.positionId, gross: money(p.hire.monthlyGross) });
    if (a.kind === "PROMOTION") return t("hr.d_promotion", { from: p.from.grade ?? "—", to: p.grade, gross: money(p.monthlyGross) });
    if (a.kind === "TRANSFER") return t("hr.d_transfer", { from: p.from.positionId ?? "—", to: p.positionId });
    return t("hr.d_exit", { reason: p.reason });
  };
  return (
    <div className="stack">
      {role === "HR_OFFICER" && <NewAction onDone={r => { setMsg(t("hr.submitted", { ref: r.ref })); list.reload(); }} />}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : list.data.map(a => (
        <article key={a.id} className="panel stack" data-testid={`hr-${a.ref}`}>
          <div className="row-between">
            <div><b className="mono">{a.ref}</b> · <b>{t(`hr.kind_${a.kind}`)}</b>{a.employee_no && <> · <span className="mono">{a.employee_no}</span> {person(lang, a)}</>}</div>
            <div className="ctrl"><span className={`chip ${tone(a.status)}`}>{t(`hr.status_${a.status}`)}</span>
              {a.signed && (a.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>)}</div>
          </div>
          <div>{describe(a)} · {t("hr.effective", { date: a.effective_date })}</div>
          <HireDocs action={a} />
          <div className="small muted">{t("gl.prepared_by", { who: a.created_by_name, at: date(a.created_at) })}{a.decided_by_name && ` · ${t("gl.decided_by", { who: a.decided_by_name, at: date(a.decided_at) })}`}{a.decision_reason && ` · ${a.decision_reason}`}</div>
          {a.actions.length > 0 && <Decide url={`/api/hr/actions/${a.id}/decision`} onDone={e => { setError(e ?? null); if (!e) { setMsg(null); list.reload(); } }} />}
        </article>
      ))}
    </div>
  );
}

function NewAction({ onDone }: { onDone: (r: any) => void }) {
  const { t, money, name, lang } = useI18n();
  const pos = useAsync(() => get<any[]>("/api/hr/positions"), []);
  const emps = useAsync(() => get<any[]>("/api/hr/employees"), []);
  const gr = useAsync(() => get<any[]>("/api/hr/grades"), []);
  const [kind, setKind] = useState<typeof KINDS[number]>("HIRE");
  const [f, setF] = useState<Record<string, string>>({ effectiveDate: new Date().toISOString().slice(0, 10) });
  const [error, setError] = useState<any>(null);
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  const vacant = (pos.data ?? []).filter(p => p.vacant);
  const posGrade = (id: string) => (gr.data ?? []).find(g => g.code === (pos.data ?? []).find(p => p.id === id)?.grade);
  const range = (g: any) => g ? t("hr.range", { min: money(g.min_gross), max: money(g.max_gross) }) : undefined;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    const body: any = { kind, effectiveDate: f.effectiveDate };
    if (kind === "HIRE") body.hire = { nationalId: f.nationalId, fullNameAr: f.fullNameAr, fullNameEn: f.fullNameEn, positionId: f.positionId, monthlyGross: Number(f.monthlyGross) };
    else { body.employeeNo = f.employeeNo; Object.assign(body, kind === "PROMOTION" ? { grade: f.grade, monthlyGross: Number(f.monthlyGross) } : kind === "TRANSFER" ? { positionId: f.positionId } : { reason: f.reason, exitKind: f.exitKind ?? "RETIREMENT" }); }
    try { const r = await post("/api/hr/actions", body); setF({ effectiveDate: f.effectiveDate }); onDone(r); pos.reload(); emps.reload(); } catch (err) { setError(err); }
  };
  return (
    <form className="panel form" onSubmit={submit} data-testid="new-hr-action">
      <div className="eyebrow">{t("hr.new_action")}</div>
      <div className="grid2">
        <Field label={t("hr.kind")}><select value={kind} onChange={e => { setKind(e.target.value as any); setError(null); }}>{KINDS.map(k => <option key={k} value={k}>{t(`hr.kind_${k}`)}</option>)}</select></Field>
        <Field label={t("hr.effective_date")}><input type="date" required value={f.effectiveDate} onChange={e => set("effectiveDate", e.target.value)} /></Field>
      </div>
      {kind === "HIRE" ? <div className="grid2">
        <Field label={t("hr.position")} hint={range(posGrade(f.positionId))}><select required value={f.positionId ?? ""} onChange={e => set("positionId", e.target.value)}><option value="" />{vacant.map(p => <option key={p.id} value={p.id}>{p.id} · {name(p, "title_")} · {p.grade}</option>)}</select></Field>
        <Field label={t("hr.national_id")} hint={t("hr.national_id_hint")}><input required dir="ltr" inputMode="numeric" maxLength={11} value={f.nationalId ?? ""} onChange={e => set("nationalId", e.target.value)} /></Field>
        <Field label={t("hr.name_ar")}><input required lang="ar" dir="rtl" value={f.fullNameAr ?? ""} onChange={e => set("fullNameAr", e.target.value)} /></Field>
        <Field label={t("hr.name_en")}><input required value={f.fullNameEn ?? ""} onChange={e => set("fullNameEn", e.target.value)} /></Field>
        <Field label={t("hr.gross")}><input required dir="ltr" inputMode="decimal" value={f.monthlyGross ?? ""} onChange={e => set("monthlyGross", e.target.value)} /></Field>
      </div> : <div className="grid2">
        <Field label={t("hr.employee")}><select required value={f.employeeNo ?? ""} onChange={e => set("employeeNo", e.target.value)}><option value="" />{(emps.data ?? []).map(x => <option key={x.employee_no} value={x.employee_no}>{x.employee_no} · {person(lang, x)} · {x.grade ?? ""}</option>)}</select></Field>
        {kind === "PROMOTION" && <>
          <Field label={t("hr.grade")} hint={range((gr.data ?? []).find(g => g.code === f.grade))}><select required value={f.grade ?? ""} onChange={e => set("grade", e.target.value)}><option value="" />{(gr.data ?? []).map(g => <option key={g.code} value={g.code}>{g.code} · {name(g)}</option>)}</select></Field>
          <Field label={t("hr.gross")}><input required dir="ltr" inputMode="decimal" value={f.monthlyGross ?? ""} onChange={e => set("monthlyGross", e.target.value)} /></Field>
        </>}
        {kind === "TRANSFER" && <Field label={t("hr.to_position")} hint={t("hr.transfer_hint")}><select required value={f.positionId ?? ""} onChange={e => set("positionId", e.target.value)}><option value="" />{vacant.map(p => <option key={p.id} value={p.id}>{p.id} · {name(p, "title_")} · {name({ name_en: p.ministry_en, name_ar: p.ministry_ar, name_fr: p.ministry_fr })}</option>)}</select></Field>}
        {kind === "EXIT" && <>
          <Field label={t("hr.exit_kind")}><select value={f.exitKind ?? "RETIREMENT"} onChange={e => set("exitKind", e.target.value)}>{["RETIREMENT", "RESIGNATION", "DEATH", "DISABILITY", "END_OF_CONTRACT", "DISMISSAL", "OTHER"].map(k => <option key={k} value={k}>{t(`hr.exit_${k}`)}</option>)}</select></Field>
          <Field label={t("hr.exit_reason")}><input required value={f.reason ?? ""} onChange={e => set("reason", e.target.value)} /></Field></>}
      </div>}
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("hr.submit")}</button></div>
    </form>
  );
}

function Establishment({ role }: { role: string }) {
  const { t, name, lang } = useI18n();
  const pos = useAsync(() => get<any[]>("/api/hr/positions"), []);
  const gr = useAsync(() => get<any[]>("/api/hr/grades"), []);
  const mins = useAsync(() => role === "HR_OFFICER" ? get<any[]>("/api/hr/positions").then(p => [...new Map(p.map(x => [x.ministry_id, { id: x.ministry_id, name_en: x.ministry_en, name_ar: x.ministry_ar, name_fr: x.ministry_fr }])).values()]) : Promise.resolve([]), [role]);
  const [f, setF] = useState({ ministryId: "", titleAr: "", titleEn: "", titleFr: "", grade: "" });
  const [error, setError] = useState<any>(null);
  const add = async (e: React.FormEvent) => { e.preventDefault(); setError(null); try { await post("/api/hr/positions", f); setF({ ...f, titleAr: "", titleEn: "", titleFr: "" }); pos.reload(); ceil.reload(); } catch (err) { setError(err); } };
  const ceil = useAsync(() => get<any[]>("/api/hr/ceilings"), []);
  const [why, setWhy] = useState("");
  const abolish = async (id: string) => { setError(null); try { await post(`/api/hr/positions/${id}/abolish`, { reason: why }); setWhy(""); pos.reload(); ceil.reload(); } catch (err) { setError(err); } };
  const mof = role === "HR_OFFICER" && (mins.data ?? []).length > 1;
  const rows = pos.data ?? [];
  const vac = rows.filter(p => p.vacant).length;
  return (
    <div className="stack">
      {!pos.data ? <Loading /> : <div className="note small">{t("hr.establishment_summary", { total: String(rows.length), filled: String(rows.length - vac), vacant: String(vac) })}</div>}
      {ceil.data && <div className="small" data-testid="ceilings">{ceil.data.map(c => t("hr.ceiling_line", { ministry: name(c), positions: String(c.positions), ceiling: c.ceiling ?? "—" })).join(" · ")}</div>}
      <ErrorNote error={error} />
      {role === "HR_OFFICER" && (
        <form className="panel form" onSubmit={add}>
          <div className="eyebrow">{t("hr.new_position")}</div>
          <div className="grid4">
            <Field label={t("bp.ministry")}><select required value={f.ministryId} onChange={e => setF({ ...f, ministryId: e.target.value })}><option value="" />{(mins.data ?? []).map(m => <option key={m.id} value={m.id}>{name(m)}</option>)}</select></Field>
            <Field label={t("hr.grade")}><select required value={f.grade} onChange={e => setF({ ...f, grade: e.target.value })}><option value="" />{(gr.data ?? []).map(g => <option key={g.code} value={g.code}>{g.code} · {name(g)}</option>)}</select></Field>
            <Field label={t("hr.title_ar")}><input required lang="ar" dir="rtl" value={f.titleAr} onChange={e => setF({ ...f, titleAr: e.target.value })} /></Field>
            <Field label={t("hr.title_en")}><input required value={f.titleEn} onChange={e => setF({ ...f, titleEn: e.target.value })} /></Field>
            <Field label={t("hr.title_fr")}><input required value={f.titleFr} onChange={e => setF({ ...f, titleFr: e.target.value })} /></Field>
          </div>
          <div className="ctrl"><button className="btn primary">{t("common.save")}</button></div>
        </form>
      )}
      {mof && <Field label={t("hr.abolish_reason")}><input value={why} onChange={e => setWhy(e.target.value)} /></Field>}
      <div className="tbl" tabIndex={0} role="region" aria-label={t("hr.tab_establishment")}><table data-testid="positions">
        <thead><tr><th>{t("hr.position")}</th><th>{t("hr.position_title")}</th><th>{t("bp.ministry")}</th><th>{t("hr.grade")}</th><th>{t("hr.holder")}</th>{mof && <th>{t("hr.abolish")}</th>}</tr></thead>
        <tbody>{rows.map(p => (
          <tr key={p.id}><td className="mono">{p.id}</td><td>{name(p, "title_")}</td><td>{name({ name_en: p.ministry_en, name_ar: p.ministry_ar, name_fr: p.ministry_fr })}</td><td>{p.grade}</td>
            <td>{p.unfunded ? <span className="chip bad">{t("hro.ps_UNFUNDED")}</span> : p.vacant ? <span className="chip warn">{t("hr.vacant")}</span> : <><span className="mono">{p.employee_no}</span> {person(lang, p)}</>}</td>
            {mof && <td>{!p.employee_no && <button className="btn small" onClick={() => abolish(p.id)}>{t("hr.abolish")}</button>}</td>}</tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Employees({ role }: { role: string }) {
  const { t, money, lang, name } = useI18n();
  const list = useAsync(() => get<any[]>("/api/hr/employees"), []);
  const [open, setOpen] = useState<string | null>(null);
  if (!list.data) return <Loading />;
  return (
    <div className="stack">
      {open && <StaffRecord no={open} role={role} onClose={() => setOpen(null)} />}
      <div className="tbl" tabIndex={0} role="region" aria-label={t("hr.tab_employees")}><table data-testid="employees">
        <thead><tr><th>{t("hr.employee")}</th><th>{t("hr.position")}</th><th>{t("hr.grade")}</th><th className="n">{t("hr.gross")}</th><th>{t("hr.moad")}</th></tr></thead>
        <tbody>{list.data.map(e => (
          <tr key={e.employee_no}><td><button className="link" onClick={() => setOpen(e.employee_no)}><span className="mono">{e.employee_no}</span> {person(lang, e)}</button></td>
            <td>{e.position_id ? `${e.position_id} · ${name(e, "title_")}` : "—"}</td><td>{e.grade ?? "—"}</td><td className="n">{money(e.monthly_gross)}</td>
            <td><span className={`chip ${e.moad_status === "ACTIVE" ? "ok" : "warn"}`}>{t(`hr.moad_${e.moad_status ?? "pending"}`)}</span></td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Leave({ role }: { role: string }) {
  const { t, lang } = useI18n();
  const list = useAsync(() => get<any[]>("/api/hr/leave"), []);
  const emps = useAsync(() => role === "HR_OFFICER" ? get<any[]>("/api/hr/employees") : Promise.resolve([]), [role]);
  const kinds = useLeaveKinds();
  const [f, setF] = useState<Record<string, any>>({ employeeNo: "", kind: "ANNUAL", from: "", to: "", note: "" });
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const r = await post<any>("/api/hr/leave", { ...f, hours: f.hours ? Number(f.hours) : undefined });
      setMsg(t(r.status === "APPROVED" ? "lv.filed_approved" : "lv.filed", { ref: r.ref, days: String(r.days), chain: r.chain.map((s: string) => t(`lv.st_${s}`)).join(" → ") })); list.reload();
    } catch (err) { setError(err); }
  };
  return (
    <div className="stack">
      <LeaveMonitor />
      {role === "HR_OFFICER" && (
        <form className="panel form" onSubmit={submit} data-testid="new-leave">
          <div className="eyebrow">{t("hr.new_leave")}</div>
          <div className="grid4">
            <Field label={t("hr.employee")}><select required value={f.employeeNo} onChange={e => setF({ ...f, employeeNo: e.target.value })}><option value="" />{(emps.data ?? []).map(x => <option key={x.employee_no} value={x.employee_no}>{x.employee_no} · {person(lang, x)}</option>)}</select></Field>
          </div>
          <LeaveFields f={f} set={setF} kinds={kinds.data} />
          <Field label={t("gl.memo")}><input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
          <ErrorNote error={error} />
          <div className="ctrl"><button className="btn primary">{t("hr.submit")}</button></div>
        </form>
      )}
      {msg && <div className="note ok" role="status">{msg}</div>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : list.data.map(l => (
        <article key={l.id} className="panel stack" data-testid={`lv-${l.ref}`}>
          <div className="row-between">
            <div><b className="mono">{l.ref}</b> · <span className="mono">{l.employee_no}</span> {person(lang, l)} · <b>{t(`hr.leave_${l.kind}`)}</b> · {l.from_date}{l.to_date !== l.from_date && <> → {l.to_date}</>} · {l.hours && !l.days ? t("lv.hours_n", { n: String(l.hours) }) : t("hr.days_n", { n: String(l.days) })}</div>
            <span className={`chip ${tone(l.status)}`}>{t(`hr.status_${l.status}`)}</span>
          </div>
          {l.note && <div className="small">{l.note}</div>}
          {l.filed_via && l.filed_via !== "HR" && <div className="small muted" data-testid="leave-via">{t(`pt.via_${l.filed_via}`)}{l.manager_status && <> · <span className={`chip ${l.manager_status === "ENDORSED" ? "ok" : l.manager_status === "REFUSED" ? "bad" : "warn"}`}>{t(`pt.ms_${l.manager_status}`)}</span></>}{l.manager_note && <> · {l.manager_note}</>}</div>}
          {l.converted_from && <div className="small muted">{t("lv.converted", { what: l.converted_from })}</div>}
          {l.document && <div className="small">{t(`lv.doc_${l.document.type}`)}: <span className="mono">{l.document.number}</span> ({l.document.issuedOn}){l.details?.relation && <> · {t(`lv.rel_${l.details.relation}`)}</>}{l.details?.variant && <> · {t(`lv.var_${l.details.variant}`)}</>}</div>}
          <LeaveChain steps={l.steps} current={l.current_step} />
          {l.actions.length > 0 && <LeaveDecide id={l.id} actions={l.actions} acting={l.acting} onDone={e => { setError(e ?? null); if (!e) list.reload(); }} />}
        </article>
      ))}
    </div>
  );
}
