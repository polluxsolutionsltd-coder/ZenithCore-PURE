/*
 * FP 2 – stage 4: requisitions (purchase, travel, general expense), those awaiting funds, purchase
 * orders and their advances; deleting a commitment after confirmation; freezes of commitments.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";

const chip = (s: string) => s === "FUNDS_COMMITTED" ? "ok" : s === "DELETED" ? "bad" : "warn";

export function Requisitions({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const [filter, setFilter] = useState("");
  const list = useAsync(() => get<any[]>(`/api/requisitions${filter ? `?status=${filter}` : ""}`), [filter]);
  const [sel, setSel] = useState<number[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const [results, setResults] = useState<any[]>([]);
  const rows = list.data ?? [];
  const chosen = rows.filter(r => sel.includes(r.id));
  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); list.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      {role === "SPENDING_UNIT" && <NewRequisition onDone={r => { setMsg(t(r.status === "AWAITING_FUNDS" ? "rq.created_waiting" : "rq.created_committed", { ref: r.ref })); list.reload(); }} />}
      <div className="seg" role="tablist" aria-label={t("rq.filter")}>
        {[["", "rq.f_all"], ["AWAITING_FUNDS", "rq.st_AWAITING_FUNDS"], ["FUNDS_COMMITTED", "rq.st_FUNDS_COMMITTED"], ["DELETED", "rq.st_DELETED"]].map(([v, k]) =>
          <button key={v} role="tab" aria-selected={filter === v} className={filter === v ? "on" : ""} onClick={() => { setFilter(v); setSel([]); }}>{t(k)}</button>)}
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {results.length > 0 && <ul className="small">{results.map(r => <li key={r.id} className={r.error ? "neg" : ""}>{r.ref ?? `#${r.id}`}: {r.error ? t(`error.${r.error}`) : t("rq.st_FUNDS_COMMITTED")}</li>)}</ul>}
      {role === "SPENDING_UNIT" && sel.length > 0 && !confirming && <div className="ctrl"><button className="btn primary" onClick={() => setConfirming(true)}>{t("rq.commit_selected", { n: sel.length })}</button></div>}
      {confirming && <div className="panel stack" role="alertdialog" aria-label={t("rq.confirm_title")} data-testid="confirm-commit">
        <div className="eyebrow">{t("rq.confirm_title")}</div>
        <ul>{chosen.map(r => <li key={r.id}><b className="mono">{r.ref}</b> · {r.description} · {money(r.amount, r.currency)} · {t("rq.available_now")}: {money(r.available, r.currency)}</li>)}</ul>
        <div className="ctrl">
          <button className="btn primary" onClick={() => act(() => post<any>("/api/requisitions/commit", { ids: sel }).then(r => { setResults(r.results); setSel([]); setConfirming(false); }), t("rq.commit_done"))}>{t("rq.confirm_commit")}</button>
          <button className="btn" onClick={() => setConfirming(false)}>{t("common.cancel")}</button>
        </div>
      </div>}
      {!list.data ? <Loading /> : !rows.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="requisitions">
        <thead><tr><th /><th>{t("rq.requisition")}</th><th>{t("rq.kind")}</th><th>{t("pp.supplier")}</th><th className="n">{t("cm.amount")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id} data-testid={`rq-${r.ref}`}>
          <td>{r.status === "AWAITING_FUNDS" && role === "SPENDING_UNIT" && <input type="checkbox" aria-label={`${t("rq.select")} ${r.ref}`} checked={sel.includes(r.id)} onChange={e => setSel(e.target.checked ? [...sel, r.id] : sel.filter(x => x !== r.id))} />}</td>
          <td><b className="mono">{r.ref}</b><div className="small">{r.description}</div><div className="small muted"><span className="mono">{r.budget_line_id}</span> · {name({ name_en: r.line_en, name_ar: r.line_ar, name_fr: r.line_fr })}</div>
            {r.commitment_ref && <div className="small">{t("cm.commitment")}: <span className="mono">{r.commitment_ref}</span> ({t(`cm.status_${r.commitment_status}`)})</div>}
            {r.po_ref && <div className="small">{t("rq.po")}: <span className="mono">{r.po_ref}</span>{r.advance_amount > 0 && <> · {t("rq.advance")}: {money(r.advance_amount, r.currency)} {r.advance_ref ? <span className="mono">{r.advance_ref}</span> : role === "SPENDING_UNIT" && r.commitment_status === "ACTIVE" && <button className="btn small" onClick={() => act(() => post(`/api/purchase-orders/${r.po_id}/advance`, {}), t("rq.advance_raised"))}>{t("rq.raise_advance")}</button>}</>}</div>}</td>
          <td>{t(`rq.k_${r.kind}`)}</td>
          <td>{r.supplier_name}</td>
          <td className="n">{money(r.amount, r.currency)}</td>
          <td><span className={`chip ${chip(r.status)}`}>{t(`rq.st_${r.status}`)}</span>
            {r.status === "AWAITING_FUNDS" && (r.frozen ? <div className="small neg">{t("rq.frozen")}</div> : r.fundsNow ? <div className="small pos">{t("rq.funds_now")}</div> : <div className="small muted">{t("rq.available_now")}: {money(r.available, r.currency)}</div>)}
            {r.delete_reason && <div className="small muted">{r.delete_reason}</div>}</td>
          <td>{r.po_id && <PrintButton form="lpo" id={r.po_id} compact />}
            {r.status === "AWAITING_FUNDS" && role === "SPENDING_UNIT" && <div className="ctrl">
              <input aria-label={`${t("gl.reason")} ${r.ref}`} placeholder={t("gl.reason")} value={reason[r.id] ?? ""} onChange={e => setReason({ ...reason, [r.id]: e.target.value })} />
              <button className="btn" onClick={() => act(() => post(`/api/requisitions/${r.id}/delete`, { reason: reason[r.id] }), t("rq.deleted", { ref: r.ref }))}>{t("rq.delete")}</button></div>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}

function NewRequisition({ onDone }: { onDone: (r: any) => void }) {
  const { t, money, name } = useI18n();
  const lines = useAsync(() => get<any[]>("/api/budget-lines"), []);
  const sups = useAsync(() => get<any[]>("/api/suppliers"), []);
  const agencies = useAsync(() => get<any>("/api/sub-warrants/recipients").then(r => r.orgs).catch(() => []), []);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("PURCHASE");
  const [f, setF] = useState<any>({ budgetLineId: "", supplierId: "", agencyId: "", description: "", amount: "", employeeNo: "", advancePercent: "0", deliverTo: "", deliverBy: "" });
  const [items, setItems] = useState([{ description: "", quantity: "1", unitPrice: "" }]);
  const [tr, setTr] = useState({ destination: "", from: "", to: "", purpose: "", perDiem: "", transport: "" });
  const [error, setError] = useState<any>(null);
  const year = new Date().getFullYear();
  const line = lines.data?.find(l => l.id === f.budgetLineId);
  const total = kind === "PURCHASE" ? items.reduce((s, i) => s + Number(i.quantity || 0) * Number(i.unitPrice || 0), 0) : Number(f.amount || 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    const body: any = { kind, budgetLineId: f.budgetLineId, description: f.description, agencyId: f.agencyId || null };
    if (kind === "PURCHASE") Object.assign(body, { supplierId: Number(f.supplierId), items: items.map(i => ({ description: i.description, quantity: Number(i.quantity), unitPrice: Number(i.unitPrice) })), advancePercent: Number(f.advancePercent), deliverTo: f.deliverTo, deliverBy: f.deliverBy || undefined });
    if (kind === "TRAVEL") Object.assign(body, { employeeNo: f.employeeNo, amount: Number(f.amount) || undefined, travel: { ...tr, perDiem: tr.perDiem ? Number(tr.perDiem) : undefined, transport: tr.transport ? Number(tr.transport) : undefined } });
    if (kind === "GENERAL") Object.assign(body, { supplierId: Number(f.supplierId), amount: Number(f.amount) });
    try { const r = await post("/api/requisitions", body); onDone(r); lines.reload(); setOpen(false); } catch (err) { setError(err); }
  };
  if (!open) return <div className="ctrl"><button className="btn primary" onClick={() => setOpen(true)}>{t("rq.new")}</button></div>;
  return (
    <form className="panel form" onSubmit={submit} data-testid="new-requisition">
      <div className="eyebrow">{t("rq.new")}</div>
      <p className="small muted">{t(`rq.help_${kind}`)}</p>
      <div className="grid3">
        <Field label={t("rq.kind")}><select value={kind} onChange={e => setKind(e.target.value)}>{["PURCHASE", "TRAVEL", "GENERAL"].map(k => <option key={k} value={k}>{t(`rq.k_${k}`)}</option>)}</select></Field>
        <Field label={t("field.line")} hint={line ? `${t("field.available")}: ${money(line.available, line.currency)}` : undefined}><select required value={f.budgetLineId} onChange={e => setF({ ...f, budgetLineId: e.target.value })}><option value="" />{(lines.data ?? []).filter(l => l.year === year).map(l => <option key={l.id} value={l.id}>{l.id} · {name(l)}</option>)}</select></Field>
        {kind !== "TRAVEL"
          ? <Field label={t("pp.supplier")}><select required value={f.supplierId} onChange={e => setF({ ...f, supplierId: e.target.value })}><option value="" />{(sups.data ?? []).filter(s => s.status === "ACTIVE" && !s.employee_no).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          : <Field label={t("rq.traveller")} hint={t("rq.traveller_hint")}><input required dir="ltr" placeholder="EMP-00003" value={f.employeeNo} onChange={e => setF({ ...f, employeeNo: e.target.value.toUpperCase() })} /></Field>}
      </div>
      <Field label={t("field.description")}><input required value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></Field>
      {(agencies.data ?? []).length > 0 && <Field label={t("rq.agency")}><select value={f.agencyId} onChange={e => setF({ ...f, agencyId: e.target.value })}><option value="">{t("rq.own_unit")}</option>{agencies.data.map((a: any) => <option key={a.id} value={a.id}>{name(a)}</option>)}</select></Field>}
      {kind === "PURCHASE" && <>
        <div className="tbl"><table><thead><tr><th>{t("rq.item")}</th><th className="n">{t("rq.qty")}</th><th className="n">{t("rq.unit_price")}</th><th className="n">{t("rq.total")}</th><th /></tr></thead>
          <tbody>{items.map((it, i) => <tr key={i}>
            <td><input required aria-label={`${t("rq.item")} ${i + 1}`} value={it.description} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} /></td>
            <td><input required className="n" size={5} aria-label={`${t("rq.qty")} ${i + 1}`} value={it.quantity} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} /></td>
            <td><input required className="n" size={9} aria-label={`${t("rq.unit_price")} ${i + 1}`} value={it.unitPrice} onChange={e => setItems(items.map((x, j) => j === i ? { ...x, unitPrice: e.target.value } : x))} /></td>
            <td className="n">{money(Number(it.quantity || 0) * Number(it.unitPrice || 0))}</td>
            <td>{items.length > 1 && <button type="button" className="btn small" onClick={() => setItems(items.filter((_, j) => j !== i))}>{t("rq.remove")}</button>}</td></tr>)}</tbody></table></div>
        <div className="ctrl"><button type="button" className="btn" onClick={() => setItems([...items, { description: "", quantity: "1", unitPrice: "" }])}>{t("rq.add_item")}</button></div>
        <div className="grid3">
          <Field label={t("rq.advance_pct")}><input dir="ltr" value={f.advancePercent} onChange={e => setF({ ...f, advancePercent: e.target.value })} /></Field>
          <Field label={t("rq.deliver_to")}><input value={f.deliverTo} onChange={e => setF({ ...f, deliverTo: e.target.value })} /></Field>
          <Field label={t("rq.deliver_by")}><input type="date" value={f.deliverBy} onChange={e => setF({ ...f, deliverBy: e.target.value })} /></Field>
        </div>
      </>}
      {kind === "TRAVEL" && <div className="grid3">
        <Field label={t("rq.destination")}><input required value={tr.destination} onChange={e => setTr({ ...tr, destination: e.target.value })} /></Field>
        <Field label={t("rq.from")}><input required type="date" value={tr.from} onChange={e => setTr({ ...tr, from: e.target.value })} /></Field>
        <Field label={t("rq.to")}><input required type="date" value={tr.to} onChange={e => setTr({ ...tr, to: e.target.value })} /></Field>
        <Field label={t("rq.purpose")}><input required value={tr.purpose} onChange={e => setTr({ ...tr, purpose: e.target.value })} /></Field>
        <Field label={t("rq.per_diem")}><input dir="ltr" value={tr.perDiem} onChange={e => setTr({ ...tr, perDiem: e.target.value })} /></Field>
        <Field label={t("rq.transport")}><input dir="ltr" value={tr.transport} onChange={e => setTr({ ...tr, transport: e.target.value })} /></Field>
      </div>}
      {kind === "GENERAL" && <Field label={t("field.amount")} hint={t("rq.general_hint")}><input required dir="ltr" inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>}
      {kind !== "TRAVEL" && <p><b>{t("rq.total")}: {money(total, line?.currency)}</b></p>}
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("rq.enter")}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t("common.cancel")}</button></div>
    </form>
  );
}

/** FP 2.4: the commitment shown in full before the user confirms its deletion. */
export function DeleteCommitment({ id, onDone }: { id: number; onDone: (msg: string) => void }) {
  const { t, money, name } = useI18n();
  const chk = useAsync(() => get<any>(`/api/commitments/${id}/deletion`), [id]);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<any>(null);
  if (!chk.data) return <><ErrorNote error={chk.error} /><Loading /></>;
  const k = chk.data.commitment;
  return (
    <div className="panel stack" role="alertdialog" aria-label={t("cm.delete_title")} data-testid="delete-commitment">
      <div className="eyebrow">{t("cm.delete_title")}</div>
      <dl className="small" style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px 16px" }}>
        <div><dt>{t("cm.commitment")}</dt><dd className="mono" style={{ margin: 0 }}>{k.ref}</dd></div>
        <div><dt>{t("pp.supplier")}</dt><dd style={{ margin: 0 }}>{k.supplier_name}</dd></div>
        <div><dt>{t("cm.amount")}</dt><dd style={{ margin: 0 }}>{money(k.amount, k.currency)}</dd></div>
        <div><dt>{t("field.line")}</dt><dd style={{ margin: 0 }}><span className="mono">{k.budget_line_id}</span> · {name(k)}</dd></div>
        <div><dt>{t("field.description")}</dt><dd style={{ margin: 0 }}>{k.description}</dd></div>
        <div><dt>{t("field.status")}</dt><dd style={{ margin: 0 }}>{chk.data.status === "FUNDS_COMMITTED" ? t("rq.st_FUNDS_COMMITTED") : t(`cm.status_${k.status}`)}</dd></div>
      </dl>
      {chk.data.claims.length > 0 && <ul className="small">{chk.data.claims.map((d: any) => <li key={d.ref}>{d.ref} · {t(`status.${d.status}`)} · {money(d.amount, k.currency)}</li>)}</ul>}
      {!chk.data.deletable ? <div className="note bad" role="status">{t(`error.${chk.data.reason}`)}</div> : <>
        <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>
        <ErrorNote error={error} />
        <div className="ctrl"><button className="btn danger" onClick={() => post(`/api/commitments/${id}/delete`, { confirm: true, reason }).then(() => onDone(t("cm.deleted", { ref: k.ref }))).catch(setError)}>{t("cm.confirm_delete")}</button>
          <button className="btn" onClick={() => onDone("")}>{t("common.cancel")}</button></div>
      </>}
    </div>
  );
}

