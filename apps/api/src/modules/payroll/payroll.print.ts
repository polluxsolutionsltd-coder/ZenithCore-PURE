/**
 * Printed payroll reports (hard copies, PDF, Arabic, English or French), each logged with a
 * verification code like the official forms:
 *  - payroll register by institution and cost code, with sub-totals and the employer's
 *    contributions for each group (FP 8.21.1);
 *  - rejection report of cost codes without enough funds (FP 8.16.4);
 *  - the data consistency check (FP 8.17.1);
 *  - the changes since the last run (FP 8.11.1);
 *  - the year's statement of earnings for tax (FP 8.21.7);
 *  - the pay sheet of a disbursement centre, staff paid from chargeable services accounts
 *    marked with an asterisk (FP 8.21.6).
 */
import { db } from "../../db/index.js";
import { AuthUser, badRequest, forbidden, notFound } from "../../lib/http.js";
import { renderAndLog, type Built } from "../print/print.service.js";
import { type Lang } from "../print/labels.js";
import { getRun, runReport, earningsStatement, transferDetail, listTransfers } from "./payroll.service.js";
import { checkConsistency, changesSince } from "./payroll.more.js";
import { round2 } from "./payroll.engine.js";

const T = {
  country: ["الجمهورية العربية السورية", "Syrian Arab Republic", "République arabe syrienne"],
  payroll: ["مديرية الرواتب", "Payroll", "Service de la paie"],
  register: ["كشف الرواتب", "Payroll register", "État de paie"],
  rejection: ["تقرير الرفض – بنود دون اعتماد كافٍ", "Rejection report – cost codes without enough funds", "Rapport de rejet – codes de coût sans crédits suffisants"],
  consistency: ["تقرير التحقق من اتساق بيانات الرواتب", "Payroll data consistency check", "Contrôle de cohérence des données de paie"],
  changes: ["التغييرات منذ آخر مسير", "Changes since the last payroll run", "Modifications depuis la dernière paie"],
  earnings: ["بيان الدخل السنوي للعامل", "Statement of employee’s earnings", "Relevé annuel des revenus de l’agent"],
  paysheet: ["كشف الصرف النقدي", "Pay sheet", "Feuille de paie en espèces"],
  ministry: ["الجهة العامة", "State institution", "Institution"],
  cost_code: ["رمز الكلفة (البند)", "Cost code (budget line)", "Code de coût (ligne)"],
  employee: ["العامل", "Employee", "Agent"],
  no: ["الرقم الذاتي", "Id. no.", "Matricule"],
  name: ["الاسم", "Name", "Nom"],
  basic: ["الراتب المقطوع", "Basic", "Traitement"],
  allowances: ["التعويضات", "Allowances", "Indemnités"],
  gross: ["الإجمالي", "Total pay", "Brut"],
  deductions: ["الحسميات", "Deductions", "Retenues"],
  tax: ["ضريبة الدخل", "Income tax", "Impôt"],
  total_ded: ["مجموع الحسميات", "Total deductions", "Total retenues"],
  net: ["الصافي", "Net pay", "Net"],
  employer: ["مساهمات الجهة", "Employer’s contributions", "Cotisations patronales"],
  subtotal: ["المجموع الفرعي", "Sub-total", "Sous-total"],
  total: ["المجموع", "Total", "Total"],
  details: ["التفاصيل", "Details", "Détail"],
  period: ["الشهر", "Pay period", "Période"],
  run: ["المسير", "Run", "Paie"],
  required: ["المطلوب", "Required", "Requis"],
  available: ["المتاح", "Available", "Disponible"],
  shortfall: ["النقص", "Shortfall", "Manque"],
  employees: ["العاملون", "Employees", "Agents"],
  options: ["الخيارات: الحصول على إطلاق إضافي من الجهة المعنية ثم إعادة الحساب، أو صرف رواتب من لهم اعتماد كافٍ فقط (ما جرى في هذا المسير).", "Options: obtain an additional release from the institution concerned and recalculate, or pay only the staff whose cost codes have enough funds (as this run does).", "Options : obtenir un déblocage supplémentaire de l’institution et recalculer, ou ne payer que les agents dont les codes de coût ont des crédits (comme cette paie)."],
  check: ["الفحص", "Check", "Contrôle"],
  severity: ["الأثر", "Effect", "Effet"],
  subject: ["الموضوع", "Subject", "Objet"],
  BLOCKING: ["يوقف المسير", "Stops the run", "Bloque la paie"],
  WARNING: ["تحذير – يُستبعد العامل", "Warning – employee left out", "Avertissement – agent écarté"],
  none: ["لا توجد ملاحظات: البيانات متسقة.", "No findings: the data is consistent.", "Aucune anomalie : les données sont cohérentes."],
  blocking_n: ["{n} ملاحظة توقف المسير – يجب تصحيح البيانات ثم إعادة المعالجة من البداية.", "{n} finding(s) stop the run – correct the data and start the processing again.", "{n} anomalie(s) bloquent la paie – corrigez les données et recommencez le traitement."],
  since: ["منذ", "Since", "Depuis"],
  when: ["التاريخ", "When", "Date"],
  who: ["المستخدم", "User", "Utilisateur"],
  change: ["التغيير", "Change", "Modification"],
  level: ["المستوى", "Level", "Niveau"],
  REFERENCE: ["بيانات مرجعية", "Reference data", "Données de référence"],
  EMPLOYEE: ["عامل", "Employee", "Agent"],
  year: ["السنة", "Year", "Année"],
  address: ["العنوان", "Address", "Adresse"],
  taxpayer: ["الرقم الضريبي", "Taxpayer no.", "N° de contribuable"],
  employment: ["فترة الخدمة", "Period of employment", "Période d’emploi"],
  taxable: ["المبالغ الخاضعة للضريبة", "Taxable allowances and bonuses", "Indemnités et primes imposables"],
  salaries: ["الرواتب المكتسبة", "Salaries earned", "Traitements perçus"],
  centre: ["مركز الصرف", "Disbursement centre", "Centre de paiement"],
  signature: ["توقيع المستلم", "Signature", "Signature"],
  asterisk: ["* يُصرف راتبه من حساب خدمات بأجر.", "* Paid out of a chargeable services account.", "* Payé sur un compte de services rémunérés."],
  paymaster: ["أمين الصرف", "Paymaster", "Payeur"],
  months: ["الأشهر المدفوعة", "Months paid", "Mois payés"],
} as const;
type K = keyof typeof T;
const L = (lang: Lang, k: K, p: Record<string, any> = {}) => (T[k][lang === "ar" ? 0 : lang === "en" ? 1 : 2] as string).replace(/\{(\w+)\}/g, (_, x) => String(p[x] ?? ""));
const LOC: Record<Lang, string> = { ar: "ar-SY-u-nu-latn", en: "en-GB", fr: "fr-FR" };
const num = (n: any, lang: Lang) => n === null || n === undefined ? "—" : new Intl.NumberFormat(LOC[lang], { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n)).replace(/[  ]/g, " ");
const nm = (o: any, lang: Lang, p = "name_") => o?.[`${p}${lang}`] ?? o?.[`${p}en`] ?? "";
const stamp = (d: any) => d ? new Date(d).toISOString().replace("T", " ").slice(0, 16) : "—";

