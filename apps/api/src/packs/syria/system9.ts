/**
 * Stage 9 seed (GS 1.5.x, 1.6.1): configuration the Ministry starts from and changes on its own screens –
 * the interface catalogue (RFP Section 2.17), notification templates, service-desk groups, routing and
 * service levels, and the first knowledge-base articles; in a demonstration, sample addresses for the
 * demonstration accounts and the e-GP partner's key for the reference-data API.
 */
import { sha256 } from "../../lib/security.js";
type Q = { query: (sql: string, vals?: any[]) => Promise<{ rows: any[] }> };

/** Demo key for the e-GP system's reference-data access. Override with REFERENCE_API_KEY; never use the default outside a demo. */
export const DEMO_REFERENCE_KEY = process.env.REFERENCE_API_KEY ?? "zc-demo-egp-8d2f61c0b7a4e935";

const INTERFACES: [string, string, string, string, string, "IN" | "OUT" | "BOTH", string, string, string[], string, string][] = [
  // code, en, ar, fr, counterpart, direction, protocol, standard, endpoints, status, notes
  ["CBS-PAY", "Payments and statements with the Central Bank", "المدفوعات وكشوف الحساب مع مصرف سورية المركزي", "Paiements et relevés avec la Banque centrale", "Central Bank of Syria", "BOTH", "HTTPS (XML)", "ISO 20022 pacs.008/002/004, camt.053", ["/iso20022/pacs.008", "/api/payment-orders"], "SANDBOX_TESTED", "Tested end to end against the CBS sandbox; the live link needs the Central Bank's endpoint and certificates."],
  ["MOAD-HR", "Personnel registry (MoAD)", "سجل العاملين (وزارة التنمية الإدارية)", "Registre du personnel (MoAD)", "Ministry of Administrative Development", "IN", "REST/JSON", "OpenAPI 3.1", ["/api/v1/moad/personnel"], "SANDBOX_TESTED", "Inbound file and API, with idempotency and the message log."],
  ["IDP-SSO", "Government single sign-on", "الدخول الموحد الحكومي", "Authentification unique de l'État", "Government identity provider", "IN", "OpenID Connect", "OIDC Core 1.0, PKCE (RFC 7636)", ["/api/auth/sso/start", "/api/auth/sso/callback"], "SANDBOX_TESTED", "Tested against the identity-provider sandbox."],
  ["MSG-GW", "E-mail and SMS gateways", "بوابات البريد الإلكتروني والرسائل القصيرة", "Passerelles courriel et SMS", "Government messaging gateways", "OUT", "HTTPS/JSON", "", ["EMAIL_GATEWAY_URL", "SMS_GATEWAY_URL"], "SANDBOX_TESTED", "Sandbox in the demonstration; the gateways' addresses are set at installation."],
  ["EDM-STORE", "Document content server", "خادم محتوى الوثائق", "Serveur de contenu documentaire", "Content server / document management system", "BOTH", "HTTPS", "Content addressed by SHA-256", ["/store/objects"], "SANDBOX_TESTED", "Sandbox content server; an enterprise content server takes its place behind the same calls."],
  ["TRANSPARENCY", "Budget Transparency Portal feed", "تغذية بوابة شفافية الموازنة", "Flux du portail de transparence budgétaire", "Syria Budget Transparency Portal", "OUT", "REST/JSON", "OpenAPI 3.1", ["/api/v1/transparency/budget-execution", "/api/public/open-data"], "READY", "Working; waiting for the portal to connect."],
  ["EGP-REF", "Reference data for e-GP", "البيانات المرجعية لنظام الشراء الإلكتروني", "Données de référence pour l'e-GP", "e-Government Procurement system", "BOTH", "REST/JSON + webhooks", "OpenAPI 3.1, HMAC-SHA256 signed webhooks", ["/api/v1/reference", "/api/integration/webhooks"], "READY", "Reference data and change notifications working; e-GP's own system to connect."],
  ["DMFAS", "External debt (DMFAS)", "الدين الخارجي (DMFAS)", "Dette extérieure (DMFAS)", "Debt management system", "BOTH", "REST/JSON", "OpenAPI 3.1", ["/api/v1/debt/instruments", "/api/v1/debt/transactions"], "READY", "Working with a partner key; waiting for the debt office's system."],
  ["PAYSYS", "Revenue payment orders from banks", "أوامر دفع الإيرادات من المصارف", "Ordres de paiement des recettes des banques", "Central Bank payment system", "IN", "REST/JSON", "OpenAPI 3.1", ["/api/v1/revenue/payment-orders"], "READY", "Working with a partner key."],
  ["ABIS", "Biometric identification results", "نتائج التعرف الحيوي", "Résultats d'identification biométrique", "Biometric identification system (ABIS)", "IN", "REST/JSON", "OpenAPI 3.1", ["/api/v1/biometrics/enrolments", "/api/v1/biometrics/verifications", "/api/v1/attendance/clockings"], "READY", "First version; waiting for the ABIS supplier."],
  ["ITAS", "Tax administration (ITAS)", "الإدارة الضريبية (ITAS)", "Administration fiscale (ITAS)", "General Commission for Taxes", "IN", "REST/JSON or files", "To agree with the counterpart", [], "AWAITING_COUNTERPART", "Revenue receipts and assessments; specification with the tax administration in the inception phase."],
  ["ASYCUDA", "Customs revenue (ASYCUDA)", "الإيرادات الجمركية (ASYCUDA)", "Recettes douanières (ASYCUDA)", "Directorate of Customs", "IN", "Files / web service", "ASYCUDA World export", [], "AWAITING_COUNTERPART", "Daily customs collections; to agree with Customs."],
  ["AMIS", "Aid management (AMIS)", "إدارة المساعدات (AMIS)", "Gestion de l'aide (AMIS)", "Planning and International Cooperation", "OUT", "REST/JSON", "IATI 2.03", ["/api/public/iati.xml"], "AWAITING_COUNTERPART", "IATI file published; AMIS to read it."],
  ["CIVIL-REG", "Civil registry", "السجل المدني", "État civil", "Civil Affairs Directorate", "IN", "To agree", "", [], "AWAITING_COUNTERPART", "Deaths and identity checks for payroll and pensions; to agree with Civil Affairs."],
  ["COFC-AUDIT", "Audit access (COFC)", "وصول الرقابة (الجهاز المركزي للرقابة المالية)", "Accès de l'audit (COFC)", "Central Organisation for Financial Control", "OUT", "Read-only accounts, exports", "CSV/XLSX/PDF, hash-chained trail", ["/api/audit/verify", "/api/security/trail"], "LIVE", "Auditor accounts in the system itself."],
];

