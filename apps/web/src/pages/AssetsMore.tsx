/*
 * Stage 10 – fixed assets (FP 9): the asset's full record and history, changes to its details, asset
 * transactions (request, decision, reversal), the transactions list, reports with the map by governorate,
 * and templates.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { ExportMenu } from "./Governance";
import { RAMP, TILES } from "./PublicData";

const TODAY = new Date().toISOString().slice(0, 10);
const Y = new Date().getFullYear();
const KINDS = ["PARTIAL_DISPOSAL", "RETIRE", "REINSTATE", "TRANSFER", "MERGE", "REVALUE", "RECLASSIFY", "ADJUST_DEP", "REVERSAL"];
const OFFICER_ONLY = ["PARTIAL_DISPOSAL", "RETIRE", "REINSTATE", "TRANSFER", "MERGE", "REVERSAL"];
const CONDITIONS = ["GOOD", "FAIR", "POOR", "UNSERVICEABLE"];

function Table({ label, testid, children }: { label: string; testid?: string; children: React.ReactNode }) {
  return <div className="tbl" tabIndex={0} role="region" aria-label={label}><table data-testid={testid}>{children}</table></div>;
}

/* ---------------- one asset ---------------- */

export function AssetDetail({ id, role, onClose, onChanged }: { id: number; role: string; onClose: () => void; onChanged: () => void }) {
  const { t, money, day, date, num, lang } = useI18n();
  const a = useAsync(() => get<any>(`/api/assets/${id}`), [id]);
  const [mode, setMode] = useState<"" | "edit" | "txn">("");
  if (!a.data) return <div className="panel"><ErrorNote error={a.error} /><Loading /></div>;
  const x = a.data;
  const done = () => { setMode(""); a.reload(); onChanged(); };
  const kv: [string, React.ReactNode][] = [
    ["fa.class", x.className?.[lang] ?? x.class], ["fa.quantity", `${num(x.qty, 3)} ${x.unit}`], ["fa.model", x.model ?? "—"], ["fa.serial", x.serial_no ?? "—"],
    ["fa.condition", t(`fa.cond_${x.condition}`)], ["fa.location", `${x.location}${x.governorate ? ` · ${x.governorate}` : ""}`], ["fa.custodian", x.custodian ?? "—"],
    ["fa.po", x.po_ref ? `${x.po_ref}${x.po_line ? ` / ${x.po_line}` : ""}` : "—"], ["fa.invoice", x.invoice_ref ? `${x.invoice_ref}${x.invoice_line ? ` / ${x.invoice_line}` : ""}` : "—"],
    ["fa.supplier", x.supplier_name ?? "—"], ["fa.acquired", day(x.acquired_on)], ["fa.cost", money(x.cost)], ["fa.gross", money(x.gross)], ["fa.accumulated", money(x.accumulated)],
    ["fa.nbv", money(x.nbv)], ["fa.method", x.method === "RB" ? t("fa.method_RB", { rate: Number(x.rb_rate) }) : t("fa.method_SL")], ["fa.life_remaining", t("fa.months", { n: x.remaining_months })],
    ["fa.monthly", money(x.monthly)], ["fa.last_valuation", x.last_valuation_date ? day(x.last_valuation_date) : "—"],
    ["fa.transfer", x.transfer_date ? `${day(x.transfer_date)} · ${t("fa.from_org", { org: x.transferred_from })}` : "—"],
    ["fa.insurance", x.insurer ? `${x.insurer} · ${x.policy_no ?? ""} · ${money(x.insured_value)} · ${x.insured_from ? day(x.insured_from) : ""} – ${x.insured_to ? day(x.insured_to) : ""}` : t("fa.uninsured")],
    ["fa.disposal", x.disposed_on ? `${day(x.disposed_on)} · ${t("fa.proceeds")}: ${money(x.disposal_proceeds)} · ${t("fa.expenses")}: ${money(x.disposal_expenses)}${x.disposed_to ? ` · ${x.disposed_to}` : ""}` : "—"],
  ];
  return (
    <div className="panel stack" data-testid="asset-detail">
      <div className="row-between"><h2 className="mono">{x.tag} · {x.description}</h2><button className="btn" onClick={onClose}>{t("common.close")}</button></div>
      <p>{t(`fa.status_${x.status}`)}{x.memorandum && <> · <span className="chip warn">{t("fa.memorandum")}</span></>}{x.template_code && <span className="small muted"> · {t("fa.template")}: {x.template_code}</span>}</p>
      <dl className="kv">{kv.map(([k, v]) => <React.Fragment key={k}><dt>{t(k)}</dt><dd>{v}</dd></React.Fragment>)}</dl>
      {x.pending && <div className="note warn" role="status">{t("fa.pending", { ref: x.pending.ref, kind: t(`fa.k_${x.pending.kind}`) })}</div>}
      <div className="ctrl">
        {x.actions.includes("edit") && <button className="btn" onClick={() => setMode("edit")} data-testid="fa-edit">{t("fa.edit_details")}</button>}
        {x.actions.includes("transaction") && <button className="btn primary" onClick={() => setMode("txn")} data-testid="fa-txn">{t("fa.new_transaction")}</button>}
      </div>
      {mode === "edit" && <EditDetails a={x} onDone={done} onCancel={() => setMode("")} />}
      {mode === "txn" && <RequestTxn a={x} role={role} onDone={done} onCancel={() => setMode("")} />}
      <h3>{t("fa.history")}</h3>
      {x.transactions.length === 0 ? <p className="muted">{t("common.none")}</p> : <Table label={t("fa.history")} testid="asset-history">
        <thead><tr><th>{t("fa.ref")}</th><th>{t("fa.kind")}</th><th>{t("field.status")}</th><th>{t("fa.effective")}</th><th className="n">{t("fa.gross_change")}</th><th className="n">{t("fa.acc_change")}</th><th>{t("fa.by")}</th></tr></thead>
        <tbody>{x.transactions.map((h: any) => <tr key={h.id}><td className="mono small">{h.ref}</td><td>{t(`fa.k_${h.kind}`)}{h.related_tag ? <span className="small muted"> · {h.related_tag}</span> : null}{h.reversed_by ? <span className="chip warn"> {t("fa.reversed")}</span> : null}</td>
          <td>{t(`fa.ts_${h.status}`)}</td><td>{h.effective_date ? day(h.effective_date) : "—"}</td><td className="n">{h.gross_delta ? money(h.gross_delta) : ""}</td><td className="n">{h.acc_delta ? money(h.acc_delta) : ""}</td>
          <td className="small">{h.requested_by}{h.decided_by ? ` → ${h.decided_by}` : ""}{h.signed ? " ✓" : ""}<div className="muted">{h.reason}</div></td></tr>)}</tbody>
      </Table>}
      {x.depreciation.length > 0 && <details><summary>{t("fa.depreciation_schedule", { n: x.depreciation.length })}</summary>
        <Table label={t("fa.depreciation")}><thead><tr><th>{t("fa.period")}</th><th className="n">{t("fa.months_n")}</th><th className="n">{t("fa.depreciation")}</th></tr></thead>
          <tbody>{x.depreciation.map((d: any) => <tr key={d.period}><td className="mono">{d.period}</td><td className="n">{d.months}</td><td className="n">{money(d.amount)}</td></tr>)}</tbody></Table></details>}
      {x.parts.length > 0 && <p className="small">{t("fa.parts")}: {x.parts.map((p: any) => `${p.tag} (${t(`fa.status_${p.status}`)})`).join(", ")}</p>}
      <p className="small muted">{t("fa.recorded", { date: date(x.created_at) })}</p>
    </div>
  );
}

