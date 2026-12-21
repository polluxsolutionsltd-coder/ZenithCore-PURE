/*
 * Find / replace (RFP 2.1.4), on every screen.
 *  - In a text box or text area (letters, notes, reasons, templates): Ctrl+H (or Alt+R) opens
 *    find and replace – next match, replace, replace all, match case. The change goes through
 *    the field's own input event, so the form sees it as typed and nothing is saved until the
 *    user saves.
 *  - Elsewhere: Ctrl+Shift+F (or Alt+F) finds text on the screen – lists, reports, records –
 *    highlights every match and steps through them.
 * The button in the header opens the same panel.
 */
import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";

type Editable = HTMLInputElement | HTMLTextAreaElement;
const isEditable = (el: Element | null): el is Editable =>
  !!el && ((el instanceof HTMLTextAreaElement) || (el instanceof HTMLInputElement && ["text", "search", "email", "url", ""].includes(el.type))) && !(el as Editable).readOnly && !(el as Editable).disabled;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Sets a React-controlled field's value as if typed, so its onChange runs. */
function setValue(el: Editable, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Text ranges in the main content that contain the term (for highlighting on the screen). */
function rangesIn(root: Element, term: string, matchCase: boolean): Range[] {
  if (!term) return [];
  const re = new RegExp(escapeRe(term), matchCase ? "g" : "gi");
  const out: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (n.parentElement && n.parentElement.closest("script,style,[hidden],.find-panel") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue ?? "";
    for (const m of text.matchAll(re)) {
      const r = document.createRange();
      r.setStart(n, m.index!); r.setEnd(n, m.index! + m[0].length);
      out.push(r);
    }
  }
  return out;
}

export function FindReplace() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Editable | null>(null);
  const [find, setFind] = useState("");
  const [repl, setRepl] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [count, setCount] = useState(0);
  const [at, setAt] = useState(-1);
  const [msg, setMsg] = useState("");
  const findRef = useRef<HTMLInputElement>(null);
  const lastFocus = useRef<Editable | null>(null);

  // remember the last text field used, so the header button can work on it
  useEffect(() => {
    const onFocus = (e: FocusEvent) => { const el = e.target as Element; if (isEditable(el) && !el.closest(".find-panel")) lastFocus.current = el; };
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const replaceKey = (e.ctrlKey || e.metaKey) && !e.shiftKey && k === "h" || e.altKey && k === "r";
      const findKey = (e.ctrlKey || e.metaKey) && e.shiftKey && k === "f" || e.altKey && k === "f";
      if (!replaceKey && !findKey) { if (k === "escape" && open) close(); return; }
      const el = document.activeElement;
      e.preventDefault();
      openFor(replaceKey && isEditable(el) && !el.closest(".find-panel") ? el : null);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    const onOpen = () => openFor(lastFocus.current && document.contains(lastFocus.current) ? lastFocus.current : null);
    window.addEventListener("zc:find", onOpen);
    return () => { document.removeEventListener("focusin", onFocus); document.removeEventListener("keydown", onKey); window.removeEventListener("zc:find", onOpen); };
  });

  function openFor(el: Editable | null) {
    setTarget(el);
    const sel = el ? el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0) : String(window.getSelection() ?? "");
    if (sel && sel.length < 200) setFind(sel);
    setOpen(true); setMsg(""); setAt(-1);
    setTimeout(() => findRef.current?.select(), 0);
  }
  function close() {
    clearHighlights();
    setOpen(false);
    target?.focus();
  }
  const hl = () => (window as any).CSS?.highlights as Map<string, any> | undefined;
  function clearHighlights() { hl()?.delete("zc-find"); hl()?.delete("zc-find-current"); }

  // matches inside the field, or on the screen
  const re = () => new RegExp(escapeRe(find), matchCase ? "g" : "gi");
  const fieldMatches = () => target && find ? [...target.value.matchAll(re())].map(m => m.index!) : [];
  const screenRanges = () => rangesIn(document.getElementById("main") ?? document.body, find, matchCase);

  useEffect(() => {
    if (!open) return;
    if (target) { setCount(fieldMatches().length); return; }
    const rs = screenRanges();
    setCount(rs.length);
    const H = (window as any).Highlight;
    if (H && hl()) { if (rs.length) hl()!.set("zc-find", new H(...rs)); else clearHighlights(); }
  }, [open, find, matchCase, target]);

  function next() {
    setMsg("");
    if (target) {
      const ms = fieldMatches();
      if (!ms.length) return setMsg(t("find.none"));
      const from = (target.selectionEnd ?? 0);
      const i = ms.findIndex(p => p >= from);
      const pos = ms[i === -1 ? 0 : i];
      target.focus(); target.setSelectionRange(pos, pos + find.length);
      setAt((i === -1 ? 0 : i));
      findRef.current?.focus();
      return;
    }
    const rs = screenRanges();
    if (!rs.length) return setMsg(t("find.none"));
    const i = (at + 1) % rs.length;
    setAt(i);
    const H = (window as any).Highlight;
    if (H && hl()) hl()!.set("zc-find-current", new H(rs[i]));
    (rs[i].startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: "center" });
  }
  function replaceOne() {
    if (!target || !find) return;
    const s = target.selectionStart ?? 0, e = target.selectionEnd ?? 0;
    const selected = target.value.slice(s, e);
    if (selected && (matchCase ? selected === find : selected.toLowerCase() === find.toLowerCase())) {
      setValue(target, target.value.slice(0, s) + repl + target.value.slice(e));
      target.setSelectionRange(s + repl.length, s + repl.length);
    }
    next();
  }
  function replaceAll() {
    if (!target || !find) return;
    const n = fieldMatches().length;
    if (!n) return setMsg(t("find.none"));
    setValue(target, target.value.replace(re(), () => repl));
    setCount(0);
    setMsg(t("find.replaced_n", { n }));
  }

  if (!open) return null;
  // the field's label without the field's own text (a label may wrap its control)
  const labelText = (l?: HTMLLabelElement) => { if (!l) return ""; const c = l.cloneNode(true) as HTMLElement; c.querySelectorAll("input,textarea,select,small,.hint").forEach(x => x.remove()); return c.textContent ?? ""; };
  const label = target ? (labelText(target.labels?.[0]) || target.getAttribute("aria-label") || target.placeholder || "") : "";
  return (
    <div className="find-panel panel" role="dialog" aria-label={target ? t("find.title_replace") : t("find.title")} data-testid="find-panel"
      onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); next(); } if (e.key === "Escape") { e.preventDefault(); close(); } }}>
      <div className="row-between"><b>{target ? t("find.title_replace") : t("find.title")}</b>
        <button className="btn" onClick={close} aria-label={t("common.close")}>✕</button></div>
      {target && label && <div className="small muted">{t("find.in_field", { field: label.trim().slice(0, 60) })}</div>}
      <div className="ctrl">
        <input ref={findRef} aria-label={t("find.find")} placeholder={t("find.find")} value={find} onChange={e => { setFind(e.target.value); setAt(-1); }} />
        <button className="btn" onClick={next}>{t("find.next")}</button>
        <span className="small muted" role="status" aria-live="polite">{find ? (at >= 0 && !target ? t("find.n_of", { n: at + 1, of: count }) : t("find.count", { n: count })) : ""}</span>
      </div>
      {target && <div className="ctrl">
        <input aria-label={t("find.replace_with")} placeholder={t("find.replace_with")} value={repl} onChange={e => setRepl(e.target.value)} />
        <button className="btn" onClick={replaceOne}>{t("find.replace")}</button>
        <button className="btn primary" onClick={replaceAll}>{t("find.replace_all")}</button>
      </div>}
      <label className="small"><input type="checkbox" checked={matchCase} onChange={e => setMatchCase(e.target.checked)} /> {t("find.match_case")}</label>
      {msg && <div className="small" role="status">{msg}</div>}
      <div className="small muted">{target ? t("find.hint_field") : t("find.hint_screen")}</div>
    </div>
  );
}
