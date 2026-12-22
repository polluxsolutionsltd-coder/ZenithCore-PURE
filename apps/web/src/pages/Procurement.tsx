/*
 * GRP 3 – Procurement and FMIS 3 – Commitment control.
 *  - Spending units request purchases and commit small ones directly.
 *  - The ministry's procurement officer opens a request, records bids and proposes the award.
 *  - The ministry approves the award (signed); the award raises a commitment.
 *  - The Financial Controller visas commitments at or above the threshold.
 *  - Payment requests are drawn on active commitments.
 */
import React, { useState } from "react";
import { PrintButton } from "../components/PrintButton";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";
import { DeleteCommitment, Freezes, Requisitions } from "./Requisitions";

const TABS = ["procurements", "requisitions", "commitments", "freezes", "suppliers"] as const;
type Tab = typeof TABS[number];
const lineName = (x: any) => ({ name_en: x.line_en, name_ar: x.line_ar, name_fr: x.line_fr });
const chip = (status: string) => ["AWARDED", "ACTIVE", "CLOSED"].includes(status) ? "ok" : ["CANCELLED", "REFUSED", "SUSPENDED"].includes(status) ? "bad" : "warn";

export function ProcurementPage({ role, tab: initial }: { role: string; tab?: Tab }) {
  const { t } = useI18n();
  const tab: Tab = initial ?? (role === "FIN_CONTROLLER" ? "commitments" : "procurements");
  return (
    <section className="view">
      <h1>{t("pp.title")}</h1>
      <p className="muted">{t("pp.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/procurement/${k}`)}>{t(`pp.tab_${k}`)}</button>)}
      </div>
      {tab === "procurements" && <Procurements role={role} />}
      {tab === "requisitions" && <Requisitions role={role} />}
      {tab === "commitments" && <Commitments role={role} />}
      {tab === "freezes" && <Freezes role={role} />}
      {tab === "suppliers" && <Suppliers role={role} />}
    </section>
  );
}

/* ---------------- Procurements ---------------- */

function Procurements({ role }: { role: string }) {
  const { t, money, name, day } = useI18n();
  const list = useAsync(() => get<any[]>("/api/procurements"), []);
  const [openId, setOpenId] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="stack">
      {role === "SPENDING_UNIT" && <NewProcurement onDone={r => { setMsg(t("pp.requested", { ref: r.ref, method: t(`pp.method_${r.method}`) })); list.reload(); }} />}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : list.data.map(p => (
        <article key={p.id} className="panel stack" data-testid={`pp-${p.ref}`}>
          <div className="row-between">
            <div><b className="mono">{p.ref}</b> · {p.title} · <b>{money(p.estimate)}</b></div>
            <div className="ctrl">
              <span className="chip">{t(`pp.method_${p.method}`)}</span>
              <span className={`chip ${chip(p.status)}`}>{t(`pp.status_${p.status}`)}</span>
              <button className="btn" aria-expanded={openId === p.id} onClick={() => setOpenId(openId === p.id ? null : p.id)}>{openId === p.id ? t("pp.hide") : t("pp.details")}{p.actions.length > 0 && " •"}</button>
            </div>
          </div>
          <div className="small muted">{name({ name_en: p.unit_en, name_ar: p.unit_ar, name_fr: p.unit_fr })} · <span className="mono">{p.budget_line_id}</span>
            {p.closing_date && ` · ${t("pp.closing", { date: day(p.closing_date) })}`} · {t("pp.bids_n", { n: p.bids })}
            {p.commitment_ref && <> · {t("cm.commitment")} <a className="mono" href="#/procurement/commitments">{p.commitment_ref}</a></>}</div>
          {openId === p.id && <ProcurementDetail id={p.id} onChange={m => { setMsg(m); list.reload(); }} />}
        </article>
      ))}
    </div>
  );
}