function EditDetails({ a, onDone, onCancel }: { a: any; onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState<any>({ location: a.location, custodian: a.custodian ?? "", condition: a.condition, model: a.model ?? "", serialNo: a.serial_no ?? "", unit: a.unit, governorate: a.governorate ?? "",
    insurer: a.insurer ?? "", policyNo: a.policy_no ?? "", insuredValue: a.insured_value ?? "", insuredFrom: a.insured_from ?? "", insuredTo: a.insured_to ?? "",
    poRef: a.po_ref ?? "", poLine: a.po_line ?? "", invoiceRef: a.invoice_ref ?? "", invoiceLine: a.invoice_line ?? "", supplierName: a.supplier_name ?? "" });
  const [err, setErr] = useState<any>(null);
  const inp = (k: string, label: string, props: any = {}) => <Field label={t(label)}><input value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} {...props} /></Field>;
  return (
    <div className="panel stack" data-testid="asset-edit">
      <div className="grid4">
        {inp("location", "fa.location")}{inp("custodian", "fa.custodian")}
        <Field label={t("fa.condition")}><select value={f.condition} onChange={e => setF({ ...f, condition: e.target.value })}>{CONDITIONS.map(c => <option key={c} value={c}>{t(`fa.cond_${c}`)}</option>)}</select></Field>
        {inp("governorate", "fa.governorate", { dir: "ltr", size: 5 })}
        {inp("model", "fa.model")}{inp("serialNo", "fa.serial", { dir: "ltr" })}{inp("unit", "fa.unit")}{inp("supplierName", "fa.supplier")}
        {inp("poRef", "fa.po_ref", { dir: "ltr" })}{inp("poLine", "fa.po_line", { dir: "ltr", inputMode: "numeric" })}{inp("invoiceRef", "fa.invoice_ref", { dir: "ltr" })}{inp("invoiceLine", "fa.invoice_line", { dir: "ltr", inputMode: "numeric" })}
        {inp("insurer", "fa.insurer")}{inp("policyNo", "fa.policy", { dir: "ltr" })}{inp("insuredValue", "fa.insured_value", { dir: "ltr", inputMode: "decimal" })}
        {inp("insuredFrom", "fa.insured_from", { type: "date" })}{inp("insuredTo", "fa.insured_to", { type: "date" })}
      </div>
      <ErrorNote error={err} />
      <div className="ctrl"><button className="btn primary" onClick={() => { setErr(null); post(`/api/assets/${a.id}/details`, f).then(onDone).catch(setErr); }} data-testid="fa-save-details">{t("common.save")}</button>
        <button className="btn" onClick={onCancel}>{t("common.cancel")}</button></div>
    </div>
  );
}

