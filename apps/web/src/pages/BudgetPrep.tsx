/*
 * GRP 1 – Budget preparation.
 *  - Budget Directorate: issue a call with ceilings, review submissions, enact.
 *  - Ministry budget office: draft lines within the ceiling, submit, revise when returned.
 */
import React, { useEffect, useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";

const TONE: Record<string, string> = { DRAFT: "quiet", SUBMITTED: "warn", RETURNED: "bad", APPROVED: "ok", OPEN: "warn", ENACTED: "ok" };
function BpStatus({ status }: { status: string }) {
  const { t } = useI18n();
  return <span className={`chip ${TONE[status] ?? "quiet"}`}>{t(`bp.status_${status}`)}</span>;
}

export function BudgetPrepPage({ role }: { role: string }) {
  const { t, money, day, name } = useI18n();
  const calls = useAsync(() => get<any[]>("/api/budget-calls"), []);
  const isMof = role === "BUDGET_DIRECTOR";
  const [enactRef, setEnactRef] = useState("");
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const enact = async (id: number) => {
    setError(null); setMsg(null);
    try { const r = await post<any>(`/api/budget-calls/${id}/enact`, { enactmentRef: enactRef }); setMsg(t("bp.enacted", { year: String(r.year), lines: r.lines, total: money(r.total) })); calls.reload(); }
    catch (e) { setError(e); }
  };
  return (
    <section className="view">
      <h1>{t("bp.title")}</h1>
      <p className="muted">{t("bp.help")}</p>
      {isMof && <NewCall onDone={calls.reload} />}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || calls.error} />
      {calls.loading && !calls.data ? <Loading /> : !(calls.data ?? []).length ? <p className="muted">{t("bp.no_calls")}</p> : calls.data!.map(c => {
        const ceiling = c.ministries.reduce((s: number, m: any) => s + m.ceiling, 0);
        const allApproved = c.ministries.every((m: any) => m.status === "APPROVED");
        return (
          <article key={c.id} className="panel stack" data-testid={`call-${c.year}`}>
            <div className="row-between">
              <div><b>{c.title}</b> · {t("bp.year", { year: String(c.year) })} · {t("bp.deadline", { date: day(c.deadline) })}</div>
              <BpStatus status={c.status} />
            </div>
            <div className="tbl"><table>
              <thead><tr><th>{t("bp.ministry")}</th><th className="n">{t("bp.ceiling")}</th><th className="n">{t("bp.proposed")}</th><th className="n">{t("bp.approved")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
              <tbody>{c.ministries.map((m: any) => (
                <tr key={m.ministry_id}>
                  <td>{name(m)}{m.late && <> <span className="chip bad">{t("bp.late")}</span></>}</td>
                  <td className="n">{money(m.ceiling)}</td>
                  <td className={`n ${m.proposed > m.ceiling ? "neg" : ""}`}>{money(m.proposed)}</td>
                  <td className="n">{m.approved === null ? "—" : money(m.approved)}</td>
                  <td><BpStatus status={m.status} /></td>
                  <td><button className="btn" onClick={() => go(`/budget-prep/${m.submission_id}`)}>{t("bp.open")}</button></td>
                </tr>
              ))}</tbody>
              {!isMof ? null : <tfoot><tr><th>{t("bp.total")}</th><th className="n">{money(ceiling)}</th><th></th><th></th><th></th><th></th></tr></tfoot>}
            </table></div>
            {isMof && c.status === "OPEN" && (
              <div className="row-end ctrl">
                <Field label={t("bp.enactment_ref")} hint={t("bp.enactment_hint")}><input value={enactRef} onChange={e => setEnactRef(e.target.value)} /></Field>
                <button className="btn primary" disabled={!allApproved || enactRef.trim().length < 3} onClick={() => enact(c.id)}>✒ {t("bp.enact")}</button>
              </div>
            )}
            {c.status === "ENACTED" && <div className="note ok small">{t("bp.enacted_note", { ref: c.enactment_ref, date: day(c.enacted_at) })}</div>}
          </article>
        );
      })}
    </section>
  );
}

function NewCall({ onDone }: { onDone: () => void }) {
  const { t, money, name } = useI18n();
  const mins = useAsync(() => get<any[]>("/api/budget-calls/ministries"), []);
  const next = new Date().getFullYear() + 1;
  const [f, setF] = useState({ year: String(next), title: "", deadline: "" });
  const [ceil, setCeil] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<any>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const ceilings = Object.entries(ceil).filter(([, v]) => v.trim()).map(([ministryId, v]) => ({ ministryId, amount: Number(v) }));
      await post("/api/budget-calls", { year: Number(f.year), title: f.title || t("bp.default_title", { year: String(f.year) }), deadline: f.deadline, ceilings });
      setOpen(false); onDone();
    } catch (err) { setError(err); }
  };
  if (!open) return <div className="ctrl"><button className="btn primary" onClick={() => setOpen(true)}>{t("bp.new_call")}</button></div>;
  return (
    <form className="panel form" onSubmit={submit} data-testid="new-call">
      <div className="eyebrow">{t("bp.new_call")}</div>
      <div className="grid2">
        <Field label={t("bp.year_label")}><input required inputMode="numeric" dir="ltr" value={f.year} onChange={e => setF({ ...f, year: e.target.value })} /></Field>
        <Field label={t("bp.deadline_label")}><input required type="date" value={f.deadline} onChange={e => setF({ ...f, deadline: e.target.value })} /></Field>
      </div>
      <Field label={t("bp.title_label")}><input value={f.title} placeholder={t("bp.default_title", { year: String(f.year) })} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
      <div className="tbl"><table>
        <thead><tr><th>{t("bp.ministry")}</th><th className="n">{t("bp.current_total")}</th><th>{t("bp.ceiling")}</th></tr></thead>
        <tbody>{(mins.data ?? []).map(m => (
          <tr key={m.id}><td>{name(m)}</td><td className="n">{money(m.current_total)}</td>
            <td><input aria-label={`${t("bp.ceiling")} ${name(m)}`} inputMode="decimal" dir="ltr" value={ceil[m.id] ?? ""} onChange={e => setCeil({ ...ceil, [m.id]: e.target.value })} /></td></tr>
        ))}</tbody>
      </table></div>
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("bp.issue")}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t("common.cancel")}</button></div>
    </form>
  );
}

