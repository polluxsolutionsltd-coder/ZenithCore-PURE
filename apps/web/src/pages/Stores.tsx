/*
 * FP 10 – Stores and inventory (stage 11).
 *  - Documents: receipts against purchase orders, requests, issues, transfers and adjustments; each one is
 *    submitted, reviewed, approved and finalised by the holders of the store duties before stock moves.
 *  - Items: balances by store, average cost, movements; new items with their item-master code.
 *  - Stores and duties: the ministry's stores and who holds each step.
 *  - Reports: balance, transactions, valuation, reorder, slow moving, consumption, receipts, pending.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, go, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";
import { PrintButton } from "../components/PrintButton";

export const STORE_TABS = ["docs", "new", "items", "stores", "reports"] as const;
type Tab = typeof STORE_TABS[number];
const KINDS = ["RECEIPT", "REQUEST", "ISSUE", "TRANSFER", "ADJUSTMENT"] as const;
const OFFICER = "STORES_OFFICER";
// the document just created opens when the list is shown (the route change mounts the page afresh)
let openNext: number | null = null;
const chip = (s: string) => s === "FINALIZED" ? "ok" : ["REJECTED", "CANCELLED"].includes(s) ? "bad" : "warn";

export function StoresPage({ role, tab: initial, base = "/stores" }: { role: string; tab?: string; base?: string }) {
  const { t } = useI18n();
  const tab = ((STORE_TABS as readonly string[]).includes(initial ?? "") ? initial : "docs") as Tab;
  const [open, setOpen] = useState<number | null>(() => { const x = openNext; openNext = null; return x; });
  const [changed, setChanged] = useState(0);
  const canNew = role === OFFICER || role === "SPENDING_UNIT";
  const tabs = STORE_TABS.filter(k => (k !== "new" || canNew) && (k !== "reports" || role !== "SPENDING_UNIT"));
  return (
    <div className="stack">
      <p className="small muted">{t("sto.help")}</p>
      <div className="seg" role="tablist" aria-label={t("sto.title")}>
        {tabs.map(k => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => { setOpen(null); go(`${base}/${k}`); }}>{t(`sto.tab_${k}`)}</button>)}
      </div>
      {open !== null && <DocDetail key={open} id={open} role={role} onClose={() => setOpen(null)} onChanged={() => setChanged(changed + 1)} />}
      {tab === "docs" && <Docs role={role} onOpen={setOpen} changed={changed} />}
      {tab === "new" && canNew && <NewDoc role={role} onCreated={id => { openNext = id; go(`${base}/docs`); }} />}
      {tab === "items" && <Items role={role} />}
      {tab === "stores" && <StoresAndDuties role={role} />}
      {tab === "reports" && role !== "SPENDING_UNIT" && <Reports />}
    </div>
  );
}

/** The page of its own, for the duty holders and units that do not see fixed assets. */
export function StoresRoute({ role, tab }: { role: string; tab?: string }) {
  const { t } = useI18n();
  return <section className="view"><h1>{t("sto.title")}</h1><StoresPage role={role} tab={tab} /></section>;
}

/* ---------------- documents ---------------- */

