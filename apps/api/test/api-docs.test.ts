/**
 * The API description cannot drift from the code:
 *  - every route has a catalogue entry, and the catalogue names no route that does not exist;
 *  - who may call each route, its query parameters and CSV support match what the code does
 *    today (the facts are found again and compared with the committed file);
 *  - the description served at /api/openapi.json is valid OpenAPI 3.1 and is the one
 *    published in docs/api/openapi.json;
 *  - the examples of the getting-started guide work.
 * When a check fails after a change to the routes: npm run docs:api, then review the diff.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { probeFacts, FACTS_JSON } from "./api-facts.js";
import { startApp } from "./helpers.js";
import { CATALOGUE } from "../src/api-docs/catalogue.js";

test("every route is in the catalogue, and nothing else", async () => {
  const { buildRoutes } = await import("../src/routes.js");
  const keys = buildRoutes().routes.map(r => `${r.method} ${r.path}`);
  assert.equal(new Set(keys).size, keys.length, "no route registered twice");
  const missing = keys.filter(k => !CATALOGUE[k]);
  assert.deepEqual(missing, [], "routes without a catalogue entry");
  const extra = Object.keys(CATALOGUE).filter(k => !keys.includes(k));
  assert.deepEqual(extra, [], "catalogue entries without a route");
});

test("who may call each route, query parameters and CSV support are current", async () => {
  const now = await probeFacts();
  const committed = JSON.parse(fs.readFileSync(FACTS_JSON, "utf8")).routes;
  const diff = Object.keys({ ...now, ...committed }).filter(k => JSON.stringify(now[k]) !== JSON.stringify(committed[k]));
  assert.deepEqual(diff, [], "stale API facts: run npm run docs:api and review the change");
});

test("the description is served without sign-in, is valid and is the published one; the examples work", async () => {
  const app = await startApp();
  try {
    const spec = await (await fetch(`${app.base}/api/openapi.json`)).json();
    assert.equal(spec.openapi, "3.1.0");
    const ops = Object.values<any>(spec.paths).flatMap(p => Object.values<any>(p));
    const { buildRoutes } = await import("../src/routes.js");
    assert.equal(ops.length, buildRoutes().routes.length);
    const ids = ops.map(o => o.operationId);
    assert.equal(new Set(ids).size, ids.length, "operation ids are unique");
    assert.ok(ops.every(o => o.summary && o.tags?.length === 1 && o["x-who"]));
    const tags = new Set(spec.tags.map((t: any) => t.name));
    assert.ok(ops.every(o => tags.has(o.tags[0])), "every tag is declared");
    for (const [p, item] of Object.entries<any>(spec.paths)) {
      const names = [...p.matchAll(/\{(\w+)\}/g)].map(m => m[1]);
      for (const op of Object.values<any>(item)) assert.deepEqual(op.parameters?.filter((x: any) => x.in === "path").map((x: any) => x.name) ?? [], names, p);
    }
    const published = JSON.parse(fs.readFileSync(new URL("../../../docs/api/openapi.json", import.meta.url), "utf8"));
    assert.deepEqual({ ...published, info: { ...published.info, version: "" } }, { ...spec, info: { ...spec.info, version: "" } }, "docs/api/openapi.json is stale: npm run docs:api");

    // getting started (docs/api/README.md): sign in, create a payment request, submit it
    const login = await (await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "su.health", password: "pw" }) })).json();
    assert.ok(login.token);
    const h = { "content-type": "application/json", authorization: `Bearer ${login.token}` };
    const body = { ...CATALOGUE["POST /api/documents"][2]!.body, supplierIban: app.supplier.iban, supplierName: app.supplier.name };
    const created = await fetch(`${app.base}/api/documents`, { method: "POST", headers: h, body: JSON.stringify(body) });
    assert.equal(created.status, 200, await created.clone().text());
    const doc = await created.json();
    const again = await (await fetch(`${app.base}/api/documents`, { method: "POST", headers: h, body: JSON.stringify(body) })).json();
    assert.equal(again.id, doc.id, "the same clientRef returns the request already created");
    const sub = await fetch(`${app.base}/api/documents/${doc.id}/submit`, { method: "POST", headers: h, body: "{}" });
    assert.equal(sub.status, 200, await sub.clone().text());
    const err = await (await fetch(`${app.base}/api/documents`, { method: "POST", headers: h, body: JSON.stringify({ ...body, clientRef: undefined, amount: -5 }) })).json();
    assert.equal(typeof err.error, "string", "errors carry a stable code");
    const r = await fetch(`${app.base}/api/documents`, { headers: { ...h, "x-correlation-id": "my-trace-123" } });
    assert.equal(r.headers.get("x-correlation-id"), "my-trace-123");
  } finally {
    await app.stop();
  }
});

test("the user guide documents are the Help screen's text, in all three languages", async () => {
  const { userGuide } = await import("../../../scripts/user-guide.js");
  for (const l of ["ar", "en", "fr"] as const) {
    const file = fs.readFileSync(new URL(`../../../docs/guides/user-guide.${l}.md`, import.meta.url), "utf8");
    assert.equal(file, userGuide(l), `docs/guides/user-guide.${l}.md is stale: npm run docs:guide`);
  }
});
