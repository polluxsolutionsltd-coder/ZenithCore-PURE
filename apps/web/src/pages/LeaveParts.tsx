/*
 * Leave by the Syrian rules (RFP 3.10.6): the request fields each kind needs, the approval chain
 * with who signed each step, and the decision buttons for the step a user may sign.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { Field, useAsync } from "../components/common";

export function useLeaveKinds() {
  return useAsync(() => get<any>("/api/hr/leave/kinds"), []);
}

/** The request form fields for a kind: dates or hours, the document, and what else the kind asks. */
export function LeaveFields({ f, set, kinds }: { f: Record<string, any>; set: (f: Record<string, any>) => void; kinds: any }) {
  const { t } = useI18n();
  const list = Object.keys(kinds?.kinds ?? {});
  const k = kinds?.kinds?.[f.kind] ?? {};
  const doc = f.document ?? {};
  return (
    <>
      <div className="grid4">
        <Field label={t("hr.leave_kind")}><select value={f.kind} onChange={e => set({ ...f, kind: e.target.value })}>{list.map(x => <option key={x} value={x}>{t(`hr.leave_${x}`)}</option>)}</select></Field>
        <Field label={t("gl.from")}><input type="date" required value={f.from ?? ""} onChange={e => set({ ...f, from: e.target.value })} /></Field>
        {k.basis === "hours"
          ? <Field label={t("lv.hours")}><input inputMode="decimal" required value={f.hours ?? ""} onChange={e => set({ ...f, hours: e.target.value })} /></Field>
          : <Field label={t("gl.to")}><input type="date" required value={f.to ?? ""} onChange={e => set({ ...f, to: e.target.value })} /></Field>}
        {k.relations && <Field label={t("lv.relation")}><select required value={f.relation ?? ""} onChange={e => set({ ...f, relation: e.target.value })}><option value="" />{k.relations.map((r: string) => <option key={r} value={r}>{t(`lv.rel_${r}`)}</option>)}</select></Field>}
        {k.days && typeof k.days === "object" && <Field label={t("lv.variant")}><select required value={f.variant ?? ""} onChange={e => set({ ...f, variant: e.target.value })}><option value="" />{Object.entries(k.days).map(([v, d]) => <option key={v} value={v}>{t(`lv.var_${v}`)} – {t("hr.days_n", { n: String(d) })}</option>)}</select></Field>}
        {k.basis === "child" && <Field label={t("lv.child_birth")}><input type="date" required value={f.childBirth ?? ""} onChange={e => set({ ...f, childBirth: e.target.value })} /></Field>}
      </div>
      {k.document && <div className="grid4" data-testid="leave-document">
        <Field label={t(`lv.doc_${k.document}`)}><input required value={doc.number ?? ""} onChange={e => set({ ...f, document: { ...doc, number: e.target.value } })} /></Field>
        <Field label={t("lv.doc_date")}><input type="date" required value={doc.issuedOn ?? ""} onChange={e => set({ ...f, document: { ...doc, issuedOn: e.target.value } })} /></Field>
        <Field label={t("lv.doc_issuer")}><input value={doc.issuer ?? ""} onChange={e => set({ ...f, document: { ...doc, issuer: e.target.value } })} /></Field>
      </div>}
      <p className="small muted" data-testid="leave-rule">{ruleLine(t, f.kind, k, kinds)}</p>
    </>
  );
}
function ruleLine(t: any, kind: string, k: any, kinds: any) {
  const parts: string[] = [t(`lv.rule_${kind}`)];
  const bands = kinds?.approval?.[kind] ?? kinds?.approval?.OTHER;
  if (bands) parts.push(t("lv.chain_is", { chain: bands.map((b: any) => `${b.upTo === null ? t("lv.more") : `≤ ${b.upTo}`}: ${b.steps.map((s: string) => t(`lv.st_${s}`)).join(" → ")}`).join("; ") }));
  return parts.join(" ");
}

/** The chain of a request: each step, who signed it and how. */
export function LeaveChain({ steps, current }: { steps: any[]; current: number | null }) {
  const { t, date } = useI18n();
  if (!steps?.length) return null;
  return <div className="chain small" data-testid="leave-chain">{steps.map((s, i) => {
    const tone = s.status === "SKIPPED" ? "quiet" : s.status === "PENDING" ? (i === current ? "warn" : "quiet") : ["reject", "unfavourable"].includes(s.decision) ? "bad" : "ok";
    return <span key={i} className={`chip ${tone}`} title={[s.by, s.at ? date(s.at) : "", s.note ?? "", s.acting ?? ""].filter(Boolean).join(" · ")}>
      {i + 1}. {t(`lv.st_${s.step}`)}: {s.status === "PENDING" ? (i === current ? t("lv.waiting") : "…") : s.status === "SKIPPED" ? t("lv.skipped") : t(`lv.dec_${s.decision}`)}{s.by ? ` – ${s.by}` : ""}{s.acting ? ` (${t("lv.acting")})` : ""}{s.due && s.status === "PENDING" && i === current ? ` · ${t("lv.due", { d: s.due })}` : ""}
    </span>;
  })}</div>;
}

/** The decision on the step this user may sign. */
export function LeaveDecide({ id, actions, acting, onDone }: { id: number; actions: string[]; acting?: string | null; onDone: (e?: any) => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const go = async (decision: string) => { try { await post(`/api/hr/leave/${id}/decision`, { decision, reason }); onDone(); } catch (e) { onDone(e); } };
  return (
    <div className="row-end ctrl">
      {acting && <span className="chip warn small">{acting}</span>}
      <Field label={t("gl.reason")}><input value={reason} onChange={e => setReason(e.target.value)} /></Field>
      {actions.map(a => <button key={a} className={`btn ${["reject", "unfavourable"].includes(a) ? "danger" : "primary"}`} onClick={() => go(a)}>{["approve"].includes(a) ? "✒ " : ""}{t(`lv.do_${a}`)}</button>)}
    </div>
  );
}
