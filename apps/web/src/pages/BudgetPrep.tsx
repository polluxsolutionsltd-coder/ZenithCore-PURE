/*
 * GRP 1 – Budget preparation.
 *  - Budget Directorate: issue a call with ceilings, review submissions, enact.
 *  - Ministry budget office: draft lines within the ceiling, submit, revise when returned.
 *  - Three-year calls (MTEF): fiscal framework, ceilings and amounts for the budget year
 *    and the two outer years, forward estimates as the next round's baseline.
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
              <div><b>{c.title}</b> · {t("bp.year", { year: String(c.year) })} · {t("bp.deadline", { date: day(c.deadline) })}
                {c.mtef && <> <span className="chip">{t("mtef.three_year", { from: String(c.year), to: String(c.year + 2) })}</span></>}</div>
              <div className="ctrl">{c.mtef && <button className="btn small" onClick={() => go(`/budget-prep/mtef/${c.id}`)}>{t("mtef.report")}</button>}<BpStatus status={c.status} /></div>
            </div>
            {c.mtef && <FrameworkPanel call={c} isMof={isMof} onDone={calls.reload} />}
            <div className="tbl"><table>
              <thead><tr><th>{t("bp.ministry")}</th><th className="n">{t("bp.ceiling")}</th><th className="n">{t("bp.proposed")}</th><th className="n">{t("bp.approved")}</th>
                {c.mtef && [1, 2].map(k => <th key={k} className="n">{t("mtef.year_col", { year: String(c.year + k) })}</th>)}<th>{t("pay.status")}</th><th></th></tr></thead>
              <tbody>{c.ministries.map((m: any) => (
                <tr key={m.ministry_id}>
                  <td>{name(m)}{m.late && <> <span className="chip bad">{t("bp.late")}</span></>}</td>
                  <td className="n">{money(m.ceiling)}</td>
                  <td className={`n ${m.proposed > m.ceiling ? "neg" : ""}`}>{money(m.proposed)}</td>
                  <td className="n">{m.approved === null ? "—" : money(m.approved)}</td>
                  {c.mtef && [["y2", m.ceiling_y2], ["y3", m.ceiling_y3]].map(([k, ce]) => {
                    const v = m[`approved_${k}`] ?? m[`proposed_${k}`] ?? 0;
                    return <td key={k} className={`n ${v > ce ? "neg" : ""}`}>{money(v)}<div className="small muted">{t("mtef.of_ceiling", { ceiling: money(ce) })}</div></td>;
                  })}
                  <td><BpStatus status={m.status} /></td>
                  <td><button className="btn" onClick={() => go(`/budget-prep/${m.submission_id}`)}>{t("bp.open")}</button></td>
                </tr>
              ))}</tbody>
              {!isMof ? null : <tfoot><tr><th>{t("bp.total")}</th><th className="n">{money(ceiling)}</th><th></th><th></th>{c.mtef && <><th></th><th></th></>}<th></th><th></th></tr></tfoot>}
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
  const [outer, setOuter] = useState<Record<string, { y2: string; y3: string }>>({});
  const [mtef, setMtef] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<any>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const ceilings = Object.entries(ceil).filter(([, v]) => v.trim()).map(([ministryId, v]) => ({ ministryId, amount: Number(v) }));
      const outerCeilings = mtef ? ceilings.map(c => ({ ministryId: c.ministryId, y2: Number(outer[c.ministryId]?.y2), y3: Number(outer[c.ministryId]?.y3) })) : [];
      await post("/api/budget-calls", { year: Number(f.year), title: f.title || t("bp.default_title", { year: String(f.year) }), deadline: f.deadline, ceilings, outerCeilings });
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
      <label className="check"><input type="checkbox" checked={mtef} onChange={e => setMtef(e.target.checked)} data-testid="mtef-toggle" /> {t("mtef.toggle", { from: f.year, to: String(Number(f.year) + 2) })}</label>
      <div className="tbl"><table>
        <thead><tr><th>{t("bp.ministry")}</th><th className="n">{t("bp.current_total")}</th><th>{mtef ? t("mtef.ceiling_year", { year: f.year }) : t("bp.ceiling")}</th>
          {mtef && [1, 2].map(k => <th key={k}>{t("mtef.ceiling_year", { year: String(Number(f.year) + k) })}</th>)}</tr></thead>
        <tbody>{(mins.data ?? []).map(m => (
          <tr key={m.id}><td>{name(m)}</td><td className="n">{money(m.current_total)}</td>
            <td><input aria-label={`${t("bp.ceiling")} ${name(m)}`} inputMode="decimal" dir="ltr" value={ceil[m.id] ?? ""} onChange={e => setCeil({ ...ceil, [m.id]: e.target.value })} /></td>
            {mtef && (["y2", "y3"] as const).map((k, i) => <td key={k}><input aria-label={`${t("mtef.ceiling_year", { year: String(Number(f.year) + i + 1) })} ${name(m)}`} inputMode="decimal" dir="ltr"
              value={outer[m.id]?.[k] ?? ""} onChange={e => setOuter({ ...outer, [m.id]: { y2: outer[m.id]?.y2 ?? "", y3: outer[m.id]?.y3 ?? "", [k]: e.target.value } })} /></td>)}</tr>
        ))}</tbody>
      </table></div>
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("bp.issue")}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t("common.cancel")}</button></div>
    </form>
  );
}

type Row = { spendingUnitId: string; fund: string; economic: string; functional: string; programme: string; nameEn: string; nameAr: string; nameFr: string; amount: string; amountY2: string; amountY3: string; justification: string };
const blank = (unit = ""): Row => ({ spendingUnitId: unit, fund: "01", economic: "", functional: "", programme: "", nameEn: "", nameAr: "", nameFr: "", amount: "", amountY2: "", amountY3: "", justification: "" });

export function SubmissionPage({ id, role }: { id: number; role: string }) {
  const { t, money, name, num, day } = useI18n();
  const sub = useAsync(() => get<any>(`/api/budget-submissions/${id}`), [id]);
  const unitList = useAsync(() => role === "MINISTRY_APPROVER" ? get<any[]>("/api/budget-calls/units") : Promise.resolve([]), [role]);
  const [rows, setRows] = useState<Row[]>([]);
  const [approved, setApproved] = useState<Record<string, string>>({});
  const [approvedY2, setApprovedY2] = useState<Record<string, string>>({});
  const [approvedY3, setApprovedY3] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const s = sub.data;
  useEffect(() => {
    if (!s) return;
    setRows(s.lines.map((l: any) => ({ spendingUnitId: l.spending_unit_id, fund: l.fund, economic: l.economic, functional: l.functional, programme: l.programme, nameEn: l.name_en, nameAr: l.name_ar, nameFr: l.name_fr, amount: String(l.amount),
      amountY2: l.amount_y2 === null ? "" : String(l.amount_y2), amountY3: l.amount_y3 === null ? "" : String(l.amount_y3), justification: l.justification })));
    setApproved(Object.fromEntries(s.lines.map((l: any) => [l.id, String(l.approved_amount ?? l.amount)])));
    setApprovedY2(Object.fromEntries(s.lines.map((l: any) => [l.id, String(l.approved_y2 ?? l.amount_y2 ?? 0)])));
    setApprovedY3(Object.fromEntries(s.lines.map((l: any) => [l.id, String(l.approved_y3 ?? l.amount_y3 ?? 0)])));
  }, [s]);
  if (!s) return <section className="view">{sub.error ? <ErrorNote error={sub.error} /> : <Loading />}</section>;

  const draftTotal = rows.reduce((t, r) => t + (Number(r.amount) || 0), 0);
  const set = (i: number, k: keyof Row, v: string) => setRows(rows.map((r, j) => j === i ? { ...r, [k]: v } : r));
  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); sub.reload(); } catch (e) { setError(e); } };
  const payload = () => rows.map(r => ({ ...r, amount: Number(r.amount), amountY2: s.mtef ? (r.amountY2 === "" ? undefined : Number(r.amountY2)) : undefined, amountY3: s.mtef ? (r.amountY3 === "" ? undefined : Number(r.amountY3)) : undefined }));
  const save = () => act(() => post(`/api/budget-submissions/${id}/lines`, { lines: payload() }), t("bp.saved"));
  const submit = () => act(async () => { await post(`/api/budget-submissions/${id}/lines`, { lines: payload() }); await post(`/api/budget-submissions/${id}/submit`); }, t("bp.submitted"));
  const prefill = () => act(() => post(`/api/budget-submissions/${id}/prefill`), t("mtef.prefilled"));
  const nums = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Number(v)]));
  const decide = (decision: string) => act(() => post(`/api/budget-submissions/${id}/decision`, { decision, reason, approved: nums(approved), ...(s.mtef ? { approvedY2: nums(approvedY2), approvedY3: nums(approvedY3) } : {}) }), t(decision === "approve" ? "bp.approved_msg" : "bp.returned_msg"));
  const sumOf = (k: "amountY2" | "amountY3") => rows.reduce((t, r) => t + (Number(r[k]) || 0), 0);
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
        {s.mtef && ([["y2", 1, "amountY2"], ["y3", 2, "amountY3"]] as const).map(([k, n, f]) => {
          const used = s.editable ? sumOf(f) : s[`proposed_${k}`];
          return <React.Fragment key={k}><dt>{t("mtef.ceiling_year", { year: String(s.year + n) })}</dt>
            <dd>{money(s[`ceiling_${k}`])} · <span className={used > s[`ceiling_${k}`] ? "neg" : ""} data-testid={`headroom-${k}`}>{t("mtef.headroom", { amount: money(s[`ceiling_${k}`] - used) })}</span></dd></React.Fragment>;
        })}
        <dt>{t("bp.deadline_label")}</dt><dd>{day(s.deadline)}{s.late && <> <span className="chip bad">{t("bp.late")}</span></>}</dd>
        {s.decision_reason && <><dt>{t("bp.decision_reason")}</dt><dd>{s.decision_reason}</dd></>}
      </dl>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />

      {s.editable ? (
        <div className="panel stack">
          <div className="eyebrow">{t("bp.lines")}</div>
          {!rows.length && s.baselineLines > 0 && <div className="note row-between"><span>{t("mtef.baseline_available", { n: s.baselineLines })}</span><button type="button" className="btn" onClick={prefill} data-testid="prefill">{t("mtef.prefill")}</button></div>}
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
                <Field label={s.mtef ? t("mtef.amount_year", { year: String(s.year) }) : t("pay.amount")}><input dir="ltr" inputMode="decimal" value={r.amount} onChange={e => set(i, "amount", e.target.value)} /></Field>
                {s.mtef && <>
                  <Field label={t("mtef.amount_year", { year: String(s.year + 1) })}><input dir="ltr" inputMode="decimal" value={r.amountY2} onChange={e => set(i, "amountY2", e.target.value)} /></Field>
                  <Field label={t("mtef.amount_year", { year: String(s.year + 2) })}><input dir="ltr" inputMode="decimal" value={r.amountY3} onChange={e => set(i, "amountY3", e.target.value)} /></Field>
                  {s.lines[i]?.baseline !== null && s.lines[i]?.baseline !== undefined && <div className="small muted">{t("mtef.baseline_line", { amount: money(s.lines[i].baseline) })}</div>}
                </>}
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
            <thead><tr><th>{t("bp.unit")}</th><th>{t("bp.economic")}</th><th>{t("bp.line_name")}</th><th className="n">{t("bp.current")}</th><th className="n">{t("bp.proposed")}</th><th className="n">{t("bp.change")}</th><th className="n">{t("bp.approved")}</th>
              {s.mtef && [1, 2].map(k => <th key={k} className="n">{t("mtef.year_col", { year: String(s.year + k) })}</th>)}</tr></thead>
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
                  {s.mtef && ([["y2", approvedY2, setApprovedY2, s.year + 1], ["y3", approvedY3, setApprovedY3, s.year + 2]] as const).map(([k, st, setSt, yr]) => (
                    <td key={k} className="n">{s.reviewable
                      ? <><input aria-label={`${t("mtef.year_col", { year: String(yr) })} ${l.economic}`} className="n" dir="ltr" inputMode="decimal" value={st[l.id] ?? ""} onChange={e => setSt({ ...st, [l.id]: e.target.value })} /><div className="small muted">{t("mtef.proposed_short", { amount: money(l[`amount_${k}`] ?? 0) })}</div></>
                      : <>{money(l[`approved_${k}`] ?? l[`amount_${k}`] ?? 0)}{l[`approved_${k}`] !== null && l[`approved_${k}`] !== l[`amount_${k}`] && <div className="small muted">{t("mtef.proposed_short", { amount: money(l[`amount_${k}`] ?? 0) })}</div>}</>}</td>
                  ))}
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

/* ---------------- Three-year budget: fiscal framework and report ---------------- */

