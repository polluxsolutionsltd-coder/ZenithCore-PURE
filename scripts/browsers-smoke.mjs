// GS 1.5.7: cross-browser and mobile check. The same short journey runs in the three browser engines
// – Chromium (Chrome, Edge), Firefox (Gecko) and WebKit (Safari) – and on phone screens (iPhone in
// WebKit, Android in Chromium), in Arabic (right to left) and English:
//   sign in, inbox, a new payment request form, the request list, the service desk, sign out;
//   the public portal without signing in.
// Fails on any page error, on a screen that does not render, or on content wider than the screen.
// Usage: node scripts/browsers-smoke.mjs [baseUrl] [screenshotDir]   (CI job "browsers")
import { chromium, firefox, webkit, devices } from "playwright";
import fs from "node:fs";

const BASE = process.argv[2] ?? "http://localhost:8080";
const OUT = process.argv[3] ?? "e2e-shots-browsers";
const PW = process.env.DEMO_PASSWORD ?? "Demo@2027";
fs.mkdirSync(OUT, { recursive: true });

const RUNS = [
  { name: "chromium-desktop", engine: chromium, ctx: { viewport: { width: 1366, height: 860 } } },
  { name: "firefox-desktop", engine: firefox, ctx: { viewport: { width: 1366, height: 860 } } },
  { name: "webkit-desktop", engine: webkit, ctx: { viewport: { width: 1366, height: 860 } } },
  { name: "iphone-webkit", engine: webkit, ctx: { ...devices["iPhone 13"] } },
  { name: "android-chromium", engine: chromium, ctx: { ...devices["Pixel 7"] } },
];
const only = process.env.BROWSERS?.split(",");
let failures = 0;

for (const run of RUNS.filter(r => !only || only.includes(r.name))) {
  for (const lang of ["ar", "en"]) {
    const label = `${run.name}-${lang}`;
    const browser = await run.engine.launch();
    const ctx = await browser.newContext(run.ctx);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(String(e)));
    const shot = name => page.screenshot({ path: `${OUT}/${label}-${name}.png`, fullPage: false });
    const fits = async where => {
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 2) throw new Error(`${where}: content is ${over}px wider than the screen`);
    };
    try {
      await page.goto(BASE + "/#/inbox");
      await page.evaluate(l => { localStorage.clear(); localStorage.setItem("zc.lang", l); }, lang);
      await page.reload();
      await page.locator("input[autocomplete=username]").fill("su.health");
      await page.locator("input[type=password]").fill(PW);
      if ((await page.getAttribute("html", "dir")) !== (lang === "ar" ? "rtl" : "ltr")) throw new Error("page direction");
      await shot("login");
      await page.locator("form button.btn.primary").click();
      await page.waitForSelector("header.top");
      for (const hash of ["/inbox", "/documents/new", "/documents", "/servicedesk"]) {
        await page.goto(BASE + "/#" + hash);
        await page.waitForSelector("main h1");
        await fits(hash);
        await shot(hash.replace(/\W+/g, "-").replace(/^-|-$/g, ""));
      }
      await page.evaluate(() => localStorage.removeItem("zc.token"));
      await page.goto(BASE + "/#/public");
      await page.reload();
      await page.waitForSelector("main h1, h1");
      await shot("public");
      if (errors.length) throw new Error("page errors: " + errors.join(" | "));
      console.log(`✓ ${label}`);
    } catch (e) {
      failures++;
      console.error(`✗ ${label}: ${e.message}`);
      await shot("failure").catch(() => undefined);
    } finally { await browser.close(); }
  }
}
if (failures) { console.error(`${failures} browser runs failed`); process.exit(1); }
console.log(`Cross-browser check passed: screenshots in ${OUT}`);
