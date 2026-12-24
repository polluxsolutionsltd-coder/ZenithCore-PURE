/**
 * Data migration from the legacy systems: eight kinds in dependency order, CSV or Excel,
 * dry run with line-by-line errors, all-or-nothing commit recorded as a batch with a
 * reconciliation, the same file refused twice, and rollback of the latest batch while
 * nothing depends on it.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { startApp, finaliseStoreDoc } from "./helpers.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const dir = new URL("../../../samples/migration/", import.meta.url);
const file = (name: string) => ({ file: fs.readFileSync(new URL(name, dir)).toString("base64"), fileName: name });
const load = async (kind: string, body: any) => (await (await app.as("admin")).post(`/api/migration/${kind}`, body)).body;
const today = new Date().toISOString().slice(0, 10);
const allOk = (r: any) => r.reconciliation.every((x: any) => x.ok);

test("the kinds come in dependency order, each with a template", async () => {
  const admin = await app.as("admin");
  const k = (await admin.get("/api/migration/kinds")).body;
  assert.deepEqual(k.map((x: any) => x.kind), ["orgs", "accounts", "budget", "suppliers", "employees", "assets", "stock", "opening"]);
  const res = await fetch(`${app.base}/api/migration/templates/suppliers`, { headers: { authorization: (admin as any).auth ?? `Bearer ${await token("admin")}` } });
  const csv = await res.text();
  assert.match(csv, /^﻿?name,tax_id,iban\r\nUgarit Medical Trading,TX-0400118,SY/);
  assert.equal((await (await app.as("treasury.hq")).post("/api/migration/orgs", file("1-orgs.csv"))).status, 403);
});

test("organisations: a dry run reports problems by line; the sample loads and reconciles", async () => {
  const bad = await load("orgs", { csv: "id,kind,parent_id,governorate,name_en,name_ar,name_fr\nSU-X-01,SPENDING_UNIT,MIN-0203,ZZZ,Unit,وحدة,Unité\nSU-X-02,SPENDING_UNIT,MIN-9999,DAM,Unit,Unit,Unité\n" });
  assert.deepEqual(bad.errors.map((e: any) => `${e.line}:${e.field}:${e.code}`), ["2:governorate:load.no_regional_treasury", "3:parent_id:load.unknown_parent", "3:parent_id:load.parent_must_be_ministry", "3:name_ar:load.names_required"]);
  assert.equal(bad.committed, false);
  const dry = await load("orgs", file("1-orgs.csv"));
  assert.deepEqual([dry.errors.length, dry.valid, dry.committed], [0, 3, false], "the new treasury office makes the Hama governorate valid for the unit after it");
  const r = await load("orgs", { ...file("1-orgs.csv"), commit: true });
  assert.equal(r.committed, true);
  assert.ok(allOk(r), JSON.stringify(r.reconciliation));
  const again = await load("orgs", { ...file("1-orgs.csv"), commit: true });
  assert.deepEqual([again.committed, again.errors[0].code, again.errors[0].params.batch], [false, "load.already_loaded", r.batchId]);
});

test("chart of accounts and budget; class must match the prefix, memorandum accounts are reserved", async () => {
  const bad = await load("accounts", { csv: "code,class,name_en,name_ar,name_fr\nEXP:9999,REVENUE,X,س,X\nFA:CARS,ASSET,Cars,سيارات,Voitures\n" });
  assert.deepEqual(bad.errors.map((e: any) => e.code), ["load.account_class_prefix", "load.account_reserved"]);
  assert.ok(allOk(await load("accounts", { ...file("2-accounts.csv"), commit: true })));
  const b = await load("budget", { ...file("3-budget.csv"), commit: true });
  assert.deepEqual(b.reconciliation.map((x: any) => `${x.check}:${x.expected}:${x.ok}`), ["rows:2:true", "total:allotment:6600000:true"]);
});

test("suppliers from Excel, Arabic included; one IBAN cannot belong to two tax numbers", async () => {
  const dry = await load("suppliers", file("4-suppliers.xlsx"));
  assert.deepEqual(dry.preview.map((r: any) => r.name), ["Ugarit Medical Trading", "شركة الفرات للتجهيزات"]);
  const r = await load("suppliers", { ...file("4-suppliers.xlsx"), commit: true });
  assert.ok(allOk(r));
  const clash = await load("suppliers", { csv: `name,tax_id,iban\nOther Co,TX-0999999,${dry.preview[0].iban}\n` });
  assert.equal(clash.errors[0].code, "load.iban_in_use");
  assert.equal((await (await app.as("proc.health")).get("/api/suppliers")).body.length, 6);
});

test("employees, assets (Excel dates) and stock load and reconcile; assets post to the memorandum accounts", async () => {
  assert.ok(allOk(await load("employees", { ...file("5-employees.csv"), commit: true })));
  const gl = await app.as("gl.mof");
  const fa = async () => (await gl.get("/api/ledger/accounts")).body.find((a: any) => a.code === "FA:MED_EQUIP").balance;
  const before = await fa();
  const a = await load("assets", { ...file("6-assets.xlsx"), commit: true });
  assert.ok(allOk(a), JSON.stringify(a.reconciliation));
  assert.equal(await fa(), before + 3_000_000);
  const reg = (await (await app.as("stores.health")).get("/api/assets")).body.filter((x: any) => x.description === "Ultrasound scanner");
  assert.deepEqual([reg.length, reg[0].acquired_on, reg[0].nbv], [1, "2023-05-10", 2_000_000]);
  const s = await load("stock", { ...file("7-stock.csv"), commit: true });
  assert.deepEqual(s.reconciliation.map((x: any) => `${x.check}:${x.expected}`), ["rows:2", "total:qty:1600", "total:value:10200000"]);
  assert.ok(allOk(s));
});

test("opening balances need a date and must balance; they count as opening cash", async () => {
  assert.equal((await (await app.as("admin")).post("/api/migration/opening", file("8-opening.csv"))).body.error, "load.as_of_required");
  const unbalanced = await load("opening", { csv: "account,debit,credit\nBANK:SY-CBS-TSA-0001,100,0\nNET:ACCUMULATED,0,90\nNOPE:X,0,10\n", asOf: today });
  assert.deepEqual(unbalanced.errors.map((e: any) => e.code), ["load.unknown_account", "load.not_balanced"]);
  const cash = async () => (await (await app.as("treasury.hq")).get("/api/statements/cash")).body;
  const before = await cash();
  const r = await load("opening", { ...file("8-opening.csv"), asOf: today, commit: true });
  assert.ok(allOk(r), JSON.stringify(r.reconciliation));
  const after = await cash();
  assert.equal(after.totals.opening, before.totals.opening + 250_000_000);
  assert.equal(after.reconciles, true);
});

test("rollback: only the latest batch of a kind, only while nothing depends on it", async () => {
  const admin = await app.as("admin");
  const list = (await admin.get("/api/migration/batches")).body;
  const byKind = (k: string) => list.find((b: any) => b.kind === k);
  assert.equal((await admin.post(`/api/migration/batches/${byKind("opening").id}/rollback`, { reason: "short" })).body.error, "load.reason_required");
  assert.equal((await admin.post(`/api/migration/batches/${byKind("opening").id}/rollback`, { reason: "Wrong closing balance date in the legacy export" })).body.status, "ROLLED_BACK");
  assert.equal((await (await app.as("gl.mof")).get("/api/ledger/trial-balance")).body.balanced, true);

  // the organisations are used by the budget loaded after them: blocked
  const orgs = await admin.post(`/api/migration/batches/${byKind("orgs").id}/rollback`, { reason: "Testing a rollback that must be refused" });
  assert.deepEqual([orgs.status, orgs.body.error], [409, "load.rollback_depends"]);
  // the budget lines are not used yet: they go, and the organisations after them
  assert.equal((await admin.post(`/api/migration/batches/${byKind("budget").id}/rollback`, { reason: "Budget file was the draft version" })).body.status, "ROLLED_BACK");
  assert.equal((await admin.post(`/api/migration/batches/${byKind("orgs").id}/rollback`, { reason: "Hama units to be loaded next month" })).body.status, "ROLLED_BACK");
  assert.equal((await admin.get("/api/budget-lines")).body.some((l: any) => l.id === "0203-07-2221"), false);

  // stock that has moved since the load cannot be rolled back
  const st = await app.as("stores.health");
  const item = (await st.get("/api/stock/items")).body.find((i: any) => i.code === "MED-BND-10");
  const iv = await st.post("/api/stock/issues", { itemId: item.id, qty: 10, issuedTo: "SU-0203-01" });
  await finaliseStoreDoc(app, iv.body.id, "ISSUE");
  assert.equal((await admin.post(`/api/migration/batches/${byKind("stock").id}/rollback`, { reason: "Counts were from last quarter" })).body.error, "load.rollback_stock_moved");
  // a rolled-back file can be loaded again
  assert.equal((await load("budget", { ...file("3-budget.csv"), commit: true })).committed, false, "its units are gone, so the lines are invalid now");
});

async function token(user: string) {
  const r = await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) });
  return (await r.json()).token;
}