function RequestTxn({ a, role, onDone, onCancel }: { a: any; role: string; onDone: () => void; onCancel: () => void }) {
  const { t, name } = useI18n();
  const kinds = KINDS.filter(k => role === "STORES_OFFICER" ? (a.status === "RETIRED" ? ["REINSTATE", "REVALUE", "RECLASSIFY", "ADJUST_DEP"].includes(k) : k !== "REINSTATE") : !OFFICER_ONLY.includes(k));
  const [f, setF] = useState<any>({ kind: kinds[0], reason: "", quantity: "", proceeds: "", expenses: "", disposedTo: "", toMinistry: "", otherAssetId: "", value: "", valuationDate: TODAY, valuer: "", class: "", amount: "", transactionId: "" });
  const [err, setErr] = useState<any>(null);
  const orgs = useAsync(() => get<any[]>("/api/assets/ministries"), []);
  const classes = useAsync(() => get<any>("/api/assets/classes").then(r => r.classes), []);
  const others = useAsync(() => get<any[]>("/api/assets"), []);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const reversible = a.transactions.filter((h: any) => h.status === "APPROVED" && !h.reversed_by && ["DISPOSAL", "PARTIAL_DISPOSAL", "TRANSFER"].includes(h.kind));
  const k = f.kind;
  return (
    <div className="panel stack" data-testid="asset-txn">
      <div className="grid4">
        <Field label={t("fa.kind")}><select value={k} onChange={set("kind")} data-testid="txn-kind">{kinds.map(x => <option key={x} value={x}>{t(`fa.k_${x}`)}</option>)}</select></Field>
        {["PARTIAL_DISPOSAL", "RETIRE", "REINSTATE", "TRANSFER"].includes(k) && <Field label={t("fa.quantity")} hint={k === "PARTIAL_DISPOSAL" ? t("fa.qty_part", { n: a.qty }) : t("fa.qty_whole", { n: a.qty })}><input dir="ltr" inputMode="decimal" value={f.quantity} onChange={set("quantity")} data-testid="txn-qty" /></Field>}
        {k === "PARTIAL_DISPOSAL" && <><Field label={t("fa.proceeds")}><input dir="ltr" inputMode="decimal" value={f.proceeds} onChange={set("proceeds")} /></Field>
          <Field label={t("fa.expenses")}><input dir="ltr" inputMode="decimal" value={f.expenses} onChange={set("expenses")} /></Field>
          <Field label={t("fa.disposed_to")}><input value={f.disposedTo} onChange={set("disposedTo")} /></Field></>}
        {k === "TRANSFER" && <Field label={t("fa.to_ministry")}><select value={f.toMinistry} onChange={set("toMinistry")} data-testid="txn-to"><option value="" />{(orgs.data ?? []).filter(o => o.id !== a.ministry_id).map(o => <option key={o.id} value={o.id}>{name(o)}</option>)}</select></Field>}
        {k === "MERGE" && <Field label={t("fa.merge_with")}><select value={f.otherAssetId} onChange={set("otherAssetId")} data-testid="txn-other"><option value="" />{(others.data ?? []).filter(o => o.id !== a.id && o.status === "ACTIVE" && o.class === a.class && o.ministry_id === a.ministry_id).map(o => <option key={o.id} value={o.id}>{o.tag} · {o.description}</option>)}</select></Field>}
        {k === "REVALUE" && <><Field label={t("fa.new_value")}><input dir="ltr" inputMode="decimal" value={f.value} onChange={set("value")} data-testid="txn-value" /></Field>
          <Field label={t("fa.valuation_date")}><input type="date" max={TODAY} value={f.valuationDate} onChange={set("valuationDate")} /></Field>
          <Field label={t("fa.valuer")}><input value={f.valuer} onChange={set("valuer")} /></Field></>}
        {k === "RECLASSIFY" && <Field label={t("fa.to_class")}><select value={f.class} onChange={set("class")}><option value="" />{(classes.data ?? []).filter((c: any) => c.code !== a.class).map((c: any) => <option key={c.code} value={c.code}>{name(c.name ? { name_en: c.name.en, name_ar: c.name.ar, name_fr: c.name.fr } : c)}</option>)}</select></Field>}
        {k === "ADJUST_DEP" && <Field label={t("fa.adjust_amount")} hint={t("fa.adjust_hint")}><input dir="ltr" inputMode="decimal" value={f.amount} onChange={set("amount")} data-testid="txn-amount" /></Field>}
        {k === "REVERSAL" && <Field label={t("fa.reverse_which")}><select value={f.transactionId} onChange={set("transactionId")} data-testid="txn-target"><option value="" />{reversible.map((h: any) => <option key={h.id} value={h.id}>{h.ref} · {t(`fa.k_${h.kind}`)}</option>)}</select></Field>}
      </div>
      <Field label={t("gl.reason")}><input value={f.reason} onChange={set("reason")} data-testid="txn-reason" /></Field>
      <ErrorNote error={err} />
      <div className="ctrl"><button className="btn primary" data-testid="txn-request" onClick={() => {
        setErr(null);
        const body: any = { kind: k, reason: f.reason };
        for (const key of ["quantity", "proceeds", "expenses", "value", "amount"]) if (f[key] !== "") body[key] = Number(f[key]);
        for (const key of ["disposedTo", "toMinistry", "valuationDate", "valuer", "class"]) if (f[key]) body[key] = f[key];
        if (f.otherAssetId) body.otherAssetId = Number(f.otherAssetId);
        if (f.transactionId) body.transactionId = Number(f.transactionId);
        post(`/api/assets/${a.id}/transactions`, body).then(onDone).catch(setErr);
      }}>{t("fa.request")}</button><button className="btn" onClick={onCancel}>{t("common.cancel")}</button></div>
    </div>
  );
}