function NewProcurement({ onDone }: { onDone: (r: any) => void }) {
  const { t, money, name } = useI18n();
  const lines = useAsync(() => get<any[]>("/api/budget-lines"), []);
  const [f, setF] = useState({ budgetLineId: "", title: "", estimate: "" });
  const [error, setError] = useState<any>(null);
  const year = new Date().getFullYear();
  const line = lines.data?.find(l => l.id === f.budgetLineId);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { const r = await post("/api/procurements", { ...f, estimate: Number(f.estimate) }); setF({ budgetLineId: f.budgetLineId, title: "", estimate: "" }); onDone(r); lines.reload(); } catch (err) { setError(err); }
  };
  return (
    <form className="panel form" onSubmit={submit} data-testid="new-procurement">
      <div className="eyebrow">{t("pp.new")}</div>
      <div className="grid2">
        <Field label={t("field.line")}><select required value={f.budgetLineId} onChange={e => setF({ ...f, budgetLineId: e.target.value })}><option value="" />{(lines.data ?? []).filter(l => l.year === year).map(l => <option key={l.id} value={l.id}>{l.id} · {name(l)}</option>)}</select></Field>
        <Field label={t("pp.estimate")} hint={line ? `${t("field.available")}: ${money(line.available, line.currency)}` : undefined}><input required dir="ltr" inputMode="decimal" value={f.estimate} onChange={e => setF({ ...f, estimate: e.target.value })} /></Field>
      </div>
      <Field label={t("pp.what")}><input required value={f.title} onChange={e => setF({ ...f, title: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("pp.request")}</button></div>
    </form>
  );
}

function ProcurementDetail({ id, onChange }: { id: number; onChange: (msg: string) => void }) {
  const { t, money, day, date } = useI18n();
  const p = useAsync(() => get<any>(`/api/procurements/${id}`), [id]);
  const sups = useAsync(() => get<any[]>("/api/suppliers"), []);
  const [error, setError] = useState<any>(null);
  const [closing, setClosing] = useState(new Date().toISOString().slice(0, 10));
  const [bid, setBid] = useState({ supplierId: "", amount: "", compliant: true, note: "" });
  const [choice, setChoice] = useState<number | null>(null);
  const [justification, setJustification] = useState("");
  const [reason, setReason] = useState("");
  const act = async (path: string, body: any, msg: string) => {
    setError(null);
    try { const r = await post(`/api/procurements/${id}/${path}`, body); p.reload(); onChange(msg.replace("{commitment}", r?.commitment?.ref ?? "")); return r; } catch (e) { setError(e); }
  };
  if (!p.data) return p.error ? <ErrorNote error={p.error} /> : <Loading />;
  const d = p.data, cur = d.line.currency;
  const has = (a: string) => d.actions.includes(a);
  const bidders = new Set(d.bids.map((b: any) => b.supplier_id));
  const chosen = d.bids.find((b: any) => b.id === choice);
  return (
    <div className="stack" data-testid="pp-detail">
      {d.status === "AWARDED" && <div className="row-end"><PrintButton form="purchase-order" id={d.id} label={t("print.purchase_order")} /></div>}
      <dl className="facts">
        <dt>{t("pp.method")}</dt><dd>{t(`pp.method_${d.method}`)} · {t("pp.min_bids", { n: d.min_bids })}</dd>
        <dt>{t("field.line")}</dt><dd><span className="mono">{d.line.id}</span> · {money(d.availability.available, cur)} {t("pp.available_now")}</dd>
        {d.closing_date && <><dt>{t("pp.closing_date")}</dt><dd>{day(d.closing_date)}</dd></>}
        {d.justification && <><dt>{t("pp.justification")}</dt><dd>{d.justification}</dd></>}
        {d.decision_reason && <><dt>{t("gl.reason")}</dt><dd>{d.decision_reason}</dd></>}
      </dl>
      {d.bids.length > 0 && <div className="tbl"><table data-testid="bids">
        <thead><tr>{has("propose") && <th />}<th>{t("pp.supplier")}</th><th className="n">{t("pp.bid_amount")}</th><th>{t("pp.compliance")}</th><th>{t("pp.note")}</th></tr></thead>
        <tbody>{d.bids.map((b: any) => (
          <tr key={b.id} className={b.proposed ? "group" : ""}>
            {has("propose") && <td><input type="radio" name={`bid-${id}`} aria-label={b.supplier_name} disabled={!b.compliant} checked={choice === b.id} onChange={() => setChoice(b.id)} /></td>}
            <td>{b.supplier_name} <span className="mono small muted">{b.supplier_ref}</span>{b.proposed && <> <span className="chip warn">{t("pp.proposed")}</span></>}</td>
            <td className="n">{money(b.amount, cur)}{b.lowest && <> <span className="chip ok">{t("pp.lowest")}</span></>}</td>
            <td>{b.compliant ? <span className="chip ok">{t("pp.compliant")}</span> : <span className="chip bad">{t("pp.not_compliant")}</span>}</td>
            <td className="small">{b.note}</td>
          </tr>))}</tbody>
      </table></div>}
      {d.signed && <div className="small">{d.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>} {t("gl.decided_by", { who: d.decided_by_name, at: date(d.decided_at) })}</div>}
      <ErrorNote error={error} />
      {has("open") && <div className="row-end ctrl">
        <Field label={t("pp.closing_date")}><input type="date" value={closing} onChange={e => setClosing(e.target.value)} /></Field>
        <button className="btn primary" onClick={() => act("open", { closingDate: closing }, t("pp.opened_msg", { ref: d.ref }))}>{t("pp.open")}</button>
      </div>}
      {has("bid") && <form className="grid4" onSubmit={async e => { e.preventDefault(); const r = await act("bids", { ...bid, supplierId: Number(bid.supplierId), amount: Number(bid.amount) }, t("pp.bid_msg", { ref: d.ref })); if (r) setBid({ supplierId: "", amount: "", compliant: true, note: "" }); }} data-testid="record-bid">
        <Field label={t("pp.supplier")}><select required value={bid.supplierId} onChange={e => setBid({ ...bid, supplierId: e.target.value })}><option value="" />{(sups.data ?? []).filter(s => s.status === "ACTIVE" && !bidders.has(s.id)).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label={t("pp.bid_amount")}><input required dir="ltr" inputMode="decimal" value={bid.amount} onChange={e => setBid({ ...bid, amount: e.target.value })} /></Field>
        <Field label={t("pp.compliance")}><select value={bid.compliant ? "1" : "0"} onChange={e => setBid({ ...bid, compliant: e.target.value === "1" })}><option value="1">{t("pp.compliant")}</option><option value="0">{t("pp.not_compliant")}</option></select></Field>
        <Field label={t("pp.note")}><input value={bid.note} onChange={e => setBid({ ...bid, note: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn">{t("pp.record_bid")}</button></div>
      </form>}
      {has("propose") && <div className="row-end ctrl">
        <Field label={t("pp.justification")} hint={chosen && !chosen.lowest ? t("pp.justification_hint") : undefined}><input value={justification} onChange={e => setJustification(e.target.value)} /></Field>
        <button className="btn primary" disabled={!choice} onClick={() => act("propose", { bidId: choice, justification }, t("pp.proposed_msg", { ref: d.ref }))}>{t("pp.propose")}</button>
      </div>}
      {(has("approve") || has("cancel")) && <div className="row-end ctrl">
        <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>
        {has("approve") && <button className="btn primary" onClick={() => act("award", { decision: "approve", reason }, t("pp.awarded_msg", { ref: d.ref }))}>✒ {t("pp.approve_award")}</button>}
        {has("reject") && <button className="btn danger" onClick={() => act("award", { decision: "reject", reason }, t("pp.sent_back_msg", { ref: d.ref }))}>{t("pp.send_back")}</button>}
        {has("cancel") && <button className="btn" onClick={() => act("cancel", { reason }, t("pp.cancelled_msg", { ref: d.ref }))}>{t("pp.cancel")}</button>}
      </div>}
    </div>
  );
}

/* ---------------- Commitments ---------------- */

function Commitments({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const [filter, setFilter] = useState("open");
  const list = useAsync(() => get<any[]>(`/api/commitments${filter ? `?status=${filter}` : ""}`), [filter]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const act = async (k: any, path: string, body: any, m: string) => {
    setError(null); setMsg(null);
    try { await post(`/api/commitments/${k.id}/${path}`, { ...body, reason: reasons[k.id] }); setMsg(t(m, { ref: k.ref })); list.reload(); } catch (e) { setError(e); }
  };
  const rows = list.data ?? [];
  const tot = rows.reduce((s, k) => ({ amount: s.amount + (k.currency === "SYP" ? k.amount : 0), drawn: s.drawn + (k.currency === "SYP" ? k.drawn : 0), remaining: s.remaining + (k.currency === "SYP" ? k.remaining : 0) }), { amount: 0, drawn: 0, remaining: 0 });
  return (
    <div className="stack">
      {role === "SPENDING_UNIT" && <NewCommitment onDone={r => { setMsg(t(r.status === "ACTIVE" ? "cm.created_active" : "cm.created_pending", { ref: r.ref })); list.reload(); }} />}
      <div className="row-between">
        <div className="seg" role="tablist" aria-label={t("cm.filter")}>
          {[["open", "cm.f_open"], ["", "cm.f_all"]].map(([v, k]) => <button key={v} role="tab" aria-selected={filter === v} className={filter === v ? "on" : ""} onClick={() => setFilter(v)}>{t(k)}</button>)}
        </div>
        <button className="btn" onClick={() => downloadCsv(`/api/commitments${filter ? `?status=${filter}` : ""}`, "commitments").catch(setError)}>{t("cm.csv")}</button>
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {deleting && <DeleteCommitment id={deleting} onDone={m => { setDeleting(null); if (m) { setMsg(m); list.reload(); } }} />}
      {!list.data ? <Loading /> : !rows.length ? <p className="muted">{t("common.none")}</p> : (
        <div className="tbl"><table data-testid="commitments">
          <thead><tr><th>{t("cm.commitment")}</th><th>{t("pp.supplier")}</th><th className="n">{t("cm.amount")}</th><th className="n">{t("cm.drawn")}</th><th className="n">{t("cm.paid")}</th><th className="n">{t("cm.remaining")}</th><th>{t("field.status")}</th><th /></tr></thead>
          <tbody>
            {rows.map(k => (
              <tr key={k.id} data-testid={`cm-${k.ref}`}>
                <td><b className="mono">{k.ref}</b>{k.procurement_ref && <span className="small muted"> · {k.procurement_ref}</span>}{k.contract_ref && <> · <a className="mono small" href={`#/contracts/${k.contract_id}`}>{k.contract_ref}</a></>}<div className="small">{k.description}</div><div className="small muted"><span className="mono">{k.budget_line_id}</span> · {name(lineName(k))}</div></td>
                <td>{k.supplier_name}{k.supplier_status === "SUSPENDED" && <> <span className="chip bad">{t("sup.status_SUSPENDED")}</span></>}</td>
                <td className="n">{money(k.amount, k.currency)}</td>
                <td className="n">{money(k.drawn, k.currency)}</td>
                <td className="n">{money(k.paid, k.currency)}</td>
                <td className="n"><b>{money(k.remaining, k.currency)}</b></td>
                <td><span className={`chip ${chip(k.status)}`}>{t(`cm.status_${k.status}`)}</span>{k.signed && <> <span className="chip ok">✓ {t("cm.visa_signed")}</span></>}</td>
                <td><PrintButton form="commitment" id={k.id} compact />{role === "SPENDING_UNIT" && ["ACTIVE", "PENDING_VISA"].includes(k.status) && <button className="btn small" onClick={() => setDeleting(k.id)}>{t("cm.delete")}</button>}{k.actions.length > 0 && <div className="ctrl">
                  {k.actions.includes("draw") && <button className="btn primary" onClick={() => go(`/documents/new/commitment/${k.id}`)}>{t("cm.draw")}</button>}
                  {(k.actions.includes("refuse") || k.actions.includes("close")) && <input aria-label={`${t("gl.reason")} ${k.ref}`} placeholder={t("gl.reason")} value={reasons[k.id] ?? ""} onChange={e => setReasons({ ...reasons, [k.id]: e.target.value })} />}
                  {k.actions.includes("grant") && <button className="btn primary" onClick={() => act(k, "visa", { decision: "grant" }, "cm.visa_granted_msg")}>✒ {t("cm.grant")}</button>}
                  {k.actions.includes("refuse") && <button className="btn danger" onClick={() => act(k, "visa", { decision: "refuse" }, "cm.visa_refused_msg")}>{t("cm.refuse")}</button>}
                  {k.actions.includes("close") && <button className="btn" onClick={() => act(k, "close", {}, "cm.closed_msg")}>{t("cm.close")}</button>}
                </div>}</td>
              </tr>
            ))}
            {rows.some(k => k.currency === "SYP") && <tr className="total"><td colSpan={2}><b>{t("rep.total")}</b> <span className="small muted">({t("common.syp")})</span></td><td className="n">{money(tot.amount)}</td><td className="n">{money(tot.drawn)}</td><td /><td className="n">{money(tot.remaining)}</td><td colSpan={2} /></tr>}
          </tbody>
        </table></div>
      )}
    </div>
  );
}

function NewCommitment({ onDone }: { onDone: (r: any) => void }) {
  const { t, money, name } = useI18n();
  const lines = useAsync(() => get<any[]>("/api/budget-lines"), []);
  const sups = useAsync(() => get<any[]>("/api/suppliers"), []);
  const [f, setF] = useState({ budgetLineId: "", supplierId: "", description: "", amount: "" });
  const [error, setError] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const year = new Date().getFullYear();
  const line = lines.data?.find(l => l.id === f.budgetLineId);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { const r = await post("/api/commitments", { ...f, supplierId: Number(f.supplierId), amount: Number(f.amount) }); setF({ ...f, description: "", amount: "" }); onDone(r); lines.reload(); } catch (err) { setError(err); }
  };
  if (!open) return <div className="ctrl"><button className="btn" onClick={() => setOpen(true)}>{t("cm.new_direct")}</button></div>;
  return (
    <form className="panel form" onSubmit={submit} data-testid="new-commitment">
      <div className="eyebrow">{t("cm.new_direct")}</div>
      <p className="small muted">{t("cm.direct_help")}</p>
      <div className="grid2">
        <Field label={t("field.line")}><select required value={f.budgetLineId} onChange={e => setF({ ...f, budgetLineId: e.target.value })}><option value="" />{(lines.data ?? []).filter(l => l.year === year).map(l => <option key={l.id} value={l.id}>{l.id} · {name(l)}</option>)}</select></Field>
        <Field label={t("pp.supplier")}><select required value={f.supplierId} onChange={e => setF({ ...f, supplierId: e.target.value })}><option value="" />{(sups.data ?? []).filter(s => s.status === "ACTIVE").map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      </div>
      <Field label={t("field.description")}><input required value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
      <Field label={t("field.amount")} hint={line ? `${t("field.available")}: ${money(line.available, line.currency)}` : undefined}><input required dir="ltr" inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("cm.raise")}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t("common.cancel")}</button></div>
    </form>
  );
}

/* ---------------- Suppliers ---------------- */

function Suppliers({ role }: { role: string }) {
  const { t } = useI18n();
  const list = useAsync(() => get<any[]>("/api/suppliers"), []);
  const [f, setF] = useState({ name: "", taxId: "", iban: "" });
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const officer = role === "PROCUREMENT_OFFICER";
  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setMsg(null);
    try { const r = await post("/api/suppliers", f); setMsg(t("sup.added", { ref: r.ref })); setF({ name: "", taxId: "", iban: "" }); list.reload(); } catch (err) { setError(err); }
  };
  const status = async (s: any, to: string) => {
    setError(null); setMsg(null);
    try { await post(`/api/suppliers/${s.id}/status`, { status: to, reason: reasons[s.id] }); list.reload(); } catch (err) { setError(err); }
  };
  return (
    <div className="stack">
      {officer && <form className="panel form" onSubmit={add} data-testid="new-supplier">
        <div className="eyebrow">{t("sup.new")}</div>
        <div className="grid2">
          <Field label={t("sup.name")}><input required value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></Field>
          <Field label={t("sup.tax_id")}><input required dir="ltr" className="mono" value={f.taxId} onChange={e => setF({ ...f, taxId: e.target.value })} /></Field>
        </div>
        <Field label={t("field.iban")}><input required dir="ltr" className="mono" value={f.iban} onChange={e => setF({ ...f, iban: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary">{t("sup.register")}</button></div>
      </form>}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : (
        <div className="tbl"><table data-testid="suppliers">
          <thead><tr><th>{t("sup.name")}</th><th>{t("sup.tax_id")}</th><th>{t("field.iban")}</th><th className="n">{t("sup.open_commitments")}</th><th className="n">{t("sup.rating")}</th><th>{t("field.status")}</th>{officer && <th />}</tr></thead>
          <tbody>{list.data.map(s => (
            <tr key={s.id}>
              <td>{s.name} <span className="mono small muted">{s.ref}</span></td>
              <td className="mono" dir="ltr">{s.tax_id}</td>
              <td className="mono small" dir="ltr">{s.iban}</td>
              <td className="n">{s.open_commitments}</td>
              <td className="n">{s.rating === null || s.rating === undefined ? <span className="muted">—</span> : <span title={t("sup.rating_hint", { n: s.rated_contracts })}>{s.rating} / 5</span>}</td>
              <td><span className={`chip ${chip(s.status)}`}>{t(`sup.status_${s.status}`)}</span>{s.status_reason && <div className="small muted">{s.status_reason}</div>}</td>
              {officer && <td><div className="ctrl">
                <input aria-label={`${t("gl.reason")} ${s.ref}`} placeholder={t("gl.reason")} value={reasons[s.id] ?? ""} onChange={e => setReasons({ ...reasons, [s.id]: e.target.value })} />
                {s.status === "ACTIVE" ? <button className="btn danger" onClick={() => status(s, "SUSPENDED")}>{t("sup.suspend")}</button> : <button className="btn" onClick={() => status(s, "ACTIVE")}>{t("sup.reinstate")}</button>}
              </div></td>}
            </tr>))}</tbody>
        </table></div>
      )}
    </div>
  );
}
