/*
 * FP 4 – stage 5: accounts payable. Invoices and claims lodged on the portal, commitment increases,
 * the Item Master, vendor enquiry, cheques, cash disbursement advices, payment freezes, sub-warrant
 * balances, payment data and the year end. Tabs depend on the role.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";
import { downloadCsv } from "./Governance";

const TABS: Record<string, string[]> = {
  SPENDING_UNIT: ["invoices", "increases", "vendors", "items"],
  MINISTRY_APPROVER: ["increases", "items", "subwarrants", "yearend"],
  TREASURY_HQ: ["invoices", "cheques", "cash", "freezes", "subwarrants", "analysis", "yearend", "vendors"],
  REGIONAL_TREASURY: ["cash", "cheques"],
  ACCOUNTANT: ["cheques", "analysis", "yearend", "vendors"],
  SUPER_USER: ["freezes"],
  BUDGET_DIRECTOR: ["items", "analysis", "yearend"],
  PROCUREMENT_OFFICER: ["items", "vendors"],
  AUDITOR: ["invoices", "cheques", "cash", "freezes", "subwarrants", "analysis", "yearend", "vendors", "items"],
  ADMIN: ["invoices", "cheques", "cash", "freezes", "subwarrants", "analysis", "yearend", "vendors", "items"],
};
export const payablesTabs = (role: string) => TABS[role] ?? [];
const thisYear = new Date().getFullYear();
const today = () => new Date().toISOString().slice(0, 10);

export function PayablesPage({ role, tab: initial }: { role: string; tab?: string }) {
  const { t } = useI18n();
  const tabs = payablesTabs(role);
  const tab = initial && tabs.includes(initial) ? initial : tabs[0];
  return (
    <section className="view">
      <h1>{t("ap.title")}</h1>
      <p className="muted">{t("ap.help")}</p>
      <div className="seg" role="tablist">
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/payables/${k}`)}>{t(`ap.tab_${k}`)}</button>)}
      </div>
      {tab === "invoices" && <Invoices role={role} />}
      {tab === "increases" && <Increases role={role} />}
      {tab === "items" && <Items role={role} />}
      {tab === "vendors" && <Vendors />}
      {tab === "cheques" && <Cheques role={role} />}
      {tab === "cash" && <Cash role={role} />}
      {tab === "freezes" && <PaymentFreezes role={role} />}
      {tab === "subwarrants" && <SubWarrants />}
      {tab === "analysis" && <Analysis />}
      {tab === "yearend" && <YearEnd role={role} />}
    </section>
  );
}

const useAct = () => {
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string, after?: () => void) => {
    setMsg(null); setError(null);
    try { const r = await fn(); setMsg(ok(r)); after?.(); return r; } catch (e) { setError(e); }
  };
  return { msg, error, act, setError };
};

/* ---------------- invoices ---------------- */

