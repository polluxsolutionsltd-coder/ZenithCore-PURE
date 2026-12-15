/**
 * Amounts in words for printed financial forms (تفقيط), in Arabic, English and French.
 *
 * Arabic follows the usage of Syrian and other Arab public finance: "فقط … لا غير", the
 * number agreeing with what it counts (ثلاث ليرات، ثلاثة دولارات، ثلاثة آلاف), the counted
 * noun singular, dual, plural (3–10) or accusative singular (11–99) by the last two
 * digits, and the thousand / million / billion groups joined by "و".
 */

type Cur = {
  fem: boolean; one: string; oneAdj: string; two: string; plural: string; acc: string;
  sub: { fem: boolean; one: string; two: string; plural: string; acc: string; per: number };
};
const AR_CUR: Record<string, Cur> = {
  SYP: { fem: true, one: "ليرة سورية", oneAdj: "واحدة", two: "ليرتان سوريتان", plural: "ليرات سورية", acc: "ليرة سورية",
         sub: { fem: false, one: "قرش", two: "قرشان", plural: "قروش", acc: "قرشاً", per: 100 } },
  USD: { fem: false, one: "دولار أمريكي", oneAdj: "واحد", two: "دولاران أمريكيان", plural: "دولارات أمريكية", acc: "دولاراً أمريكياً",
         sub: { fem: false, one: "سنت", two: "سنتان", plural: "سنتات", acc: "سنتاً", per: 100 } },
  EUR: { fem: false, one: "يورو", oneAdj: "واحد", two: "يوروان", plural: "يورو", acc: "يورو",
         sub: { fem: false, one: "سنت", two: "سنتان", plural: "سنتات", acc: "سنتاً", per: 100 } },
};

const ONES_M = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة"];
const ONES_F = ["", "واحدة", "اثنتان", "ثلاث", "أربع", "خمس", "ست", "سبع", "ثماني", "تسع"];
const TENS = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
const HUNDREDS = ["", "مئة", "مئتان", "ثلاثمئة", "أربعمئة", "خمسمئة", "ستمئة", "سبعمئة", "ثمانمئة", "تسعمئة"];
// with a masculine noun counted (دولار، ألف) the numbers 3–10 take the feminine-looking form, and the reverse
const SCALES = [null, { one: "ألف", two: "ألفان", plural: "آلاف", acc: "ألفاً" }, { one: "مليون", two: "مليونان", plural: "ملايين", acc: "مليوناً" }, { one: "مليار", two: "ملياران", plural: "مليارات", acc: "ملياراً" }];

/** 1–999 in words; fem = the counted noun is feminine. */
function arBelow1000(n: number, fem: boolean): string {
  const h = Math.floor(n / 100), r = n % 100, u = r % 10, t = Math.floor(r / 10);
  const ones = fem ? ONES_F : ONES_M;
  const parts: string[] = [];
  if (h) parts.push(HUNDREDS[h]);
  if (r) {
    if (r < 10) parts.push(ones[r]);
    else if (r === 10) parts.push(fem ? "عشر" : "عشرة");
    else if (r === 11) parts.push(fem ? "إحدى عشرة" : "أحد عشر");
    else if (r === 12) parts.push(fem ? "اثنتا عشرة" : "اثنا عشر");
    else if (r < 20) parts.push(`${ones[u]} ${fem ? "عشرة" : "عشر"}`);
    else parts.push(u ? `${u === 1 ? (fem ? "إحدى" : "واحد") : ones[u]} و${TENS[t]}` : TENS[t]);
  }
  return parts.join(" و");
}

/** A dual right before the noun it counts loses its nūn: مئتا ليرة، ألفا ليرة. */
const construct = (words: string) => words.replace(/(مئت|ألف|مليون|مليار)ان$/, "$1ا");

/**
 * A count with its noun: "ثلاثة آلاف"، "أحد عشر ألفاً"، "مئة ألف وألف". With beforeNoun, a
 * thousand or million that another noun follows is in the construct form ("أحد عشر ألف ليرة").
 */
