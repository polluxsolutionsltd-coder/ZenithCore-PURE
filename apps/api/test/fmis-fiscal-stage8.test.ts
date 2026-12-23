/**
 * Stage 8 – fiscal reporting (FP 7): daily and periodic reports, monthly reports, funds and commitment reports by
 * type of sub-warrant (authorized, recovered, offset), vendor and contract reports, analytics with slicers, and the
 * Transparency Portal's open data and IATI file. Runs on the SAMPLE fiscal activity.
 */
process.env.SEED_FISCAL_SAMPLE = "1";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
const { startApp } = await import("./helpers.js");

let app: Awaited<ReturnType<typeof startApp>>;
before(async () => { app = await startApp(); });
after(async () => { await app.stop(); });

const Y = new Date().getFullYear(), M = new Date().getMonth() + 1, Q = Math.floor((M - 1) / 3) + 1;
const today = new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const q = async (sql: string, v: any[] = []) => (await (await import("../src/db/index.js")).db().query(sql, v)).rows;
const rep = async (user: string, r: string, qs = "") => (await (await app.as(user)).get(`/api/fiscal/reports/${r}${qs ? `?${qs}` : ""}`));
const tot = (s: any) => s.rows.find((r: any) => r._kind === "total");

test("daily and periodic: progressive by region, watch list, receipts into the TSA, financial resources, five working days", async () => {
  const d = addDays(today, -1);
  const p = (await rep("treasury.hq", "progressive", `date=${d}`)).body.sections[0];
  const regions = p.rows.filter((r: any) => !r._kind);
  assert.ok(regions.some((r: any) => r.code === "DAM") && regions.some((r: any) => r.code === "ALE"));
  assert.equal(tot(p).rev_ytd, Math.round(regions.reduce((s: number, r: any) => s + r.rev_ytd, 0) * 100) / 100);
  const book = (await q(`SELECT SUM(amount)::float8 AS n FROM revenue_entries WHERE value_date BETWEEN $1 AND $2`, [`${Y}-01-01`, d]))[0].n;
  assert.equal(tot(p).rev_ytd, Math.round(book * 100) / 100, "year to date from the revenue book");
  const v = p.rows.find((r: any) => r._kind === "note");
  assert.equal(v.variance, Math.round((v.rev_ytd - v.exp_ytd) * 100) / 100);
  assert.ok(tot(p).rev_ytd >= tot(p).rev_prev);

  const hq = await app.as("treasury.hq");
  assert.equal((await hq.post("/api/fiscal/watchlist", { code: "REV:77" })).body.error, "fiscal.unknown_watch_code");
  assert.equal((await hq.post("/api/fiscal/watchlist", { code: "1201" })).body.error, "fiscal.invalid_watch_code");
  assert.equal((await hq.post("/api/fiscal/watchlist", { code: "REV:1401" })).status, 200);
  assert.equal((await (await app.as("gl.mof")).post("/api/fiscal/watchlist", { code: "REV:1501" })).status, 403);
  const w = (await rep("treasury.hq", "watchlist", `date=${d}`)).body.sections[0];
  assert.deepEqual(w.rows.filter((r: any) => !r._kind).map((r: any) => r.code), ["EXP:2111", "EXP:2221", "REV:1101", "REV:1201", "REV:1401"]);

  const t = (await rep("treasury.hq", "tsa_direct", `date=${d}`)).body.sections[0];
  assert.deepEqual(t.rows.filter((r: any) => !r._kind).map((r: any) => r.item), ["LOANS_ML", "LOANS_ST", "GRANTS"]);
  assert.ok(t.rows[0].ytd > 0, "the year's loan disbursements");

  const res = (await rep("treasury.hq", "resources", `date=${d}`)).body.sections;
  const it = (k: string) => res[0].rows.find((r: any) => r.item === k).amount;
  assert.equal(it("free_resources"), Math.round((it("tsa_now") - it("unspent_warrants")) * 100) / 100);
  assert.ok(res[1].rows.find((r: any) => r.item === "tax_daily_avg").amount > 0);

  const f = (await rep("treasury.hq", "five_day", `date=${d}`)).body;
  assert.equal(f.params.days.length, 5);
  assert.deepEqual(f.sections.map((s: any) => s.key), ["five_regions", "five_watch", "five_tsa", "resources", "statistics"]);
  assert.equal((await rep("min.health", "five_day")).status, 403);
});

