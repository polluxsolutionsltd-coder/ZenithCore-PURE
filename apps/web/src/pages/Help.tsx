/*
 * In-app help: the tasks of the user's role, step by step, in the screen language, plus what
 * every user needs. Any role's guide can be opened (for training and for supervisors).
 * The same text produces docs/guides/user-guide.{ar,en,fr}.md (scripts/gen-user-guide.mjs).
 */
import React, { useState } from "react";
import { useI18n } from "../i18n";
import { HELP } from "../help";


function Tasks({ role, filter }: { role: string; filter: string }) {
  const { t } = useI18n();
  const f = filter.trim().toLowerCase();
  const tasks = Array.from({ length: HELP[role] ?? 0 }, (_, i) => ({ n: i + 1, title: t(`help.${role}.${i + 1}.title`), steps: t(`help.${role}.${i + 1}.steps`).split("\n") }))
    .filter(x => !f || (x.title + " " + x.steps.join(" ")).toLowerCase().includes(f));
  if (!tasks.length) return <p className="muted">{t("help.no_match")}</p>;
  return (
    <div className="stack">
      {tasks.map(x => (
        <details key={x.n} className="panel help-task" open={!!f} data-testid={`help-${role}-${x.n}`}>
          <summary><b>{x.title}</b></summary>
          <ol>{x.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        </details>))}
    </div>
  );
}

export function HelpPage({ role }: { role: string }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(HELP[role] ? role : "GENERAL");
  const [filter, setFilter] = useState("");
  return (
    <section className="view" data-testid="help">
      <h1>{t("help.title")}</h1>
      <p className="muted">{t("help.lead")}</p>
      <div className="ctrl">
        <label className="field"><span className="field-label">{t("help.search")}</span><input type="search" value={filter} onChange={e => setFilter(e.target.value)} /></label>
        <label className="field"><span className="field-label">{t("help.other_roles")}</span>
          <select value={shown} onChange={e => setShown(e.target.value)}>
            {Object.keys(HELP).filter(r => r !== "GENERAL").map(r => <option key={r} value={r}>{t(`role.${r}`)}{r === role ? " ✓" : ""}</option>)}
          </select></label>
      </div>
      {shown !== "GENERAL" && <>
        <h2>{shown === role ? t("help.your_role", { role: t(`role.${shown}`) }) : t(`role.${shown}`)}</h2>
        <p>{t(`help.intro.${shown}`)}</p>
        <Tasks role={shown} filter={filter} />
      </>}
      <h2>{t("help.everyone")}</h2>
      <p>{t("help.intro.GENERAL")}</p>
      <Tasks role="GENERAL" filter={filter} />
      <p className="small muted">{t("help.contact")} · <a href="/api-docs.html">{t("help.api")}</a></p>
    </section>
  );
}