function arCounted(n: number, fem: boolean, noun: { one: string; two: string; plural: string; acc: string }, oneAdj?: string, beforeNoun = false): string {
  const r = n % 100;
  if (n === 1) return oneAdj ? `${noun.one} ${oneAdj}` : noun.one;
  if (n === 2) return beforeNoun ? construct(noun.two) : noun.two;
  if (n > 100 && (r === 1 || r === 2)) return `${arBelow1000(n - r, fem)} ${noun.one} و${r === 1 ? noun.one : (beforeNoun ? construct(noun.two) : noun.two)}`;
  const words = arBelow1000(n, fem);
  if (r >= 3 && r <= 10) return `${words} ${noun.plural}`;
  if (r >= 11) return `${words} ${beforeNoun ? noun.one : noun.acc}`;
  return `${construct(words)} ${noun.one}`;
}

/** Whole number with its noun, groups of thousands joined with "و". */
function arWhole(n: number, fem: boolean, noun: { one: string; two: string; plural: string; acc: string }, oneAdj?: string): string {
  if (n === 0) return `صفر ${noun.one}`;
  const groups: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 1000)) groups.push(v % 1000);
  const parts: string[] = [];
  const lastScale = groups.findIndex((g, i) => i >= 1 && g > 0);
  for (let s = groups.length - 1; s >= 1; s--) if (groups[s]) parts.push(arCounted(groups[s], false, SCALES[s]!, undefined, !groups[0] && s === lastScale));
  const units = groups[0];
  if (units) {
    if (!parts.length) return arCounted(units, fem, noun, oneAdj);
    // after thousands, the counted noun follows the last group's ending
    const r = units % 100;
    const w = arBelow1000(units, fem);
    parts.push(w);
    return `${parts.join(" و")} ${r >= 3 && r <= 10 ? noun.plural : r >= 11 ? noun.acc : noun.one}`.replace(/مئتان (?=\S+$|\S+ \S+$)/, r === 0 ? "مئتا " : "مئتان ");
  }
  // a round number of thousands, millions…: the noun in the genitive singular ("مليون ليرة سورية")
  return `${parts.join(" و")} ${noun.one}`;
}

export function amountInWordsAr(amount: number, currency = "SYP"): string {
  const c = AR_CUR[currency] ?? AR_CUR.SYP;
  const whole = Math.floor(Math.round(amount * 100) / 100);
  const frac = Math.round((amount - whole) * c.sub.per);
  let s = arWhole(whole, c.fem, c, c.oneAdj);
  if (frac) s += ` و${arWhole(frac, c.sub.fem, c.sub)}`;
  return `فقط ${s} لا غير`;
}

/* ---------- English ---------- */
const EN_ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const EN_CUR: Record<string, [string, string, string, string]> = { SYP: ["Syrian pound", "Syrian pounds", "piastre", "piastres"], USD: ["US dollar", "US dollars", "cent", "cents"], EUR: ["euro", "euros", "cent", "cents"] };
function enBelow1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  const rw = r < 20 ? EN_ONES[r] : EN_TENS[Math.floor(r / 10)] + (r % 10 ? "-" + EN_ONES[r % 10] : "");
  return [h ? `${EN_ONES[h]} hundred` : "", r ? (h ? "and " : "") + rw : ""].filter(Boolean).join(" ");
}
function enWhole(n: number): string {
  if (n === 0) return "zero";
  const names = ["", "thousand", "million", "billion"];
  const parts: string[] = [];
  const groups: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 1000)) groups.push(v % 1000);
  for (let s = groups.length - 1; s >= 0; s--) if (groups[s]) parts.push(enBelow1000(groups[s]) + (names[s] ? " " + names[s] : ""));
  // British usage: "one thousand and five"
  if (groups.length > 1 && groups[0] && groups[0] < 100) parts[parts.length - 1] = "and " + parts[parts.length - 1];
  return parts.join(" ");
}
export function amountInWordsEn(amount: number, currency = "SYP"): string {
  const [one, many, subOne, subMany] = EN_CUR[currency] ?? EN_CUR.SYP;
  const whole = Math.floor(Math.round(amount * 100) / 100), frac = Math.round((amount - whole) * 100);
  let s = `${enWhole(whole)} ${whole === 1 ? one : many}`;
  if (frac) s += ` and ${enWhole(frac)} ${frac === 1 ? subOne : subMany}`;
  return `${s.charAt(0).toUpperCase()}${s.slice(1)} only`;
}

