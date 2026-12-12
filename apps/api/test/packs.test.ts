/**
 * The core runs on any country pack. The template pack (no Syrian data at all)
 * must seed, sign in and carry a payment request through approval, and the
 * production seed (SEED_DEMO=0) must load no demonstration users or transactions.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { PACKS } from "../src/packs/index.js";

const saved = { pack: process.env.COUNTRY_PACK };
after(async () => {
  process.env.COUNTRY_PACK = saved.pack ?? "";
  if (!saved.pack) delete process.env.COUNTRY_PACK;
  const { seed } = await import("../src/db/seed.js");
  await seed({ password: "pw" }); // leave the Syria demo data for the next test file
  const { closeDb } = await import("../src/db/index.js");
  await closeDb();
});

test("every pack declares its currency and names in three languages", () => {
  for (const p of Object.values(PACKS)) {
    for (const l of ["en", "ar", "fr"] as const) assert.ok(p.name[l] && p.currency.name[l], `${p.code} ${l}`);
    for (const [f, ref] of Object.entries(p.legal)) assert.ok(ref!.ref && ref!.title.ar, `${p.code} ${f}`);
  }
  assert.equal(PACKS.sy.legal.virements!.ref, "Legislative Decree 54/2006");
});

test("the template pack seeds and runs a payment request end to end with no Syrian data", async () => {
  process.env.COUNTRY_PACK = "template";
  const { startApp } = await import("./helpers.js");
  const app = await startApp();
  try {
    const { db } = await import("../src/db/index.js");
    assert.equal((await db().query("SELECT count(*)::int AS n FROM orgs WHERE id LIKE 'MIN-02%' OR governorate = 'DAM'")).rows[0].n, 0, "no Syrian organisations");
    const info = (await (await app.as("admin")).get("/api/pack")).body;
    assert.deepEqual([info.code, info.currency.code], ["template", "XXX"]);
    const su = await app.as("su.works");
    const doc = await su.post("/api/documents", { budgetLineId: "01-01-2211", supplierName: app.supplier.name, supplierIban: app.supplier.iban, description: "Asphalt for pothole repairs", amount: 250_000 });
    assert.equal(doc.status, 200, JSON.stringify(doc.body));
    await su.post(`/api/documents/${doc.body.id}/submit`);
    await (await app.as("min.works")).post(`/api/documents/${doc.body.id}/actions/approve`);
    await (await app.as("rto.capital")).post(`/api/documents/${doc.body.id}/actions/approve`);
    const a = await (await app.as("treasury.hq")).post(`/api/documents/${doc.body.id}/actions/authorise`);
    assert.equal(a.body.status, "AUTHORISED", JSON.stringify(a.body));
    assert.equal(a.body.paymentOrder.debit_account, "TSA-0001");
  } finally { await app.stop(); }
});

test("a production seed (no demo) loads reference data and one administrator only", async () => {
  process.env.COUNTRY_PACK = "sy";
  const { seed } = await import("../src/db/seed.js");
  await seed({ password: "pw", demo: false });
  const { db } = await import("../src/db/index.js");
  const q = async (sql: string) => (await db().query(sql)).rows[0].n;
  assert.equal(await q("SELECT count(*)::int AS n FROM users"), 1);
  assert.equal(await q("SELECT count(*)::int AS n FROM payroll_employees"), 0);
  assert.equal(await q("SELECT count(*)::int AS n FROM helpdesk_tickets"), 0);
  assert.equal(await q("SELECT count(*)::int AS n FROM api_clients"), 0, "no demo API key outside a demo");
  assert.ok(await q("SELECT count(*)::int AS n FROM rules WHERE key = 'VIREMENT_LIMITS'") > 0, "rules still load");
});
