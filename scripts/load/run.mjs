// Load test: virtual users of every role working the system at once, then the heavy
// national jobs timed one by one. Writes results.json and results.md to the output folder.
//
// Usage: node scripts/load/run.mjs [baseUrl] [outDir]
//   USERS=1000  virtual users (signed in, each with its own session)
//   DURATION=300  seconds of steady load after the ramp-up
//   THINK=8000  mean pause between a user's actions, in ms (a real user pauses far longer)
//   BATCH=1  also time the national jobs (payroll, reports, audit check)
import fs from "node:fs";
import { performance } from "node:perf_hooks";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "load-results";
const USERS = Number(process.env.USERS ?? 1000);
const DURATION = Number(process.env.DURATION ?? 300) * 1000;
const THINK = Number(process.env.THINK ?? 8000);
const RAMP = Number(process.env.RAMP ?? 60) * 1000;
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
const BATCH = process.env.BATCH !== "0";
fs.mkdirSync(OUT, { recursive: true });

/* ---------- measurement ---------- */
const stats = new Map(); // label -> { ms: [], errors, conflicts, codes }
const rec = (label, ms, status) => {
  let s = stats.get(label);
  if (!s) stats.set(label, s = { ms: [], errors: 0, conflicts: 0, codes: {} });
  s.ms.push(ms);
  if (status >= 500 || status === 0) s.errors++;
  else if (status === 409 || status === 423) s.conflicts++;
  else if (status >= 400) s.codes[status] = (s.codes[status] ?? 0) + 1;
};
const pct = (a, p) => a.length ? a[Math.min(a.length - 1, Math.floor(p / 100 * a.length))] : 0;
async function call(label, method, path, token, body, timeoutMs = 60_000) {
  const t = performance.now();
  let status = 0, json = null;
  try {
    const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    status = r.status;
    const text = await r.text();
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  } catch { status = 0; }
  if (label) rec(label, performance.now() - t, status);
  return { status, body: json };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const think = () => sleep(-Math.log(1 - Math.random()) * THINK);
const pick = a => a[Math.floor(Math.random() * a.length)];

/* ---------- IBAN for synthetic suppliers ---------- */
function iban(bban) {
  const s = bban + "SY00";
  let rem = 0;
  for (const ch of s) for (const d of (/\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55))) rem = (rem * 10 + Number(d)) % 97;
  return "SY" + String(98 - rem).padStart(2, "0") + bban;
}

/* ---------- who works ---------- */
const admin = (await call(null, "POST", "/api/auth/login", null, { username: "admin", password: PW })).body?.token;
if (!admin) throw new Error("admin sign-in failed: is the API running on " + BASE + "?");
const people = (await call(null, "GET", "/api/users", admin)).body.filter(u => u.active !== false);
const byRole = r => people.filter(u => u.role === r).map(u => u.username);
// share of the virtual users per role, roughly as in a ministry of finance network
const MIX = [["SPENDING_UNIT", 0.62], ["MINISTRY_APPROVER", 0.12], ["FIN_CONTROLLER", 0.05], ["REGIONAL_TREASURY", 0.12], ["TREASURY_HQ", 0.05], ["AUDITOR", 0.02], ["ADMIN", 0.02]];
const plan = [];
for (const [role, share] of MIX) {
  const pool = byRole(role);
  for (let i = 0; i < Math.round(USERS * share) && pool.length; i++) plan.push({ role, username: pool[i % pool.length] });
}
console.log(`${people.length} accounts; ${plan.length} virtual users; think time ${THINK} ms; ${DURATION / 1000} s steady after ${RAMP / 1000} s ramp-up`);

