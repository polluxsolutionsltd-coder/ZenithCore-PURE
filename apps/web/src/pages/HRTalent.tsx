/*
 * GRP 8 – HR, stage 4 screens: recruitment (plan, requests, offers, candidates, hire), careers
 * (paths, seniority, appraisals, advancement and aptitude lists, mobility, succession), training
 * (needs, plan and courses, registrations and results) and leave monitoring.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";

const today = () => new Date().toISOString().slice(0, 10);
const Y = new Date().getFullYear();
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
const person = (lang: string, e: any) => (lang === "ar" ? e.full_name_ar : e.full_name_en) || e.full_name_ar;

/* ---------------- recruitment ---------------- */

export function Recruitment({ role, orgId }: { role: string; orgId?: string }) {
  const { t, money, name, day } = useI18n();
  const plans = useAsync(() => get<any[]>("/api/hr/recruitment/plans"), []);
  const reqs = useAsync(() => get<any[]>("/api/hr/recruitment/requests"), []);
  const offers = useAsync(() => get<any[]>("/api/hr/recruitment/offers"), []);
  const reload = () => { plans.reload(); reqs.reload(); offers.reload(); };
  const { act, notes } = useAct(reload);
  const hr = role === "HR_OFFICER", mof = hr && orgId === "MOF";
  const [p, setP] = useState<Record<string, string>>({ year: String(Y), employmentType: "TENURED" });
  const [r, setR] = useState<Record<string, string>>({ employmentType: "TENURED" });
  const [o, setO] = useState<Record<string, string>>({});
  const [sel, setSel] = useState<number | null>(null);
  return (
    <div className="stack">
      <p className="small muted">{t("hrt.rec_help")}</p>
      {notes}
      <div className="eyebrow">{t("hrt.plans")}</div>
      {plans.data && <Grid label={t("hrt.plans")} testid="rec-plans" rows={plans.data} cols={[["ministry_id", t("field.ministry")], ["job_code", t("hro.job"), (v, x) => `${v} · ${name(x, "title_")}`],
        ["employment_type", t("hrt.type"), v => t(`hro.et_${v}`)], ["posts", t("hrt.posts")], ["requested", t("hrt.requested")], ["monthly_cost", t("hrt.monthly_cost"), v => money(v)],
        ["status", t("pay.status"), (v, x) => <>{t(`hrt.ps_${v}`)}{mof && v === "DRAFT" && <button className="btn small" onClick={() => act(() => post("/api/hr/recruitment/plans/approve", { year: x.year, ministryId: x.ministry_id }))}>{t("hrt.approve")}</button>}</>]]} />}
      {hr && <div className="ctrl" data-testid="new-plan">
        <input aria-label={t("hro.job")} placeholder="NURSE-ICU" dir="ltr" value={p.jobCode ?? ""} onChange={e => setP({ ...p, jobCode: e.target.value.toUpperCase() })} />
        <input aria-label={t("hrt.posts")} placeholder={t("hrt.posts")} inputMode="numeric" value={p.posts ?? ""} onChange={e => setP({ ...p, posts: e.target.value })} />
        <select aria-label={t("hrt.type")} value={p.employmentType} onChange={e => setP({ ...p, employmentType: e.target.value })}>{["TENURED", "NON_TENURED", "CONTRACT", "INTERN"].map(k => <option key={k} value={k}>{t(`hro.et_${k}`)}</option>)}</select>
        <input aria-label={t("hrt.justification")} placeholder={t("hrt.justification")} value={p.justification ?? ""} onChange={e => setP({ ...p, justification: e.target.value })} />
        <button className="btn" onClick={() => act(() => post("/api/hr/recruitment/plans", { year: Number(p.year), jobCode: p.jobCode, posts: Number(p.posts), employmentType: p.employmentType, justification: p.justification, ministryId: orgId === "MOF" ? "MIN-0203" : orgId }), t("hro.saved"))}>{t("hrt.add_to_plan")}</button>
      </div>}

      <div className="eyebrow">{t("hrt.requests")}</div>
      {reqs.data && <Grid label={t("hrt.requests")} testid="rec-requests" rows={reqs.data} cols={[["ref", t("prl.ref")], ["job_code", t("hro.job"), (v, x) => `${v} · ${name(x, "title_")}`], ["positions", t("hrt.posts"), v => v.join(", ")],
        ["analysis", t("hrt.analysis"), v => t("hrt.analysis_line", { planned: v.planned, asked: v.alreadyRequested, cost: money(v.monthlyCost), staff: v.staffInJob, retiring: v.retiringIn12Months, within: v.withinPlan ? "✓" : "✗" })],
        ["status", t("pay.status"), (v, x) => <>{t(`hrt.rs_${v}`)}{x.offer_ref && <div className="mono small">{x.offer_ref}</div>}
          {mof && v === "SUBMITTED" && <div className="ctrl"><button className="btn small primary" onClick={() => act(() => post(`/api/hr/recruitment/requests/${x.id}/decision`, { decision: "approve", note: r.note }))}>{t("hrt.approve")}</button>
            <button className="btn small danger" onClick={() => act(() => post(`/api/hr/recruitment/requests/${x.id}/decision`, { decision: "reject", note: r.note }))}>{t("gl.reject")}</button></div>}
          {hr && v === "APPROVED" && !x.offer_ref && <button className="btn small" onClick={() => setO({ requestId: String(x.id), title: name(x, "title_") })}>{t("hrt.make_offer")}</button>}</>]]} />}
      {hr && <div className="panel form" data-testid="new-request">
        <div className="grid4">
          <Field label={t("hro.job")}><input dir="ltr" placeholder="NURSE-ICU" value={r.jobCode ?? ""} onChange={e => setR({ ...r, jobCode: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("hrt.vacant_posts")}><input dir="ltr" placeholder="POS-0203-V01" value={r.positions ?? ""} onChange={e => setR({ ...r, positions: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("hrt.type")}><select value={r.employmentType} onChange={e => setR({ ...r, employmentType: e.target.value })}>{["TENURED", "NON_TENURED", "CONTRACT", "INTERN"].map(k => <option key={k} value={k}>{t(`hro.et_${k}`)}</option>)}</select></Field>
          {mof && <Field label={t("hrt.decision_note")}><input value={r.note ?? ""} onChange={e => setR({ ...r, note: e.target.value })} /></Field>}
        </div>
        <Field label={t("hrt.justification")}><input value={r.justification ?? ""} onChange={e => setR({ ...r, justification: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/hr/recruitment/requests", { jobCode: r.jobCode, positions: (r.positions ?? "").split(",").map(x => x.trim()).filter(Boolean), employmentType: r.employmentType, justification: r.justification }), t("hrt.request_sent"))}>{t("hrt.send_request")}</button></div>
      </div>}
      {o.requestId && <div className="panel form" data-testid="new-offer">
        <div className="eyebrow">{t("hrt.make_offer")}</div>
        <Field label={t("hrt.offer_title")}><input value={o.title ?? ""} onChange={e => setO({ ...o, title: e.target.value })} /></Field>
        <Field label={t("hrt.description")}><textarea rows={2} value={o.description ?? ""} onChange={e => setO({ ...o, description: e.target.value })} /></Field>
        <Field label={t("hrt.requirements")}><input value={o.requirements ?? ""} onChange={e => setO({ ...o, requirements: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/hr/recruitment/offers", { requestId: Number(o.requestId), title: o.title, description: o.description, requirements: o.requirements }).then(() => setO({})), t("hro.saved"))}>{t("common.save")}</button></div>
      </div>}

      <div className="eyebrow">{t("hrt.offers")}</div>
      {offers.data && <Grid label={t("hrt.offers")} testid="rec-offers" rows={offers.data} cols={[["ref", t("prl.ref")], ["title", t("hrt.offer_title"), (v, x) => <><b>{v}</b><div className="small muted">{x.job_code} · {name({ name_en: x.job_en, name_ar: x.job_ar, name_fr: x.job_fr })} · {t(`hro.et_${x.employment_type}`)}</div></>],
        ["posts", t("hrt.posts")], ["opens_on", t("hrt.call"), (v, x) => v ? `${day(v)} → ${day(x.closes_on)}` : "—"], ["candidates", t("hrt.candidates")],
        ["status", t("pay.status"), (v, x) => <div className="ctrl">{t(`hrt.os_${v}`)}<button className="btn small" onClick={() => setSel(x.id)}>{t("hrt.open")}</button></div>]]} />}
      {sel && <Offer id={sel} role={role} onChange={reload} />}
    </div>
  );
}

function Offer({ id, role, onChange }: { id: number; role: string; onChange: () => void }) {
  const { t, lang } = useI18n();
  const offer = useAsync(() => get<any[]>("/api/hr/recruitment/offers").then(l => l.find(x => x.id === id)), [id]);
  const ks = useAsync(() => get<any[]>(`/api/hr/recruitment/offers/${id}/candidates`), [id]);
  const { act, notes } = useAct(() => { offer.reload(); ks.reload(); onChange(); });
  const [c, setC] = useState<Record<string, string>>({});
  const [sc, setSc] = useState<Record<string, string>>({});
  const [h, setH] = useState<Record<string, string>>({ effectiveDate: today() });
  const hr = role === "HR_OFFICER";
  if (!offer.data) return <Loading />;
  const o = offer.data;
  return (
    <div className="panel stack" data-testid="offer">
      <div className="row-between"><b className="mono">{o.ref}</b><span className="chip">{t(`hrt.os_${o.status}`)}</span></div>
      <div className="small">{o.description}</div>
      <div className="small"><b>{t("hrt.requirements")}:</b> {o.requirements} · <b>{t("hro.mission")}:</b> {o.mission}</div>
      {notes}
      {hr && o.status === "DRAFT" && <div className="ctrl">
        <input type="date" aria-label={t("hrt.opens")} value={c.opensOn ?? today()} onChange={e => setC({ ...c, opensOn: e.target.value })} />
        <input type="date" aria-label={t("hrt.closes")} value={c.closesOn ?? ""} onChange={e => setC({ ...c, closesOn: e.target.value })} />
        <button className="btn primary" onClick={() => act(() => post(`/api/hr/recruitment/offers/${id}/status`, { status: "PUBLISHED", opensOn: c.opensOn ?? today(), closesOn: c.closesOn }))}>{t("hrt.publish")}</button>
      </div>}
      {hr && o.status === "PUBLISHED" && <div className="ctrl" data-testid="add-candidate">
        <input dir="ltr" aria-label={t("hrt.national_id")} placeholder={t("hrt.national_id")} value={c.nationalId ?? ""} onChange={e => setC({ ...c, nationalId: e.target.value })} />
        <input lang="ar" dir="rtl" aria-label={t("hro.name_ar")} placeholder={t("hro.name_ar")} value={c.fullNameAr ?? ""} onChange={e => setC({ ...c, fullNameAr: e.target.value })} />
        <input aria-label={t("hro.name_en")} placeholder={t("hro.name_en")} value={c.fullNameEn ?? ""} onChange={e => setC({ ...c, fullNameEn: e.target.value })} />
        <select aria-label={t("hro.education")} value={c.education ?? ""} onChange={e => setC({ ...c, education: e.target.value })}><option value="">{t("hro.education")}</option>{["SECONDARY", "VOCATIONAL", "BACHELOR", "MASTER", "DOCTORATE"].map(k => <option key={k} value={k}>{t(`hro.ed_${k}`)}</option>)}</select>
        <button className="btn" onClick={() => act(() => post(`/api/hr/recruitment/offers/${id}/candidates`, c).then(() => setC({})))}>{t("hrt.add_candidate")}</button>
        <button className="btn primary" onClick={() => act(() => post(`/api/hr/recruitment/offers/${id}/status`, { status: "CLOSED" }))}>{t("hrt.close_rank")}</button>
      </div>}
      {["CLOSED", "COMPLETED"].includes(o.status) && <div className="ctrl"><PrintButton form="hr-successful" id={id} label={t("hrt.successful_list")} path={`/api/hr/print/successful?offer=${id}`} compact />
        {hr && o.status === "CLOSED" && <button className="btn" onClick={() => act(() => post(`/api/hr/recruitment/offers/${id}/status`, { status: "COMPLETED" }))}>{t("hrt.complete")}</button>}</div>}
      {hr && o.status === "CLOSED" && <div className="ctrl">
        <input dir="ltr" aria-label={t("hrt.vacant_posts")} placeholder={o.positions.join(", ")} value={h.positionId ?? ""} onChange={e => setH({ ...h, positionId: e.target.value.toUpperCase() })} />
        <input type="date" aria-label={t("hrc.effective")} value={h.effectiveDate} onChange={e => setH({ ...h, effectiveDate: e.target.value })} />
        <input inputMode="numeric" aria-label={t("hr.gross")} placeholder={t("hr.gross")} value={h.monthlyGross ?? ""} onChange={e => setH({ ...h, monthlyGross: e.target.value })} />
      </div>}
      {ks.data && <Grid label={t("hrt.candidates")} testid="candidates" rows={ks.data} cols={[["rank", "#"], ["full_name_ar", t("hrt.candidate"), (_, k) => `${person(lang, k)} · ${k.national_id}`], ["education", t("hro.education"), v => v ? t(`hro.ed_${v}`) : "—"],
        ["eligible", t("hrt.eligible"), v => v === null ? "—" : v ? "✓" : "✗"], ["test_score", t("hrt.test")], ["interview_score", t("hrt.interview")], ["total_score", t("hrt.score_total")],
        ["status", t("pay.status"), (v, k) => <div className="ctrl"><span className={`chip ${["SELECTED", "HIRED"].includes(v) ? "ok" : v === "RESERVE" ? "warn" : "quiet"}`}>{t(`hrt.ks_${v}`)}</span>
          {hr && o.status === "PUBLISHED" && <>
            <input aria-label={t("hrt.test")} inputMode="decimal" size={4} value={sc[`t${k.id}`] ?? ""} onChange={e => setSc({ ...sc, [`t${k.id}`]: e.target.value })} />
            <input aria-label={t("hrt.interview")} inputMode="decimal" size={4} value={sc[`i${k.id}`] ?? ""} onChange={e => setSc({ ...sc, [`i${k.id}`]: e.target.value })} />
            <button className="btn small" onClick={() => act(() => post(`/api/hr/recruitment/candidates/${k.id}/score`, { eligible: true, testScore: Number(sc[`t${k.id}`]), interviewScore: Number(sc[`i${k.id}`]) }))}>{t("hrt.score")}</button>
            <button className="btn small danger" onClick={() => act(() => post(`/api/hr/recruitment/candidates/${k.id}/score`, { eligible: false, note: t("hrt.not_eligible_note") }))}>{t("hrt.not_eligible")}</button></>}
          {hr && o.status === "CLOSED" && ["SELECTED", "RESERVE"].includes(v) && <button className="btn small primary" onClick={() => act(() => post(`/api/hr/recruitment/candidates/${k.id}/hire`, { positionId: h.positionId, effectiveDate: h.effectiveDate, monthlyGross: Number(h.monthlyGross) }), t("hrt.hire_sent"))}>{t("hrt.hire")}</button>}
          {k.hr_action_ref && <span className="mono small">{k.hr_action_ref}</span>}</div>]]} />}
    </div>
  );
}

/** Recruitment documents for an HR hire action (shown in the actions list). */
export function HireDocs({ action }: { action: any }) {
  const { t } = useI18n();
  if (action.kind !== "HIRE") return null;
  return <div className="ctrl">{["order", "certificate", "decree", "attestation"].filter(f => f !== "certificate" || action.status === "APPROVED").map(f =>
    <PrintButton key={f} form={`hr-hire-${f}`} id={action.id} label={t(`hrt.hd_${f}`)} path={`/api/hr/print/hire?id=${action.id}&form=${f}`} compact />)}</div>;
}

/* ---------------- careers ---------------- */

export function Careers({ role, orgId }: { role: string; orgId?: string }) {
  const { t, name, lang } = useI18n();
  const paths = useAsync(() => get<any[]>("/api/hr/careers/paths"), []);
  const sen = useAsync(() => get<any[]>("/api/hr/careers/seniority"), []);
  const adv = useAsync(() => get<any>("/api/hr/careers/advancement"), []);
  const apt = useAsync(() => get<any[]>("/api/hr/careers/aptitude"), []);
  const apps = useAsync(() => get<any[]>("/api/hr/careers/appraisals"), []);
  const mob = useAsync(() => get<any[]>("/api/hr/careers/mobility"), []);
  const succ = useAsync(() => get<any[]>("/api/hr/careers/succession"), []);
  const reload = () => { sen.reload(); adv.reload(); apt.reload(); apps.reload(); mob.reload(); succ.reload(); paths.reload(); };
  const { act, notes } = useAct(reload);
  const hr = role === "HR_OFFICER";
  const [a, setA] = useState<Record<string, string>>({ period: `${Y}-H1`, potential: "MEDIUM" });
  const [m, setM] = useState<Record<string, string>>({ kind: "VACANCY" });
  const [s, setS] = useState<Record<string, string>>({ readiness: "ONE_TWO_YEARS" });
  const emp = (r: any) => `${r.employee_no} · ${person(lang, r)}`;
  return (
    <div className="stack">
      <p className="small muted">{t("hrt.careers_help")}</p>
      {notes}
      <div className="eyebrow">{t("hrt.paths")}</div>
      {paths.data && <Grid label={t("hrt.paths")} testid="career-paths" rows={paths.data} cols={[["code", t("prm.code")], ["name_en", t("prm.name"), (_, x) => name(x)],
        ["steps", t("hrt.steps"), v => v.map((st: any) => `${st.seq}. ${st.job_code}${st.min_years ? ` (≥${st.min_years} ${t("hrt.years_short")}${st.min_rating ? `, ★${st.min_rating}` : ""})` : ""}${st.training ? ` + ${st.training}` : ""}`).join(" → ")],
        ["members", t("hrt.members"), (v, x) => `${v} (${x.agreed} ${t("hrt.agreed")})`]]} />}

      <div className="eyebrow">{t("hrt.appraisals")}</div>
      {hr && <div className="ctrl" data-testid="new-appraisal">
        <input dir="ltr" aria-label={t("hrc.employee_no")} placeholder="EMP-00003" value={a.employeeNo ?? ""} onChange={e => setA({ ...a, employeeNo: e.target.value.toUpperCase() })} />
        <select aria-label={t("hrt.period")} value={a.period} onChange={e => setA({ ...a, period: e.target.value })}>{[`${Y}-H1`, `${Y}-H2`, `${Y}-Y`, `${Y - 1}-Y`].map(p => <option key={p}>{p}</option>)}</select>
        <input aria-label={t("hrt.objectives")} placeholder={t("hrt.objectives")} inputMode="decimal" size={5} value={a.objectives ?? ""} onChange={e => setA({ ...a, objectives: e.target.value })} />
        <input aria-label={t("hrt.competencies")} placeholder={t("hrt.competencies")} inputMode="decimal" size={5} value={a.competencies ?? ""} onChange={e => setA({ ...a, competencies: e.target.value })} />
        <select aria-label={t("hrt.potential")} value={a.potential} onChange={e => setA({ ...a, potential: e.target.value })}>{["HIGH", "MEDIUM", "LOW"].map(k => <option key={k} value={k}>{t(`hrt.pot_${k}`)}</option>)}</select>
        <input dir="ltr" aria-label={t("hrt.appraiser")} placeholder={t("hrt.appraiser")} value={a.appraiser ?? ""} onChange={e => setA({ ...a, appraiser: e.target.value })} />
        <button className="btn" onClick={() => act(() => post("/api/hr/careers/appraisals", { ...a, objectives: Number(a.objectives), competencies: Number(a.competencies) }), t("hro.saved"))}>{t("common.save")}</button>
      </div>}
      {apps.data && <Grid label={t("hrt.appraisals")} testid="appraisals" rows={apps.data.slice(0, 60)} cols={[["employee_no", t("hrc.employee_no"), (_, r) => emp(r)], ["period", t("hrt.period")],
        ["objectives", t("hrt.objectives")], ["competencies", t("hrt.competencies")], ["rating", t("hrt.rating")], ["potential", t("hrt.potential"), v => v ? t(`hrt.pot_${v}`) : "—"],
        ["status", t("pay.status"), (v, r) => <>{t(`hrt.as_${v}`)}{role === "MINISTRY_APPROVER" && v === "SUBMITTED" && <button className="btn small primary" onClick={() => act(() => post(`/api/hr/careers/appraisals/${r.id}/decision`, { decision: "validate" }))}>{t("hrt.validate")}</button>}</>]]} />}

      <div className="eyebrow">{t("hrt.advancement")}</div>
      {adv.data && <p className="small muted">{t("hrt.advancement_rule", { y: adv.data.rule.minYearsInGrade, r: adv.data.rule.minRating })}</p>}
      {adv.data && <Grid label={t("hrt.advancement")} testid="advancement" rows={adv.data.rows} cols={[["employee_no", t("hrc.employee_no"), (_, r) => emp(r)], ["grade", t("hro.grade")],
        ["yearsInGrade", t("hrt.years_grade")], ["yearsInPost", t("hrt.years_post")], ["yearsService", t("hrt.years_service")], ["last_rating", t("hrt.rating")]]} />}
      <div className="eyebrow">{t("hrt.aptitude")}</div>
      {apt.data && <Grid label={t("hrt.aptitude")} testid="aptitude" rows={apt.data} cols={[["employee_no", t("hrc.employee_no"), (_, r) => emp(r)], ["job_code", t("hro.job")], ["last_rating", t("hrt.rating")],
        ["potential", t("hrt.potential"), v => v ? t(`hrt.pot_${v}`) : "—"], ["skill_level", t("hrt.skill_level")], ["score", t("hrt.score_total")]]} />}
      {sen.data && <details><summary>{t("hrt.seniority")} ({sen.data.length})</summary>
        <Grid label={t("hrt.seniority")} rows={sen.data} cols={[["employee_no", t("hrc.employee_no"), (_, r) => emp(r)], ["grade", t("hro.grade")], ["yearsService", t("hrt.years_service")], ["yearsInGrade", t("hrt.years_grade")], ["yearsInPost", t("hrt.years_post")]]} />
      </details>}

      <div className="eyebrow">{t("hrt.mobility")}</div>
      {mob.data && mob.data.length === 0 && <p className="muted small">{t("common.none")}</p>}
      {mob.data && mob.data.map(p => <div key={p.id} className="stack" data-testid="mobility">
        <div className="row-between small"><b>{p.ministry_id} · {p.year}</b><span>{t(`hrt.ps_${p.status}`)}{role === "MINISTRY_APPROVER" && p.status === "DRAFT" && p.ministry_id === orgId && <button className="btn small primary" onClick={() => act(() => post(`/api/hr/careers/mobility/${p.id}/approve`))}>{t("hrt.approve")}</button>}</span></div>
        <Grid label={t("hrt.mobility")} rows={p.items} cols={[["kind", t("hrc.kind"), v => t(`hrt.mk_${v}`)], ["position_id", t("hrc.position"), (v, i) => v ?? i.job_code], ["employee_no", t("hrc.employee_no"), (v, i) => v ? emp(i) : "—"],
          ["planned_for", t("hrt.planned_for")], ["course_code", t("hrt.course"), (v, i) => v ? `${v} · ${name({ name_en: i.course_en, name_ar: i.course_ar, name_fr: i.course_fr })}` : "—"]]} />
      </div>)}
      {hr && <div className="ctrl" data-testid="new-mobility">
        <select aria-label={t("hrc.kind")} value={m.kind} onChange={e => setM({ ...m, kind: e.target.value })}>{["VACANCY", "NEW_POSITION", "SUCCESSION", "PROMOTION"].map(k => <option key={k} value={k}>{t(`hrt.mk_${k}`)}</option>)}</select>
        <input dir="ltr" aria-label={t("hrc.position")} placeholder="POS-0203-V01" value={m.positionId ?? ""} onChange={e => setM({ ...m, positionId: e.target.value.toUpperCase() })} />
        <input dir="ltr" aria-label={t("hrc.employee_no")} placeholder="EMP-00003" value={m.employeeNo ?? ""} onChange={e => setM({ ...m, employeeNo: e.target.value.toUpperCase() })} />
        <input type="month" aria-label={t("hrt.planned_for")} value={m.plannedFor ?? ""} onChange={e => setM({ ...m, plannedFor: e.target.value })} />
        <input dir="ltr" aria-label={t("hrt.course_id")} placeholder={t("hrt.course_id")} value={m.courseId ?? ""} onChange={e => setM({ ...m, courseId: e.target.value })} />
        <button className="btn" onClick={() => act(() => post("/api/hr/careers/mobility", { ...m, year: Y, courseId: m.courseId ? Number(m.courseId) : undefined, ministryId: orgId === "MOF" ? "MIN-0203" : orgId }), t("hro.saved"))}>{t("hrt.add_to_plan")}</button>
      </div>}

      <div className="eyebrow">{t("hrt.succession")}</div>
      {succ.data && <Grid label={t("hrt.succession")} testid="succession" rows={succ.data} cols={[["id", t("hrc.position"), (v, p) => `${v} · ${name(p, "title_")}`], ["employee_no", t("hrt.holder"), (v, p) => v ? emp(p) : t("hr.vacant")],
        ["retires_on", t("hrc.retires_on")], ["successors", t("hrt.successors"), v => v.map((x: any) => `${x.employee_no} (${t(`hrt.rd_${x.readiness}`)})`).join(" · ") || "—"],
        ["covered", t("hrt.covered"), v => v ? "✓" : <span className="chip warn">{t("hrt.not_covered")}</span>]]} />}
      {hr && <div className="ctrl" data-testid="new-successor">
        <input dir="ltr" aria-label={t("hrc.position")} placeholder="POS-0203-V01" value={s.positionId ?? ""} onChange={e => setS({ ...s, positionId: e.target.value.toUpperCase() })} />
        <input dir="ltr" aria-label={t("hrc.employee_no")} placeholder="EMP-00003" value={s.employeeNo ?? ""} onChange={e => setS({ ...s, employeeNo: e.target.value.toUpperCase() })} />
        <select aria-label={t("hrt.readiness")} value={s.readiness} onChange={e => setS({ ...s, readiness: e.target.value })}>{["READY_NOW", "ONE_TWO_YEARS", "THREE_YEARS_PLUS"].map(k => <option key={k} value={k}>{t(`hrt.rd_${k}`)}</option>)}</select>
        <button className="btn" onClick={() => act(() => post("/api/hr/careers/succession", s), t("hro.saved"))}>{t("hrt.name_successor")}</button>
      </div>}
    </div>
  );
}

/* ---------------- training ---------------- */

export function Training({ role, orgId }: { role: string; orgId?: string }) {
  const { t, name, money, day, lang } = useI18n();
  const [year, setYear] = useState(String(Y));
  const needs = useAsync(() => get<any[]>(`/api/hr/training/needs?year=${year}`), [year]);
  const plan = useAsync(() => get<any>(`/api/hr/training/plan?year=${year}`), [year]);
  const enr = useAsync(() => get<any[]>(`/api/hr/training/enrolments?year=${year}`), [year]);
  const { act, notes } = useAct(() => { needs.reload(); plan.reload(); enr.reload(); });
  const hr = role === "HR_OFFICER", mof = hr && orgId === "MOF";
  const [n, setN] = useState<Record<string, string>>({ priority: "MEDIUM" });
  const [c, setC] = useState<Record<string, string>>({});
  const [en, setEn] = useState<Record<string, string>>({});
  const [res, setRes] = useState<Record<string, string>>({});
  return (
    <div className="stack">
      <p className="small muted">{t("hrt.training_help")}</p>
      <select aria-label={t("hrt.year")} value={year} onChange={e => setYear(e.target.value)}>{[Y - 1, Y, Y + 1].map(y => <option key={y}>{y}</option>)}</select>
      {notes}
      <div className="eyebrow">{t("hrt.needs")}</div>
      {needs.data && <Grid label={t("hrt.needs")} testid="training-needs" rows={needs.data} cols={[["ministry_id", t("field.ministry")], ["topic", t("hrt.topic")], ["skill", t("hro.skill"), (v, x) => v ? `${v} · ${name({ name_en: x.skill_en, name_ar: x.skill_ar, name_fr: x.skill_fr })}` : "—"],
        ["staff", t("hro.staff")], ["priority", t("hrt.priority"), v => t(`hrt.pr_${v}`)], ["status", t("pay.status"), (v, x) => `${t(`hrt.ns_${v}`)}${x.course_code ? ` · ${x.course_code}` : ""}`]]} />}
      {hr && <div className="ctrl" data-testid="new-need">
        <input aria-label={t("hrt.topic")} placeholder={t("hrt.topic")} value={n.topic ?? ""} onChange={e => setN({ ...n, topic: e.target.value })} />
        <input dir="ltr" aria-label={t("hro.skill")} placeholder="ICU" value={n.skill ?? ""} onChange={e => setN({ ...n, skill: e.target.value.toUpperCase() })} />
        <input inputMode="numeric" aria-label={t("hro.staff")} placeholder={t("hro.staff")} size={5} value={n.staff ?? ""} onChange={e => setN({ ...n, staff: e.target.value })} />
        <select aria-label={t("hrt.priority")} value={n.priority} onChange={e => setN({ ...n, priority: e.target.value })}>{["HIGH", "MEDIUM", "LOW"].map(k => <option key={k} value={k}>{t(`hrt.pr_${k}`)}</option>)}</select>
        <input aria-label={t("hrt.justification")} placeholder={t("hrt.justification")} value={n.justification ?? ""} onChange={e => setN({ ...n, justification: e.target.value })} />
        <button className="btn" onClick={() => act(() => post("/api/hr/training/needs", { year: Number(year), topic: n.topic, skill: n.skill || undefined, staff: Number(n.staff), priority: n.priority, justification: n.justification, ministryId: orgId === "MOF" ? "MIN-0203" : orgId }), t("hro.saved"))}>{t("hrt.submit_need")}</button>
      </div>}

      <div className="eyebrow">{t("hrt.plan")}</div>
      {plan.data && <>
        <div className="small">{plan.data.plan ? t("hrt.plan_line", { status: t(`hrt.ps_${plan.data.plan.status}`), budget: money(plan.data.plan.budget), cost: money(plan.data.plannedCost) }) : t("hrt.no_plan")}
          {mof && plan.data.plan?.status === "DRAFT" && <button className="btn small primary" onClick={() => act(() => post(`/api/hr/training/plan/${year}/approve`, { budget: plan.data.plannedCost }))}>{t("hrt.approve")}</button>}</div>
        <Grid label={t("hrt.plan")} testid="courses" rows={plan.data.courses} cols={[["code", t("prm.code")], ["title_en", t("hrt.course"), (_, x) => name(x, "title_")], ["provider", t("hrt.provider")],
          ["starts_on", t("hrt.dates"), (v, x) => `${day(v)} → ${day(x.ends_on)}`], ["seats", t("hrt.seats"), (v, x) => `${x.registered}/${v}`], ["completed", t("hrt.completed")],
          ["evaluation", t("hrt.evaluation"), (v, x) => v ? `${v} / 5 (${x.evaluations})` : "—"], ["cost_per_seat", t("hrt.cost_seat"), v => money(v)]]} />
      </>}
      {mof && <div className="ctrl" data-testid="new-course">
        {(["code", "titleAr", "titleEn", "titleFr", "provider", "skill"] as const).map(k => <input key={k} aria-label={t(`hrt.c_${k}`)} placeholder={t(`hrt.c_${k}`)} dir={["code", "skill"].includes(k) ? "ltr" : undefined} value={c[k] ?? ""} onChange={e => setC({ ...c, [k]: ["code", "skill"].includes(k) ? e.target.value.toUpperCase() : e.target.value })} />)}
        <input type="date" aria-label={t("hrt.c_startsOn")} value={c.startsOn ?? ""} onChange={e => setC({ ...c, startsOn: e.target.value })} />
        <input type="date" aria-label={t("hrt.c_endsOn")} value={c.endsOn ?? ""} onChange={e => setC({ ...c, endsOn: e.target.value })} />
        {(["days", "seats", "costPerSeat"] as const).map(k => <input key={k} inputMode="numeric" size={6} aria-label={t(`hrt.c_${k}`)} placeholder={t(`hrt.c_${k}`)} value={c[k] ?? ""} onChange={e => setC({ ...c, [k]: e.target.value })} />)}
        <button className="btn" onClick={() => act(() => post("/api/hr/training/courses", { ...c, year: Number(year), days: Number(c.days), seats: Number(c.seats), costPerSeat: Number(c.costPerSeat ?? 0), skill: c.skill || undefined, skillLevel: c.skill ? 2 : undefined }), t("hro.saved"))}>{t("common.save")}</button>
      </div>}

      <div className="eyebrow">{t("hrt.registrations")}</div>
      {hr && <div className="ctrl" data-testid="enrol">
        <select aria-label={t("hrt.course")} value={en.courseId ?? ""} onChange={e => setEn({ ...en, courseId: e.target.value })}><option value="">{t("hrt.course")}</option>{(plan.data?.courses ?? []).map((x: any) => <option key={x.id} value={x.id}>{x.code}</option>)}</select>
        <input dir="ltr" aria-label={t("hrc.employee_no")} placeholder="EMP-00003" value={en.employeeNo ?? ""} onChange={e => setEn({ ...en, employeeNo: e.target.value.toUpperCase() })} />
        <button className="btn" onClick={() => act(() => post(`/api/hr/training/courses/${en.courseId}/enrol`, { employeeNo: en.employeeNo }), t("hro.saved"))}>{t("hrt.register")}</button>
      </div>}
      {enr.data && <Grid label={t("hrt.registrations")} testid="enrolments" rows={enr.data} cols={[["code", t("hrt.course")], ["employee_no", t("hrc.employee_no"), (v, r) => `${v} · ${person(lang, r)}`],
        ["days_attended", t("hrt.attended"), (v, r) => v === null ? "—" : `${v}/${r.days}`], ["test_score", t("hrt.test")], ["evaluation", t("hrt.evaluation")],
        ["status", t("pay.status"), (v, r) => <div className="ctrl">{t(`hrt.es_${v}`)}{hr && v === "REGISTERED" && <>
          <input aria-label={t("hrt.attended")} inputMode="numeric" size={3} value={res[`d${r.id}`] ?? ""} onChange={e => setRes({ ...res, [`d${r.id}`]: e.target.value })} />
          <input aria-label={t("hrt.test")} inputMode="decimal" size={4} value={res[`t${r.id}`] ?? ""} onChange={e => setRes({ ...res, [`t${r.id}`]: e.target.value })} />
          <select aria-label={t("hrt.evaluation")} value={res[`e${r.id}`] ?? ""} onChange={e => setRes({ ...res, [`e${r.id}`]: e.target.value })}><option value="">—</option>{[1, 2, 3, 4, 5].map(x => <option key={x}>{x}</option>)}</select>
          <input aria-label={t("hrt.feedback")} placeholder={t("hrt.feedback")} value={res[`f${r.id}`] ?? ""} onChange={e => setRes({ ...res, [`f${r.id}`]: e.target.value })} />
          <button className="btn small" onClick={() => act(() => post(`/api/hr/training/enrolments/${r.id}/result`, { daysAttended: Number(res[`d${r.id}`]), testScore: res[`t${r.id}`] ? Number(res[`t${r.id}`]) : undefined, evaluation: res[`e${r.id}`] ? Number(res[`e${r.id}`]) : undefined, feedback: res[`f${r.id}`] || undefined }))}>{t("hrt.record")}</button></>}</div>]]} />}
    </div>
  );
}

/* ---------------- leave monitoring ---------------- */

export function LeaveMonitor() {
  const { t, day, lang } = useI18n();
  const m = useAsync(() => get<any[]>("/api/hr/leave/monitor"), []);
  if (!m.data) return <Loading />;
  return (
    <div className="stack">
      <div className="eyebrow">{t("hrt.leave_monitor")}</div>
      <Grid label={t("hrt.leave_monitor")} testid="leave-monitor" rows={m.data} cols={[["employee_no", t("hrc.employee_no"), (v, r) => `${v} · ${person(lang, r)}`], ["annualLeft", t("hrt.annual_left")],
        ["permissionLeft", t("hrt.permission_left")], ["sickUsed", t("hrt.sick_used")], ["onLeave", t("hrt.on_leave"), (v, r) => v ? `${t(`hr.leave_${v}`)} → ${day(r.backOn)}` : "—"], ["pending", t("hrt.pending")],
        ["unusedAlert", t("hrt.flags"), (v, r) => <>{v && <span className="chip warn">{t("hrt.flag_unused")}</span>}{r.exhausted && <span className="chip bad">{t("hrt.flag_exhausted")}</span>}</>]]} />
    </div>
  );
}
