/*
 * GRP 8 – HR, stage 1 screens: the organisation of the State, jobs and skills, the full staff
 * record (personal data with history, managers, skills, experience, documents), workforce
 * dashboard and forecast, and the employee and position listings.
 */
import React, { useState } from "react";
import { get, post, session } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";
import { PrintButton } from "../components/PrintButton";

const person = (lang: string, e: any) => (lang === "ar" ? e.full_name_ar : e.full_name_en) || e.full_name_ar || e.full_name_en || "";
function useAct(after: () => void) {
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok?: string) => { setError(null); setMsg(null); try { const r = await fn(); if (ok) setMsg(ok); after(); return r; } catch (e) { setError(e); } };
  return { act, notes: <><ErrorNote error={error} />{msg && <div className="note ok" role="status">{msg}</div>}</> };
}
function Table({ rows, cols, testid, label }: { rows: any[]; cols: [string, string][]; testid?: string; label: string }) {
  const { t } = useI18n();
  if (!rows.length) return <p className="muted small">{t("common.none")}</p>;
  return <div className="tbl" tabIndex={0} role="region" aria-label={label}><table data-testid={testid}>
    <thead><tr>{cols.map(([k, h]) => <th key={k} className="small">{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{cols.map(([k]) => <td key={k} className={typeof r[k] === "number" ? "n small" : "small"}>{r[k] === null || r[k] === undefined ? "—" : typeof r[k] === "boolean" ? (r[k] ? "✓" : "—") : String(r[k])}</td>)}</tr>)}</tbody>
  </table></div>;
}

/* ---------------- organisation ---------------- */

const LEVELS = ["INSTITUTION", "AUTHORITY", "MINISTRY", "DIRECTORATE", "DEPARTMENT", "SECTION", "UNIT"];
export function Organisation({ role, orgId }: { role: string; orgId?: string }) {
  const { t, name } = useI18n();
  const units = useAsync(() => get<any[]>("/api/hr/units"), []);
  const { act, notes } = useAct(() => units.reload());
  const [f, setF] = useState<Record<string, any>>({ level: "DEPARTMENT" });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.type === "checkbox" ? e.target.checked : e.target.value });
  const mof = role === "HR_OFFICER" && orgId === "MOF";
  const all = units.data ?? [];
  const depth = (u: any): number => { let d = 0, p = u; while (p?.parent_id && d < 8) { p = all.find(x => x.id === p.parent_id); d++; } return d; };
  const ordered: any[] = [];
  const walk = (parent: string | null) => all.filter(u => (u.parent_id ?? null) === parent).forEach(u => { ordered.push(u); walk(u.id); });
  walk(null);
  return (
    <div className="stack">
      <p className="small muted">{t("hro.org_help")}</p>
      {notes}
      {!units.data ? <Loading /> : <div className="tbl" tabIndex={0} role="region" aria-label={t("hro.units")}><table data-testid="hr-units">
        <thead><tr><th>{t("hro.unit")}</th><th>{t("hro.level")}</th><th>{t("hro.location")}</th><th className="n">{t("hro.positions")}</th><th className="n">{t("hro.staff")}</th><th>{t("hro.hr_entity")}</th></tr></thead>
        <tbody>{ordered.map(u => <tr key={u.id}><td style={{ paddingInlineStart: 8 + depth(u) * 18 }}><span className="mono small">{u.id}</span> · {name(u)}</td><td className="small">{t(`hro.lv_${u.level}`)}</td>
          <td className="small">{u.governorate ?? "—"}{u.location ? ` · ${u.location}` : ""}</td><td className="n">{u.positions}</td><td className="n">{u.staff}</td><td>{u.hr_entity ? "✓" : ""}</td></tr>)}</tbody>
      </table></div>}
      {mof && <div className="panel form" data-testid="new-unit">
        <div className="eyebrow">{t("hro.new_unit")}</div>
        <div className="grid4">
          <Field label={t("hro.unit_id")}><input dir="ltr" value={f.id ?? ""} onChange={e => setF({ ...f, id: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("hro.parent")}><select value={f.parentId ?? ""} onChange={set("parentId")}><option value="">—</option>{all.map(u => <option key={u.id} value={u.id}>{u.id} · {name(u)}</option>)}</select></Field>
          <Field label={t("hro.level")}><select value={f.level} onChange={set("level")}>{LEVELS.map(l => <option key={l} value={l}>{t(`hro.lv_${l}`)}</option>)}</select></Field>
          <Field label={t("hro.governorate")}><input dir="ltr" maxLength={3} value={f.governorate ?? ""} onChange={e => setF({ ...f, governorate: e.target.value.toUpperCase() || undefined })} /></Field>
          <Field label={t("hro.name_ar")}><input lang="ar" dir="rtl" value={f.nameAr ?? ""} onChange={set("nameAr")} /></Field>
          <Field label={t("hro.name_en")}><input value={f.nameEn ?? ""} onChange={set("nameEn")} /></Field>
          <Field label={t("hro.name_fr")}><input value={f.nameFr ?? ""} onChange={set("nameFr")} /></Field>
          <Field label={t("hro.location")}><input value={f.location ?? ""} onChange={set("location")} /></Field>
        </div>
        <label className="small"><input type="checkbox" checked={!!f.hrEntity} onChange={set("hrEntity")} /> {t("hro.hr_entity")}</label>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/hr/units", f), t("hro.saved"))}>{t("common.save")}</button></div>
      </div>}
    </div>
  );
}

/* ---------------- jobs and skills ---------------- */

export function Jobs({ role, orgId }: { role: string; orgId?: string }) {
  const { t, name } = useI18n();
  const jobs = useAsync(() => get<any[]>("/api/hr/jobs"), []);
  const skills = useAsync(() => get<any[]>("/api/hr/skills"), []);
  const fams = useAsync(() => get<any[]>("/api/hr/job-families"), []);
  const [sel, setSel] = useState<string | null>(null);
  const job = useAsync(() => sel ? get<any>(`/api/hr/jobs/${sel}`) : Promise.resolve(null), [sel]);
  const { act, notes } = useAct(() => { jobs.reload(); skills.reload(); job.reload(); });
  const mof = role === "HR_OFFICER" && orgId === "MOF";
  const [f, setF] = useState<Record<string, any>>({ category: "B", skills: [] });
  const [sk, setSk] = useState<Record<string, any>>({ category: "TECHNICAL" });
  const [search, setSearch] = useState({ skills: "", level: "2" });
  const [found, setFound] = useState<any[] | null>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="stack">
      <p className="small muted">{t("hro.jobs_help")}</p>
      {notes}
      <div className="tbl" tabIndex={0} role="region" aria-label={t("hro.jobs")}><table data-testid="hr-jobs">
        <thead><tr><th>{t("hro.job")}</th><th>{t("hro.family")}</th><th>{t("hro.category")}</th><th>{t("hro.grades")}</th><th className="n">{t("hro.positions")}</th><th className="n">{t("hro.occupied")}</th></tr></thead>
        <tbody>{(jobs.data ?? []).map(j => <tr key={j.code} className={`clickable ${sel === j.code ? "selected" : ""}`} tabIndex={0} onClick={() => setSel(j.code)} onKeyDown={e => e.key === "Enter" && setSel(j.code)}>
          <td><span className="mono small">{j.code}</span> · {name(j, "title_")}{j.key_job && <span className="chip warn">{t("hro.key_job")}</span>}</td>
          <td className="small">{name({ name_en: j.family_en, name_ar: j.family_ar, name_fr: j.family_fr })}</td><td>{j.category}</td><td className="small">{j.grade_min ?? "—"}–{j.grade_max ?? "—"}</td><td className="n">{j.positions}</td><td className="n">{j.occupied}</td></tr>)}</tbody>
      </table></div>
      {job.data && <div className="panel stack" data-testid="job-sheet">
        <b><span className="mono">{job.data.job.code}</span> · {name(job.data.job, "title_")}</b>
        <dl className="facts">
          <dt>{t("hro.mission")}</dt><dd>{job.data.job.mission}</dd>
          <dt>{t("hro.activities")}</dt><dd>{job.data.job.activities}</dd>
          <dt>{t("hro.qualifications")}</dt><dd>{job.data.job.qualifications ?? "—"}</dd>
          <dt>{t("hro.conditions")}</dt><dd>{job.data.job.conditions ?? "—"}</dd>
        </dl>
        <Table label={t("hro.required_skills")} rows={job.data.skills.map((s: any) => ({ skill: `${s.code} · ${name(s)}`, level: s.level, holders: s.holders }))}
          cols={[["skill", t("hro.skill")], ["level", t("hro.level_required")], ["holders", t("hro.holders")]]} />
        <Table label={t("hro.bridges")} rows={job.data.bridges.map((b: any) => ({ from: name({ name_en: b.from_en, name_ar: b.from_ar, name_fr: b.from_fr }), to: name({ name_en: b.to_en, name_ar: b.to_ar, name_fr: b.to_fr }), condition: b.condition }))}
          cols={[["from", t("hro.from_job")], ["to", t("hro.to_job")], ["condition", t("hro.condition")]]} />
      </div>}
      {mof && <div className="panel form" data-testid="new-job">
        <div className="eyebrow">{t("hro.new_job")}</div>
        <div className="grid4">
          <Field label={t("hro.job_code")}><input dir="ltr" value={f.code ?? ""} onChange={e => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("hro.family")}><select value={f.family ?? ""} onChange={set("family")}><option value="">—</option>{(fams.data ?? []).map(x => <option key={x.code} value={x.code}>{name(x)}</option>)}</select></Field>
          <Field label={t("hro.category")}><select value={f.category} onChange={set("category")}>{["A", "B", "C", "D", "E"].map(x => <option key={x}>{x}</option>)}</select></Field>
          <Field label={t("hro.title_ar")}><input lang="ar" dir="rtl" value={f.titleAr ?? ""} onChange={set("titleAr")} /></Field>
          <Field label={t("hro.title_en")}><input value={f.titleEn ?? ""} onChange={set("titleEn")} /></Field>
          <Field label={t("hro.title_fr")}><input value={f.titleFr ?? ""} onChange={set("titleFr")} /></Field>
        </div>
        <Field label={t("hro.mission")}><textarea rows={2} value={f.mission ?? ""} onChange={set("mission")} /></Field>
        <Field label={t("hro.activities")}><textarea rows={2} value={f.activities ?? ""} onChange={set("activities")} /></Field>
        <Field label={t("hro.qualifications")}><input value={f.qualifications ?? ""} onChange={set("qualifications")} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/hr/jobs", f), t("hro.saved"))}>{t("common.save")}</button></div>
      </div>}
      <div className="eyebrow">{t("hro.skills_repo")}</div>
      <Table label={t("hro.skills_repo")} testid="hr-skills" rows={(skills.data ?? []).map(s => ({ code: s.code, name: name(s), category: t(`hro.sc_${s.category}`), jobs: s.jobs, holders: s.holders }))}
        cols={[["code", t("hro.code")], ["name", t("hro.skill")], ["category", t("hro.category")], ["jobs", t("hro.jobs")], ["holders", t("hro.holders")]]} />
      {mof && <div className="ctrl">
        <input dir="ltr" aria-label={t("hro.code")} placeholder={t("hro.code")} value={sk.code ?? ""} onChange={e => setSk({ ...sk, code: e.target.value.toUpperCase() })} />
        <select aria-label={t("hro.category")} value={sk.category} onChange={e => setSk({ ...sk, category: e.target.value })}>{["TECHNICAL", "MANAGERIAL", "BEHAVIOURAL", "LANGUAGE", "DIGITAL"].map(c => <option key={c} value={c}>{t(`hro.sc_${c}`)}</option>)}</select>
        {(["nameAr", "nameEn", "nameFr"] as const).map(k => <input key={k} aria-label={t(`hro.${k === "nameAr" ? "name_ar" : k === "nameEn" ? "name_en" : "name_fr"}`)} placeholder={t(`hro.${k === "nameAr" ? "name_ar" : k === "nameEn" ? "name_en" : "name_fr"}`)} value={sk[k] ?? ""} onChange={e => setSk({ ...sk, [k]: e.target.value })} />)}
        <button className="btn" onClick={() => act(() => post("/api/hr/skills", sk), t("hro.saved"))}>{t("common.save")}</button>
      </div>}
      <div className="eyebrow">{t("hro.search_skills")}</div>
      <div className="ctrl">
        <input dir="ltr" aria-label={t("hro.skills_codes")} placeholder="ICU,CLIN-CARE" value={search.skills} onChange={e => setSearch({ ...search, skills: e.target.value.toUpperCase() })} />
        <select aria-label={t("hro.min_level")} value={search.level} onChange={e => setSearch({ ...search, level: e.target.value })}>{["1", "2", "3", "4"].map(l => <option key={l} value={l}>{t("hro.level_n", { n: Number(l) })}</option>)}</select>
        <button className="btn" onClick={() => act(() => get<any[]>(`/api/hr/skills/search?skills=${encodeURIComponent(search.skills)}&level=${search.level}`).then(setFound))}>{t("hro.search")}</button>
      </div>
      {found && <Table label={t("hro.search_skills")} testid="skill-search" rows={found.map((e: any) => ({ no: e.employee_no, name: e.full_name_ar, ministry: e.ministry_id, job: e.job_code, skills: e.skills.map((s: any) => `${s.skill} ${s.level}`).join(", ") }))}
        cols={[["no", t("hro.employee_no")], ["name", t("hro.name")], ["ministry", t("hro.ministry")], ["job", t("hro.job")], ["skills", t("hro.skills")]]} />}
    </div>
  );
}