export const REPORTS = ["register", "rejection", "consistency", "changes", "earnings", "paysheet"] as const;

async function build(u: AuthUser, report: string, q: URLSearchParams, lang: Lang): Promise<Built> {
  const issuer = (extra?: string) => [L(lang, "country"), extra ?? "", L(lang, "payroll")];
  switch (report) {
    case "register": {
      const run = await getRun(u, Number(q.get("run")));
      const min = (await db().query("SELECT * FROM orgs WHERE id = $1", [run.ministry_id])).rows[0];
      const lines = (await db().query(
        `SELECT l.employee_no, p.full_name_ar, l.budget_line_id, l.basic::float8 AS basic, l.gross::float8 AS gross, l.deductions::float8 AS deductions, l.tax::float8 AS tax,
                l.net::float8 AS net, l.employer::float8 AS employer, l.days_paid, l.days_in_period
           FROM payroll_run_lines l JOIN payroll_employees p ON p.employee_no = l.employee_no WHERE l.run_id = $1 AND l.included ORDER BY l.budget_line_id, l.employee_no`, [run.id])).rows;
      const items = (await db().query(
        `SELECT i.employee_no, i.element, i.kind, i.amount::float8 AS amount FROM payroll_run_items i JOIN payroll_run_lines l ON l.run_id = i.run_id AND l.employee_no = i.employee_no AND l.included
          WHERE i.run_id = $1 AND i.element NOT IN ('BASIC','TAX') ORDER BY i.kind DESC, i.element`, [run.id])).rows;
      const byEmp = new Map<string, any[]>();
      for (const i of items) { const a = byEmp.get(i.employee_no) ?? []; a.push(i); byEmp.set(i.employee_no, a); }
      const groups = [...new Set(lines.map((l: any) => l.budget_line_id))];
      const cols = [{ title: L(lang, "no"), w: 0.12 }, { title: L(lang, "name"), w: 0.2 }, { title: L(lang, "basic"), w: 0.11, align: "end" as const }, { title: L(lang, "allowances"), w: 0.11, align: "end" as const },
        { title: L(lang, "gross"), w: 0.11, align: "end" as const }, { title: L(lang, "total_ded"), w: 0.12, align: "end" as const }, { title: L(lang, "net"), w: 0.11, align: "end" as const }, { title: L(lang, "employer"), w: 0.12, align: "end" as const }];
      const row = (l: any) => [l.employee_no, l.full_name_ar + (l.days_paid !== null && l.days_paid < l.days_in_period ? ` (${l.days_paid}/${l.days_in_period})` : ""), num(l.basic, lang),
        num(round2(l.gross - l.basic), lang), num(l.gross, lang), num(round2(l.deductions + l.tax), lang), num(l.net, lang), num(l.employer, lang)];
      const tot = (ls: any[], label: string) => [label, "", ...["basic", "allow", "gross", "ded", "net", "employer"].map(k => num(round2(ls.reduce((s, l) =>
        s + (k === "allow" ? l.gross - l.basic : k === "ded" ? l.deductions + l.tax : Number(l[k] ?? 0)), 0)), lang))];
      return {
        objectId: String(run.id), ref: `PRL-${run.period}-${run.ministry_id}-R${run.run_no ?? 1}`, date: run.approved_at ?? run.created_at, issuer: issuer(nm(min, lang)),
        facts: { run: run.id, period: run.period, ministry: run.ministry_id, runNo: run.run_no, employees: run.employees, gross: run.total_gross, net: run.total_net, employer: run.total_employer },
        body: f => {
          f.fields([[{ label: L(lang, "ministry"), value: nm(min, lang), w: 0.5 }, { label: L(lang, "period"), value: `${run.period} · ${L(lang, "run")} ${run.run_no ?? 1}`, w: 0.25 }, { label: L(lang, "employees"), value: String(run.employees), w: 0.25 }]]);
          for (const g of groups) {
            const ls = lines.filter((l: any) => l.budget_line_id === g);
            f.section(`${L(lang, "cost_code")}: ${g}`);
            f.table(cols, ls.map(row), { total: tot(ls, L(lang, "subtotal")), size: 7.5 });
            const det = ls.map((l: any) => `${l.employee_no}: ${(byEmp.get(l.employee_no) ?? []).map(i => `${i.element} ${num(i.kind === "DEDUCTION" ? -i.amount : i.amount, lang)}`).join(" · ") || "—"}`);
            f.note(`${L(lang, "details")}: ${det.join(" | ")}`, { size: 7 });
            const emp = items.filter((i: any) => i.kind === "EMPLOYER" && ls.some((l: any) => l.employee_no === i.employee_no));
            const byEl = new Map<string, number>(); for (const i of emp) byEl.set(i.element, round2((byEl.get(i.element) ?? 0) + i.amount));
            if (byEl.size) f.note(`${L(lang, "employer")}: ${[...byEl.entries()].map(([k, v]) => `${k} ${num(v, lang)}`).join(" · ")}`, { size: 7.5 });
          }
          f.section(L(lang, "total"));
          f.table(cols, [], { total: tot(lines, L(lang, "total")), size: 7.5 });
        },
      };
    }
    case "rejection": {
      const run = await getRun(u, Number(q.get("run")));
      const rows = await runReport(u, run.id, "rejection") as any[];
      const staff = (await db().query(
        `SELECT DISTINCT l.employee_no, p.full_name_ar, i.budget_line_id FROM payroll_run_lines l JOIN payroll_run_items i ON i.run_id = l.run_id AND i.employee_no = l.employee_no
           JOIN payroll_employees p ON p.employee_no = l.employee_no WHERE l.run_id = $1 AND l.exclusion = 'INSUFFICIENT_FUNDS' AND i.budget_line_id IS NOT NULL ORDER BY i.budget_line_id, l.employee_no`, [run.id])).rows;
      return {
        objectId: String(run.id), ref: `REJ-${run.period}-${run.ministry_id}-R${run.run_no ?? 1}`, date: run.created_at, issuer: issuer(run.ministry_id),
        facts: { run: run.id, period: run.period, ministry: run.ministry_id, lines: rows.map(r => r.budget_line_id), shortfall: round2(rows.reduce((s, r) => s + r.shortfall, 0)) },
        body: f => {
          f.table([{ title: L(lang, "cost_code"), w: 0.28 }, { title: L(lang, "required"), w: 0.18, align: "end" }, { title: L(lang, "available"), w: 0.18, align: "end" }, { title: L(lang, "shortfall"), w: 0.18, align: "end" }, { title: L(lang, "employees"), w: 0.18, align: "end" }],
            rows.map(r => [r.budget_line_id, num(r.required, lang), num(r.available, lang), num(r.shortfall, lang), String(r.employees)]));
          for (const r of rows) {
            f.section(`${L(lang, "cost_code")}: ${r.budget_line_id}`);
            f.table([{ title: L(lang, "no"), w: 0.3 }, { title: L(lang, "name"), w: 0.7 }], staff.filter((s: any) => s.budget_line_id === r.budget_line_id).map((s: any) => [s.employee_no, s.full_name_ar]));
          }
          f.note(L(lang, "options"), { size: 8.5 });
          f.signatures([{ title: L(lang, "payroll") }, { title: L(lang, "ministry") }]);
        },
      };
    }
    case "consistency": {
      const r = await checkConsistency(u, { ministryId: q.get("ministryId") ?? undefined, period: q.get("period") ?? undefined });
      return {
        objectId: `${r.ministryId}:${r.period}:${r.checkedAt}`, ref: `CHK-${r.period}-${r.ministryId}`, date: r.checkedAt, issuer: issuer(r.ministryId),
        facts: { ministry: r.ministryId, period: r.period, employees: r.employees, blocking: r.blocking, warnings: r.warnings },
        body: f => {
          f.fields([[{ label: L(lang, "ministry"), value: r.ministryId }, { label: L(lang, "period"), value: r.period }, { label: L(lang, "employees"), value: String(r.employees) }]]);
          if (r.blocking) f.note(L(lang, "blocking_n", { n: r.blocking }), { size: 9.5 });
          if (!r.findings.length) f.note(L(lang, "none"), { size: 9.5 });
          else f.table([{ title: L(lang, "check"), w: 0.24 }, { title: L(lang, "severity"), w: 0.18 }, { title: L(lang, "subject"), w: 0.18 }, { title: L(lang, "details"), w: 0.4 }],
            r.findings.map(x => [x.check, L(lang, x.severity), x.employee_no ?? x.subject ?? "—", Object.entries(x.detail).map(([k, v]) => `${k}: ${v ?? "—"}`).join(" · ")]), { size: 7.5 });
        },
      };
    }
    case "changes": {
      const r = await changesSince(u, { ministryId: q.get("ministryId") ?? undefined, since: q.get("since") ?? undefined });
      return {
        objectId: `${r.ministryId}:${r.since}`, ref: `CHG-${r.ministryId}-${r.since.slice(0, 10)}`, date: new Date(), issuer: issuer(r.ministryId),
        facts: { ministry: r.ministryId, since: r.since, changes: r.changes.length },
        body: f => {
          f.fields([[{ label: L(lang, "ministry"), value: r.ministryId }, { label: L(lang, "since"), value: stamp(r.since) }, { label: L(lang, "run"), value: r.lastRun ? `${r.lastRun.period} · ${r.lastRun.runNo}` : "—" }]]);
          f.table([{ title: L(lang, "when"), w: 0.15 }, { title: L(lang, "who"), w: 0.13 }, { title: L(lang, "level"), w: 0.12 }, { title: L(lang, "change"), w: 0.2 }, { title: L(lang, "employee"), w: 0.12 }, { title: L(lang, "details"), w: 0.28 }],
            r.changes.map(x => [stamp(x.at), x.actor, L(lang, x.level as K), x.action, x.employee_no ?? "—", x.detail]), { size: 7 });
        },
      };
    }
    case "earnings": {
      const year = Number(q.get("year")), no = q.get("employee") ?? "";
      const s = await earningsStatement(u, no, year);
      const e = (await db().query(
        `SELECT e.employee_no, e.full_name_ar, e.full_name_en, e.address, e.taxpayer_no, e.hire_date::text AS hire_date, e.exit_date::text AS exit_date, o.name_en, o.name_ar, o.name_fr,
                (SELECT address FROM hr_units WHERE org_id = e.ministry_id LIMIT 1) AS ministry_address
           FROM payroll_employees e JOIN orgs o ON o.id = e.ministry_id WHERE e.employee_no = $1`, [no])).rows[0];
      const from = e.hire_date && e.hire_date > `${year}-01-01` ? e.hire_date : `${year}-01-01`;
      const to = e.exit_date && e.exit_date < `${year}-12-31` ? e.exit_date : `${year}-12-31`;
      const taxable = round2(s.items.filter((i: any) => i.kind === "EARNING" && i.element !== "BASIC").reduce((t: number, i: any) => t + i.amount, 0));
      const basic = round2(s.items.find((i: any) => i.element === "BASIC")?.amount ?? 0);
      return {
        objectId: `${no}:${year}`, ref: `EARN-${year}-${no}`, date: new Date(), issuer: issuer(nm(e, lang)),
        facts: { employee: no, year, gross: s.gross, taxable: s.taxable, tax: s.tax, net: s.net, taxpayer: e.taxpayer_no },
        body: f => {
          f.fields([
            [{ label: L(lang, "ministry"), value: nm(e, lang), w: 0.5 }, { label: L(lang, "address"), value: e.ministry_address ?? "—", w: 0.5 }],
            [{ label: L(lang, "employee"), value: lang === "ar" ? e.full_name_ar : e.full_name_en || e.full_name_ar, strong: true, w: 0.5 }, { label: L(lang, "address"), value: e.address ?? "—", w: 0.5 }],
            [{ label: L(lang, "no"), value: no }, { label: L(lang, "taxpayer"), value: e.taxpayer_no ?? "—" }, { label: L(lang, "year"), value: String(year) }, { label: L(lang, "employment"), value: `${from} → ${to}` }],
          ]);
          f.table([{ title: "", w: 0.6 }, { title: "", w: 0.4, align: "end" }], [
            [L(lang, "months"), String(s.months)], [L(lang, "salaries"), num(basic, lang)], [L(lang, "taxable"), num(taxable, lang)],
            [L(lang, "gross"), num(s.gross, lang)], [L(lang, "tax"), num(s.tax, lang)], [L(lang, "deductions"), num(s.deductions, lang)],
          ], { total: [L(lang, "net"), num(s.net, lang)] });
          f.signatures([{ title: L(lang, "payroll") }]);
        },
      };
    }
    case "paysheet": {
      const id = Number(q.get("transfer"));
      const t = (await listTransfers(u)).find((x: any) => x.id === id);
      if (!t) throw notFound();
      if (t.kind !== "CASH") throw badRequest("payroll.not_cash_transfer");
      const rows = await transferDetail(u, id) as any[];
      const centres = (await db().query("SELECT code, name_en, name_ar, name_fr, address, paymaster FROM payroll_disbursement_centres")).rows;
      const groups = [...new Set(rows.map(r => r.disbursement_centre))];
      return {
        objectId: String(id), ref: t.ref, date: new Date(), issuer: issuer(t.ministry_id),
        facts: { transfer: t.ref, amount: t.amount, employees: t.employees },
        body: f => {
          for (const g of groups) {
            const c = centres.find((x: any) => x.code === g);
            f.section(`${L(lang, "centre")}: ${g ?? "—"} – ${c ? nm(c, lang) : ""}`);
            if (c) f.note(`${c.address}${c.paymaster ? ` · ${L(lang, "paymaster")}: ${c.paymaster}` : ""}`, { size: 8 });
            const ls = rows.filter(r => r.disbursement_centre === g);
            f.table([{ title: L(lang, "no"), w: 0.18 }, { title: L(lang, "name"), w: 0.37 }, { title: L(lang, "net"), w: 0.2, align: "end" }, { title: L(lang, "signature"), w: 0.25 }],
              ls.map(r => [r.employee_no, r.full_name_ar, num(r.amount, lang), ""]), { total: [L(lang, "total"), String(ls.length), num(round2(ls.reduce((s, r) => s + r.amount, 0)), lang), ""] });
          }
          if (rows.some(r => String(r.employee_no).endsWith("*"))) f.note(L(lang, "asterisk"), { size: 8.5 });
          f.signatures([{ title: L(lang, "paymaster") }, { title: L(lang, "payroll") }]);
        },
      };
    }
    default: throw notFound();
  }
}

export async function printPayrollReport(u: AuthUser, report: string, q: URLSearchParams, langIn: string, base: string) {
  if (!["HR_OFFICER", "ADMIN", "AUDITOR", "TREASURY_HQ", "MINISTRY_APPROVER"].includes(u.role)) throw forbidden();
  if (!(REPORTS as readonly string[]).includes(report)) throw notFound();
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === langIn) ?? "ar";
  const b = await build(u, report, q, lang);
  const other: Lang = lang === "ar" ? "en" : "ar";
  return renderAndLog(u, `payroll-${report}`, b, lang, base, L(lang, report as K), L(other, report as K));
}
