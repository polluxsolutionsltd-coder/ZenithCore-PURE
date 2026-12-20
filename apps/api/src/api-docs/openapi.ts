/** Builds the OpenAPI 3.1 description from the router, the catalogue and the generated facts. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOGUE, TAGS } from "./catalogue.js";

type RouteLike = { method: string; path: string; auth: boolean };
const here = path.dirname(fileURLToPath(import.meta.url));

export const ROLE_NAMES: Record<string, string> = {
  SPENDING_UNIT: "Spending unit", MINISTRY_APPROVER: "Ministry approver", FIN_CONTROLLER: "Financial Controller", REGIONAL_TREASURY: "Regional Treasury",
  TREASURY_HQ: "Treasury HQ", PROCUREMENT_OFFICER: "Procurement officer", BUDGET_DIRECTOR: "Budget Directorate", ACCOUNTANT: "Accountant (general ledger)",
  STORES_OFFICER: "Stores officer", HR_OFFICER: "HR officer", PENSION_OFFICER: "Pension officer", DEBT_OFFICER: "Debt officer (Debt Management Department)", REVENUE_OFFICER: "Revenue officer (cashier)", HELPDESK: "Help desk", ADMIN: "Administrator", AUDITOR: "Auditor",
};

export function whoText(who: any) {
  if (who === "public") return "Anyone (no sign-in)";
  if (who === "signed-in") return "Any signed-in user";
  if (who === "scoped") return "Signed-in users; the service checks the role, organisation and workflow step against the record, or limits a list to the caller's scope";
  if (who === "api-key") return "Interface client with an API key";
  if (who === "metrics-token") return "Monitoring, with the metrics token";
  return (who as string[]).map(r => ROLE_NAMES[r] ?? r).join(", ");
}

let facts: any = null;
function loadFacts() {
  if (!facts) facts = JSON.parse(fs.readFileSync(path.join(here, "facts.generated.json"), "utf8")).routes;
  return facts;
}

const ERROR = {
  type: "object", required: ["error"],
  properties: {
    error: { type: "string", description: "A stable code, e.g. commitment.insufficient_funds. The screens translate it; integrations should branch on it.", examples: ["contract.variation_over_limit"] },
    details: { type: "object", additionalProperties: true, description: "Values for the message, e.g. { limit: 1800000 }" },
  },
};

export function buildOpenApi(routes: RouteLike[], version = "4.0") {
  const f = loadFacts();
  const paths: Record<string, any> = {};
  for (const r of routes) {
    const key = `${r.method} ${r.path}`;
    const c = CATALOGUE[key];
    if (!c) continue;
    const [tag, summary, extra] = c;
    const fact = f[key] ?? { who: r.auth ? "signed-in" : "public", query: [], csv: false };
    const oaPath = r.path.replace(/:(\w+)/g, "{$1}");
    const params = [...r.path.matchAll(/:(\w+)/g)].map(m => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    for (const q of fact.query) params.push({ name: q, in: "query", required: false, schema: q === "format" ? { type: "string", enum: ["csv"] } as any : { type: "string" } } as any);
    const op: any = {
      operationId: (r.method.toLowerCase() + r.path.replace(/^\/api/, "").replace(/\/:(\w+)/g, (_, k) => `_by_${k}`).replace(/[^A-Za-z0-9]+(\w)/g, (_, ch) => ch.toUpperCase())),
      tags: [tag], summary,
      description: [extra?.description, `**Who may call it:** ${whoText(fact.who)}.`, fact.csv ? "Add `?format=csv` for a CSV download." : null].filter(Boolean).join("\n\n"),
      "x-who": fact.who,
      parameters: params.length ? params : undefined,
      responses: {
        "200": { description: "Success (JSON)" + (fact.csv ? ", or CSV with format=csv" : "") },
        "400": { description: "The request is not valid", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        ...(fact.who === "public" ? { "429": { description: "Too many requests from this address" } } : {
          "401": { description: "Not signed in, or the session has ended" },
          "403": { description: "Not allowed for this role, organisation or step", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        }),
        "404": { description: "Not found, or not in your scope" },
        "409": { description: "Refused by a business rule (funds, limits, state)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      },
    };
    if (fact.who === "public") op.security = [];
    if (fact.who === "api-key") op.security = [{ apiKey: [] }];
    if (fact.who === "metrics-token") op.security = [{ metricsToken: [] }];
    if (r.method !== "GET") op.requestBody = { required: false, content: { "application/json": { schema: { type: "object" }, ...(extra?.body ? { example: extra.body } : {}) } } };
    (paths[oaPath] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "ZenithCore FMIS / GRP API", version,
      description: "The API behind every ZenithCore screen: the screens use nothing else. JSON over HTTPS; amounts in the currency's units with two decimals; dates as YYYY-MM-DD. Every response carries an x-correlation-id header (send your own to trace a call end to end). Errors are { error, details } with a stable code. See docs/api/README.md for sign-in, idempotency and examples.",
      license: { name: "Proprietary – Millenium Instrumentation Ltd / Pollux Solutions" },
    },
    servers: [{ url: "/", description: "This server" }],
    tags: TAGS.map(([name, description]) => ({ name, description })),
    security: [{ bearer: [] }],
    paths,
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Token from POST /api/auth/login (valid 8 hours by default, JWT_TTL_SECONDS; ended by sign-out-everywhere, deactivation or a change of role)" },
        apiKey: { type: "apiKey", in: "header", name: "x-api-key", description: "Interface clients; each key is limited to named scopes" },
        metricsToken: { type: "http", scheme: "bearer", description: "METRICS_TOKEN set on the server" },
      },
      schemas: { Error: ERROR },
    },
  };
}
