/** Registry of country packs. The active one is chosen by COUNTRY_PACK (default: sy). */
import type { CountryPack } from "./types.js";
import { syria } from "./syria/index.js";
import { template } from "./template/index.js";

export const PACKS: Record<string, CountryPack> = { sy: syria, template };

export function activePack(): CountryPack {
  const code = (process.env.COUNTRY_PACK ?? "sy").toLowerCase();
  const p = PACKS[code];
  if (!p) throw new Error(`Unknown COUNTRY_PACK "${code}". Known packs: ${Object.keys(PACKS).join(", ")}`);
  return p;
}

/** What the web app and integrators may know about the configured country. */
export function packInfo() {
  const p = activePack();
  return { code: p.code, name: p.name, currency: p.currency, defaultLanguage: p.defaultLanguage, legal: p.legal };
}
