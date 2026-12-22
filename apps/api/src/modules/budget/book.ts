/**
 * FP 1.6.2 – the printed Budget Book: summary tables by ministry, economic chapter, function and
 * programme, then one section per ministry or agency (MDA), starting on a new page: its mission
 * statement, its programmes with their objectives, planned activities with their budget, expected
 * outputs (KPI targets) and, where the year has run, actual outputs and spending against the budget.
 * From the year's enacted budget, or from a budget version before enactment. PDF/A-1b, printed
 * and logged with a verification code like every official document.
 */
import { db } from "../../db/index.js";
import { badRequest, forbidden, notFound, type AuthUser } from "../../lib/http.js";
import type { Form } from "../../lib/pdf/form.js";
import { renderAndLog, type Built } from "../print/print.service.js";

type Lang = "ar" | "en" | "fr";
const T: Record<string, [string, string, string]> = {
  title: ["كتاب الموازنة العامة للدولة", "State Budget Book", "Livre du budget de l’État"],
  year: ["السنة المالية {y}", "Fiscal year {y}", "Exercice {y}"],
  source_enacted: ["الموازنة المصدّقة – {ref}", "Enacted budget – {ref}", "Budget promulgué – {ref}"],
  source_current: ["الموازنة قيد التنفيذ للسنة", "Budget in execution for the year", "Budget en exécution pour l’année"],
  source_version: ["نسخة الموازنة: {label} (رقم {n})", "Budget version: {label} (no. {n})", "Version du budget : {label} (n° {n})"],
  summary: ["الخلاصات", "Summary", "Synthèse"],
  by_ministry: ["حسب الوزارة أو الجهة", "By ministry or agency", "Par ministère ou organisme"],
  by_economic: ["حسب الباب الاقتصادي", "By economic chapter", "Par chapitre économique"],
  by_function: ["حسب الوظيفة (COFOG)", "By function (COFOG)", "Par fonction (CFAP)"],
  by_programme: ["حسب البرنامج", "By programme", "Par programme"],
  code: ["الرمز", "Code", "Code"], name: ["البيان", "Description", "Libellé"],
  budget: ["الاعتماد", "Budget", "Crédits"], share: ["النسبة", "Share", "Part"],
  y2: ["تقدير {y}", "Estimate {y}", "Prévision {y}"], total: ["المجموع", "Total", "Total"],
  mission: ["الرسالة", "Mission", "Mission"], no_mission: ["لم تُسجّل الرسالة بعد.", "No mission statement recorded yet.", "Aucune mission enregistrée."],
  programmes: ["البرامج وأهدافها", "Programmes and objectives", "Programmes et objectifs"],
  objective: ["الهدف", "Objective", "Objectif"],
  activities: ["الأنشطة المخطط لها", "Planned activities", "Activités prévues"],
  outputs: ["المخرجات المتوقعة والفعلية", "Expected and actual outputs", "Résultats attendus et obtenus"],
  indicator: ["المؤشر", "Indicator", "Indicateur"], unit: ["الوحدة", "Unit", "Unité"], baseline: ["خط الأساس", "Baseline", "Référence"],
  target: ["المستهدف {y}", "Target {y}", "Cible {y}"], actual: ["الفعلي {y}", "Actual {y}", "Réalisé {y}"],
  spending: ["الاعتمادات حسب الباب الاقتصادي والإنفاق الفعلي", "Budget by economic code and actual spending", "Crédits par code économique et dépenses effectives"],
  paid: ["المدفوع", "Paid", "Payé"], rate: ["نسبة التنفيذ", "Execution", "Exécution"],
  unplanned: ["اعتمادات غير مرتبطة بنشاط", "Budget not tied to an activity", "Crédits non rattachés à une activité"],
  sample: ["بيانات تجريبية للعرض", "SAMPLE data for demonstration", "Données d’EXEMPLE pour la démonstration"],
};
const t = (lang: Lang, k: string, p: Record<string, any> = {}) => T[k][lang === "ar" ? 0 : lang === "en" ? 1 : 2].replace(/\{(\w+)\}/g, (_, x) => String(p[x] ?? ""));
const nm = (o: any, lang: Lang, prefix = "name_") => o?.[`${prefix}${lang}`] ?? o?.[`${prefix}en`] ?? "";
const LOCALE: Record<Lang, string> = { ar: "ar-SY-u-nu-latn", en: "en-GB", fr: "fr-FR" };
const fmt = (n: number, lang: Lang) => new Intl.NumberFormat(LOCALE[lang], { maximumFractionDigits: 0 }).format(Math.round(n)).replace(/[  ]/g, " ");
const pct = (a: number, b: number) => (b ? `${(a / b * 100).toFixed(1)}%` : "—");
const CHAPTER: Record<string, [string, string, string]> = {
  "21": ["تعويضات العاملين", "Compensation of employees", "Rémunération des salariés"], "22": ["السلع والخدمات", "Goods and services", "Biens et services"],
  "24": ["الفوائد", "Interest", "Intérêts"], "27": ["المنافع الاجتماعية", "Social benefits", "Prestations sociales"], "28": ["نفقات أخرى", "Other expense", "Autres charges"],
  "31": ["الأصول غير المالية", "Non-financial assets", "Actifs non financiers"], "32": ["الأصول المالية", "Financial assets", "Actifs financiers"], "33": ["الخصوم (أصل الدين)", "Liabilities (principal)", "Passifs (principal)"],
};