test("monthly: expenditure summary, state revenue, revenue summary, comparison with last year (codes mapped), SGFO and financing, functional", async () => {
  const m = M > 1 ? M - 1 : 1;
  const es = (await rep("treasury.hq", "expenditure_summary", `year=${Y}&month=${m}`)).body.sections[0];
  const paid = (await q(`SELECT SUM(debit - credit)::float8 AS n FROM ledger_entries WHERE account LIKE 'EXP:%' AND budget_line_id IS NOT NULL AND source <> 'year_end' AND value_date BETWEEN $1 AND $2`,
    [`${Y}-01-01`, new Date(Date.UTC(Y, m, 0)).toISOString().slice(0, 10)]))[0].n;
  assert.equal(tot(es).paid_ytd, Math.round(paid * 100) / 100);
  assert.ok(es.rows.some((r: any) => r._kind === "group" && r.level === "unit") && es.rows.some((r: any) => r._kind === "group" && r.level === "programme"));
  const mine = (await rep("min.health", "expenditure_summary", `year=${Y}&month=${m}`)).body.sections[0];
  assert.ok(mine.rows.filter((r: any) => !r._kind).every((r: any) => r.code.startsWith("0203-")), "a ministry sees its own lines");

  const sr2 = (await rep("cashier.damascus", "state_revenue", `year=${Y}&month=${m}`)).body.sections[0];
  const t = tot(sr2);
  assert.equal(t.ytd_total, Math.round((t.ytd_central + t.ytd_local) * 100) / 100);
  const ti = sr2.rows.find((r: any) => r.code === "1201" && !r._kind);
  assert.equal(ti.plan_total, ti.plan_central + ti.plan_local);
  assert.equal(Math.round(ti.plan_local / ti.plan_total * 100), 20, "income tax: 20% to the governorates");

  const rs = (await rep("treasury.hq", "revenue_summary", `year=${Y}&month=${M}`)).body.sections[0];
  const it = rs.rows.find((r: any) => r.code === "1201" && !r._kind);
  assert.ok(it.revised > it.approved, "income tax plan revised upwards");
  assert.ok(it.refunds_ytd > 0);
  assert.equal(it.net_ytd, Math.round((it.coll_ytd - it.refunds_ytd) * 100) / 100);

  const cmp = (await rep("treasury.hq", "revenue_comparison", `year=${Y}&month=${m}&scope=state`)).body.sections[0];
  const fees = cmp.rows.find((r: any) => r.code === "1401");
  assert.deepEqual([fees.previous_code, fees.mapped, fees.previous > 0], ["1402", true, true], "the changed code is paired with last year's");
  const central = (await rep("treasury.hq", "revenue_comparison", `year=${Y}&month=${m}&scope=central`)).body.sections[0];
  assert.ok(tot(central).current < tot(cmp).current);

  const s = (await rep("treasury.hq", "sgfo", `year=${Y}&month=${m}`)).body;
  const chk = s.sections.find((x: any) => x.key === "sgfo_check");
  assert.deepEqual([tot(chk).month, tot(chk).ytd], [0, 0], "balance and financing reconcile");
  const fin = (await rep("treasury.hq", "financing", `year=${Y}&month=${m}`)).body.sections[0];
  assert.ok(fin.rows.find((r: any) => r.item === "DOM_BONDS").ytd > 0, "treasury bonds as domestic borrowing");
  assert.ok(fin.rows.find((r: any) => r.item === "FOR_IFI").ytd > 0);

  const fn = (await rep("treasury.hq", "functional", `year=${Y}&month=${m}`)).body.sections[0];
  const divs = fn.rows.filter((r: any) => r._kind === "subtotal" && r._level === 0);
  assert.equal(Math.round(divs.reduce((x: number, r: any) => x + r.budget, 0)), Math.round(tot(fn).budget));
  assert.ok(fn.rows.some((r: any) => r._kind === "group" && r._level === 1 && r.code === "07.3"));
});