type Row = { spendingUnitId: string; fund: string; economic: string; functional: string; programme: string; nameEn: string; nameAr: string; nameFr: string; amount: string; justification: string };
const blank = (unit = ""): Row => ({ spendingUnitId: unit, fund: "01", economic: "", functional: "", programme: "", nameEn: "", nameAr: "", nameFr: "", amount: "", justification: "" });

export function SubmissionPage({ id, role }: { id: number; role: string }) {
  const { t, money, name, num, day } = useI18n();
  const sub = useAsync(() => get<any>(`/api/budget-submissions/${id}`), [id]);
  const unitList = useAsync(() => role === "MINISTRY_APPROVER" ? get<any[]>("/api/budget-calls/units") : Promise.resolve([]), [role]);
  const [rows, setRows] = useState<Row[]>([]);
  const [approved, setApproved] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const s = sub.data;
  useEffect(() => {
    if (!s) return;
    setRows(s.lines.map((l: any) => ({ spendingUnitId: l.spending_unit_id, fund: l.fund, economic: l.economic, functional: l.functional, programme: l.programme, nameEn: l.name_en, nameAr: l.name_ar, nameFr: l.name_fr, amount: String(l.amount), justification: l.justification })));
    setApproved(Object.fromEntries(s.lines.map((l: any) => [l.id, String(l.approved_amount ?? l.amount)])));
  }, [s]);
  if (!s) return <section className="view">{sub.error ? <ErrorNote error={sub.error} /> : <Loading />}</section>;

  const draftTotal = rows.reduce((t, r) => t + (Number(r.amount) || 0), 0);
  const set = (i: number, k: keyof Row, v: string) => setRows(rows.map((r, j) => j === i ? { ...r, [k]: v } : r));
  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); sub.reload(); } catch (e) { setError(e); } };
  const save = () => act(() => post(`/api/budget-submissions/${id}/lines`, { lines: rows.map(r => ({ ...r, amount: Number(r.amount) })) }), t("bp.saved"));
  const submit = () => act(async () => { await post(`/api/budget-submissions/${id}/lines`, { lines: rows.map(r => ({ ...r, amount: Number(r.amount) })) }); await post(`/api/budget-submissions/${id}/submit`); }, t("bp.submitted"));
  const decide = (decision: string) => act(() => post(`/api/budget-submissions/${id}/decision`, { decision, reason, approved: Object.fromEntries(Object.entries(approved).map(([k, v]) => [k, Number(v)])) }), t(decision === "approve" ? "bp.approved_msg" : "bp.returned_msg"));
  const approvedTotal = Object.values(approved).reduce((t, v) => t + (Number(v) || 0), 0);
  const rowErrors: Record<string, string> = {};
  for (const e of (error?.details?.errors ?? [])) rowErrors[`${e.row}`] = (rowErrors[`${e.row}`] ? rowErrors[`${e.row}`] + "; " : "") + t(`error.${e.code}`);

  return (
    <section className="view">
      <div className="row-between">
        <h1>{t("bp.submission_title", { ministry: name(s.ministry), year: String(s.year) })}</h1>
        <div className="ctrl"><BpStatus status={s.status} />{s.signed && (s.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>)}</div>
      </div>
      <dl className="facts">
        <dt>{t("bp.ceiling")}</dt><dd><b>{money(s.ceiling)}</b></dd>
        <dt>{t("bp.proposed")}</dt><dd>{money(s.editable ? draftTotal : s.proposed)}</dd>
        <dt>{t("bp.headroom")}</dt><dd className={(s.editable ? s.ceiling - draftTotal : s.headroom) < 0 ? "neg" : ""} data-testid="headroom">{money(s.editable ? s.ceiling - draftTotal : s.headroom)}</dd>
        <dt>{t("bp.deadline_label")}</dt><dd>{day(s.deadline)}{s.late && <> <span className="chip bad">{t("bp.late")}</span></>}</dd>
        {s.decision_reason && <><dt>{t("bp.decision_reason")}</dt><dd>{s.decision_reason}</dd></>}
      </dl>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />

      {s.editable ? (
        <div className="panel stack">
          <div className="eyebrow">{t("bp.lines")}</div>
          {rows.map((r, i) => (
            <fieldset key={i} className="bp-row" data-testid={`row-${i + 1}`}>
              <legend>{t("bp.line_n", { n: i + 1 })}{rowErrors[`${i + 1}`] && <span className="neg small"> · {rowErrors[`${i + 1}`]}</span>}</legend>
              <div className="grid4">
                <Field label={t("bp.unit")}><select value={r.spendingUnitId} onChange={e => set(i, "spendingUnitId", e.target.value)}><option value="" />{(unitList.data ?? []).map(u => <option key={u.id} value={u.id}>{name(u)}</option>)}</select></Field>
                <Field label={t("bp.economic")}><input dir="ltr" inputMode="numeric" maxLength={4} value={r.economic} onChange={e => set(i, "economic", e.target.value)} /></Field>
                <Field label={t("bp.functional")}><input dir="ltr" inputMode="numeric" maxLength={4} value={r.functional} onChange={e => set(i, "functional", e.target.value)} /></Field>
                <Field label={t("bp.programme")}><input dir="ltr" value={r.programme} onChange={e => set(i, "programme", e.target.value)} /></Field>
                <Field label={t("bp.name_ar")}><input lang="ar" dir="rtl" value={r.nameAr} onChange={e => set(i, "nameAr", e.target.value)} /></Field>
                <Field label={t("bp.name_en")}><input lang="en" dir="ltr" value={r.nameEn} onChange={e => set(i, "nameEn", e.target.value)} /></Field>
                <Field label={t("bp.name_fr")}><input lang="fr" dir="ltr" value={r.nameFr} onChange={e => set(i, "nameFr", e.target.value)} /></Field>
                <Field label={t("pay.amount")}><input dir="ltr" inputMode="decimal" value={r.amount} onChange={e => set(i, "amount", e.target.value)} /></Field>
              </div>
              <Field label={t("bp.justification")}><input value={r.justification} onChange={e => set(i, "justification", e.target.value)} /></Field>
              <div className="ctrl"><button type="button" className="btn" onClick={() => setRows(rows.filter((_, j) => j !== i))}>{t("bp.remove")}</button></div>
            </fieldset>
          ))}
          <div className="ctrl">
            <button type="button" className="btn" onClick={() => setRows([...rows, blank(unitList.data?.[0]?.id)])}>{t("bp.add_line")}</button>
            <button type="button" className="btn" onClick={save}>{t("common.save")}</button>
            <button type="button" className="btn primary" onClick={submit} disabled={!rows.length}>{t("bp.submit")}</button>
          </div>
        </div>
      ) : (
        <div className="panel stack">
          <div className="tbl"><table>
            <thead><tr><th>{t("bp.unit")}</th><th>{t("bp.economic")}</th><th>{t("bp.line_name")}</th><th className="n">{t("bp.current")}</th><th className="n">{t("bp.proposed")}</th><th className="n">{t("bp.change")}</th><th className="n">{t("bp.approved")}</th></tr></thead>
            <tbody>{s.lines.map((l: any) => {
              const change = l.current_allotment ? (l.amount - l.current_allotment) / l.current_allotment : null;
              return (
                <tr key={l.id}>
                  <td>{name(l.unit)}</td><td className="mono">{l.economic}</td>
                  <td>{name(l)}<div className="small muted">{l.justification}</div></td>
                  <td className="n">{l.current_allotment === null ? "—" : money(l.current_allotment)}</td>
                  <td className="n">{money(l.amount)}</td>
                  <td className="n">{change === null ? t("bp.new_line") : `${change >= 0 ? "+" : ""}${num(change * 100, 1)}%`}</td>
                  <td className="n">{s.reviewable
                    ? <input aria-label={`${t("bp.approved")} ${l.economic}`} className="n" dir="ltr" inputMode="decimal" value={approved[l.id] ?? ""} onChange={e => setApproved({ ...approved, [l.id]: e.target.value })} />
                    : l.approved_amount === null ? "—" : money(l.approved_amount)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          {s.reviewable && <>
            <div className="small muted">{t("bp.approved_total", { total: money(approvedTotal), ceiling: money(s.ceiling) })}</div>
            <Field label={t("bp.decision_reason")} hint={t("bp.reason_hint")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>
            <div className="ctrl">
              <button className="btn primary" onClick={() => decide("approve")}>✒ {t("bp.approve")}</button>
              <button className="btn danger" onClick={() => decide("return")}>{t("bp.return")}</button>
            </div>
          </>}
        </div>
      )}
      <div className="ctrl"><button className="btn" onClick={() => go("/budget-prep")}>{t("bp.back")}</button></div>
    </section>
  );
}
