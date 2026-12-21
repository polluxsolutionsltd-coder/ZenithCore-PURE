/*
 * FMIS – revenue management: bank payment-order files, collector statements, the daily
 * sharing between central and governorate budgets, refunds, plans, taxpayers, reports and
 * reference data. Official receipts stay on their own page.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";
import { Certificates, Districts, Years } from "./RevenueMore";

const TABS = ["collections", "statements", "sharing", "refunds", "plans", "taxpayers", "certificates", "years", "reports", "reference"] as const;
const today = () => new Date().toISOString().slice(0, 10);
const tone = (s: string) => ["POSTED", "SHARED", "APPROVED", "VALID", "ENROLLED"].includes(s) ? "ok" : ["REJECTED", "INCORRECT_RECIPIENT", "INCORRECT"].includes(s) ? "bad" : "warn";

export function RevenuePage({ role }: { role: string }) {
  const { t } = useI18n();
  const tabs = role === "BUDGET_DIRECTOR" ? (["plans", "reports"] as const) : TABS;
  const [tab, setTab] = useState<string>(tabs[0]);
  return (
    <section className="view">
      <h1>{t("rev.title")}</h1>
      <p className="muted">{t("rev.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{t(`rev.tab_${k}`)}</button>)}
      </div>
      {tab === "collections" && <Collections role={role} />}
      {tab === "statements" && <Statements role={role} />}
      {tab === "sharing" && <Sharing role={role} />}
      {tab === "refunds" && <Refunds role={role} />}
      {tab === "plans" && <Plans role={role} />}
      {tab === "taxpayers" && <Taxpayers role={role} />}
      {tab === "reports" && <Reports />}
      {tab === "reference" && <><Reference /><Districts role={role} /></>}
      {tab === "certificates" && <Certificates role={role} />}
      {tab === "years" && <Years role={role} />}
    </section>
  );
}

function Collections({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const files = useAsync(() => get<any[]>("/api/revenue/files"), []);
  const [sel, setSel] = useState<number | null>(null);
  const orders = useAsync(() => (sel ? get<any[]>(`/api/revenue/files/${sel}/orders`) : Promise.resolve(null)), [sel]);
  const [text, setText] = useState("");
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setError(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); files.reload(); orders.reload(); } catch (e) { setError(e); } };
  const officer = ["REVENUE_OFFICER", "ADMIN"].includes(role);
  const f = (files.data ?? []).find(x => x.id === sel);
  return (
    <div className="stack">
      {officer && <div className="panel form stack" data-testid="import-file">
        <b>{t("rev.import_title")}</b>
        <p className="small muted">{t("rev.import_help")}</p>
        <textarea rows={4} dir="ltr" aria-label={t("rev.file_contents")} value={text} onChange={e => setText(e.target.value)} className="mono small" />
        <div className="row-end ctrl">
          <input type="file" accept=".csv,text/csv" aria-label={t("rev.choose_file")} onChange={async e => { const file = e.target.files?.[0]; if (file) setText(await file.text()); }} />
          <button className="btn primary" onClick={() => act(() => post("/api/revenue/files", { text }), r => t("rev.imported", { ref: r.ref, valid: r.valid, unclassified: r.unclassified, incorrect: r.incorrect }))}>{t("rev.import")}</button>
        </div>
      </div>}
      <ErrorNote error={error || files.error} />{msg && <div className="note ok" role="status">{msg}</div>}
      <div className="tbl"><table data-testid="revenue-files">
        <thead><tr><th>{t("prl.ref")}</th><th>{t("rev.bank")}</th><th>{t("rev.source")}</th><th>{t("rev.date")}</th><th className="n">{t("rev.orders")}</th><th className="n">{t("rev.total")}</th><th>{t("rev.checks")}</th><th>{t("pay.status")}</th></tr></thead>
        <tbody>{(files.data ?? []).map(x => (
          <tr key={x.id} className={`clickable ${sel === x.id ? "selected" : ""}`} onClick={() => setSel(x.id)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(x.id)}>
            <td className="mono small">{x.ref}</td><td>{name({ name_en: x.bank_en, name_ar: x.bank_ar, name_fr: x.bank_fr })}</td><td>{t(`rev.src_${x.source}`)}</td><td className="mono">{x.file_date}</td>
            <td className="n">{x.records}</td><td className="n">{money(x.total)}</td>
            <td className="small">{x.unclassified > 0 && <span className="chip warn">{t("rev.n_unclassified", { n: x.unclassified })}</span>}{x.incorrect > 0 && <span className="chip bad">{t("rev.n_incorrect", { n: x.incorrect })}</span>}</td>
            <td><span className={`chip ${tone(x.status)}`}>{t(`rev.fs_${x.status}`)}</span></td></tr>
        ))}</tbody>
      </table></div>
      {f && <div className="panel stack" data-testid="revenue-file">
        <div className="row-between"><b className="mono">{f.ref}</b>
          {officer && f.status === "IMPORTED" && <button className="btn primary" onClick={() => act(() => post(`/api/revenue/files/${f.id}/post`), r => t("rev.posted", { revenue: money(r.revenue), incorrect: money(r.incorrect) }))}>{t("rev.post")}</button>}</div>
        {!orders.data ? <Loading /> : <div className="tbl"><table>
          <thead><tr><th>{t("rev.po")}</th><th>{t("rev.payer")}</th><th>{t("rev.code")}</th><th>{t("rev.governorate")}</th><th>{t("rev.recipient")}</th><th className="n">{t("prl.amount")}</th><th>{t("pay.status")}</th></tr></thead>
          <tbody>{orders.data.map(o => (
            <tr key={o.id}><td className="mono small">{o.po_number}</td><td><span lang="ar">{o.payer_name}</span>{o.payer_tin && <div className="small mono">{o.payer_tin}</div>}</td>
              <td className="mono">{o.revenue_code}{o.given_code !== o.revenue_code && <div className="small muted">{t("rev.given_code", { c: o.given_code })}</div>}</td>
              <td>{o.governorate}</td><td className="mono small" dir="ltr">{o.recipient_account}</td><td className="n">{money(o.amount)}</td>
              <td><span className={`chip ${tone(o.status)}`}>{t(`rev.ps_${o.status}`)}</span></td></tr>
          ))}</tbody>
        </table></div>}
      </div>}
    </div>
  );
}

function Statements({ role }: { role: string }) {
  const { t, money } = useI18n();
  const list = useAsync(() => get<any[]>("/api/revenue/statements"), []);
  const cols = useAsync(() => get<any[]>("/api/revenue/collectors"), []);
  const codes = useAsync(() => get<any[]>("/api/revenue/classification"), []);
  const [f, setF] = useState<any>({ statementDate: today(), lines: [{ revenueCode: "", collectedOn: today(), payerName: "", receiptNo: "", amount: "" }] });
  const [error, setError] = useState<any>(null);
  const [slip, setSlip] = useState<Record<number, any>>({});
  const setLine = (k: number, key: string, v: string) => setF({ ...f, lines: f.lines.map((l: any, i: number) => i === k ? { ...l, [key]: v } : l) });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { await post("/api/revenue/statements", { ...f, lines: f.lines.map((l: any) => ({ ...l, amount: Number(l.amount) })) }); setF({ statementDate: today(), lines: [{ revenueCode: "", collectedOn: today(), payerName: "", receiptNo: "", amount: "" }] }); list.reload(); } catch (err) { setError(err); }
  };
  const bank = async (id: number) => { setError(null); try { await post(`/api/revenue/statements/${id}/banked`, { amount: Number(slip[id]?.amount), slip: slip[id]?.slip }); list.reload(); } catch (e) { setError(e); } };
  const officer = ["REVENUE_OFFICER", "ADMIN"].includes(role);
  return (
    <div className="stack">
      {officer && <form className="panel form stack" onSubmit={submit} data-testid="new-statement">
        <b>{t("rev.new_statement")}</b>
        <div className="grid2">
          <Field label={t("rev.collector")}><select required value={f.collectorNo ?? ""} onChange={e => setF({ ...f, collectorNo: e.target.value })}><option value="" />{(cols.data ?? []).filter(c => c.active).map(c => <option key={c.collector_no} value={c.collector_no}>{c.collector_no} · {c.name}</option>)}</select></Field>
          <Field label={t("rev.statement_no")}><input required dir="ltr" value={f.statementNo ?? ""} onChange={e => setF({ ...f, statementNo: e.target.value })} /></Field>
          <Field label={t("rev.date")}><input type="date" required value={f.statementDate} onChange={e => setF({ ...f, statementDate: e.target.value })} /></Field>
        </div>
        {f.lines.map((l: any, k: number) => (
          <div key={k} className="ctrl">
            <select aria-label={t("rev.code")} value={l.revenueCode} onChange={e => setLine(k, "revenueCode", e.target.value)}><option value="" />{(codes.data ?? []).filter(c => c.active && !c.unclassified).map(c => <option key={c.code} value={c.code}>{c.code}</option>)}</select>
            <input type="date" aria-label={t("rev.collected_on")} value={l.collectedOn} onChange={e => setLine(k, "collectedOn", e.target.value)} />
            <input aria-label={t("rev.payer")} placeholder={t("rev.payer")} value={l.payerName} onChange={e => setLine(k, "payerName", e.target.value)} />
            <input aria-label={t("rev.receipt_no")} placeholder={t("rev.receipt_no")} dir="ltr" size={10} value={l.receiptNo} onChange={e => setLine(k, "receiptNo", e.target.value)} />
            <input aria-label={t("prl.amount")} placeholder={t("prl.amount")} dir="ltr" size={10} value={l.amount} onChange={e => setLine(k, "amount", e.target.value)} />
          </div>))}
        <div className="row-end ctrl"><button type="button" className="btn" onClick={() => setF({ ...f, lines: [...f.lines, { revenueCode: "", collectedOn: f.statementDate, payerName: "", receiptNo: "", amount: "" }] })}>{t("rev.add_line")}</button>
          <button className="btn primary">{t("rev.enter_statement")}</button></div>
      </form>}
      <ErrorNote error={error || list.error} />
      <div className="tbl"><table data-testid="statements">
        <thead><tr><th>{t("prl.ref")}</th><th>{t("rev.collector")}</th><th>{t("rev.statement_no")}</th><th>{t("rev.date")}</th><th className="n">{t("rev.total")}</th><th className="n">{t("rev.banked")}</th><th></th></tr></thead>
        <tbody>{(list.data ?? []).map(s => (
          <tr key={s.id}><td className="mono">{s.ref}</td><td>{s.collector_no} · {s.collector_name}</td><td className="mono">{s.statement_no}</td><td className="mono">{s.statement_date}</td>
            <td className="n">{money(s.total)}</td><td className="n">{s.banked_amount === null ? "—" : <span className={`chip ${s.banked_amount === s.total ? "ok" : "bad"}`}>{money(s.banked_amount)}</span>}</td>
            <td>{officer && s.banked_amount === null && <div className="ctrl">
              <input dir="ltr" size={9} aria-label={t("rev.banked")} placeholder={t("rev.banked")} value={slip[s.id]?.amount ?? ""} onChange={e => setSlip({ ...slip, [s.id]: { ...slip[s.id], amount: e.target.value } })} />
              <input dir="ltr" size={9} aria-label={t("rev.slip")} placeholder={t("rev.slip")} value={slip[s.id]?.slip ?? ""} onChange={e => setSlip({ ...slip, [s.id]: { ...slip[s.id], slip: e.target.value } })} />
              <button className="btn" onClick={() => bank(s.id)}>{t("rev.confirm_banked")}</button></div>}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Sharing({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const pend = useAsync(() => get<any[]>("/api/revenue/pending"), []);
  const codes = useAsync(() => get<any[]>("/api/revenue/classification"), []);
  const [upTo, setUpTo] = useState(today());
  const [cls, setCls] = useState<Record<number, any>>({});
  const [man, setMan] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setError(null); setMsg(null); try { setMsg(ok(await fn())); pend.reload(); } catch (e) { setError(e); } };
  const rows = pend.data ?? [];
  return (
    <div className="stack">
      <p className="small muted">{t("rev.sharing_help")}</p>
      {["TREASURY_HQ", "REVENUE_OFFICER"].includes(role) && <div className="ctrl">
        <input type="date" aria-label={t("rev.up_to")} value={upTo} onChange={e => setUpTo(e.target.value)} />
        <button className="btn primary" onClick={() => act(() => post("/api/revenue/sharing", { upTo }), r => r.run ? t("rev.shared", { n: r.entries, central: money(r.central), local: money(r.local), run: r.run }) : t("rev.nothing_to_share"))}>{t("rev.run_sharing")}</button></div>}
      <ErrorNote error={error || pend.error} />{msg && <div className="note ok" role="status" data-testid="sharing-result">{msg}</div>}
      <div className="tbl"><table data-testid="pending">
        <thead><tr><th>{t("rev.source")}</th><th>{t("rev.date")}</th><th>{t("rev.code")}</th><th>{t("rev.governorate")}</th><th>{t("rev.office")}</th><th className="n">{t("prl.amount")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{rows.map(e => (
          <tr key={e.id}><td className="small">{t(`rev.s_${e.source}`)}<div className="mono small">{e.source_ref}</div></td><td className="mono">{e.value_date}</td>
            <td><span className="mono">{e.revenue_code}</span> · {name(e)}{e.given_code && e.unclassified && <div className="small muted">{t("rev.given_code", { c: e.given_code })}</div>}</td>
            <td>{e.governorate ?? "—"}</td><td className="small">{e.tax_office ?? "—"}</td><td className="n">{money(e.amount)}</td>
            <td><span className="chip warn">{e.unclassified ? t("rev.st_UNCLASSIFIED") : t(`rev.st_${e.share_status}`)}</span></td>
            <td>{e.unclassified && ["REVENUE_OFFICER", "ADMIN"].includes(role) && <div className="ctrl">
                <select aria-label={t("rev.code")} value={cls[e.id]?.code ?? ""} onChange={x => setCls({ ...cls, [e.id]: { ...cls[e.id], code: x.target.value } })}><option value="" />{(codes.data ?? []).filter(c => c.active && !c.unclassified).map(c => <option key={c.code} value={c.code}>{c.code}</option>)}</select>
                <input aria-label={t("prl.reason")} placeholder={t("prl.reason")} value={cls[e.id]?.reason ?? ""} onChange={x => setCls({ ...cls, [e.id]: { ...cls[e.id], reason: x.target.value } })} />
                <button className="btn" onClick={() => act(() => post("/api/revenue/reclassify", { entryId: e.id, revenueCode: cls[e.id]?.code, reason: cls[e.id]?.reason }), () => t("pen.done"))}>{t("rev.classify")}</button></div>}
              {e.share_status === "MANUAL" && role === "TREASURY_HQ" && <div className="ctrl">
                <input dir="ltr" size={10} aria-label={t("rev.local_amount")} placeholder={t("rev.local_amount")} value={man[e.id] ?? ""} onChange={x => setMan({ ...man, [e.id]: x.target.value })} />
                <button className="btn" onClick={() => act(() => post("/api/revenue/sharing/manual", { entries: [{ id: e.id, local: Number(man[e.id]) }] }), () => t("pen.done"))}>{t("rev.share_manually")}</button></div>}</td></tr>
        ))}</tbody>
      </table></div>
      {!rows.length && <div className="small muted">{t("rev.nothing_pending")}</div>}
    </div>
  );
}

function Refunds({ role }: { role: string }) {
  const { t, money } = useI18n();
  const list = useAsync(() => get<any[]>("/api/revenue/refunds"), []);
  const [f, setF] = useState<Record<string, string>>({ governorate: "DAM" });
  const [reason, setReason] = useState("");
  const [error, setError] = useState<any>(null);
  const act = async (fn: () => Promise<any>) => { setError(null); try { await fn(); list.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      {["REVENUE_OFFICER", "ADMIN"].includes(role) && <form className="panel form stack" data-testid="new-refund" onSubmit={e => { e.preventDefault(); act(() => post("/api/revenue/refunds", { ...f, amount: Number(f.amount) })); }}>
        <b>{t("rev.new_refund")}</b>
        <div className="grid2">
          <Field label={t("rev.original")}><input required dir="ltr" value={f.originalRef ?? ""} onChange={e => setF({ ...f, originalRef: e.target.value })} placeholder="CBOS/CB-PO-24001" /></Field>
          <Field label={t("rev.code")}><input required dir="ltr" value={f.revenueCode ?? ""} onChange={e => setF({ ...f, revenueCode: e.target.value })} /></Field>
          <Field label={t("rev.governorate")}><input required dir="ltr" value={f.governorate ?? ""} onChange={e => setF({ ...f, governorate: e.target.value })} /></Field>
          <Field label={t("rev.payer")}><input required value={f.payerName ?? ""} onChange={e => setF({ ...f, payerName: e.target.value })} /></Field>
          <Field label={t("prl.amount")}><input required dir="ltr" value={f.amount ?? ""} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label={t("prl.reason")}><input required value={f.reason ?? ""} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        </div>
        <div className="row-end"><button className="btn primary">{t("rev.request_refund")}</button></div>
      </form>}
      <ErrorNote error={error || list.error} />
      {role === "TREASURY_HQ" && <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>}
      <div className="tbl"><table data-testid="refunds">
        <thead><tr><th>{t("prl.ref")}</th><th>{t("rev.payer")}</th><th>{t("rev.code")}</th><th>{t("rev.original")}</th><th className="n">{t("prl.amount")}</th><th>{t("prl.reason")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{(list.data ?? []).map(r => (
          <tr key={r.id}><td className="mono">{r.ref}</td><td lang="ar">{r.payer_name}</td><td className="mono">{r.revenue_code} · {r.governorate}</td><td className="mono small">{r.original_ref}</td><td className="n">{money(r.amount)}</td>
            <td className="small">{r.reason}<div className="muted">{r.requested_by}{r.decided_by && ` → ${r.decided_by}`}</div></td><td><span className={`chip ${tone(r.status)}`}>{t(`rev.rs_${r.status}`)}</span></td>
            <td>{role === "TREASURY_HQ" && r.status === "REQUESTED" && <div className="ctrl">
              <button className="btn primary" onClick={() => act(() => post(`/api/revenue/refunds/${r.id}/decision`, { decision: "approve" }))}>{t("prl.approve")}</button>
              <button className="btn danger" onClick={() => act(() => post(`/api/revenue/refunds/${r.id}/decision`, { decision: "reject", reason }))}>{t("gl.reject")}</button></div>}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Plans({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const [year, setYear] = useState(new Date().getFullYear());
  const plans = useAsync(() => get<any[]>(`/api/revenue/plans?year=${year}`), [year]);
  const [f, setF] = useState<Record<string, string>>({});
  const [error, setError] = useState<any>(null);
  const can = ["BUDGET_DIRECTOR", "TREASURY_HQ"].includes(role);
  const save = async (e: React.FormEvent) => { e.preventDefault(); setError(null); try { await post("/api/revenue/plans", { year, revenueCode: f.revenueCode, governorate: f.governorate || null, annual: Number(f.annual), reason: f.reason }); setF({}); plans.reload(); } catch (err) { setError(err); } };
  return (
    <div className="stack">
      <div className="ctrl"><input type="number" aria-label={t("pen.year")} value={year} onChange={e => setYear(Number(e.target.value))} /></div>
      {can && <form className="panel form" onSubmit={save} data-testid="set-plan">
        <div className="grid2">
          <Field label={t("rev.code")}><input required dir="ltr" value={f.revenueCode ?? ""} onChange={e => setF({ ...f, revenueCode: e.target.value })} /></Field>
          <Field label={t("rev.governorate_or_central")}><input dir="ltr" value={f.governorate ?? ""} onChange={e => setF({ ...f, governorate: e.target.value })} /></Field>
          <Field label={t("rev.annual")}><input required dir="ltr" value={f.annual ?? ""} onChange={e => setF({ ...f, annual: e.target.value })} /></Field>
          <Field label={t("prl.reason")}><input required value={f.reason ?? ""} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        </div>
        <p className="small muted">{t("rev.plan_help")}</p>
        <div className="row-end"><button className="btn primary">{t("rev.save_plan")}</button></div>
      </form>}
      <ErrorNote error={error || plans.error} />
      <div className="tbl"><table data-testid="plans">
        <thead><tr><th>{t("rev.code")}</th><th>{t("rev.governorate")}</th><th className="n">{t("rev.initial")}</th><th className="n">{t("rev.annual")}</th><th>{t("rev.version")}</th><th>{t("rev.monthly")}</th></tr></thead>
        <tbody>{(plans.data ?? []).map(p => (
          <tr key={p.id}><td><span className="mono">{p.revenue_code}</span> · {name(p)}</td><td>{p.governorate ?? t("rev.central")}</td><td className="n">{money(p.initial)}</td><td className="n">{money(p.annual)}</td>
            <td>v{p.version}<div className="small muted">{p.reason}</div></td><td className="small mono" dir="ltr">{p.months.map((m: number) => Math.round(m / 1e6)).join(" · ")} M</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

function Taxpayers({ role }: { role: string }) {
  const { t, money } = useI18n();
  const [qs, setQs] = useState("");
  const list = useAsync(() => get<any[]>(`/api/revenue/taxpayers?q=${encodeURIComponent(qs)}`), [qs]);
  const [sel, setSel] = useState<string | null>(null);
  const acc = useAsync(() => (sel ? get<any>(`/api/revenue/taxpayers/${sel}`) : Promise.resolve(null)), [sel]);
  const [f, setF] = useState<Record<string, string>>({ class: "COMPANY", taxOffice: "TX-DAM-01" });
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const register = async (e: React.FormEvent) => { e.preventDefault(); setError(null); setMsg(null); try { const r = await post("/api/revenue/taxpayers", f); setMsg(t("rev.tin_issued", { tin: r.tin })); list.reload(); } catch (err) { setError(err); } };
  return (
    <div className="stack">
      {["REVENUE_OFFICER", "ADMIN"].includes(role) && <form className="panel form" onSubmit={register} data-testid="new-taxpayer">
        <div className="grid2">
          <Field label={t("rev.tp_class")}><select value={f.class} onChange={e => setF({ ...f, class: e.target.value })}>{["INDIVIDUAL", "SOLE_TRADER", "COMPANY", "NGO", "PUBLIC_BODY"].map(c => <option key={c} value={c}>{t(`rev.tc_${c}`)}</option>)}</select></Field>
          <Field label={t("rev.tp_name")}><input required value={f.name ?? ""} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
          <Field label={t("rev.tp_identity")}><input required dir="ltr" value={f.identityNo ?? ""} onChange={e => setF({ ...f, identityNo: e.target.value })} /></Field>
          <Field label={t("rev.office")}><input required dir="ltr" value={f.taxOffice ?? ""} onChange={e => setF({ ...f, taxOffice: e.target.value })} /></Field>
        </div>
        <div className="row-end"><button className="btn primary">{t("rev.issue_tin")}</button></div>
      </form>}
      <ErrorNote error={error || list.error} />{msg && <div className="note ok" role="status" data-testid="tin-issued">{msg}</div>}
      <input aria-label={t("rev.search")} placeholder={t("rev.search")} value={qs} onChange={e => setQs(e.target.value)} />
      <div className="tbl"><table data-testid="taxpayers">
        <thead><tr><th>{t("rev.tin")}</th><th>{t("rev.tp_name")}</th><th>{t("rev.tp_class")}</th><th>{t("rev.office")}</th></tr></thead>
        <tbody>{(list.data ?? []).map(x => (
          <tr key={x.tin} className={`clickable ${sel === x.tin ? "selected" : ""}`} onClick={() => setSel(x.tin)} tabIndex={0} onKeyDown={e => e.key === "Enter" && setSel(x.tin)}>
            <td className="mono">{x.tin}</td><td lang="ar">{x.name}</td><td>{t(`rev.tc_${x.class}`)}</td><td className="mono small">{x.tax_office}</td></tr>
        ))}</tbody>
      </table></div>
      {acc.data && <div className="panel stack" data-testid="taxpayer-account">
        <div className="row-between"><b className="mono">{acc.data.taxpayer.tin} · <span lang="ar">{acc.data.taxpayer.name}</span></b>
          {acc.data.arrears > 0 ? <span className="chip bad">{t("rev.arrears", { a: money(acc.data.arrears) })}</span> : <span className="chip ok">{t("rev.no_arrears")}</span>}</div>
        <div className="tbl"><table>
          <thead><tr><th>{t("rev.code")}</th><th className="n">{t("rev.assessed")}</th><th className="n">{t("rev.paid")}</th><th className="n">{t("rev.arrears_col")}</th></tr></thead>
          <tbody>{acc.data.byCode.map((r: any) => <tr key={r.revenue_code}><td className="mono">{r.revenue_code}</td><td className="n">{money(r.assessed)}</td><td className="n">{money(r.paid)}</td><td className="n">{money(r.arrears)}</td></tr>)}</tbody>
        </table></div>
      </div>}
    </div>
  );
}

function Reports() {
  const { t } = useI18n();
  const list = useAsync(() => get<any[]>("/api/revenue/reports"), []);
  const [key, setKey] = useState("daily_by_code");
  const [p, setP] = useState<Record<string, string>>({ date: today() });
  const qs = new URLSearchParams(Object.entries(p).filter(([, v]) => v)).toString();
  const rows = useAsync(() => get<any[]>(`/api/revenue/reports/${key}?${qs}`), [key, qs]);
  const cols = rows.data?.length ? Object.keys(rows.data[0]) : [];
  return (
    <div className="stack">
      <div className="ctrl">
        <select aria-label={t("rev.report")} value={key} onChange={e => setKey(e.target.value)}>{(list.data ?? []).map(r => <option key={r.key} value={r.key}>{t(`rev.r_${r.key}`)}</option>)}</select>
        <input type="date" aria-label={t("rev.date")} value={p.date ?? ""} onChange={e => setP({ ...p, date: e.target.value })} />
        <input type="month" aria-label={t("pr.period")} value={p.month ?? ""} onChange={e => setP({ ...p, month: e.target.value })} />
        <button className="btn" onClick={() => downloadCsv(`/api/revenue/reports/${key}?${qs}`, `revenue-${key}`).catch(() => undefined)}>CSV</button>
      </div>
      <ErrorNote error={rows.error} />
      {!rows.data ? <Loading /> : !rows.data.length ? <div className="small muted">{t("rev.no_rows")}</div> : <div className="tbl"><table data-testid="revenue-report">
        <thead><tr>{cols.map(c => <th key={c} className="small">{c}</th>)}</tr></thead>
        <tbody>{rows.data.map((r, k) => <tr key={k}>{cols.map(c => <td key={c} className={typeof r[c] === "number" ? "n small" : "small"}>{typeof r[c] === "number" ? r[c].toLocaleString("en") : String(r[c] ?? "")}</td>)}</tr>)}</tbody>
      </table></div>}
    </div>
  );
}

function Reference() {
  const { t, money, name, pct } = useI18n();
  const codes = useAsync(() => get<any[]>("/api/revenue/classification"), []);
  const banks = useAsync(() => get<any[]>("/api/revenue/banks"), []);
  const cols = useAsync(() => get<any[]>("/api/revenue/collectors"), []);
  const ctl = useAsync(() => get<any[]>("/api/revenue/control-accounts"), []);
  return (
    <div className="stack">
      <div className="eyebrow">{t("rev.codes")}</div>
      <div className="tbl"><table>
        <thead><tr><th>{t("rev.code")}</th><th>{t("rev.kind")}</th><th>{t("rev.budget")}</th><th>{t("rev.sharing")}</th><th className="n">{t("rev.gov_share")}</th></tr></thead>
        <tbody>{(codes.data ?? []).map(c => <tr key={c.code}><td><span className="mono">{c.code}</span> · {name(c)}</td><td>{t(`rev.k_${c.kind}`)}</td><td>{t(`rev.b_${c.budget}`)}</td>
          <td>{c.unclassified ? t("rev.st_UNCLASSIFIED") : t(`rev.sh_${c.sharing}`)}</td><td className="n">{c.budget === "SHARED" && c.sharing === "AUTO" ? pct(c.governorate_share ?? 0) : "—"}</td></tr>)}</tbody>
      </table></div>
      <div className="eyebrow">{t("rev.control_accounts")}</div>
      <div className="tbl"><table data-testid="control-accounts">
        <thead><tr><th>{t("rev.account")}</th><th className="n">{t("rev.opening")}</th><th className="n">{t("rev.debits")}</th><th className="n">{t("rev.credits")}</th><th className="n">{t("rev.balance")}</th></tr></thead>
        <tbody>{(ctl.data ?? []).map(a => <tr key={a.code}><td>{name(a)}<div className="small mono" dir="ltr">{a.account}</div></td><td className="n">{money(a.opening)}</td><td className="n">{money(a.debits)}</td><td className="n">{money(a.credits)}</td><td className="n">{money(a.balance)}</td></tr>)}</tbody>
      </table></div>
      <div className="grid2">
        <div><div className="eyebrow">{t("rev.banks")}</div><ul className="small">{(banks.data ?? []).map(b => <li key={b.code}><span className="mono">{b.code}</span> · {name(b)} – {b.address}</li>)}</ul></div>
        <div><div className="eyebrow">{t("rev.collectors")}</div><ul className="small">{(cols.data ?? []).map(c => <li key={c.collector_no}><span className="mono">{c.collector_no}</span> · {c.name} · {c.governorate}{!c.active && ` (${t("prl.inactive")})`}</li>)}</ul></div>
      </div>
    </div>
  );
}