test("funds by type of sub-warrant – authorized, recovered, offset – and the distribution of warrants and sub-warrants", async () => {
  await q("UPDATE budget_lines SET released = 0, warranted = 0 WHERE id = '0410-05-2211'");
  const mof = await app.as("budget.mof"), tre = await app.as("treasury.hq"), edu = await app.as("min.education"), dep = await app.as("dep.education");
  const w = await mof.post("/api/warrants", { ministryId: "MIN-0410", quarter: Q, lines: [{ lineId: "0410-05-2212", amount: 2_000_000 }, { lineId: "0410-05-2211", amount: 500_000 }] });
  assert.equal((await tre.post(`/api/warrants/${w.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const sw = await edu.post("/api/sub-warrants", { tier: 2, month: M, recipientId: "SU-0410-05", lines: [{ lineId: "0410-05-2212", amount: 1_500_000 }] });
  await dep.post(`/api/sub-warrants/${sw.body.id}/decision`, { decision: "approve" });
  // an offset must net to zero and have two sides
  const bad = await edu.post("/api/sub-warrants", { tier: 2, kind: "OFFSET", month: M, recipientId: "SU-0410-05", note: "Move funds to fuel for generators", lines: [{ lineId: "0410-05-2212", amount: -300_000 }, { lineId: "0410-05-2211", amount: 200_000 }] });
  assert.ok(bad.body.details.errors.some((e: any) => e.code === "funds.offset_not_balanced"));
  const off = await edu.post("/api/sub-warrants", { tier: 2, kind: "OFFSET", month: M, recipientId: "SU-0410-05", note: "Move funds to fuel for generators", lines: [{ lineId: "0410-05-2212", amount: -300_000 }, { lineId: "0410-05-2211", amount: 300_000 }] });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.match(off.body.ref, /^SWO-/);
  assert.equal((await dep.post(`/api/sub-warrants/${off.body.id}/decision`, { decision: "approve" })).body.status, "APPROVED");
  const wd = await edu.post("/api/sub-warrants", { tier: 2, kind: "WITHDRAWAL", month: M, recipientId: "SU-0410-05", note: "Recovered for the school heating programme", lines: [{ lineId: "0410-05-2212", amount: 200_000 }] });
  await dep.post(`/api/sub-warrants/${wd.body.id}/decision`, { decision: "approve" });
  assert.deepEqual((await q("SELECT id, released::float8 AS r FROM budget_lines WHERE id IN ('0410-05-2211','0410-05-2212') ORDER BY id")).map((r: any) => r.r), [300_000, 1_000_000]);

  const fp = (await rep("min.education", "funds_position", `year=${Y}`)).body.sections[0];
  const l12 = fp.rows.find((r: any) => r.code === "0410-05-2212"), l11 = fp.rows.find((r: any) => r.code === "0410-05-2211");
  assert.deepEqual([l12.authorized, l12.recovered, l12.offset, l12.allocation], [1_500_000, 200_000, -300_000, 1_000_000]);
  assert.deepEqual([l11.offset, l11.allocation], [300_000, 300_000]);
  const fm = (await rep("su.education", "funds_movement", `year=${Y}&month=${M}`)).body;
  const r12 = fm.sections[0].rows.find((r: any) => r.code === "0410-05-2212");
  assert.deepEqual([r12.auth_month, r12.rec_month, r12.off_month, r12.alloc_ytd], [1_500_000, 200_000, -300_000, 1_000_000]);
  assert.equal(fm.params.unit, "SU-0410-05");
  assert.equal((await rep("su.health", "funds_movement", `year=${Y}&unit=SU-0410-05`)).body.params.unit, "SU-0203-01", "a unit sees its own");

  const wdist = (await rep("min.education", "warrant_distribution", `ref=${w.body.ref}`)).body.sections[0];
  const d12 = wdist.rows.find((r: any) => r.code === "0410-05-2212");
  assert.deepEqual([d12.warranted, d12.sub_warranted, d12.balance], [2_000_000, 1_000_000, 1_000_000]);
  const sdist = (await rep("min.education", "subwarrant_distribution", `ref=${sw.body.ref}`)).body.sections[0];
  assert.equal(sdist.rows[0].allocated, 1_500_000);
  const list = (await rep("min.education", "warrant_listing", `year=${Y}&level=sub`)).body.sections[0];
  assert.ok(list.rows.some((r: any) => r.ref === off.body.ref && r.kind === "OFFSET"));
  const det = (await rep("min.education", "warrant_listing", `level=sub&ref=${off.body.ref}`)).body.sections[0];
  assert.deepEqual(det.rows.filter((r: any) => !r._kind).map((r: any) => r.amount).sort(), [-300_000, 300_000]);
  assert.equal((await rep("min.health", "warrant_listing", `level=warrant&ref=${w.body.ref}`)).status, 403);

  const pc = (await rep("su.education", "period_commitments", `from=${Y}-01-01&to=${today}`)).body;
  assert.ok(pc.sections[1].rows.some((r: any) => r._kind === "group" && r.code === off.body.ref));
  const pb = (await rep("su.education", "plan_balance", `year=${Y}`)).body.sections[0];
  assert.equal(pb.rows.find((r: any) => r.code === "0410-05-2212").sub_warrants, 1_000_000);
});

test("commitments, payables, vendors and contracts", async () => {
  const os = (await rep("treasury.hq", "outstanding_summary", `year=${Y}`)).body.sections[0];
  assert.ok(os.rows.some((r: any) => r._kind === "group" && r.level === "institution"));
  assert.equal(tot(os).outstanding, Math.round(os.rows.filter((r: any) => !r._kind).reduce((s: number, r: any) => s + r.outstanding, 0) * 100) / 100);
  const reg = (await rep("treasury.hq", "outstanding_summary", `year=${Y}&governorate=ALE`)).body.sections[0];
  assert.equal(tot(reg).label, "region:ALE");
  const ps = (await rep("su.health", "payables_summary", `year=${Y - 1}`)).body.sections[0];
  assert.ok(ps.rows.some((r: any) => r.accepted > 0));
  const vl = (await rep("treasury.hq", "vendor_listing", "from=&to=")).body.sections[0];
  assert.ok(vl.rows.length >= 1 && "address" in vl.rows[0]);
  const first = vl.rows[0].ref;
  assert.deepEqual((await rep("treasury.hq", "vendor_listing", `from=${first}&to=${first}`)).body.sections[0].rows.map((r: any) => r.ref), [first]);
  const vh = (await rep("treasury.hq", "vendor_history", "")).body.sections[0];
  assert.ok(vh.rows.some((r: any) => r.kind === "COMMITMENT") && vh.rows.some((r: any) => r._kind === "subtotal"));
  const cf = (await rep("treasury.hq", "contracted_funds", `year=${Y}`)).body.sections[0];
  assert.ok(cf.rows.every((r: any) => r._kind || r.code));
  const cs = (await rep("treasury.hq", "contract_summary", "")).body.sections[0];
  assert.ok(tot(cs).contracts >= 1);
  // downloads keep the layout: headings and totals are labelled
  const r = await fetch(`${app.base}/api/fiscal/reports/outstanding_summary?year=${Y}&format=csv`, { headers: { authorization: `Bearer ${await token("treasury.hq")}` } });
  const csv = await r.text();
  assert.match(csv.split("\n")[0], /kind,code,name,committed,paid,outstanding/);
  assert.match(csv, /\nsubtotal,/);
});

async function token(user: string) {
  const r = await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password: "pw" }) });
  return (await r.json()).token;
}

test("analytics with slicers for every module, scoped to the user", async () => {
  const hq = await app.as("treasury.hq");
  const ds = (await hq.get("/api/analytics")).body.map((d: any) => d.key);
  for (const k of ["budget", "revenue", "expenditure", "commitments", "procurement", "contracts", "payroll", "staff", "pensions", "debt", "assets", "cash"]) assert.ok(ds.includes(k), k);
  const rev = (await hq.get(`/api/analytics/revenue?by=governorate&by2=category&filters=${encodeURIComponent(JSON.stringify({ year: [String(Y)] }))}`)).body;
  assert.ok(rev.rows.length >= 4 && rev.slicers.governorate.includes("DAM") && rev.names.governorate.DAM.en === "Damascus");
  const only = (await hq.get(`/api/analytics/revenue?by=category&filters=${encodeURIComponent(JSON.stringify({ year: [String(Y)], governorate: ["ALE"] }))}`)).body;
  assert.ok(only.totals.net < rev.totals.net);
  const mh = await app.as("min.health");
  const b = (await mh.get("/api/analytics/budget?by=ministry")).body;
  assert.deepEqual(b.rows.map((r: any) => r.ministry), ["MIN-0203"]);
  assert.equal((await mh.get("/api/analytics/debt")).status, 403);
});

test("Transparency Portal: open data by BC-CoA segment, regions for the map, IATI file, indicators – no sign-in", async () => {
  const o = await (await fetch(`${app.base}/api/public/open-data?dataset=budget&by=economic&year=${Y}`)).json();
  assert.ok(o.rows.length > 1 && o.totals.allotment > 0 && o.measures.includes("paid"));
  const fn = await (await fetch(`${app.base}/api/public/open-data?dataset=budget&by=function&by2=governorate&year=${Y}`)).json();
  assert.equal(fn.by2, "governorate");
  const xml = await (await fetch(`${app.base}/api/public/open-data?dataset=revenue&by=category&year=${Y}&format=xml`)).text();
  assert.match(xml, /<\?xml/);
  assert.equal((await fetch(`${app.base}/api/public/open-data?dataset=budget&format=pdf`)).status, 400);
  assert.equal((await fetch(`${app.base}/api/public/open-data?dataset=payroll`)).status, 400, "only the published datasets");
  const reg = await (await fetch(`${app.base}/api/public/regions?year=${Y}`)).json();
  assert.equal(reg.regions.length, 14);
  assert.ok(reg.regions.find((r: any) => r.code === "DAM").revenue > 0);
  const iati = await (await fetch(`${app.base}/api/public/iati.xml`)).text();
  assert.match(iati, /<iati-activities version="2.03"/);
  assert.match(iati, /<iati-identifier>SY-MOF-LN-RDF-0101<\/iati-identifier>/);
  assert.match(iati, /<transaction-type code="1"\/>/);
  const ind = await (await fetch(`${app.base}/api/public/indicators`)).json();
  assert.ok(ind.length >= 7 && !("source" in ind[0]));
});
