/*
 * FMIS 6 – debt and aid management: the register (loans, on-lent loans, guarantees, grants,
 * loans given by the government, securities), disbursements, debt service paid through the
 * Treasury, guarantees and calls, loans given and their invoices, aid, receivables, analysis,
 * reports, ad-hoc queries, budget proposals and set-up.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";

const ALL = ["overview", "register", "service", "guarantees", "lending", "aid", "receivables", "analysis", "reports", "query", "budget", "setup"] as const;
const BY_ROLE: Record<string, readonly string[]> = {
  DEBT_OFFICER: ALL,
  TREASURY_HQ: ["overview", "service", "register", "guarantees", "reports"],
  BUDGET_DIRECTOR: ["overview", "budget", "analysis", "reports", "query"],
};
const today = () => new Date().toISOString().slice(0, 10);
const Y = new Date().getUTCFullYear();
const tone = (s: string) => ["VALIDATED", "PAID", "SETTLED", "AUTHORISED", "RECEIVED", "ACCEPTED", "VERIFIED", "FULLY_DISBURSED", "RECORDED"].includes(s) ? "ok"
  : ["CANCELLED", "REJECTED", "DECLINED", "OVERDUE", "WRITTEN_OFF", "REVERSED", "SEND_FAILED", "RETURNED"].includes(s) ? "bad" : "warn";
const KINDS = ["BUDGET_LOAN", "ON_LENDING", "GUARANTEE", "GRANT", "GOVERNMENT_LOAN", "SECURITY"];

function useAct(after: () => void) {
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok?: (r: any) => string) => {
    setError(null); setMsg(null);
    try { const r = await fn(); if (ok) setMsg(ok(r)); after(); return r; } catch (e) { setError(e); }
  };
  const notes = <><ErrorNote error={error} />{msg && <div className="note ok" role="status">{msg}</div>}</>;
  return { act, notes };
}

/** A table of report rows: known columns translated, numbers formatted. */
function Rows({ rows, testid }: { rows: any[]; testid?: string }) {
  const { t, num } = useI18n();
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const label = (c: string) => { const s = t(`dc.${c}`); return s === `dc.${c}` ? c : s; };
  const plain = (c: string) => ["year", "rev_no", "myear"].includes(c) || c.endsWith("_no");
  const cell = (v: any, c = "") => typeof v === "number" && !plain(c) ? num(v, 2) : typeof v === "boolean" ? (v ? "✓" : "—") : v === null || v === undefined ? "—" : String(v);
  if (!rows.length) return <div className="small muted">{t("debt.no_rows")}</div>;
  return <div className="tbl" tabIndex={0} role="region" aria-label={t("debt.table")}><table data-testid={testid}>
    <thead><tr>{cols.map(c => <th key={c} className="small">{label(c)}</th>)}</tr></thead>
    <tbody>{rows.map((r, k) => <tr key={k}>{cols.map(c => <td key={c} className={typeof r[c] === "number" ? "n small" : "small"}>{cell(r[c], c)}</td>)}</tr>)}</tbody>
  </table></div>;
}

