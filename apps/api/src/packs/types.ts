/**
 * Country packs.
 *
 * ZenithCore is one product core (FMIS + GRP modules) configured per country by
 * a pack. A pack holds everything that is a country's and not the product's:
 *
 *  - reference data: organisations, chart of accounts segments, revenue codes, bank accounts
 *  - rule values: thresholds, tax bands, virement limits, revenue shares, rates
 *    (all effective-dated, so a change in law is a new rule version, not a release)
 *  - legal references: which law or decree each configurable feature follows
 *  - demonstration data: users and transactions for rehearsals (never loaded in production)
 *
 * The core never names a country. Code that needs a country fact reads a rule
 * or `activePack().legal`, never a constant.
 */
import type { Db } from "../db/index.js";

export type Lang = "en" | "ar" | "fr";
export type Names = Record<Lang, string>;

/** The law, decree or policy a configurable feature follows in this country. */
export interface LegalReference {
  ref: string;            // e.g. "Decree 54/2006"
  title: Names;           // e.g. "Basic Finance Law"
  status: "in_force" | "draft" | "under_revision" | "sample";
  note?: string;          // what still has to be confirmed
}

/** Configurable features whose legal basis differs by country. */
export type Feature =
  | "virements" | "income_tax" | "revenue_sharing" | "e_signature" | "redenomination" | "foreign_currency"
  | "budget_preparation" | "procurement" | "civil_service" | "fixed_assets" | "payroll";

export interface SeedContext {
  year: number;
  passwordHash: string;
  /** Whether demonstration users and transactions are wanted (never in production). */
  demo: boolean;
}

export interface CountryPack {
  code: string;               // ISO 3166-1 alpha-2 in lower case, or "template"
  name: Names;
  currency: { code: string; name: Names; decimals: number };
  defaultLanguage: Lang;
  legal: Partial<Record<Feature, LegalReference>>;
  /** Loads reference data, rules and (if ctx.demo) demonstration data, inside the seeding transaction. */
  seed(c: Db, ctx: SeedContext): Promise<{ orgs: number; users: number; lines: number }>;
}