/* ---------- what each role does ---------- */
const ACT = { MINISTRY_APPROVER: ["approve", "doc.approve"], FIN_CONTROLLER: ["grant_visa", "doc.visa"], REGIONAL_TREASURY: ["approve", "doc.approve_rto"], TREASURY_HQ: ["authorise", "doc.authorise"] };
async function work(v, until) {
  // only spending units load their lines (the request form), as in the web application
  const lines = v.role === "SPENDING_UNIT" ? (await call("budget.lines", "GET", "/api/budget-lines", v.token)).body ?? [] : [];
  while (performance.now() < until) {
    await think();
    if (performance.now() >= until) break;
    await call("notifications", "GET", "/api/notifications", v.token);
    if (v.role === "SPENDING_UNIT") {
      const r = Math.random();
      if (r < 0.45 && lines.length) {
        const line = pick(lines);
        const c = await call("doc.create", "POST", "/api/documents", v.token, { budgetLineId: line.id, supplierName: `Load supplier ${Math.floor(Math.random() * 500)}`, supplierIban: iban("0040" + String(Math.floor(Math.random() * 1e12)).padStart(18, "0")), description: "Load-test payment request", amount: 50_000 + Math.floor(Math.random() * 900_000) });
        if (c.status === 200) await call("doc.submit", "POST", `/api/documents/${c.body.id}/submit`, v.token, { version: 1 });
      } else if (r < 0.75) {
        const mine = (await call("doc.list", "GET", "/api/documents?scope=mine", v.token)).body ?? [];
        if (mine.length) await call("doc.view", "GET", `/api/documents/${pick(mine).id}`, v.token);
      } else await call("report.execution", "GET", "/api/reports/budget-execution", v.token);
    } else if (ACT[v.role]) {
      const inbox = (await call("inbox", "GET", "/api/documents?scope=inbox", v.token)).body ?? [];
      if (inbox.length) {
        const d = pick(inbox.slice(0, 20));
        await call("doc.view", "GET", `/api/documents/${d.id}`, v.token);
        await call(ACT[v.role][1], "POST", `/api/documents/${d.id}/actions/${ACT[v.role][0]}`, v.token, { version: d.version });
      }
      if (v.role === "TREASURY_HQ" && Math.random() < 0.1) await call("releases.position", "GET", "/api/releases/position?ministry=MIN-0410", v.token);
      if (v.role === "MINISTRY_APPROVER" && Math.random() < 0.2) await call("report.execution", "GET", "/api/reports/budget-execution", v.token);
    } else {
      const from = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
      if (Math.random() < 0.5) await call("audit.search", "GET", `/api/audit/search?action=document.&from=${from}&limit=200`, v.token);
      else await call("audit.list", "GET", "/api/audit?entity=document", v.token);
    }
  }
}

/* ---------- run ---------- */
const t0 = performance.now();
const until = t0 + RAMP + DURATION;
const sample = setInterval(() => {
  const done = [...stats.values()].reduce((s, x) => s + x.ms.length, 0);
  process.stdout.write(`\r${((performance.now() - t0) / 1000).toFixed(0)} s · ${done} requests`);
}, 5000);
let steadyFrom = 0;
await Promise.all(plan.map(async (v, i) => {
  await sleep((i / plan.length) * RAMP);
  const l = await call("login", "POST", "/api/auth/login", null, { username: v.username, password: PW });
  v.token = l.body?.token;
  if (!v.token) return;
  await work(v, until);
}));
clearInterval(sample);
const wall = (performance.now() - t0) / 1000;
steadyFrom = RAMP / 1000;

/* ---------- report ---------- */
const jobs = [];
function report() {
  const rows = [...stats.entries()].filter(([l]) => l !== "job").map(([label, s]) => {
    const a = [...s.ms].sort((x, y) => x - y);
    return { label, count: a.length, p50: +pct(a, 50).toFixed(0), p95: +pct(a, 95).toFixed(0), p99: +pct(a, 99).toFixed(0), max: +(a.at(-1) ?? 0).toFixed(0), errors: s.errors, conflicts: s.conflicts, other4xx: s.codes };
  }).sort((a, b) => b.count - a.count);
  const total = rows.reduce((s, r) => s + r.count, 0), errors = rows.reduce((s, r) => s + r.errors, 0);
  const all = [...stats.entries()].filter(([l]) => l !== "job").flatMap(([, s]) => s.ms).sort((x, y) => x - y);
  const result = { at: new Date().toISOString(), base: BASE, users: plan.length, thinkMs: THINK, rampS: RAMP / 1000, steadyS: DURATION / 1000, wallS: +wall.toFixed(0), requests: total, perSecond: +(total / wall).toFixed(1), errors, errorRate: total ? errors / total : 0, p50: +pct(all, 50).toFixed(0), p95: +pct(all, 95).toFixed(0), p99: +pct(all, 99).toFixed(0), endpoints: rows, jobs };
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(result, null, 2));
  const md = [
    `# Load test – ${result.at.slice(0, 16).replace("T", " ")} UTC`, "",
    `${plan.length} virtual users, mean think time ${THINK / 1000} s, ${RAMP / 1000} s ramp-up then ${DURATION / 1000} s steady (${result.wallS} s in all).`, "",
    `**${total.toLocaleString("en")} requests, ${result.perSecond} per second; ${errors} server errors or time-outs (${(result.errorRate * 100).toFixed(2)} %); all requests p50 ${result.p50} ms, p95 ${result.p95} ms, p99 ${result.p99} ms.**`, "",
    "| Action | Requests | p50 ms | p95 ms | p99 ms | max ms | Errors | Conflicts |", "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...rows.map(r => `| ${r.label} | ${r.count} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.max} | ${r.errors} | ${r.conflicts} |`),
    ...(jobs.length ? ["", "| National job | Seconds | Result |", "|---|---:|---|", ...jobs.map(j => `| ${j.name} | ${j.seconds} | ${j.status === 200 ? j.note : `HTTP ${j.status || "time-out"} ${j.note}`} |`)] : []),
  ].join("\n");
  fs.writeFileSync(`${OUT}/results.md`, md + "\n");
  return { md, errors, total };
}
report();