function Docs({ role, onOpen, changed }: { role: string; onOpen: (id: number) => void; changed: number }) {
  const { t, money, date } = useI18n();
  const [q, setQ] = useState({ kind: "", status: "", mine: role === OFFICER ? "" : "1" });
  const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
  const docs = useAsync(() => get<any[]>(`/api/stock/docs${qs ? `?${qs}` : ""}`), [qs, changed]);
  return (
    <div className="stack">
      <div className="row wrap">
        <Field label={t("sto.kind")}><select value={q.kind} onChange={e => setQ({ ...q, kind: e.target.value })}><option value="">{t("sto.all")}</option>{KINDS.map(k => <option key={k} value={k}>{t(`sto.k_${k}`)}</option>)}</select></Field>
        <Field label={t("sto.status")}><select value={q.status} onChange={e => setQ({ ...q, status: e.target.value })}><option value="">{t("sto.all")}</option>{["DRAFT", "SUBMITTED", "REVIEWED", "APPROVED", "FINALIZED", "REJECTED", "CANCELLED"].map(s => <option key={s} value={s}>{t(`sto.s_${s}`)}</option>)}</select></Field>
        <label className="check"><input type="checkbox" checked={q.mine === "1"} onChange={e => setQ({ ...q, mine: e.target.checked ? "1" : "" })} /> {t("sto.mine")}</label>
        <ExportMenu path={`/api/stock/docs${qs ? `?${qs}` : ""}`} name="store-documents" title={t("sto.title")} />
      </div>
      <ErrorNote error={docs.error} />
      {!docs.data ? <Loading /> : docs.data.length === 0 ? <p className="muted">{t("sto.none")}</p> : (
        <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.tab_docs")}><table data-testid="store-docs">
          <thead><tr><th>{t("sto.ref")}</th><th>{t("sto.kind")}</th><th>{t("sto.store")}</th><th>{t("sto.detail")}</th><th className="n">{t("sto.value")}</th><th>{t("sto.status")}</th><th /></tr></thead>
          <tbody>{docs.data.map(d => (
            <tr key={d.id}>
              <td className="mono small">{d.ref}<div className="muted">{date(d.created_at)} · {d.created_by_name}</div></td>
              <td>{t(`sto.k_${d.kind}`)}{d.auto && <> <span className="chip">{t("sto.auto")}</span></>}</td>
              <td className="mono small">{d.store_code}{d.to_store_code && ` → ${d.to_store_code}`}</td>
              <td className="small">{d.po_ref && <span className="mono">{d.po_ref}</span>}{d.unit_id && <span className="mono">{d.unit_id}</span>}{d.request_ref && <> · <span className="mono">{d.request_ref}</span></>} · {t("sto.n_lines", { n: d.lines })}</td>
              <td className="n">{d.value ? money(d.value) : "—"}</td>
              <td><span className={`chip ${chip(d.status)}`}>{t(`sto.s_${d.status}`)}</span>{d.awaiting && <div className="small muted">{t(`sto.step_${d.awaiting.step}`)} · {t(`sto.duty_${d.awaiting.duty}`)}</div>}</td>
              <td><button className={`btn${d.canAct || d.canEdit ? " primary" : ""}`} onClick={() => onOpen(d.id)} aria-label={`${d.canAct ? t("sto.act") : t("sto.open")} ${d.ref}`}>{d.canAct ? t("sto.act") : t("sto.open")}</button></td>
            </tr>))}</tbody>
        </table></div>
      )}
    </div>
  );
}