/* ---------------- transactions ---------------- */

export function Transactions({ role, onOpen }: { role: string; onOpen: (id: number) => void }) {
  const { t, money, day } = useI18n();
  const [status, setStatus] = useState(role === "MINISTRY_APPROVER" ? "REQUESTED" : "");
  const l = useAsync(() => get<any[]>(`/api/assets/transactions${status ? `?status=${status}` : ""}`), [status]);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [err, setErr] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const decide = (x: any, decision: string) => { setErr(null); setMsg(""); post(`/api/assets/transactions/${x.id}/decision`, { decision, reason: reasons[x.id] }).then(() => { setMsg(t(decision === "approve" ? "fa.txn_approved" : "fa.txn_rejected", { ref: x.ref })); l.reload(); }).catch(setErr); };
  return (
    <div className="stack">
      <p className="small muted">{t("fa.txn_help")}</p>
      <div className="row-end ctrl">
        <Field label={t("field.status")}><select value={status} onChange={e => setStatus(e.target.value)}><option value="">{t("fr.all")}</option>{["REQUESTED", "APPROVED", "REJECTED"].map(s => <option key={s} value={s}>{t(`fa.ts_${s}`)}</option>)}</select></Field>
        <ExportMenu path={`/api/assets/transactions${status ? `?status=${status}` : ""}`} name="asset-transactions" title={t("fa.tab_transactions")} />
      </div>
      {msg && <div className="note ok" role="status">{msg}</div>}
      <ErrorNote error={err || l.error} />
      {!l.data ? <Loading /> : l.data.length === 0 ? <p className="muted">{t("common.none")}</p> : <Table label={t("fa.tab_transactions")} testid="asset-txns">
        <thead><tr><th>{t("fa.ref")}</th><th>{t("fa.asset")}</th><th>{t("fa.kind")}</th><th>{t("fa.details")}</th><th>{t("field.status")}</th><th className="n">{t("fa.gross_change")}</th><th /></tr></thead>
        <tbody>{l.data.map(x => <tr key={x.id} data-testid={`txn-${x.ref}`}>
          <td className="mono small">{x.ref}<div className="muted">{x.requested_by}</div></td>
          <td><button className="link mono" onClick={() => onOpen(x.asset_id)}>{x.tag}</button><div className="small">{x.description}</div></td>
          <td>{t(`fa.k_${x.kind}`)}{x.reversed ? <span className="chip warn"> {t("fa.reversed")}</span> : null}</td>
          <td className="small" dir="ltr">{Object.entries(x.params).filter(([k]) => !["approverOrg", "prevFrom", "prevDate"].includes(k) && x.params[k] !== null).map(([k, v]) => `${k}: ${v}`).join("; ")}<div dir="auto">{x.reason}</div></td>
          <td>{t(`fa.ts_${x.status}`)}{x.effective_date ? <div className="small muted">{day(x.effective_date)}</div> : null}</td>
          <td className="n">{x.gross_delta ? money(x.gross_delta) : ""}</td>
          <td>{x.canDecide && <div className="ctrl">
            <input aria-label={`${t("gl.reason")} ${x.ref}`} placeholder={t("gl.reason")} value={reasons[x.id] ?? ""} onChange={e => setReasons({ ...reasons, [x.id]: e.target.value })} />
            <button className="btn primary" onClick={() => decide(x, "approve")} data-testid="txn-approve">✒ {t("fa.approve_sign")}</button>
            <button className="btn danger" onClick={() => decide(x, "reject")}>{t("gl.reject")}</button></div>}</td>
        </tr>)}</tbody>
      </Table>}
    </div>
  );
}