/* ---------------- the staff record ---------------- */

const EDIT_FIELDS: [string, string][] = [["phone", "text"], ["email", "text"], ["address", "text"], ["governorate", "text"], ["maritalStatus", "select:SINGLE,MARRIED,DIVORCED,WIDOWED"],
  ["children", "number"], ["education", "select:PRIMARY,SECONDARY,VOCATIONAL,BACHELOR,MASTER,DOCTORATE"], ["qualification", "text"], ["university", "text"], ["graduationYear", "number"], ["gradeAverage", "number"],
  ["disability", "text"], ["housing", "text"], ["mobileWallet", "text"], ["lineManager", "text"], ["operationalManager", "text"]];
/** Sovereign (G3) fields: changed only by request, on central administration's approval (RFP 3.10.2). */
const G3_FIELDS: [string, string][] = [["fullNameAr", "text"], ["fullNameEn", "text"], ["birthDate", "date"], ["birthPlace", "text"], ["nationality", "text"], ["gender", "select:F,M"],
  ["nationalId", "text"], ["civilServiceNo", "text"], ["taxpayerNo", "text"], ["employmentType", "select:TENURED,NON_TENURED,CONTRACT,INTERN"], ["contractEnd", "date"], ["hireDate", "date"], ["tenuredOn", "date"]];
