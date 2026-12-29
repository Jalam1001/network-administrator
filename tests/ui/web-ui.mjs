// Browser tests of the shared web app (headless Chromium, Playwright):
// dashboard and navigation, Discovery in a plain browser, then with the
// local agent a real scan of loopback addresses through the screen, saved
// results, Refresh, Stop, Clear, theme, PWA files. Screenshots for the
// verification report go to OUT_DIR. The test serves the web app itself
// (DIST on port 8080) and, to check that a kept copy is replaced, switches
// to NEXT_DIST, the same app stamped with another build id.
// Usage: node web-ui.mjs OUT_DIR DIST NEXT_DIST
import { chromium } from "playwright";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

let site = null;
async function serveSite(dir) {
  site?.kill();
  await new Promise((r) => setTimeout(r, 300));
  site = spawn(process.execPath, ["tests/ui/serve.mjs", dir, "8080"], { stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch("http://localhost:8080/build.json", { cache: "no-store" })).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`could not serve ${dir}`);
}
const DIST = process.argv[3] ?? "dist";
const NEXT_DIST = process.argv[4] ?? null;
await serveSite(DIST);

const OUT = process.argv[2] ?? "build/web-ui";
mkdirSync(OUT, { recursive: true });
const BASE = "http://localhost:8080/";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

const browser = await chromium.launch();