function Invoices({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const [filter, setFilter] = useState("");
  const list = useAsync(() => get<any[]>(`/api/invoices${filter ? `?status=${filter}` : ""}`), [filter]);
  const { msg, error, act } = useAct();
  const [reason, setReason] = useState<Record<number, string>>({});
  const unit = role === "SPENDING_UNIT";
  return (
    <div className="stack">
      {unit && <InvoiceForm onDone={r => { list.reload(); return r; }} />}
      <div className="row-between">
        <div className="seg" role="tablist" aria-label={t("ap.inv_filter")}>
          {[["", "rq.f_all"], ["LODGED", "ap.inv_LODGED"], ["REGISTERED", "ap.inv_REGISTERED"], ["REJECTED", "ap.inv_REJECTED"]].map(([v, k]) =>
            <button key={v} role="tab" aria-selected={filter === v} className={filter === v ? "on" : ""} onClick={() => setFilter(v)}>{t(k)}</button>)}
        </div>
        <button className="btn" onClick={() => downloadCsv(`/api/invoices${filter ? `?status=${filter}` : ""}`, "invoices")}>{t("ap.csv")}</button>
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="invoices">
        <thead><tr><th>{t("ap.invoice")}</th><th>{t("pp.supplier")}</th><th>{t("ap.order")}</th><th className="n">{t("field.amount")}</th><th className="n">{t("ap.advance_offset")}</th><th className="n">{t("ap.net")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{list.data.map(i => <tr key={i.id} data-testid={`inv-${i.invoice_no}`}>
          <td><b className="mono">{i.invoice_no}</b> <span className="small muted mono">{i.ref}</span>{i.via_portal && <> <span className="chip">{t("ap.via_portal")}</span></>}
            <div className="small muted">{day(i.invoice_date)} · {t("ap.due")} {day(i.due_date)} · {t(`ap.m_${i.payment_method}`)}</div></td>
          <td>{i.supplier_name}</td>
          <td className="mono small">{i.po_ref ?? i.requisition_ref}<div>{i.commitment_ref}{i.claim_registered_at && <> · <span className="chip ok">{t("ap.claim_registered")}</span></>}</div></td>
          <td className="n">{money(i.amount, i.currency)}</td><td className="n">{money(i.advance_offset, i.currency)}</td><td className="n"><b>{money(i.net, i.currency)}</b></td>
          <td><span className={`chip ${i.status === "REGISTERED" ? "ok" : i.status === "REJECTED" ? "bad" : "warn"}`}>{t(`ap.inv_${i.status}`)}</span>
            {i.document_ref && <div className="small"><a className="mono" href={`#/documents/${i.document_id}`}>{i.document_ref}</a> · {t(`status.${i.document_status}`)}</div>}
            {i.payment_order_ref && <div className="small mono">{i.payment_order_ref} · {t(`status.${i.payment_order_status}`)}</div>}
            {i.reject_reason && <div className="small muted">{i.reject_reason}</div>}</td>
          <td>{unit && i.status === "LODGED" && <div className="ctrl">
            <button className="btn primary" onClick={() => act(() => post("/api/invoices", { claimId: i.id }), r => t("ap.registered_msg", { ref: r.ref, net: money(r.net, i.currency) }), list.reload)}>{t("ap.register")}</button>
            <input aria-label={`${t("gl.reason")} ${i.invoice_no}`} placeholder={t("gl.reason")} value={reason[i.id] ?? ""} onChange={e => setReason({ ...reason, [i.id]: e.target.value })} />
            <button className="btn danger" onClick={() => act(() => post(`/api/invoices/${i.id}/reject`, { reason: reason[i.id] }), () => t("ap.rejected_msg"), list.reload)}>{t("ap.reject")}</button></div>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}

/** An invoice entered by the unit, or a claim lodged by the supplier (the portal reuses it). */
export function InvoiceForm({ onDone, portal, orders }: { onDone: (r: any) => any; portal?: boolean; orders?: any[] }) {
  const { t, money } = useI18n();
  const [open, setOpen] = useState(!!portal);
  const [f, setF] = useState({ orderRef: "", invoiceNo: "", invoiceDate: today(), dueDate: today(), paymentMethod: "EFT", amount: "" });
  const [lines, setLines] = useState([{ description: "", quantity: "1", unitPrice: "" }]);
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const isPo = f.orderRef.toUpperCase().startsWith("LPO-");
  const order = orders?.find(o => o.ref === f.orderRef);
  const total = isPo ? lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unitPrice || 0), 0) : Number(f.amount || 0);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setMsg(null);
    const body: any = { ...f, amount: isPo ? undefined : Number(f.amount), lines: isPo ? lines.map(l => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice) })) : undefined };
    try {
      const r = await post<any>(portal ? "/api/portal/claims" : "/api/invoices", body);
      setMsg(portal ? t("ap.lodged_msg", { ref: r.ref }) : t("ap.registered_msg", { ref: r.ref, net: money(r.net) }));
      setF({ ...f, invoiceNo: "", amount: "" }); setLines([{ description: "", quantity: "1", unitPrice: "" }]);
      onDone(r);
    } catch (err) { setError(err); }
  };
  if (!open) return <div className="ctrl"><button className="btn primary" onClick={() => setOpen(true)}>{t("ap.new_invoice")}</button></div>;
  return (
    <form className="panel form" onSubmit={submit} data-testid="invoice-form">
      <div className="eyebrow">{t(portal ? "ap.lodge_title" : "ap.new_invoice")}</div>
      <p className="small muted">{t(portal ? "ap.lodge_help" : "ap.invoice_help")}</p>
      <div className="grid3">
        <Field label={t("ap.order")} hint={t("ap.order_hint")}>{orders
          ? <select required value={f.orderRef} onChange={e => setF({ ...f, orderRef: e.target.value })}><option value="" />{orders.map(o => <option key={o.ref} value={o.ref}>{o.ref} · {o.description}</option>)}</select>
          : <input required dir="ltr" placeholder="LPO-2026-000001" value={f.orderRef} onChange={e => setF({ ...f, orderRef: e.target.value.toUpperCase() })} />}</Field>
        <Field label={t("ap.invoice_no")}><input required dir="ltr" value={f.invoiceNo} onChange={e => setF({ ...f, invoiceNo: e.target.value })} /></Field>
        {!portal && <Field label={t("ap.method")}><select value={f.paymentMethod} onChange={e => setF({ ...f, paymentMethod: e.target.value })}>{["EFT", "CHEQUE", "CASH"].map(m => <option key={m} value={m}>{t(`ap.m_${m}`)}</option>)}</select></Field>}
        <Field label={t("ap.invoice_date")}><input type="date" required value={f.invoiceDate} onChange={e => setF({ ...f, invoiceDate: e.target.value })} /></Field>
        <Field label={t("ap.due_date")}><input type="date" required value={f.dueDate} onChange={e => setF({ ...f, dueDate: e.target.value })} /></Field>
      </div>
      {order && <p className="small muted">{t("ap.open_on_order", { open: money(order.open, order.currency) })}</p>}
      {isPo ? <>
        <div className="tbl"><table><thead><tr><th>{t("rq.item")}</th><th className="n">{t("rq.qty")}</th><th className="n">{t("rq.unit_price")}</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => <tr key={i}>
            <td>{order?.details?.items ? <select required aria-label={`${t("rq.item")} ${i + 1}`} value={l.description} onChange={e => setLines(lines.map((x, j) => j === i ? { ...x, description: e.target.value } : x))}><option value="" />
              {order.details.items.map((it: any) => <option key={it.description} value={it.description}>{it.description}</option>)}</select>
              : <input required aria-label={`${t("rq.item")} ${i + 1}`} value={l.description} onChange={e => setLines(lines.map((x, j) => j === i ? { ...x, description: e.target.value } : x))} />}</td>
            <td><input required className="n" size={5} aria-label={`${t("rq.qty")} ${i + 1}`} value={l.quantity} onChange={e => setLines(lines.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} /></td>
            <td><input required className="n" size={9} aria-label={`${t("rq.unit_price")} ${i + 1}`} value={l.unitPrice} onChange={e => setLines(lines.map((x, j) => j === i ? { ...x, unitPrice: e.target.value } : x))} /></td>
            <td>{lines.length > 1 && <button type="button" className="btn small" onClick={() => setLines(lines.filter((_, j) => j !== i))}>{t("rq.remove")}</button>}</td></tr>)}</tbody></table></div>
        <div className="ctrl"><button type="button" className="btn" onClick={() => setLines([...lines, { description: "", quantity: "1", unitPrice: "" }])}>{t("rq.add_item")}</button></div>
      </> : <Field label={t("field.amount")}><input required dir="ltr" inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>}
      <p><b>{t("rq.total")}: {money(total)}</b></p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t(portal ? "ap.lodge" : "ap.register")}</button>{!portal && <button type="button" className="btn" onClick={() => setOpen(false)}>{t("common.cancel")}</button>}</div>
    </form>
  );
}

/* ---------------- commitment increases ---------------- */

