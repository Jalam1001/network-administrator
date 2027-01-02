// Browser tests of the shared web app (headless Chromium, Playwright):
// dashboard and navigation, Discovery in a plain browser, then with the
// local agent a real scan of loopback addresses through the screen, saved
// results, Refresh, Stop, Clear, theme, PWA files. Screenshots for the
// verification report go to OUT_DIR. The test serves the web app itself
// (DIST on port 8080) and, to check that a kept copy is replaced, switches
// to NEXT_DIST, the same app stamped with another build id.
// Usage: node web-ui.mjs OUT_DIR DIST NEXT_DIST
import { chromium } from "playwright";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";

// The local agent, started and stopped by the test to check that the page
// finds it by itself and notices when it goes away.
let agent = null;
// The agent's trusted host keys for these tests (not the user's own).
const AGENT_HOME = mkdtempSync(`${tmpdir()}/netadmin-agent-ui-`);
async function startAgent() {
  agent = spawn(process.execPath, ["backend/netadmin-agent.mjs", "serve"], { stdio: "ignore", env: { ...process.env, NETADMIN_AGENT_HOME: AGENT_HOME } });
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
    // Diagnostics, Local speed: a download from the paired phone server, timed by the page.
    await p.goto(`${BASE}#/m/diagnostics`);
    await p.waitForSelector("#dg-setup");
    check("network: Local speed can run from a page paired with a phone server", await p.isEnabled("#dg-test-speed"));
    await p.click("#dg-test-speed");
    await p.selectOption("#dg-mb", "5");
    if (!(await p.isChecked("#dg-auth"))) await p.check("#dg-auth");
    await p.click("#dg-run");
    await p.waitForSelector("#dg-result", { timeout: 60000 });
    const sp = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics"))[0]);
    check("network: Local speed downloads 5 MB and gives Mbit/s", sp?.verdict === "pass" && sp.lines.some((l) => /Mbit\/s$/.test(l.value)), sp?.lines.map((l) => `${l.label}: ${l.value}`).join("; "));
    await p.screenshot({ path: `${OUT}/web-35-diagnostics-speed.png`, fullPage: true });
    await p.goto(`${BASE}#/m/discovery`);
    await ready(p);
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
    await until(p, () => window.__netadmin.host.kind === "browser" && !localStorage.getItem("netadmin.v1.lanServer"), 15000);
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
// Module 4: Diagnostics through the local agent, every probe to a loopback
// address: which tests show, Ping, a refused public address, Port check,
// DNS, Traceroute, Quick check, Stop, history, reports, import and links.
async function diagnosticsChecks(p) {
  await p.goto(`${BASE}#/m/diagnostics`);
  await p.waitForSelector("#dg-setup", { timeout: 10000 });
  check("Diagnostics: six tests to pick from", (await p.locator(".dg-tile").count()) === 6);
  check("Diagnostics: with the agent on a computer, Traceroute can run", await p.isEnabled("#dg-test-trace"));
  check("Diagnostics: Local speed is off on the same computer (it needs a second device)", await p.isDisabled("#dg-test-speed"));
  check("Diagnostics: an empty history says so", (await p.locator("#dg-history-empty").count()) === 1);
  await p.screenshot({ path: `${OUT}/web-30-diagnostics.png`, fullPage: true });
  const runTo = async (timeout = 60000) => {
    const before = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics") ?? "[]").length);
    await p.click("#dg-run");
    await until(p, (n) => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics") ?? "[]").length > n && !document.getElementById("dg-stop"), timeout, before);
    await p.waitForSelector("#dg-result");
    return p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics"))[0]);
  };
  const auth = async () => { if (!(await p.isChecked("#dg-auth"))) await p.check("#dg-auth"); };
  // Ping 127.0.0.1, five probes
  await p.click("#dg-test-ping");
  await p.selectOption("#dg-target", "typed");
  check("Diagnostics: typing an address survives the keyboard making the page shorter", await keyboardSafe(p, ["dg-typed"]));
  await p.fill("#dg-typed", "127.0.0.1");
  await p.selectOption("#dg-count", "5");
  await auth();
  const t0 = Date.now();
  await p.click("#dg-run");
  await p.waitForSelector("#dg-progress", { timeout: 5000 });
  check("Diagnostics: a running test shows its progress and a Stop button", (await p.locator("#dg-stop").count()) === 1);
  await until(p, () => !document.getElementById("dg-stop"), 30000);
  let r = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics"))[0]);
  check("Diagnostics: Ping 127.0.0.1 answers 5 of 5", r?.verdict === "pass" && r.stats?.received === 5, r?.summary);
  check("Diagnostics: one probe a second", Date.now() - t0 >= 4000, `${Date.now() - t0} ms for 5 probes`);
  check("Diagnostics: the result shows loss, latency and jitter", /0% lost/.test(await p.textContent("#dg-summary")) && (await p.textContent("#dg-result")).includes("jitter"));
  check("Diagnostics: one bar per probe", (await p.locator(".dg-spark rect").count()) === 5);
  check("Diagnostics: a ping result is local only, nothing inferred", r?.scope === "local" && !r.lines.some((l) => l.tag === "inferred"));
  await p.screenshot({ path: `${OUT}/web-31-diagnostics-ping.png`, fullPage: true });
  // A public address is refused before anything is sent.
  await p.fill("#dg-typed", "8.8.8.8");
  await p.click("#dg-run");
  await until(p, () => /strictly local/.test(document.getElementById("dg-message")?.textContent ?? ""), 15000);
  const n1 = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics")).length);
  check("Diagnostics: a public address is refused (strictly local) and nothing is run", n1 === 1);
  // Port check: the agent's own port is open, port 1 is closed.
  await p.click("#dg-test-port");
  await p.selectOption("#dg-target", "typed");
  await p.fill("#dg-typed", "127.0.0.1");
  await p.fill("#dg-ports", "47123, 1");
  r = await runTo();
  const line = (l) => r.lines.find((x) => x.label === l)?.value ?? "";
  check("Diagnostics: Port check finds 47123 open and 1 closed", /^Open/.test(line("Port 47123")) && /^Closed/.test(line("Port 1")), `${line("Port 47123")}; ${line("Port 1")}`);
  await p.screenshot({ path: `${OUT}/web-32-diagnostics-ports.png`, fullPage: true });
  // DNS lookup: asks only a local DNS server.
  await p.click("#dg-test-dns");
  const servers = await p.$$eval("#dg-server option", (o) => o.map((x) => [x.value, x.textContent]).filter((x) => x[0]));
  const local = (ip) => /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
  check("Diagnostics: the DNS server list holds this device's DNS servers, any on the internet marked so", servers.every(([ip, t]) => local(ip) || /on the internet/.test(t)), servers.map((x) => x[1]).join("; ") || "none on this machine");
  if (servers.length) {
    await p.fill("#dg-name", "localhost");
    r = await runTo(20000);
    check("Diagnostics: DNS lookup gives a result from this device's DNS server", !!r && r.lines.some((l) => l.label === "DNS server"), r?.summary);
  } else {
    await p.fill("#dg-name", "localhost");
    await p.click("#dg-run");
    await until(p, () => (document.getElementById("dg-message")?.textContent ?? "").length > 0, 15000);
    check("Diagnostics: with no local DNS server, DNS lookup says so", /DNS server/.test(await p.textContent("#dg-message")));
  }
  // Traceroute through the agent
  await p.click("#dg-test-trace");
  await p.selectOption("#dg-target", "typed");
  await p.fill("#dg-typed", "127.0.0.1");
  r = await runTo(90000);
  check("Diagnostics: Traceroute runs on the computer, or says the tool is missing", r?.verdict === "pass" || /not installed/.test(JSON.stringify(r?.lines ?? [])), r?.summary);
  // Quick check with its internet checks (the default): the screen says what leaves the network.
  await p.click("#dg-test-quick");
  check("Diagnostics: Quick check says the DNS and internet checks leave the local network", await p.isChecked("#dg-inet") && /leave your local network/.test(await p.textContent("#dg-inet-note")));
  r = await runTo(30000);
  let inet = r?.lines.find((l) => l.label === "Internet");
  check("Diagnostics: Quick check covers this device, the gateway, DNS and the internet", ["This device's network", "Gateway", "DNS server", "Internet"].every((x) => r?.lines.some((l) => l.label === x)), r?.lines.map((l) => `${l.label}: ${l.value}`).join("; "));
  check("Diagnostics: the internet line comes from a real connection or says why not", !!inet && (["Works", "No connection", "Reachable", "Partly reachable"].includes(inet.value) ? inet.tag === "verified" : inet.tag !== "verified"), inet ? `${inet.value} (${inet.tag}): ${inet.note}` : "no internet line");
  // Internet checks off: local only, the internet line is never verified.
  await p.uncheck("#dg-inet");
  check("Diagnostics: with the internet checks off the screen says only the local network is checked", /Only the local network/.test(await p.textContent("#dg-inet-note")));
  r = await runTo(30000);
  inet = r?.lines.find((l) => l.label === "Internet");
  check("Diagnostics: internet checks off: no connection to the internet, the line not verified", r?.lines.every((l) => !/port 443/.test(l.note ?? "")) && (!inet || inet.tag !== "verified"), inet ? `${inet.value} (${inet.tag})` : "no internet line");
  await p.check("#dg-inet");
  await p.screenshot({ path: `${OUT}/web-33-diagnostics-quick.png`, fullPage: true });
  // Stop
  await p.click("#dg-test-ping");
  await p.selectOption("#dg-target", "typed");
  await p.fill("#dg-typed", "127.0.0.1");
  await p.selectOption("#dg-count", "20");
  await p.click("#dg-run");
  await new Promise((x) => setTimeout(x, 1500));
  const s0 = Date.now();
  await p.click("#dg-stop");
  await until(p, () => !document.getElementById("dg-stop"), 15000);
  r = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics"))[0]);
  check("Diagnostics: Stop ends a test at once and keeps what it had", r?.verdict === "stopped" && r.stats.sent < 20 && Date.now() - s0 < 2000, `${r?.summary}, ${Date.now() - s0} ms`);
  // History, reports, import, delete
  const kept = await p.locator(".dg-row").count();
  check("Diagnostics: every finished test is in the history", kept >= 6, `${kept} results`);
  await p.locator(".dg-row").nth(kept - 1).click();
  check("Diagnostics: tapping a history row shows that result", (await p.textContent("#dg-result")).includes("Ping"));
  const rep = {};
  for (const k of ["html", "json", "csv"]) {
    await p.click("#dg-export");
    const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }), p.click(`#dgx-${k}`)]);
    const path = `${OUT}/diagnostics.${k}`;
    await dl.saveAs(path);
    rep[k] = readFileSync(path, "utf8");
    check(`Diagnostics: report as ${k.toUpperCase()} saves a file`, dl.suggestedFilename().startsWith("network-diagnostics-") && rep[k].includes("127.0.0.1"), `${dl.suggestedFilename()}, ${rep[k].length} bytes`);
  }
  check("Diagnostics: the HTML report has no scripts and says what leaves the local network", !/<script/i.test(rep.html) && /leave it/.test(rep.html));
  await p.click("#dg-delete");
  check("Diagnostics: Delete removes one result", (await p.locator(".dg-row").count()) === kept - 1);
  await p.setInputFiles("#dg-file", { name: "diag.json", mimeType: "application/json", buffer: Buffer.from(rep.json) });
  await until(p, () => /Imported/.test(document.getElementById("dg-message")?.textContent ?? ""), 15000);
  check("Diagnostics: Import brings back the deleted result and skips the others", (await p.locator(".dg-row").count()) === kept && (await p.textContent("#dg-message")).includes("1 result added"), await p.textContent("#dg-message"));
  await p.setInputFiles("#dg-file", { name: "bad.json", mimeType: "application/json", buffer: Buffer.from('{"format":"x"}') });
  await until(p, () => /Not imported/.test(document.getElementById("dg-message")?.textContent ?? ""), 15000);
  check("Diagnostics: a file that is not a Diagnostics report is refused", true);
  // Wide screen: history beside the test
  await p.setViewportSize({ width: 1280, height: 800 });
  await until(p, () => !!document.querySelector("aside.side #dg-history"), 15000);
  check("Diagnostics on a wide screen: the history beside the test", true);
  await p.screenshot({ path: `${OUT}/web-34-diagnostics-tablet.png` });
  await p.setViewportSize({ width: 412, height: 915 });
  // Links from Inventory and Topology
  await p.goto(`${BASE}#/m/inventory`);
  await p.waitForSelector("#inv-controls");
  await p.click('.inv-row:has-text("Test box")');
  await p.waitForSelector("#inv-diagnose");
  await p.click("#inv-diagnose");
  await p.waitForSelector("#dg-setup");
  check("Inventory: Diagnose opens Ping with that device picked", (await p.getAttribute("#dg-test-ping", "aria-pressed")) === "true"
    && ((await p.inputValue("#dg-target")) === "127.0.0.3" || (await p.inputValue("#dg-typed").catch(() => "")) === "127.0.0.3"));
  await p.goto(`${BASE}#/m/topology`);
  await p.waitForSelector("#map-view [data-node]", { timeout: 10000 });
  await p.locator("#map-view [data-node]").nth(1).click();
  await p.waitForSelector("#open-diagnostics", { timeout: 10000 });
  const href = await p.getAttribute("#open-diagnostics", "href");
  check("Topology: a device's details have a Diagnose link to that device", /^#\/m\/diagnostics\?net=.+&ip=\d+\.\d+\.\d+\.\d+$/.test(href ?? ""), href);
  // Clear all
  await p.goto(`${BASE}#/m/diagnostics`);
  await p.waitForSelector("#dg-history");
  await p.click("#dg-export");
  await p.click("#dgx-clear");
  await p.click("#dgc-ok");
  check("Diagnostics: Delete all results empties the history after asking", (await p.locator("#dg-history-empty").count()) === 1);
}
// Module 2: the map from the saved scan, details, zoom, list, snapshots,
// exports, import, comparison with marks, Refresh, themes and tablet layout.
// Module 5: Remote Administration through the local agent, against the test
// SSH server (scripts/ssh-fixture.sh on 127.0.0.1:2222). No other machine is reached.
const FIXTURE_PW = process.env.FIXTURE_PASSWORD ?? "fixture-Pass-2026";
async function remoteChecks(p) {
  const up = await new Promise((r) => { const s = net.connect(2222, "127.0.0.1"); s.on("connect", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
  if (!up) { check("Remote Administration: test SSH server running (sh scripts/ssh-fixture.sh start)", !process.env.CI, "not running, remote checks skipped"); return; }
  await p.goto(`${BASE}#/m/remote`);
  await p.waitForSelector("#rm-hosts", { timeout: 10000 });
  check("Remote: through the agent, says so and that it keeps no passwords", (await p.textContent("#rm-via")).includes("Computer agent") && (await p.textContent("#rm-secrets")).includes("keeps no passwords"));
  check("Remote: no hosts yet", (await p.textContent("#rm-hosts")).includes("No hosts saved yet"));
  await p.click("#rm-add");
  check("Remote: agent logins are this computer's keys or a password asked each time",
    JSON.stringify(await p.$$eval("#fm-login option", (o) => o.map((x) => x.value))) === JSON.stringify(["agentKeys", "password"]));
  // A phone's keyboard makes the page shorter while you type. That must not redraw the
  // form and take the focus away (Javed, 31 Dec: "The keyboard comes up but goes out again").
  check("Remote: typing in every Add host box survives the keyboard making the page shorter", await keyboardSafe(p, ["fm-name", "fm-address", "fm-port", "fm-user"]));
  await p.fill("#fm-name", "Fixture");
  await p.fill("#fm-address", "8.8.8.8");
  await p.fill("#fm-user", "netadmin-test");
  await p.selectOption("#fm-login", "password");
  await p.click("#fm-save");
  check("Remote: an address on the internet is refused", (await p.textContent("#fe-address")).includes("local network"));
  await p.fill("#fm-address", "127.0.0.1");
  await p.fill("#fm-port", "2222");
  await p.click("#fm-save");
  await p.waitForSelector("#rm-host");
  check("Remote: host saved, no password field for the agent", (await p.textContent("#host-title")) === "Fixture" && !(await p.evaluate(() => localStorage.getItem("netadmin.v1.remote"))).includes("password\":\""));
  // First connection: the host key is shown, then the password is asked.
  await p.click("#rm-connect");
  await p.waitForSelector("#trust-dialog", { timeout: 15000 });
  const fp = await p.textContent("#trust-dialog .rm-fp");
  check("Remote: first connection shows the host key fingerprint", /^SHA256:/.test(fp) && (!process.env.FIXTURE_FP || fp === process.env.FIXTURE_FP), fp);
  await p.screenshot({ path: `${OUT}/web-40-remote-trust.png` });
  await p.click("#tr-ok");
  await p.waitForSelector("#password-dialog", { timeout: 15000 });
  check("Remote: the agent asks for the password each time, no Remember box", (await p.locator("#pw-remember").count()) === 0);
  await p.fill("#pw-pass", "wrong-password");
  await p.click("#pw-ok");
  await p.waitForSelector("#password-dialog .bad", { timeout: 20000 });
  check("Remote: a wrong password is refused and asked again", true);
  await p.fill("#pw-pass", FIXTURE_PW);
  await p.click("#pw-ok");
  await p.waitForSelector("#rm-screen", { timeout: 20000 });
  await until(p, () => /\$\s*$/m.test(document.getElementById("rm-screen")?.textContent ?? ""), 15000).catch(() => {});
  await p.focus("#rm-input");
  await p.keyboard.type("echo $((6*7))-from-the-page");
  await p.keyboard.press("Enter");
  const got = await until(p, () => /42-from-the-page/.test(document.getElementById("rm-screen")?.textContent ?? ""), 15000).then(() => true).catch(() => false);
  check("Remote: terminal runs what is typed and shows the answer", got, (await p.textContent("#rm-screen")).slice(-120));
  await p.click('[data-key="Tab"]');
  check("Remote: extra keys row (Esc, Tab, Ctrl, arrows)", (await p.locator(".rm-keys .key").count()) === 10);
  await p.screenshot({ path: `${OUT}/web-41-remote-terminal.png`, fullPage: true });
  // Files
  await p.click("#tab-files");
  await until(p, () => !!document.querySelector(".rm-file") || /bad/.test(document.getElementById("fl-message")?.className ?? ""), 20000);
  check("Remote Files: opens in the user's home folder", (await p.textContent("#fl-path")) === "/home/netadmin-test", await p.textContent("#fl-path"));
  await p.click('.rm-open:text-is("files")');
  await until(p, () => document.getElementById("fl-path")?.textContent.endsWith("/files") && !!document.querySelector(".rm-file"), 15000);
  check("Remote Files: folders open, files listed with size and date", (await p.textContent("#rm-files")).includes("hello.txt") && (await p.textContent("#rm-files")).includes("sub dir"));
  await p.setInputFiles("#fl-file", { name: "from-page.txt", mimeType: "text/plain", buffer: Buffer.from("uploaded by the page\n") });
  await until(p, () => /Uploaded/.test(document.getElementById("fl-message")?.textContent ?? ""), 20000);
  check("Remote Files: upload", (await p.textContent("#rm-files")).includes("from-page.txt"));
  const idx = await p.$$eval(".rm-file", (rows) => rows.findIndex((r) => r.textContent.includes("from-page.txt")));
  await p.click(`[data-file="${idx}"]`);
  await p.click("#fl-delete");
  await p.waitForSelector("#confirm-dialog");
  check("Remote Files: Delete asks first", (await p.textContent("#confirm-dialog")).includes("cannot be undone"));
  await p.screenshot({ path: `${OUT}/web-42-remote-delete.png` });
  await p.click("#cf-ok");
  await until(p, () => /deleted/.test(document.getElementById("fl-message")?.textContent ?? ""), 20000);
  check("Remote Files: deleted after the yes", (await p.$$eval(".rm-file", (rows) => rows.filter((r) => r.textContent.includes("from-page.txt")).length)) === 0 && (await p.textContent("#fl-message")).includes("from-page.txt deleted"));
  // System
  await p.click("#tab-system");
  await until(p, () => !!document.querySelector("#rm-system dl"), 25000);
  const sys = await p.textContent("#rm-system");
  check("Remote System: operating system, CPU, memory and disks from the host's own commands", /Operating system/.test(sys) && /Cores/.test(sys) && /of .* \(\d+%\)/.test(sys) && sys.includes("/etc/os-release"), sys.slice(0, 160));
  await p.screenshot({ path: `${OUT}/web-43-remote-system.png`, fullPage: true });
  // Commands
  await p.click("#tab-commands");
  await p.click('[data-run="c-disk"]');
  await until(p, () => /Exit \d/.test(document.getElementById("rm-output")?.textContent ?? "") || !!document.querySelector("#rm-output .note.bad"), 25000);
  check("Remote Commands: a read-only command runs at once and shows its output", (await p.textContent("#rm-out").catch(() => "")).includes("Filesystem"), (await p.textContent("#rm-output")).slice(0, 160));
  await p.click("#cm-add");
  await p.fill("#cd-name", "Remove a test file");
  await p.fill("#cd-command", "rm -f /tmp/netadmin-ui-test");
  check("Remote Commands: the form says a changing command will ask first", (await p.textContent("#cd-risk")).includes("ask before it runs"));
  await p.click("#cd-ok");
  const runId = await p.$$eval("[data-run]", (b) => b.find((x) => x.closest(".rm-cmd").textContent.includes("Remove a test file")).dataset.run);
  await p.click(`[data-run="${runId}"]`);
  await p.waitForSelector("#confirm-dialog");
  check("Remote Commands: a command that deletes asks before it runs", (await p.textContent("#confirm-dialog")).includes("deletes files"));
  await p.click("#cf-cancel");
  check("Remote Commands: Cancel runs nothing", (await p.textContent("#rm-output h2")) === "Disk use");
  // History
  await p.click("#tab-history");
  const hist = await p.textContent("#rm-history");
  check("Remote History: connections, files, system and commands recorded", ["Host key", "Files", "System", "Command: Disk use"].every((x) => hist.includes(x)), hist.slice(0, 200));
  // A changed host key stops the connection before any login.
  const store = JSON.parse(readFileSync(`${AGENT_HOME}/known-hosts.json`, "utf8"));
  const id = Object.keys(store)[0];
  const real = { ...store[id] };
  store[id].sha256 = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  writeFileSync(`${AGENT_HOME}/known-hosts.json`, JSON.stringify(store));
  await p.click("#rm-back").catch(() => {});
  await p.click('[data-host]');
  await p.click("#rm-connect");
  await p.waitForSelector("#changed-dialog", { timeout: 15000 });
  check("Remote: a changed host key shows the red warning, Do not connect first", (await p.textContent("#changed-dialog")).includes("connection was stopped") && (await p.evaluate(() => document.activeElement?.id)) === "ch-stop");
  await p.screenshot({ path: `${OUT}/web-44-remote-key-changed.png` });
  await p.click("#ch-stop");
  await until(p, () => document.getElementById("rm-state")?.textContent === "Not connected", 15000).catch(() => {});
  check("Remote: Do not connect leaves it off", (await p.textContent("#rm-state")) === "Not connected", await p.textContent("#rm-state"));
  store[id] = real;
  writeFileSync(`${AGENT_HOME}/known-hosts.json`, JSON.stringify(store));
  // This computer's own SSH keys.
  await p.click("#rm-back").catch(() => {});
  await p.click("#rm-add");
  await p.fill("#fm-name", "Fixture by key");
  await p.fill("#fm-address", "127.0.0.1");
  await p.fill("#fm-port", "2222");
  await p.fill("#fm-user", "netadmin-test");
  await p.selectOption("#fm-login", "agentKeys");
  await p.click("#fm-test");
  if (await p.waitForSelector("#trust-dialog", { timeout: 15000 }).then(() => true).catch(() => false)) await p.click("#tr-ok");
  await until(p, () => /Connected and logged in|refused|did not/.test(document.getElementById("fm-result")?.textContent ?? ""), 20000);
  check("Remote: logging in with this computer's own SSH keys", (await p.textContent("#fm-result")).includes("Connected and logged in"), await p.textContent("#fm-result"));
  await p.click("#fm-save");
  await p.waitForSelector("#rm-back", { timeout: 10000 });
  await p.click("#rm-back");
  check("Remote: the same host can be saved again with another login", (await p.locator("[data-host]").count()) === 2 && (await p.textContent("body")).includes("Fixture by key"));
  // Exports never hold a password.
  await p.click("#rm-export");
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }), p.click("#exp-hosts")]);
  const file = await dl.path();
  const text = readFileSync(file, "utf8");
  check("Remote: hosts export has the hosts and trusted keys, no password", text.includes("netadmin-remote-hosts") && text.includes("SHA256:") && !text.includes(FIXTURE_PW));
  check("Remote: the password was never saved by the browser", !JSON.stringify(await p.evaluate(() => ({ ...localStorage }))).includes(FIXTURE_PW));
}

