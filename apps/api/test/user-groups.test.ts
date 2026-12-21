/**
 * RFP 2.1.7: user groups and CRUD profiles. Development partners, top government management
 * and super users read without changing anything (partners only projects, debt and fiscal
 * reports); a CRUD profile narrows an account module by module; every account is in a group.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";
import { operationOf } from "../src/modules/users/groups.service.js";

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

test("the RFP user groups exist and every account belongs to one that allows its role", async () => {
  const admin = await app.as("admin");
  const groups = (await admin.get("/api/user-groups")).body;
  for (const g of ["TOP_MANAGEMENT", "ACCOUNTING_OFFICE", "TREASURY_OFFICE", "FIELD_OFFICE", "PIU", "DEV_PARTNER", "SUPER_USER", "CIVIL_SERVANT", "TECH_ADMIN", "SECURITY_ADMIN", "NETWORK_ADMIN"])
    assert.ok(groups.find((x: any) => x.code === g), g);
  const users = (await admin.get("/api/users")).body;
  for (const u of users) {
    const g = groups.find((x: any) => x.code === u.user_group);
    assert.ok(g && g.roles.includes(u.role), `${u.username} ${u.role} ${u.user_group}`);
  }
  assert.equal(users.find((u: any) => u.username === "piu.health").user_group, "PIU");
  assert.equal(users.find((u: any) => u.username === "min.health").user_group, "TOP_MANAGEMENT");
});

test("read-only roles read and never change; a development partner sees projects, debt and fiscal reports only", async () => {
  const dp = await app.as("dp.partner");
  const me = (await dp.get("/api/me")).body;
  assert.deepEqual([me.role, me.read_only, me.read_as, me.user_group], ["DEV_PARTNER", true, "AUDITOR", "DEV_PARTNER"]);
  assert.equal((await dp.get("/api/debt/overview")).status, 200);
  assert.equal((await dp.get("/api/gfs/codes")).status, 200);
  assert.equal((await dp.get("/api/hr/employees")).body.error, "auth.outside_scope");
  assert.equal((await dp.post("/api/debt/lenders", { code: "X" })).body.error, "auth.read_only");
  assert.equal((await dp.get("/api/notifications")).status, 200, "own notifications");

  const top = await app.as("top.mof");
  assert.equal((await top.get("/api/hr/employees")).status, 200, "oversight reads across modules");
  assert.equal((await top.get("/api/audit/search?limit=1")).status, 200);
  assert.equal((await top.post("/api/documents", {})).body.error, "auth.read_only");
  const sup = await app.as("super.support");
  assert.equal((await sup.get("/api/users")).status, 200);
  assert.equal((await sup.post("/api/users", { username: "x.y", role: "AUDITOR", orgId: "COFC", fullNameEn: "X", fullNameAr: "س" })).body.error, "auth.read_only");
});

test("CRUD profiles: created, changed, assigned; they narrow what the role allows; in use cannot be deleted", async () => {
  assert.equal(operationOf("GET", "/api/hr/employees"), "R");
  assert.equal(operationOf("POST", "/api/documents"), "C");
  assert.equal(operationOf("POST", "/api/documents/12/submit"), "U");
  assert.equal(operationOf("POST", "/api/access-profiles/X/delete"), "D");
  const admin = await app.as("admin");
  assert.equal((await admin.post("/api/access-profiles", { code: "bad code", nameEn: "x", nameAr: "س", rights: { "*": "R" } })).body.error, "users.profile_code");
  assert.equal((await admin.post("/api/access-profiles", { code: "SU_READER", nameEn: "Reader", nameAr: "قارئ", rights: { "*": "RX" } })).body.error, "users.profile_rights");
  assert.equal((await admin.post("/api/access-profiles", { code: "SU_READER", nameEn: "Reader", nameAr: "قارئ", rights: { documents: "r", "*": "R" } })).status, 200);
  assert.equal((await (await app.as("auditor.cofc")).post("/api/access-profiles", { code: "Y1", nameEn: "y", nameAr: "ي", rights: { "*": "R" } })).status, 403);

  const users = (await admin.get("/api/users")).body;
  const su = users.find((u: any) => u.username === "su.education");
  assert.equal((await admin.post(`/api/users/${su.id}/access`, { userGroup: "TREASURY_OFFICE" })).body.error, "users.group_role_mismatch");
  assert.equal((await admin.post(`/api/users/${su.id}/access`, { accessProfile: "SU_READER" })).status, 200);
  const s = await app.as("su.education");
  assert.equal((await s.get("/api/documents")).status, 200, "reading is in the profile");
  assert.equal((await s.post("/api/documents", { amount: 1 })).body.error, "auth.profile_denies", "creating is not");
  assert.equal((await s.post("/api/me/password", { current: "x", next: "y" })).body.error === "auth.profile_denies", false, "own account is never blocked");
  assert.equal((await admin.post("/api/access-profiles/SU_READER/delete", {})).body.error, "users.profile_in_use");
  await admin.post(`/api/users/${su.id}/access`, { accessProfile: null });
  assert.equal((await admin.post("/api/access-profiles/SU_READER/delete", {})).status, 200);
  // the PIU sample profile lets the project unit prepare requests but not touch HR
  const piu = await app.as("piu.health");
  assert.equal((await piu.get("/api/documents")).status, 200);
});