function Increases({ role }: { role: string }) {
  const { t, money, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/commitment-increases"), []);
  const ks = useAsync(() => role === "SPENDING_UNIT" ? get<any[]>("/api/commitments?status=open") : Promise.resolve([]), [role]);
  const { msg, error, act } = useAct();
  const [f, setF] = useState({ commitmentId: "", amount: "", invoiceNo: "", reason: "" });
  const [why, setWhy] = useState<Record<number, string>>({});
  return (
    <div className="stack">
      <p className="small muted">{t("ap.inc_help")}</p>
      {role === "SPENDING_UNIT" && <form className="panel form" data-testid="increase-form" onSubmit={e => { e.preventDefault(); act(() => post("/api/commitment-increases", { ...f, commitmentId: Number(f.commitmentId), amount: Number(f.amount) }), () => t("ap.inc_proposed"), list.reload); }}>
        <div className="eyebrow">{t("ap.inc_new")}</div>
        <div className="grid3">
          <Field label={t("cm.commitment")}><select required value={f.commitmentId} onChange={e => setF({ ...f, commitmentId: e.target.value })}><option value="" />{(ks.data ?? []).filter(k => k.status === "ACTIVE").map(k => <option key={k.id} value={k.id}>{k.ref} · {k.supplier_name} · {money(k.amount, k.currency)}</option>)}</select></Field>
          <Field label={t("field.amount")}><input required dir="ltr" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label={t("ap.invoice_no")}><input dir="ltr" value={f.invoiceNo} onChange={e => setF({ ...f, invoiceNo: e.target.value })} /></Field>
        </div>
        <Field label={t("gl.reason")}><input required value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary">{t("ap.inc_propose")}</button></div>
      </form>}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="increases">
        <thead><tr><th>{t("cm.commitment")}</th><th className="n">{t("field.amount")}</th><th>{t("gl.reason")}</th><th>{t("ap.proposed_by")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{list.data.map(x => <tr key={x.id}>
          <td className="mono">{x.commitment_ref}<div className="small">{x.supplier_name} · {money(x.commitment_amount, x.currency)}</div></td>
          <td className="n">{money(x.amount, x.currency)}</td><td>{x.reason}{x.invoice_no && <div className="small mono">{x.invoice_no}</div>}</td>
          <td>{x.proposed_by_name} · {date(x.proposed_at)}</td>
          <td><span className={`chip ${x.status === "APPROVED" ? "ok" : x.status === "REJECTED" ? "bad" : "warn"}`}>{t(`ap.inc_${x.status}`)}</span>{x.decided_by_name && <div className="small">{x.decided_by_name}</div>}</td>
          <td>{x.canDecide && <div className="ctrl">
            <button className="btn primary" onClick={() => act(() => post(`/api/commitment-increases/${x.id}/decision`, { decision: "approve" }), () => t("ap.inc_approved"), list.reload)}>✒ {t("ap.approve")}</button>
            <input aria-label={`${t("gl.reason")} ${x.commitment_ref}`} placeholder={t("gl.reason")} value={why[x.id] ?? ""} onChange={e => setWhy({ ...why, [x.id]: e.target.value })} />
            <button className="btn danger" onClick={() => act(() => post(`/api/commitment-increases/${x.id}/decision`, { decision: "reject", reason: why[x.id] }), () => t("ap.inc_rejected"), list.reload)}>{t("ap.reject")}</button></div>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}

/* ---------------- Item Master ---------------- */

function Items({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const [search, setSearch] = useState("");
  const list = useAsync(() => get<any[]>(`/api/items${search ? `?search=${encodeURIComponent(search)}` : ""}`), [search]);
  const variance = useAsync(() => get<any[]>("/api/items/variance"), []);
  const keeper = ["BUDGET_DIRECTOR", "PROCUREMENT_OFFICER", "ADMIN"].includes(role);
  const { msg, error, act } = useAct();
  const [f, setF] = useState({ code: "", nameEn: "", nameAr: "", nameFr: "", unit: "", economic: "", indicativePrice: "", reason: "" });
  return (
    <div className="stack">
      <p className="small muted">{t("ap.items_help")}</p>
      {keeper && <form className="panel form" data-testid="item-form" onSubmit={e => { e.preventDefault(); act(() => post("/api/items", { ...f, indicativePrice: Number(f.indicativePrice) }), r => t(r.created ? "ap.item_created" : "ap.item_saved"), list.reload); }}>
        <div className="eyebrow">{t("ap.item_new")}</div>
        <div className="grid3">
          <Field label={t("ap.unspsc")} hint={t("ap.unspsc_hint")}><input required dir="ltr" maxLength={8} value={f.code} onChange={e => setF({ ...f, code: e.target.value })} /></Field>
          <Field label={t("bm.nameEn")}><input required value={f.nameEn} onChange={e => setF({ ...f, nameEn: e.target.value })} /></Field>
          <Field label={t("bm.nameAr")}><input required dir="rtl" value={f.nameAr} onChange={e => setF({ ...f, nameAr: e.target.value })} /></Field>
          <Field label={t("bm.nameFr")}><input required value={f.nameFr} onChange={e => setF({ ...f, nameFr: e.target.value })} /></Field>
          <Field label={t("bm.unit")}><input required value={f.unit} onChange={e => setF({ ...f, unit: e.target.value })} /></Field>
          <Field label={t("bm.f_economic")}><input dir="ltr" maxLength={4} value={f.economic} onChange={e => setF({ ...f, economic: e.target.value })} /></Field>
          <Field label={t("ap.indicative_price")}><input required dir="ltr" value={f.indicativePrice} onChange={e => setF({ ...f, indicativePrice: e.target.value })} /></Field>
          <Field label={t("ap.price_reason")}><input value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn primary">{t("bm.add")}</button></div>
      </form>}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      <div className="ctrl"><input aria-label={t("ap.item_search")} placeholder={t("ap.item_search")} value={search} onChange={e => setSearch(e.target.value)} />
        <button className="btn" onClick={() => downloadCsv("/api/items", "item-master")}>{t("ap.csv")}</button></div>
      {!list.data ? <Loading /> : <div className="tbl"><table data-testid="items">
        <thead><tr><th>{t("ap.unspsc")}</th><th>{t("ap.item")}</th><th>{t("bm.unit")}</th><th>{t("bm.f_economic")}</th><th className="n">{t("ap.indicative_price")}</th></tr></thead>
        <tbody>{list.data.map(i => <tr key={i.code} onClick={() => keeper && setF({ code: i.code, nameEn: i.name_en, nameAr: i.name_ar, nameFr: i.name_fr, unit: i.unit, economic: i.economic ?? "", indicativePrice: String(i.indicative_price), reason: "" })}>
          <td className="mono">{i.code}<div className="small muted">{i.segment.slice(0, 2)} · {i.family.slice(0, 4)} · {i.class.slice(0, 6)}</div></td>
          <td>{name(i)}</td><td>{i.unit}</td><td className="mono">{i.economic ?? "—"}</td><td className="n">{money(i.indicative_price, i.currency)}</td></tr>)}</tbody></table></div>}
      <div className="eyebrow">{t("ap.variance")}</div>
      <ErrorNote error={variance.error} />
      {!variance.data ? <Loading /> : !variance.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="variance">
        <thead><tr><th>{t("ap.item")}</th><th className="n">{t("ap.indicative_price")}</th><th className="n">{t("ap.average_paid")}</th><th className="n">{t("ap.variance_pct")}</th><th className="n">{t("ap.purchases")}</th></tr></thead>
        <tbody>{variance.data.map(v => <tr key={v.code}><td><span className="mono">{v.code}</span> {name(v)}</td><td className="n">{money(v.indicative_price)}</td><td className="n">{money(v.average_price)}</td>
          <td className={`n ${v.variance_pct > 10 ? "neg" : ""}`}>{v.variance_pct}%</td><td className="n">{v.purchases}</td></tr>)}</tbody></table></div>}
    </div>
  );
}

/* ---------------- vendor enquiry ---------------- */

const FIELDS = ["", "name", "short_name", "registration_no", "tax_id", "address", "mobile", "iban", "invoice_no", "po_ref", "payment_order", "date", "value", "invoice_status"];
function Vendors() {
  const { t, money } = useI18n();
  const [q, setQ] = useState(""), [field, setField] = useState("");
  const hits = useAsync(() => q.trim().length >= 2 ? get<any[]>(`/api/suppliers/enquiry?q=${encodeURIComponent(q)}${field ? `&field=${field}` : ""}`) : Promise.resolve([]), [q, field]);
  const [sel, setSel] = useState<number | null>(null);
  const hist = useAsync(() => sel ? get<any>(`/api/suppliers/${sel}/history`) : Promise.resolve(null), [sel]);
  return (
    <div className="stack">
      <p className="small muted">{t("ap.vendor_help")}</p>
      <div className="grid3">
        <Field label={t("ap.vendor_search")}><input list="vendor-hits" value={q} onChange={e => setQ(e.target.value)} placeholder="Al-Sham, *Damascus*, LPO-2026-…" /></Field>
        <Field label={t("ap.vendor_field")}><select value={field} onChange={e => setField(e.target.value)}>{FIELDS.map(x => <option key={x} value={x}>{t(x ? `ap.vf_${x}` : "ap.vf_any")}</option>)}</select></Field>
      </div>
      <datalist id="vendor-hits">{(hits.data ?? []).map((s: any) => <option key={s.id} value={s.name} />)}</datalist>
      <ErrorNote error={hits.error} />
      {(hits.data ?? []).length > 0 && <div className="tbl"><table data-testid="vendor-hits">
        <thead><tr><th>{t("pp.supplier")}</th><th>{t("ap.matched")}</th><th /></tr></thead>
        <tbody>{hits.data!.map((s: any) => <tr key={s.id}><td><b>{s.name}</b> <span className="mono small">{s.ref}</span><div className="small muted">{s.short_name} · {s.tax_id} · {s.mobile}</div></td>
          <td className="small">{s.matches.map((m: any, i: number) => <div key={i}>{t(`ap.vf_${m.field}`)}: <span className="mono">{m.value}</span></div>)}</td>
          <td><button className="btn small" onClick={() => setSel(s.id)}>{t("ap.history")}</button></td></tr>)}</tbody></table></div>}
      {hist.data && <div className="panel stack" data-testid="vendor-history">
        <div className="eyebrow">{t("ap.history")} · {hist.data.supplier.name}</div>
        <div className="tbl"><table><thead><tr><th>{t("ct.year")}</th><th className="n">{t("ap.orders")}</th><th className="n">{t("ap.ordered")}</th><th className="n">{t("ap.invoices")}</th><th className="n">{t("ap.invoiced")}</th><th className="n">{t("ap.payments")}</th><th className="n">{t("cm.paid")}</th><th className="n">{t("ap.days_to_pay")}</th></tr></thead>
          <tbody>{hist.data.years.map((y: any) => <tr key={y.year}><td>{y.year}</td><td className="n">{y.orders}</td><td className="n">{money(y.ordered)}</td><td className="n">{y.invoices}</td><td className="n">{money(y.invoiced)}</td><td className="n">{y.payments}</td><td className="n">{money(y.paid)}</td><td className="n">{y.average_days_to_pay ?? "—"}</td></tr>)}</tbody></table></div>
        <p className="small muted">{t("ap.retention", { n: hist.data.retentionYears })}</p>
      </div>}
    </div>
  );
}

/* ---------------- cheques ---------------- */

function Cheques({ role }: { role: string }) {
  const { t, money, date } = useI18n();
  const hq = role === "TREASURY_HQ";
  const regs = useAsync(() => get<any[]>("/api/cheque-registers"), []);
  const waiting = useAsync(() => get<any[]>("/api/payables/awaiting?method=CHEQUE"), []);
  const [status, setStatus] = useState("ISSUED");
  const cheques = useAsync(() => get<any[]>(`/api/cheques${status ? `?status=${status}` : ""}`), [status]);
  const { msg, error, act } = useAct();
  const [sel, setSel] = useState<number[]>([]);
  const [account, setAccount] = useState("SY-CBS-TSA-0001"), [printer, setPrinter] = useState("");
  const [batch, setBatch] = useState<number | null>(null);
  const [reg, setReg] = useState({ bankAccount: "SY-CBS-TSA-0001", year: String(thisYear + 1), firstNo: "", bankCode: "CBS" });
  const [manual, setManual] = useState<Record<number, string>>({});
  const [clear, setClear] = useState<number[]>([]);
  const reload = () => { waiting.reload(); cheques.reload(); regs.reload(); };
  return (
    <div className="stack">
      <p className="small muted">{t("ap.cheques_help")}</p>
      {msg && <div className="note ok" role="status">{msg}{batch && <> <PrintButton form="cheques" id={batch} compact label={t("ap.print_cheques")} /> <PrintButton form="cheque-usage" id={batch} compact label={t("ap.usage_report")} /></>}</div>}
      <ErrorNote error={error || waiting.error} />
      <div className="eyebrow">{t("ap.registers")}</div>
      {regs.data && <ul className="small">{regs.data.map((r: any) => <li key={r.id}><span className="mono">{r.bank_account}</span> · {r.year} · {t("ap.reg_line", { first: r.first_no, next: r.next_no, issued: r.issued })}</li>)}</ul>}
      {hq && <form className="ctrl" data-testid="register-form" onSubmit={e => { e.preventDefault(); act(() => post("/api/cheque-registers", { ...reg, year: Number(reg.year), firstNo: Number(reg.firstNo) }), () => t("ap.reg_created"), reload); }}>
        <input aria-label={t("ap.bank_account")} dir="ltr" value={reg.bankAccount} onChange={e => setReg({ ...reg, bankAccount: e.target.value })} />
        <input aria-label={t("ct.year")} dir="ltr" size={5} value={reg.year} onChange={e => setReg({ ...reg, year: e.target.value })} />
        <input aria-label={t("ap.first_no")} placeholder={t("ap.first_no")} dir="ltr" value={reg.firstNo} onChange={e => setReg({ ...reg, firstNo: e.target.value })} />
        <button className="btn">{t("ap.reg_create")}</button></form>}
      <div className="eyebrow">{t("ap.awaiting_cheque")}</div>
      {!waiting.data ? <Loading /> : !waiting.data.length ? <p className="muted">{t("common.none")}</p> : <>
        <div className="tbl"><table data-testid="awaiting-cheques">
          <thead><tr><th /><th>{t("pay.ref")}</th><th>{t("pay.beneficiary")}</th><th className="n">{t("field.amount")}</th><th /></tr></thead>
          <tbody>{waiting.data.map(p => <tr key={p.id}>
            <td>{hq && !p.frozen && <input type="checkbox" aria-label={`${t("rq.select")} ${p.ref}`} checked={sel.includes(p.id)} onChange={e => setSel(e.target.checked ? [...sel, p.id] : sel.filter(x => x !== p.id))} />}</td>
            <td className="mono">{p.ref}<div className="small"><a href={`#/documents/${p.document_id}`}>{p.document_ref}</a></div></td>
            <td>{p.beneficiary_name}{p.frozen && <> <span className="chip bad">{t("ap.frozen")}</span></>}</td><td className="n">{money(p.amount, p.currency)}</td>
            <td>{hq && <div className="ctrl"><input aria-label={`${t("ap.manual_no")} ${p.ref}`} placeholder={t("ap.manual_no")} dir="ltr" size={9} value={manual[p.id] ?? ""} onChange={e => setManual({ ...manual, [p.id]: e.target.value })} />
              <button className="btn small" onClick={() => act(() => post(`/api/payment-orders/${p.id}/manual-cheque`, { chequeNo: Number(manual[p.id]) }), r => t("ap.manual_done", { no: r.chequeNo }), reload)}>{t("ap.manual")}</button></div>}</td>
          </tr>)}</tbody></table></div>
        {hq && sel.length > 0 && <div className="ctrl" data-testid="print-cheques">
          <input aria-label={t("ap.bank_account")} dir="ltr" value={account} onChange={e => setAccount(e.target.value)} />
          <input aria-label={t("ap.printer")} placeholder={t("ap.printer")} value={printer} onChange={e => setPrinter(e.target.value)} />
          <button className="btn primary" onClick={() => act(() => post<any>("/api/cheques/print", { paymentOrderIds: sel, bankAccount: account, printer }), r => { setBatch(r.batchId); setSel([]); return t("ap.printed", { n: r.cheques.length, from: r.cheques[0].chequeNo, to: r.cheques[r.cheques.length - 1].chequeNo }); }, reload)}>{t("ap.print_n", { n: sel.length })}</button></div>}
      </>}
      <div className="row-between"><div className="eyebrow">{t("ap.cheque_list")}</div>
        <div className="seg" role="tablist" aria-label={t("ap.cheque_list")}>{[["ISSUED", "ap.chq_ISSUED"], ["CLEARED", "ap.chq_CLEARED"], ["VOID", "ap.chq_VOID"], ["", "rq.f_all"]].map(([v, k]) =>
          <button key={v} role="tab" aria-selected={status === v} className={status === v ? "on" : ""} onClick={() => setStatus(v)}>{t(k)}</button>)}</div></div>
      {!cheques.data ? <Loading /> : !cheques.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="cheques">
        <thead><tr><th /><th>{t("ap.cheque_no")}</th><th>{t("pay.beneficiary")}</th><th className="n">{t("field.amount")}</th><th>{t("pay.ref")}</th><th>{t("field.status")}</th></tr></thead>
        <tbody>{cheques.data.map(c => <tr key={c.id}>
          <td>{c.status === "ISSUED" && ["TREASURY_HQ", "ACCOUNTANT"].includes(role) && <input type="checkbox" aria-label={`${t("rq.select")} ${c.cheque_no}`} checked={clear.includes(c.cheque_no)} onChange={e => setClear(e.target.checked ? [...clear, c.cheque_no] : clear.filter(x => x !== c.cheque_no))} />}</td>
          <td className="mono">{c.cheque_no}{c.manual && <> <span className="chip">{t("ap.manual")}</span></>}<div className="small">{c.bank_account}</div></td>
          <td>{c.payee}</td><td className="n">{money(c.amount, c.currency)}</td><td className="mono small">{c.payment_order_ref}<div>{c.batch_ref}</div></td>
          <td><span className={`chip ${c.status === "CLEARED" ? "ok" : c.status === "VOID" ? "bad" : "warn"}`}>{t(`ap.chq_${c.status}`)}</span>{c.cleared_on && <div className="small">{c.cleared_on}</div>}{c.void_reason && <div className="small muted">{c.void_reason}</div>}</td>
        </tr>)}</tbody></table></div>}
      {clear.length > 0 && <div className="ctrl"><button className="btn" onClick={() => act(() => post<any>("/api/cheques/clear", { bankAccount: "SY-CBS-TSA-0001", chequeNos: clear, clearedOn: today() }), r => { setClear([]); return t("ap.cleared", { n: r.cleared.length }); }, reload)}>{t("ap.mark_cleared", { n: clear.length })}</button></div>}
      <p className="small muted">{t("ap.cheques_note")} {date(new Date().toISOString())}</p>
    </div>
  );
}

/* ---------------- cash disbursement advices ---------------- */

function Cash({ role }: { role: string }) {
  const { t, money, name } = useI18n();
  const list = useAsync(() => get<any[]>("/api/cash-advices"), []);
  const waiting = useAsync(() => get<any[]>("/api/payables/awaiting?method=CASH"), []);
  const branches = useAsync(() => get<any[]>("/api/bank-branches"), []);
  const { msg, error, act } = useAct();
  const [f, setF] = useState({ paymentOrderId: "", branchCode: "", releaseDate: today(), collectorName: "", collectorIdNo: "", employeeNo: "", purpose: "" });
  const can = ["TREASURY_HQ", "REGIONAL_TREASURY"].includes(role);
  const reload = () => { list.reload(); waiting.reload(); };
  return (
    <div className="stack">
      <p className="small muted">{t("ap.cash_help")}</p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {can && (waiting.data ?? []).length > 0 && <form className="panel form" data-testid="cash-form" onSubmit={e => { e.preventDefault(); act(() => post<any>("/api/cash-advices", { ...f, paymentOrderId: Number(f.paymentOrderId), employeeNo: f.employeeNo || undefined }), r => t("ap.cash_prepared", { ref: r.ref, channel: t(`ap.ch_${r.channel}`) }), reload); }}>
        <div className="eyebrow">{t("ap.cash_new")}</div>
        <div className="grid3">
          <Field label={t("pay.ref")}><select required value={f.paymentOrderId} onChange={e => setF({ ...f, paymentOrderId: e.target.value })}><option value="" />{waiting.data!.map(p => <option key={p.id} value={p.id}>{p.ref} · {p.beneficiary_name} · {money(p.amount, p.currency)}</option>)}</select></Field>
          <Field label={t("ap.branch")}><select required value={f.branchCode} onChange={e => setF({ ...f, branchCode: e.target.value })}><option value="" />{(branches.data ?? []).map(b => <option key={b.code} value={b.code}>{b.bank_name} – {b.code}{b.link_reliable ? "" : ` (${t("ap.courier")})`}</option>)}</select></Field>
          <Field label={t("ap.release_date")}><input type="date" required value={f.releaseDate} onChange={e => setF({ ...f, releaseDate: e.target.value })} /></Field>
          <Field label={t("ap.collector")}><input required value={f.collectorName} onChange={e => setF({ ...f, collectorName: e.target.value })} /></Field>
          <Field label={t("ap.collector_id")}><input required dir="ltr" value={f.collectorIdNo} onChange={e => setF({ ...f, collectorIdNo: e.target.value })} /></Field>
          <Field label={t("ap.employee_no")}><input dir="ltr" placeholder="EMP-00003" value={f.employeeNo} onChange={e => setF({ ...f, employeeNo: e.target.value.toUpperCase() })} /></Field>
        </div>
        <Field label={t("ap.purpose")}><input required value={f.purpose} onChange={e => setF({ ...f, purpose: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn primary">{t("ap.cash_prepare")}</button></div>
      </form>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="cash-advices">
        <thead><tr><th>{t("ap.advice")}</th><th>{t("ap.branch")}</th><th>{t("ap.collector")}</th><th className="n">{t("field.amount")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{list.data.map(a => <tr key={a.id} data-testid={`cda-${a.ref}`}>
          <td className="mono">{a.ref}<div className="small">{a.payment_order_ref} · {name({ name_en: a.unit_en, name_ar: a.unit_ar, name_fr: a.unit_fr })}</div></td>
          <td>{a.bank_name}<div className="small muted">{a.branch_address}</div></td>
          <td>{a.collector_name}<div className="small mono">{a.collector_id_no}</div><div className="small">{a.purpose}</div></td>
          <td className="n">{money(a.amount, a.currency)}<div className="small">{t("ap.release_on", { date: a.release_date })}</div></td>
          <td><span className={`chip ${a.status === "PREPARED" ? "warn" : a.status === "CANCELLED" ? "bad" : "ok"}`}>{t(`ap.cda_${a.status}`)}</span>{a.channel && <div className="small">{t(`ap.ch_${a.channel}`)}</div>}</td>
          <td><PrintButton form="cash-advice" id={a.id} compact />{a.canSend && <button className="btn primary small" onClick={() => act(() => post<any>(`/api/cash-advices/${a.id}/send`), r => t("ap.cash_sent", { ref: r.ref, channel: t(`ap.ch_${r.channel}`) }), reload)}>{t("ap.cash_send")}</button>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}

/* ---------------- payment freezes ---------------- */

function PaymentFreezes({ role }: { role: string }) {
  const { t, money, date } = useI18n();
  const list = useAsync(() => get<any[]>("/api/payment-freezes"), []);
  const sups = useAsync(() => role === "TREASURY_HQ" ? get<any[]>("/api/suppliers") : Promise.resolve([]), [role]);
  const { msg, error, act } = useAct();
  const [f, setF] = useState({ supplierId: "", invoiceNo: "", spendingUnitId: "", economic: "", minAmount: "", allClaims: false, reason: "", password: "" });
  const [lift, setLift] = useState<Record<number, { reason: string; password: string }>>({});
  return (
    <div className="stack">
      <p className="small muted">{t("ap.pf_help")}</p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {role === "TREASURY_HQ" && <form className="panel form" data-testid="pfreeze-form" onSubmit={e => { e.preventDefault(); act(() => post("/api/payment-freezes", { ...f, supplierId: f.supplierId ? Number(f.supplierId) : undefined, minAmount: f.minAmount === "" ? undefined : Number(f.minAmount) }), () => { setF({ ...f, password: "" }); return t("ap.pf_frozen"); }, list.reload); }}>
        <div className="eyebrow">{t("ap.pf_new")}</div>
        <div className="grid3">
          <Field label={t("pp.supplier")}><select value={f.supplierId} onChange={e => setF({ ...f, supplierId: e.target.value })}><option value="" />{(sups.data ?? []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          <Field label={t("ap.invoice_no")}><input dir="ltr" value={f.invoiceNo} onChange={e => setF({ ...f, invoiceNo: e.target.value })} /></Field>
          <Field label={t("fz.unit")}><input dir="ltr" placeholder="SU-0203-01" value={f.spendingUnitId} onChange={e => setF({ ...f, spendingUnitId: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("bm.f_economic")}><input dir="ltr" value={f.economic} onChange={e => setF({ ...f, economic: e.target.value })} /></Field>
          <Field label={t("ap.pf_min_amount")}><input dir="ltr" value={f.minAmount} onChange={e => setF({ ...f, minAmount: e.target.value })} /></Field>
          <Field label={t("ap.pf_all")}><input type="checkbox" checked={f.allClaims} onChange={e => setF({ ...f, allClaims: e.target.checked })} /></Field>
        </div>
        <Field label={t("gl.reason")}><input required value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
        <Field label={t("ap.password_again")}><input type="password" required autoComplete="current-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></Field>
        <div className="ctrl"><button className="btn danger">{t("ap.pf_freeze")}</button></div>
      </form>}
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="payment-freezes">
        <thead><tr><th>{t("fz.scope")}</th><th>{t("gl.reason")}</th><th>{t("fz.by")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{list.data.map(z => <tr key={z.id}>
          <td>{z.all_claims ? t("ap.pf_all") : [z.supplier_name, z.invoice_no, z.spending_unit_id, z.economic && `${z.economic}…`, z.min_amount !== null && `≥ ${money(z.min_amount)}`].filter(Boolean).join(" · ")}</td>
          <td>{z.reason}</td><td>{z.frozen_by_name} · {date(z.frozen_at)}</td>
          <td>{z.lifted_at ? <span className="chip">{t("fz.lifted")} · {z.lifted_by_name}</span> : <span className="chip bad">{t("fz.active")}</span>}</td>
          <td>{role === "SUPER_USER" && !z.lifted_at && <div className="ctrl">
            <input aria-label={`${t("gl.reason")} ${z.id}`} placeholder={t("gl.reason")} value={lift[z.id]?.reason ?? ""} onChange={e => setLift({ ...lift, [z.id]: { password: lift[z.id]?.password ?? "", reason: e.target.value } })} />
            <input type="password" aria-label={`${t("ap.password_again")} ${z.id}`} placeholder={t("ap.password_again")} autoComplete="current-password" value={lift[z.id]?.password ?? ""} onChange={e => setLift({ ...lift, [z.id]: { reason: lift[z.id]?.reason ?? "", password: e.target.value } })} />
            <button className="btn" onClick={() => act(() => post(`/api/payment-freezes/${z.id}/lift`, lift[z.id] ?? {}), () => t("ap.pf_lifted"), list.reload)}>{t("ap.pf_lift")}</button></div>}</td>
        </tr>)}</tbody></table></div>}
    </div>
  );
}

/* ---------------- sub-warrant balances, payment data ---------------- */

function SubWarrants() {
  const { t, money, name } = useI18n();
  const list = useAsync(() => get<any[]>("/api/payables/sub-warrants"), []);
  return (
    <div className="stack">
      <p className="small muted">{t("ap.sw_help")}</p>
      <ErrorNote error={list.error} />
      <div className="ctrl"><button className="btn" onClick={() => downloadCsv("/api/payables/sub-warrants", "sub-warrant-balances")}>{t("ap.csv")}</button></div>
      {!list.data ? <Loading /> : <div className="tbl"><table data-testid="sub-warrants">
        <thead><tr><th>{t("field.line")}</th><th>{t("rq.agency")}</th><th className="n">{t("ap.limit")}</th><th className="n">{t("ap.in_payment")}</th><th className="n">{t("cm.paid")}</th><th className="n">{t("ap.balance")}</th></tr></thead>
        <tbody>{list.data.map((r, i) => <tr key={i}><td><span className="mono">{r.line}</span> · {name(r)}</td><td>{r.agency ? name({ name_en: r.agency_en, name_ar: r.agency_ar, name_fr: r.agency_fr }) : "—"}</td>
          <td className="n">{r.limit === null ? t("ap.no_limit") : money(r.limit, r.currency)}</td><td className="n">{money(r.in_payment, r.currency)}</td><td className="n">{money(r.paid, r.currency)}</td>
          <td className={`n ${r.balance !== null && r.balance < 0 ? "neg" : ""}`}><b>{r.balance === null ? "—" : money(r.balance, r.currency)}</b></td></tr>)}</tbody></table></div>}
    </div>
  );
}

function Analysis() {
  const { t, money, name } = useI18n();
  const [by, setBy] = useState("type");
  const [from, setFrom] = useState(`${thisYear}-01-01`), [to, setTo] = useState(today());
  const a = useAsync(() => get<any>(`/api/payables/analysis?by=${by}&from=${from}&to=${to}`), [by, from, to]);
  return (
    <div className="stack">
      <p className="small muted">{t("ap.analysis_help")}</p>
      <div className="grid3">
        <Field label={t("ap.analyse_by")}><select value={by} onChange={e => setBy(e.target.value)}>{["type", "method", "unit", "ministry", "period", "classification", "region"].map(x => <option key={x} value={x}>{t(`ap.by_${x}`)}</option>)}</select></Field>
        <Field label={t("rq.from")}><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field>
        <Field label={t("rq.to")}><input type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>
      </div>
      <ErrorNote error={a.error} />
      <div className="ctrl"><button className="btn" onClick={() => downloadCsv(`/api/payables/analysis?by=${by}&from=${from}&to=${to}`, `payments-by-${by}`)}>{t("ap.csv")}</button></div>
      {!a.data ? <Loading /> : <div className="tbl"><table data-testid="analysis">
        <thead><tr><th>{t(`ap.by_${by}`)}</th><th className="n">{t("ap.payments")}</th><th className="n">{t("ap.m_EFT")}</th><th className="n">{t("ap.m_CHEQUE")}</th><th className="n">{t("ap.m_CASH")}</th><th className="n">{t("field.amount")} ({t("common.syp")})</th></tr></thead>
        <tbody>{a.data.rows.map((r: any) => <tr key={r.key}><td>{by === "type" ? t(`ap.type_${r.key}`) : by === "method" ? t(`ap.m_${r.key}`) : r.name_en ? <>{name(r)} <span className="mono small">{r.key}</span></> : <span className="mono">{r.key}</span>}</td>
          <td className="n">{r.payments}</td><td className="n">{r.eft}</td><td className="n">{r.cheques}</td><td className="n">{r.cash}</td><td className="n">{money(r.amount_syp)}</td></tr>)}
          <tr className="total"><td colSpan={5}><b>{t("rep.total")}</b></td><td className="n"><b>{money(a.data.total)}</b></td></tr></tbody></table></div>}
    </div>
  );
}

/* ---------------- year end ---------------- */

const REPORTS = ["by_unit", "by_agency", "by_classification", "by_vendor", "by_contract", "vendor_history", "unit_reconciliation", "bank_reconciliation"];
function YearEnd({ role }: { role: string }) {
  const { t, money } = useI18n();
  const [year, setYear] = useState(thisYear);
  const [report, setReport] = useState("by_unit");
  const st = useAsync(() => get<any>(`/api/year-end/status?year=${year}`), [year]);
  const rep = useAsync(() => get<any>(`/api/year-end/reports/${report}?year=${year}`), [year, report]);
  const { msg, error, act } = useAct();
  const hq = role === "TREASURY_HQ";
  const fmt = (k: string, v: any) => typeof v === "number" && !/(count|requests|payments|invoices|orders|lodged$|processed$|cancelled$|pending$|rejected$|contracts|unmatched|outstanding$)/.test(k) ? money(v) : v ?? "—";
  return (
    <div className="stack">
      <p className="small muted">{t("ap.ye_help")}</p>
      <div className="grid3">
        <Field label={t("ct.year")}><select value={year} onChange={e => setYear(Number(e.target.value))}>{[thisYear, thisYear - 1, thisYear - 2].map(y => <option key={y} value={y}>{y}</option>)}</select></Field>
        <Field label={t("ap.report")}><select value={report} onChange={e => setReport(e.target.value)}>{REPORTS.map(r => <option key={r} value={r}>{t(`ap.rep_${r}`)}</option>)}</select></Field>
      </div>
      {st.data && <p className="small" data-testid="ye-status">{t("ap.ye_status", { online: st.data.invoicesOnLine, archived: st.data.invoicesArchived, from: String(st.data.purgeAllowedFrom) })}
        {st.data.decemberOpen ? ` · ${t("ap.ye_dec_open")}` : ` · ${t("ap.ye_dec_closed")}`}{st.data.runs.map((r: any) => ` · ${t(`ap.run_${r.kind}`)} ✓`).join("")}</p>}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || rep.error} />
      {hq && <div className="ctrl" data-testid="ye-actions">
        <button className="btn" onClick={() => act(() => post<any>("/api/year-end/mark", { year }), r => t("ap.ye_marked", { n: r.marked, open: r.stillOpen }), st.reload)}>{t("ap.run_MARK")}</button>
        <button className="btn" onClick={() => act(() => post<any>("/api/year-end/purge", { year }), r => t("ap.ye_purged", { n: r.archived, kept: r.keptOnLine }), st.reload)}>{t("ap.run_PURGE")}</button>
        <button className="btn" onClick={() => act(() => post<any>("/api/year-end/carry-forward", { year }), r => t("ap.ye_carried", { n: r.accounts, to: String(r.toYear) }), st.reload)}>{t("ap.run_CARRY")}</button>
        <button className="btn ghost" onClick={() => downloadCsv(`/api/year-end/purge-report?year=${year}`, `purge-audit-${year}`)}>{t("ap.purge_report")}</button>
      </div>}
      <div className="ctrl">
        <button className="btn" onClick={() => downloadCsv(`/api/year-end/reports/${report}?year=${year}`, `year-end-${report}-${year}`)}>{t("ap.csv")}</button>
        <PrintButton form="export" id={report} compact label={t("ap.hard_copy")} path={`/api/year-end/reports/${report}?year=${year}&format=pdf&title=${encodeURIComponent(t(`ap.rep_${report}`))}`} />
      </div>
      {!rep.data ? <Loading /> : !rep.data.rows.length ? <p className="muted">{t("common.none")}</p> : <div className="tbl"><table data-testid="ye-report">
        <thead><tr>{rep.data.columns.map((c: string) => <th key={c}>{t(`ap.col_${c}`)}</th>)}</tr></thead>
        <tbody>{rep.data.rows.map((r: any, i: number) => <tr key={i}>{rep.data.columns.map((c: string) => <td key={c} className={typeof r[c] === "number" ? "n" : ""}>{fmt(c, r[c])}</td>)}</tr>)}</tbody></table></div>}
    </div>
  );
}
