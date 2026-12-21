/**
 * HR documents generated from the record and from HR cases (FP 8.19.1–4, 8.19.11–13, 8.24.3–17),
 * in Arabic, English or French, each print logged with a verification code:
 *  - provisional retirement statement (one year ahead, by ministry or unit);
 *  - six-month retirement notice letter;
 *  - service record attestation;
 *  - for a case: its certificate (once approved) and its order or decree (marked DRAFT until
 *    the case is approved and signed).
 */
import { db } from "../../db/index.js";
import { AuthUser, badRequest, conflict, forbidden, notFound } from "../../lib/http.js";
import { renderAndLog, type Built } from "../print/print.service.js";
import { type Lang } from "../print/labels.js";
import { getCase, retirementRows } from "./hr.cases.js";
import { getRule } from "../rules/rules.service.js";

type Tri = [string, string, string];
const T: Record<string, Tri> = {
  country: ["الجمهورية العربية السورية", "Syrian Arab Republic", "République arabe syrienne"],
  hr: ["الموارد البشرية", "Human Resources", "Ressources humaines"],
  certificate: ["شهادة", "Certificate", "Attestation"],
  order: ["قرار", "Order", "Arrêté"],
  decree: ["مرسوم", "Decree", "Décret"],
  draft: ["مشروع – غير نافذ", "DRAFT – not in force", "PROJET – non exécutoire"],
  statement: ["الكشف المؤقت للإحالة على التقاعد", "Provisional retirement statement", "État prévisionnel des départs à la retraite"],
  notice: ["إشعار الإحالة على التقاعد", "Retirement notice", "Avis de départ à la retraite"],
  attestation: ["بيان خدمة", "Service record attestation", "Attestation de services"],
  employee: ["العامل", "Employee", "Agent"], no: ["الرقم الذاتي", "Employee no.", "Matricule"], ministry: ["الجهة", "Institution", "Institution"],
  designation: ["المسمى", "Designation", "Fonction"], grade: ["الدرجة", "Grade", "Grade"], hired: ["تاريخ التعيين", "Hired", "Recrutement"],
  born: ["تاريخ الولادة", "Born", "Né(e) le"], retires: ["تاريخ الإحالة", "Retires on", "Retraite le"], days: ["الأيام المتبقية", "Days left", "Jours restants"],
  position: ["المنصب", "Position", "Poste"], from: ["من", "From", "Du"], to: ["إلى", "To", "Au"], status: ["الوضع", "Status", "Situation"],
  case: ["الملف", "Case", "Dossier"], effective: ["تاريخ النفاذ", "Effective", "Effet"], until: ["حتى", "Until", "Jusqu’au"],
  rights: ["الحقوق المستحقة", "Rights due", "Droits dus"], premium: ["تعويض نهاية الخدمة", "Separation premium", "Prime de départ"],
  leave: ["بدل الإجازات غير المستنفدة", "Indemnity for leave not taken", "Indemnité de congés non pris"], total: ["المجموع", "Total", "Total"],
  years: ["سنوات الخدمة", "Years of service", "Années de service"],
  certify: ["نشهد بأن", "We certify that", "Nous attestons que"],
  having_regard: ["بناءً على قانون العاملين الأساسي في الدولة، وعلى الملف رقم {ref} المعدّ من {preparer} والمدقق من مديرية الموارد البشرية في وزارة المالية،", "Having regard to the Basic Law of State Employees, and to case {ref} prepared by {preparer} and reviewed by the Directorate of Human Resources of the Ministry of Finance,", "Vu la loi fondamentale des agents de l’État, et vu le dossier {ref} préparé par {preparer} et examiné par la Direction des ressources humaines du ministère des Finances,"],
  decides: ["يقرر ما يلي:", "decides:", "arrête :"],
  art: ["المادة {n}:", "Article {n}:", "Article {n} :"],
  art_pay: ["تطبق مديرية الرواتب الآثار المالية لهذا القرار.", "The payroll service applies the pay consequences of this order.", "Le service de la paie applique les conséquences financières du présent arrêté."],
  art_effect: ["يُعمل بهذا القرار اعتباراً من {date}.", "This order takes effect on {date}.", "Le présent arrêté prend effet le {date}."],
  issued_request: ["أُعطيت هذه الشهادة بناءً على طلب صاحب العلاقة لاستعمالها فيما يجيزه القانون.", "This certificate is issued at the request of the person concerned, for any lawful use.", "La présente attestation est délivrée à la demande de l’intéressé pour servir et valoir ce que de droit."],
  minister: ["الوزير أو من يفوضه", "The Minister or delegate", "Le Ministre ou son délégué"], hr_director: ["مدير الموارد البشرية", "Director of Human Resources", "Directeur des ressources humaines"],
  signed_by: ["موقّع إلكترونياً: {who}", "Signed electronically: {who}", "Signé électroniquement : {who}"],
  notice_body: ["نعلمكم بأنكم ستبلغون سن التقاعد ({age} سنة) في {date}، وتُحالون على التقاعد اعتباراً من هذا التاريخ. يرجى إعداد ملف المعاش التقاعدي وتسليمه إلى مديرية الموارد البشرية خلال ستة أشهر من تاريخ هذا الإشعار، مع البطاقة الشخصية وبيان الخدمة وبيانات الحساب المصرفي.",
    "We inform you that you will reach the retirement age ({age}) on {date} and will retire from that date. Please prepare your pension file and hand it to the Directorate of Human Resources within six months of this notice, with your identity card, your service record and your bank details.",
    "Nous vous informons que vous atteindrez l’âge de la retraite ({age} ans) le {date} et serez admis(e) à la retraite à cette date. Veuillez préparer votre dossier de pension et le remettre à la Direction des ressources humaines dans les six mois suivant le présent avis, avec votre carte d’identité, votre état de services et vos coordonnées bancaires."],
  dear: ["السيد/السيدة {name}،", "Dear {name},", "Madame, Monsieur {name},"],
  history: ["المناصب المشغولة", "Positions held", "Postes occupés"],
  in_service: ["ما زال على رأس عمله", "still in service", "toujours en service"],
  left_on: ["انتهت خدمته في {date} ({kind})", "left the service on {date} ({kind})", "a quitté le service le {date} ({kind})"],
  work: ["شهادة عمل", "Work certificate", "Certificat de travail"],
  salary: ["شهادة راتب", "Salary certificate", "Attestation de salaire"],
  work_body: ["يعمل لدى {ministry} منذ {hired} بوظيفة {designation} بالدرجة {grade}، بصفة {type}، وما زال على رأس عمله بتاريخ هذه الشهادة.",
    "has been employed by {ministry} since {hired} as {designation}, grade {grade}, as {type} staff, and is in service on the date of this certificate.",
    "est employé(e) par {ministry} depuis le {hired} en qualité de {designation}, grade {grade}, agent {type}, et est en activité à la date de la présente attestation."],
  salary_body: ["يعمل لدى {ministry} بوظيفة {designation} ويتقاضى راتباً أساسياً شهرياً قدره {basic} ليرة سورية. وفي آخر راتب صُرف له ({period}): الإجمالي {gross}، والحسميات {ded}، والصافي {net} ليرة سورية.",
    "is employed by {ministry} as {designation} and receives a monthly basic salary of SYP {basic}. Last pay ({period}): gross SYP {gross}, deductions SYP {ded}, net SYP {net}.",
    "est employé(e) par {ministry} en qualité de {designation} et perçoit un traitement de base mensuel de {basic} SYP. Dernière paie ({period}) : brut {gross} SYP, retenues {ded} SYP, net {net} SYP."],
  no_pay_yet: ["لم يُصرف له أي راتب بعد في النظام.", "No pay has yet been made through the system.", "Aucune paie n’a encore été versée par le système."],
  attestation_body: ["يعمل لدى {ministry} منذ {hired}، وهو {state}. وفيما يلي المناصب التي شغلها:", "has been employed by {ministry} since {hired} and {state}. The positions held are:", "est employé(e) par {ministry} depuis le {hired} et {state}. Les postes occupés sont :"],
};
const P: Record<string, Tri> = {
  RETIREMENT: ["يُحال {who} على التقاعد لبلوغه السن القانونية اعتباراً من {date}.", "{who} is retired, having reached the age limit, with effect from {date}.", "{who} est admis(e) à la retraite par limite d’âge à compter du {date}."],
  RESIGNATION: ["تُقبل استقالة {who} من الخدمة اعتباراً من {date}.", "The resignation of {who} from the service is accepted with effect from {date}.", "La démission de {who} est acceptée à compter du {date}."],
  DEATH: ["تنتهي خدمة {who} بسبب الوفاة بتاريخ {date}.", "The service of {who} ends on account of death on {date}.", "Les services de {who} prennent fin pour cause de décès le {date}."],
  DISABILITY: ["تنتهي خدمة {who} لأسباب صحية (العجز) اعتباراً من {date}.", "{who} leaves the service on grounds of disability with effect from {date}.", "{who} quitte le service pour invalidité à compter du {date}."],
  END_OF_CONTRACT: ["ينتهي عقد {who} بتاريخ {date}.", "The contract of {who} ends on {date}.", "Le contrat de {who} prend fin le {date}."],
  DISMISSAL: ["يُصرف {who} من الخدمة اعتباراً من {date}.", "{who} is dismissed from the service with effect from {date}.", "{who} est révoqué(e) à compter du {date}."],
  CANCEL_TERMINATION: ["يُلغى إنهاء خدمة {who} المقرر بالملف {linked}، ويُعاد إلى الخدمة اعتباراً من {date}.", "The termination of {who} decided in case {linked} is cancelled; the employee is reinstated from {date}.", "La cessation de fonctions de {who} décidée par le dossier {linked} est annulée ; l’intéressé(e) est réintégré(e) à compter du {date}."],
  CORRECTION: ["يُصحح الخطأ المادي في سجل {who} {linked}: {changes}.", "The clerical error in the record of {who} {linked} is corrected: {changes}.", "L’erreur matérielle dans le dossier de {who} {linked} est rectifiée : {changes}."],
  LAYOFF: ["يُسرّح {who} مؤقتاً اعتباراً من {date}{until}، ويوقف راتبه خلال مدة التسريح.", "{who} is laid off from {date}{until}; pay is suspended during the lay-off.", "{who} est mis(e) en congé de licenciement à compter du {date}{until} ; la rémunération est suspendue."],
  LAYOFF_END: ["تنتهي مدة تسريح {who} ويعود إلى العمل بتاريخ {date}، ويُستأنف صرف راتبه.", "The lay-off of {who} ends; the employee returns on {date} and pay resumes.", "Le licenciement de {who} prend fin ; reprise le {date} et rétablissement de la rémunération."],
  AVAILABILITY: ["يوضع {who} في الاستيداع (إجازة بلا راتب) من {date}{until}.", "{who} is placed on availability (leave of absence without pay) from {date}{until}.", "{who} est placé(e) en disponibilité (sans traitement) du {date}{until}."],
  AVAILABILITY_EXTENSION: ["تُمدد مدة استيداع {who}{until}.", "The availability of {who} is extended{until}.", "La disponibilité de {who} est prolongée{until}."],
  AVAILABILITY_END: ["تنتهي مدة استيداع {who} ويعود إلى العمل بتاريخ {date}{post}.", "The availability of {who} ends; the employee resumes duty on {date}{post}.", "La disponibilité de {who} prend fin ; reprise de fonctions le {date}{post}."],
  SECONDMENT: ["يُندب {who} إلى {host} من {date}{until}، ويتقاضى راتبه من الجهة المنتدب إليها.", "{who} is seconded to {host} from {date}{until}, paid by the host body.", "{who} est détaché(e) auprès de {host} du {date}{until}, rémunéré(e) par l’organisme d’accueil."],
  SECONDMENT_END: ["ينتهي ندب {who} إلى {host} ويُعاد دمجه في الخدمة بتاريخ {date}{post}.", "The secondment of {who} to {host} ends; the employee is reintegrated on {date}{post}.", "Le détachement de {who} auprès de {host} prend fin ; réintégration le {date}{post}."],
  ASSIGNMENT: ["يُكلّف {who} بالعمل في المنصب {post} اعتباراً من {date}.", "{who} is assigned to position {post} from {date}.", "{who} est affecté(e) au poste {post} à compter du {date}."],
  INTEGRATION: ["يُثبّت {who} في ملاك الدولة اعتباراً من {date}، بناءً على طلبه.", "{who} is integrated as tenured staff from {date}, at the employee's request.", "{who} est titularisé(e) à compter du {date}, à sa demande."],
};
const KIND_TITLE: Record<string, Tri> = {
  RETIREMENT: ["الإحالة على التقاعد", "retirement", "admission à la retraite"], RESIGNATION: ["الاستقالة", "resignation", "démission"], DEATH: ["الوفاة", "death", "décès"],
  DISABILITY: ["العجز", "disability", "invalidité"], END_OF_CONTRACT: ["انتهاء العقد", "end of contract", "fin de contrat"], DISMISSAL: ["الصرف من الخدمة", "dismissal", "révocation"],
  CANCEL_TERMINATION: ["إلغاء إنهاء الخدمة", "cancellation of termination", "annulation de cessation"], CORRECTION: ["تصحيح خطأ مادي", "correction of an error", "rectification d’erreur"],
  LAYOFF: ["التسريح المؤقت", "lay-off", "licenciement"], LAYOFF_END: ["انتهاء التسريح", "end of lay-off", "fin de licenciement"],
  AVAILABILITY: ["الاستيداع", "availability", "mise en disponibilité"], AVAILABILITY_EXTENSION: ["تمديد الاستيداع", "extension of availability", "prolongation de disponibilité"],
  AVAILABILITY_END: ["انتهاء الاستيداع", "end of availability", "fin de disponibilité"], SECONDMENT: ["الندب", "secondment", "détachement"],
  SECONDMENT_END: ["انتهاء الندب", "end of secondment", "fin de détachement"], ASSIGNMENT: ["التكليف", "assignment", "affectation"],
  INTEGRATION: ["التثبيت", "integration", "titularisation"],
};
/** Which documents each kind of case produces. */
export const CASE_DOCS: Record<string, ("certificate" | "order" | "decree")[]> = {
  RETIREMENT: ["order"], RESIGNATION: ["certificate", "order"], DEATH: ["order"], DISABILITY: ["order"], END_OF_CONTRACT: ["certificate", "order"], DISMISSAL: ["order"],
  CANCEL_TERMINATION: ["order"], CORRECTION: ["order"], LAYOFF: ["certificate", "order"], LAYOFF_END: ["order"], AVAILABILITY: ["order"],
  AVAILABILITY_EXTENSION: ["certificate", "order"], AVAILABILITY_END: ["certificate", "order"], SECONDMENT: ["certificate", "order"],
  SECONDMENT_END: ["certificate", "order"], ASSIGNMENT: ["certificate", "decree"], INTEGRATION: ["certificate", "order"],
};
const ix = (l: Lang) => l === "ar" ? 0 : l === "en" ? 1 : 2;
const L = (l: Lang, k: string, p: Record<string, any> = {}) => (T[k][ix(l)]).replace(/\{(\w+)\}/g, (_, x) => String(p[x] ?? ""));
const nm = (o: any, l: Lang, pre = "name_") => o?.[`${pre}${l}`] ?? o?.[`${pre}en`] ?? "";
const person = (e: any, l: Lang) => l === "ar" ? e.full_name_ar : e.full_name_en || e.full_name_ar;