export async function budgetBook(u: AuthUser, x: { year?: number; versionId?: number; lang?: string; base: string }) {
  if (!["BUDGET_DIRECTOR", "TREASURY_HQ", "ADMIN", "AUDITOR", "MINISTRY_APPROVER"].includes(u.role)) throw forbidden();
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === x.lang) ?? "ar";
  const c = db();
  let year: number, source: string, lines: any[], version: any = null;
  if (x.versionId) {
    version = (await c.query("SELECT v.*, b.year FROM budget_versions v JOIN budget_calls b ON b.id = v.call_id WHERE v.id = $1", [x.versionId])).rows[0];
    if (!version) throw notFound();
    year = version.year;
    source = t(lang, "source_version", { label: version.label, n: version.number });
    lines = (await c.query(`SELECT ministry_id, spending_unit_id, fund, economic, functional, programme, activity_id, name_en, name_ar, name_fr, amount::float8 AS amount,
                                   COALESCE(amount_y2, 0)::float8 AS y2, COALESCE(amount_y3, 0)::float8 AS y3, 0::float8 AS paid FROM budget_version_lines WHERE version_id = $1`, [version.id])).rows;
  } else {
    year = Number(x.year ?? new Date().getFullYear());
    if (!Number.isInteger(year)) throw badRequest("book.invalid_year");
    const call = (await c.query("SELECT enactment_ref FROM budget_calls WHERE year = $1 AND status = 'ENACTED'", [year])).rows[0];
    source = call?.enactment_ref ? t(lang, "source_enacted", { ref: call.enactment_ref }) : t(lang, "source_current");
    lines = (await c.query(`SELECT b.ministry_id, b.spending_unit_id, b.fund, b.economic, b.functional, b.programme, b.activity_id, b.name_en, b.name_ar, b.name_fr, b.allotment::float8 AS amount,
                                   COALESCE((SELECT SUM(f.amount) FROM forward_estimates f WHERE f.year = $1 + 1 AND f.spending_unit_id = b.spending_unit_id AND f.economic = b.economic AND f.fund = b.fund), 0)::float8 AS y2,
                                   COALESCE((SELECT SUM(f.amount) FROM forward_estimates f WHERE f.year = $1 + 2 AND f.spending_unit_id = b.spending_unit_id AND f.economic = b.economic AND f.fund = b.fund), 0)::float8 AS y3,
                                   COALESCE(t.paid, 0)::float8 AS paid
                              FROM budget_lines b LEFT JOIN budget_line_totals t ON t.budget_line_id = b.id WHERE b.year = $1 AND b.currency = 'SYP'`, [year])).rows;
  }
  if (u.role === "MINISTRY_APPROVER") lines = lines.filter(l => l.ministry_id === u.orgId);
  if (!lines.length) throw notFound("book.no_budget");
  const orgs = (await c.query("SELECT id, name_en, name_ar, name_fr FROM orgs")).rows;
  const org = (id: string) => orgs.find((o: any) => o.id === id) ?? { name_en: id, name_ar: id, name_fr: id };
  const codes = (await c.query("SELECT segment, code, name_en, name_ar, name_fr FROM bc_codes")).rows;
  const codeName = (segment: string, code: string) => nm(codes.find((r: any) => r.segment === segment && r.code === code), lang) || code;
  const els = (await c.query("SELECT * FROM plan_elements WHERE active ORDER BY code")).rows;
  const kpis = (await c.query(`SELECT k.*, k.baseline::float8 AS baseline, tv.target::float8 AS target, av.actual::float8 AS actual
                                 FROM plan_kpis k LEFT JOIN plan_kpi_values tv ON tv.kpi_id = k.id AND tv.year = $1 LEFT JOIN plan_kpi_values av ON av.kpi_id = k.id AND av.year = $1 - 1`, [year])).rows;
  const missions = (await c.query("SELECT * FROM org_missions WHERE year = $1", [year])).rows;
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const group = (key: (l: any) => string) => {
    const m = new Map<string, { budget: number; y2: number; y3: number; paid: number }>();
    for (const l of lines) { const k = key(l); const g = m.get(k) ?? { budget: 0, y2: 0, y3: 0, paid: 0 }; g.budget += l.amount; g.y2 += l.y2; g.y3 += l.y3; g.paid += l.paid; m.set(k, g); }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  };
  const cols = [{ title: t(lang, "code"), w: 0.12 }, { title: t(lang, "name"), w: 0.38 }, { title: t(lang, "budget"), w: 0.17, align: "end" as const },
    { title: t(lang, "y2", { y: year + 1 }), w: 0.13, align: "end" as const }, { title: t(lang, "y2", { y: year + 2 }), w: 0.13, align: "end" as const }, { title: t(lang, "share"), w: 0.07, align: "end" as const }];
  const summaryRows = (rows: [string, any][], name: (k: string) => string) => rows.map(([k, g]) => [k, name(k), fmt(g.budget, lang), fmt(g.y2, lang), fmt(g.y3, lang), pct(g.budget, total)]);
  const totalRow = ["", t(lang, "total"), fmt(total, lang), fmt(lines.reduce((s, l) => s + l.y2, 0), lang), fmt(lines.reduce((s, l) => s + l.y3, 0), lang), "100%"];
  const ministries = [...new Set(lines.map(l => l.ministry_id))].sort();

  const body = (f: Form) => {
    f.note(source, { size: 9 });
    if (process.env.DEMO_MODE === "1") f.note(t(lang, "sample"), { size: 8 });
    f.section(`${t(lang, "summary")} – ${t(lang, "by_ministry")}`);
    f.table(cols, summaryRows(group(l => l.ministry_id), k => nm(org(k), lang)), { total: totalRow, size: 7.5 });
    f.section(t(lang, "by_economic"));
    f.table(cols, summaryRows(group(l => String(l.economic).slice(0, 2)), k => (CHAPTER[k] ? CHAPTER[k][lang === "ar" ? 0 : lang === "en" ? 1 : 2] : k)), { total: totalRow, size: 7.5 });
    f.section(t(lang, "by_function"));
    f.table(cols, summaryRows(group(l => l.functional), k => codeName("FUNCTIONAL", k)), { total: totalRow, size: 7.5 });
    f.section(t(lang, "by_programme"));
    f.table(cols, summaryRows(group(l => l.programme), k => codeName("PROGRAMME", k)), { total: totalRow, size: 7.5 });

    for (const mid of ministries) {
      f.newPage();
      const ml = lines.filter(l => l.ministry_id === mid);
      const mTotal = ml.reduce((s, l) => s + l.amount, 0);
      f.section(`${nm(org(mid), lang)} – ${fmt(mTotal, lang)}`);
      const mission = missions.find((m: any) => m.org_id === mid);
      f.fields([[{ label: t(lang, "mission"), value: mission ? nm(mission, lang, "mission_") : t(lang, "no_mission") }]]);
      const progs = els.filter((e: any) => e.kind === "PROGRAMME" && e.ministry_id === mid);
      const codesUsed = [...new Set(ml.map(l => l.programme))];
      if (progs.length || codesUsed.length) {
        f.section(t(lang, "programmes"));
        for (const code of codesUsed) {
          const p = progs.find((e: any) => e.code === code);
          const pl = ml.filter(l => l.programme === code);
          f.fields([[{ label: `${code} – ${p ? nm(p, lang) : codeName("PROGRAMME", code)}`, value: fmt(pl.reduce((s, l) => s + l.amount, 0), lang), w: 0.4, strong: true },
                     { label: t(lang, "objective"), value: p ? nm(p, lang, "objective_") || "—" : "—", w: 0.6 }]]);
          // planned activities under the programme, with the budget tied to each
          const under = (id: number): any[] => els.filter((e: any) => e.parent_id === id).flatMap((e: any) => [e, ...under(e.id)]);
          const acts = p ? under(p.id).filter((e: any) => e.kind === "ACTIVITY") : [];
          const rows = acts.map((a: any) => { const al = pl.filter(l => l.activity_id === a.id); return [a.code, nm(a, lang), fmt(al.reduce((s, l) => s + l.amount, 0), lang), fmt(al.reduce((s, l) => s + l.y2, 0), lang)]; });
          const loose = pl.filter(l => !l.activity_id || !acts.some((a: any) => a.id === l.activity_id));
          if (loose.length) rows.push(["—", t(lang, "unplanned"), fmt(loose.reduce((s, l) => s + l.amount, 0), lang), fmt(loose.reduce((s, l) => s + l.y2, 0), lang)]);
          if (rows.length) f.table([{ title: t(lang, "code"), w: 0.15 }, { title: t(lang, "activities"), w: 0.5 }, { title: t(lang, "budget"), w: 0.18, align: "end" }, { title: t(lang, "y2", { y: year + 1 }), w: 0.17, align: "end" }], rows, { size: 7.5 });
          const pk = p ? kpis.filter((k: any) => k.element_id === p.id || under(p.id).some((e: any) => e.id === k.element_id)) : [];
          if (pk.length) {
            f.note(t(lang, "outputs"), { size: 8.5 });
            f.table([{ title: t(lang, "indicator"), w: 0.42 }, { title: t(lang, "unit"), w: 0.13 }, { title: t(lang, "baseline"), w: 0.15, align: "end" },
                     { title: t(lang, "target", { y: year }), w: 0.15, align: "end" }, { title: t(lang, "actual", { y: year - 1 }), w: 0.15, align: "end" }],
              pk.map((k: any) => [nm(k, lang), k.unit, k.baseline === null ? "—" : `${fmt(k.baseline, lang)}${k.baseline_year ? ` (${k.baseline_year})` : ""}`,
                k.target === null ? "—" : fmt(k.target, lang), k.actual === null ? "—" : fmt(k.actual, lang)]), { size: 7.5 });
          }
        }
      }
      f.section(t(lang, "spending"));
      const eco = group(l => (l.ministry_id === mid ? `${l.economic}` : "")).filter(([k]) => k);
      f.table([{ title: t(lang, "code"), w: 0.12 }, { title: t(lang, "name"), w: 0.43 }, { title: t(lang, "budget"), w: 0.17, align: "end" }, { title: t(lang, "paid"), w: 0.17, align: "end" }, { title: t(lang, "rate"), w: 0.11, align: "end" }],
        eco.map(([k, g]) => [k, codeName("ECONOMIC", k), fmt(g.budget, lang), version ? "—" : fmt(g.paid, lang), version ? "—" : pct(g.paid, g.budget)]),
        { total: ["", t(lang, "total"), fmt(mTotal, lang), version ? "—" : fmt(ml.reduce((s, l) => s + l.paid, 0), lang), version ? "—" : pct(ml.reduce((s, l) => s + l.paid, 0), mTotal)], size: 7.5 });
    }
  };
  const ref = version ? `BB-${year}-V${version.number}` : `BB-${year}`;
  const built: Built = {
    objectId: ref, ref, date: new Date(), issuer: [lang === "ar" ? "الجمهورية العربية السورية" : lang === "fr" ? "République arabe syrienne" : "Syrian Arab Republic",
      lang === "ar" ? "وزارة المالية – مديرية الموازنة العامة" : lang === "fr" ? "Ministère des Finances – Direction du budget" : "Ministry of Finance – Budget Directorate"],
    facts: { year, version: version?.id ?? null, total: Math.round(total * 100) / 100, ministries, lines: lines.length },
    body,
  };
  const other: Lang = lang === "ar" ? "en" : "ar";
  return renderAndLog(u, "budget-book", built, lang, x.base, `${t(lang, "title")} – ${t(lang, "year", { y: year })}`, `${t(other, "title")} – ${t(other, "year", { y: year })}`);
}
