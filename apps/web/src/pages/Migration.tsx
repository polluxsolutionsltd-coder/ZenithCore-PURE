/*
 * Data migration from the legacy systems: eight kinds in load order, CSV or Excel files,
 * a dry run that lists every problem by line, an all-or-nothing load recorded as a batch
 * with its reconciliation, and rollback of the latest batch of a kind.
 */
import React, { useState } from "react";
import { get, post } from "../api";
import { useI18n } from "../i18n";
import { ErrorNote, Field, Loading, useAsync } from "../components/common";
import { downloadCsv } from "./Governance";

async function toBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function MigrationPage({ role }: { role: string }) {
  const { t, date, num } = useI18n();
  const kinds = useAsync(() => get<any[]>("/api/migration/kinds"), []);
  const list = useAsync(() => get<any[]>("/api/migration/batches"), []);
  const [kind, setKind] = useState("orgs");
  const [file, setFile] = useState<File | null>(null);
  const [oldPounds, setOldPounds] = useState(false);
  const [asOf, setAsOf] = useState(new Date().toISOString().slice(0, 10));
  const [res, setRes] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const admin = role === "ADMIN";
  const k = kinds.data?.find(x => x.kind === kind);

  const run = async (commit: boolean) => {
    if (!file) return;
    setError(null); setMsg(null); setBusy(true);
    try {
      const r = await post<any>(`/api/migration/${kind}`, { file: await toBase64(file), fileName: file.name, commit, oldPounds, asOf: k?.needsAsOf ? asOf : undefined });
      setRes(r);
      if (r.committed) { kinds.reload(); list.reload(); }
    } catch (e) { setError(e); setRes(null); } finally { setBusy(false); }
  };
  const rollback = async (b: any) => {
    setError(null); setMsg(null);
    try { const r = await post<any>(`/api/migration/batches/${b.id}/rollback`, { reason: reasons[b.id] }); setMsg(t("mg.rolled_back", { id: b.id, n: r.rows })); kinds.reload(); list.reload(); } catch (e) { setError(e); }
  };
  const errText = (e: any) => { const key = `error.${e.code}`; const s = t(key, e.params ?? {}); return s === key ? e.code : s; };

  return (
    <section className="view">
      <h1>{t("mg.title")}</h1>
      <p className="muted">{t("mg.help")}</p>
      <ErrorNote error={error || kinds.error} />
      {msg && <div className="note ok" role="status">{msg}</div>}

      {!kinds.data ? <Loading /> : (
        <div className="tbl"><table data-testid="mg-kinds">
          <caption className="eyebrow">{t("mg.order")}</caption>
          <thead><tr><th className="n">#</th><th>{t("mg.kind")}</th><th>{t("mg.columns")}</th><th>{t("mg.last")}</th><th /></tr></thead>
          <tbody>{kinds.data.map(x => (
            <tr key={x.kind} className={x.kind === kind ? "group" : ""}>
              <td className="n">{x.order}</td>
              <td><b>{t(`mg.kind_${x.kind}`)}</b></td>
              <td className="mono small" dir="ltr">{x.columns.join(", ")}{x.optional.length > 0 && <span className="muted"> [{x.optional.join(", ")}]</span>}</td>
              <td className="small">{x.last ? t("mg.last_batch", { id: x.last.id, n: x.last.loaded, date: date(x.last.created_at) }) : <span className="muted">{t("mg.not_loaded")}</span>}</td>
              <td><div className="ctrl">
                <button className="btn" onClick={() => downloadCsv(`/api/migration/templates/${x.kind}`, `zenithcore-${x.kind}-template`).catch(setError)} aria-label={`${t("mg.template")} – ${t(`mg.kind_${x.kind}`)}`}>{t("mg.template")}</button>
                {admin && <button className="btn" aria-pressed={x.kind === kind} onClick={() => { setKind(x.kind); setRes(null); setFile(null); }}>{t("mg.select")}</button>}
              </div></td>
            </tr>))}</tbody>
        </table></div>
      )}

      {admin && k && (
        <div className="panel form" data-testid="mg-load">
          <div className="eyebrow">{t("mg.load_kind", { kind: t(`mg.kind_${kind}`) })}</div>
          <div className="grid2">
            <Field label={t("mg.file")} hint={t("mg.file_hint")}><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={e => { setFile(e.target.files?.[0] ?? null); setRes(null); }} /></Field>
            {k.needsAsOf && <Field label={t("mg.as_of")} hint={t("mg.as_of_hint")}><input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} /></Field>}
          </div>
          {k.money.length > 0 && <label className="check"><input type="checkbox" checked={oldPounds} onChange={e => setOldPounds(e.target.checked)} /> {t("mg.old_pounds")}</label>}
          <div className="ctrl">
            <button className="btn" disabled={!file || busy} onClick={() => run(false)}>{t("mg.check")}</button>
            <button className="btn primary" disabled={!file || busy || !res || res.errors.length > 0 || res.committed} onClick={() => run(true)}>{t("mg.commit")}</button>
          </div>
        </div>
      )}

      {res && (
        <div className="panel stack" data-testid="mg-result">
          <div className={`note ${res.errors.length ? "bad" : "ok"}`} role="status">
            {res.committed ? t("mg.committed", { id: res.batchId, n: res.valid }) : res.errors.length ? t("mg.has_errors", { n: res.errors.length, valid: res.valid, rows: res.rows }) : t("mg.ready", { n: res.valid })}
          </div>
          {res.errors.length > 0 && (
            <div className="tbl"><table data-testid="mg-errors">
              <thead><tr><th className="n">{t("ld.line")}</th><th>{t("ld.field")}</th><th>{t("mg.value")}</th><th>{t("ld.problem")}</th></tr></thead>
              <tbody>{res.errors.map((e: any, i: number) => <tr key={i}><td className="n">{e.line || t("mg.whole_file")}</td><td className="mono">{e.field}</td><td className="mono small" dir="auto">{e.value}</td><td>{errText(e)}</td></tr>)}</tbody>
            </table></div>
          )}
          {res.conversion && (
            <div className="tbl"><table>
              <caption className="eyebrow">{t("ld.controls")}</caption>
              <thead><tr><th>{t("ld.field")}</th><th className="n">{t("ld.old_total")}</th><th className="n">{t("ld.expected")}</th><th className="n">{t("ld.new_total")}</th><th className="n">{t("ld.rounding")}</th></tr></thead>
              <tbody>{res.conversion.controls.map((c: any) => <tr key={c.field}><td className="mono">{c.field}</td><td className="n">{num(c.oldTotal)}</td><td className="n">{num(c.expected, 2)}</td><td className="n"><b>{num(c.newTotal, 2)}</b></td><td className="n">{num(c.rounding, 2)}</td></tr>)}</tbody>
            </table></div>
          )}
          {res.reconciliation && (
            <div className="tbl"><table data-testid="mg-reconciliation">
              <caption className="eyebrow">{t("mg.reconciliation")}</caption>
              <thead><tr><th>{t("mg.check_name")}</th><th className="n">{t("mg.in_file")}</th><th className="n">{t("mg.in_system")}</th><th /></tr></thead>
              <tbody>{res.reconciliation.map((r: any) => <tr key={r.check}><td>{t(`mg.rc_${r.check.split(":")[0]}`, { field: r.check.split(":")[1] ?? "" })}</td><td className="n">{num(r.expected, 2)}</td><td className="n">{num(r.actual, 2)}</td>
                <td>{r.ok ? <span className="chip ok">✓ {t("mg.matches")}</span> : <span className="chip bad">✕ {t("mg.differs")}</span>}</td></tr>)}</tbody>
            </table></div>
          )}
          {res.preview?.length > 0 && !res.committed && (
            <div className="tbl"><table data-testid="mg-preview">
              <caption className="eyebrow">{t("mg.preview")}</caption>
              <thead><tr>{Object.keys(res.preview[0]).map(c => <th key={c} className="mono small">{c}</th>)}</tr></thead>
              <tbody>{res.preview.map((r: any, i: number) => <tr key={i}>{Object.values(r).map((v: any, j) => <td key={j} className="small" dir="auto">{v}</td>)}</tr>)}</tbody>
            </table></div>
          )}
        </div>
      )}

      <div className="tbl"><table data-testid="mg-batches">
        <caption className="eyebrow">{t("mg.batches")}</caption>
        <thead><tr><th className="n">#</th><th>{t("mg.kind")}</th><th>{t("mg.file")}</th><th className="n">{t("mg.rows")}</th><th>{t("mg.when")}</th><th>{t("field.status")}</th><th /></tr></thead>
        <tbody>{(list.data ?? []).map(b => {
          const reconciled = (b.reconciliation ?? []).every((x: any) => x.ok);
          return (
            <tr key={b.id}>
              <td className="n">{b.id}</td>
              <td>{t(`mg.kind_${b.kind}`)}{b.old_pounds && <div className="small muted">{t("mg.converted")}</div>}</td>
              <td className="small"><span dir="auto">{b.file_name}</span><div className="mono muted" dir="ltr" title={b.file_sha256}>{b.file_sha256.slice(0, 12)}…</div></td>
              <td className="n">{b.loaded}</td>
              <td className="small">{date(b.created_at)} · {b.created_by_name}</td>
              <td>{b.status === "COMMITTED"
                ? <span className={`chip ${reconciled ? "ok" : "bad"}`}>{reconciled ? t("mg.reconciled") : t("mg.not_reconciled")}</span>
                : <><span className="chip">{t("mg.rolled_back_chip")}</span><div className="small muted">{b.rollback_reason}</div></>}</td>
              <td>{admin && b.status === "COMMITTED" && <div className="ctrl">
                <input aria-label={`${t("gl.reason")} ${b.id}`} placeholder={t("gl.reason")} value={reasons[b.id] ?? ""} onChange={e => setReasons({ ...reasons, [b.id]: e.target.value })} />
                <button className="btn danger" onClick={() => rollback(b)}>{t("mg.rollback")}</button>
              </div>}</td>
            </tr>);
        })}</tbody>
      </table></div>
    </section>
  );
}