async function employeeFacts(no: string) {
  const e = (await db().query(
    `SELECT e.*, e.hire_date::text AS hire_date, e.birth_date::text AS birth_date, e.exit_date::text AS exit_date, p.title_en, p.title_ar, p.title_fr, o.name_en, o.name_ar, o.name_fr
       FROM payroll_employees e LEFT JOIN hr_positions p ON p.id = e.position_id JOIN orgs o ON o.id = e.ministry_id WHERE e.employee_no = $1`, [no])).rows[0];
  if (!e) throw notFound();
  return e;
}

export const DOCS = ["statement", "notice", "attestation", "case", "hire", "successful", "work", "salary"] as const;
/** Documents of a hire, by the type of employment: integration (tenured) or commitment (non-tenured). */
const HIRE_DOCS: Record<string, Tri> = {
  integration_order: ["قرار تعيين وتثبيت", "Integration order", "Arrêté d’intégration"], commitment_order: ["قرار تعاقد", "Commitment order", "Arrêté d’engagement"],
  integration_certificate: ["شهادة تثبيت", "Integration certificate", "Attestation d’intégration"], employment_certificate: ["شهادة عمل", "Employment certificate", "Certificat de travail"],
  decree: ["مشروع مرسوم تعيين", "Appointment decree", "Décret de nomination"], attestation: ["مشروع إفادة تعيين", "Attestation of appointment", "Attestation de prise de service"],
};
const HIRE_TEXT: Tri = ["يُعيّن {name} (الرقم الوطني {nid}) في المنصب {post} لدى {ministry} بصفة {type}، بالدرجة {grade} وراتب شهري مقطوع قدره {pay}، اعتباراً من {date}{contract}، بعد نجاحه في المسابقة {offer}.",
  "{name} (national ID {nid}) is appointed to position {post} at {ministry} as {type} staff, grade {grade}, with a monthly basic salary of {pay}, from {date}{contract}, having succeeded in competition {offer}.",
  "{name} (n° national {nid}) est nommé(e) au poste {post} auprès de {ministry} en qualité d’agent {type}, grade {grade}, traitement mensuel de {pay}, à compter du {date}{contract}, à la suite du concours {offer}."];
