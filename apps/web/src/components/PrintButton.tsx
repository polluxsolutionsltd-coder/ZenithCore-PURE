/**
 * "Print (PDF)": asks the server for the official form and opens it in a new tab. The
 * language of the form is chosen next to it (Arabic, the official language, by default).
 * Every print is logged by the server: the first is the original, later ones are copies.
 * `path` prints a report from another endpoint (payroll register, consistency check…).
 */
import React, { useState } from "react";
import { session } from "../api";
import { useI18n } from "../i18n";

type FormLang = "ar" | "en" | "fr";
let lastLang: FormLang = "ar";

export function PrintButton({ form, id, label, compact, path }: { form: string; id: string | number; label?: string; compact?: boolean; path?: string }) {
  const { t } = useI18n();
  const [lang, setLang] = useState<FormLang>(lastLang);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const go = async () => {
    setBusy(true); setError(false);
    // open the tab first (a tab opened after a wait is often blocked), then fill it
    const tab = window.open("", "_blank");
    try {
      const url0 = path ? `${path}${path.includes("?") ? "&" : "?"}lang=${lang}` : `/api/print/${form}/${encodeURIComponent(String(id))}?lang=${lang}`;
      const r = await fetch(url0, { headers: { authorization: `Bearer ${session.token}` } });
      if (!r.ok) throw new Error(String(r.status));
      const url = URL.createObjectURL(await r.blob());
      if (tab) tab.location.href = url;
      else Object.assign(document.createElement("a"), { href: url, download: `${form}-${id}.pdf` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      tab?.close();
      setError(true);
    } finally { setBusy(false); }
  };
  return (
    <span className="print-ctl no-print" data-testid={`print-${form}`}>
      <button type="button" className={`btn${compact ? " small" : ""}`} onClick={go} disabled={busy}>🖨 {label ?? t("print.pdf")}</button>
      <select aria-label={t("print.lang")} value={lang} onChange={e => { lastLang = e.target.value as FormLang; setLang(lastLang); }}>
        <option value="ar">العربية</option><option value="en">English</option><option value="fr">Français</option>
      </select>
      {error && <span className="chip bad" role="alert">{t("print.failed")}</span>}
    </span>
  );
}