function DocDetail({ id, role, onClose, onChanged }: { id: number; role: string; onClose: () => void; onChanged: () => void }) {
  const { t, money, date, name } = useI18n();
  const d = useAsync(() => get<any>(`/api/stock/docs/${id}`), [id]);
  const [note, setNote] = useState("");
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [dn, setDn] = useState<string | null>(null);
  const run = async (path: string, body?: any) => {
    setError(null); setMsg(null);
    try { const r = await post<any>(`/api/stock/docs/${id}${path}`, body); setMsg(t(`sto.done_${r.status}`, { ref: r.ref ?? d.data?.ref })); setNote(""); d.reload(); onChanged(); } catch (e) { setError(e); }
  };
  if (!d.data) return <div className="panel"><ErrorNote error={d.error} /><Loading /></div>;
  const x = d.data;
  return (
    <div className="panel stack" data-testid="store-doc" role="region" aria-label={x.ref}>
      <div className="row-between">
        <div><div className="eyebrow">{t(`sto.k_${x.kind}`)}</div><h2 className="mono">{x.ref}</h2></div>
        <div className="row">
          {x.status !== "DRAFT" && <PrintButton form={x.kind === "RECEIPT" ? "goods-receipt" : "store-voucher"} id={x.id} label={x.kind === "RECEIPT" ? t("sto.print_grn") : t("sto.print_voucher")} compact />}
          <button className="btn" onClick={onClose}>{t("sto.close")}</button>
        </div>
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={error} />
      <dl className="facts">
        <div><dt>{t("sto.status")}</dt><dd><span className={`chip ${chip(x.status)}`}>{t(`sto.s_${x.status}`)}</span></dd></div>
        <div><dt>{t("sto.store")}</dt><dd>{name({ name_en: x.store_en, name_ar: x.store_ar, name_fr: x.store_fr })}{x.to_store_code && ` → ${x.to_store_code}`}</dd></div>
        {x.po && <div><dt>{t("sto.po")}</dt><dd className="mono">{x.po.ref} · {x.po.supplier}</dd></div>}
        {x.kind === "RECEIPT" && <div><dt>{t("sto.delivery_note")}</dt><dd>{x.delivery_note ?? "—"}</dd></div>}
        {x.unit_id && <div><dt>{t("sto.unit")}</dt><dd>{name({ name_en: x.unit_en, name_ar: x.unit_ar, name_fr: x.unit_fr })}</dd></div>}
        {x.request_ref && <div><dt>{t("sto.request")}</dt><dd className="mono">{x.request_ref}</dd></div>}
        {x.note && <div><dt>{t("sto.note")}</dt><dd>{x.note}</dd></div>}
      </dl>
      <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.lines")}><table>
        <thead><tr><th>{t("sto.item")}</th>{x.kind === "RECEIPT" && <th className="n">{t("sto.po_line")}</th>}<th className="n">{x.kind === "ADJUSTMENT" ? t("sto.counted_diff") : t("sto.qty")}</th>{x.kind === "RECEIPT" && <th className="n">{t("sto.unit_cost")}</th>}</tr></thead>
        <tbody>{x.lines.map((l: any) => (
          <tr key={l.line_no}><td><span className="mono small">{l.code}</span> · {l.name}</td>{x.kind === "RECEIPT" && <td className="n">{l.po_line}</td>}
            <td className="n">{x.kind === "ADJUSTMENT" ? `${l.counted_qty} (${l.qty > 0 ? "+" : ""}${l.qty})` : l.qty} {l.unit}</td>{x.kind === "RECEIPT" && <td className="n">{money(l.unit_cost)}</td>}</tr>))}</tbody>
      </table></div>
      {x.kind === "RECEIPT" && x.po && (
        <div className="small muted">{t("sto.po_progress")}: {x.po.items.map((i: any) => `${i.line}. ${i.description} — ${t("sto.received_of", { r: i.received, o: i.ordered })}`).join(" · ")}</div>
      )}
      <ol className="steps" aria-label={t("sto.steps")}>
        {(x.workflow ?? []).map((s: any, i: number) => {
          const done = x.steps.filter((y: any) => y.step === s.step && y.decision === "DONE").at(-1);
          return <li key={i} className={done ? "done" : x.awaiting?.step === s.step ? "current" : ""}>
            <b>{t(`sto.step_${s.step}`)}</b> · {t(`sto.duty_${s.duty}`)}{done && <div className="small muted">{name({ name_en: done.full_name_en, name_ar: done.full_name_ar }) || done.username} · {date(done.at)}{done.signed && ` · ${t("sto.signed")}`}</div>}</li>;
        })}
      </ol>
      {x.steps.some((s: any) => ["RETURN", "REJECT"].includes(s.decision)) && (
        <ul className="small">{x.steps.filter((s: any) => ["RETURN", "REJECT"].includes(s.decision)).map((s: any, i: number) => <li key={i}>{t(`sto.dec_${s.decision}`)} · {name({ name_en: s.full_name_en, name_ar: s.full_name_ar }) || s.username} · {date(s.at)}: {s.note}</li>)}</ul>
      )}
      {x.canEdit && x.status === "DRAFT" && (
        <div className="row wrap">
          {x.kind === "RECEIPT" && <Field label={t("sto.delivery_note")}><input value={dn ?? x.delivery_note ?? ""} onChange={e => setDn(e.target.value)} /></Field>}
          {x.kind === "RECEIPT" && dn !== null && <button className="btn" onClick={() => run("", { deliveryNote: dn }).then(() => setDn(null))}>{t("sto.save")}</button>}
          <button className="btn primary" onClick={() => run("/submit")}>{t("sto.submit")}</button>
          <button className="btn" onClick={() => run("/cancel")}>{t("sto.cancel")}</button>
        </div>
      )}
      {x.canAct && (
        <div className="stack" data-testid="store-act">
          <Field label={t("sto.decision_note")} hint={t("sto.decision_hint")}><input value={note} onChange={e => setNote(e.target.value)} /></Field>
          <div className="row">
            <button className="btn primary" onClick={() => run("/act", { decision: "done", note })}>{t(`sto.do_${x.awaiting.step}`)}</button>
            <button className="btn" onClick={() => run("/act", { decision: "return", note })}>{t("sto.return")}</button>
            <button className="btn danger" onClick={() => run("/act", { decision: "reject", note })}>{t("sto.reject")}</button>
          </div>
        </div>
      )}
      {role === "SPENDING_UNIT" && x.kind === "REQUEST" && x.status === "FINALIZED" && <p className="small muted">{t("sto.request_final")}</p>}
    </div>
  );
}

