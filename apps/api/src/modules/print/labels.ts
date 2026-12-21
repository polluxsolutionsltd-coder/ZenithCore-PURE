/** Wording of the printed forms, in Arabic (the official language), English and French. */
export type Lang = "ar" | "en" | "fr";

const L = {
  // shared
  no: ["الرقم", "No.", "N°"],
  date: ["التاريخ", "Date", "Date"],
  original: ["الأصل", "ORIGINAL", "ORIGINAL"],
  copy: ["نسخة رقم {n}", "COPY {n}", "COPIE N° {n}"],
  printed: ["طُبع بواسطة {user} في {at}", "Printed by {user} on {at}", "Imprimé par {user} le {at}"],
  verify_line: ["للتحقق من صحة هذا النموذج: امسح الرمز أو أدخل الرمز {code} في بوابة التحقق", "To verify this form, scan the code or enter {code} on the verification portal", "Pour vérifier ce formulaire, scannez le code ou saisissez {code} sur le portail de vérification"],
  fingerprint: ["بصمة البيانات: {fp}", "Data fingerprint: {fp}", "Empreinte des données : {fp}"],
  page: ["صفحة {n} من {of}", "Page {n} of {of}", "Page {n} sur {of}"],
  watermark: ["نموذج تجريبي – بيانات غير حقيقية", "SAMPLE – demonstration data", "SPÉCIMEN – données de démonstration"],
  cancelled: ["ملغى", "CANCELLED", "ANNULÉ"],
  country: ["الجمهورية العربية السورية", "Syrian Arab Republic", "République arabe syrienne"],
  mof: ["وزارة المالية", "Ministry of Finance", "Ministère des Finances"],
  amount: ["المبلغ", "Amount", "Montant"],
  in_words: ["المبلغ كتابةً", "Amount in words", "Montant en lettres"],
  status: ["الحالة", "Status", "Statut"],
  ministry: ["الوزارة", "Ministry", "Ministère"],
  unit: ["وحدة الإنفاق", "Spending unit", "Unité de dépense"],
  line: ["البند", "Budget line", "Ligne budgétaire"],
  economic: ["التصنيف الاقتصادي / البرنامج", "Economic code / programme", "Code économique / programme"],
  rto: ["مكتب الخزينة", "Regional treasury office", "Trésorerie régionale"],
  supplier: ["المورّد / المستفيد", "Supplier / beneficiary", "Fournisseur / bénéficiaire"],
  iban: ["رقم الحساب الدولي (IBAN)", "IBAN", "IBAN"],
  description: ["البيان", "Description", "Objet"],
  approvals: ["مسار الموافقات الإلكترونية", "Electronic approvals", "Approbations électroniques"],
  step: ["المرحلة", "Step", "Étape"],
  decision: ["القرار", "Decision", "Décision"],
  by: ["بواسطة", "By", "Par"],
  at: ["التاريخ والوقت", "Date and time", "Date et heure"],
  esig: ["التوقيع الإلكتروني", "E-signature", "Signature électronique"],
  signed_key: ["موقّع – مفتاح {k}", "Signed – key {k}", "Signé – clé {k}"],
  not_signed: ["غير موقّع", "Not signed", "Non signé"],
  budget_check: ["موقف الاعتماد عند الطباعة", "Budget position when printed", "Situation budgétaire à l’impression"],
  allotment: ["الاعتماد", "Allotment", "Dotation"],
  released: ["المُطلق", "Released", "Débloqué"],
  reserved: ["المحجوز", "Reserved", "Réservé"],
  available: ["المتاح", "Available", "Disponible"],
  payment: ["الدفع", "Payment", "Paiement"],
  po_ref: ["رقم أمر الدفع", "Payment order", "Ordre de paiement"],
  e2e: ["المعرّف المرجعي لدى المصرف المركزي", "Central Bank reference (end-to-end ID)", "Référence Banque centrale (ID de bout en bout)"],
  settled_at: ["تاريخ التسوية", "Settled on", "Réglé le"],
  e_note: ["اعتُمد هذا الطلب إلكترونياً في نظام ZenithCore. كل موافقة موقّعة بمفتاح صاحبها ويمكن التحقق منها في النظام؛ ولا يلزم توقيع خطي إلا حيث تشترطه الأنظمة.", "This request was approved electronically in ZenithCore. Each approval is signed with its approver's key and can be verified in the system; a handwritten signature is needed only where regulations require it.", "Cette demande a été approuvée électroniquement dans ZenithCore. Chaque approbation est signée avec la clé de son auteur et vérifiable dans le système ; une signature manuscrite n’est requise que si la réglementation l’exige."],
  received_by: ["استلمه (المحاسب)", "Received by (accountant)", "Reçu par (comptable)"],
  stamp: ["الخاتم", "Stamp", "Cachet"],
  // payment request
  pr_title: ["طلب صرف", "Payment request", "Demande de paiement"],
  pr_parties: ["الجهة والبند", "Unit and budget line", "Unité et ligne budgétaire"],
  pr_beneficiary: ["المستفيد", "Beneficiary", "Bénéficiaire"],
  // payment order
  po_title: ["أمر دفع إلى مصرف سورية المركزي", "Payment order to the Central Bank of Syria", "Ordre de paiement à la Banque centrale de Syrie"],
  po_debit: ["الحساب المدين (حساب الخزينة الموحد)", "Debit account (Treasury Single Account)", "Compte débité (compte unique du Trésor)"],
  po_request: ["طلب الصرف المرتبط", "Related payment request", "Demande de paiement liée"],
  po_cbs_status: ["حالة التسوية لدى المصرف المركزي", "Central Bank settlement status", "Statut du règlement à la Banque centrale"],
  po_sent: ["تاريخ الإرسال", "Sent on", "Envoyé le"],
  po_authorised: ["أمر بالدفع", "Payment authorised by", "Paiement autorisé par"],
  po_instruction: ["يرجى قيد المبلغ المذكور أعلاه على حساب الخزينة الموحد وتحويله إلى حساب المستفيد المبيّن.", "Please debit the Treasury Single Account with the amount above and credit the beneficiary's account shown.", "Veuillez débiter le compte unique du Trésor du montant ci-dessus et créditer le compte du bénéficiaire indiqué."],
  fx: ["سعر الصرف", "Exchange rate", "Taux de change"],
  // commitment
  cm_title: ["شهادة حجز اعتماد (ارتباط)", "Commitment certificate", "Certificat d’engagement"],
  cm_visa: ["تأشيرة المراقب المالي", "Financial controller's visa", "Visa du contrôleur financier"],
  cm_visa_by: ["أشّر عليه", "Visa granted by", "Visa accordé par"],
  cm_drawn: ["المصروف منه", "Drawn", "Consommé"],
  cm_paid: ["المدفوع", "Paid", "Payé"],
  cm_remaining: ["الرصيد المتبقي", "Remaining", "Reste"],
  cm_procurement: ["عملية الشراء", "Procurement", "Marché"],
  cm_sig_ok: ["التوقيع الإلكتروني صحيح ومطابق للمبلغ", "Electronic signature valid and matches the amount", "Signature électronique valide et conforme au montant"],
  cm_sig_bad: ["التوقيع الإلكتروني لا يطابق السجل", "Electronic signature does not match the record", "La signature électronique ne correspond pas à l’enregistrement"],
  cm_statement: ["يشهد بأن المبلغ المذكور محجوز على البند المبيّن لصالح المورّد المذكور، ولا يجوز صرفه لغير هذا الغرض.", "This certifies that the amount above is reserved on the budget line shown for the supplier named, and may not be spent for any other purpose.", "Il est certifié que le montant ci-dessus est réservé sur la ligne indiquée au profit du fournisseur désigné et ne peut être employé à d’autres fins."],
  // warrant
  wr_title: ["إذن إطلاق اعتمادات", "Allotment release warrant", "Ordre de déblocage de crédits"],
  wr_quarter: ["الربع", "Quarter", "Trimestre"],
  wr_year: ["السنة المالية", "Fiscal year", "Exercice"],
  wr_note: ["الغرض", "Purpose", "Objet"],
  wr_lines: ["البنود المُطلقة", "Lines released", "Lignes débloquées"],
  wr_total: ["المجموع", "Total", "Total"],
  wr_prepared: ["أعدّه (مديرية الموازنة)", "Prepared by (Budget Directorate)", "Préparé par (Direction du budget)"],
  wr_approved: ["وافق عليه (الخزينة)", "Approved by (Treasury)", "Approuvé par (Trésor)"],
  line_code: ["رمز البند", "Line", "Ligne"],
  line_name: ["اسم البند", "Line name", "Intitulé"],
  // purchase order
  pp_title: ["أمر شراء", "Purchase order", "Bon de commande"],
  pp_subject: ["موضوع الشراء", "Subject", "Objet de l’achat"],
  pp_method: ["طريقة الشراء", "Procurement method", "Mode de passation"],
  pp_winner: ["المورّد المرسى عليه", "Awarded supplier", "Fournisseur attributaire"],
  pp_bids: ["العروض المقدّمة", "Bids received", "Offres reçues"],
  pp_bid_amount: ["قيمة العرض", "Bid amount", "Montant de l’offre"],
  pp_compliant: ["مطابق", "Compliant", "Conforme"],
  pp_yes: ["نعم", "Yes", "Oui"],
  pp_no: ["لا", "No", "Non"],
  pp_awarded_mark: ["مُرسى", "Awarded", "Attribué"],
  pp_proposed_by: ["اقترحه (موظف المشتريات)", "Proposed by (procurement officer)", "Proposé par (agent des achats)"],
  pp_decided_by: ["وافق عليه (الوزارة)", "Approved by (ministry)", "Approuvé par (ministère)"],
  pp_commitment: ["الارتباط المالي", "Commitment", "Engagement"],
  pp_terms: ["يُورَّد وفق العرض المرسى عليه. لا يُصرف أي مبلغ إلا بعد استلام المواد أو الخدمات وتأشيرة المراقب المالي على الارتباط.", "Deliver as per the awarded bid. No payment will be made before the goods or services are received and the financial controller has granted the visa on the commitment.", "Livrer conformément à l’offre retenue. Aucun paiement avant réception des biens ou services et visa du contrôleur financier sur l’engagement."],
  // payslip
  ps_title: ["قسيمة راتب", "Payslip", "Bulletin de paie"],
  ps_period: ["الشهر", "Period", "Période"],
  ps_employee: ["الموظف", "Employee", "Agent"],
  ps_employee_no: ["الرقم الوظيفي", "Employee number", "Matricule"],
  ps_gross: ["الراتب الإجمالي", "Gross pay", "Salaire brut"],
  ps_basic: ["الراتب الأساسي", "Basic salary", "Traitement de base"],
  ps_tax: ["ضريبة الرواتب والأجور", "Income tax", "Impôt sur le revenu"],
  ps_net: ["صافي الراتب", "Net pay", "Salaire net"],
  ps_included: ["مشمول في المسير", "Included in the payroll", "Inclus dans la paie"],
  ps_excluded: ["مستبعد: {why}", "Excluded: {why}", "Exclu : {why}"],
  ps_run: ["مسير الرواتب", "Payroll run", "État de paie"],
  // receipt
  rc_title: ["إيصال قبض", "Revenue receipt", "Quittance de recette"],
  rc_payer: ["المكلف / الدافع", "Payer", "Payeur"],
  rc_code: ["نوع الإيراد", "Revenue type", "Nature de la recette"],
  rc_method: ["طريقة الدفع", "Payment method", "Mode de paiement"],
  rc_office: ["مكتب الخزينة", "Treasury office", "Trésorerie"],
  rc_account: ["حساب التحصيل", "Collection account", "Compte d’encaissement"],
  rc_cashier: ["أمين الصندوق", "Cashier", "Caissier"],
  rc_share: ["التوزيع: الخزينة المركزية {c} / المحافظة {g}", "Shared: central treasury {c} / governorate {g}", "Répartition : Trésor central {c} / gouvernorat {g}"],
} satisfies Record<string, [string, string, string]>;