function FrameworkPanel({ call, isMof, onDone }: { call: any; isMof: boolean; onDone: () => void }) {
  const { t, money, num, day, name } = useI18n();
  const f = call.framework;
  const years = [call.year, call.year + 1, call.year + 2];
  const init = () => Object.fromEntries(years.map(y => { const r = f?.years.find((x: any) => x.year === y); return [y, { revenue: r ? String(r.revenue) : "", expenditure: r ? String(r.expenditure) : "", gdp: r?.gdp ? String(r.gdp) : "", inflation: r?.inflation ?? "", exchangeRate: r?.exchange_rate ? String(r.exchange_rate) : "" }]; }));
  const [form, setForm] = useState<Record<number, any>>(init);
  const [editing, setEditing] = useState(false);
  const [ref, setRef] = useState("");
  const [error, setError] = useState<any>(null);
  const editable = isMof && f?.status === "DRAFT" && call.status === "OPEN";
  const act = async (fn: () => Promise<any>) => { setError(null); try { await fn(); setEditing(false); onDone(); } catch (e) { setError(e); } };
  const save = () => act(() => post(`/api/budget-calls/${call.id}/framework`, { years: years.map(y => ({ year: y, revenue: Number(form[y].revenue), expenditure: Number(form[y].expenditure),
    gdp: form[y].gdp ? Number(form[y].gdp) : null, inflation: form[y].inflation === "" ? null : Number(form[y].inflation), exchangeRate: form[y].exchangeRate ? Number(form[y].exchangeRate) : null })) }));
  const rows: [string, (y: any) => React.ReactNode][] = [
    ["mtef.revenue", y => money(y.revenue)], ["mtef.expenditure", y => money(y.expenditure)],
    ["mtef.balance", y => <span className={y.balance < 0 ? "neg" : ""}>{money(y.balance)}{y.balancePctGdp !== null && <span className="small muted"> ({num(y.balancePctGdp, 1)}% {t("mtef.of_gdp")})</span>}</span>],
    ["mtef.ceilings_total", y => money(y.ceilings ?? 0)],
    ["mtef.unallocated", y => <span className={y.unallocated < 0 ? "neg" : ""}>{money(y.unallocated)}</span>],
    ["mtef.gdp", y => y.gdp ? money(y.gdp) : "—"], ["mtef.inflation", y => y.inflation === null ? "—" : `${num(y.inflation, 1)}%`], ["mtef.exchange_rate", y => y.exchange_rate ? num(y.exchange_rate, 2) : "—"],
  ];
  return (
    <div className="stack" data-testid={`framework-${call.year}`}>
      <div className="row-between">
        <div className="eyebrow">{t("mtef.framework")}</div>
        <div className="ctrl">{f?.status === "APPROVED"
          ? <><span className="chip ok">✓ {t("mtef.approved_ref", { ref: f.approval_ref, date: day(f.approved_at) })}</span>{f.signatureValid && <span className="chip ok">✓ {t("sig.valid")}</span>}</>
          : <span className="chip warn">{t("mtef.framework_draft")}</span>}</div>
      </div>
      {f?.years.length === 3 && !editing ? (
        <div className="tbl"><table data-testid="framework-table">
          <thead><tr><th></th>{f.years.map((y: any) => <th key={y.year} className="n">{String(y.year)}</th>)}</tr></thead>
          <tbody>{rows.map(([k, fn]) => <tr key={k}><td>{t(k)}</td>{f.years.map((y: any) => <td key={y.year} className="n">{fn(y)}</td>)}</tr>)}</tbody>
        </table></div>
      ) : !editable ? <p className="small muted">{t("mtef.framework_pending")}</p> : null}
      {editable && editing && (
        <div className="tbl"><table data-testid="framework-form">
          <thead><tr><th></th>{years.map(y => <th key={y}>{String(y)}</th>)}</tr></thead>
          <tbody>{([["revenue", "mtef.revenue"], ["expenditure", "mtef.expenditure"], ["gdp", "mtef.gdp"], ["inflation", "mtef.inflation"], ["exchangeRate", "mtef.exchange_rate"]] as const).map(([k, l]) => (
            <tr key={k}><td>{t(l)}</td>{years.map(y => <td key={y}><input aria-label={`${t(l)} ${y}`} dir="ltr" inputMode="decimal" value={form[y][k]} onChange={e => setForm({ ...form, [y]: { ...form[y], [k]: e.target.value } })} /></td>)}</tr>
          ))}</tbody>
        </table></div>
      )}
      <ErrorNote error={error} />
      {editable && <div className="row-end ctrl">
        {editing ? <><button className="btn primary" onClick={save}>{t("common.save")}</button><button className="btn" onClick={() => { setEditing(false); setForm(init()); }}>{t("common.cancel")}</button></>
          : <button className="btn" onClick={() => setEditing(true)}>{t(f?.years.length ? "mtef.edit_framework" : "mtef.set_framework")}</button>}
        {!editing && f?.years.length === 3 && <>
          <Field label={t("mtef.approval_ref")} hint={t("mtef.approval_hint")}><input value={ref} onChange={e => setRef(e.target.value)} /></Field>
          <button className="btn primary" disabled={ref.trim().length < 3} onClick={() => act(() => post(`/api/budget-calls/${call.id}/framework/approve`, { approvalRef: ref }))}>✒ {t("mtef.approve_framework")}</button>
        </>}
      </div>}
      {f?.note && <p className="small muted">{f.note}</p>}
    </div>
  );
}