/** FP 2.5.1: freezes of new commitments on a classification, for a unit or an agency. */
export function Freezes({ role }: { role: string }) {
  const { t, date, name } = useI18n();
  const list = useAsync(() => get<any[]>("/api/commitment-freezes"), []);
  const [f, setF] = useState({ ministryId: "", fund: "", economic: "", programme: "", spendingUnitId: "", agencyId: "", reason: "" });
  const [lift, setLift] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const can = ["TREASURY_HQ", "BUDGET_DIRECTOR", "MINISTRY_APPROVER"].includes(role);
  const act = async (fn: () => Promise<any>, ok: string) => { setError(null); setMsg(null); try { await fn(); setMsg(ok); list.reload(); } catch (e) { setError(e); } };
  return (
    <div className="stack">
      <p className="small muted">{t("fz.help")}</p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {can && <form className="panel form" data-testid="new-freeze" onSubmit={e => { e.preventDefault(); act(() => post("/api/commitment-freezes", Object.fromEntries(Object.entries(f).filter(([, v]) => v))), t("fz.frozen")); }}>
        <div className="eyebrow">{t("fz.new")}</div>
        <div className="grid3">
          {role !== "MINISTRY_APPROVER" && <Field label={t("fz.ministry")}><input dir="ltr" required placeholder="MIN-0203" value={f.ministryId} onChange={e => setF({ ...f, ministryId: e.target.value.toUpperCase() })} /></Field>}
          <Field label={t("bm.f_fund")}><input dir="ltr" value={f.fund} onChange={e => setF({ ...f, fund: e.target.value })} /></Field>
          <Field label={t("bm.f_economic")}><input dir="ltr" value={f.economic} onChange={e => setF({ ...f, economic: e.target.value })} /></Field>
          <Field label={t("bm.f_programme")}><input dir="ltr" value={f.programme} onChange={e => setF({ ...f, programme: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("fz.unit")}><input dir="ltr" placeholder="SU-0203-01" value={f.spendingUnitId} onChange={e => setF({ ...f, spendingUnitId: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("fz.agency")}><input dir="ltr" value={f.agencyId} onChange={e => setF({ ...f, agencyId: e.target.value.toUpperCase() })} /></Field>
        </div>
        <Field label={t("gl.reason")}><input required value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary">{t("fz.freeze")}</button></div>
      </form>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="freezes">
        <thead><tr><th>{t("fz.scope")}</th><th>{t("gl.reason")}</th><th>{t("fz.by")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{list.data.map(z => <tr key={z.id}>
          <td>{name(z)}{z.fund && ` · ${t("bm.f_fund")} ${z.fund}`}{z.programme && ` · ${z.programme}`}{z.economic && ` · ${z.economic}…`}{z.spending_unit_id && <> · <span className="mono">{z.spending_unit_id}</span></>}{z.agency_id && <> · <span className="mono">{z.agency_id}</span></>}</td>
          <td>{z.reason}</td><td>{z.frozen_by_name} · {date(z.frozen_at)}</td>
          <td>{z.lifted_at ? <span className="chip">{t("fz.lifted")} · {z.lifted_by_name}</span> : <span className="chip bad">{t("fz.active")}</span>}</td>
          <td>{can && !z.lifted_at && <div className="ctrl"><input aria-label={`${t("gl.reason")} ${z.id}`} placeholder={t("gl.reason")} value={lift[z.id] ?? ""} onChange={e => setLift({ ...lift, [z.id]: e.target.value })} />
            <button className="btn" onClick={() => act(() => post(`/api/commitment-freezes/${z.id}/lift`, { reason: lift[z.id] }), t("fz.lifted_msg"))}>{t("fz.lift")}</button></div>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}