/* ---------------- reports ---------------- */

const REPORTS = ["register", "codes", "by_org", "by_custodian", "by_class", "by_location", "by_age", "by_vendor", "by_value", "by_condition", "revaluation", "movements", "insurance"];
export function AssetReports() {
  const { t, money, num } = useI18n();
  const [report, setReport] = useState("by_location");
  const [p, setP] = useState({ from: `${Y}-01-01`, to: TODAY });
  const qs = ["revaluation", "movements", "insurance"].includes(report) ? `?from=${p.from}&to=${p.to}` : "";
  const r = useAsync(() => get<any>(`/api/assets/reports/${report}${qs}`), [report, qs]);
  const [sel, setSel] = useState<string | null>(null);
  const code = (k: string, v: string) => k === "status" ? t(`fa.status_${v}`) : k === "condition" ? t(`fa.cond_${v}`) : k === "movement" ? t(`fa.k_${v}`) : k === "state" ? t(`fa.ins_${v}`) : k === "method" ? (v === "RB" ? t("fa.method_RB_short") : t("fa.method_SL")) : v;
  const fmt = (k: string, v: any) => v === null || v === undefined ? "" : ["status", "condition", "movement", "state", "method"].includes(k) ? code(k, v) : ["gross", "accumulated", "nbv", "cost", "new_value", "nbv_before", "gross_before", "accumulated_before", "surplus", "amount", "insured_value", "disposal_proceeds", "disposal_expenses"].includes(k) ? money(v) : typeof v === "boolean" ? (v ? "✓" : "") : String(v);
  const map = r.data?.map ?? null;
  const max = map ? Math.max(1, ...map.map((g: any) => g.nbv)) : 1;
  return (
    <div className="stack">
      <div className="panel stack">
        <div className="row-end ctrl">
          <Field label={t("fr.report")}><select value={report} onChange={e => { setReport(e.target.value); setSel(null); }} data-testid="fa-report">{REPORTS.map(k => <option key={k} value={k}>{t(`fa.r_${k}`)}</option>)}</select></Field>
          {qs && <><Field label={t("fr.p_from")}><input type="date" value={p.from} onChange={e => setP({ ...p, from: e.target.value })} /></Field>
            <Field label={t("fr.p_to")}><input type="date" value={p.to} onChange={e => setP({ ...p, to: e.target.value })} /></Field></>}
          <ExportMenu path={`/api/assets/reports/${report}${qs}`} name={`assets-${report}`} title={t(`fa.r_${report}`)} />
        </div>
        <ErrorNote error={r.error} />
      </div>
      {!r.data ? <Loading /> : <>
        {map && <div className="panel grid2" data-testid="asset-map">
          <div className="tilemap" role="group" aria-label={t("fa.map")}>
            {Array.from({ length: 25 }, (_, i) => {
              const tile = TILES.find(([, cx, cy]) => cy * 5 + cx === i);
              if (!tile) return <span key={i} aria-hidden="true" />;
              const g = map.find((x: any) => x.key === tile[0]);
              const s = g ? Math.min(RAMP.length - 1, Math.floor(g.nbv / max * RAMP.length - 1e-9)) : -1;
              return <button key={i} type="button" className={`tile${sel === tile[0] ? " on" : ""}`} style={{ background: s < 0 ? "var(--sunk)" : RAMP[s], color: s >= 3 ? "#FFFFFF" : s < 0 ? undefined : "#10302C" }}
                aria-pressed={sel === tile[0]} onClick={() => setSel(tile[0])}><b>{tile[0]}</b><span>{g ? t("fa.n_assets", { n: g.count }) : "—"}</span></button>;
            })}
          </div>
          <div aria-live="polite">{sel ? (() => { const g = map.find((x: any) => x.key === sel); return g ? <dl className="kv"><dt>{t("fa.assets_n")}</dt><dd>{g.count}</dd><dt>{t("fa.gross")}</dt><dd>{money(g.gross)}</dd><dt>{t("fa.nbv")}</dt><dd>{money(g.nbv)}</dd></dl> : <p className="muted">{t("common.none")}</p>; })() : <p className="muted">{t("fa.map_pick")}</p>}</div>
        </div>}
        {r.data.groups && <div className="panel"><Table label={t(`fa.r_${report}`)} testid="fa-groups">
          <thead><tr><th>{t("fa.group")}</th><th className="n">{t("fa.assets_n")}</th>{r.data.groups[0]?.gross !== undefined && <><th className="n">{t("fa.gross")}</th><th className="n">{t("fa.accumulated")}</th><th className="n">{t("fa.nbv")}</th></>}</tr></thead>
          <tbody>{r.data.groups.map((g: any) => <tr key={g.key}><td>{report === "by_condition" ? t(`fa.cond_${g.key}`) : report === "by_age" ? t("fa.age_band", { k: g.key }) : report === "movements" ? t(`fa.k_${g.key}`) : report === "insurance" ? t(`fa.ins_${g.key}`) : g.label}</td><td className="n">{num(g.count)}</td>{g.gross !== undefined && <><td className="n">{money(g.gross)}</td><td className="n">{money(g.accumulated)}</td><td className="n">{money(g.nbv)}</td></>}</tr>)}
            {r.data.totals?.gross !== undefined && <tr className="total"><td>{t("rep.total")}</td><td className="n">{num(r.data.totals.count)}</td><td className="n">{money(r.data.totals.gross)}</td><td className="n">{money(r.data.totals.accumulated)}</td><td className="n">{money(r.data.totals.nbv)}</td></tr>}</tbody>
        </Table></div>}
        <div className="panel"><Table label={t(`fa.r_${report}`)} testid="fa-report-rows">
          <thead><tr>{r.data.columns.map((c: string) => <th key={c} className="small">{t(`fa.col_${c}`)}</th>)}</tr></thead>
          <tbody>{r.data.rows.slice(0, 300).map((row: any, i: number) => <tr key={i}>{r.data.columns.map((c: string) => <td key={c} className={typeof row[c] === "number" ? "n" : ""}>{fmt(c, row[c])}</td>)}</tr>)}
            {r.data.totals?.surplus !== undefined && <tr className="total"><td colSpan={r.data.columns.length - 3}>{t("rep.total")}</td><td className="n">{money(r.data.totals.nbv_before)}</td><td className="n">{money(r.data.totals.new_value)}</td><td className="n">{money(r.data.totals.surplus)}</td></tr>}</tbody>
        </Table></div>
      </>}
    </div>
  );
}

