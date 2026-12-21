/*
 * Revenue, stage 1 of the remaining build: certificates and licences for administrative fees
 * (FP 3.2.2), revenue years and the year-end rollover (FP 3.3.3), and districts (FP 3.4.5).
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { PrintButton } from "../components/PrintButton";

const Y = new Date().getUTCFullYear();
function useAct(after: () => void) {
  const [error, setError] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const act = async (fn: () => Promise<any>, ok?: (r: any) => string) => { setError(null); setMsg(null); try { const r = await fn(); if (ok) setMsg(ok(r)); after(); return r; } catch (e) { setError(e); } };
  return { act, notes: <><ErrorNote error={error} />{msg && <div className="note ok" role="status">{msg}</div>}</> };
}

/* ---------------- certificates and licences ---------------- */

export function Certificates({ role }: { role: string }) {
  const { t, name, money } = useI18n();
  const services = useAsync(() => get<any[]>("/api/revenue/fee-services"), []);
  const [qs, setQs] = useState("");
  const docs = useAsync(() => get<any[]>(`/api/revenue/fee-documents?q=${encodeURIComponent(qs)}`), [qs]);
  const { act, notes } = useAct(() => { docs.reload(); services.reload(); });
  const [f, setF] = useState<Record<string, any>>({ send: [] });
  const [why, setWhy] = useState<Record<number, string>>({});
  const [svc, setSvc] = useState<Record<string, any>>({ documentKind: "CERTIFICATE", revenueCode: "1401" });
  const issuer = role === "REVENUE_OFFICER", setup = ["ADMIN", "TREASURY_HQ"].includes(role);
  const toggle = (ch: string) => setF({ ...f, send: f.send.includes(ch) ? f.send.filter((x: string) => x !== ch) : [...f.send, ch] });
  return (
    <div className="stack">
      <p className="small muted">{t("rev.cert_help")}</p>
      {notes}
      <div className="eyebrow">{t("rev.fee_services")}</div>
      {!services.data ? <Loading /> : <div className="tbl"><table data-testid="fee-services">
        <thead><tr><th>{t("rev.service")}</th><th>{t("rev.code")}</th><th className="n">{t("rev.fee")}</th><th>{t("rev.doc_kind")}</th><th>{t("rev.validity")}</th><th className="n">{t("rev.issued_n")}</th></tr></thead>
        <tbody>{services.data.map(s => <tr key={s.code}><td><span className="mono">{s.code}</span> · {name(s)}{!s.active && <> <span className="chip quiet">{t("prl.inactive")}</span></>}</td>
          <td className="small"><span className="mono">{s.revenue_code}</span> · {name(s, "code_")}</td><td className="n">{money(s.fee)}</td><td>{t(`rev.dk_${s.document_kind}`)}</td>
          <td>{s.validity_months ? t("rev.months_n", { n: s.validity_months }) : t("rev.no_expiry")}</td><td className="n">{s.issued}</td></tr>)}</tbody>
      </table></div>}
      {setup && <details className="panel"><summary>{t("rev.new_service")}</summary>
        <div className="grid4">
          <Field label={t("rev.code")}><input dir="ltr" value={svc.code ?? ""} onChange={e => setSvc({ ...svc, code: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("rev.name_ar")}><input value={svc.nameAr ?? ""} onChange={e => setSvc({ ...svc, nameAr: e.target.value })} /></Field>
          <Field label={t("rev.name_en")}><input value={svc.nameEn ?? ""} onChange={e => setSvc({ ...svc, nameEn: e.target.value })} /></Field>
          <Field label={t("rev.name_fr")}><input value={svc.nameFr ?? ""} onChange={e => setSvc({ ...svc, nameFr: e.target.value })} /></Field>
          <Field label={t("rev.revenue_code")}><input dir="ltr" value={svc.revenueCode} onChange={e => setSvc({ ...svc, revenueCode: e.target.value })} /></Field>
          <Field label={t("rev.fee")}><input inputMode="numeric" value={svc.fee ?? ""} onChange={e => setSvc({ ...svc, fee: e.target.value })} /></Field>
          <Field label={t("rev.doc_kind")}><select value={svc.documentKind} onChange={e => setSvc({ ...svc, documentKind: e.target.value })}>{["CERTIFICATE", "LICENCE"].map(k => <option key={k} value={k}>{t(`rev.dk_${k}`)}</option>)}</select></Field>
          <Field label={t("rev.validity_months")}><input inputMode="numeric" value={svc.validityMonths ?? ""} onChange={e => setSvc({ ...svc, validityMonths: e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/revenue/fee-services", { ...svc, fee: Number(svc.fee), validityMonths: svc.validityMonths ? Number(svc.validityMonths) : null }), () => t("hro.saved"))}>{t("common.save")}</button></div>
      </details>}
      {issuer && <div className="panel form" data-testid="issue-document">
        <div className="eyebrow">{t("rev.issue_doc")}</div>
        <p className="small muted">{t("rev.issue_doc_help")}</p>
        <div className="grid4">
          <Field label={t("rev.service")}><select value={f.serviceCode ?? ""} onChange={e => setF({ ...f, serviceCode: e.target.value })}><option value="">—</option>{(services.data ?? []).filter(s => s.active).map(s => <option key={s.code} value={s.code}>{name(s)} – {money(s.fee)}</option>)}</select></Field>
          <Field label={t("rev.receipt_ref")}><input dir="ltr" placeholder="RC-2026-000123" value={f.receiptRef ?? ""} onChange={e => setF({ ...f, receiptRef: e.target.value })} /></Field>
          <Field label={t("rev.holder")}><input value={f.holderName ?? ""} onChange={e => setF({ ...f, holderName: e.target.value })} /></Field>
          <Field label={t("rev.holder_id")}><input dir="ltr" value={f.holderId ?? ""} onChange={e => setF({ ...f, holderId: e.target.value })} /></Field>
          <Field label={t("pt.email")}><input dir="ltr" type="email" value={f.email ?? ""} onChange={e => setF({ ...f, email: e.target.value })} /></Field>
          <Field label={t("pt.phone")}><input dir="ltr" value={f.phone ?? ""} onChange={e => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label={t("rev.details")}><input value={f.details ?? ""} onChange={e => setF({ ...f, details: e.target.value })} /></Field>
        </div>
        <div className="ctrl" role="group" aria-label={t("rev.send_by")}>
          <span className="small">{t("rev.send_by")}</span>
          <label className="small"><input type="checkbox" checked={f.send.includes("EMAIL")} onChange={() => toggle("EMAIL")} /> {t("rev.ch_EMAIL")}</label>
          <label className="small"><input type="checkbox" checked={f.send.includes("SMS")} onChange={() => toggle("SMS")} /> {t("rev.ch_SMS")}</label>
          <button className="btn primary" onClick={() => act(() => post<any>("/api/revenue/fee-documents", f), r => t("rev.doc_issued", { ref: r.ref, code: r.verifyCode }))}>{t("rev.issue")}</button>
        </div>
      </div>}
      <div className="row-between"><div className="eyebrow">{t("rev.documents")}</div><input aria-label={t("rev.search")} placeholder={t("rev.search")} value={qs} onChange={e => setQs(e.target.value)} /></div>
      {!docs.data ? <Loading /> : !docs.data.length ? <p className="muted small" data-testid="fee-documents">{t("common.none")}</p> : <div className="tbl"><table data-testid="fee-documents">
        <thead><tr><th>{t("prl.ref")}</th><th>{t("rev.holder")}</th><th>{t("rev.service")}</th><th>{t("rev.receipt_ref")}</th><th>{t("rev.valid_until")}</th><th>{t("rev.sent")}</th><th>{t("pay.status")}</th><th></th></tr></thead>
        <tbody>{docs.data.map(d => <tr key={d.id}>
          <td className="mono small">{d.ref}</td><td>{d.holder_name}</td><td className="small">{name(d)}</td><td className="mono small">{d.receipt_ref}</td><td className="small">{d.valid_until ?? t("rev.no_expiry")}</td>
          <td className="small">{(d.messages ?? []).map((m: any, i: number) => <span key={i} className={`chip ${m.status === "SENT" ? "ok" : m.status === "FAILED" ? "bad" : "warn"}`}>{t(`rev.ch_${m.channel}`)} · {t(`rev.ms_${m.status}`)}{m.provider === "sandbox" ? ` (${t("rev.sandbox")})` : ""}</span>)}</td>
          <td><span className={`chip ${d.status === "ISSUED" ? "ok" : "bad"}`}>{t(`rev.ds_${d.status}`)}</span>{d.revoke_reason && <div className="small">{d.revoke_reason}</div>}</td>
          <td><div className="ctrl"><PrintButton form="fee-document" id={d.id} compact path={`/api/revenue/fee-documents/${d.id}/print`} />
            {issuer && d.status === "ISSUED" && d.email && <button className="btn small" onClick={() => act(() => post(`/api/revenue/fee-documents/${d.id}/send`, { channel: "EMAIL" }), () => t("rev.resent"))}>{t("rev.ch_EMAIL")}</button>}
            {issuer && d.status === "ISSUED" && d.phone && <button className="btn small" onClick={() => act(() => post(`/api/revenue/fee-documents/${d.id}/send`, { channel: "SMS" }), () => t("rev.resent"))}>{t("rev.ch_SMS")}</button>}
            {issuer && d.status === "ISSUED" && <><input aria-label={t("pt.reason")} placeholder={t("pt.reason")} value={why[d.id] ?? ""} onChange={e => setWhy({ ...why, [d.id]: e.target.value })} />
              <button className="btn small danger" onClick={() => act(() => post(`/api/revenue/fee-documents/${d.id}/revoke`, { reason: why[d.id] }), () => t("hro.saved"))}>{t("rev.revoke")}</button></>}</div></td>
        </tr>)}</tbody>
      </table></div>}
    </div>
  );
}

/* ---------------- revenue years ---------------- */

export function Years({ role }: { role: string }) {
  const { t, money, name, date } = useI18n();
  const years = useAsync(() => get<any[]>("/api/revenue/years"), []);
  const open = (years.data ?? []).filter(y => y.status === "OPEN").map(y => y.year).sort();
  const oldest = open[0];
  const check = useAsync(() => oldest ? get<any>(`/api/revenue/year-end/${oldest}`) : Promise.resolve(null), [oldest]);
  const { act, notes } = useAct(() => { years.reload(); check.reload(); });
  const [note, setNote] = useState("");
  const admin = role === "ADMIN";
  const latest = Math.max(...(years.data ?? []).map(y => y.year), Y);
  return (
    <div className="stack">
      <p className="small muted">{t("rev.years_help")}</p>
      {notes}
      {open.length === 2 && <div className="note" role="status">{t("rev.two_open", { a: String(open[0]), b: String(open[1]) })}</div>}
      {check.data && <div className="panel" data-testid="year-check">
        <div className="eyebrow">{t("rev.year_check", { y: String(check.data.year) })}</div>
        <ul className="small">{Object.entries(check.data.checks).map(([k, v]) => <li key={k}>{(v as number) === 0 ? "✓" : "✗"} {t(`rev.yc_${k}`)}{(v as number) > 0 && <b> – {String(v)}</b>}</li>)}</ul>
        {admin && check.data.year < Y && <div className="ctrl">
          <input aria-label={t("rev.close_note")} placeholder={t("rev.close_note")} value={note} onChange={e => setNote(e.target.value)} />
          <button className="btn primary" disabled={!check.data.complete} onClick={() => act(() => post(`/api/revenue/years/${check.data.year}/close`, { note }), () => t("rev.year_closed_msg", { y: String(check.data.year) }))}>{t("rev.close_year", { y: String(check.data.year) })}</button>
        </div>}
      </div>}
      {admin && <div className="ctrl"><button className="btn" onClick={() => act(() => post<any>("/api/revenue/years", { year: latest + 1 }), r => t("rev.year_opened", { y: String(r.year) }))}>{t("rev.open_year", { y: String(latest + 1) })}</button></div>}
      {!years.data ? <Loading /> : years.data.map(y => <article key={y.year} className="panel stack" data-testid={`year-${y.year}`}>
        <div className="row-between"><b>{y.year}</b><span className={`chip ${y.status === "OPEN" ? "ok" : "quiet"}`}>{t(`rev.ys_${y.status}`)}</span></div>
        <div className="small muted">{t("rev.opened_by", { u: y.opened_by, d: date(y.opened_at) })}{y.closed_at && <> · {t("rev.closed_by", { u: y.closed_by, d: date(y.closed_at) })} – {y.close_note}</>}</div>
        {y.carried && <div className="small">{t("rev.carried")}: {Object.entries(y.carried).map(([k, v]) => `${t(`rev.cr_${k}`)} ${v}`).join(" · ")}</div>}
        {y.balances.length > 0 && <div className="tbl"><table>
          <thead><tr><th>{t("rev.account")}</th><th className="n">{t("rev.opening")}</th><th className="n">{t("rev.closing")}</th></tr></thead>
          <tbody>{y.balances.map((b: any) => <tr key={b.account_code}><td className="small">{name(b)}</td><td className="n small">{money(b.opening)}{!b.final && <> <span className="chip warn">{t("rev.provisional")}</span></>}</td><td className="n small">{b.closing === null ? "—" : money(b.closing)}</td></tr>)}</tbody>
        </table></div>}
      </article>)}
    </div>
  );
}

/* ---------------- districts ---------------- */

export function Districts({ role }: { role: string }) {
  const { t, name } = useI18n();
  const [gov, setGov] = useState("");
  const govs = useAsync(() => get<any[]>("/api/revenue/governorates"), []);
  const list = useAsync(() => get<any[]>(`/api/revenue/districts${gov ? `?governorate=${gov}` : ""}`), [gov]);
  const { act, notes } = useAct(() => list.reload());
  const [d, setD] = useState<Record<string, string>>({});
  const setup = ["ADMIN", "TREASURY_HQ"].includes(role);
  return (
    <div className="stack">
      <div className="row-between"><div className="eyebrow">{t("rev.districts")}</div>
        <select aria-label={t("rev.governorate")} value={gov} onChange={e => setGov(e.target.value)}><option value="">{t("rev.all_governorates")}</option>{(govs.data ?? []).map(g => <option key={g.code} value={g.code}>{name(g)}</option>)}</select></div>
      {notes}
      {!list.data ? <Loading /> : <div className="tbl"><table data-testid="districts">
        <thead><tr><th>{t("rev.code")}</th><th>{t("rev.district")}</th><th>{t("rev.governorate")}</th><th>{t("rev.seat")}</th><th className="n">{t("rev.tax_offices")}</th></tr></thead>
        <tbody>{list.data.map(x => <tr key={x.code}><td className="mono small">{x.code}</td><td>{name(x)}</td><td className="small">{name(x, "gov_")}</td><td className="small">{name({ name_en: x.seat_en, name_ar: x.seat_ar, name_fr: x.seat_en }) || "—"}</td><td className="n">{x.tax_offices}</td></tr>)}</tbody>
      </table></div>}
      {setup && <details className="panel"><summary>{t("rev.new_district")}</summary>
        <div className="grid4">
          <Field label={t("rev.governorate")}><select value={d.governorate ?? ""} onChange={e => setD({ ...d, governorate: e.target.value })}><option value="">—</option>{(govs.data ?? []).map(g => <option key={g.code} value={g.code}>{name(g)}</option>)}</select></Field>
          <Field label={t("rev.code")}><input dir="ltr" placeholder="ALE-11" value={d.code ?? ""} onChange={e => setD({ ...d, code: e.target.value.toUpperCase() })} /></Field>
          <Field label={t("rev.name_ar")}><input value={d.nameAr ?? ""} onChange={e => setD({ ...d, nameAr: e.target.value })} /></Field>
          <Field label={t("rev.name_en")}><input value={d.nameEn ?? ""} onChange={e => setD({ ...d, nameEn: e.target.value })} /></Field>
          <Field label={t("rev.name_fr")}><input value={d.nameFr ?? ""} onChange={e => setD({ ...d, nameFr: e.target.value })} /></Field>
          <Field label={t("rev.seat")}><input value={d.seatAr ?? ""} onChange={e => setD({ ...d, seatAr: e.target.value, seatEn: d.seatEn ?? e.target.value })} /></Field>
        </div>
        <div className="ctrl"><button className="btn" onClick={() => act(() => post("/api/revenue/districts", d), () => t("hro.saved"))}>{t("common.save")}</button></div>
      </details>}
    </div>
  );
}