const T = (en: string, ar: string, fr: string) => ({ en, ar, fr });
const TEMPLATES: { event: string; channel: "EMAIL" | "SMS"; subject?: Record<string, string>; body: Record<string, string>; form?: string }[] = [
  ...["ministry", "visa", "rto", "hq"].map(step => ({ event: `doc.awaiting_${step}`, channel: "EMAIL" as const, form: "payment-request",
    subject: T("Payment request {ref} is waiting for your decision", "طلب الدفع {ref} بانتظار قرارك", "La demande de paiement {ref} attend votre décision"),
    body: T("Dear {name},\n\nPayment request {ref} for {amount} SYP is waiting for your decision in SIFMIS. The printed request is attached; open it in the system: {link}\n\nThis message was sent by SIFMIS. Do not reply.",
      "السيد/السيدة {name}،\n\nطلب الدفع {ref} بمبلغ {amount} ل.س بانتظار قرارك في النظام. الطلب المطبوع مرفق، ويمكن فتحه في النظام: {link}\n\nأُرسلت هذه الرسالة آلياً من النظام. لا ترد عليها.",
      "Madame, Monsieur {name},\n\nLa demande de paiement {ref} de {amount} SYP attend votre décision dans SIFMIS. La demande imprimée est jointe ; ouvrez-la dans le système : {link}\n\nMessage envoyé par SIFMIS. Ne pas répondre.") })),
  ...["ministry", "visa", "rto", "hq"].map(step => ({ event: `doc.awaiting_${step}`, channel: "SMS" as const,
    body: T("SIFMIS: request {ref} ({amount} SYP) awaits your decision.", "النظام: الطلب {ref} ({amount} ل.س) بانتظار قرارك.", "SIFMIS : la demande {ref} ({amount} SYP) attend votre décision.") })),
  { event: "doc.authorised", channel: "EMAIL", subject: T("Payment request {ref} authorised", "تمت الموافقة على طلب الدفع {ref}", "Demande de paiement {ref} autorisée"),
    body: T("Dear {name},\n\nPayment request {ref} has been authorised; payment order {po} has been issued. {link}", "السيد/السيدة {name}،\n\nتمت الموافقة على طلب الدفع {ref} وصدر أمر الدفع {po}. {link}", "Madame, Monsieur {name},\n\nLa demande {ref} est autorisée ; l'ordre de paiement {po} est émis. {link}") },
  { event: "doc.rejected", channel: "EMAIL", subject: T("Payment request {ref} returned", "أعيد طلب الدفع {ref}", "Demande de paiement {ref} renvoyée"),
    body: T("Dear {name},\n\nPayment request {ref} was returned. Reason: {reason}. {link}", "السيد/السيدة {name}،\n\nأعيد طلب الدفع {ref}. السبب: {reason}. {link}", "Madame, Monsieur {name},\n\nLa demande {ref} a été renvoyée. Motif : {reason}. {link}") },
  { event: "doc.rejected", channel: "SMS", body: T("SIFMIS: request {ref} was returned: {reason}", "النظام: أعيد الطلب {ref}: {reason}", "SIFMIS : la demande {ref} a été renvoyée : {reason}") },
  { event: "sd.resolved", channel: "EMAIL", subject: T("Your ticket {ref} is resolved", "تم حل طلبك {ref}", "Votre ticket {ref} est résolu"),
    body: T("Dear {name},\n\nYour service-desk ticket {ref} has been resolved. Please confirm or reopen it in SIFMIS.", "السيد/السيدة {name}،\n\nتم حل طلبك {ref} لدى مكتب الخدمة. يرجى التأكيد أو إعادة الفتح في النظام.", "Madame, Monsieur {name},\n\nVotre ticket {ref} est résolu. Merci de le confirmer ou de le rouvrir dans SIFMIS.") },
  { event: "pki.expiring", channel: "EMAIL", subject: T("Certificate expiring in {days} days", "شهادة تنتهي صلاحيتها خلال {days} يوماً", "Certificat expirant dans {days} jours"),
    body: T("The {kind} certificate {subject} expires in {days} days. Renew it and register the new certificate in SIFMIS.", "تنتهي صلاحية شهادة {kind} ‏{subject} خلال {days} يوماً. جدّدها وسجّل الشهادة الجديدة في النظام.", "Le certificat {kind} {subject} expire dans {days} jours. Renouvelez-le et enregistrez le nouveau certificat dans SIFMIS.") },
];

