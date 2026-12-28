// Browser tests of the shared web app (headless Chromium, Playwright):
// dashboard and navigation, Discovery in a plain browser, then with the
// local agent a real scan of loopback addresses through the screen, saved
// results, Refresh, Stop, Clear, theme, PWA files. Screenshots for the
// verification report go to OUT_DIR. Usage: node web-ui.mjs OUT_DIR
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";

// The local agent, started and stopped by the test to check that the page
// finds it by itself and notices when it goes away.
let agent = null;
async function startAgent() {
  agent = spawn(process.execPath, ["backend/netadmin-agent.mjs", "serve"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch("http://127.0.0.1:47123/api/health")).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the local agent did not start");
}
function stopAgent() { agent?.kill(); agent = null; }

const OUT = process.argv[2] ?? "build/web-ui";
mkdirSync(OUT, { recursive: true });
const BASE = "http://localhost:8080/";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

const browser = await chromium.launch();
const cspErrors = [];
async function page(viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => check(`no page error: ${e.message}`, false));
  p.on("console", (m) => { if (/Content Security Policy/.test(m.text())) cspErrors.push(m.text().slice(0, 160)); });
  return p;
}
// Poll with page.evaluate: the app's CSP forbids eval, which waitForFunction's polling needs.
async function until(p, fn, timeout = 15000, arg = null) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await p.evaluate(fn, arg)) return;
    if (Date.now() > end) throw new Error(`timed out after ${timeout} ms waiting for ${fn.toString().slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const ready = (p) => until(p, () => document.documentElement.dataset.ready === "1");
const message = (p, re, timeout) => until(p, (src) => new RegExp(src).test(document.getElementById("scan-message")?.textContent ?? ""), timeout, re);

try {
  // ---- dashboard, phone size
  let p = await page({ width: 412, height: 915 });
  const t0 = Date.now();
  await p.goto(BASE);
  await ready(p);
  const startMs = Date.now() - t0;
  const info = await p.evaluate(() => ({ core: window.__netadmin.core?.info, test: window.__netadmin.selftest, load: window.__netadmin.coreLoadMs, bytes: window.__netadmin.core?.bytes, host: window.__netadmin.host.kind }));
  check("app starts and the WASM core loads", info.core?.version === "0.4.0", `start ${startMs} ms, core load ${info.load?.toFixed(1)} ms, ${info.bytes} bytes`);
  check("core self-test passes", info.test && info.test.passed === info.test.total, `${info.test?.passed}/${info.test?.total}`);
  check("v0.4.0 core is built without Topology", info.core?.topology === false);
  check("plain browser host", info.host === "browser");
  check("status card says Ready", (await p.textContent("#status-card")).includes("Ready"));
  check("nine module cards", (await p.locator(".module-card").count()) === 9);
  check("only Discovery works, the other eight are Planned", (await p.locator(".module-card.planned").count()) === 8);
  check("Topology card is Planned for v0.5.0", (await p.locator("#module-topology.planned").count()) === 1 && (await p.textContent("#module-topology")).includes("Planned for v0.5.0"));
  await p.screenshot({ path: `${OUT}/web-01-dashboard-phone.png`, fullPage: false });

  // ---- drawer and every module page
  await p.click("#menu-button");
  check("menu drawer opens", await p.isVisible("#drawer"));
  await p.screenshot({ path: `${OUT}/web-02-menu-drawer.png` });
  await p.click("#drawer a[href='#/m/inventory']");
  check("placeholder page from the drawer", (await p.locator("#placeholder-inventory").count()) === 1 && (await p.textContent("#placeholder-inventory")).includes("Planned for v0.6.0"));
  for (const id of ["topology", "inventory", "diagnostics", "remote", "services", "resources", "vpn", "settings"]) {
    await p.goto(`${BASE}#/m/${id}`);
    const ok = await p.locator(`#placeholder-${id}`).count();
    await p.click("#back-button");
    const back = await p.locator("#status-card").count();
    check(`module ${id} opens and Back returns`, ok === 1 && back === 1);
  }

  // ---- Discovery without the agent
  await p.goto(`${BASE}#/m/discovery`);
  await p.waitForSelector("#agent-connect");
  check("plain browser says it cannot scan", (await p.textContent("#network-card")).includes("cannot scan"));
  check("Start Scan is disabled in a plain browser", await p.isDisabled("#start-scan"));
  await p.screenshot({ path: `${OUT}/web-03a-discovery-browser.png`, fullPage: true });
  await p.close();

  // ---- with the local agent
  p = await page({ width: 412, height: 915 });
  await p.goto(`${BASE}#/m/discovery`);
  await ready(p);
  check("no agent yet: the page says it is looking for the server", (await p.textContent("#network-card")).includes("Looking for the server"));
  const a0 = Date.now();
  await startAgent();
  await until(p, () => window.__netadmin.host.kind === "agent", 10000);
  await p.waitForSelector("#network-select:not([disabled])", { timeout: 10000 });
  check("finds the local agent by itself, no button pressed", (await p.evaluate(() => window.__netadmin.host.kind)) === "agent", `${Date.now() - a0} ms after the agent started`);
  check("networks card lists this computer's networks", (await p.locator(".net-row").count()) >= 1);
  await p.fill("#range-input", "8.8.8.0/24");
  check("public range refused as you type", (await p.textContent("#range-check")).includes("Only private"));
  await p.fill("#range-input", "10.0.0.0/16");
  check("too large range refused", (await p.textContent("#range-check")).includes("at most 1024"));
  await p.fill("#range-input", "127.0.0.1-127.0.0.8");
  check("valid range described", (await p.textContent("#range-check")).includes("8 addresses: 127.0.0.1 to 127.0.0.8"));
  check("Start disabled until the box is ticked", await p.isDisabled("#start-scan"));
  await p.check("#auth-checkbox");
  check("Start enabled after ticking", !(await p.isDisabled("#start-scan")));
  await p.screenshot({ path: `${OUT}/web-03-discovery-agent.png`, fullPage: true });
  const s0 = Date.now();
  await p.click("#start-scan");
  await message(p, "complete|stopped", 60000);
  const scanMs = Date.now() - s0;
  const msg = await p.textContent("#scan-message");
  check("scan through the screen completes", msg.includes("Scan complete") && msg.includes("Results saved"), `${msg} in ${scanMs} ms`);
  const cards = await p.locator(".device").count();
  check("device cards shown", cards >= 1, `${cards} devices`);
  check("each device shows its fields", (await p.textContent(".device")).includes("Detected by"));
  await p.click("#methods-toggle");
  check("how results were obtained", (await p.locator("#methods li").count()) >= 3);
  await p.screenshot({ path: `${OUT}/web-04-results-phone.png`, fullPage: true });

  // navigate away and back while a scan runs; then Stop
  await p.fill("#range-input", "127.0.0.1-127.0.0.200");
  await p.click("#start-scan");
  await p.click("#back-button");
  await p.goto(`${BASE}#/m/inventory`);
  await p.goto(`${BASE}#/m/discovery`);
  check("scan keeps running across navigation", !(await p.isDisabled("#stop-scan")));
  const st = Date.now();
  await p.click("#stop-scan");
  await message(p, "stopped", 5000);
  check("Stop ends the scan quickly", Date.now() - st < 2000, `${Date.now() - st} ms`);

  // a full scan again so the saved result is a complete one (the stopped scan replaced it)
  await p.fill("#range-input", "127.0.0.1-127.0.0.8");
  await p.click("#start-scan");
  await message(p, "Scan complete", 60000);

  // saved result after a reload, Refresh, Clear
  await p.reload();
  await ready(p);
  await p.waitForSelector("#saved-header", { timeout: 10000 });
  check("saved result shown after reload", (await p.textContent("#saved-header")).includes("Saved results from"));
  await p.check("#auth-checkbox");
  await p.click("#refresh");
  await message(p, "Refresh (complete|stopped)", 60000);
  check("Refresh re-checks the listed devices", (await p.textContent("#scan-message")).includes("Refresh complete"));
  await p.click("#clear-saved");
  check("Clear saved results empties the list", (await p.textContent("#results-body")).includes("No results yet"));

  // the agent stops: the page goes back to view-only, then reconnects by itself
  stopAgent();
  await until(p, () => window.__netadmin.host.kind === "browser", 10000);
  check("goes back to view-only when the agent stops", (await p.textContent("#network-card")).includes("server stopped"));
  await startAgent();
  await until(p, () => window.__netadmin.host.kind === "agent", 10000);
  check("reconnects by itself when the agent is back", (await p.evaluate(() => window.__netadmin.host.kind)) === "agent");

  // dark theme and tablet size
  await p.click("#more-button");
  await p.click("[data-theme-pick=dark]");
  check("dark theme applies", (await p.evaluate(() => document.documentElement.dataset.theme)) === "dark");
  await p.goto(`${BASE}#/`);
  await p.screenshot({ path: `${OUT}/web-05-dashboard-dark.png` });
  await p.close();

  p = await page({ width: 1280, height: 800 });
  await p.goto(`${BASE}#/m/discovery`);
  await ready(p);
  check("side module list on a wide screen", await p.isVisible("#sidenav"));
  await p.screenshot({ path: `${OUT}/web-06-discovery-tablet.png` });

  // PWA files
  const man = await (await p.request.get(`${BASE}manifest.webmanifest`)).json();
  check("PWA manifest with 192 and 512 px icons", man.icons.some((i) => i.sizes === "192x192") && man.icons.some((i) => i.sizes === "512x512"));
  const sw = await p.evaluate(() => Promise.race([navigator.serviceWorker.ready.then((r) => !!r.active), new Promise((ok) => setTimeout(() => ok(false), 10000))]));
  check("service worker registered for offline use", sw);
  await p.close();
  check("nothing on the pages breaks the Content Security Policy", cspErrors.length === 0, cspErrors[0] ?? "");
} catch (e) {
  check(`test run: ${e.message}`, false);
  try {
    for (const pg of browser.contexts().flatMap((c) => c.pages())) {
      console.log("DIAG", JSON.stringify(await pg.evaluate(async () => {
        const perm = {};
        for (const name of ["loopback-network", "local-network", "local-network-access"]) {
          try { perm[name] = (await navigator.permissions.query({ name })).state; } catch (err) { perm[name] = `throws ${err.name}`; }
        }
        let health = null;
        try { health = await (await fetch("http://127.0.0.1:47123/api/health")).json(); } catch (err) { health = `fetch failed: ${err.message}`; }
        const a = window.__netadmin;
        return { url: location.href, hidden: document.hidden, host: a?.host?.kind, state: a?.agentState, error: a?.agentError, perm, health };
      })));
    }
  } catch (d) { console.log("DIAG failed", d.message); }
} finally {
  stopAgent();
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} browser checks passed`);
writeFileSync(`${OUT}/web-ui-report.json`, JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