async function topologyChecks(p) {
  check("Discovery results have a Show in Topology button", (await p.locator("#show-topology").count()) === 1);
  await p.click("#show-topology");
  await p.waitForSelector("#map-view svg", { timeout: 10000 });
  const nodes = await p.locator("#map-view [data-node]").count();
  check("Topology: the map is drawn from the saved scan", nodes >= 2, `${nodes} nodes`);
  check("Topology: Source drop-down offers the latest scan", (await p.textContent("#topo-source")).includes("Latest scan"));
  check("Topology: legend says lines are network relationships, not cables", (await p.textContent("#topo-legend")).includes("not cables"));
  const svg = await p.innerHTML("#map-inner");
  check("Topology: no physical link is drawn (no cable, switch or access point)", !/cable|switch port|access point/i.test(svg.replace(/not cables/g, "")));
  await p.screenshot({ path: `${OUT}/web-12-topology-map.png`, fullPage: true });
  const s0 = Number(await p.getAttribute("#map-view", "data-scale"));
  await p.click("#zoom-in");
  const s1 = Number(await p.getAttribute("#map-view", "data-scale"));
  check("Topology: + zooms in", s1 > s0 * 1.2, `${s0} to ${s1}`);
  const box = await p.locator("#map-view").boundingBox();
  const tx0 = await p.evaluate(() => getComputedStyle(document.getElementById("map-inner")).transform);
  await p.mouse.move(box.x + box.width / 2, box.y + 60);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width / 2 - 80, box.y + 40, { steps: 6 });
  await p.mouse.up();
  const tx1 = await p.evaluate(() => getComputedStyle(document.getElementById("map-inner")).transform);
  check("Topology: dragging pans the zoomed map", tx0 !== tx1);
  await p.click("#zoom-fit");
  check("Topology: Fit goes back to the whole map", Math.abs(Number(await p.getAttribute("#map-view", "data-scale")) - s0) < 0.01);
  await p.locator("#map-view [data-node]").nth(1).click();
  await p.waitForSelector("#details", { timeout: 5000 });
  const det = await p.textContent("#details");
  check("Topology: tapping a device opens its details with each connection marked", det.includes("IP address") && /Verified|Inferred/.test(det));
  await p.screenshot({ path: `${OUT}/web-13-topology-details.png` });
  await p.click("#details-close");
  check("Topology: details close", (await p.locator("#details").count()) === 0);
  const before = await p.innerHTML("#map-inner");
  await p.click("#show-inferred");
  const after = await p.innerHTML("#map-inner");
  check("Topology: Show inferred routes redraws the map with the box ticked", (await p.isChecked("#show-inferred")) && after.includes("<svg"), after === before ? "no inferred route in this scan" : "inferred routes drawn");
  await p.click("#view-list");
  const rows = await p.locator(".lrow").count();
  check("Topology: List view shows the same devices", rows >= 2, `${rows} rows`);
  await p.screenshot({ path: `${OUT}/web-14-topology-list.png`, fullPage: true });
  await p.click("#view-map");
  // Snapshot: save
  await p.click("#topo-snap");
  check("Topology: Snapshot menu has Save, Open, Import and Delete", (await p.locator("#snap-menu button").count()) === 4);
  await p.screenshot({ path: `${OUT}/web-15-topology-snapshot-menu.png` });
  await p.click("#snap-save");
  await p.fill("#snap-name", "Before the test");
  await p.click("#snap-save-ok");
  await until(p, () => JSON.parse(localStorage.getItem("netadmin.v1.snapshots") ?? "[]").length === 1, 15000);
  check("Topology: Save snapshot keeps it on this device", (await p.textContent("#topo-message")).includes("saved on this device"));
  // Exports
  const exp = {};
  for (const k of ["svg", "json", "html"]) {
    await p.click("#topo-export");
    const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }), p.click(`#exp-${k}`)]);
    const path = `${OUT}/export.${k}`;
    await dl.saveAs(path);
    exp[k] = readFileSync(path, "utf8");
    check(`Topology: Export as ${k.toUpperCase()} saves a file`, dl.suggestedFilename().endsWith(`.${k}`) && exp[k].length > 200, `${dl.suggestedFilename()}, ${exp[k].length} bytes`);
  }
  check("Topology: the SVG export is a picture of the map", exp.svg.startsWith("<svg") && !exp.svg.includes("data-node"));
  check("Topology: the JSON export is a snapshot file", JSON.parse(exp.json).format === "network-administrator-topology");
  check("Topology: the HTML export has no scripts", exp.html.includes("<svg") && !/<script/i.test(exp.html));
  // A different scan, then compare it with the snapshot
  await p.goto(`${BASE}#/m/discovery`);
  await p.waitForSelector("#network-select:not([disabled])", { timeout: 10000 });
  await p.fill("#range-input", "127.0.0.1-127.0.0.12");
  await p.check("#auth-checkbox");
  await p.click("#start-scan");
  await message(p, "Scan complete", 60000);
  await p.goto(`${BASE}#/m/topology`);
  await p.waitForSelector("#map-view svg");
  await p.click("#topo-compare");
  await p.waitForSelector("#compare-summary");
  const sum = await p.textContent("#compare-summary");
  const newCount = Number(sum.match(/(\d+)New/)?.[1] ?? -1);
  check("Compare: the snapshot against the latest scan finds the new addresses", newCount === 4, sum.replace(/\s+/g, " "));
  check("Compare: says how devices are matched and that response times are not compared", (await p.textContent("#compare-list")).includes("Response times change"));
  await p.screenshot({ path: `${OUT}/web-16-compare.png`, fullPage: true });
  await p.click("#compare-map");
  await p.waitForSelector("#marks-note");
  check("Compare: Show changes on the map marks the new devices", (await p.innerHTML("#map-inner")).includes(">New<"));
  await p.screenshot({ path: `${OUT}/web-17-compare-map.png`, fullPage: true });
  await p.click("#marks-off");
  // Import the exported file
  await p.setInputFiles("#topo-file", { name: "lab-map.json", mimeType: "application/json", buffer: Buffer.from(exp.json) });
  await until(p, () => document.getElementById("topo-source")?.value === "import", 15000);
  check("Topology: Import a file shows the snapshot from the file", (await p.textContent("#topo-message")).includes("Imported lab-map.json"));
  await p.setInputFiles("#topo-file", { name: "bad.json", mimeType: "application/json", buffer: Buffer.from('{"format":"something else"}') });
  await until(p, () => /Not imported/.test(document.getElementById("topo-message")?.textContent ?? ""), 15000);
  check("Topology: a file that is not a snapshot is refused with a reason", true);
  // Open the saved snapshot from the drop-down, then delete it
  const snapId = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.snapshots"))[0].id);
  await p.selectOption("#topo-source", `snap:${snapId}`);
  check("Topology: the saved snapshot opens from the Source drop-down", (await p.locator("#map-view [data-node]").count()) === nodes);
  await p.click("#topo-snap");
  await p.click("#snap-delete");
  await p.click("#del-ok");
  await until(p, () => JSON.parse(localStorage.getItem("netadmin.v1.snapshots") ?? "[]").length === 0, 15000);
  check("Topology: Delete a snapshot removes it and goes back to the latest scan", (await p.inputValue("#topo-source")) === "latest");
  // Refresh from the map
  await p.click("#topo-refresh");
  await p.waitForSelector("#refresh-ok");
  await p.click("#refresh-ok");
  await until(p, () => /Refreshed|Not on this device/.test(document.getElementById("topo-message")?.textContent ?? ""), 60000);
  check("Topology: Refresh re-checks the listed devices and redraws", (await p.textContent("#topo-message")).includes("Refreshed"), await p.textContent("#topo-message"));
  // Dark theme, then tablet layout with the details beside the map
  await p.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await p.click("#view-list"); await p.click("#view-map");
  check("Topology: the dark theme draws a dark map", (await p.innerHTML("#map-inner")).includes('fill="#0b1220"'));
  await p.screenshot({ path: `${OUT}/web-18-topology-dark.png`, fullPage: true });
  await p.evaluate(() => { delete document.documentElement.dataset.theme; });
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click("#view-list"); await p.click("#view-map");
  await p.locator("#map-view [data-node]").nth(1).click();
  await p.waitForSelector("aside#details");
  check("Topology on a wide screen: details beside the map", await p.isVisible("aside#details"));
  await p.screenshot({ path: `${OUT}/web-19-topology-tablet.png` });
  await p.click("#details-close");
  await p.setViewportSize({ width: 412, height: 915 });
}
async function inventoryChecks(p) {
  // Every scan above was added to the inventory by itself.
  await p.goto(`${BASE}#/m/discovery`);
  await p.waitForSelector("#open-inventory", { timeout: 10000 });
  check("Discovery results have an Open in Inventory button", (await p.locator("#open-inventory").count()) === 1);
  await p.click("#open-inventory");
  await p.waitForSelector("#inv-controls", { timeout: 10000 });
  const rows = await p.locator(".inv-row").count();
  check("Inventory: every device the scans found is listed", rows >= 8, `${rows} devices`);
  check("Inventory: Open in Inventory picks that network", (await p.inputValue("#inv-network")) !== "all");
  const inv = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.inventory")));
  check("Inventory: kept on this device in the core's format", inv?.format === "network-administrator-inventory" && inv.devices.length === rows);
  const newOnes = inv.devices.filter((d) => d.isNew).length;
  check("Inventory: addresses first found by a later scan are New", newOnes >= 4, `${newOnes} new (127.0.0.9 to 127.0.0.12 came after the 1 to 8 scan)`);
  check("Inventory: a banner counts the new devices", newOnes === 0 || (await p.textContent("#inv-banner")).includes(`${newOnes} new device`));
  await p.screenshot({ path: `${OUT}/web-20-inventory.png`, fullPage: true });
  // Search
  // The stopped wide scan above may have found 127.0.0.30 and up too, so every match must contain the text.
  check("Inventory: typing in Search survives the keyboard making the page shorter", await keyboardSafe(p, ["inv-search"]));
  await p.fill("#inv-search", "127.0.0.3");
  await until(p, (n) => { const r = [...document.querySelectorAll(".inv-row")]; return r.length >= 1 && r.length < n && r.every((e) => e.textContent.includes("127.0.0.3")); }, 15000, rows);
  check("Inventory: Search finds a device by IP", true, `${await p.locator(".inv-row").count()} of ${rows} rows`);
  check("Inventory: the keyboard stays in Search while typing", await p.evaluate(() => document.activeElement?.id === "inv-search"));
  await p.fill("#inv-search", "");
  // Filter: New only
  await p.click("#inv-filter");
  await p.waitForSelector("#filter-menu");
  check("Inventory: Filter menu has status, details and kind boxes", (await p.locator("#filter-menu input[type=checkbox]").count()) >= 6);
  await p.screenshot({ path: `${OUT}/web-21-inventory-filter.png` });
  await p.check("#f-new");
  await until(p, (n) => document.querySelectorAll(".inv-row").length === n, 15000, newOnes);
  check("Inventory: ticking New shows only new devices", true, `${newOnes} rows`);
  await p.click("#f-clear");
  await p.keyboard.press("Escape");
  // Sort by IP
  await p.click("#inv-sort");
  await p.click("[data-sort=ip]");
  const ips = await p.$$eval(".inv-row .mono", (els) => els.map((e) => e.textContent).filter((t) => /^\d+\.\d+\.\d+\.\d+$/.test(t)));
  const sorted = [...ips].sort((a, b) => a.split(".").map(Number).reduce((x, y) => x * 256 + y) - b.split(".").map(Number).reduce((x, y) => x * 256 + y));
  check("Inventory: Sort by IP address orders the list", ips.join() === sorted.join(), ips.slice(0, 4).join(", "));
  // Mark as seen
  if (newOnes) {
    await p.click("#inv-mark-seen");
    await until(p, () => !document.getElementById("inv-banner"), 15000);
    check("Inventory: Mark as seen clears New", await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.inventory")).devices.every((d) => !d.isNew)));
  }
  // Details
  await p.click('.inv-row:has-text("127.0.0.3 ·")');
  await p.waitForSelector("#details");
  const det = await p.textContent("#details");
  check("Inventory: a device's record shows identity, network, kind, seen and history", ["Identity", "Network", "Kind", "Seen", "History", "First seen"].every((w) => det.includes(w)));
  check("Inventory: the record says values are verified unless marked Inferred, Unavailable or Yours", (await p.textContent("#inv-legend")).includes("verified") && (await p.locator("#details .inv-kv .badge.tag").count()) >= 1);
  check("Inventory: Manufacturer is Unavailable, with the reason", det.includes("Manufacturer") && det.includes("vendor (OUI) list"));
  await p.screenshot({ path: `${OUT}/web-22-inventory-details.png` });
  // Edit
  await p.click("#inv-edit");
  await p.fill("#ed-label", "Test box");
  await p.selectOption("#ed-kind", "Storage");
  await p.fill("#ed-notes", "Rack 2, shelf 3");
  await p.screenshot({ path: `${OUT}/web-23-inventory-edit.png` });
  await p.click("#ed-ok");
  await until(p, () => document.getElementById("details-title")?.textContent === "Test box", 15000);
  check("Inventory: Edit saves your label, kind and notes", (await p.textContent("#details")).includes("Rack 2, shelf 3") && (await p.textContent("#details")).includes("Storage"));
  // Show in Topology, then back with Open in Inventory
  await p.click("#inv-topology");
  await p.waitForSelector("#details", { timeout: 10000 });
  check("Inventory: Show in Topology opens the map with the device picked", (await p.textContent("#details")).includes("127.0.0.3"));
  await p.click("#open-inventory");
  await until(p, () => document.getElementById("details-title")?.textContent === "Test box", 10000);
  check("Topology: Open in Inventory opens the device's record", true);
  // Exports
  const exp = {};
  await p.click("#details-close");
  for (const k of ["csv", "json", "html"]) {
    await p.click("#inv-export");
    const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }), p.click(`#exp-${k}`)]);
    const path = `${OUT}/inventory.${k}`;
    await dl.saveAs(path);
    exp[k] = readFileSync(path, "utf8");
    check(`Inventory: Export as ${k.toUpperCase()} saves a file`, dl.suggestedFilename().startsWith("device-inventory-") && exp[k].includes("127.0.0.3"), `${dl.suggestedFilename()}, ${exp[k].length} bytes`);
  }
  check("Inventory: the CSV has a header and the label", exp.csv.includes("Name,Your label,Hostname") && exp.csv.includes('"Test box"'));
  check("Inventory: the HTML export has no scripts", !/<script/i.test(exp.html));
  // Forget, then Import the JSON back
  await p.click('.inv-row:has-text("Test box")');
  await p.click("#inv-forget");
  await p.click("#fg-ok");
  await until(p, () => !JSON.parse(localStorage.getItem("netadmin.v1.inventory")).devices.some((d) => d.label === "Test box"), 15000);
  check("Inventory: Forget removes the record after asking", true);
  await p.setInputFiles("#inv-file", { name: "inv.json", mimeType: "application/json", buffer: Buffer.from(exp.json) });
  await until(p, () => /Imported inv.json/.test(document.getElementById("inv-message")?.textContent ?? ""), 15000);
  check("Inventory: Import brings the record back with your label", await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.inventory")).devices.some((d) => d.label === "Test box" && d.notes === "Rack 2, shelf 3")));
  await p.setInputFiles("#inv-file", { name: "bad.json", mimeType: "application/json", buffer: Buffer.from('{"format":"x"}') });
  await until(p, () => /Not imported/.test(document.getElementById("inv-message")?.textContent ?? ""), 15000);
  check("Inventory: a file that is not an inventory is refused with a reason", true);
  // Refresh
  await p.click("#inv-refresh");
  await p.waitForSelector("#refresh-ok");
  await p.click("#refresh-ok");
  await until(p, () => /Refreshed|Not on this device/.test(document.getElementById("inv-message")?.textContent ?? ""), 60000);
  check("Inventory: Refresh re-checks the listed devices", (await p.textContent("#inv-message")).includes("Refreshed"), await p.textContent("#inv-message"));
  // Kept after a reload, dashboard counts
  await p.reload();
  await ready(p);
  await p.waitForSelector(".inv-row", { timeout: 10000 });
  check("Inventory: kept after a reload", (await p.textContent("#inv-body")).includes("Test box"));
  await p.goto(`${BASE}#/`);
  check("Dashboard: the Inventory card counts known devices", /\d+ known/.test(await p.textContent("#module-inventory")));
  // Dark theme and the tablet layout
  await p.goto(`${BASE}#/m/inventory`);
  await p.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await p.waitForSelector(".inv-row");
  await p.screenshot({ path: `${OUT}/web-24-inventory-dark.png`, fullPage: true });
  await p.evaluate(() => { delete document.documentElement.dataset.theme; });
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click('.inv-row:has-text("Test box")');
  await p.waitForSelector("aside#details");
  check("Inventory on a wide screen: the record beside the list", await p.isVisible("aside#details"));
  await p.screenshot({ path: `${OUT}/web-25-inventory-tablet.png` });
  await p.click("#details-close");
  await p.setViewportSize({ width: 412, height: 915 });
}