/* ---------------- templates ---------------- */

export function Templates({ canEdit }: { canEdit: boolean }) {
  const { t, name } = useI18n();
  const l = useAsync(() => get<any[]>("/api/assets/templates"), []);
  const classes = useAsync(() => get<any>("/api/assets/classes").then(r => r.classes), []);
  const empty = { code: "", nameEn: "", nameAr: "", nameFr: "", class: "", description: "", unit: "EA", lifeYears: "", method: "SL", rbRate: "", model: "", insurer: "", memorandum: false };
  const [f, setF] = useState<any>(empty);
  const [err, setErr] = useState<any>(null);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  return (
    <div className="stack">
      <p className="small muted">{t("fa.templates_help")}</p>
      {l.data && <Table label={t("fa.tab_templates")} testid="fa-templates">
        <thead><tr><th>{t("fa.template")}</th><th>{t("fa.class")}</th><th>{t("fa.description")}</th><th>{t("fa.method")}</th><th>{t("fa.life_years")}</th><th /></tr></thead>
        <tbody>{l.data.map(x => <tr key={x.code}><td className="mono">{x.code}<div>{name(x)}</div></td><td>{x.class}</td><td>{x.description}{x.memorandum ? <span className="chip warn"> {t("fa.memorandum")}</span> : null}</td>
          <td>{x.method === "RB" ? t("fa.method_RB", { rate: Number(x.rb_rate) }) : t("fa.method_SL")}</td><td>{x.life_years ?? t("fa.class_life")}</td>
          <td>{canEdit && <button className="btn" onClick={() => setF({ code: x.code, nameEn: x.name_en, nameAr: x.name_ar, nameFr: x.name_fr, class: x.class, description: x.description, unit: x.unit, lifeYears: x.life_years ?? "", method: x.method, rbRate: x.rb_rate ?? "", model: x.model ?? "", insurer: x.insurer ?? "", memorandum: x.memorandum })}>{t("common.edit")}</button>}</td></tr>)}</tbody>
      </Table>}
      {canEdit && <div className="panel stack">
        <div className="grid4">
          <Field label={t("fa.template_code")}><input dir="ltr" value={f.code} onChange={set("code")} /></Field>
          <Field label={t("fa.name_en")}><input value={f.nameEn} onChange={set("nameEn")} /></Field>
          <Field label={t("fa.name_ar")}><input dir="rtl" value={f.nameAr} onChange={set("nameAr")} /></Field>
          <Field label={t("fa.name_fr")}><input value={f.nameFr} onChange={set("nameFr")} /></Field>
          <Field label={t("fa.class")}><select value={f.class} onChange={set("class")}><option value="" />{(classes.data ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.code}</option>)}</select></Field>
          <Field label={t("fa.description")}><input value={f.description} onChange={set("description")} /></Field>
          <Field label={t("fa.unit")}><input value={f.unit} onChange={set("unit")} /></Field>
          <Field label={t("fa.life_years")}><input dir="ltr" inputMode="numeric" value={f.lifeYears} onChange={set("lifeYears")} /></Field>
          <Field label={t("fa.method")}><select value={f.method} onChange={set("method")}><option value="SL">{t("fa.method_SL")}</option><option value="RB">{t("fa.method_RB_short")}</option></select></Field>
          {f.method === "RB" && <Field label={t("fa.rate")}><input dir="ltr" inputMode="decimal" value={f.rbRate} onChange={set("rbRate")} /></Field>}
          <Field label={t("fa.model")}><input value={f.model} onChange={set("model")} /></Field>
          <Field label={t("fa.insurer")}><input value={f.insurer} onChange={set("insurer")} /></Field>
          <label className="ctrl"><input type="checkbox" checked={f.memorandum} onChange={set("memorandum")} /> {t("fa.memorandum")}</label>
        </div>
        <ErrorNote error={err} />
        <div><button className="btn primary" onClick={() => { setErr(null); post("/api/assets/templates", { ...f, lifeYears: f.lifeYears ? Number(f.lifeYears) : null, rbRate: f.rbRate ? Number(f.rbRate) : null }).then(() => { setF(empty); l.reload(); }).catch(setErr); }}>{t("common.save")}</button></div>
      </div>}
    </div>
  );
}