export function DebtPage({ role }: { role: string }) {
  const { t } = useI18n();
  const tabs = BY_ROLE[role] ?? ALL;
  const [tab, setTab] = useState<string>(tabs[0]);
  return (
    <section className="view">
      <h1>{t("debt.title")}</h1>
      <p className="muted">{t("debt.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`debt.tab_${k}`)}</button>)}
      </div>
      {tab === "overview" && <Overview />}
      {tab === "register" && <Register role={role} />}
      {tab === "service" && <Service role={role} />}
      {tab === "guarantees" && <Guarantees role={role} />}
      {tab === "lending" && <Lending role={role} />}
      {tab === "aid" && <Aid role={role} />}
      {tab === "receivables" && <Receivables role={role} />}
      {tab === "analysis" && <Analysis />}
      {tab === "reports" && <Reports />}
      {tab === "query" && <Query />}
      {tab === "budget" && <Budget role={role} />}
      {tab === "setup" && <Setup role={role} />}
    </section>
  );
}

/* ---------------- overview ---------------- */

function Overview() {
  const { t, money, num } = useI18n();
  const o = useAsync(() => get<any>("/api/debt/overview"), []);
  if (!o.data) return <><ErrorNote error={o.error} /><Loading /></>;
  const x = o.data;
  return (
    <div className="stack">
      <div className="kpis" data-testid="debt-overview">
        <div className="kpi"><span>{t("debt.stock")}</span><b>{money(x.stock)}</b><small>{t("debt.of_which_external", { amount: money(x.external) })}</small></div>
        <div className="kpi"><span>{t("debt.undisbursed")}</span><b>{money(x.undisbursed)}</b></div>
        <div className="kpi"><span>{t("debt.contingent")}</span><b>{money(x.contingent)}</b><small>{t("debt.contingent_note")}</small></div>
        <div className="kpi"><span>{t("debt.loans_given")}</span><b>{money(x.loansGiven)}</b></div>
        <div className="kpi"><span>{t("debt.due_30")}</span><b>{money(x.dueNext30Days)}</b><small>{t("debt.overdue_n", { n: x.overdue })}</small></div>
        <div className="kpi"><span>{t("debt.debt_to_gdp")}</span><b>{x.debtToGdp == null ? "—" : `${num(x.debtToGdp, 2)}%`}</b><small>{t("debt.sample_macro")}</small></div>
      </div>
      <ul className="small">
        <li>{t("debt.todo_validate", { n: x.to_validate })}</li>
        <li>{t("debt.todo_authorise", { n: x.to_authorise })}</li>
        <li>{t("debt.todo_send", { n: x.to_send })}</li>
        <li>{t("debt.todo_calls", { n: x.calls_to_verify })}</li>
        <li>{t("debt.todo_proposals", { n: x.proposals_open })}</li>
      </ul>
    </div>
  );
}

/* ---------------- register ---------------- */

function Register({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const [kind, setKind] = useState("");
  const list = useAsync(() => get<any[]>(`/api/debt/instruments${kind ? `?kind=${kind}` : ""}`), [kind]);
  const [sel, setSel] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const officer = role === "DEBT_OFFICER";
  return (
    <div className="stack">
      <div className="ctrl">
        <select aria-label={t("debt.kind")} value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">{t("debt.all_kinds")}</option>{KINDS.map(k => <option key={k} value={k}>{t(`debt.k_${k}`)}</option>)}
        </select>
        {officer && <button className="btn primary" onClick={() => setAdding(!adding)}>{t("debt.new_agreement")}</button>}
      </div>
      {adding && <NewAgreement onDone={id => { setAdding(false); list.reload(); setSel(id); }} />}
      <ErrorNote error={list.error} />
      <div className="tbl"><table data-testid="debt-instruments">
        <thead><tr><th>{t("debt.borrower_no")}</th><th>{t("debt.kind")}</th><th>{t("debt.lender")}</th><th>{t("debt.purpose")}</th><th>{t("debt.signed_on")}</th>
          <th className="n">{t("debt.amount")}</th><th className="n">{t("debt.outstanding")}</th><th>{t("debt.status")}</th></tr></thead>
        <tbody>{(list.data ?? []).map(i => (
          <tr key={i.id} className={`clickable ${sel === i.id ? "selected" : ""}`} onClick={() => setSel(i.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(i.id)}>
            <td className="mono small">{i.borrower_no}</td><td>{t(`debt.k_${i.kind}`)}</td><td className="small">{i.lender_name ?? i.beneficiary ?? "—"}</td><td className="small">{i.purpose}</td>
            <td>{day(i.signed_on)}</td><td className="n">{money(i.amount, i.currency)}</td><td className="n">{money(i.outstanding, i.currency)}</td>
            <td><span className={`chip ${tone(i.status)}`}>{t(`debt.st_${i.status}`)}</span></td></tr>
        ))}</tbody>
      </table></div>
      {sel && <Instrument id={sel} role={role} onChange={list.reload} />}
    </div>
  );
}

function NewAgreement({ onDone }: { onDone: (id: number) => void }) {
  const { t, name } = useI18n();
  const lenders = useAsync(() => get<any[]>("/api/debt/lenders"), []);
  const ref = useAsync(() => get<any>("/api/debt/reference"), []);
  const [f, setF] = useState<Record<string, any>>({ kind: "BUDGET_LOAN", currency: "USD", signedOn: today(), borrowerName: "Ministry of Finance", trancheNo: "A", interestModel: "FIXED",
    dayCount: "30_360", repaymentMethod: "EQUAL_PRINCIPAL", frequencyMonths: "6" });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const { act, notes } = useAct(() => undefined);
  const mof = ref.data?.lines ?? [];
  const lineSel = (k: string, label: string) => <Field label={label}><select value={f[k] ?? ""} onChange={set(k)}><option value="">—</option>{mof.map((l: any) => <option key={l.id} value={l.id}>{l.id} · {name(l)}</option>)}</select></Field>;
  const submit = () => act(() => post<any>("/api/debt/instruments", {
    kind: f.kind, borrowerNo: f.borrowerNo, lenderNo: f.lenderNo || undefined, lenderCode: f.lenderCode || undefined, borrowerName: f.borrowerName, beneficiary: f.beneficiary || undefined,
    beneficiaryIban: f.beneficiaryIban || undefined, signedOn: f.signedOn, effectiveOn: f.effectiveOn || undefined, currency: f.currency, amount: Number(f.amount), sypRate: f.sypRate ? Number(f.sypRate) : undefined,
    purpose: f.purpose, economicPurpose: f.economicPurpose || undefined, receiptClass: f.receiptClass || undefined, principalLine: f.principalLine || undefined, interestLine: f.interestLine || undefined,
    feesLine: f.feesLine || undefined, guaranteedShare: f.guaranteedShare ? Number(f.guaranteedShare) : undefined, callProbability: f.callProbability ? Number(f.callProbability) : undefined,
    tranches: [{ trancheNo: f.trancheNo, commitment: Number(f.commitment || f.amount), interestModel: f.interestModel, interestRate: Number(f.interestRate || 0), baseRate: f.baseRate || undefined,
      dayCount: f.dayCount, repaymentMethod: f.repaymentMethod, firstRepayment: f.firstRepayment || undefined, instalments: f.instalments ? Number(f.instalments) : undefined, frequencyMonths: Number(f.frequencyMonths),
      disbTo: f.disbTo || undefined, fees: f.commitmentFee ? [{ name: "Commitment fee", charge: "COMMITMENT", calculation: "PCT_UNDISBURSED_PA", rate: Number(f.commitmentFee) }] : [] }],
  }), r => t("debt.recorded", { ref: r.borrowerNo })).then(r => r && onDone(r.id));
  return (
    <div className="panel form stack" data-testid="new-agreement">
      <b>{t("debt.new_agreement")}</b>
      <p className="small muted">{t("debt.new_agreement_help")}</p>
      <div className="grid2">
        <Field label={t("debt.kind")}><select value={f.kind} onChange={set("kind")}>{KINDS.map(k => <option key={k} value={k}>{t(`debt.k_${k}`)}</option>)}</select></Field>
        <Field label={t("debt.borrower_no")}><input value={f.borrowerNo ?? ""} onChange={set("borrowerNo")} /></Field>
        <Field label={t("debt.lender")}><select value={f.lenderCode ?? ""} onChange={set("lenderCode")}><option value="">—</option>{(lenders.data ?? []).map((l: any) => <option key={l.code} value={l.code}>{l.code} · {l.name}</option>)}</select></Field>
        <Field label={t("debt.lender_no")}><input value={f.lenderNo ?? ""} onChange={set("lenderNo")} /></Field>
        <Field label={t("debt.borrower")}><input value={f.borrowerName ?? ""} onChange={set("borrowerName")} /></Field>
        <Field label={t("debt.beneficiary")}><input value={f.beneficiary ?? ""} onChange={set("beneficiary")} /></Field>
        <Field label={t("debt.beneficiary_iban")}><input dir="ltr" value={f.beneficiaryIban ?? ""} onChange={set("beneficiaryIban")} /></Field>
        <Field label={t("debt.signed_on")}><input type="date" value={f.signedOn} onChange={set("signedOn")} /></Field>
        <Field label={t("debt.effective_on")}><input type="date" value={f.effectiveOn ?? ""} onChange={set("effectiveOn")} /></Field>
        <Field label={t("debt.currency")}><input dir="ltr" maxLength={3} value={f.currency} onChange={e => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
        <Field label={t("debt.amount")}><input type="number" min="0" value={f.amount ?? ""} onChange={set("amount")} /></Field>
        <Field label={t("debt.syp_rate")} hint={t("debt.syp_rate_hint")}><input type="number" min="0" step="any" value={f.sypRate ?? ""} onChange={set("sypRate")} /></Field>
        <Field label={t("debt.purpose")}><input value={f.purpose ?? ""} onChange={set("purpose")} /></Field>
        <Field label={t("debt.economic_purpose")}><input value={f.economicPurpose ?? ""} onChange={set("economicPurpose")} /></Field>
        <Field label={t("debt.receipt_class")} hint={t("debt.receipt_class_hint")}><input value={f.receiptClass ?? ""} onChange={set("receiptClass")} /></Field>
        {lineSel("principalLine", t("debt.principal_line"))}
        {lineSel("interestLine", t("debt.interest_line"))}
        {lineSel("feesLine", t("debt.fees_line"))}
        {f.kind === "GUARANTEE" && <>
          <Field label={t("debt.guaranteed_share")}><input type="number" min="0" max="1" step="0.01" value={f.guaranteedShare ?? ""} onChange={set("guaranteedShare")} /></Field>
          <Field label={t("debt.call_probability")}><input type="number" min="0" max="1" step="0.01" value={f.callProbability ?? ""} onChange={set("callProbability")} /></Field></>}
      </div>
      <div className="eyebrow">{t("debt.tranche_terms")}</div>
      <div className="grid2">
        <Field label={t("debt.tranche_no")}><input value={f.trancheNo} onChange={set("trancheNo")} /></Field>
        <Field label={t("debt.commitment")}><input type="number" min="0" value={f.commitment ?? ""} onChange={set("commitment")} placeholder={f.amount ?? ""} /></Field>
        <Field label={t("debt.interest_model")}><select value={f.interestModel} onChange={set("interestModel")}>{["FIXED", "VARIABLE", "DISBURSEMENT_RATE", "NONE"].map(k => <option key={k} value={k}>{t(`debt.im_${k}`)}</option>)}</select></Field>
        <Field label={t("debt.interest_rate")}><input type="number" min="0" step="0.01" value={f.interestRate ?? ""} onChange={set("interestRate")} /></Field>
        {f.interestModel === "VARIABLE" && <Field label={t("debt.base_rate")}><input dir="ltr" value={f.baseRate ?? ""} onChange={set("baseRate")} placeholder="SOFR_6M" /></Field>}
        <Field label={t("debt.day_count")}><select value={f.dayCount} onChange={set("dayCount")}>{["30_360", "ACT_360", "ACT_365"].map(k => <option key={k} value={k}>{k.replace("_", "/")}</option>)}</select></Field>
        <Field label={t("debt.method")}><select value={f.repaymentMethod} onChange={set("repaymentMethod")}>{["EQUAL_PRINCIPAL", "ANNUITY", "BULLET"].map(k => <option key={k} value={k}>{t(`debt.m_${k}`)}</option>)}</select></Field>
        <Field label={t("debt.first_repayment")}><input type="date" value={f.firstRepayment ?? ""} onChange={set("firstRepayment")} /></Field>
        <Field label={t("debt.instalments")}><input type="number" min="1" value={f.instalments ?? ""} onChange={set("instalments")} /></Field>
        <Field label={t("debt.frequency")}><select value={f.frequencyMonths} onChange={set("frequencyMonths")}>{["1", "3", "6", "12"].map(k => <option key={k} value={k}>{t("debt.every_n_months", { n: Number(k) })}</option>)}</select></Field>
        <Field label={t("debt.disb_to")}><input type="date" value={f.disbTo ?? ""} onChange={set("disbTo")} /></Field>
        <Field label={t("debt.commitment_fee")}><input type="number" min="0" step="0.01" value={f.commitmentFee ?? ""} onChange={set("commitmentFee")} /></Field>
      </div>
      {notes}
      <div className="row-end"><button className="btn primary" onClick={submit}>{t("debt.record")}</button></div>
    </div>
  );
}

function Instrument({ id, role, onChange }: { id: number; role: string; onChange: () => void }) {
  const { t, money, day, pct } = useI18n();
  const d = useAsync(() => get<any>(`/api/debt/instruments/${id}`), [id]);
  const { act, notes } = useAct(() => { d.reload(); onChange(); });
  const [reason, setReason] = useState("");
  const officer = role === "DEBT_OFFICER";
  if (!d.data) return <><ErrorNote error={d.error} /><Loading /></>;
  const { instrument: i, tranches, disbursements, obligations, drawdowns, revisions } = d.data;
  return (
    <div className="panel stack" data-testid="debt-instrument">
      <div className="row-between"><b><span className="mono">{i.borrower_no}</span> · {t(`debt.k_${i.kind}`)}</b><span className={`chip ${tone(i.status)}`}>{t(`debt.st_${i.status}`)}</span></div>
      <dl className="facts">
        <dt>{t("debt.lender")}</dt><dd>{i.lender_name ?? "—"} {i.lender_no && <span className="mono small">({i.lender_no})</span>}</dd>
        <dt>{t("debt.borrower")}</dt><dd>{i.borrower_name}{i.beneficiary && <> · {t("debt.beneficiary")}: {i.beneficiary}</>}</dd>
        <dt>{t("debt.amount")}</dt><dd>{money(i.amount, i.currency)} · {t("debt.at_rate", { rate: String(i.syp_rate), syp: money(i.amount_syp) })}</dd>
        <dt>{t("debt.dates")}</dt><dd>{t("debt.signed_on")} {day(i.signed_on)}{i.effective_on && <> · {t("debt.effective_on")} {day(i.effective_on)}</>}</dd>
        <dt>{t("debt.purpose")}</dt><dd>{i.purpose}{i.economic_purpose && <span className="mono small"> · {i.economic_purpose}</span>} · {t(`debt.term_${i.term}`)} · {t(`debt.res_${i.residency}`)}</dd>
        <dt>{t("debt.classifications")}</dt><dd className="mono small">{[i.receipt_class, i.principal_line, i.interest_line, i.fees_line].filter(Boolean).join(" · ") || "—"}</dd>
        {i.kind === "GUARANTEE" && <><dt>{t("debt.guaranteed_share")}</dt><dd>{pct(i.guaranteed_share)} · {t("debt.call_probability")} {pct(i.call_probability ?? 0)}</dd></>}
        <dt>{t("debt.recorded_validated")}</dt><dd className="small">{i.recorded_by} · {i.validated_by ?? "—"}</dd>
      </dl>
      {notes}
      {officer && i.status === "DRAFT" && <div className="ctrl">
        <button className="btn primary" onClick={() => act(() => post(`/api/debt/instruments/${id}/validate`, { decision: "validate" }), () => t("debt.validated"))}>{t("debt.validate")}</button>
        <input aria-label={t("debt.reason")} placeholder={t("debt.reason")} value={reason} onChange={e => setReason(e.target.value)} />
        <button className="btn" onClick={() => act(() => post(`/api/debt/instruments/${id}/validate`, { decision: "cancel", reason }))}>{t("debt.cancel_agreement")}</button>
      </div>}
      {tranches.map((tr: any) => <Tranche key={tr.id} tr={tr} inst={i} role={role} act={act} disbursements={disbursements.filter((x: any) => x.tranche_id === tr.id)} drawdowns={drawdowns.filter((x: any) => x.tranche_id === tr.id)} />)}
      <div className="eyebrow">{t("debt.obligations")}</div>
      <Obligations rows={obligations} role={role} act={act} />
      <details><summary>{t("debt.revisions")} ({revisions.length})</summary>
        <Rows rows={revisions.map((r: any) => ({ kind: r.kind, rev_no: r.rev_no, reason: r.reason, source: r.source, created_by: r.created_by }))} /></details>
      {officer && i.status === "VALIDATED" && <div className="ctrl">
        <input aria-label={t("debt.reason")} placeholder={t("debt.reason")} value={reason} onChange={e => setReason(e.target.value)} />
        <button className="btn" onClick={() => act(() => post(`/api/debt/instruments/${id}/schedule`, { reason }), r => t("debt.revised", { n: r.revision }))}>{t("debt.recalculate")}</button>
        <button className="btn" onClick={() => act(() => post(`/api/debt/instruments/${id}/close`, { closedOn: today(), note: reason }))}>{t("debt.close")}</button>
      </div>}
    </div>
  );
}

function Tranche({ tr, inst, role, act, disbursements, drawdowns }: { tr: any; inst: any; role: string; act: any; disbursements: any[]; drawdowns: any[] }) {
  const { t, money, day } = useI18n();
  const officer = role === "DEBT_OFFICER" && inst.status === "VALIDATED";
  const [f, setF] = useState<Record<string, string>>({ valueDate: today(), kind: "ADDITION", date: today() });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const credits = useAsync(() => officer ? get<any[]>("/api/debt/bank-credits") : Promise.resolve([]), [officer]);
  const lending = ["GOVERNMENT_LOAN", "ON_LENDING"].includes(inst.kind);
  return (
    <div className="panel stack" data-testid={`tranche-${tr.tranche_no}`}>
      <div className="row-between"><b>{t("debt.tranche")} {tr.tranche_no} · {money(tr.net_commitment, tr.currency)}</b><span className={`chip ${tone(tr.status)}`}>{t(`debt.ts_${tr.status}`)}</span></div>
      <div className="small">{t("debt.terms_line", { model: t(`debt.im_${tr.interest_model}`), rate: String(tr.interest_rate), base: tr.base_rate ?? "", method: t(`debt.m_${tr.repayment_method}`),
        n: tr.instalments ?? "—", every: tr.frequency_months, first: tr.first_repayment ? day(tr.first_repayment) : "—", dc: tr.day_count.replace("_", "/") })}
        {tr.special_account && <> · {t("debt.special_account")} <span className="mono">{tr.special_account}</span></>}</div>
      {tr.fees.length > 0 && <div className="small">{t("debt.fees")}: {tr.fees.map((x: any) => `${x.name} (${x.calculation === "FLAT" ? money(x.amount, tr.currency) : x.rate + "%"}${x.side === "LENDING" ? ", " + t("debt.side_LENDING") : ""})`).join(" · ")}</div>}
      {tr.reliefs.length > 0 && <div className="small">{t("debt.reliefs")}: {tr.reliefs.map((x: any) => `${t(`debt.rl_${x.kind}`)} ${day(x.date_from)}–${day(x.date_to)}`).join(" · ")}</div>}
      {tr.changes.length > 0 && <div className="small">{t("debt.changes")}: {tr.changes.map((x: any) => `${t(`debt.ch_${x.kind}`)} ${x.amount != null ? money(x.amount, tr.currency) : t(`debt.ts_${x.status}`)} (${day(x.change_date)})`).join(" · ")}</div>}
      <div className="eyebrow">{t("debt.disbursements")}</div>
      {disbursements.length === 0 ? <div className="small muted">{t("debt.none_yet")}</div> : <div className="tbl"><table>
        <thead><tr><th>{t("debt.ref")}</th><th>{t("debt.value_date")}</th><th>{t("debt.side")}</th><th className="n">{t("debt.amount")}</th><th className="n">{t("debt.amount_syp")}</th><th>{t("debt.account")}</th><th>{t("debt.status")}</th><th></th></tr></thead>
        <tbody>{disbursements.map(x => <tr key={x.id}><td className="mono small">{x.ref}</td><td>{day(x.value_date)}</td><td>{t(`debt.side_${x.side}`)}</td><td className="n">{money(x.amount, x.currency)}</td>
          <td className="n">{money(x.amount_syp)}</td><td className="mono small">{x.direct_payment ? t("debt.direct_payment") : x.special_account ?? "—"}</td>
          <td><span className={`chip ${tone(x.status)}`}>{t(`debt.ds_${x.status}`)}</span>{x.bank_line_id && <span className="chip ok">{t("debt.on_statement")}</span>}</td>
          <td>{officer && x.status === "RECORDED" && x.side === "BORROWING" && <button className="btn" onClick={() => act(() => post(`/api/debt/disbursements/${x.id}/reverse`, { reason: f.reason ?? "" }))}>{t("debt.reverse")}</button>}
            {officer && !x.bank_line_id && x.status === "RECORDED" && (credits.data ?? []).length > 0 && <select aria-label={t("debt.match_statement")} defaultValue="" onChange={e => e.target.value && act(() => post(`/api/debt/disbursements/${x.id}/match`, { lineId: Number(e.target.value) }))}>
              <option value="">{t("debt.match_statement")}</option>{(credits.data ?? []).map((l: any) => <option key={l.id} value={l.id}>{l.booking_date} · {money(l.amount)} · {l.account_id}</option>)}</select>}</td></tr>)}</tbody>
      </table></div>}
      {drawdowns.length > 0 && <div className="small">{t("debt.plan")}: {drawdowns.map((x: any) => `${day(x.due_date)} ${money(x.amount, tr.currency)}`).join(" · ")} <span className="muted">({t("debt.revision_n", { n: drawdowns[0].rev_no })})</span></div>}
      {officer && inst.kind !== "GOVERNMENT_LOAN" && <div className="ctrl" data-testid="record-disbursement">
        <input type="date" aria-label={t("debt.value_date")} value={f.valueDate} onChange={set("valueDate")} />
        <input type="number" min="0" aria-label={t("debt.amount")} placeholder={t("debt.amount")} value={f.amount ?? ""} onChange={set("amount")} />
        <input type="number" min="0" step="any" aria-label={t("debt.rate_domestic")} placeholder={t("debt.rate_domestic")} value={f.rateDomestic ?? ""} onChange={set("rateDomestic")} />
        <input aria-label={t("debt.request_no")} placeholder={t("debt.request_no")} value={f.requestNo ?? ""} onChange={set("requestNo")} />
        <label className="small"><input type="checkbox" checked={f.direct === "1"} onChange={e => setF({ ...f, direct: e.target.checked ? "1" : "" })} /> {t("debt.direct_payment")}</label>
        <button className="btn primary" onClick={() => act(() => post(`/api/debt/tranches/${tr.id}/disbursements`, { valueDate: f.valueDate, amount: Number(f.amount), rateDomestic: f.rateDomestic ? Number(f.rateDomestic) : undefined,
          requestNo: f.requestNo || undefined, directPayment: f.direct === "1" }), (r: any) => t("debt.disbursed", { ref: r.ref, syp: money(r.amountSyp) }))}>{t("debt.record_disbursement")}</button>
      </div>}
      {officer && lending && <div className="ctrl">
        <input type="number" min="0" aria-label={t("debt.lend_amount")} placeholder={t("debt.lend_amount")} value={f.lend ?? ""} onChange={set("lend")} />
        <button className="btn" onClick={() => act(() => post(`/api/debt/tranches/${tr.id}/loan-disbursement`, { amount: Number(f.lend) }), (r: any) => t("debt.request_prepared", { ref: r.ref }))}>{t("debt.disburse_to_loanee")}</button>
      </div>}
      {role === "DEBT_OFFICER" && ["DRAFT", "VALIDATED"].includes(inst.status) && <details><summary>{t("debt.amend")}</summary><div className="ctrl">
        <select aria-label={t("debt.amendment")} value={f.kind} onChange={set("kind")}>{["ADDITION", "CANCELLATION", "STATUS"].map(k => <option key={k} value={k}>{t(`debt.ch_${k}`)}</option>)}</select>
        {f.kind === "STATUS" ? <select aria-label={t("debt.status")} value={f.status ?? "SUSPENDED"} onChange={set("status")}>{["ACTIVE", "FULLY_DISBURSED", "SUSPENDED", "CANCELLED", "CLOSED"].map(k => <option key={k} value={k}>{t(`debt.ts_${k}`)}</option>)}</select>
          : <input type="number" min="0" aria-label={t("debt.amount")} placeholder={t("debt.amount")} value={f.changeAmount ?? ""} onChange={set("changeAmount")} />}
        <input type="date" aria-label={t("debt.date")} value={f.date} onChange={set("date")} />
        <input aria-label={t("debt.reason")} placeholder={t("debt.reason")} value={f.reason ?? ""} onChange={set("reason")} />
        <button className="btn" onClick={() => act(() => post(`/api/debt/tranches/${tr.id}/amend`, { kind: f.kind, amount: f.changeAmount ? Number(f.changeAmount) : undefined, status: f.status ?? "SUSPENDED", date: f.date, reason: f.reason }))}>{t("debt.save")}</button>
      </div>
      <div className="ctrl">
        <input type="date" aria-label={t("debt.plan_date")} value={f.planDate ?? ""} onChange={set("planDate")} />
        <input type="number" min="0" aria-label={t("debt.plan_amount")} placeholder={t("debt.plan_amount")} value={f.planAmount ?? ""} onChange={set("planAmount")} />
        <button className="btn" onClick={() => act(() => post(`/api/debt/instruments/${inst.id}/drawdowns`, { reason: f.reason, plan: [{ trancheId: tr.id, rows: [...drawdowns.filter((x: any) => x.due_date >= today()).map((x: any) => ({ date: x.due_date, amount: x.amount })), { date: f.planDate, amount: Number(f.planAmount) }] }] }), (r: any) => t("debt.revised", { n: r.revision }))}>{t("debt.add_to_plan")}</button>
      </div></details>}
    </div>
  );
}

function Obligations({ rows, role, act, showInstrument }: { rows: any[]; role: string; act: any; showInstrument?: boolean }) {
  const { t, money, day } = useI18n();
  const [sel, setSel] = useState<number | null>(null);
  const [f, setF] = useState<Record<string, string>>({ type: "RESCHEDULED", valueDate: today() });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const officer = role === "DEBT_OFFICER";
  const o = rows.find(x => x.id === sel);
  if (!rows.length) return <div className="small muted">{t("debt.none_yet")}</div>;
  return (
    <div className="stack">
      <div className="tbl"><table data-testid="debt-obligations">
        <thead><tr>{showInstrument && <th>{t("debt.borrower_no")}</th>}<th>{t("debt.due_date")}</th><th>{t("debt.side")}</th><th className="n">{t("debt.principal")}</th><th className="n">{t("debt.interest")}</th><th className="n">{t("debt.fees")}</th>
          <th>{t("debt.bill")}</th><th className="n">{t("debt.balance")}</th><th>{t("debt.status")}</th></tr></thead>
        <tbody>{rows.map(x => (
          <tr key={x.id} className={`clickable ${sel === x.id ? "selected" : ""}`} onClick={() => setSel(x.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(x.id)}>
            {showInstrument && <td className="mono small">{x.borrower_no}</td>}
            <td>{day(x.due_date)}</td><td className="small">{t(`debt.side_${x.side}`)}</td><td className="n">{money(x.billed_principal ?? x.principal, x.currency)}</td>
            <td className="n">{money(x.billed_interest ?? x.interest, x.currency)}{x.waived > 0 && <div className="small muted">{t("debt.waived", { amount: money(x.waived, x.currency) })}</div>}</td>
            <td className="n">{money(x.billed_fees ?? x.fees, x.currency)}</td><td className="mono small">{x.invoice_no ?? "—"}</td><td className="n">{money(x.balance, x.currency)}</td>
            <td><span className={`chip ${tone(x.status)}`}>{t(`debt.os_${x.status}`)}</span>{x.open_request && <div className="small mono">{x.open_request}</div>}</td></tr>
        ))}</tbody>
      </table></div>
      {o && officer && o.balance > 0 && <div className="panel stack" data-testid="obligation-actions">
        <b>{t("debt.obligation_of", { date: day(o.due_date), ref: o.borrower_no })}</b>
        {o.calc_note && <div className="small muted">{o.calc_note}</div>}
        {o.side === "BORROWING" && ["BUDGET_LOAN", "ON_LENDING", "SECURITY"].includes(o.kind) && !o.open_request && <div className="ctrl">
          <button className="btn primary" onClick={() => act(() => post(`/api/debt/obligations/${o.id}/payment-request`, {}), (r: any) => t("debt.request_prepared", { ref: r.ref }))}>{t("debt.request_payment")}</button></div>}
        {o.side === "BORROWING" && <div className="ctrl">
          <input aria-label={t("debt.invoice_no")} placeholder={t("debt.invoice_no")} value={f.invoiceNo ?? ""} onChange={set("invoiceNo")} />
          <input type="date" aria-label={t("debt.invoice_date")} value={f.invoiceDate ?? ""} onChange={set("invoiceDate")} />
          <input type="number" aria-label={t("debt.billed_interest")} placeholder={t("debt.billed_interest")} value={f.billedInterest ?? ""} onChange={set("billedInterest")} />
          <button className="btn" onClick={() => act(() => post(`/api/debt/obligations/${o.id}/billing`, { invoiceNo: f.invoiceNo, invoiceDate: f.invoiceDate, interest: f.billedInterest ? Number(f.billedInterest) : undefined }), (r: any) => t("debt.billing_recorded", { diff: money(r.difference, o.currency) }))}>{t("debt.record_bill")}</button>
        </div>}
        {o.side === "LENDING" && <div className="ctrl">
          <input type="number" aria-label={t("debt.amount_received")} placeholder={t("debt.amount_received")} value={f.repay ?? ""} onChange={set("repay")} />
          <input aria-label={t("debt.advice_no")} placeholder={t("debt.advice_no")} value={f.advice ?? ""} onChange={set("advice")} />
          <button className="btn primary" onClick={() => act(() => post(`/api/debt/obligations/${o.id}/repayment`, { valueDate: today(), amount: Number(f.repay), adviceNo: f.advice || undefined }), (r: any) => t("debt.repayment_recorded", { ref: r.ref }))}>{t("debt.record_repayment")}</button>
        </div>}
        <div className="ctrl">
          <select aria-label={t("debt.payment_type")} value={f.type} onChange={set("type")}>{["RESCHEDULED", "WRITTEN_OFF", ...(o.kind === "GUARANTEE" && o.side === "BORROWING" ? ["PAID"] : [])].map(k => <option key={k} value={k}>{t(`debt.pt_${k}`)}</option>)}</select>
          <input type="number" aria-label={t("debt.principal")} placeholder={t("debt.principal")} value={f.p ?? ""} onChange={set("p")} />
          <input type="number" aria-label={t("debt.interest")} placeholder={t("debt.interest")} value={f.i ?? ""} onChange={set("i")} />
          {f.type === "RESCHEDULED" && <input type="date" aria-label={t("debt.new_due_date")} value={f.newDue ?? ""} onChange={set("newDue")} />}
          <input aria-label={t("debt.reason")} placeholder={t("debt.reason")} value={f.note ?? ""} onChange={set("note")} />
          <button className="btn" onClick={() => act(() => post(`/api/debt/obligations/${o.id}/payments`, { type: f.type, valueDate: f.valueDate, principal: Number(f.p || 0), interest: Number(f.i || 0), newDueDate: f.newDue, note: f.note }))}>{t("debt.save")}</button>
        </div>
      </div>}
    </div>
  );
}

/* ---------------- debt service ---------------- */

function Service({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const reqs = useAsync(() => get<any[]>("/api/debt/payment-requests"), []);
  const due = useAsync(() => get<any[]>(`/api/debt/obligations?from=1900-01-01&to=${Y + 1}-12-31&open=1&side=BORROWING&government=1`), []);
  const { act, notes } = useAct(() => { reqs.reload(); due.reload(); });
  const [reason, setReason] = useState("");
  const [bills, setBills] = useState("");
  const hq = role === "TREASURY_HQ", officer = role === "DEBT_OFFICER";
  return (
    <div className="stack">
      {notes}
      <div className="eyebrow">{t("debt.payment_requests")}</div>
      <ErrorNote error={reqs.error} />
      <div className="tbl"><table data-testid="debt-requests">
        <thead><tr><th>{t("debt.ref")}</th><th>{t("debt.purpose_of_payment")}</th><th>{t("debt.borrower_no")}</th><th>{t("debt.beneficiary")}</th><th className="n">{t("debt.amount")}</th><th className="n">{t("debt.amount_syp")}</th>
          <th>{t("debt.prepared_decided")}</th><th>{t("debt.status")}</th><th></th></tr></thead>
        <tbody>{(reqs.data ?? []).map(r => (
          <tr key={r.id}><td className="mono small">{r.ref}</td><td className="small">{t(`debt.pp_${r.purpose}`)}{r.due_date && <div className="muted">{t("debt.due")} {day(r.due_date)}</div>}</td><td className="mono small">{r.borrower_no}</td>
            <td className="small">{r.beneficiary_name}<div className="mono muted" dir="ltr">{r.beneficiary_iban}</div></td><td className="n">{money(r.amount, r.currency)}</td><td className="n">{money(r.amount_syp)}</td>
            <td className="small">{r.prepared_by} · {r.decided_by ?? "—"}{r.decision_reason && <div className="muted">{r.decision_reason}</div>}</td>
            <td><span className={`chip ${tone(r.status)}`}>{t(`debt.rs_${r.status}`)}</span>{r.cbs_reason && <div className="small">{r.cbs_reason}</div>}</td>
            <td><div className="ctrl">
              {hq && r.status === "PREPARED" && <><button className="btn primary" onClick={() => act(() => post(`/api/debt/payment-requests/${r.id}/decision`, { decision: "authorise" }), () => t("debt.authorised", { ref: r.ref }))}>{t("debt.authorise")}</button>
                <button className="btn" onClick={() => act(() => post(`/api/debt/payment-requests/${r.id}/decision`, { decision: "decline", reason }))}>{t("debt.decline")}</button></>}
              {hq && ["AUTHORISED", "SEND_FAILED"].includes(r.status) && <button className="btn primary" onClick={() => act(() => post<any>(`/api/debt/payment-requests/${r.id}/send`, {}), (x: any) => t(`debt.sent_${x.status}`, { ref: r.ref }))}>{t("debt.send_cbs")}</button>}
              {officer && r.status === "PREPARED" && <button className="btn" onClick={() => act(() => post(`/api/debt/payment-requests/${r.id}/cancel`, { reason }))}>{t("debt.withdraw")}</button>}
            </div></td></tr>
        ))}</tbody>
      </table></div>
      {(hq || officer) && <input aria-label={t("debt.reason")} placeholder={t("debt.reason_decline")} value={reason} onChange={e => setReason(e.target.value)} />}
      <div className="eyebrow">{t("debt.due_obligations")}</div>
      {!due.data ? <Loading /> : <Obligations rows={due.data} role={role} act={act} showInstrument />}
      {officer && <div className="panel form stack">
        <b>{t("debt.import_bills")}</b><p className="small muted">{t("debt.import_bills_help")}</p>
        <textarea rows={3} dir="ltr" className="mono small" aria-label={t("debt.file_contents")} value={bills} onChange={e => setBills(e.target.value)} />
        <div className="row-end ctrl">
          <button className="btn" onClick={() => act(() => post("/api/debt/billing/import", { text: bills }), (r: any) => t("debt.bills_imported", { n: r.recorded }))}>{t("debt.import")}</button>
          <button className="btn" onClick={() => act(() => post("/api/debt/arrears", { asOf: today() }), (r: any) => t("debt.arrears_done", { n: r.registered, syp: money(r.totalSyp) }))}>{t("debt.register_arrears")}</button>
        </div>
      </div>}
    </div>
  );
}

/* ---------------- guarantees ---------------- */

function Guarantees({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const g = useAsync(() => get<any[]>("/api/debt/reports/guarantees"), []);
  const calls = useAsync(() => get<any[]>("/api/debt/calls"), []);
  const list = useAsync(() => get<any[]>("/api/debt/instruments?kind=GUARANTEE&status=VALIDATED"), []);
  const { act, notes } = useAct(() => { g.reload(); calls.reload(); });
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const officer = role === "DEBT_OFFICER";
  return (
    <div className="stack">
      <p className="small muted">{t("debt.guarantees_help")}</p>
      {notes}
      {g.data ? <Rows rows={g.data} testid="debt-guarantees" /> : <Loading />}
      <div className="eyebrow">{t("debt.calls")}</div>
      <div className="tbl"><table data-testid="debt-calls">
        <thead><tr><th>{t("debt.ref")}</th><th>{t("debt.borrower_no")}</th><th>{t("debt.beneficiary")}</th><th>{t("debt.date")}</th><th className="n">{t("debt.amount")}</th><th>{t("debt.reason")}</th><th>{t("debt.status")}</th><th></th></tr></thead>
        <tbody>{(calls.data ?? []).map(c => <tr key={c.id}><td className="mono small">{c.ref}</td><td className="mono small">{c.borrower_no}</td><td className="small">{c.beneficiary}</td><td>{day(c.requested_on)}</td>
          <td className="n">{money(c.amount, c.currency)}</td><td className="small">{c.reason}</td><td><span className={`chip ${tone(c.status)}`}>{t(`debt.cs_${c.status}`)}</span>{c.request_ref && <div className="mono small">{c.request_ref}</div>}</td>
          <td>{officer && c.status === "REQUESTED" && <div className="ctrl">
            <button className="btn primary" onClick={() => act(() => post(`/api/debt/calls/${c.id}/verify`, { decision: "verify" }), (r: any) => t("debt.call_verified", { ref: r.request }))}>{t("debt.verify")}</button>
            <button className="btn" onClick={() => act(() => post(`/api/debt/calls/${c.id}/verify`, { decision: "reject", reason: f.reason }))}>{t("debt.reject")}</button></div>}</td></tr>)}</tbody>
      </table></div>
      {officer && <div className="panel form stack">
        <b>{t("debt.record_call")}</b>
        <div className="ctrl">
          <select aria-label={t("debt.guarantee")} value={f.gid ?? ""} onChange={set("gid")}><option value="">{t("debt.guarantee")}</option>{(list.data ?? []).map((i: any) => <option key={i.id} value={i.id}>{i.borrower_no} · {i.beneficiary}</option>)}</select>
          <input type="number" min="0" aria-label={t("debt.amount")} placeholder={t("debt.amount")} value={f.amount ?? ""} onChange={set("amount")} />
          <input aria-label={t("debt.reason")} placeholder={t("debt.reason")} value={f.reason ?? ""} onChange={set("reason")} />
          <button className="btn primary" onClick={() => act(() => post(`/api/debt/instruments/${f.gid}/calls`, { requestedOn: today(), amount: Number(f.amount), reason: f.reason }), (r: any) => t("debt.call_recorded", { ref: r.ref }))}>{t("debt.record")}</button>
        </div></div>}
    </div>
  );
}

/* ---------------- loans given ---------------- */

function Lending({ role }: { role: string }) {
  const { t } = useI18n();
  const obs = useAsync(() => get<any[]>(`/api/debt/obligations?side=LENDING&open=1&to=${Y + 2}-12-31`), []);
  const rec = useAsync(() => get<any[]>("/api/debt/reports/loans_given_reconciliation"), []);
  const { act, notes } = useAct(() => { obs.reload(); rec.reload(); });
  return (
    <div className="stack">
      <p className="small muted">{t("debt.lending_help")}</p>
      {notes}
      {role === "DEBT_OFFICER" && <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/debt/invoices", { upTo: today() }), (r: any) => t("debt.invoices_issued", { n: r.issued }))}>{t("debt.issue_invoices")}</button></div>}
      {!obs.data ? <Loading /> : <Obligations rows={obs.data} role={role} act={act} showInstrument />}
      <div className="eyebrow">{t("debt.reconciliation")}</div>
      {rec.data ? <Rows rows={rec.data} testid="loans-reconciliation" /> : <Loading />}
    </div>
  );
}

/* ---------------- aid ---------------- */

function Aid({ role }: { role: string }) {
  const { t, name } = useI18n();
  const status = useAsync(() => get<any[]>("/api/debt/reports/aid_status"), []);
  const memo = useAsync(() => get<any[]>("/api/debt/aid-memo"), []);
  const assets = useAsync(() => get<any[]>("/api/debt/reports/aid_assets"), []);
  const grants = useAsync(() => get<any[]>("/api/debt/instruments?kind=GRANT"), []);
  const ref = useAsync(() => get<any>("/api/debt/reference"), []);
  const { act, notes } = useAct(() => { memo.reload(); assets.reload(); status.reload(); });
  const [f, setF] = useState<Record<string, string>>({ kind: "IN_KIND", currency: "USD", valueDate: today(), asOf: today() });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const officer = role === "DEBT_OFFICER";
  const mins = ref.data?.ministries ?? [];
  return (
    <div className="stack">
      {notes}
      <div className="eyebrow">{t("debt.aid_status")}</div>
      {status.data ? <Rows rows={status.data} testid="aid-status" /> : <Loading />}
      <div className="eyebrow">{t("debt.memo_items")}</div>
      <p className="small muted">{t("debt.memo_help")}</p>
      {memo.data ? <Rows rows={memo.data.map(m => ({ value_date: m.value_date, donor: m.donor, kind: t(`debt.mk_${m.kind}`), description: m.description, agreement: m.borrower_no, currency: m.currency, amount: m.amount, amount_syp: m.amount_syp }))} /> : <Loading />}
      {officer && <div className="ctrl">
        <input aria-label={t("debt.donor")} placeholder={t("debt.donor")} value={f.donor ?? ""} onChange={set("donor")} />
        <select aria-label={t("debt.memo_kind")} value={f.kind} onChange={set("kind")}>{["IN_KIND", "DIRECT_PAYMENT", "TECHNICAL_ASSISTANCE"].map(k => <option key={k} value={k}>{t(`debt.mk_${k}`)}</option>)}</select>
        <input aria-label={t("debt.description")} placeholder={t("debt.description")} value={f.description ?? ""} onChange={set("description")} />
        <input dir="ltr" maxLength={3} aria-label={t("debt.currency")} value={f.currency} onChange={e => setF({ ...f, currency: e.target.value.toUpperCase() })} />
        <input type="number" min="0" aria-label={t("debt.amount")} placeholder={t("debt.amount")} value={f.amount ?? ""} onChange={set("amount")} />
        <select aria-label={t("debt.agreement")} value={f.instrumentId ?? ""} onChange={set("instrumentId")}><option value="">—</option>{(grants.data ?? []).map((g: any) => <option key={g.id} value={g.id}>{g.borrower_no}</option>)}</select>
        <button className="btn" onClick={() => act(() => post("/api/debt/aid-memo", { donor: f.donor, kind: f.kind, valueDate: f.valueDate, description: f.description, currency: f.currency, amount: Number(f.amount), instrumentId: f.instrumentId ? Number(f.instrumentId) : undefined }))}>{t("debt.record")}</button>
      </div>}
      <div className="eyebrow">{t("debt.aid_assets")}</div>
      <p className="small muted">{t("debt.aid_assets_help")}</p>
      {assets.data ? <Rows rows={assets.data} /> : <Loading />}
      {officer && <div className="ctrl">
        <select aria-label={t("debt.agreement")} value={f.assetInstr ?? ""} onChange={set("assetInstr")}><option value="">{t("debt.agreement")}</option>{(grants.data ?? []).map((g: any) => <option key={g.id} value={g.id}>{g.borrower_no}</option>)}</select>
        <select aria-label={t("debt.ministry")} value={f.ministryId ?? ""} onChange={set("ministryId")}><option value="">{t("debt.ministry")}</option>{mins.map((m: any) => <option key={m.id} value={m.id}>{name(m)}</option>)}</select>
        <input type="date" aria-label={t("debt.as_of")} value={f.asOf} onChange={set("asOf")} />
        <input type="number" min="0" aria-label={t("debt.reported_value")} placeholder={t("debt.reported_value")} value={f.valueSyp ?? ""} onChange={set("valueSyp")} />
        <button className="btn" onClick={() => act(() => post("/api/debt/aid-assets", { instrumentId: Number(f.assetInstr), ministryId: f.ministryId, asOf: f.asOf, valueSyp: Number(f.valueSyp) }))}>{t("debt.record")}</button>
      </div>}
    </div>
  );
}

/* ---------------- receivables ---------------- */

function Receivables({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const r = useAsync(() => get<any[]>("/api/debt/receivables"), []);
  const { act, notes } = useAct(() => r.reload());
  return (
    <div className="stack">
      <p className="small muted">{t("debt.receivables_help")}</p>
      {notes}
      {role === "DEBT_OFFICER" && <div className="ctrl"><button className="btn primary" onClick={() => act(() => post("/api/debt/receivables/transfer", {}), (x: any) => t("debt.transferred", { n: x.transferred }))}>{t("debt.transfer_schedules")}</button></div>}
      <ErrorNote error={r.error} />
      <div className="tbl"><table data-testid="debt-receivables">
        <thead><tr><th>{t("debt.kind")}</th><th>{t("debt.due_date")}</th><th>{t("debt.borrower_no")}</th><th>{t("debt.counterparty")}</th><th>{t("debt.invoice_no")}</th><th className="n">{t("debt.amount")}</th><th className="n">{t("debt.received")}</th><th>{t("debt.status")}</th></tr></thead>
        <tbody>{(r.data ?? []).map(x => <tr key={x.id}><td className="small">{t(`debt.rk_${x.kind}`)}</td><td>{day(x.due_date)}</td><td className="mono small">{x.borrower_no}</td><td className="small">{x.counterparty}</td>
          <td className="mono small">{x.invoice_no ?? "—"}</td><td className="n">{money(x.amount, x.currency)}</td><td className="n">{money(x.received, x.currency)}</td><td><span className={`chip ${tone(x.status)}`}>{t(`debt.rcs_${x.status}`)}</span></td></tr>)}</tbody>
      </table></div>
    </div>
  );
}

/* ---------------- analysis ---------------- */

function Analysis() {
  const { t, money, num } = useI18n();
  const [year, setYear] = useState(String(Y));
  const ind = useAsync(() => get<any[]>(`/api/debt/reports/indicators?year=${year}`), [year]);
  const dsa = useAsync(() => get<any[]>("/api/debt/reports/dsa?years=10"), []);
  const [s, setS] = useState({ rateBp: "200", fxPct: "20" });
  const sens = useAsync(() => get<any>(`/api/debt/analysis/sensitivity?rateBp=${s.rateBp}&fxPct=${s.fxPct}`), [s.rateBp, s.fxPct]);
  const [nb, setNb] = useState<Record<string, string>>({ amount: "30000000", currency: "USD", rate: "1.5", years: "25", graceYears: "5", method: "EQUAL_PRINCIPAL" });
  const [res, setRes] = useState<any>(null);
  const { act, notes } = useAct(() => undefined);
  return (
    <div className="stack">
      <p className="small muted">{t("debt.analysis_help")}</p>
      <div className="ctrl"><Field label={t("debt.year")}><input type="number" value={year} onChange={e => setYear(e.target.value)} /></Field></div>
      <div className="eyebrow">{t("debt.indicators")}</div>
      {ind.data ? <div className="tbl"><table data-testid="debt-indicators"><thead><tr><th>{t("debt.indicator")}</th><th className="n">{t("debt.value")}</th><th className="n">{t("debt.limit")}</th><th>{t("debt.within")}</th></tr></thead>
        <tbody>{ind.data.map((r: any) => <tr key={r.indicator}><td className="small">{t(`debt.ind.${r.indicator}`) === `debt.ind.${r.indicator}` ? r.indicator : t(`debt.ind.${r.indicator}`)}</td><td className="n">{num(r.value, 2)}</td><td className="n">{num(r.limit, 2)}</td>
          <td>{r.within === null ? "—" : <span className={`chip ${r.within ? "ok" : "bad"}`}>{t(r.within ? "debt.within_yes" : "debt.within_no")}</span>}</td></tr>)}</tbody></table></div> : <Loading />}
      <div className="eyebrow">{t("debt.dsa")}</div>
      {dsa.data ? <Rows rows={dsa.data} testid="debt-dsa" /> : <Loading />}
      <div className="eyebrow">{t("debt.sensitivity")}</div>
      <div className="ctrl">
        <Field label={t("debt.rate_shock")}><input type="number" min="0" value={s.rateBp} onChange={e => setS({ ...s, rateBp: e.target.value })} /></Field>
        <Field label={t("debt.fx_shock")}><input type="number" min="0" value={s.fxPct} onChange={e => setS({ ...s, fxPct: e.target.value })} /></Field>
      </div>
      {sens.data ? <Rows rows={sens.data.rows} testid="debt-sensitivity" /> : <Loading />}
      <div className="eyebrow">{t("debt.new_borrowing")}</div>
      <div className="ctrl" data-testid="new-borrowing">
        {(["amount", "currency", "rate", "years", "graceYears"] as const).map(k => <Field key={k} label={t(`debt.nb_${k}`)}><input value={nb[k]} onChange={e => setNb({ ...nb, [k]: e.target.value })} /></Field>)}
        <Field label={t("debt.method")}><select value={nb.method} onChange={e => setNb({ ...nb, method: e.target.value })}>{["EQUAL_PRINCIPAL", "ANNUITY", "BULLET"].map(k => <option key={k} value={k}>{t(`debt.m_${k}`)}</option>)}</select></Field>
        <button className="btn primary" onClick={() => act(() => post<any>("/api/debt/analysis/new-borrowing", { ...nb, amount: Number(nb.amount), rate: Number(nb.rate), years: Number(nb.years), graceYears: Number(nb.graceYears) }).then(setRes))}>{t("debt.simulate")}</button>
      </div>
      {notes}
      {res && <div className="stack" data-testid="new-borrowing-result">
        <div className="kpis">
          <div className="kpi"><span>{t("debt.grant_element")}</span><b>{num(res.grantElementPct, 2)}%</b><small>{t(res.grantElementPct >= 35 ? "debt.concessional" : "debt.not_concessional")}</small></div>
          <div className="kpi"><span>{t("debt.present_value")}</span><b>{money(res.presentValue, res.scenario.currency)}</b></div>
          <div className="kpi"><span>{t("debt.debt_to_gdp")}</span><b>{num(res.before.debtToGdp, 2)}% → {num(res.after?.debtToGdp, 2)}%</b></div>
          <div className="kpi"><span>{t("debt.fx_share")}</span><b>{num(res.before.fxShare, 1)}% → {num(res.after?.fxShare, 1)}%</b></div>
        </div>
        <Rows rows={res.rows} />
      </div>}
    </div>
  );
}

/* ---------------- reports ---------------- */

function Reports() {
  const { t } = useI18n();
  const list = useAsync(() => get<any[]>("/api/debt/reports"), []);
  const [key, setKey] = useState("portfolio");
  const [p, setP] = useState<Record<string, string>>({ year: String(Y), years: "10", group: "currency", from: `${Y}-01-01`, to: `${Y}-12-31` });
  const needs: string[] = (list.data ?? []).find((r: any) => r.key === key)?.needs ?? [];
  const params = Object.fromEntries(Object.entries(p).filter(([k]) => needs.includes(k) || (needs.includes("range") && (k === "from" || k === "to"))));
  const qs = new URLSearchParams(params).toString();
  const rows = useAsync(() => get<any[]>(`/api/debt/reports/${key}?${qs}`), [key, qs]);
  return (
    <div className="stack">
      <div className="ctrl">
        <select aria-label={t("debt.report")} value={key} onChange={e => setKey(e.target.value)}>{(list.data ?? []).map(r => <option key={r.key} value={r.key}>{t(`debt.r_${r.key}`)}</option>)}</select>
        {needs.includes("year") && <input type="number" aria-label={t("debt.year")} value={p.year} onChange={e => setP({ ...p, year: e.target.value })} />}
        {needs.includes("years") && <input type="number" aria-label={t("debt.years")} value={p.years} onChange={e => setP({ ...p, years: e.target.value })} />}
        {needs.includes("group") && <select aria-label={t("debt.group_by")} value={p.group} onChange={e => setP({ ...p, group: e.target.value })}>{["currency", "lender", "lender_kind", "kind", "term", "interest", "residency"].map(g => <option key={g} value={g}>{t(`debt.g_${g}`)}</option>)}</select>}
        {needs.includes("range") && <><input type="date" aria-label={t("debt.from")} value={p.from} onChange={e => setP({ ...p, from: e.target.value })} /><input type="date" aria-label={t("debt.to")} value={p.to} onChange={e => setP({ ...p, to: e.target.value })} /></>}
        <button className="btn" onClick={() => downloadCsv(`/api/debt/reports/${key}?${qs}`, `debt-${key}`).catch(() => undefined)}>CSV</button>
      </div>
      <ErrorNote error={rows.error} />
      {!rows.data ? <Loading /> : <Rows rows={rows.data} testid="debt-report" />}
    </div>
  );
}

/* ---------------- ad-hoc queries ---------------- */

function Query() {
  const { t } = useI18n();
  const cat = useAsync(() => get<any>("/api/debt/query"), []);
  const [ds, setDs] = useState("obligations");
  const [group, setGroup] = useState<string[]>(["year"]);
  const [measures, setMeasures] = useState<string[]>(["count"]);
  const [range, setRange] = useState({ from: "", to: "" });
  const [rows, setRows] = useState<any[] | null>(null);
  const { act, notes } = useAct(() => undefined);
  const d = cat.data?.[ds];
  const body = { dataset: ds, groupBy: group, measures, from: range.from || undefined, to: range.to || undefined };
  const toggle = (arr: string[], set: (v: string[]) => void, v: string) => set(arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]);
  return (
    <div className="stack">
      <p className="small muted">{t("debt.query_help")}</p>
      <div className="ctrl">
        <select aria-label={t("debt.dataset")} value={ds} onChange={e => { setDs(e.target.value); setGroup([]); setMeasures(["count"]); }}>{Object.keys(cat.data ?? {}).map(k => <option key={k} value={k}>{t(`debt.qd_${k}`)}</option>)}</select>
        <input type="date" aria-label={t("debt.from")} value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} />
        <input type="date" aria-label={t("debt.to")} value={range.to} onChange={e => setRange({ ...range, to: e.target.value })} />
      </div>
      {d && <fieldset className="ctrl"><legend className="small">{t("debt.group_by")}</legend>{d.fields.map((f: string) => <label key={f} className="small"><input type="checkbox" checked={group.includes(f)} onChange={() => toggle(group, setGroup, f)} /> {t(`dc.${f}`) === `dc.${f}` ? f : t(`dc.${f}`)}</label>)}</fieldset>}
      {d && <fieldset className="ctrl"><legend className="small">{t("debt.measures")}</legend>{d.measures.map((m: string) => <label key={m} className="small"><input type="checkbox" checked={measures.includes(m)} onChange={() => toggle(measures, setMeasures, m)} /> {t(`dc.${m}`) === `dc.${m}` ? m : t(`dc.${m}`)}</label>)}</fieldset>}
      <div className="ctrl">
        <button className="btn primary" onClick={() => act(() => post<any[]>("/api/debt/query", body).then(setRows))}>{t("debt.run")}</button>
      </div>
      {notes}
      {rows && <Rows rows={rows} testid="debt-query" />}
    </div>
  );
}

/* ---------------- budget: proposals, ceilings, macro figures ---------------- */

function Budget({ role }: { role: string }) {
  const { t, money } = useI18n();
  const props = useAsync(() => get<any[]>("/api/debt/proposals"), []);
  const ceil = useAsync(() => get<any[]>("/api/debt/ceilings"), []);
  const macro = useAsync(() => get<any[]>("/api/debt/macro"), []);
  const { act, notes } = useAct(() => { props.reload(); ceil.reload(); macro.reload(); });
  const [f, setF] = useState<Record<string, string>>({ year: String(Y + 1), cyear: String(Y), category: "EXTERNAL" });
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const bd = role === "BUDGET_DIRECTOR", officer = role === "DEBT_OFFICER";
  return (
    <div className="stack">
      <p className="small muted">{t("debt.proposals_help")}</p>
      {notes}
      {officer && <div className="ctrl"><Field label={t("debt.year")}><input type="number" value={f.year} onChange={set("year")} /></Field>
        <button className="btn primary" onClick={() => act(() => post("/api/debt/proposals", { year: Number(f.year) }), (r: any) => t("debt.proposals_sent", { n: r.lines, year: r.year }))}>{t("debt.send_proposals")}</button></div>}
      <div className="tbl"><table data-testid="debt-proposals">
        <thead><tr><th>{t("debt.year")}</th><th>{t("debt.proposal")}</th><th>{t("debt.economic")}</th><th className="n">{t("debt.amount_syp")}</th><th>{t("debt.basis")}</th><th>{t("debt.status")}</th><th></th></tr></thead>
        <tbody>{(props.data ?? []).map(p => <tr key={p.id}><td>{p.year}</td><td>{t(`debt.pk_${p.kind}`)}</td><td className="mono">{p.economic ?? "—"}</td><td className="n">{money(p.amount_syp)}</td><td className="small">{p.basis}</td>
          <td><span className={`chip ${tone(p.status)}`}>{t(`debt.ps_${p.status}`)}</span>{p.accepted_amount != null && p.accepted_amount !== p.amount_syp && <div className="small">{money(p.accepted_amount)}</div>}{p.decision_reason && <div className="small muted">{p.decision_reason}</div>}</td>
          <td>{bd && p.status === "SENT" && <div className="ctrl">
            <button className="btn primary" onClick={() => act(() => post(`/api/debt/proposals/${p.id}/decision`, { decision: "accept" }))}>{t("debt.accept")}</button>
            <button className="btn" onClick={() => act(() => post(`/api/debt/proposals/${p.id}/decision`, { decision: "return", reason: f.reason }))}>{t("debt.return")}</button></div>}</td></tr>)}</tbody>
      </table></div>
      {bd && <input aria-label={t("debt.reason")} placeholder={t("debt.reason_return")} value={f.reason ?? ""} onChange={set("reason")} />}
      <div className="eyebrow">{t("debt.ceilings")}</div>
      {ceil.data ? <Rows rows={ceil.data.map(c => ({ year: c.year, category: t(`debt.cc_${c.category}`), amount_syp: c.amount_syp, law_ref: c.law_ref, set_by: c.set_by }))} testid="debt-ceilings" /> : <Loading />}
      {bd && <div className="ctrl">
        <input type="number" aria-label={t("debt.year")} value={f.cyear} onChange={set("cyear")} />
        <select aria-label={t("debt.category")} value={f.category} onChange={set("category")}>{["EXTERNAL", "DOMESTIC", "GUARANTEES"].map(k => <option key={k} value={k}>{t(`debt.cc_${k}`)}</option>)}</select>
        <input type="number" min="0" aria-label={t("debt.amount_syp")} placeholder={t("debt.amount_syp")} value={f.camount ?? ""} onChange={set("camount")} />
        <input aria-label={t("debt.law_ref")} placeholder={t("debt.law_ref")} value={f.law ?? ""} onChange={set("law")} />
        <button className="btn" onClick={() => act(() => post("/api/debt/ceilings", { year: Number(f.cyear), category: f.category, amountSyp: Number(f.camount), lawRef: f.law }))}>{t("debt.save")}</button>
      </div>}
      <div className="eyebrow">{t("debt.macro")}</div>
      {macro.data ? <Rows rows={macro.data.map(m => ({ year: m.year, gdp: m.gdp, exports: m.exports, revenue: m.revenue, reserves: m.reserves, source: m.source }))} testid="debt-macro" /> : <Loading />}
      {(bd || officer) && <div className="ctrl">
        {(["myear", "gdp", "exports", "revenue", "reserves", "source"] as const).map(k => <input key={k} aria-label={t(`debt.mf_${k}`)} placeholder={t(`debt.mf_${k}`)} value={f[k] ?? ""} onChange={set(k)} />)}
        <button className="btn" onClick={() => act(() => post("/api/debt/macro", { year: Number(f.myear), gdp: Number(f.gdp), exports: Number(f.exports), revenue: Number(f.revenue), reserves: Number(f.reserves), source: f.source }))}>{t("debt.save")}</button>
      </div>}
    </div>
  );
}

/* ---------------- set-up: lenders, special accounts, import ---------------- */

function Setup({ role }: { role: string }) {
  const { t } = useI18n();
  const lenders = useAsync(() => get<any[]>("/api/debt/lenders"), []);
  const accts = useAsync(() => get<any[]>("/api/debt/special-accounts"), []);
  const { act, notes } = useAct(() => { lenders.reload(); accts.reload(); });
  const [f, setF] = useState<Record<string, string>>({ kind: "MULTILATERAL", residency: "EXTERNAL", currency: "USD" });
  const [text, setText] = useState("");
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const officer = role === "DEBT_OFFICER";
  return (
    <div className="stack">
      {notes}
      <div className="eyebrow">{t("debt.lenders")}</div>
      {lenders.data ? <Rows rows={lenders.data.map(l => ({ code: l.code, name: l.name, kind: t(`debt.lk_${l.kind}`), residency: t(`debt.res_${l.residency}`), country: l.country, pay_iban: l.pay_iban }))} testid="debt-lenders" /> : <Loading />}
      {officer && <div className="ctrl">
        <input aria-label={t("debt.code")} placeholder={t("debt.code")} value={f.code ?? ""} onChange={e => setF({ ...f, code: e.target.value.toUpperCase() })} />
        <input aria-label={t("debt.legal_name")} placeholder={t("debt.legal_name")} value={f.name ?? ""} onChange={set("name")} />
        <select aria-label={t("debt.lender_kind")} value={f.kind} onChange={set("kind")}>{["MULTILATERAL", "BILATERAL", "COMMERCIAL", "BONDHOLDERS", "DOMESTIC_BANK", "CENTRAL_BANK", "OTHER"].map(k => <option key={k} value={k}>{t(`debt.lk_${k}`)}</option>)}</select>
        <select aria-label={t("debt.residency")} value={f.residency} onChange={set("residency")}>{["EXTERNAL", "DOMESTIC"].map(k => <option key={k} value={k}>{t(`debt.res_${k}`)}</option>)}</select>
        <input aria-label={t("debt.country")} placeholder={t("debt.country")} value={f.country ?? ""} onChange={set("country")} />
        <input dir="ltr" aria-label={t("debt.pay_iban")} placeholder={t("debt.pay_iban")} value={f.payIban ?? ""} onChange={set("payIban")} />
        <button className="btn" onClick={() => act(() => post("/api/debt/lenders", { code: f.code, name: f.name, kind: f.kind, residency: f.residency, country: f.country, payIban: f.payIban || undefined }))}>{t("debt.save")}</button>
      </div>}
      <div className="eyebrow">{t("debt.special_accounts")}</div>
      <p className="small muted">{t("debt.special_accounts_help")}</p>
      {accts.data ? <Rows rows={accts.data.map(a => ({ id: a.id, name: a.name_en, currency: a.currency, instruments: a.instruments, inflows: a.inflows, outflows: a.outflows, balance: a.balance }))} testid="special-accounts" /> : <Loading />}
      {officer && <div className="ctrl">
        <input dir="ltr" aria-label={t("debt.account_id")} placeholder="SY-CBS-SA-0002" value={f.accId ?? ""} onChange={set("accId")} />
        <input aria-label={t("debt.name_en")} placeholder={t("debt.name_en")} value={f.nameEn ?? ""} onChange={set("nameEn")} />
        <input aria-label={t("debt.name_ar")} placeholder={t("debt.name_ar")} value={f.nameAr ?? ""} onChange={set("nameAr")} />
        <input aria-label={t("debt.name_fr")} placeholder={t("debt.name_fr")} value={f.nameFr ?? ""} onChange={set("nameFr")} />
        <input dir="ltr" maxLength={3} aria-label={t("debt.currency")} value={f.currency} onChange={e => setF({ ...f, currency: e.target.value.toUpperCase() })} />
        <button className="btn" onClick={() => act(() => post("/api/debt/special-accounts", { id: f.accId, nameEn: f.nameEn, nameAr: f.nameAr, nameFr: f.nameFr, currency: f.currency }))}>{t("debt.open_account")}</button>
      </div>}
      {officer && <div className="panel form stack">
        <b>{t("debt.import_agreements")}</b><p className="small muted">{t("debt.import_agreements_help")}</p>
        <textarea rows={3} dir="ltr" className="mono small" aria-label={t("debt.file_contents")} value={text} onChange={e => setText(e.target.value)} />
        <div className="row-end"><button className="btn" onClick={() => act(() => post("/api/debt/instruments/import", { text }), (r: any) => t("debt.imported", { n: r.imported }))}>{t("debt.import")}</button></div>
      </div>}
      <p className="small muted">{t("debt.dms_note")}</p>
    </div>
  );
}