type Line = { itemId: string; qty: string; poLine?: string; unitCost?: string };

function NewDoc({ role, onCreated }: { role: string; onCreated: (id: number) => void }) {
  const { t, name, money } = useI18n();
  const unit = role === "SPENDING_UNIT";
  const [kind, setKind] = useState<string>(unit ? "REQUEST" : "RECEIPT");
  const items = useAsync(() => get<any[]>("/api/stock/items"), []);
  const stores = useAsync(() => get<any[]>("/api/stock/stores"), []);
  const pos = useAsync(() => kind === "RECEIPT" ? get<any[]>("/api/stock/purchase-orders") : Promise.resolve([]), [kind]);
  const units = useAsync(() => unit ? Promise.resolve([]) : get<any[]>("/api/stock/units"), [unit]);
  const reqs = useAsync(() => kind === "ISSUE" ? get<any[]>("/api/stock/docs?kind=REQUEST&status=FINALIZED") : Promise.resolve([]), [kind]);
  const [f, setF] = useState({ storeId: "", toStoreId: "", unitId: "", purchaseOrderId: "", requestId: "", deliveryNote: "", note: "" });
  const [lines, setLines] = useState<Line[]>([{ itemId: "", qty: "" }]);
  const [error, setError] = useState<any>(null);
  const po = pos.data?.find(p => String(p.id) === f.purchaseOrderId);
  const pickPo = (id: string) => {
    const p = pos.data?.find(x => String(x.id) === id);
    setF({ ...f, purchaseOrderId: id });
    if (p) setLines(p.items.filter((i: any) => i.remaining > 0).map((i: any) => {
      const it = items.data?.find(x => i.itemCode && x.item_code === i.itemCode);
      return { itemId: it ? String(it.id) : "", qty: String(i.remaining), poLine: String(i.line), unitCost: String(i.unitPrice) };
    }));
  };
  const setLine = (i: number, l: Partial<Line>) => setLines(lines.map((x, j) => j === i ? { ...x, ...l } : x));
  const submit = async (e: React.FormEvent, andSubmit: boolean) => {
    e.preventDefault(); setError(null);
    try {
      const body: any = { kind, note: f.note || undefined, submit: andSubmit,
        lines: lines.filter(l => l.itemId).map(l => kind === "ADJUSTMENT" ? { itemId: Number(l.itemId), countedQty: Number(l.qty) }
          : { itemId: Number(l.itemId), qty: Number(l.qty), ...(kind === "RECEIPT" ? { poLine: Number(l.poLine), unitCost: l.unitCost ? Number(l.unitCost) : undefined } : {}) }) };
      if (f.storeId) body.storeId = Number(f.storeId);
      if (kind === "TRANSFER") body.toStoreId = Number(f.toStoreId);
      if (kind === "RECEIPT") { body.purchaseOrderId = Number(f.purchaseOrderId); body.deliveryNote = f.deliveryNote || undefined; }
      if (kind === "ISSUE") { if (f.requestId) body.requestId = Number(f.requestId); else body.unitId = f.unitId; }
      const r = await post<any>("/api/stock/docs", body);
      onCreated(r.id);
    } catch (err) { setError(err); }
  };
  const kinds = unit ? ["REQUEST"] : KINDS;
  return (
    <form className="panel form stack" onSubmit={e => submit(e, true)} data-testid="store-new">
      <div className="seg" role="tablist" aria-label={t("sto.kind")}>{kinds.map(k => <button type="button" key={k} role="tab" aria-selected={kind === k} className={kind === k ? "on" : ""} onClick={() => { setKind(k); setLines([{ itemId: "", qty: "" }]); }}>{t(`sto.k_${k}`)}</button>)}</div>
      <p className="small muted">{t(`sto.help_${kind}`)}</p>
      <ErrorNote error={error || items.error || pos.error} />
      <div className="grid4">
        {!unit && <Field label={kind === "TRANSFER" ? t("sto.from_store") : t("sto.store")}><select value={f.storeId} onChange={e => setF({ ...f, storeId: e.target.value })}><option value="">{t("sto.main_store")}</option>{(stores.data ?? []).map(s => <option key={s.id} value={s.id}>{s.code} · {name(s)}</option>)}</select></Field>}
        {kind === "TRANSFER" && <Field label={t("sto.to_store")}><select required value={f.toStoreId} onChange={e => setF({ ...f, toStoreId: e.target.value })}><option value="" />{(stores.data ?? []).filter(s => String(s.id) !== f.storeId).map(s => <option key={s.id} value={s.id}>{s.code} · {name(s)}</option>)}</select></Field>}
        {kind === "RECEIPT" && <Field label={t("sto.po")}><select required value={f.purchaseOrderId} onChange={e => pickPo(e.target.value)}><option value="" />{(pos.data ?? []).map(p => <option key={p.id} value={p.id}>{p.ref} · {p.supplier}</option>)}</select></Field>}
        {kind === "RECEIPT" && <Field label={t("sto.delivery_note")} hint={t("sto.delivery_hint")}><input value={f.deliveryNote} onChange={e => setF({ ...f, deliveryNote: e.target.value })} /></Field>}
        {kind === "ISSUE" && <Field label={t("sto.request")}><select value={f.requestId} onChange={e => setF({ ...f, requestId: e.target.value })}><option value="">{t("sto.no_request")}</option>{(reqs.data ?? []).map(r => <option key={r.id} value={r.id}>{r.ref} · {r.unit_id}</option>)}</select></Field>}
        {kind === "ISSUE" && !f.requestId && <Field label={t("sto.unit")}><select required value={f.unitId} onChange={e => setF({ ...f, unitId: e.target.value })}><option value="" />{(units.data ?? []).map(u => <option key={u.id} value={u.id}>{name(u)}</option>)}</select></Field>}
        <Field label={kind === "ADJUSTMENT" ? t("sto.reason") : t("sto.note")}><input required={kind === "ADJUSTMENT"} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.lines")}><table>
        <thead><tr>{kind === "RECEIPT" && <th>{t("sto.po_line")}</th>}<th>{t("sto.item")}</th><th className="n">{kind === "ADJUSTMENT" ? t("sto.counted") : t("sto.qty")}</th>{kind === "RECEIPT" && <th className="n">{t("sto.unit_cost")}</th>}<th /></tr></thead>
        <tbody>{lines.map((l, i) => (
          <tr key={i}>
            {kind === "RECEIPT" && <td className="small">{po?.items.find((x: any) => String(x.line) === l.poLine)?.description ?? "—"}</td>}
            <td><select aria-label={`${t("sto.item")} ${i + 1}`} value={l.itemId} onChange={e => setLine(i, { itemId: e.target.value })}><option value="" />{(items.data ?? []).map(it => <option key={it.id} value={it.id}>{it.code} · {it.name} ({it.qty} {it.unit})</option>)}</select></td>
            <td className="n"><input aria-label={`${t("sto.qty")} ${i + 1}`} dir="ltr" inputMode="decimal" value={l.qty} onChange={e => setLine(i, { qty: e.target.value })} /></td>
            {kind === "RECEIPT" && <td className="n">{l.unitCost ? money(Number(l.unitCost)) : "—"}</td>}
            <td>{lines.length > 1 && <button type="button" className="btn" aria-label={`${t("sto.remove_line")} ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>}</td>
          </tr>))}</tbody>
      </table></div>
      <div className="row">
        {kind !== "RECEIPT" && <button type="button" className="btn" onClick={() => setLines([...lines, { itemId: "", qty: "" }])}>{t("sto.add_line")}</button>}
        <button type="button" className="btn" onClick={e => submit(e as any, false)}>{t("sto.save_draft")}</button>
        <button className="btn primary">{t("sto.create_submit")}</button>
      </div>
    </form>
  );
}

/* ---------------- items ---------------- */

function Items({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const items = useAsync(() => get<any[]>("/api/stock/items"), []);
  const [sel, setSel] = useState<number | null>(null);
  const moves = useAsync(() => sel ? get<any>(`/api/stock/items/${sel}/moves`) : Promise.resolve(null), [sel]);
  const [ni, setNi] = useState({ code: "", name: "", unit: "", reorderLevel: "", itemCode: "", category: "" });
  const [error, setError] = useState<any>(null);
  const addItem = async (e: React.FormEvent) => {
    e.preventDefault(); setError(null);
    try { await post("/api/stock/items", { ...ni, reorderLevel: Number(ni.reorderLevel || 0) }); setNi({ code: "", name: "", unit: "", reorderLevel: "", itemCode: "", category: "" }); items.reload(); } catch (err) { setError(err); }
  };
  return (
    <div className="stack">
      <ErrorNote error={error || items.error} />
      {!items.data ? <Loading /> : (
        <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.tab_items")}><table data-testid="stock">
          <thead><tr><th>{t("st.item")}</th><th>{t("sto.item_code")}</th><th className="n">{t("st.qty")}</th><th>{t("sto.by_store")}</th><th className="n">{t("st.avg")}</th><th className="n">{t("st.value")}</th><th className="n">{t("st.reorder")}</th><th /></tr></thead>
          <tbody>{items.data.map(i => (
            <tr key={i.id} className={sel === i.id ? "group" : ""}>
              <td><span className="mono small">{i.code}</span> · {i.name}{i.category && <div className="small muted">{i.category}</div>}</td>
              <td className="mono small">{i.item_code ?? "—"}</td>
              <td className="n">{i.qty} {i.unit}{i.low && <> <span className="chip warn">{t("st.low")}</span></>}</td>
              <td className="small mono">{(i.by_store ?? []).map((b: any) => `${b.store} ${b.qty}`).join(" · ")}</td>
              <td className="n">{money(i.avg)}</td><td className="n">{money(i.value)}</td><td className="n">{i.reorder_level}</td>
              <td><button className="btn" aria-pressed={sel === i.id} onClick={() => setSel(sel === i.id ? null : i.id)}>{t("st.open")}</button></td>
            </tr>))}</tbody>
        </table></div>
      )}
      {moves.data && (
        <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.movements")}><table data-testid="moves">
          <thead><tr><th>{t("st.ref")}</th><th>{t("st.kind")}</th><th className="n">{t("st.qty")}</th><th className="n">{t("st.value")}</th><th className="n">{t("st.balance")}</th><th>{t("st.note")}</th></tr></thead>
          <tbody>{moves.data.moves.map((m: any) => (
            <tr key={m.ref}><td className="mono small">{m.ref}<div className="muted">{date(m.created_at)} · {m.by}</div></td><td>{t(`st.kind_${m.kind}`)}{m.store && <span className="mono small"> · {m.store}</span>}{m.issued_to && <div className="small muted">{name({ name_en: m.to_en, name_ar: m.to_ar, name_fr: m.to_fr })}</div>}</td>
              <td className="n">{m.qty}</td><td className="n">{money(m.value)}</td><td className="n">{m.balanceQty} · {money(m.balanceValue)}</td><td className="small">{m.note}{m.po_ref && ` · ${m.po_ref}`}{m.commitment_ref && ` · ${m.commitment_ref}`}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {role === OFFICER && (
        <form className="panel form" onSubmit={addItem} data-testid="new-item">
          <div className="eyebrow">{t("st.new_item")}</div>
          <div className="grid4">
            <Field label={t("st.code")}><input required dir="ltr" className="mono" value={ni.code} onChange={e => setNi({ ...ni, code: e.target.value })} /></Field>
            <Field label={t("st.name")}><input required value={ni.name} onChange={e => setNi({ ...ni, name: e.target.value })} /></Field>
            <Field label={t("st.unit")}><input required value={ni.unit} onChange={e => setNi({ ...ni, unit: e.target.value })} /></Field>
            <Field label={t("st.reorder")}><input dir="ltr" inputMode="decimal" value={ni.reorderLevel} onChange={e => setNi({ ...ni, reorderLevel: e.target.value })} /></Field>
            <Field label={t("sto.item_code")} hint={t("sto.item_code_hint")}><input dir="ltr" className="mono" value={ni.itemCode} onChange={e => setNi({ ...ni, itemCode: e.target.value })} /></Field>
            <Field label={t("sto.category")}><input value={ni.category} onChange={e => setNi({ ...ni, category: e.target.value })} /></Field>
          </div>
          <div className="ctrl"><button className="btn">{t("st.add_item")}</button></div>
        </form>
      )}
    </div>
  );
}

/* ---------------- stores and duties ---------------- */

function StoresAndDuties({ role }: { role: string }) {
  const { t, name } = useI18n();
  const stores = useAsync(() => get<any[]>("/api/stock/stores"), []);
  const duties = useAsync(() => get<any[]>("/api/stock/duties"), []);
  const wf = useAsync(() => get<any>("/api/stock/workflow"), []);
  const [s, setS] = useState({ code: "", nameEn: "", nameAr: "", location: "", ministryId: "" });
  const [dt, setDt] = useState({ ministryId: "", duty: "STORES_REVIEWER", username: "" });
  const [error, setError] = useState<any>(null);
  const addStore = async (e: React.FormEvent) => { e.preventDefault(); setError(null); try { await post("/api/stock/stores", s); setS({ code: "", nameEn: "", nameAr: "", location: "", ministryId: s.ministryId }); stores.reload(); } catch (err) { setError(err); } };
  const setDuty = async (e: React.FormEvent | null, body: any) => { e?.preventDefault(); setError(null); try { await post("/api/stock/duties", body); duties.reload(); } catch (err) { setError(err); } };
  return (
    <div className="stack">
      <ErrorNote error={error || stores.error || duties.error} />
      <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.tab_stores")}><table data-testid="store-list">
        <thead><tr><th>{t("sto.code")}</th><th>{t("sto.name")}</th><th>{t("sto.location")}</th><th>{t("sto.ministry")}</th></tr></thead>
        <tbody>{(stores.data ?? []).map(x => <tr key={x.id}><td className="mono">{x.code}</td><td>{name(x)}</td><td>{x.location ?? "—"}</td><td className="mono small">{x.ministry_id}</td></tr>)}</tbody>
      </table></div>
      {[OFFICER, "ADMIN"].includes(role) && (
        <form className="panel form" onSubmit={addStore}>
          <div className="eyebrow">{t("sto.new_store")}</div>
          <div className="grid4">
            {role === "ADMIN" && <Field label={t("sto.ministry")}><input required dir="ltr" className="mono" value={s.ministryId} onChange={e => setS({ ...s, ministryId: e.target.value })} /></Field>}
            <Field label={t("sto.code")}><input required dir="ltr" className="mono" value={s.code} onChange={e => setS({ ...s, code: e.target.value })} /></Field>
            <Field label={t("sto.name_en")}><input required value={s.nameEn} onChange={e => setS({ ...s, nameEn: e.target.value })} /></Field>
            <Field label={t("sto.name_ar")}><input required dir="rtl" value={s.nameAr} onChange={e => setS({ ...s, nameAr: e.target.value })} /></Field>
            <Field label={t("sto.location")}><input value={s.location} onChange={e => setS({ ...s, location: e.target.value })} /></Field>
          </div>
          <div className="ctrl"><button className="btn">{t("sto.save")}</button></div>
        </form>
      )}
      <h3>{t("sto.duties")}</h3>
      <p className="small muted">{t("sto.duties_help")}</p>
      <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.duties")}><table data-testid="store-duties">
        <thead><tr><th>{t("sto.ministry")}</th><th>{t("sto.duty")}</th><th>{t("sto.holder")}</th>{role === "ADMIN" && <th />}</tr></thead>
        <tbody>{(duties.data ?? []).map((d, i) => <tr key={i}><td className="mono small">{d.ministry_id}</td><td>{t(`sto.duty_${d.duty}`)}</td><td>{name({ name_en: d.full_name_en, name_ar: d.full_name_ar })} <span className="mono small muted">({d.username})</span></td>
          {role === "ADMIN" && <td><button className="btn" aria-label={`${t("sto.remove")} ${t(`sto.duty_${d.duty}`)} ${d.username}`} onClick={() => setDuty(null, { ministryId: d.ministry_id, duty: d.duty, username: d.username, remove: true })}>{t("sto.remove")}</button></td>}</tr>)}</tbody>
      </table></div>
      {role === "ADMIN" && (
        <form className="panel form" onSubmit={e => setDuty(e, dt)}>
          <div className="grid4">
            <Field label={t("sto.ministry")}><input required dir="ltr" className="mono" value={dt.ministryId} onChange={e => setDt({ ...dt, ministryId: e.target.value })} /></Field>
            <Field label={t("sto.duty")}><select value={dt.duty} onChange={e => setDt({ ...dt, duty: e.target.value })}>{["STORES_REVIEWER", "STORES_APPROVER", "HEAD_ADMIN", "PROCUREMENT_HEAD", "CHIEF_STORES", "FINANCE_CONTROLLER"].map(x => <option key={x} value={x}>{t(`sto.duty_${x}`)}</option>)}</select></Field>
            <Field label={t("sto.username")}><input required dir="ltr" value={dt.username} onChange={e => setDt({ ...dt, username: e.target.value })} /></Field>
            <div className="ctrl"><button className="btn">{t("sto.assign")}</button></div>
          </div>
        </form>
      )}
      {wf.data && (
        <>
          <h3>{t("sto.workflow")}</h3>
          <p className="small muted">{t("sto.workflow_help")}</p>
          <div className="tbl" tabIndex={0} role="region" aria-label={t("sto.workflow")}><table>
            <thead><tr><th>{t("sto.kind")}</th><th>{t("sto.steps")}</th></tr></thead>
            <tbody>{KINDS.map(k => <tr key={k}><td>{t(`sto.k_${k}`)}</td><td className="small">{t("sto.step_SUBMIT")} → {(wf.data[k] ?? []).map((s: any) => `${t(`sto.step_${s.step}`)} (${t(`sto.duty_${s.duty}`)})`).join(" → ")}</td></tr>)}</tbody>
          </table></div>
        </>
      )}
    </div>
  );
}

/* ---------------- reports ---------------- */

const REPORTS = ["balance", "transactions", "valuation", "reorder", "slow_moving", "consumption", "receipts", "pending"] as const;
function Reports() {
  const { t, money, date } = useI18n();
  const [rep, setRep] = useState<string>("balance");
  const [p, setP] = useState({ from: `${new Date().getFullYear()}-01-01`, to: new Date().toISOString().slice(0, 10), days: "90" });
  const qs = new URLSearchParams(p).toString();
  const r = useAsync(() => get<any>(`/api/stock/reports/${rep}?${qs}`), [rep, qs]);
  const fmt = (c: string, v: any) => v === null || v === undefined || v === "" ? "—"
    : ["value", "avg_cost"].includes(c) ? money(v) : ["date", "last_move", "last_issue", "submitted_at"].includes(c) ? date(v)
    : ["kind"].includes(c) ? t(`st.kind_${v}`) : ["status"].includes(c) ? t(`sto.s_${v}`) : c === "awaiting" ? t(`sto.step_${v}`) : c === "duty" ? t(`sto.duty_${v}`) : String(v);
  return (
    <div className="stack">
      <div className="row wrap">
        <Field label={t("sto.report")}><select value={rep} onChange={e => setRep(e.target.value)}>{REPORTS.map(x => <option key={x} value={x}>{t(`sto.rep_${x}`)}</option>)}</select></Field>
        {["transactions", "consumption", "receipts"].includes(rep) && <Field label={t("sto.from")}><input type="date" value={p.from} onChange={e => setP({ ...p, from: e.target.value })} /></Field>}
        {["transactions", "consumption", "receipts", "balance", "valuation"].includes(rep) && <Field label={t("sto.to")}><input type="date" value={p.to} onChange={e => setP({ ...p, to: e.target.value })} /></Field>}
        {rep === "slow_moving" && <Field label={t("sto.days")}><input dir="ltr" inputMode="numeric" value={p.days} onChange={e => setP({ ...p, days: e.target.value })} /></Field>}
        <ExportMenu path={`/api/stock/reports/${rep}?${qs}`} name={`stores-${rep}`} title={t(`sto.rep_${rep}`)} />
      </div>
      <p className="small muted">{t(`sto.rep_${rep}_help`)}</p>
      <ErrorNote error={r.error} />
      {!r.data ? <Loading /> : r.data.rows.length === 0 ? <p className="muted">{t("sto.none")}</p> : (
        <div className="tbl" tabIndex={0} role="region" aria-label={t(`sto.rep_${rep}`)}><table data-testid="store-report">
          <thead><tr>{r.data.columns.map((c: string) => <th key={c} className="small">{t(`sto.col_${c}`)}</th>)}</tr></thead>
          <tbody>{r.data.rows.slice(0, 300).map((row: any, i: number) => <tr key={i}>{r.data.columns.map((c: string) => <td key={c} className={typeof row[c] === "number" ? "n" : ""}>{fmt(c, row[c])}</td>)}</tr>)}
            {r.data.totals?.value !== undefined && <tr className="total">{r.data.columns.map((c: string, i: number) => <td key={c} className={c === "value" ? "n" : ""}>{c === "value" ? money(r.data.totals.value) : i === 0 ? t("rep.total") : ""}</td>)}</tr>}</tbody>
        </table></div>
      )}
    </div>
  );
}