// Service Monitoring (v0.9.0) through the computer agent: the page itself checks, only while open.
// Checks go to this runner's own loopback servers: the agent's port, this test's web server and a closed port.
async function servicesChecks(p) {
  await p.goto(`${BASE}#/m/services`);
  await p.waitForSelector("#sv-source", { timeout: 10000 });
  await until(p, () => !!document.getElementById("sv-empty") || !!document.getElementById("sv-list"), 10000);
  check("Services: through the agent, says checks run only while the page is open", (await p.textContent("#sv-source")).includes("Computer agent") && (await p.textContent("#sv-agent-note")).includes("only while this page is open"));
  check("Services: no services yet, and nothing is scanned", (await p.textContent("#sv-empty")).includes("Nothing is scanned"));
  await p.click("#sv-add");
  check("Services: the Kind drop-down has the five kinds", JSON.stringify(await p.$$eval("#fm-kind option", (o) => o.map((x) => x.value))) === JSON.stringify(["http", "https", "tcp", "ssh", "dns"]));
  check("Services: typing in every Add service box survives the keyboard making the page shorter", await keyboardSafe(p, ["fm-name", "fm-address", "fm-port", "fm-path"]));
  await p.fill("#fm-name", "Public");
  await p.fill("#fm-address", "8.8.8.8");
  await p.click("#fm-save");
  check("Services: a public address is refused (local only)", (await p.textContent("#err-address")).includes("public address"));
  // 1. The agent's own port, TCP.
  await p.selectOption("#fm-kind", "tcp");
  await p.fill("#fm-name", "Agent port");
  await p.fill("#fm-address", "127.0.0.1");
  await p.fill("#fm-port", "47123");
  await p.click("#fm-test");
  await until(p, () => /Answered|No answer/.test(document.getElementById("fm-result")?.textContent ?? ""), 15000);
  check("Services: Test now checks once and says what came back", (await p.textContent("#fm-result")).includes("Port open"), await p.textContent("#fm-result"));
  await p.click("#fm-save");
  await p.waitForSelector("#sv-list", { timeout: 10000 });
  // 2. This test's web server, HTTP, a real page.
  await p.click("#sv-add");
  await p.fill("#fm-name", "Test web page");
  await p.fill("#fm-address", "127.0.0.1");
  await p.fill("#fm-port", "8080");
  await p.fill("#fm-path", "/build.json");
  await p.click("#fm-save");
  await p.waitForSelector("#sv-list");
  // 3. A closed port, down after one failed check.
  await p.click("#sv-add");
  await p.selectOption("#fm-kind", "tcp");
  await p.fill("#fm-name", "Closed port");
  await p.fill("#fm-address", "127.0.0.1");
  await p.fill("#fm-port", "9");
  await p.selectOption("#fm-downafter", "1");
  await p.click("#fm-save");
  await until(p, () => document.querySelectorAll(".sv-row").length === 3 && ![...document.querySelectorAll(".sv-row .badge")].some((b) => b.textContent === "Not checked yet"), 20000);
  const rows = await p.$$eval(".sv-row", (r) => r.map((x) => `${x.querySelector("strong").textContent}=${x.querySelector(".badge").textContent}`));
  check("Services: the first check runs on save; the closed port is Down and listed first", rows[0] === "Closed port=Down" && rows.includes("Agent port=Up") && rows.includes("Test web page=Up"), rows.join(", "));
  check("Services: counts 2 up, 1 down", (await p.textContent("#sv-counts")).replace(/\s+/g, "") === "2Up1Down0Paused", await p.textContent("#sv-counts"));
  check("Services: kept in this browser only (the agent keeps no services)", (await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.services")).services.length)) === 3);
  await p.screenshot({ path: `${OUT}/web-30-services.png`, fullPage: true });
  await p.click("#sv-filter");
  await p.click('[data-filter="down"]');
  check("Services: Filter Down shows only the closed port", (await p.locator(".sv-row").count()) === 1);
  await p.click("#sv-filter");
  await p.click('[data-filter="all"]');
  await p.click("#sv-sort");
  await p.click('[data-sort="name"]');
  check("Services: Sort by name", (await p.$$eval(".sv-row strong", (r) => r.map((x) => x.textContent))).join("|") === "Agent port|Closed port|Test web page");
  await p.click('.sv-row:has-text("Test web page")');
  await p.waitForSelector("#sv-state");
  check("Services: the web page's details say Up with its status line", (await p.textContent("#sv-state")) === "Up" && (await p.textContent("#sv-last")).includes("200 OK"), await p.textContent("#sv-last"));
  check("Services: uptime and a response time graph", (await p.locator("#sv-uptime .sum").count()) === 3 && (await p.locator("#sv-graph polyline").count()) === 1);
  await p.click("#sv-check-now");
  await until(p, () => (document.getElementById("sv-recent")?.querySelectorAll("li").length ?? 0) >= 2, 15000);
  check("Services: Check now adds a check", (await p.locator("#sv-recent li").count()) >= 2);
  await p.click("#tab-settings");
  check("Services: Settings tab lists the path", (await p.textContent("#sv-settings")).includes("/build.json"));
  await p.click("#sv-edit");
  await p.fill("#fm-name", "Test web page, edited");
  await p.click("#fm-save");
  await until(p, () => document.getElementById("details-title")?.textContent.includes("edited"), 10000);
  check("Services: Edit keeps the service and its checks", (await p.textContent("#details-title")).includes("edited") && (await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.services")).services.length)) === 3);
  await p.click("#sv-back");
  await p.click('.sv-row:has-text("Closed port")');
  await p.click("#tab-outages");
  check("Services: the down service's outage is still open", (await p.textContent("#sv-outages")).includes("Still down") && (await p.textContent("#sv-outages")).includes("Connection refused"));
  await p.click("#sv-svc-more");
  await p.click("#sm-export");
  await p.selectOption("#ex-range", "24h");
  const [dl] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }), p.click("#ex-ok")]);
  const html = readFileSync(await dl.path(), "utf8");
  check("Services: Export this service saves an HTML report", dl.suggestedFilename().startsWith("service-monitoring-closed-port-24h-") && html.includes("Service Monitoring report") && html.includes("Closed port") && !html.includes("Agent port"), dl.suggestedFilename());
  await p.click("#sv-pause");
  check("Services: Pause", (await p.textContent("#sv-state")) === "Paused");
  await p.click("#sv-pause");
  await p.click("#sv-svc-more");
  await p.click("#sm-delete");
  check("Services: Delete asks first", (await p.textContent("#sv-dialog")).includes("cannot be undone"));
  await p.click("#dl-ok");
  await until(p, () => document.querySelectorAll(".sv-row").length === 2, 10000);
  check("Services: deleted", (await p.locator(".sv-row").count()) === 2);
  await p.click("#sv-more");
  const [all] = await Promise.all([p.waitForEvent("download", { timeout: 10000 }), p.click("#mm-export").then(() => p.selectOption("#ex-format", "csv")).then(() => p.click("#ex-ok"))]);
  const csv = readFileSync(await all.path(), "utf8");
  check("Services: Export report as CSV has every check", csv.split("\n").filter((l) => l.includes("127.0.0.1")).length >= 3);
  // From a device: the Monitor link opens Add service with the address filled in.
  await p.goto(`${BASE}#/m/services?add=1&from=inventory&ip=127.0.0.1&name=Test%20box`);
  await p.waitForSelector("#sv-form");
  check("Services: Monitor from Inventory fills in the device", (await p.inputValue("#fm-address")) === "127.0.0.1" && (await p.textContent("#fm-from")).includes("Test box in Device Inventory"));
  await p.click("#fm-cancel");
  await p.goto(`${BASE}#/`);
  await p.waitForSelector("#module-services");
  check("Services: the dashboard card says Works and counts the services", (await p.textContent("#module-services")).includes("Works") && (await p.textContent("#module-services")).includes("2 up"), await p.textContent("#module-services"));
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.goto(`${BASE}#/m/services`);
  await p.waitForSelector(".sv-row");
  await p.click(".sv-row");
  check("Services on a wide screen: the details beside the list", await p.isVisible("aside#details"));
  await p.screenshot({ path: `${OUT}/web-31-services-tablet.png` });
  await p.setViewportSize({ width: 412, height: 915 });
  await p.evaluate(() => localStorage.removeItem("netadmin.v1.services"));
}