const LTR = ["phone", "email", "taxpayerNo", "lineManager", "operationalManager", "governorate", "nationalId", "civilServiceNo", "mobileWallet", "fullNameEn"];
function FieldInput({ k, kind, value, onChange, disabled }: { k: string; kind: string; value: any; onChange: (v: string) => void; disabled?: boolean }) {
  return kind.startsWith("select:")
    ? <select value={value ?? ""} disabled={disabled} onChange={ev => onChange(ev.target.value)}><option value="">—</option>{kind.slice(7).split(",").map(o => <option key={o} value={o}>{o}</option>)}</select>
    : <input type={kind} disabled={disabled} dir={LTR.includes(k) ? "ltr" : undefined} value={value ?? ""} onChange={ev => onChange(ev.target.value)} />;
}
export function StaffRecord({ no, role, onClose }: { no: string; role: string; onClose: () => void }) {
  const { t, money, name, day, lang, date } = useI18n();
  const r = useAsync(() => get<any>(`/api/hr/employees/${no}/record`), [no]);
  const bal = useAsync(() => get<any>(`/api/hr/employees/${no}`).then(x => x.leave), [no]);
  const skills = useAsync(() => get<any[]>("/api/hr/skills"), []);
  const { act, notes } = useAct(() => r.reload());
  const [ch, setCh] = useState<Record<string, any>>({});
  const [reason, setReason] = useState("");
  const [g3, setG3] = useState<Record<string, any>>({});
  const [g3Reason, setG3Reason] = useState("");
  const [sk, setSk] = useState({ skill: "", level: "2", source: "ASSESSMENT" });
  const [ex, setEx] = useState<Record<string, any>>({ kind: "INTERNAL_PROJECT" });
  const [doc, setDoc] = useState<Record<string, any>>({ kind: "DEGREE" });
  const [viewer, setViewer] = useState<any>(null);
  const hr = role === "HR_OFFICER";
  if (!r.data) return <><ErrorNote error={r.error} /><Loading /></>;
  const e = r.data.employee;
  const files = async (list: FileList | null) => {
    if (!list) return;
    const pages: string[] = [];
    for (const f of Array.from(list)) pages.push(await new Promise<string>(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.readAsDataURL(f); }));
    setDoc({ ...doc, pages });
  };
  const print = async (id: number) => {
    const res = await fetch(`/api/hr/documents/${id}/print`, { headers: { authorization: `Bearer ${session.token}` } });
    if (!res.ok) return;
    window.open(URL.createObjectURL(await res.blob()), "_blank");
    r.reload();
  };
  return (
    <div className="panel stack" data-testid="staff-record">
      <div className="row-between"><b><span className="mono">{e.employee_no}</span> · {person(lang, e)}</b>
        <div className="ctrl"><PrintButton form="hr-attestation" id={e.employee_no} label={t("hrc.attestation")} path={`/api/hr/print/attestation?employee=${e.employee_no}`} compact />
          <button className="btn" onClick={onClose}>{t("common.close")}</button></div></div>
      {notes}
      <dl className="facts">
        <dt>{t("hro.position")}</dt><dd>{e.position_id ?? "—"} · {name(e, "title_")} {e.job_code && <span className="mono small">({e.job_code})</span>} · {name({ name_en: e.unit_en, name_ar: e.unit_ar, name_fr: e.unit_fr })}</dd>
        <dt>{t("hro.grade_salary")}</dt><dd>{e.grade ?? "—"} · {money(e.monthly_gross)}</dd>
        <dt>{t("hro.status")}</dt><dd>{name({ name_en: e.status_en, name_ar: e.status_ar, name_fr: e.status_fr }) || e.status_code} · {t(`hro.et_${e.employment_type}`)}{e.contract_end && <> · {t("hro.contract_until", { date: day(e.contract_end) })}</>}</dd>
        <dt>{t("hro.identity")}</dt><dd>{e.national_id} · {e.civil_service_no ?? "—"} · {e.taxpayer_no ?? "—"}</dd>
        <dt>{t("hro.birth")}</dt><dd>{e.birth_date ? day(e.birth_date) : "—"}{e.age != null && <> · {t("hro.age_n", { n: e.age })}</>}{e.retires_on && <> · {t("hro.retires_on", { date: day(e.retires_on) })}</>}</dd>
        <dt>{t("hro.personal")}</dt><dd>{e.gender ? t(`hro.g_${e.gender}`) : "—"} · {e.marital_status ? t(`hro.ms_${e.marital_status}`) : "—"} · {t("hro.children_n", { n: e.children ?? 0 })}</dd>
        <dt>{t("hro.education")}</dt><dd>{e.education ? t(`hro.ed_${e.education}`) : "—"}{e.qualification ? ` · ${e.qualification}` : ""}</dd>
        <dt>{t("hro.contact")}</dt><dd>{e.address ?? "—"} · <span dir="ltr">{e.phone ?? "—"}</span> · {e.email ?? "—"}</dd>
        <dt>{t("hro.managers")}</dt><dd>{t("hro.line_manager")}: {e.line_manager ? `${e.line_manager} ${lang === "ar" ? e.line_manager_ar : e.line_manager_en ?? ""}` : "—"} · {t("hro.operational_manager")}: {e.operational_manager ?? "—"}</dd>
        <dt>{t("hro.hired")}</dt><dd>{e.hire_date ? day(e.hire_date) : "—"}{e.position_since && <> · {t("hro.in_position_since", { date: day(e.position_since) })}</>}</dd>
      </dl>
      {r.data.team.length > 0 && <div className="small">{t("hro.team")}: {r.data.team.map((x: any) => `${x.employee_no} ${person(lang, x)}`).join(" · ")}</div>}
      {bal.data && <Table label={t("hro.leave")} rows={bal.data.map((b: any) => ({ kind: t(`hr.leave_${b.kind}`), entitled: b.entitled, used: b.used, remaining: b.remaining }))}
        cols={[["kind", t("hr.leave_kind")], ["entitled", t("hr.entitled")], ["used", t("hr.used")], ["remaining", t("hr.remaining")]]} />}
      {hr && <details data-testid="edit-record"><summary>{t("hro.update_record")}</summary><div className="form stack">
        <p className="small muted" data-testid="my-party">{t("dg.your_party", { party: r.data.party ?? "—", groups: (r.data.amend ?? []).join(", ") || "—" })}</p>
        <div className="grid4">{EDIT_FIELDS.map(([k, kind]) => { const g = r.data.groups?.[k] ?? "G2"; const may = (r.data.amend ?? []).includes(g);
          return <Field key={k} label={`${t(`hro.f_${k}`)} · ${g}`}><FieldInput k={k} kind={kind} value={ch[k]} disabled={!may} onChange={v => setCh({ ...ch, [k]: v })} /></Field>; })}</div>
        <Field label={t("hro.reason")}><input value={reason} onChange={ev => setReason(ev.target.value)} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post(`/api/hr/employees/${no}/record`, { changes: Object.fromEntries(Object.entries(ch).filter(([, v]) => v !== "")), reason }).then(() => { setCh({}); setReason(""); }), t("hro.saved"))}>{t("common.save")}</button></div>
      </div></details>}
      {hr && (r.data.request ?? []).includes("G3") && <details data-testid="g3-request"><summary>{t("dg.request_g3")}</summary><div className="form stack">
        <p className="small muted">{t("dg.request_g3_help")}</p>
        <div className="grid4">{G3_FIELDS.map(([k, kind]) => <Field key={k} label={`${t(`hro.f_${k}`)} · G3`}><FieldInput k={k} kind={kind} value={g3[k]} onChange={v => setG3({ ...g3, [k]: v })} /></Field>)}</div>
        <Field label={t("hro.reason")}><input value={g3Reason} onChange={ev => setG3Reason(ev.target.value)} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post(`/api/hr/employees/${no}/record-requests`, { changes: Object.fromEntries(Object.entries(g3).filter(([, v]) => v !== "")), reason: g3Reason }).then(() => { setG3({}); setG3Reason(""); }), t("dg.request_sent"))}>{t("dg.send_request")}</button></div>
      </div></details>}
      {(r.data.requests ?? []).length > 0 && <Table label={t("dg.requests")} testid="record-requests" rows={r.data.requests.map((q: any) => ({ ref: q.ref, changes: Object.entries(q.changes).map(([k, v]) => `${t(`hro.f_${k}`)}: ${v}`).join(" · "), status: t(`dg.st_${q.status}`), by: q.requested_by, decided: q.decided_by ?? "—", note: q.decision_note ?? "" }))}
        cols={[["ref", t("hro.ref")], ["changes", t("dg.changes")], ["status", t("hro.status")], ["by", t("dg.requested_by")], ["decided", t("dg.decided_by")], ["note", t("dg.note")]]} />}
      <details><summary>{t("hro.history")} ({r.data.changes.length})</summary>
        <Table label={t("hro.history")} rows={r.data.changes.map((c: any) => ({ when: date(c.changed_at), field: c.field, old: c.old_value, now: c.new_value, reason: c.reason, by: c.changed_by }))}
          cols={[["when", t("hro.when")], ["field", t("hro.field")], ["old", t("hro.old")], ["now", t("hro.new")], ["reason", t("hro.reason")], ["by", t("hro.by")]]} /></details>
      <div className="eyebrow">{t("hro.skills")}</div>
      <Table label={t("hro.skills")} testid="record-skills" rows={r.data.skills.map((s: any) => ({ skill: `${s.skill} · ${name(s)}`, level: s.level, source: t(`hro.ss_${s.source}`), on: s.assessed_on }))}
        cols={[["skill", t("hro.skill")], ["level", t("hro.level")], ["source", t("hro.source")], ["on", t("hro.assessed_on")]]} />
      {hr && <div className="ctrl">
        <select aria-label={t("hro.skill")} value={sk.skill} onChange={ev => setSk({ ...sk, skill: ev.target.value })}><option value="">{t("hro.skill")}</option>{(skills.data ?? []).map(s => <option key={s.code} value={s.code}>{s.code} · {name(s)}</option>)}</select>
        <select aria-label={t("hro.level")} value={sk.level} onChange={ev => setSk({ ...sk, level: ev.target.value })}>{["0", "1", "2", "3", "4"].map(l => <option key={l} value={l}>{l === "0" ? t("hro.remove") : t("hro.level_n", { n: Number(l) })}</option>)}</select>
        <select aria-label={t("hro.source")} value={sk.source} onChange={ev => setSk({ ...sk, source: ev.target.value })}>{["ASSESSMENT", "DECLARED", "TRAINING", "APPRAISAL"].map(s => <option key={s} value={s}>{t(`hro.ss_${s}`)}</option>)}</select>
        <button className="btn" onClick={() => act(() => post(`/api/hr/employees/${no}/skills`, { ...sk, level: Number(sk.level) }), t("hro.saved"))}>{t("common.save")}</button>
      </div>}
      <div className="eyebrow">{t("hro.experience")}</div>
      <Table label={t("hro.experience")} rows={r.data.experiences.map((x: any) => ({ kind: t(`hro.xk_${x.kind}`), title: x.title, org: x.organisation, from: x.date_from, to: x.date_to, skills: (x.skills ?? []).join(", ") }))}
        cols={[["kind", t("hro.kind")], ["title", t("hro.title")], ["org", t("hro.organisation")], ["from", t("hro.from")], ["to", t("hro.to")], ["skills", t("hro.skills")]]} />
      {hr && <div className="ctrl">
        <select aria-label={t("hro.kind")} value={ex.kind} onChange={ev => setEx({ ...ex, kind: ev.target.value })}>{["INTERNAL_PROJECT", "EXTERNAL_PROJECT", "PREVIOUS_EMPLOYMENT", "MISSION", "OTHER"].map(k => <option key={k} value={k}>{t(`hro.xk_${k}`)}</option>)}</select>
        <input aria-label={t("hro.title")} placeholder={t("hro.title")} value={ex.title ?? ""} onChange={ev => setEx({ ...ex, title: ev.target.value })} />
        <input aria-label={t("hro.organisation")} placeholder={t("hro.organisation")} value={ex.organisation ?? ""} onChange={ev => setEx({ ...ex, organisation: ev.target.value })} />
        <input type="date" aria-label={t("hro.from")} value={ex.dateFrom ?? ""} onChange={ev => setEx({ ...ex, dateFrom: ev.target.value })} />
        <input type="date" aria-label={t("hro.to")} value={ex.dateTo ?? ""} onChange={ev => setEx({ ...ex, dateTo: ev.target.value || undefined })} />
        <button className="btn" onClick={() => act(() => post(`/api/hr/employees/${no}/experiences`, ex), t("hro.saved"))}>{t("common.save")}</button>
      </div>}
      <div className="eyebrow">{t("hro.documents")}</div>
      <p className="small muted">{t("hro.documents_help")}</p>
      {r.data.documents.length === 0 ? <p className="muted small">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("hro.documents")}><table data-testid="record-documents">
        <thead><tr><th>{t("hro.ref")}</th><th>{t("hro.kind")}</th><th>{t("hro.title")}</th><th>{t("hro.stored")}</th><th className="n">{t("hro.accesses")}</th><th></th></tr></thead>
        <tbody>{r.data.documents.map((d: any) => <tr key={d.id}><td className="mono small">{d.ref}</td><td className="small">{t(`hro.dk_${d.kind}`)}</td><td>{d.title}</td>
          <td className="small">{d.storage === "EDM" ? <span dir="ltr" className="mono">{d.edm_address}</span> : t("hro.pages_n", { n: d.pages })}</td><td className="n">{d.accesses}</td>
          <td>{d.storage === "DATABASE" && <div className="ctrl"><button className="btn" onClick={() => act(() => get<any>(`/api/hr/documents/${d.id}`).then(setViewer))}>{t("hro.view")}</button><button className="btn" onClick={() => print(d.id)}>{t("hro.print")}</button></div>}</td></tr>)}</tbody>
      </table></div>}
      {viewer && <div className="panel stack" data-testid="doc-viewer">
        <div className="row-between"><b className="mono">{viewer.document.ref}</b><button className="btn" onClick={() => setViewer(null)}>{t("common.close")}</button></div>
        <div className="small">{t("hro.viewed_by", { name: viewer.viewer.name, at: date(viewer.viewer.at) })}</div>
        {viewer.pages.map((src: string, i: number) => <div key={i} style={{ position: "relative" }}>
          <img src={src} alt={t("hro.page_n", { n: i + 1 })} style={{ maxWidth: "100%" }} />
          <div aria-hidden="true" style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", transform: "rotate(-30deg)", opacity: 0.18, fontSize: 28, fontWeight: 700, pointerEvents: "none" }}>{viewer.viewer.username} · {viewer.viewer.at.slice(0, 16)}</div>
        </div>)}
        <Table label={t("hro.access_log")} rows={viewer.access.map((a: any) => ({ action: t(`hro.da_${a.action}`), who: `${a.full_name ?? ""} (${a.username})`, at: date(a.at) }))} cols={[["action", t("hro.action")], ["who", t("hro.by")], ["at", t("hro.when")]]} />
      </div>}
      {hr && <div className="ctrl" data-testid="add-document">
        <select aria-label={t("hro.kind")} value={doc.kind} onChange={ev => setDoc({ ...doc, kind: ev.target.value })}>{["CIVIL_SERVICE_ID", "EMPLOYMENT_LETTER", "PROMOTION_LETTER", "BIRTH_CERTIFICATE", "DEGREE", "PROFESSIONAL_QUALIFICATION", "NATIONAL_ID", "OTHER"].map(k => <option key={k} value={k}>{t(`hro.dk_${k}`)}</option>)}</select>
        <input aria-label={t("hro.title")} placeholder={t("hro.title")} value={doc.title ?? ""} onChange={ev => setDoc({ ...doc, title: ev.target.value })} />
        <input type="file" accept="image/jpeg" multiple aria-label={t("hro.scanned_pages")} onChange={ev => files(ev.target.files)} />
        <input dir="ltr" aria-label={t("hro.edm_address")} placeholder="edm://…" value={doc.edmAddress ?? ""} onChange={ev => setDoc({ ...doc, edmAddress: ev.target.value || undefined })} />
        <button className="btn" onClick={() => act(() => post(`/api/hr/employees/${no}/documents`, doc).then(() => setDoc({ kind: "DEGREE" })), t("hro.saved"))}>{t("hro.add_document")}</button>
      </div>}
      <div className="eyebrow">{t("hro.positions_held")}</div>
      <Table label={t("hro.positions_held")} rows={r.data.positions} cols={[["position_id", t("hro.position")], ["start_date", t("hro.from")], ["end_date", t("hro.to")], ["action_ref", t("hro.ref")]]} />
    </div>
  );
}

