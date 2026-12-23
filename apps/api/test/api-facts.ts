/**
 * Facts for the API description that are found rather than written:
 *  - who may call each route: the route is called as one user of every role on a freshly
 *    seeded test database; a role is listed when the answer is not 401 or 403. Ids in the
 *    path are ones that do not exist (999999), so a permitted call ends in 404 or 400 and
 *    changes nothing. Routes for every signed-in user, public routes and routes with their
 *    own credentials (interface API key, metrics token) are classified, not probed. When no
 *    role is refused outright, the route is "scoped": the service decides from the role, the
 *    organisation and the record's workflow step, or limits a list to the caller's scope;
 *  - query parameters and CSV export: read from routes.ts.
 * Used by scripts/gen-api-docs.ts (writes the files) and api-docs.test.ts (checks they are current).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startApp } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROUTES_TS = path.join(here, "../src/routes.ts");
export const FACTS_JSON = path.join(here, "../src/api-docs/facts.generated.json");

export type Facts = Record<string, { who: string[] | "public" | "signed-in" | "scoped" | "api-key" | "metrics-token"; query: string[]; csv: boolean }>;

/** Query parameters and CSV support, from the source of each route. */
export function sourceFacts() {
  const src = fs.readFileSync(ROUTES_TS, "utf8");
  const re = /\br\.(get|post|put)\("([^"]+)"/g;
  const hits: { key: string; at: number }[] = [];
  for (let m; (m = re.exec(src)); ) hits.push({ key: `${m[1].toUpperCase()} ${m[2]}`, at: m.index });
  const out: Record<string, { query: string[]; csv: boolean }> = {};
  hits.forEach((h, i) => {
    const block = src.slice(h.at, hits[i + 1]?.at ?? src.length);
    const query = [...new Set([...block.matchAll(/query\.get\("([^"]+)"\)/g)].map(m => m[1]))];
    const csv = /maybeCsv\(/.test(block);
    if (csv && !query.includes("format")) query.push("format");
    out[h.key] = { query: query.sort(), csv };
  });
  return out;
}

// signing out is for every signed-in account (and probing it would end the probe's own sessions)
const SIGNED_IN = [/^GET \/api\/me/, /^POST \/api\/me\//, /^GET \/api\/notifications$/, /^POST \/api\/notifications\/:id\/read$/, /^POST \/api\/auth\/logout$/];
const FILL: Record<string, string> = { id: "999999", gid: "999999", mid: "999999", vid: "999999", no: "E-999999", code: "999999", period: "2099-12", year: "2099", kind: "suppliers", form: "payment-request", action: "approve" };

export async function probeFacts(): Promise<Facts> {
  const app = await startApp();
  try {
    const { db } = await import("../src/db/index.js");
    const { buildRoutes } = await import("../src/routes.js");
    const users = (await db().query("SELECT DISTINCT ON (role) username, role FROM users WHERE active ORDER BY role, id")).rows as { username: string; role: string }[];
    const src = sourceFacts();
    const tokens: Record<string, string> = {};
    const token = async (username: string) => (tokens[username] ??= (await (await fetch(app.base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: "pw" }) })).json()).token);
    const facts: Facts = {};
    for (const r of buildRoutes().routes) {
      const key = `${r.method} ${r.path}`;
      const s = src[key] ?? { query: [], csv: false };
      let who: Facts[string]["who"];
      if (key === "POST /api/v1/moad/personnel" || key.startsWith("GET /api/v1/reference")) who = "api-key";
      else if (key === "GET /api/metrics") who = "metrics-token";
      else if (!r.auth) who = "public";
      else if (SIGNED_IN.some(x => x.test(key))) who = "signed-in";
      else {
        const url = r.path.replace(/:(\w+)/g, (_, k) => FILL[k] ?? "999999");
        who = [];
        for (const u of users) {
          const res = await fetch(app.base + url, { method: r.method, headers: { "content-type": "application/json", authorization: `Bearer ${await token(u.username)}` }, body: r.method === "GET" ? undefined : "{}" });
          await res.arrayBuffer();
          if (res.status !== 401 && res.status !== 403) who.push(u.role);
        }
        who.sort();
        if (who.length === users.length) who = "scoped"; // no role refused outright: the service decides against the record or the scope
      }
      facts[key] = { who, ...s };
    }
    return facts;
  } finally {
    await app.stop();
  }
}