export type LabelKey = keyof typeof L;
const IDX: Record<Lang, number> = { ar: 0, en: 1, fr: 2 };

export function label(lang: Lang, key: LabelKey, params: Record<string, string | number> = {}): string {
  return L[key][IDX[lang]].replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));
}

// statuses and codes already used on screen, in the three languages
export const STATUS: Record<string, [string, string, string]> = {
  DRAFT: ["مسودة", "Draft", "Brouillon"], SUBMITTED: ["مقدَّم", "Submitted", "Soumis"], AWAITING_VISA: ["بانتظار التأشيرة", "Awaiting visa", "En attente du visa"],
  AWAITING_RTO: ["لدى مكتب الخزينة", "At the treasury office", "À la trésorerie régionale"], AWAITING_HQ: ["لدى الخزينة المركزية", "At Treasury HQ", "Au Trésor central"],
  AUTHORISED: ["مأذون بصرفه", "Authorised", "Autorisé"], REJECTED: ["مرفوض", "Rejected", "Rejeté"],
  SETTLED: ["مسدَّد", "Settled", "Réglé"], SENT: ["مرسَل", "Sent", "Envoyé"], ISSUED: ["صادر", "Issued", "Émis"], RETURNED: ["مُعاد", "Returned", "Retourné"], FAILED: ["فشل", "Failed", "Échec"],
  PENDING_VISA: ["بانتظار التأشيرة", "Awaiting visa", "En attente du visa"], ACTIVE: ["ساري", "Active", "Actif"], CLOSED: ["مُغلق", "Closed", "Clos"], CANCELLED: ["ملغى", "Cancelled", "Annulé"],
  APPROVED: ["موافق عليه", "Approved", "Approuvé"], AWARDED: ["مُرسى", "Awarded", "Attribué"], OPEN: ["مفتوح", "Open", "Ouvert"], AWARD_PROPOSED: ["إرساء مقترح", "Award proposed", "Attribution proposée"],
  CALCULATED: ["محسوب", "Calculated", "Calculé"], PAID: ["مدفوع", "Paid", "Payé"],
};
export const STEP: Record<string, [string, string, string]> = {
  SPENDING_UNIT: ["وحدة الإنفاق", "Spending unit", "Unité de dépense"], MINISTRY: ["الوزارة", "Ministry", "Ministère"], VISA: ["المراقب المالي", "Financial controller", "Contrôleur financier"],
  RTO: ["مكتب الخزينة", "Treasury office", "Trésorerie régionale"], HQ: ["الخزينة المركزية", "Treasury HQ", "Trésor central"],
};
export const DECISION: Record<string, [string, string, string]> = {
  SUBMITTED: ["تقديم", "Submitted", "Soumis"], APPROVED: ["موافقة", "Approved", "Approuvé"], VISA_GRANTED: ["تأشيرة", "Visa granted", "Visa accordé"], AUTHORISED: ["إذن بالصرف", "Authorised", "Autorisé"],
  REJECTED: ["رفض", "Rejected", "Rejeté"], RETURNED: ["إعادة", "Returned", "Renvoyé"], AMENDED: ["تعديل", "Amended", "Modifié"],
};
export const METHOD: Record<string, [string, string, string]> = {
  DIRECT: ["شراء مباشر", "Direct purchase", "Achat direct"], RFQ: ["طلب عروض أسعار", "Request for quotations", "Demande de cotations"], OPEN_TENDER: ["مناقصة عامة", "Open tender", "Appel d’offres ouvert"],
  CASH: ["نقداً", "Cash", "Espèces"], BANK_TRANSFER: ["تحويل مصرفي", "Bank transfer", "Virement"], CHEQUE: ["شيك", "Cheque", "Chèque"],
};
export const EXCLUSION: Record<string, [string, string, string]> = {
  NOT_ACTIVE_IN_REGISTRY: ["غير فعّال في سجل وزارة التنمية الإدارية", "not active in the MoAD registry", "non actif au registre du MDA"],
  NOT_IN_REGISTRY: ["غير موجود في السجل", "not in the registry", "absent du registre"],
  ON_UNPAID_LEAVE: ["إجازة بلا راتب", "unpaid leave", "congé sans solde"],
  NO_BIOMETRIC: ["لم يُسجَّل حيوياً", "biometrics not enrolled", "biométrie non enregistrée"],
  DIFFERENT_MINISTRY: ["مسجَّل في وزارة أخرى", "registered with another ministry", "rattaché à un autre ministère"],
  INSUFFICIENT_FUNDS: ["الاعتماد غير كافٍ", "not enough funds on the budget line", "crédits insuffisants sur la ligne"],
  NO_BUDGET_LINE: ["لا يوجد بند في الموازنة", "no budget line for this year", "pas de ligne budgétaire pour l’année"],
  NET_BELOW_ZERO: ["الحسميات تتجاوز الاستحقاقات", "deductions exceed pay", "retenues supérieures à la paie"],
  NO_PAY_ACCOUNT: ["لا يوجد حساب للدفع", "no account to pay into", "pas de compte de paiement"],
  DUPLICATE_SUSPECTED: ["تكرار محتمل قيد التحقيق", "possible duplicate under investigation", "doublon possible en examen"],
  DUPLICATE_CONFIRMED: ["سجل مكرر مؤكد", "confirmed duplicate record", "doublon confirmé"],
  PROOF_OF_LIFE_DUE: ["إثبات الحياة متأخر", "proof of life overdue", "preuve de vie en retard"],
  CONTRACT_ENDED: ["انتهى العقد", "contract ended", "contrat terminé"],
  NOT_EMPLOYED_IN_PERIOD: ["غير معيّن في هذا الشهر", "not employed in this month", "pas en poste ce mois"],
  INVALID_ORGANISATION: ["رمز الجهة غير صالح", "invalid organisation code", "code d’organisation non valide"],
  INVALID_DISBURSEMENT_CENTRE: ["مركز الصرف غير صالح", "invalid disbursement centre", "centre de paiement non valide"],
};
export const pick = (m: Record<string, [string, string, string]>, k: string, lang: Lang) => m[k]?.[IDX[lang]] ?? k;
