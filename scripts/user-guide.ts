/**
 * The user guide in Arabic, English and French, built from the in-app help (the same text the
 * Help screen shows), so the document and the screen never disagree.
 * npm run docs:guide writes docs/guides/user-guide.{ar,en,fr}.md; api-docs.test.ts checks they are current.
 */
import { MESSAGES } from "../apps/web/src/i18n/messages.js";
import { HELP } from "../apps/web/src/help.js";

const HEAD = {
  en: { title: "ZenithCore – user guide", lead: "What each role does in ZenithCore, step by step. This guide is generated from the Help screen of the application; the screen always has the current version, in the language you choose.", contents: "Contents", everyone: "For everyone", admin: "Administrators also have the administrator guide (admin-guide.md); developers have the API guide (../api/README.md)." },
  ar: { title: "ZenithCore – دليل المستخدم", lead: "ما يقوم به كل دور في ZenithCore، خطوة بخطوة. أُعدّ هذا الدليل من شاشة «المساعدة» في التطبيق، وتعرض الشاشة دائماً النسخة الحالية باللغة التي تختارها.", contents: "المحتويات", everyone: "لجميع المستخدمين", admin: "لمديري النظام دليلهم الخاص (admin-guide.md)، وللمطورين دليل واجهة البرمجة (../api/README.md)." },
  fr: { title: "ZenithCore – guide de l’utilisateur", lead: "Ce que fait chaque rôle dans ZenithCore, pas à pas. Ce guide est produit à partir de l’écran « Aide » de l’application, qui présente toujours la version à jour dans la langue choisie.", contents: "Sommaire", everyone: "Pour tous", admin: "Les administrateurs disposent du guide d’administration (admin-guide.md) ; les développeurs, du guide de l’API (../api/README.md)." },
} as const;

export function userGuide(lang: "ar" | "en" | "fr") {
  const m = MESSAGES[lang] as Record<string, string>;
  const t = (k: string) => { if (!(k in m)) throw new Error(`missing ${lang} help text: ${k}`); return m[k]; };
  const h = HEAD[lang];
  const roles = Object.keys(HELP).filter(r => r !== "GENERAL");
  const out: string[] = [];
  if (lang === "ar") out.push('<div dir="rtl" lang="ar">', "");
  out.push(`# ${h.title}`, "", h.lead, "", `## ${h.contents}`, "", `1. ${h.everyone}`, ...roles.map((r, i) => `${i + 2}. ${t(`role.${r}`)}`), "");
  const section = (r: string, heading: string) => {
    out.push(`## ${heading}`, "", t(`help.intro.${r}`), "");
    for (let n = 1; n <= HELP[r]; n++) {
      out.push(`### ${t(`help.${r}.${n}.title`)}`, "");
      t(`help.${r}.${n}.steps`).split("\n").forEach((s, i) => out.push(`${i + 1}. ${s}`));
      out.push("");
    }
  };
  section("GENERAL", h.everyone);
  for (const r of roles) section(r, t(`role.${r}`));
  out.push("---", "", h.admin, "");
  if (lang === "ar") out.push("</div>", "");
  return out.join("\n");
}

if (process.argv[1]?.endsWith("user-guide.ts")) {
  const fs = await import("node:fs");
  for (const l of ["ar", "en", "fr"] as const) fs.writeFileSync(`docs/guides/user-guide.${l}.md`, userGuide(l));
  console.log("user guide written: docs/guides/user-guide.{ar,en,fr}.md");
}
