/*
 * GRP 4 – Fixed assets and stores.
 *  - Register: assets from paid capital requests and the legacy register; disposal.
 *  - Capitalise: settled capital payments still to register as assets (stores officer).
 *  - Depreciation: monthly signed runs by the accountant.
 *  - Stores: items, receipts, issues to units, counts.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";
import { AssetDetail, AssetReports, Templates, Transactions } from "./AssetsMore";

const TABS = ["register", "capitalise", "depreciation", "transactions", "reports", "templates", "stores"] as const;
type Tab = typeof TABS[number];
const chip = (s: string) => s === "ACTIVE" ? "ok" : ["DISPOSED", "MERGED"].includes(s) ? "bad" : "warn";

export function AssetsPage({ role, tab: initial }: { role: string; tab?: Tab }) {
  const { t } = useI18n();
  const tab: Tab = initial ?? (role === "ACCOUNTANT" ? "depreciation" : "register");
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section className="view">
      <h1>{t("fa.title")}</h1>
      <p className="muted">{t("fa.help")}</p>
      <div className="seg" role="tablist">
        {TABS.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => go(`/assets/${k}`)}>{t(`fa.tab_${k}`)}</button>)}
      </div>
      {open !== null && <AssetDetail key={open} id={open} role={role} onClose={() => setOpen(null)} onChanged={() => undefined} />}
      {tab === "register" && <Register role={role} onOpen={setOpen} />}
      {tab === "transactions" && <Transactions role={role} onOpen={setOpen} />}
      {tab === "reports" && <AssetReports />}
      {tab === "templates" && <Templates canEdit={["STORES_OFFICER", "ACCOUNTANT", "ADMIN"].includes(role)} />}
      {tab === "capitalise" && <Capitalise role={role} />}
      {tab === "depreciation" && <Depreciation role={role} />}
      {tab === "stores" && <Stores role={role} />}
    </section>
  );
}

function Register({ role, onOpen }: { role: string; onOpen: (id: number) => void }) {
  const { t, money, day, lang } = useI18n();
  const list = useAsync(() => get<any[]>("/api/assets"), []);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [proceeds, setProceeds] = useState<Record<number, string>>({});
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (a: any, path: string, body: any, m: string) => {
    setError(null); setMsg(null);
    try { await post(`/api/assets/${a.id}/${path}`, body); setMsg(t(m, { tag: a.tag })); list.reload(); } catch (e) { setError(e); }
  };
  const rows = list.data ?? [];
  const live = rows.filter(a => !["DISPOSED", "MERGED"].includes(a.status) && !a.memorandum);
  const tot = { cost: live.reduce((s, a) => s + a.cost, 0), acc: live.reduce((s, a) => s + a.accumulated, 0), nbv: live.reduce((s, a) => s + a.nbv, 0) };
  return (
    <div className="stack">
      {role === "STORES_OFFICER" && <LegacyForm onDone={r => { setMsg(t("fa.registered", { tag: r.tag })); list.reload(); }} />}
      <div className="row-end ctrl"><button className="btn" onClick={() => downloadCsv("/api/assets", "asset-register").catch(setError)}>{t("fa.csv")}</button></div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || list.error} />
      {!list.data ? <Loading /> : !rows.length ? <p className="muted">{t("common.none")}</p> : (
        <div className="tbl"><table data-testid="assets">
          <thead><tr><th>{t("fa.asset")}</th><th>{t("fa.class")}</th><th>{t("fa.acquired")}</th><th className="n">{t("fa.cost")}</th><th className="n">{t("fa.accumulated")}</th><th className="n">{t("fa.nbv")}</th><th>{t("field.status")}</th><th /></tr></thead>
          <tbody>
            {rows.map(a => (
              <tr key={a.id} data-testid={`fa-${a.tag}`}>
                <td><button className="link mono" onClick={() => onOpen(a.id)} aria-label={`${t("fa.details")} ${a.tag}`}><b>{a.tag}</b></button>{a.memorandum && <> <span className="chip warn">{t("fa.memorandum")}</span></>}<div>{a.description}</div><div className="small muted">{a.location}{a.custodian && ` · ${a.custodian}`}</div>
                  <div className="small muted">{a.source === "LEGACY" ? t("fa.from_legacy") : t("fa.from_payment", { ref: a.document_ref })}</div></td>
                <td>{a.className?.[lang] ?? a.class}<div className="small muted">{t("fa.life", { n: a.life_years })}</div></td>
                <td>{day(a.acquired_on)}</td>
                <td className="n">{money(a.gross)}{a.qty !== 1 && <div className="small muted">{a.qty} {a.unit}</div>}</td>
                <td className="n">{money(a.accumulated)}<div className="small muted">{t("fa.to_period", { p: a.depreciated_to })}</div></td>
                <td className="n"><b>{money(a.nbv)}</b></td>
                <td><span className={`chip ${chip(a.status)}`}>{t(`fa.status_${a.status}`)}</span>{a.pending && <> <span className="chip warn">{t(`fa.k_${a.pending.kind}`)}…</span></>}{a.signed && <> <span className="chip ok">✓ {t("sig.valid")}</span></>}
                  {a.disposal_reason && <div className="small muted">{a.disposal_reason}</div>}</td>
                <td>{a.actions.length > 0 && <div className="ctrl">
                  <input aria-label={`${t("gl.reason")} ${a.tag}`} placeholder={t("gl.reason")} value={reasons[a.id] ?? ""} onChange={e => setReasons({ ...reasons, [a.id]: e.target.value })} />
                  {a.actions.includes("dispose") && <>
                    <input aria-label={`${t("fa.proceeds")} ${a.tag}`} placeholder={t("fa.proceeds")} dir="ltr" inputMode="decimal" value={proceeds[a.id] ?? ""} onChange={e => setProceeds({ ...proceeds, [a.id]: e.target.value })} />
                    <button className="btn" onClick={() => act(a, "dispose", { reason: reasons[a.id], proceeds: proceeds[a.id] ? Number(proceeds[a.id]) : 0 }, "fa.disposal_requested")}>{t("fa.request_disposal")}</button></>}
                  {a.actions.includes("approve") && <button className="btn primary" onClick={() => act(a, "disposal-decision", { decision: "approve" }, "fa.disposed_msg")}>✒ {t("fa.approve_disposal")}</button>}
                  {a.actions.includes("reject") && <button className="btn danger" onClick={() => act(a, "disposal-decision", { decision: "reject", reason: reasons[a.id] }, "fa.kept_msg")}>{t("gl.reject")}</button>}
                </div>}</td>
              </tr>
            ))}
            <tr className="total"><td colSpan={3}><b>{t("rep.total")}</b> <span className="small muted">{t("fa.in_service")}</span></td><td className="n">{money(tot.cost)}</td><td className="n">{money(tot.acc)}</td><td className="n">{money(tot.nbv)}</td><td colSpan={2} /></tr>
          </tbody>
        </table></div>
      )}
      <p className="small muted">{t("fa.memo_note")}</p>
    </div>
  );
}

function LegacyForm({ onDone }: { onDone: (r: any) => void }) {
  const { t, lang } = useI18n();
  const classes = useAsync(() => get<any>("/api/assets/classes").then(r => r.classes), []);
  const [open, setOpen] = useState(false);
  const templates = useAsync(() => get<any[]>("/api/assets/templates"), []);
  const [f, setF] = useState<any>({ template: "", class: "", description: "", location: "", custodian: "", cost: "", acquiredOn: "", accumulated: "", memorandum: false, quantity: "", unit: "", model: "", serialNo: "", condition: "GOOD", insurer: "", insuredValue: "" });
  const [error, setError] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const useTemplate = (code: string) => { const x = (templates.data ?? []).find(y => y.code === code); setF({ ...f, template: code, ...(x ? { class: x.class, description: x.description, unit: x.unit, model: x.model ?? "", insurer: x.insurer ?? "", memorandum: x.memorandum } : {}) }); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { const r = await post("/api/assets/legacy", { ...f, template: f.template || undefined, class: f.class || undefined, cost: Number(f.cost), accumulated: Number(f.accumulated || 0), quantity: f.quantity ? Number(f.quantity) : undefined, unit: f.unit || undefined, insuredValue: f.insuredValue ? Number(f.insuredValue) : undefined }); setF({ ...f, description: "", location: "", custodian: "", cost: "", accumulated: "" }); onDone(r); } catch (err) { setError(err); }
  };
  if (!open) return <div className="ctrl"><button className="btn" onClick={() => setOpen(true)}>{t("fa.add_legacy")}</button></div>;
  return (
    <form className="panel form" onSubmit={submit} data-testid="legacy-asset">
      <div className="eyebrow">{t("fa.add_legacy")}</div>
      <div className="grid2">
        <Field label={t("fa.template")}><select value={f.template} onChange={e => useTemplate(e.target.value)} data-testid="legacy-template"><option value="">—</option>{(templates.data ?? []).map((x: any) => <option key={x.code} value={x.code}>{x.code} · {x.description}</option>)}</select></Field>
        <label className="ctrl"><input type="checkbox" checked={f.memorandum} onChange={set("memorandum")} /> {t("fa.memorandum_hint")}</label>
        <Field label={t("fa.class")}><select required value={f.class} onChange={set("class")}><option value="" />{(classes.data ?? []).map((k: any) => <option key={k.code} value={k.code}>{k.name[lang]}</option>)}</select></Field>
        <Field label={t("fa.acquired")}><input required type="date" value={f.acquiredOn} onChange={set("acquiredOn")} /></Field>
      </div>
      <Field label={t("fa.description")}><input required value={f.description} onChange={set("description")} /></Field>
      <div className="grid2">
        <Field label={t("fa.location")}><input required value={f.location} onChange={set("location")} /></Field>
        <Field label={t("fa.custodian")}><input value={f.custodian} onChange={set("custodian")} /></Field>
        <Field label={t("fa.cost")}><input required dir="ltr" inputMode="decimal" value={f.cost} onChange={set("cost")} /></Field>
        {!f.memorandum && <Field label={t("fa.accumulated")} hint={t("fa.accumulated_hint")}><input dir="ltr" inputMode="decimal" value={f.accumulated} onChange={set("accumulated")} /></Field>}
      </div>
      <details><summary>{t("fa.more_details")}</summary><div className="grid4">
        <Field label={t("fa.quantity")}><input dir="ltr" inputMode="decimal" value={f.quantity} onChange={set("quantity")} /></Field>
        <Field label={t("fa.unit")}><input value={f.unit} onChange={set("unit")} /></Field>
        <Field label={t("fa.model")}><input value={f.model} onChange={set("model")} /></Field>
        <Field label={t("fa.serial")}><input dir="ltr" value={f.serialNo} onChange={set("serialNo")} /></Field>
        <Field label={t("fa.condition")}><select value={f.condition} onChange={set("condition")}>{["GOOD", "FAIR", "POOR", "UNSERVICEABLE"].map(c => <option key={c} value={c}>{t(`fa.cond_${c}`)}</option>)}</select></Field>
        <Field label={t("fa.insurer")}><input value={f.insurer} onChange={set("insurer")} /></Field>
        <Field label={t("fa.insured_value")}><input dir="ltr" inputMode="decimal" value={f.insuredValue} onChange={set("insuredValue")} /></Field>
      </div></details>
      <ErrorNote error={error} />
      <div className="ctrl"><button className="btn primary">{t("fa.register")}</button><button type="button" className="btn" onClick={() => setOpen(false)}>{t("common.cancel")}</button></div>
    </form>
  );
}

function Capitalise({ role }: { role: string }) {
  const { t, money, day } = useI18n();
  const list = useAsync(() => get<any[]>("/api/assets/candidates"), []);
  const [sel, setSel] = useState<any>(null);
  const [items, setItems] = useState([{ description: "", location: "", custodian: "", cost: "" }]);
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const setItem = (i: number, k: string, v: string) => setItems(items.map((x, j) => j === i ? { ...x, [k]: v } : x));
  const submit = async () => {
    setError(null); setMsg(null);
    try {
      const r = await post<any>("/api/assets/capitalise", { documentId: sel.document_id, items: items.map((x: any) => ({ ...x, cost: Number(x.cost), quantity: x.quantity ? Number(x.quantity) : undefined, invoiceLine: x.invoiceLine ? Number(x.invoiceLine) : undefined })) });
      setMsg(t("fa.capitalised", { n: r.assets.length, tags: r.assets.map((a: any) => a.tag).join(", ") })); setSel(null); setItems([{ description: "", location: "", custodian: "", cost: "" }]); list.reload();
    } catch (e) { setError(e); }
  };
  const errs: Record<number, string> = {};
  for (const e of (error?.details?.errors ?? [])) errs[e.row - 1] = t(`error.${e.code}`, { threshold: money(error.details.threshold) });
  return (
    <div className="stack">
      <p className="small muted">{t("fa.capitalise_help")}</p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error?.code === "asset.invalid_items" ? null : error || list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <p className="muted">{t("fa.nothing_to_capitalise")}</p> : (
        <div className="tbl"><table data-testid="candidates">
          <thead><tr><th>{t("fa.payment")}</th><th>{t("fa.class")}</th><th>{t("fa.settled")}</th><th className="n">{t("fa.paid")}</th><th className="n">{t("fa.to_register")}</th><th /></tr></thead>
          <tbody>{list.data.map(c => (
            <tr key={c.document_id}><td><a className="mono" href={`#/documents/${c.document_id}`}>{c.ref}</a><div>{c.description}</div><div className="small muted">{c.supplier_name} · <span className="mono">{c.line}</span></div></td>
              <td>{c.class}</td><td>{day(c.settled_on)}</td><td className="n">{money(c.paid)}</td><td className="n"><b>{money(c.remaining)}</b></td>
              <td>{role === "STORES_OFFICER" && <button className="btn primary" onClick={() => { setSel(c); setError(null); }}>{t("fa.register_assets")}</button>}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {sel && (
        <div className="panel stack" data-testid="capitalise-form">
          <div className="eyebrow">{t("fa.register_from", { ref: sel.ref, amount: money(sel.remaining) })}</div>
          {items.map((x, i) => (
            <div key={i} className="grid4" data-testid={`item-${i}`}>
              <Field label={t("fa.description")}><input value={x.description} onChange={e => setItem(i, "description", e.target.value)} /></Field>
              <Field label={t("fa.location")}><input value={x.location} onChange={e => setItem(i, "location", e.target.value)} /></Field>
              <Field label={t("fa.custodian")}><input value={x.custodian} onChange={e => setItem(i, "custodian", e.target.value)} /></Field>
              <Field label={t("fa.cost")} hint={errs[i]}><input dir="ltr" inputMode="decimal" value={x.cost} onChange={e => setItem(i, "cost", e.target.value)} /></Field>
              <details className="span4"><summary>{t("fa.more_details")}{sel.invoice_ref ? ` · ${t("fa.invoice")}: ${sel.invoice_ref}` : ""}{sel.po_ref ? ` · ${t("fa.po")}: ${sel.po_ref}` : ""}</summary><div className="grid4">
                <Field label={t("fa.quantity")}><input dir="ltr" inputMode="decimal" value={(x as any).quantity ?? ""} onChange={e => setItem(i, "quantity", e.target.value)} /></Field>
                <Field label={t("fa.model")}><input value={(x as any).model ?? ""} onChange={e => setItem(i, "model", e.target.value)} /></Field>
                <Field label={t("fa.serial")}><input dir="ltr" value={(x as any).serialNo ?? ""} onChange={e => setItem(i, "serialNo", e.target.value)} /></Field>
                <Field label={t("fa.invoice_line")}><input dir="ltr" inputMode="numeric" value={(x as any).invoiceLine ?? ""} onChange={e => setItem(i, "invoiceLine", e.target.value)} /></Field>
              </div></details>
            </div>
          ))}
          <div className="small">{t("fa.total_registered", { total: money(items.reduce((s, x) => s + (Number(x.cost) || 0), 0)), of: money(sel.remaining) })}</div>
          <div className="ctrl">
            <button className="btn" onClick={() => setItems([...items, { description: "", location: "", custodian: "", cost: "" }])}>{t("fa.add_item")}</button>
            <button className="btn primary" onClick={submit}>{t("fa.register")}</button>
            <button className="btn" onClick={() => setSel(null)}>{t("common.cancel")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Depreciation({ role }: { role: string }) {
  const { t, money, date } = useI18n();
  const d = useAsync(() => get<any>("/api/depreciation"), []);
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (p: string) => {
    setError(null); setMsg(null);
    try { const r = await post<any>(`/api/depreciation/${p}/run`); setMsg(t("fa.run_done", { period: p, total: money(r.total), n: r.assets })); d.reload(); } catch (e) { setError(e); }
  };
  if (!d.data) return d.error ? <ErrorNote error={d.error} /> : <Loading />;
  return (
    <div className="stack">
      <p className="small muted">{t("fa.depreciation_help")}</p>
      {role === "ACCOUNTANT" && d.data.next && <div className="ctrl"><button className="btn primary" onClick={() => run(d.data.next)}>✒ {t("fa.run", { period: d.data.next })}</button></div>}
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
      {!d.data.runs.length ? <p className="muted">{t("fa.no_runs")}</p> : (
        <div className="tbl"><table data-testid="runs">
          <thead><tr><th>{t("fa.period")}</th><th className="n">{t("fa.assets_n")}</th><th className="n">{t("fa.depreciation")}</th><th>{t("fa.run_by")}</th><th /></tr></thead>
          <tbody>{d.data.runs.map((r: any) => (
            <tr key={r.period}><td className="mono">{r.period}</td><td className="n">{r.assets}</td><td className="n">{money(r.total)}</td><td>{r.run_by_name} · {date(r.run_at)}</td>
              <td>{r.signatureValid ? <span className="chip ok">✓ {t("sig.valid")}</span> : <span className="chip bad">✕ {t("sig.invalid")}</span>}</td></tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

function Stores({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const items = useAsync(() => get<any[]>("/api/stock/items"), []);
  const units = useAsync(() => role === "STORES_OFFICER" ? get<any[]>("/api/stock/units") : Promise.resolve([]), [role]);
  const [sel, setSel] = useState<number | null>(null);
  const moves = useAsync(() => sel ? get<any>(`/api/stock/items/${sel}/moves`) : Promise.resolve(null), [sel]);
  const [mode, setMode] = useState<"issue" | "receive" | "adjust">("issue");
  const [f, setF] = useState({ qty: "", unitCost: "", issuedTo: "", note: "" });
  const [ni, setNi] = useState({ code: "", name: "", unit: "", reorderLevel: "" });
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const officer = role === "STORES_OFFICER";
  const record = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null); setMsg(null);
    try {
      const path = { issue: "/api/stock/issues", receive: "/api/stock/receipts", adjust: "/api/stock/adjustments" }[mode];
      const body = mode === "issue" ? { itemId: sel, qty: Number(f.qty), issuedTo: f.issuedTo, note: f.note } : mode === "receive" ? { itemId: sel, qty: Number(f.qty), unitCost: Number(f.unitCost), note: f.note } : { itemId: sel, countedQty: Number(f.qty), note: f.note };
      const r = await post<any>(path, body);
      setMsg(t("st.recorded", { ref: r.ref })); setF({ ...f, qty: "", unitCost: "", note: "" }); items.reload(); moves.reload();
    } catch (err) { setError(err); }
  };
  const addItem = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { await post("/api/stock/items", { ...ni, reorderLevel: Number(ni.reorderLevel || 0) }); setNi({ code: "", name: "", unit: "", reorderLevel: "" }); items.reload(); } catch (err) { setError(err); }
  };
  const item = items.data?.find(i => i.id === sel);
  return (
    <div className="stack">
      <p className="small muted">{t("st.help")}</p>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error || items.error} />
      {!items.data ? <Loading /> : (
        <div className="tbl"><table data-testid="stock">
          <thead><tr><th>{t("st.item")}</th><th className="n">{t("st.qty")}</th><th className="n">{t("st.avg")}</th><th className="n">{t("st.value")}</th><th className="n">{t("st.reorder")}</th><th /></tr></thead>
          <tbody>{items.data.map(i => (
            <tr key={i.id} className={sel === i.id ? "group" : ""}>
              <td><span className="mono small">{i.code}</span> · {i.name}</td>
              <td className="n">{i.qty} {i.unit}{i.low && <> <span className="chip warn">{t("st.low")}</span></>}</td>
              <td className="n">{money(i.avg)}</td><td className="n">{money(i.value)}</td><td className="n">{i.reorder_level}</td>
              <td><button className="btn" aria-pressed={sel === i.id} onClick={() => setSel(sel === i.id ? null : i.id)}>{t("st.open")}</button></td>
            </tr>))}</tbody>
        </table></div>
      )}
      {item && officer && (
        <form className="panel form" onSubmit={record} data-testid="stock-move">
          <div className="row-between"><div className="eyebrow">{item.name}</div>
            <div className="seg" role="tablist">{(["issue", "receive", "adjust"] as const).map(m => <button type="button" key={m} role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{t(`st.${m}`)}</button>)}</div></div>
          <div className="grid4">
            <Field label={mode === "adjust" ? t("st.counted") : t("st.qty")}><input required dir="ltr" inputMode="decimal" value={f.qty} onChange={e => setF({ ...f, qty: e.target.value })} /></Field>
            {mode === "receive" && <Field label={t("st.unit_cost")}><input required dir="ltr" inputMode="decimal" value={f.unitCost} onChange={e => setF({ ...f, unitCost: e.target.value })} /></Field>}
            {mode === "issue" && <Field label={t("st.issue_to")}><select required value={f.issuedTo} onChange={e => setF({ ...f, issuedTo: e.target.value })}><option value="" />{(units.data ?? []).map(u => <option key={u.id} value={u.id}>{name(u)}</option>)}</select></Field>}
            <Field label={mode === "adjust" ? t("gl.reason") : t("st.note")}><input value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
            <div className="ctrl"><button className="btn primary">{t(`st.record_${mode}`)}</button></div>
          </div>
        </form>
      )}
      {moves.data && (
        <div className="tbl"><table data-testid="moves">
          <thead><tr><th>{t("st.ref")}</th><th>{t("st.kind")}</th><th className="n">{t("st.qty")}</th><th className="n">{t("st.value")}</th><th className="n">{t("st.balance")}</th><th>{t("st.note")}</th></tr></thead>
          <tbody>{moves.data.moves.map((m: any) => (
            <tr key={m.ref}><td className="mono small">{m.ref}<div className="muted">{date(m.created_at)} · {m.by}</div></td><td>{t(`st.kind_${m.kind}`)}{m.issued_to && <div className="small muted">{name({ name_en: m.to_en, name_ar: m.to_ar, name_fr: m.to_fr })}</div>}</td>
              <td className="n">{m.qty}</td><td className="n">{money(m.value)}</td><td className="n">{m.balanceQty} · {money(m.balanceValue)}</td><td className="small">{m.note}{m.commitment_ref && ` · ${m.commitment_ref}`}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {officer && (
        <form className="panel form" onSubmit={addItem} data-testid="new-item">
          <div className="eyebrow">{t("st.new_item")}</div>
          <div className="grid4">
            <Field label={t("st.code")}><input required dir="ltr" className="mono" value={ni.code} onChange={e => setNi({ ...ni, code: e.target.value })} /></Field>
            <Field label={t("st.name")}><input required value={ni.name} onChange={e => setNi({ ...ni, name: e.target.value })} /></Field>
            <Field label={t("st.unit")}><input required value={ni.unit} onChange={e => setNi({ ...ni, unit: e.target.value })} /></Field>
            <Field label={t("st.reorder")}><input dir="ltr" inputMode="decimal" value={ni.reorderLevel} onChange={e => setNi({ ...ni, reorderLevel: e.target.value })} /></Field>
          </div>
          <div className="ctrl"><button className="btn">{t("st.add_item")}</button></div>
        </form>
      )}
    </div>
  );
}