const GROUPS: [string, string, string, string, string[], string][] = [
  ["SD-L1", "Service desk – first line", "مكتب الخدمة – المستوى الأول", "Centre de services – niveau 1", ["helpdesk.mof"], "admin"],
  ["SD-FIN", "Financial applications support", "دعم التطبيقات المالية", "Support des applications financières", ["helpdesk.mof", "admin"], "admin"],
  ["SD-HR", "HR, payroll and pensions support", "دعم الموارد البشرية والرواتب والمعاشات", "Support RH, paie et pensions", ["helpdesk.mof", "admin"], "admin"],
  ["SD-INFRA", "Infrastructure and network", "البنية التحتية والشبكة", "Infrastructure et réseau", ["admin"], "admin"],
  ["SD-SEC", "Security and access", "الأمن والصلاحيات", "Sécurité et accès", ["admin"], "admin"],
];
const SD_RULE = {
  targets: { P1: { respondMinutes: 15, resolveHours: 4 }, P2: { respondMinutes: 30, resolveHours: 8 }, P3: { respondMinutes: 240, resolveHours: 24 }, P4: { respondMinutes: 480, resolveHours: 72 } },
  routes: [
    ...["documents", "commitments", "budget", "releases", "payment-orders", "ledger", "accounting", "cash", "fiscal", "revenue", "procurement", "contracts", "invoices", "assets", "debt"].map(m => ({ module: m, group: "SD-FIN" })),
    ...["hr", "payroll", "pensions", "portal", "biometrics"].map(m => ({ module: m, group: "SD-HR" })),
    ...["auth", "security", "users"].map(m => ({ module: m, group: "SD-SEC" })),
    ...["network", "printing", "workstation"].map(m => ({ module: m, group: "SD-INFRA" })),
  ],
  defaultGroup: "SD-L1", remindAtShare: 0.75,
};
const KB: [string, string[], string, string, string, string, string, string][] = [
  ["auth", ["password", "locked", "sign-in"], "I cannot sign in: my account is locked", "لا أستطيع الدخول: حسابي مقفل", "Je ne peux pas me connecter : mon compte est verrouillé",
    "After several wrong passwords the account locks for a few minutes. Wait, then sign in again. If you forgot the password, ask your security administrator for a temporary password; you will choose a new one at the next sign-in.",
    "بعد عدة محاولات بكلمة مرور خاطئة يُقفل الحساب لبضع دقائق. انتظر ثم حاول مجدداً. إذا نسيت كلمة المرور فاطلب من مسؤول الأمن كلمة مرور مؤقتة، وستختار كلمة جديدة عند الدخول التالي.",
    "Après plusieurs mots de passe erronés, le compte est verrouillé quelques minutes. Patientez puis reconnectez-vous. En cas d'oubli, demandez un mot de passe temporaire à l'administrateur de sécurité ; vous en choisirez un nouveau à la connexion suivante."],
  ["auth", ["workstation", "disabled", "computer"], "This workstation has been disabled", "تم تعطيل محطة العمل هذه", "Ce poste de travail a été désactivé",
    "A workstation is disabled after three failed sign-ins in a row from it, whatever the account. A security administrator enables it again after checking who was at the desk (Security › Workstations).",
    "تُعطَّل محطة العمل بعد ثلاث محاولات دخول فاشلة متتالية منها، أياً كان الحساب. يعيد مسؤول الأمن تفعيلها بعد التحقق ممن كان على المكتب (الأمن › محطات العمل).",
    "Un poste est désactivé après trois échecs de connexion consécutifs depuis ce poste, quel que soit le compte. Un administrateur de sécurité le réactive après vérification (Sécurité › Postes de travail)."],
  ["auth", ["code", "authenticator", "second step"], "My authenticator code is refused", "رمز تطبيق المصادقة مرفوض", "Mon code d'authentification est refusé",
    "Check that the phone's clock is set automatically; codes change every 30 seconds. You can also use one of your recovery codes once. If the phone is lost, ask a security administrator to reset the second step.",
    "تأكد من ضبط ساعة الهاتف تلقائياً؛ يتغير الرمز كل 30 ثانية. يمكنك أيضاً استخدام أحد رموز الاسترداد مرة واحدة. إذا فُقد الهاتف فاطلب من مسؤول الأمن إعادة ضبط الخطوة الثانية.",
    "Vérifiez que l'heure du téléphone est réglée automatiquement ; les codes changent toutes les 30 secondes. Vous pouvez aussi utiliser une fois un code de récupération. En cas de perte du téléphone, demandez la réinitialisation à l'administrateur de sécurité."],
  ["documents", ["returned", "rejected", "payment request"], "My payment request was returned", "أعيد طلب الدفع الخاص بي", "Ma demande de paiement a été renvoyée",
    "Open the request: the reason is shown in its history. Correct what was asked (amount, supplier details or attachment) and submit it again; it restarts the approval route.",
    "افتح الطلب: يظهر السبب في سجله. صحّح المطلوب (المبلغ أو بيانات المورد أو المرفق) وأعد إرساله؛ يبدأ مسار الموافقة من جديد.",
    "Ouvrez la demande : le motif figure dans son historique. Corrigez ce qui est demandé (montant, fournisseur ou pièce jointe) et soumettez-la à nouveau ; le circuit d'approbation recommence."],
  ["printing", ["print", "verification", "code"], "How do I check a printed form is genuine?", "كيف أتحقق من صحة نموذج مطبوع؟", "Comment vérifier qu'un formulaire imprimé est authentique ?",
    "Every printed form carries a verification code and a QR code. Scan it or enter the code on the public portal (Check a document); the portal shows the form's details as recorded when it was printed.",
    "يحمل كل نموذج مطبوع رمز تحقق ورمز QR. امسحه أو أدخل الرمز في البوابة العامة (التحقق من وثيقة)؛ تعرض البوابة بيانات النموذج كما سُجلت عند طباعته.",
    "Chaque formulaire imprimé porte un code de vérification et un QR code. Scannez-le ou saisissez le code sur le portail public (Vérifier un document) ; le portail affiche les données enregistrées à l'impression."],
];