const TYPE_NAME: Record<string, Tri> = { TENURED: ["مثبت", "tenured", "titulaire"], NON_TENURED: ["غير مثبت", "non-tenured", "non titulaire"], CONTRACT: ["متعاقد", "contract", "contractuel"], INTERN: ["متدرب", "intern", "stagiaire"] };

async function build(u: AuthUser, doc: string, q: URLSearchParams, lang: Lang): Promise<{ b: Built; title: string; other: string }> {
  const other: Lang = lang === "ar" ? "en" : "ar";
  const issuer = (min: any) => [L(lang, "country"), nm(min, lang), L(lang, "hr")];
  const scope = ["HR_OFFICER", "MINISTRY_APPROVER"].includes(u.role) && u.orgId !== "MOF" ? u.orgId : null;
  if (doc === "statement") {
    const rows = await retirementRows(db(), { months: 12, ministry: scope ?? q.get("ministry"), unit: q.get("unit") ?? undefined });
    const key = `${scope ?? q.get("ministry") ?? "ALL"}:${q.get("unit") ?? "ALL"}`;
    return { title: L(lang, "statement"), other: L(other, "statement"), b: {
      objectId: `${key}:${new Date().toISOString().slice(0, 10)}`, ref: `RET-${new Date().getFullYear()}-${key.replace(/[^A-Z0-9]+/g, "-")}`, date: new Date(), issuer: [L(lang, "country"), L(lang, "hr")],
      facts: { scope: key, employees: rows.length, list: rows.map(r => `${r.employee_no}:${r.retires_on}`) },
      body: f => {
        f.table([{ title: L(lang, "no"), w: 0.13 }, { title: L(lang, "employee"), w: 0.27 }, { title: L(lang, "ministry"), w: 0.12 }, { title: L(lang, "designation"), w: 0.2 },
          { title: L(lang, "born"), w: 0.1 }, { title: L(lang, "retires"), w: 0.1 }, { title: L(lang, "days"), w: 0.08, align: "end" }],
          rows.map(r => [r.employee_no, person(r, lang), r.ministry_id, nm(r, lang, "title_"), r.birth_date, r.retires_on, String(r.days_left)]), { size: 7.5 });
        f.signatures([{ title: L(lang, "hr_director") }]);
      } } };
  }
  if (doc === "work" || doc === "salary") {
    const no = q.get("employee") ?? "";
    const e = await employeeFacts(no);
    if (scope && e.ministry_id !== scope) throw forbidden();
    if (!e.active) throw conflict("hr.not_in_service");
    const fmt = (n: any) => Number(n ?? 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
    const pay = doc === "salary" ? (await db().query(
      `SELECT r.period, l.gross::float8 AS gross, l.net::float8 AS net FROM payroll_run_lines l JOIN payroll_runs r ON r.id = l.run_id
        WHERE l.employee_no = $1 AND l.included AND r.status = 'APPROVED' ORDER BY r.period DESC, r.id DESC LIMIT 1`, [no])).rows[0] : null;
    const today = new Date().toISOString().slice(0, 10);
    const facts: Record<string, any> = { employee: no, hired: e.hire_date, position: e.position_id, grade: e.grade, date: today };
    if (doc === "salary") Object.assign(facts, { basic: Number(e.monthly_gross), lastPeriod: pay?.period ?? null, net: pay?.net ?? null });
    return { title: L(lang, doc), other: L(other, doc), b: {
      objectId: `${no}:${today}`, ref: `${doc === "work" ? "WC" : "SC"}-${no}-${today}`, date: new Date(), issuer: issuer(e), facts,
      body: f => {
        f.fields([[{ label: L(lang, "employee"), value: person(e, lang), strong: true, w: 0.5 }, { label: L(lang, "no"), value: no, w: 0.25 }, { label: L(lang, "hired"), value: e.hire_date ?? "—", w: 0.25 }],
          [{ label: L(lang, "designation"), value: nm(e, lang, "title_") || "—", w: 0.5 }, { label: L(lang, "position"), value: e.position_id ?? "—", w: 0.25 }, { label: L(lang, "grade"), value: e.grade ?? "—", w: 0.25 }]]);
        const base = { ministry: nm(e, lang), hired: e.hire_date ?? "—", designation: nm(e, lang, "title_") || "—", grade: e.grade ?? "—", type: TYPE_NAME[e.employment_type ?? "TENURED"]?.[ix(lang)] ?? "" };
        if (doc === "work") f.note(`${L(lang, "certify")} ${person(e, lang)} ${L(lang, "work_body", base)}`, { size: 10 });
        else {
          f.note(`${L(lang, "certify")} ${person(e, lang)} ${pay ? L(lang, "salary_body", { ...base, basic: fmt(e.monthly_gross), period: pay.period, gross: fmt(pay.gross), ded: fmt(pay.gross - pay.net), net: fmt(pay.net) })
            : L(lang, "salary_body", { ...base, basic: fmt(e.monthly_gross), period: "—", gross: "—", ded: "—", net: "—" })}`, { size: 10 });
          if (!pay) f.note(L(lang, "no_pay_yet"), { size: 9 });
        }
        f.note(L(lang, "issued_request"), { size: 9 });
        f.signatures([{ title: L(lang, "hr_director") }]);
      } } };
  }
  if (doc === "notice" || doc === "attestation") {
    const no = q.get("employee") ?? "";
    const e = await employeeFacts(no);
    if (scope && e.ministry_id !== scope) throw forbidden();
    if (doc === "notice") {
      const r = (await retirementRows(db(), { months: 24, ministry: e.ministry_id })).find(x => x.employee_no === no);
      if (!r) throw conflict("hr.not_retiring_soon");
      const age = Number((await getRule("RETIREMENT", [], new Date().toISOString().slice(0, 10), db()))?.age ?? 60);
      return { title: L(lang, "notice"), other: L(other, "notice"), b: {
        objectId: `${no}:${r.retires_on}`, ref: `RN-${no}-${r.retires_on.slice(0, 4)}`, date: new Date(), issuer: issuer(e),
        facts: { employee: no, retiresOn: r.retires_on, age },
        body: f => {
          f.fields([[{ label: L(lang, "employee"), value: person(e, lang), strong: true, w: 0.5 }, { label: L(lang, "no"), value: no, w: 0.25 }, { label: L(lang, "retires"), value: r.retires_on, w: 0.25 }],
            [{ label: L(lang, "designation"), value: nm(e, lang, "title_") || "—", w: 0.5 }, { label: L(lang, "born"), value: e.birth_date ?? "—", w: 0.25 }, { label: L(lang, "hired"), value: e.hire_date ?? "—", w: 0.25 }]]);
          f.note(L(lang, "dear", { name: person(e, lang) }), { size: 10 });
          f.note(L(lang, "notice_body", { age, date: r.retires_on }), { size: 10 });
          f.signatures([{ title: L(lang, "hr_director") }]);
        } } };
    }
    const held = (await db().query(
      `SELECT o.position_id, o.start_date::text AS start_date, o.end_date::text AS end_date, p.title_en, p.title_ar, p.title_fr, p.grade
         FROM hr_position_occupancy o JOIN hr_positions p ON p.id = o.position_id WHERE o.employee_no = $1 ORDER BY o.start_date`, [no])).rows;
    const state = e.active ? L(lang, "in_service") : L(lang, "left_on", { date: e.exit_date, kind: KIND_TITLE[e.exit_kind]?.[ix(lang)] ?? e.exit_kind ?? "" });
    return { title: L(lang, "attestation"), other: L(other, "attestation"), b: {
      objectId: `${no}:${new Date().toISOString().slice(0, 10)}`, ref: `ATT-${no}`, date: new Date(), issuer: issuer(e),
      facts: { employee: no, hired: e.hire_date, active: e.active, positions: held.map((h: any) => `${h.position_id}:${h.start_date}:${h.end_date ?? ""}`) },
      body: f => {
        f.note(`${L(lang, "certify")} ${person(e, lang)} (${L(lang, "no")} ${no}) ${L(lang, "attestation_body", { ministry: nm(e, lang), hired: e.hire_date ?? "—", state })}`, { size: 10 });
        f.table([{ title: L(lang, "position"), w: 0.2 }, { title: L(lang, "designation"), w: 0.4 }, { title: L(lang, "grade"), w: 0.1 }, { title: L(lang, "from"), w: 0.15 }, { title: L(lang, "to"), w: 0.15 }],
          held.map((h: any) => [h.position_id, nm(h, lang, "title_"), h.grade ?? "—", h.start_date, h.end_date ?? "—"]));
        f.note(L(lang, "issued_request"), { size: 9 });
        f.signatures([{ title: L(lang, "hr_director") }]);
      } } };
  }
  if (doc === "hire") {
    const a = (await db().query(`SELECT a.*, a.effective_date::text AS ed, u.username AS decided_name, u.full_name_ar AS d_ar, u.full_name_en AS d_en FROM hr_actions a LEFT JOIN users u ON u.id = a.decided_by
                                  WHERE a.id = $1 AND a.kind = 'HIRE'`, [Number(q.get("id"))])).rows[0];
    if (!a) throw notFound();
    if (scope && a.ministry_id !== scope) throw forbidden();
    const h = a.payload.hire, type = h.employmentType ?? "TENURED", tenured = type === "TENURED";
    const forms: Record<string, string> = { order: tenured ? "integration_order" : "commitment_order", certificate: tenured ? "integration_certificate" : "employment_certificate", decree: "decree", attestation: "attestation" };
    const key = forms[q.get("form") ?? ""];
    if (!key) throw badRequest("hr.no_such_document");
    if (["certificate"].includes(q.get("form")!) && a.status !== "APPROVED") throw conflict("hr.case_not_approved");
    const min = (await db().query("SELECT name_en, name_ar, name_fr FROM orgs WHERE id = $1", [a.ministry_id])).rows[0];
    const pos = (await db().query("SELECT id, title_en, title_ar, title_fr FROM hr_positions WHERE id = $1", [h.positionId])).rows[0];
    const sentence = HIRE_TEXT[ix(lang)].replace(/\{(\w+)\}/g, (_: string, x: string) => String(({ name: lang === "ar" ? h.fullNameAr : h.fullNameEn, nid: h.nationalId, post: `${pos.id} – ${nm(pos, lang, "title_")}`,
      ministry: nm(min, lang), type: TYPE_NAME[type][ix(lang)], grade: h.grade, pay: Number(h.monthlyGross).toLocaleString("en-US"), date: a.ed,
      contract: h.contractEnd ? ` ${L(lang, "until").toLowerCase()} ${h.contractEnd}` : "", offer: h.offerRef ?? "—" } as any)[x] ?? ""));
    const title = HIRE_DOCS[key][ix(lang)], otherTitle = HIRE_DOCS[key][ix(other)];
    return { title, other: otherTitle, b: {
      objectId: `${a.id}:${key}`, ref: a.ref, date: a.decided_at ?? a.created_at, issuer: issuer(min), stamp: a.status === "APPROVED" ? undefined : L(lang, "draft"),
      facts: { action: a.ref, form: key, nationalId: h.nationalId, position: h.positionId, type, status: a.status, employee: a.employee_no },
      body: f => {
        f.fields([[{ label: L(lang, "case"), value: a.ref, w: 0.25 }, { label: L(lang, "employee"), value: lang === "ar" ? h.fullNameAr : h.fullNameEn, strong: true, w: 0.45 }, { label: L(lang, "effective"), value: a.ed, w: 0.3 }]]);
        if (key.endsWith("certificate") || key === "attestation") { f.note(`${L(lang, "certify")} ${sentence}`, { size: 10.5 }); f.note(L(lang, "issued_request"), { size: 9 }); }
        else {
          f.note(L(lang, "having_regard", { ref: a.ref, preparer: "HR" }), { size: 9.5 });
          f.note(L(lang, "decides"), { size: 10 });
          f.note(`${L(lang, "art", { n: 1 })} ${sentence}`, { size: 10.5 });
          f.note(`${L(lang, "art", { n: 2 })} ${L(lang, "art_pay")}`, { size: 10 });
          f.note(`${L(lang, "art", { n: 3 })} ${L(lang, "art_effect", { date: a.ed })}`, { size: 10 });
        }
        f.signatures([{ title: key === "decree" ? L(lang, "minister") : L(lang, "hr_director"), name: a.status === "APPROVED" ? (lang === "ar" ? a.d_ar : a.d_en) ?? a.decided_name : "",
          detail: a.status === "APPROVED" && a.signature ? L(lang, "signed_by", { who: a.decided_name }) : "" }]);
      } } };
  }
  if (doc === "successful") {
    const o = (await db().query(`SELECT o.*, r.ministry_id, o.closes_on::text AS closes FROM hr_job_offers o JOIN hr_recruitment_requests r ON r.id = o.request_id WHERE o.id = $1`, [Number(q.get("offer"))])).rows[0];
    if (!o) throw notFound();
    if (scope && o.ministry_id !== scope) throw forbidden();
    if (!["CLOSED", "COMPLETED"].includes(o.status)) throw conflict("hr.offer_not_closed");
    const ks = (await db().query("SELECT * FROM hr_candidates WHERE offer_id = $1 AND status IN ('SELECTED','RESERVE','HIRED') ORDER BY rank", [o.id])).rows;
    const min = (await db().query("SELECT name_en, name_ar, name_fr FROM orgs WHERE id = $1", [o.ministry_id])).rows[0];
    const t2: Tri = ["قائمة الناجحين في المسابقة", "List of successful candidates", "Liste des candidats admis"];
    const st: Record<string, Tri> = { SELECTED: ["ناجح", "selected", "admis"], RESERVE: ["احتياط", "reserve", "liste d’attente"], HIRED: ["عُيّن", "hired", "recruté"] };
    return { title: `${t2[ix(lang)]} – ${o.ref}`, other: `${t2[ix(other)]} – ${o.ref}`, b: {
      objectId: `offer:${o.id}`, ref: o.ref, date: new Date(), issuer: issuer(min),
      facts: { offer: o.ref, posts: o.posts, list: ks.map((k: any) => `${k.rank}:${k.national_id}:${k.total_score}`) },
      body: f => {
        f.fields([[{ label: L(lang, "case"), value: o.ref, w: 0.3 }, { label: L(lang, "designation"), value: o.title, w: 0.5 }, { label: L(lang, "position"), value: String(o.posts), w: 0.2 }]]);
        f.table([{ title: "#", w: 0.07 }, { title: L(lang, "employee"), w: 0.43 }, { title: "ID", w: 0.2 }, { title: L(lang, "total"), w: 0.12, align: "end" }, { title: L(lang, "status"), w: 0.18 }],
          ks.map((k: any) => [String(k.rank), lang === "ar" ? k.full_name_ar : k.full_name_en, k.national_id, String(k.total_score), st[k.status][ix(lang)]]));
        f.signatures([{ title: L(lang, "hr_director") }, { title: L(lang, "minister") }]);
      } } };
  }
  if (doc === "case") {
    const k = await getCase(u, Number(q.get("id")));
    const form = q.get("form") as "certificate" | "order" | "decree";
    if (!CASE_DOCS[k.kind]?.includes(form)) throw badRequest("hr.no_such_document");
    if (form === "certificate" && k.status !== "APPROVED") throw conflict("hr.case_not_approved");
    const e = await employeeFacts(k.employee_no);
    const link = k.linked_case_id ? (await db().query("SELECT ref, details FROM hr_cases WHERE id = $1", [k.linked_case_id])).rows[0] : null;
    const pos = k.details?.positionId ? (await db().query("SELECT id, title_en, title_ar, title_fr FROM hr_positions WHERE id = $1", [k.details.positionId])).rows[0] : null;
    const sep = lang === "ar" ? "، " : ", ";
    const who = `${person(e, lang)} (${L(lang, "no")} ${e.employee_no}${nm(e, lang, "title_") ? `${sep}${nm(e, lang, "title_")}` : ""})`;
    const until = k.end_date ? ` ${L(lang, "until").toLowerCase()} ${k.end_date}` : "";
    const post = pos ? ` – ${pos.id} ${nm(pos, lang, "title_")}` : "";
    const changes = [k.details?.changes ? Object.entries(k.details.changes).map(([f2, v]) => `${f2} → ${v}`).join(sep) : "", k.details?.effectiveDate ? `${L(lang, "effective")} → ${k.details.effectiveDate}` : ""].filter(Boolean).join("; ");
    const sentence = P[k.kind][ix(lang)].replace(/\{(\w+)\}/g, (_: string, x: string) => String(({ who, date: k.effective_date, until, host: k.details?.hostBody ?? link?.details?.hostBody ?? "", post: pos ? (k.kind === "ASSIGNMENT" ? `${pos.id} – ${nm(pos, lang, "title_")}` : post) : "",
      linked: link?.ref ?? "", changes } as any)[x] ?? ""));
    const title = `${L(lang, form)} – ${KIND_TITLE[k.kind][ix(lang)]}`, otherTitle = `${L(other, form)} – ${KIND_TITLE[k.kind][ix(other)]}`;
    const approver = k.decided_by && k.status === "APPROVED" ? (await db().query("SELECT full_name_ar, full_name_en, username FROM users WHERE username = $1", [k.decided_by])).rows[0] : null;
    return { title, other: otherTitle, b: {
      objectId: `${k.id}:${form}`, ref: k.ref, date: k.decided_at ?? k.created_at, issuer: issuer(e), stamp: k.status === "APPROVED" ? undefined : L(lang, "draft"),
      facts: { case: k.ref, kind: k.kind, form, employee: k.employee_no, effective: k.effective_date, end: k.end_date, status: k.status, signed: k.signed },
      body: f => {
        f.fields([[{ label: L(lang, "case"), value: k.ref, w: 0.25 }, { label: L(lang, "employee"), value: person(e, lang), strong: true, w: 0.45 }, { label: L(lang, "effective"), value: k.effective_date, w: 0.3 }]]);
        if (form === "certificate") {
          f.note(`${L(lang, "certify")} ${sentence}`, { size: 10.5 });
          f.note(L(lang, "issued_request"), { size: 9 });
        } else {
          f.note(L(lang, "having_regard", { ref: k.ref, preparer: k.created_by }), { size: 9.5 });
          f.note(L(lang, "decides"), { size: 10 });
          f.note(`${L(lang, "art", { n: 1 })} ${sentence}`, { size: 10.5 });
          f.note(`${L(lang, "art", { n: 2 })} ${L(lang, "art_pay")}`, { size: 10 });
          f.note(`${L(lang, "art", { n: 3 })} ${L(lang, "art_effect", { date: k.effective_date })}`, { size: 10 });
        }
        if (k.rights && Number(k.rights.total) > 0) {
          f.section(L(lang, "rights"));
          f.table([{ title: "", w: 0.6 }, { title: "", w: 0.4, align: "end" }], [[L(lang, "years"), String(k.rights.yearsOfService)], [L(lang, "premium"), String(k.rights.premium)], [L(lang, "leave"), String(k.rights.leaveIndemnity)]],
            { total: [L(lang, "total"), String(k.rights.total)] });
        }
        f.signatures([{ title: form === "decree" ? L(lang, "minister") : L(lang, "hr_director"), name: approver ? (lang === "ar" ? approver.full_name_ar : approver.full_name_en) ?? approver.username : "",
          detail: approver && k.signed ? L(lang, "signed_by", { who: approver.username }) : "" }]);
      } } };
  }
  throw notFound();
}

export async function printHrDoc(u: AuthUser, doc: string, q: URLSearchParams, langIn: string, base: string, portal = false) {
  // the portal prints an official's own documents once HR has issued them (checked by the caller)
  if (!portal && !["HR_OFFICER", "MINISTRY_APPROVER", "ADMIN", "AUDITOR"].includes(u.role)) throw forbidden();
  if (!(DOCS as readonly string[]).includes(doc)) throw notFound();
  const lang: Lang = (["ar", "en", "fr"] as const).find(l => l === langIn) ?? "ar";
  const { b, title, other } = await build(u, doc, q, lang);
  const form = doc === "case" || doc === "hire" ? `hr-${doc}-${q.get("form")}` : `hr-${doc}`;
  return renderAndLog(u, form, b, lang, base, title, other);
}