/* ---------- national jobs, one at a time ---------- */
async function job(name, fn) {
  const t = performance.now();
  const r = await fn();
  jobs.push({ name, seconds: +((performance.now() - t) / 1000).toFixed(2), status: r.status, note: r.note ?? "" });
  console.log(`\n${name}: ${jobs.at(-1).seconds} s (HTTP ${r.status}) ${r.note ?? ""}`);
}
const JOB_MS = 15 * 60_000;
const tok = async u => (await call(null, "POST", "/api/auth/login", null, { username: u, password: PW }, JOB_MS)).body?.token;
if (BATCH) {
  const [hq, hr, aud, gl] = [await tok("treasury.hq"), await tok("hr.mof"), await tok("auditor.cofc"), await tok("gl.mof")];
  const period = new Date().toISOString().slice(0, 7);
  await job("Payroll: Ministry of Education, whole month", async () => { const r = await call(null, "POST", "/api/payroll/runs", hr, { period, ministryId: "MIN-0410" }, JOB_MS); return { status: r.status, note: r.body?.employees ? `${r.body.employees.toLocaleString("en")} paid, ${r.body.excluded.toLocaleString("en")} excluded` : JSON.stringify(r.body).slice(0, 120) }; });
  await job("Payroll: Ministry of Health, whole month", async () => { const r = await call(null, "POST", "/api/payroll/runs", hr, { period, ministryId: "MIN-0203" }, JOB_MS); return { status: r.status, note: r.body?.employees ? `${r.body.employees.toLocaleString("en")} paid` : JSON.stringify(r.body).slice(0, 120) }; });
  await job("Budget execution report, whole state (Treasury HQ)", async () => { const r = await call(null, "GET", "/api/reports/budget-execution", hq, undefined, JOB_MS); return { status: r.status, note: Array.isArray(r.body) ? `${r.body.length.toLocaleString("en")} lines` : "" }; });
  await job("Trial balance, year to date", async () => { const r = await call(null, "GET", "/api/ledger/trial-balance", gl, undefined, JOB_MS); return { status: r.status }; });
  await job("Cash statement (IPSAS cash basis)", async () => { const r = await call(null, "GET", "/api/statements/cash", gl, undefined, JOB_MS); return { status: r.status }; });
  await job("Budget versus actual statement", async () => { const r = await call(null, "GET", "/api/statements/budget", gl, undefined, JOB_MS); return { status: r.status }; });
  await job("Payments report, last 30 days", async () => { const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10); const r = await call(null, "GET", `/api/reports/payments?from=${from}&to=${to}`, hq, undefined, JOB_MS); return { status: r.status, note: Array.isArray(r.body) ? `${r.body.length.toLocaleString("en")} payments` : "" }; });
  await job("Audit trail integrity check, whole chain", async () => { const r = await call(null, "GET", "/api/audit/verify", aud, undefined, JOB_MS); return { status: r.status, note: r.body ? `${r.body.valid ? "valid" : "BROKEN"}, ${Number(r.body.entries).toLocaleString("en")} entries` : "" }; });
}

const { md, errors, total } = report();
console.log("\n\n" + md);
process.exit(errors / Math.max(1, total) > 0.01 ? 1 : 0);