/* ---------------- workforce ---------------- */

export function Workforce() {
  const { t, num, money } = useI18n();
  const w = useAsync(() => get<any>("/api/hr/workforce"), []);
  const [years, setYears] = useState("5");
  const f = useAsync(() => get<any>(`/api/hr/workforce/forecast?years=${years}`), [years]);
  if (!w.data) return <><ErrorNote error={w.error} /><Loading /></>;
  const x = w.data;
  const lab = (prefix: string, k: string) => k === "—" ? "—" : t(`${prefix}${k}`);
  const block = (title: string, rows: any[], prefix?: string) => <Table label={title} rows={rows.map(r => ({ k: prefix ? lab(prefix, r.k) : r.k, n: r.n, gross: r.gross == null ? null : money(r.gross) }))} cols={[["k", title], ["n", t("hro.staff")], ["gross", t("hro.monthly_gross")]]} />;
  return (
    <div className="stack" data-testid="workforce">
      <div className="kpis">
        <div className="kpi"><span>{t("hro.staff")}</span><b>{num(x.total)}</b></div>
        <div className="kpi"><span>{t("hro.average_age")}</span><b>{x.averageAge ?? "—"}</b></div>
        <div className="kpi"><span>{t("hro.retiring_10y")}</span><b>{num(x.retirements.reduce((s: number, r: any) => s + r.n, 0))}</b><small>{t("hro.at_age", { n: x.retirementAge })}</small></div>
      </div>
      <div className="grid2">
        {block(t("hro.by_category"), x.byCategory)}
        {block(t("hro.by_employment"), x.byEmployment, "hro.et_")}
        {block(t("hro.by_age"), x.byAge)}
        {block(t("hro.by_gender"), x.byGender, "hro.g_")}
        {block(t("hro.by_education"), x.byEducation, "hro.ed_")}
        {block(t("hro.by_ministry"), x.byMinistry)}
      </div>
      <Table label={t("hro.retirements")} rows={x.retirements} cols={[["year", t("hro.year")], ["n", t("hro.retiring")]]} />
      <Table label={t("hro.positions")} rows={x.positions} cols={[["k", t("hro.ministry")], ["total", t("hro.positions")], ["occupied", t("hro.occupied")], ["vacant", t("hro.vacant")], ["unfunded", t("hro.unfunded")]]} />
      <div className="eyebrow">{t("hro.forecast")}</div>
      <p className="small muted">{t("hro.forecast_help")}</p>
      <Field label={t("hro.horizon")}><select value={years} onChange={e => setYears(e.target.value)}>{["3", "5", "10"].map(y => <option key={y} value={y}>{t("hro.years_n", { n: Number(y) })}</option>)}</select></Field>
      {f.data && <Table label={t("hro.forecast")} testid="jobs-forecast" rows={f.data.jobs.map((j: any) => ({ job: `${j.code}${j.key_job ? " ★" : ""}`, positions: j.positions, staff: j.staff, retiring: j.retiring, needed: j.needed,
        gaps: j.skills.filter((s: any) => s.gap > 0).map((s: any) => `${s.skill}: ${s.gap}`).join(", ") || "—" }))}
        cols={[["job", t("hro.job")], ["positions", t("hro.positions")], ["staff", t("hro.staff")], ["retiring", t("hro.retiring")], ["needed", t("hro.needed")], ["gaps", t("hro.skill_gaps")]]} />}
    </div>
  );
}

