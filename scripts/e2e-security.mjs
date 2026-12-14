// Browser rehearsal – security (fresh seed).
// The administrator sets up two-step sign-in with an authenticator app: QR code, code
// confirmed, recovery codes shown once (English); signs in again with the password and the
// 6-digit code (Arabic); the sign-in policy is changed so financial controllers must use it,
// and a controller is held on the set-up page until it is done (French); the access review
// with its flags, and the auditor's read-only view (English, Arabic).
// The rehearsal computes codes itself from the key shown on screen, as a phone app would.
// Usage: node scripts/e2e-security.mjs [baseUrl] [screenshotDir]
import { chromium } from "playwright";
import crypto from "node:crypto";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-security";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

/** RFC 6238 code for a base32 key at a 30-second step. */
function totp(secret, step = Math.floor(Date.now() / 30_000)) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "")) bits += A.indexOf(ch).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", e => errors.push(String(e)));
let n = 0;
const shot = async name => { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: `${OUT}/${String(++n).padStart(2, "0")}-${name}.png`, fullPage: true }); };
async function password(user, lang) {
  await page.goto(BASE + "/#/inbox");
  await page.evaluate(l => { for (const k of ["zc.token", "zc.mustChange", "zc.mustEnroll"]) localStorage.removeItem(k); localStorage.setItem("zc.lang", l); }, lang);
  await page.reload();
  await page.locator("input[autocomplete=username]").fill(user);
  await page.locator("input[type=password]").fill(PW);
  await page.locator("form button.btn.primary").click();
}
async function login(user, lang) { await password(user, lang); await page.waitForSelector("header.top"); }
const go = async hash => { await page.goto(BASE + "/#" + hash); await page.reload(); await page.waitForSelector("main h1"); };
const api = (path, body) => page.evaluate(async ([p, b]) => {
  const r = await fetch(p, { method: b ? "POST" : "GET", headers: { "content-type": "application/json", authorization: `Bearer ${localStorage.getItem("zc.token")}` }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json() };
}, [path, body]);

// 1. The administrator sets up two-step sign-in (English)
await login("admin", "en");
await go("/security");
await page.waitForSelector("[data-testid=my-security]");
await shot("my-security-off");
await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
await page.waitForSelector("[data-testid=mfa-setup] svg.qr");
const secret = (await page.getByTestId("mfa-secret").textContent()).trim();
await shot("setup-qr");
const enrolStep = Math.floor(Date.now() / 30_000);
await page.getByRole("textbox", { name: "Code", exact: true }).fill(totp(secret, enrolStep));
await page.getByRole("button", { name: "Confirm" }).click();
await page.waitForSelector("[data-testid=recovery-codes] li");
if ((await page.locator("[data-testid=recovery-codes] li").count()) !== 10) throw new Error("expected 10 recovery codes");
await shot("recovery-codes");

// 2. Signing in again takes the password and a code (Arabic)
await password("admin", "ar");
await page.waitForSelector("[data-testid=second-step]");
await shot("second-step-ar");
await page.locator("[data-testid=second-step] input").fill(totp(secret, enrolStep + 1));
await page.locator("[data-testid=second-step] button.btn.primary").click();
await page.waitForSelector("header.top");
await go("/security");
await page.waitForSelector("[data-testid=my-security] .chip.ok");
await shot("my-security-on-ar");

// 3. Policy: financial controllers must use two-step sign-in; a controller is held at set-up (French)
const today = new Date().toISOString().slice(0, 10);
const set = await api("/api/rules", { key: "SECURITY", scope: null, value: { passwordMinLength: 10, passwordHistory: 5, passwordMaxAgeDays: 0, mfaRequiredRoles: ["FIN_CONTROLLER"] }, effectiveFrom: today, note: "Rehearsal: financial controllers must use two-step sign-in" });
if (set.status !== 200) throw new Error(JSON.stringify(set.body));
await login("fc.health", "fr");
await page.waitForSelector("text=Votre rôle exige la connexion en deux étapes");
await shot("forced-enrolment-fr");
await page.getByRole("button", { name: "Configurer la connexion en deux étapes" }).click();
const fcSecret = (await page.getByTestId("mfa-secret").textContent()).trim();
await page.getByRole("textbox", { name: "Code", exact: true }).fill(totp(fcSecret));
await page.getByRole("button", { name: "Confirmer" }).click();
await page.waitForSelector("[data-testid=recovery-codes] li");
await page.getByRole("button", { name: "Continuer" }).click();
await page.waitForSelector("text=Votre rôle exige la connexion en deux étapes", { state: "detached" });
await page.waitForSelector("main h1");
await shot("enrolled-inbox-fr");

// 4. The access review (English), then the auditor's view (Arabic)
await login("auditor.cofc", "en"); // the auditor has not set up two-step sign-in: password only
await go("/security");
await page.getByRole("tab", { name: "Access review" }).click();
await page.waitForSelector("[data-testid=access-review] tbody tr");
await shot("access-review-en");
await page.getByLabel("Only accounts that need attention").check();
await shot("access-review-flagged");
await login("auditor.cofc", "ar");
await go("/security");
await page.getByRole("tab", { name: "مراجعة الصلاحيات" }).click();
await page.waitForSelector("[data-testid=access-review] tbody tr");
if (await page.getByRole("button", { name: "إعادة ضبط الخطوتين" }).count()) throw new Error("the auditor must not reset two-step sign-in");
await shot("access-review-auditor-ar");

await browser.close();
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`security rehearsal passed: ${n} screenshots in ${OUT}`);