export function MtefReportPage({ id }: { id: number }) {
  const { t, money, name, num } = useI18n();
  const r = useAsync(() => get<any>(`/api/budget-calls/${id}/mtef`), [id]);
  if (!r.data) return <section className="view">{r.error ? <ErrorNote error={r.error} /> : <Loading />}</section>;
  const d = r.data, years: number[] = d.years;
  const pick = (m: any, k: string) => m[`approved${k}`] ?? m[`proposed${k}`] ?? 0;
  const Breakdown = ({ title, rows, testid }: { title: string; rows: any[]; testid: string }) => (
    <div className="panel stack"><div className="eyebrow">{title}</div>
      <div className="tbl" tabIndex={0} role="region" aria-label={title}><table data-testid={testid}>
        <thead><tr><th>{t("gfs.code")}</th><th>{t("gfs.item")}</th>{years.map(y => <th key={y} className="n">{String(y)}</th>)}</tr></thead>
        <tbody>{rows.map(x => <tr key={x.code}><td className="mono">{x.code === "?" ? "—" : x.code}</td><td>{x.en ? name(x, "") : t("gfs.unmapped")}</td>{x.values.map((v: number, i: number) => <td key={i} className="n">{money(v)}</td>)}</tr>)}</tbody>
        <tfoot><tr><th></th><th>{t("gfs.total")}</th>{years.map((_, i) => <th key={i} className="n">{money(rows.reduce((s, x) => s + x.values[i], 0))}</th>)}</tr></tfoot>
      </table></div></div>
  );
  return (
    <section className="view">
      <h1>{t("mtef.report_title", { from: String(years[0]), to: String(years[2]) })}</h1>
      <p className="muted">{d.call.title} · {t("mtef.report_help")}</p>
      {d.framework && <div className="panel"><FrameworkPanel call={{ ...d.call, framework: d.framework }} isMof={false} onDone={() => r.reload()} /></div>}
      <div className="panel stack">
        <div className="eyebrow">{t("mtef.by_ministry")}</div>
        <div className="tbl" tabIndex={0} role="region" aria-label={t("mtef.by_ministry")}><table data-testid="mtef-ministries">
          <thead><tr><th>{t("bp.ministry")}</th>{years.map(y => <th key={y} className="n">{String(y)}</th>)}<th className="n">{t("mtef.previous_estimate", { year: String(years[0]) })}</th><th className="n">{t("mtef.change")}</th><th>{t("pay.status")}</th></tr></thead>
          <tbody>{d.ministries.map((m: any) => (
            <tr key={m.ministry_id}>
              <td>{name(m)}</td>
              {[["", m.ceiling], ["_y2", m.ceiling_y2], ["_y3", m.ceiling_y3]].map(([k, ce]: any) => <td key={k} className="n">{money(pick(m, k))}<div className="small muted">{t("mtef.of_ceiling", { ceiling: ce === null ? "—" : money(ce) })}</div></td>)}
              <td className="n">{m.previous_estimate === null ? "—" : money(m.previous_estimate)}</td>
              <td className={`n ${m.change_vs_estimate > 0 ? "neg" : ""}`}>{m.change_vs_estimate === null ? t("mtef.no_estimate") : `${m.change_vs_estimate > 0 ? "+" : ""}${money(m.change_vs_estimate)} (${num(m.change_pct, 1)}%)`}</td>
              <td><BpStatus status={m.status} /></td>
            </tr>
          ))}</tbody>
        </table></div>
        <p className="small muted">{t("mtef.change_note")}</p>
      </div>
      <Breakdown title={t("mtef.by_economic")} rows={d.economic} testid="mtef-economic" />
      <Breakdown title={t("mtef.by_function")} rows={d.functional} testid="mtef-functional" />
      <div className="ctrl"><button className="btn" onClick={() => go("/budget-prep")}>{t("bp.back")}</button></div>
    </section>
  );
}