/* ---------------- listings ---------------- */

const COLS = ["employee_no", "full_name_ar", "full_name_en", "national_id", "ministry_id", "designation", "job_code", "grade", "category", "birth_date", "age", "gender", "education", "qualification", "address", "governorate", "phone", "email", "hire_date", "employment_type", "status_code", "monthly_gross", "line_manager", "unit", "position_id"];
export function Listings() {
  const { t, lang, name, money } = useI18n();
  const [cols, setCols] = useState<string[]>(["employee_no", "full_name_ar", "designation", "grade", "birth_date", "education", "address"]);
  const [c, setC] = useState<Record<string, string>>({});
  const [pos, setPos] = useState<Record<string, string>>({});
  const sent = cols.map(k => k === "designation" && lang !== "en" ? `designation_${lang}` : k);
  const qs = new URLSearchParams({ columns: sent.join(","), ...Object.fromEntries(Object.entries(c).filter(([, v]) => v)) }).toString();
  const rows = useAsync(() => get<any[]>(`/api/hr/reports/employees?${qs}`), [qs]);
  const pqs = new URLSearchParams(Object.fromEntries(Object.entries(pos).filter(([, v]) => v))).toString();
  const prow = useAsync(() => get<any[]>(`/api/hr/reports/positions?${pqs}`), [pqs]);
  const set = (k: string) => (e: any) => setC({ ...c, [k]: e.target.value });
  return (
    <div className="stack">
      <div className="eyebrow">{t("hro.employee_listing")}</div>
      <fieldset className="ctrl"><legend className="small">{t("hro.columns")}</legend>{COLS.map(k => <label key={k} className="small"><input type="checkbox" checked={cols.includes(k)} onChange={() => setCols(cols.includes(k) ? cols.filter(x => x !== k) : [...cols, k])} /> {t(`hro.c_${k}`)}</label>)}</fieldset>
      <div className="ctrl">
        <input type="number" aria-label={t("hro.age_min")} placeholder={t("hro.age_min")} value={c.ageMin ?? ""} onChange={set("ageMin")} />
        <input type="number" aria-label={t("hro.age_max")} placeholder={t("hro.age_max")} value={c.ageMax ?? ""} onChange={set("ageMax")} />
        <select aria-label={t("hro.education")} value={c.education ?? ""} onChange={set("education")}><option value="">{t("hro.education")}</option>{["PRIMARY", "SECONDARY", "VOCATIONAL", "BACHELOR", "MASTER", "DOCTORATE"].map(k => <option key={k} value={k}>{t(`hro.ed_${k}`)}</option>)}</select>
        <input aria-label={t("hro.ministry")} placeholder="MIN-0203" dir="ltr" value={c.ministry ?? ""} onChange={set("ministry")} />
        <input aria-label={t("hro.no_from")} placeholder={t("hro.no_from")} dir="ltr" value={c.noFrom ?? ""} onChange={set("noFrom")} />
        <input aria-label={t("hro.no_to")} placeholder={t("hro.no_to")} dir="ltr" value={c.noTo ?? ""} onChange={set("noTo")} />
        <input type="number" aria-label={t("hro.salary_min")} placeholder={t("hro.salary_min")} value={c.salaryMin ?? ""} onChange={set("salaryMin")} />
        <input type="number" aria-label={t("hro.salary_max")} placeholder={t("hro.salary_max")} value={c.salaryMax ?? ""} onChange={set("salaryMax")} />
        <button className="btn" onClick={() => downloadCsv(`/api/hr/reports/employees?${qs}`, "employee-listing").catch(() => undefined)}>CSV</button>
      </div>
      <ErrorNote error={rows.error} />
      {rows.data && <Table label={t("hro.employee_listing")} testid="employee-listing" rows={rows.data.map(r => ({ ...r, designation: r.designation ?? r[`designation_${lang}`],
        education: r.education ? t(`hro.ed_${r.education}`) : r.education, gender: r.gender ? t(`hro.g_${r.gender}`) : r.gender, employment_type: r.employment_type ? t(`hro.et_${r.employment_type}`) : r.employment_type,
        monthly_gross: r.monthly_gross == null ? r.monthly_gross : money(r.monthly_gross) }))} cols={cols.map(k => [k, t(`hro.c_${k}`)] as [string, string])} />}
      <div className="eyebrow">{t("hro.position_listing")}</div>
      <div className="ctrl">
        <input aria-label={t("hro.ministries")} placeholder="MIN-0203,MIN-0410" dir="ltr" value={pos.ministries ?? ""} onChange={e => setPos({ ...pos, ministries: e.target.value })} />
        <input aria-label={t("hro.jobs")} placeholder="NURSE-ICU" dir="ltr" value={pos.jobs ?? ""} onChange={e => setPos({ ...pos, jobs: e.target.value.toUpperCase() })} />
        <select aria-label={t("hro.status")} value={pos.status ?? ""} onChange={e => setPos({ ...pos, status: e.target.value })}><option value="">{t("hro.all")}</option>{["OCCUPIED", "VACANT", "UNFUNDED"].map(k => <option key={k} value={k}>{t(`hro.ps_${k}`)}</option>)}</select>
        <button className="btn" onClick={() => downloadCsv(`/api/hr/reports/positions?${pqs}`, "position-listing").catch(() => undefined)}>CSV</button>
      </div>
      {prow.data && <Table label={t("hro.position_listing")} testid="position-listing" rows={prow.data.map((p: any) => ({ ...p, title_en: name(p, "title_"), status: t(`hro.ps_${p.status}`) }))}
        cols={[["position_no", t("hro.position")], ["ministry_id", t("hro.ministry")], ["hr_unit", t("hro.unit")], ["location", t("hro.location")], ["family", t("hro.family")], ["job_code", t("hro.job")], ["category", t("hro.category")],
          ["title_en", t("hro.designation")], ["grade", t("hro.grade")], ["occupant", t("hro.occupant")], ["created_on", t("hro.created_on")], ["occupied_since", t("hro.occupied_since")], ["status", t("hro.status")]]} />}
    </div>
  );
}