const cspErrors = [];
/** Each box keeps the focus and what is typed while the page height changes, as when a phone's keyboard opens. */
async function keyboardSafe(p, ids) {
  const size = p.viewportSize();
  let ok = true;
  for (const id of ids) {
    const before = await p.inputValue(`#${id}`);
    await p.focus(`#${id}`);
    await p.setViewportSize({ width: size.width, height: Math.round(size.height * 0.55) });
    await p.waitForTimeout(450);
    await p.keyboard.type("7");
    const r = await p.evaluate((id) => ({ active: document.activeElement?.id, value: document.getElementById(id)?.value ?? "" }), id);
    await p.setViewportSize(size);
    await p.waitForTimeout(450);
    const after = await p.evaluate((id) => document.getElementById(id)?.value ?? "", id);
    // The caret may be anywhere in a box that already held text, so look for the key, not its place.
    if (r.active !== id || r.value.length !== before.length + 1 || !r.value.includes("7") || after !== r.value) { ok = false; console.log(`keyboard check: ${id} lost (${JSON.stringify(r)}, after ${after})`); }
    await p.fill(`#${id}`, before);
  }
  return ok;
}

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
  check("app starts and the WASM core loads", info.core?.version === "0.9.0", `start ${startMs} ms, core load ${info.load?.toFixed(1)} ms, ${info.bytes} bytes`);
  check("core self-test passes", info.test && info.test.passed === info.test.total, `${info.test?.passed}/${info.test?.total}`);
  check("v0.9.0 core includes Topology, Inventory, Diagnostics, Remote Administration, the terminal and Service Monitoring", info.core?.topology === true && info.core?.inventory === true && info.core?.diagnostics === true && info.core?.remote === true && info.core?.terminal === true && info.core?.services === true);
  check("plain browser host", info.host === "browser");
  check("status card says Ready", (await p.textContent("#status-card")).includes("Ready"));
  check("nine module cards", (await p.locator(".module-card").count()) === 9);
  check("Discovery, Topology, Inventory, Diagnostics, Remote Administration and Service Monitoring work, the other three are Planned", (await p.locator(".module-card.planned").count()) === 3);
  check("Service Monitoring card says Works", (await p.locator("#module-services.planned").count()) === 0 && (await p.textContent("#module-services")).includes("Works"));
  check("Remote Administration card says Works", (await p.locator("#module-remote.planned").count()) === 0 && (await p.textContent("#module-remote")).includes("Works"));
  check("Diagnostics card says Works", (await p.locator("#module-diagnostics.planned").count()) === 0 && (await p.textContent("#module-diagnostics")).includes("Works"));
  check("Inventory card says Works", (await p.locator("#module-inventory.planned").count()) === 0 && (await p.textContent("#module-inventory")).includes("Works"));
  check("Topology card says Works", (await p.locator("#module-topology.planned").count()) === 0 && (await p.textContent("#module-topology")).includes("Works"));
  await p.screenshot({ path: `${OUT}/web-01-dashboard-phone.png`, fullPage: false });

  // ---- drawer and every module page
  await p.click("#menu-button");
  check("menu drawer opens", await p.isVisible("#drawer"));
  await p.screenshot({ path: `${OUT}/web-02-menu-drawer.png` });
  await p.click("#drawer a[href='#/m/resources']");
  check("placeholder page from the drawer", (await p.locator("#placeholder-resources").count()) === 1 && (await p.textContent("#placeholder-resources")).includes("Planned for v0.10.0"));
  await p.goto(`${BASE}#/m/services`);
  await p.waitForSelector("#sv-source");
  check("Service Monitoring in a plain browser: says a browser on its own cannot check services, and Add service is off",
    (await p.textContent("#sv-source")).includes("cannot check services") && (await p.locator("#sv-add[disabled]").count()) === 1);
  await p.click("#back-button");
  check("module services opens and Back returns", (await p.locator("#status-card").count()) === 1);
  await p.goto(`${BASE}#/m/remote`);
  await p.waitForSelector("#rm-nossh");
  check("Remote Administration in a plain browser: says SSH needs the app or a server, and offers pairing and the agent",
    (await p.textContent("#rm-nossh")).includes("cannot open SSH connections") && (await p.locator("#rm-pair, #rm-agent").count()) === 2);
  for (const id of ["resources", "vpn", "settings"]) {
    await p.goto(`${BASE}#/m/${id}`);
    const ok = await p.locator(`#placeholder-${id}`).count();
    await p.click("#back-button");
    const back = await p.locator("#status-card").count();
    check(`module ${id} opens and Back returns`, ok === 1 && back === 1);
  }

  // ---- Inventory with nothing scanned yet
  await p.goto(`${BASE}#/m/inventory`);
  await p.waitForSelector("#inv-empty");
  check("Inventory with no results says so and points to Discovery", (await p.locator("#inv-empty a[href='#/m/discovery']").count()) === 1);
  check("Inventory Refresh is off in a plain browser", await p.isDisabled("#inv-refresh"));
  await p.click("#back-button");

  // ---- Topology with nothing scanned yet
  await p.goto(`${BASE}#/m/topology`);
  await p.waitForSelector("#topo-empty");
  check("Topology with no results says so and points to Discovery", (await p.textContent("#topo-empty")).includes("Run a scan there first") && (await p.locator("#topo-empty a[href='#/m/discovery']").count()) === 1);
  check("Topology Refresh is off in a plain browser", await p.isDisabled("#topo-refresh"));
  await p.click("#back-button");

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
  await message(p, "stopped", 15000);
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
  await topologyChecks(p);
  await inventoryChecks(p);
  await diagnosticsChecks(p);
  await remoteChecks(p);
  await servicesChecks(p);
  await p.goto(`${BASE}#/m/discovery`);
  await p.waitForSelector("#clear-saved:not([hidden])", { timeout: 10000 });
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