// Another device using a phone server on the network: the address box, the
// certificate the browser does not know yet, the pairing code, a scan, the
// saved pairing, Forget, and the page the phone serves itself. A stand-in
// (lan-mock.mjs) plays the phone; LanServerTest and the emulator runs test the real one.
async function lanChecks() {
  stopAgent();
  const { execFileSync } = await import("node:child_process");
  const dir = `${OUT}/lan-cert`;
  mkdirSync(dir, { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", `${dir}/key.pem`, "-out", `${dir}/cert.pem`,
    "-days", "2", "-subj", "/CN=Network Administrator phone server", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const backing = spawn(process.execPath, ["backend/netadmin-agent.mjs", "serve", "--port", "47199"], { stdio: "ignore" });
  const mock = spawn(process.execPath, ["tests/ui/lan-mock.mjs", `${dir}/cert.pem`, `${dir}/key.pem`, DIST, "47124", "http://127.0.0.1:47199", "314159"], { stdio: "ignore" });
  try {
    await new Promise((r) => setTimeout(r, 1200));
    // 1. The browser does not trust the phone's certificate yet.
    let ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
    let p = await ctx.newPage();
    p.on("pageerror", (e) => check(`no page error: ${e.message}`, false));
    p.on("console", (m) => { if (/Content Security Policy/.test(m.text())) cspErrors.push(m.text().slice(0, 160)); });
    await p.goto(`${BASE}#/m/discovery`);
    await ready(p);
    check("network: the page has the phone server address box and code box", (await p.locator("#lan-address").count()) === 1 && (await p.locator("#lan-code").count()) === 1);
    await p.fill("#lan-address", "127.0.0.1");
    await p.fill("#lan-code", "314159");
    await p.click("#lan-connect");
    await until(p, () => !!document.getElementById("lan-error"), 15000);
    const untrusted = await p.textContent("#lan-error");
    check("network: before the browser trusts the phone's certificate, the page says how (open the address, check the fingerprint, Proceed)",
      /trust the phone's certificate/.test(untrusted) && (await p.getAttribute("#lan-open", "href")) === "https://127.0.0.1:47124/", untrusted.slice(0, 120));
    await p.screenshot({ path: `${OUT}/web-09-lan-untrusted.png`, fullPage: true });
    await ctx.close();
    // 2. After the user chose to trust it (here: the browser context accepts the test certificate).
    ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, ignoreHTTPSErrors: true });
    p = await ctx.newPage();
    p.on("pageerror", (e) => check(`no page error: ${e.message}`, false));
    p.on("console", (m) => { if (/Content Security Policy/.test(m.text())) cspErrors.push(m.text().slice(0, 160)); });
    await p.goto(`${BASE}#/m/discovery`);
    await ready(p);
    await p.fill("#lan-address", "127.0.0.1:47124");
    await p.fill("#lan-code", "000000");
    await p.click("#lan-connect");
    await until(p, () => /not right/.test(document.getElementById("lan-error")?.textContent ?? ""), 15000);
    check("network: a wrong pairing code is refused and the page says so", true);
    await p.fill("#lan-code", "314159");
    await p.click("#lan-connect");
    await until(p, () => window.__netadmin.host.lan === true, 15000);
    check("network: the right code pairs and the page connects to the phone server", (await p.locator(".net-row").count()) >= 1);
    await p.fill("#range-input", "127.0.0.1-127.0.0.4");
    await p.check("#auth-checkbox");
    await p.click("#start-scan");
    await message(p, "Scan complete", 60000);
    check("network: a scan runs through the phone server", (await p.textContent("#scan-message")).includes("Scan complete"));
    // A busy phone answers health slowly (4 s here): the page must not take that for a stopped server.
    await p.evaluate(() => fetch("https://127.0.0.1:47124/api/test-slow-health?ms=4000").then((r) => r.json()));
    await new Promise((r) => setTimeout(r, 12000));
    check("network: a slow answer from a busy phone is not taken for a stopped server", (await p.evaluate(() => window.__netadmin.host.lan === true)));
    await p.evaluate(() => fetch("https://127.0.0.1:47124/api/test-slow-health?ms=0").then((r) => r.json()));
    await p.screenshot({ path: `${OUT}/web-10-lan-connected.png`, fullPage: true });
    await p.reload();
    await ready(p);
    await until(p, () => window.__netadmin.host.lan === true, 15000);
    check("network: the next visit connects to the paired phone by itself", true);
    await p.click("#more-button");
    check("network: the menu names the phone server", (await p.textContent("#overflow")).includes("https://127.0.0.1:47124"));
    await p.click('[data-action="lan-forget"]');
    await until(p, () => window.__netadmin.host.kind === "browser" && !localStorage.getItem("netadmin.v1.lanServer"), 5000);
    check("network: Forget this phone server goes back to view-only and drops the pairing", true);
    await ctx.close();
    // 3. The page the phone serves itself: the address is already filled in.
    ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, ignoreHTTPSErrors: true });
    p = await ctx.newPage();
    p.on("pageerror", (e) => check(`no page error: ${e.message}`, false));
    p.on("console", (m) => { if (/Content Security Policy/.test(m.text())) cspErrors.push(m.text().slice(0, 160)); });
    await p.goto("https://127.0.0.1:47124/#/m/discovery");
    await ready(p);
    check("network: the page served by the phone fills in its own address", (await p.inputValue("#lan-address")) === "127.0.0.1:47124");
    const card = await p.textContent("#network-card");
    check("network: the page served by the phone shows only pairing, not the Start or Download the server buttons",
      (await p.locator("#start-server, #download-server, #agent-connect").count()) === 0 && card.includes("comes from the phone"));
    await p.screenshot({ path: `${OUT}/web-11-lan-phone-page.png`, fullPage: true });
    await p.fill("#lan-code", "314159");
    await p.click("#lan-connect");
    await until(p, () => window.__netadmin.host.lan === true, 15000);
    check("network: a second browser pairs with the same code (it stays until the app gives a new one)", true);
    await ctx.close();
  } finally {
    mock.kill();
    backing.kill();
  }
}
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
    // The page may be loading (or reloading itself) right now: try again.
    try { if (await p.evaluate(fn, arg)) return; } catch (e) { if (!/context was destroyed|navigat|detached|closed|reload/i.test(e.message)) throw e; }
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

  // A new build replaces the copy the browser kept (the service worker's cache).
  await p.goto(`${BASE}#/`);
  await p.waitForSelector("#status-card");
  const build0 = (await p.textContent("#page-sub")).match(/build (\S+)/)?.[1];
  check("header shows the build id", !!build0 && build0 !== "dev", build0);
  if (NEXT_DIST) {
    const next = JSON.parse(readFileSync(`${NEXT_DIST}/build.json`, "utf8"));
    await serveSite(NEXT_DIST);
    await p.reload(); // the person opens the page again
    const t0 = Date.now();
    const ok = await until(p, (b) => document.getElementById("page-sub")?.textContent.includes(`build ${b}`), 15000, next.build).then(() => true).catch((e) => { console.log(`DIAG new build: ${e.message.split("\n")[0]}`); return false; });
    check("a new build replaces the kept copy on the next visit, by itself", ok, `${build0} to ${next.build} in ${Date.now() - t0} ms`);
    await serveSite(DIST);
  }
  await p.close();

  // A phone browser with no server running: the page offers to download the server, asks first, then Start opens the app.
  stopAgent();
  const phone = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2,
    userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" });
  p = await phone.newPage();
  p.on("pageerror", (e) => check(`no page error: ${e.message}`, false));
  await p.goto(`${BASE}#/m/discovery`);
  await ready(p);
  check("phone browser: offers Download the server and Start the server, no terminal steps",
    (await p.locator("#download-server").count()) === 1 && (await p.locator("#start-server").count()) === 1 && !(await p.textContent("#network-card")).includes("terminal"));
  const href = await p.getAttribute("#start-server", "href");
  check("Start the server opens the app's server, with the APK download as the fallback",
    href.startsWith("intent://server/start#Intent;scheme=netadmin;package=io.github.jalam1001.netadmin;S.browser_fallback_url=https%3A%2F%2Fgithub.com%2FJalam1001%2Fnetwork-administrator%2Fraw%2Fapk-drop%2Fnetwork-administrator-v") && href.endsWith(";end"), href);
  await p.click("#download-server");
  check("Download the server asks first", (await p.locator("#download-ask").count()) === 1 && (await p.textContent("#download-ask")).includes("Download the Network Administrator app?"));
  const dl = await p.getAttribute("#download-yes", "href");
  check("Download points at the tested APK", /^https:\/\/github\.com\/Jalam1001\/network-administrator\/raw\/apk-drop\/network-administrator-v[\d.]+-test\.apk$/.test(dl), dl);
  await p.screenshot({ path: `${OUT}/web-07-phone-download-ask.png`, fullPage: true });
  await p.click("#download-no");
  check("Not now goes back without downloading", (await p.locator("#download-ask").count()) === 0);
  await p.screenshot({ path: `${OUT}/web-08-phone-start.png`, fullPage: true });
  await phone.close();
  await lanChecks();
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
  site?.kill();
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} browser checks passed`);
writeFileSync(`${OUT}/web-ui-report.json`, JSON.stringify(results, null, 2));
process.exit(failed ? 1 : 0);