/* ---------- French ---------- */
const FR_ONES = ["", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"];
const FR_TENS = ["", "dix", "vingt", "trente", "quarante", "cinquante", "soixante"];
const FR_CUR: Record<string, [string, string, string, string, boolean]> = { SYP: ["livre syrienne", "livres syriennes", "piastre", "piastres", true], USD: ["dollar américain", "dollars américains", "cent", "cents", false], EUR: ["euro", "euros", "centime", "centimes", false] };
function frBelow100(n: number, fem = false): string {
  if (n === 1 && fem) return "une";
  if (n <= 16) return FR_ONES[n];
  if (n < 20) return "dix-" + FR_ONES[n - 10];
  const t = Math.floor(n / 10), u = n % 10;
  if (t === 7 || t === 9) {
    const base = t === 7 ? "soixante" : "quatre-vingt";
    const rest = n - (t === 7 ? 60 : 80);
    return base + (rest === 11 && t === 7 ? " et onze" : "-" + frBelow100(rest));
  }
  if (t === 8) return u ? "quatre-vingt-" + frBelow100(u, fem) : "quatre-vingts";
  return FR_TENS[t] + (u === 1 ? (fem ? " et une" : " et un") : u ? "-" + FR_ONES[u] : "");
}
/** 1–999; final = nothing follows except a noun (so "deux cents", "quatre-vingts" keep their s). */
function frBelow1000(n: number, final: boolean, fem = false): string {
  const h = Math.floor(n / 100), r = n % 100;
  let s = h ? (h === 1 ? "cent" : FR_ONES[h] + " cent" + (r === 0 && final ? "s" : "")) : "";
  if (r) {
    let rw = frBelow100(r, fem);
    if (r === 80 && !final) rw = "quatre-vingt";
    s = s ? `${s} ${rw}` : rw;
  }
  return s;
}
function frWhole(n: number, fem: boolean): string {
  if (n === 0) return "zéro";
  const groups: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 1000)) groups.push(v % 1000);
  const parts: string[] = [];
  for (let s = groups.length - 1; s >= 0; s--) {
    const g = groups[s];
    if (!g) continue;
    if (s === 1) parts.push(g === 1 ? "mille" : `${frBelow1000(g, false)} mille`);
    else if (s >= 2) { const noun = s === 2 ? "million" : "milliard"; parts.push(`${frBelow1000(g, true)} ${noun}${g > 1 ? "s" : ""}`); }
    else parts.push(frBelow1000(g, true, fem));
  }
  return parts.join(" ");
}
export function amountInWordsFr(amount: number, currency = "SYP"): string {
  const [one, many, subOne, subMany, fem] = FR_CUR[currency] ?? FR_CUR.SYP;
  const whole = Math.floor(Math.round(amount * 100) / 100), frac = Math.round((amount - whole) * 100);
  const w = frWhole(whole, fem);
  const de = whole >= 1_000_000 && whole % 1_000_000 === 0 ? " de" : "";
  let s = `${w}${de} ${whole <= 1 ? one : many}`;
  if (frac) s += ` et ${frWhole(frac, currency === "SYP")} ${frac === 1 ? subOne : subMany}`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function amountInWords(amount: number, currency: string, lang: string): string {
  return lang === "ar" ? amountInWordsAr(amount, currency) : lang === "fr" ? amountInWordsFr(amount, currency) : amountInWordsEn(amount, currency);
}