/* ---------------- data groups and central approval (RFP 3.10.2) ---------------- */

export function DataGroups() {
  const { t, lang } = useI18n();
  const dg = useAsync(() => get<any>("/api/hr/data-groups"), []);
  const rq = useAsync(() => get<any[]>("/api/hr/record-requests"), []);
  const { act, notes } = useAct(() => rq.reload());
  const [note, setNote] = useState<Record<number, string>>({});
  if (!dg.data) return <><ErrorNote error={dg.error} /><Loading /></>;
  const byGroup: Record<string, string[]> = {};
  for (const [f, g] of Object.entries<string>(dg.data.fields)) (byGroup[g] ??= []).push(t(`hro.f_${f}`));
  return (
    <div className="stack">
      {notes}
      <div className="panel stack">
        <div className="eyebrow">{t("dg.title")}</div>
        <p className="small muted">{t("dg.help")}</p>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("dg.title")}><table data-testid="data-groups">
          <thead><tr><th>{t("dg.group")}</th><th>{t("dg.fields")}</th><th>{t("dg.amend")}</th><th>{t("dg.request")}</th><th>{t("dg.approve")}</th><th>{t("dg.inform")}</th></tr></thead>
          <tbody>{Object.entries<any>(dg.data.rights).map(([g, r]) => <tr key={g}><td><b>{g}</b> · {t(`dg.g_${g}`)}</td>
            <td className="small">{g === "G4" ? t("dg.g4_fields") : (byGroup[g] ?? []).join(", ")}</td>
            <td className="small">{r.amend.map((p: string) => t(`dg.p_${p}`)).join(", ") || "—"}</td><td className="small">{r.request.map((p: string) => t(`dg.p_${p}`)).join(", ") || "—"}</td>
            <td className="small">{r.approve ? t(`dg.p_${r.approve}`) : "—"}</td><td className="small">{r.inform.map((p: string) => t(`dg.p_${p}`)).join(", ") || "—"}</td></tr>)}</tbody>
        </table></div>
      </div>
      <div className="panel stack">
        <div className="eyebrow">{t("dg.requests")}</div>
        <ErrorNote error={rq.error} />
        {(rq.data ?? []).length === 0 ? <p className="muted small">{t("common.none")}</p> : <div className="tbl" tabIndex={0} role="region" aria-label={t("dg.requests")}><table data-testid="central-queue">
          <thead><tr><th>{t("hro.ref")}</th><th>{t("hro.employee_no")}</th><th>{t("dg.changes")}</th><th>{t("hro.reason")}</th><th>{t("dg.requested_by")}</th><th>{t("hro.status")}</th><th></th></tr></thead>
          <tbody>{rq.data!.map((q: any) => <tr key={q.id}><td className="mono small">{q.ref}</td><td className="small"><span className="mono">{q.employee_no}</span> {person(lang, q)} · {q.ministry_id}</td>
            <td className="small">{Object.entries(q.changes).map(([k, v]) => `${t(`hro.f_${k}`)}: ${v}`).join(" · ")}</td><td className="small">{q.reason}</td><td className="small">{q.requested_by}</td>
            <td className="small">{t(`dg.st_${q.status}`)}{q.decision_note ? ` · ${q.decision_note}` : ""}</td>
            <td>{q.actions.length > 0 && <div className="ctrl">
              <input aria-label={t("dg.note")} placeholder={t("dg.note")} value={note[q.id] ?? ""} onChange={ev => setNote({ ...note, [q.id]: ev.target.value })} />
              <button className="btn primary" onClick={() => act(() => post(`/api/hr/record-requests/${q.id}/decision`, { decision: "approve", note: note[q.id] }), t("dg.approved"))}>{t("dg.do_approve")}</button>
              <button className="btn" onClick={() => act(() => post(`/api/hr/record-requests/${q.id}/decision`, { decision: "reject", note: note[q.id] }), t("dg.rejected"))}>{t("dg.do_reject")}</button>
            </div>}</td></tr>)}</tbody>
        </table></div>}
      </div>
    </div>
  );
}