export async function seedSystemStage9(c: Q, demo: boolean) {
  for (const i of INTERFACES) await c.query(
    "INSERT INTO interfaces (code, name_en, name_ar, name_fr, counterpart, direction, protocol, standard, endpoints, status, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", i);
  for (const t of TEMPLATES) for (const lang of ["ar", "en", "fr"]) await c.query(
    "INSERT INTO message_templates (event, channel, lang, subject, body, attach_form, active, updated_by) VALUES ($1,$2,$3,$4,$5,$6,true,'seed')",
    [t.event, t.channel, lang, t.subject?.[lang] ?? null, t.body[lang], t.form ?? null]);
  for (const [code, en, ar, fr, members, lead] of GROUPS) await c.query("INSERT INTO sd_groups (code, name_en, name_ar, name_fr, members, lead) VALUES ($1,$2,$3,$4,$5,$6)", [code, en, ar, fr, members, lead]);
  await c.query("INSERT INTO rules (key, scope, value, effective_from, note, created_by) VALUES ('SERVICE_DESK', NULL, $1, '2020-01-01', 'Service levels and routing – SAMPLE values to agree with the Ministry', 'seed')", [JSON.stringify(SD_RULE)]);
  for (const [module, tags, ten, tar, tfr, ben, bar, bfr] of KB) await c.query(
    "INSERT INTO kb_articles (module, title_en, title_ar, title_fr, body_en, body_ar, body_fr, tags, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'seed')", [module, ten, tar, tfr, ben, bar, bfr, tags]);
  if (!demo && !process.env.REFERENCE_API_KEY) return;
  await c.query("INSERT INTO api_clients (id, name, key_hash, scopes, rate_per_minute) VALUES ('EGP', 'e-Government Procurement system (e-GP)', $1, $2, 120)",
    [sha256(DEMO_REFERENCE_KEY), ["reference.read"]]);
  if (!demo) return;
  // SAMPLE addresses (an invalid domain: nothing leaves the demonstration) so e-mail and SMS notifications can be shown
  await c.query(`UPDATE users SET email = username || '@demo.sifmis.invalid', mobile = '+963 9' || lpad((id * 7919 % 100000000)::text, 8, '0'), notify_sms = (role IN ('MINISTRY_APPROVER','FIN_CONTROLLER'))
                  WHERE role NOT IN ('EMPLOYEE','SUPPLIER')`);
}
