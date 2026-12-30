// Mock-up pictures for v0.7.0 Network Diagnostics, taken from the real web app
// (dist/) and the real WASM core. The network answers are MADE-UP sample data:
// a stand-in host in the page answers the probes the core planned, as a phone
// on a home Wi-Fi would (router 192.168.1.1, DNS servers 9.9.9.9 and 1.1.1.1). Nothing is sent.
// Usage: node mockups/v0.7.0/shoot.mjs OUT_DIR
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { latest, before } from "../../tests/js/topology-sample.mjs";

const OUT = process.argv[2] ?? "shots";
mkdirSync(OUT, { recursive: true });
const server = spawn(process.execPath, ["tests/ui/serve.mjs", "dist", "8091"], { stdio: "inherit" });
await new Promise((r) => setTimeout(r, 800));
const BASE = "http://localhost:8091/";
const browser = await chromium.launch();

async function until(p, fn, timeout = 30000, arg = null) {
  const end = Date.now() + timeout;
  for (;;) {
    try { if (await p.evaluate(fn, arg)) return; } catch (e) { if (!/context was destroyed|navigat/i.test(e.message)) throw e; }
    if (Date.now() > end) throw new Error(`timed out: ${fn.toString().slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The stand-in host, installed in the page. kind "android" (a phone) or "agent" (a computer, or a page paired with a phone). */
function installHost({ kind, lan }) {
  const a = window.__netadmin;
  const b64 = (u) => btoa(String.fromCharCode(...u));
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const up = { "192.168.1.1": 2.1, "192.168.1.20": 4.6, "192.168.1.31": 3.2, "192.168.1.52": 38, "192.168.1.37": 0.1 };
  const open = { "192.168.1.1": [53, 80, 443], "192.168.1.20": [445, 3389], "192.168.1.31": [22, 80, 443, 445], "192.168.1.52": [8009, 8443] };
  const names = { "printer.lan": "192.168.1.40", "nas.lan": "192.168.1.31", "example.com": "93.184.215.14" };
  let n = 0;
  const jitter = () => { n++; return [0.3, -0.2, 0.6, 0.1, -0.4, 0.9, 0.2, -0.1, 1.4, 0.0][n % 10]; };
  function dnsAnswer(q) {
    // Question name from the query (no compression in a query).
    let i = 12; const labels = [];
    while (q[i]) { labels.push(String.fromCharCode(...q.slice(i + 1, i + 1 + q[i]))); i += q[i] + 1; }
    const name = labels.join(".").toLowerCase();
    const qtype = (q[i + 1] << 8) | q[i + 2];
    const qend = i + 5;
    const head = [q[0], q[1], 0x81, 0x80, 0, 1, 0, 0, 0, 0, 0, 0];
    const question = [...q.slice(12, qend)];
    let ans = [];
    if (qtype === 1 && names[name]) ans = [0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...names[name].split(".").map(Number)];
    if (qtype === 12) {
      const ip = labels.slice(0, 4).reverse().join(".");
      const host = Object.entries(names).find(([, v]) => v === ip)?.[0];
      if (host) { const d = host.split(".").flatMap((l) => [l.length, ...[...l].map((c) => c.charCodeAt(0))]).concat(0); ans = [0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 60, 0, d.length, ...d]; }
    }
    if (ans.length) head[7] = 1; else head[3] = 0x83; // NXDOMAIN
    return new Uint8Array([...head, ...question, ...ans]);
  }
  const answer = (x) => {
    if (x.kind === "reach" && x.purpose === "internet") return { id: x.id, ok: true, step: 0, rttMs: 18.4, detail: "open" };
    if (x.kind === "reach") {
      const s = x.steps[0];
      const base = up[x.ip];
      if (base == null) return { id: x.id, ok: false };
      if (s.icmp) return { id: x.id, ok: true, step: 0, rttMs: Math.max(0.1, +(base + jitter()).toFixed(1)), detail: "ping" };
      if ((open[x.ip] ?? []).includes(s.tcp)) return { id: x.id, ok: true, step: 0, rttMs: +(base + 1.2).toFixed(1), detail: "open" };
      if (x.ip === "192.168.1.52") return { id: x.id, ok: false }; // a TV that drops closed ports
      return { id: x.id, ok: true, step: 0, rttMs: +(base + 0.8).toFixed(1), detail: "refused" };
    }
    if (x.kind === "udp") {
      const s = x.sends[0];
      if (!["192.168.1.1", "9.9.9.9", "1.1.1.1"].includes(s.ip)) return { id: x.id, ok: true, sent: 1, packets: [] };
      return { id: x.id, ok: true, sent: 1, packets: [{ ip: s.ip, port: 53, data: b64(dnsAnswer(unb64(s.data))) }] };
    }
    if (x.kind === "trace") {
      return { id: x.id, ok: true, tool: "traceroute -n -q 1 -m 15 -w 1 " + x.ip,
        text: `traceroute to ${x.ip} (${x.ip}), 15 hops max, 60 byte packets\n 1  192.168.1.1  1.874 ms\n 2  ${x.ip}  4.102 ms\n` };
    }
    return { id: x.id, ok: false, error: "unknown" };
  };
  const host = {
    kind, lan: !!lan, server: lan ? "android" : kind === "agent" ? "node" : undefined,
    base: lan ? "https://192.168.1.37:47124" : undefined,
    label: lan ? "Web browser with a phone server on your network" : "Android app",
    canScan: true,
    async connect() { return host; },
    async hostInfo() {
      return { kind, platform: kind === "android" ? "Android 16 (sample)" : "Windows 10 (sample, local agent)", networks: [
        { interface: "wlan0", ipv4: kind === "android" ? "192.168.1.37" : "192.168.1.20", prefixLength: 24, gateway: "192.168.1.1", transport: "Wi-Fi", dns: ["9.9.9.9", "1.1.1.1"], isDefault: true }] };
    },
    run(actions, cb) { for (const x of actions) setTimeout(() => cb(answer(x)), x.kind === "trace" ? 1500 : 60); },
    cancel() {},
    async speed(bytes) { await new Promise((r) => setTimeout(r, 900)); return { bytes, ms: Math.round(bytes / 11.6e3) }; },
    async saveFile() { return { ok: true }; },
    async legacy() { return null; },
    onNetworksChanged() {},
    async ask() { return {}; },
  };
  a.host = host;
  return a.refreshNetworks();
}

async function page(viewport, hostKind, dark = false) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: dark ? "dark" : "light", locale: "en-US", timezoneId: "America/New_York" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => { console.log(`PAGE ERROR ${e.message}`); process.exitCode = 1; });
  await p.goto(BASE);
  await until(p, () => document.documentElement.dataset.ready === "1");
  await p.evaluate(({ latest, before }) => {
    const core = window.__netadmin.core;
    const scans = {};
    for (const s of latest) scans[s.network.id] = { ...s, savedAt: s.finishedAt };
    localStorage.setItem("netadmin.v1.scans", JSON.stringify(scans));
    let inv = core.call("inv.merge", { inventory: null, scans: before, now: 1 }).inventory;
    inv = core.call("inv.merge", { inventory: inv, scans: latest, now: 2 }).inventory;
    const id = (ip) => inv.devices.find((d) => d.ip === ip).id;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.20"), label: "Office PC", kind: "auto", notes: "", now: Date.UTC(2026, 11, 29, 18, 20) }).inventory;
    localStorage.setItem("netadmin.v1.inventory", JSON.stringify(inv));
  }, { latest, before });
  await p.evaluate(installHost, hostKind);
  return p;
}

const go = async (p, hash) => { await p.evaluate((h) => { location.hash = h; }, hash); await new Promise((r) => setTimeout(r, 300)); };
const wide = (p, name) => p.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest(".pop"))
  .slice(0, 5).map((e) => `${e.tagName}#${e.id}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`)).then((l) => l.length && console.log(`WIDE in ${name}: ${l.join(" | ")}`));
const shot = async (p, name, full = false) => { await wide(p, name); return p.screenshot({ path: `${OUT}/${name}`, fullPage: full }).then(() => console.log(`SHOT ${name}`)); };
const runAndWait = async (p, timeout = 60000) => {
  const n = await p.evaluate(() => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics") ?? "[]").length);
  await p.click("#dg-run");
  await until(p, (k) => JSON.parse(localStorage.getItem("netadmin.v1.diagnostics") ?? "[]").length > k && !document.getElementById("dg-stop"), timeout, n);
  await p.waitForSelector("#dg-result");
  await p.evaluate(() => scrollTo(0, 0));
};

try {
  const phone = { width: 412, height: 915 };
  let p = await page(phone, { kind: "android" });
  await go(p, "#/");
  await shot(p, "01-dashboard.png");
  await go(p, "#/m/diagnostics");
  await p.waitForSelector("#dg-setup");
  await shot(p, "02-diagnostics-start.png");
  await p.check("#dg-auth");
  await runAndWait(p);
  await shot(p, "03-quick-check.png", true);
  // Ping from an Inventory record's Diagnose button
  await go(p, "#/m/inventory");
  await p.waitForSelector(".inv-row");
  await p.click('.inv-row:has-text("Office PC")');
  await p.waitForSelector("#inv-diagnose");
  await shot(p, "04-inventory-diagnose.png");
  await p.click("#inv-diagnose");
  await p.waitForSelector("#dg-setup");
  await p.selectOption("#dg-count", "10");
  await shot(p, "05-ping-setup.png");
  await p.click("#dg-run");
  await new Promise((r) => setTimeout(r, 3500));
  await shot(p, "06-ping-running.png");
  await until(p, () => !document.getElementById("dg-stop"), 30000);
  await p.waitForSelector("#dg-result");
  await p.locator("#dg-result").scrollIntoViewIfNeeded();
  await shot(p, "07-ping-result.png");
  // Port check on the NAS with the Files preset
  await p.click("#dg-test-port");
  await p.selectOption("#dg-target", "192.168.1.31");
  await p.click('[data-ports="21, 139, 445, 2049"]');
  await p.fill("#dg-ports", "22, 80, 443, 445, 2049");
  await runAndWait(p);
  await p.locator("#dg-result").scrollIntoViewIfNeeded();
  await shot(p, "08-port-check.png");
  // DNS lookup
  await p.click("#dg-test-dns");
  await p.fill("#dg-name", "printer.lan");
  await p.selectOption("#dg-server", "192.168.1.1");
  await shot(p, "09-dns-setup.png");
  await runAndWait(p);
  await p.locator("#dg-result").scrollIntoViewIfNeeded();
  await shot(p, "10-dns-result.png");
  // A public address is refused
  await p.click("#dg-test-ping");
  await p.selectOption("#dg-target", "typed");
  await p.fill("#dg-typed", "8.8.8.8");
  await p.click("#dg-run");
  await until(p, () => /strictly local/.test(document.getElementById("dg-message")?.textContent ?? ""), 5000);
  await shot(p, "11-public-refused.png");
  // History and the Export menu
  await p.locator("#dg-history").scrollIntoViewIfNeeded();
  await shot(p, "12-history.png");
  await p.click("#dg-export");
  await shot(p, "13-export-menu.png");
  await p.keyboard.press("Escape");
  // Dark theme
  const d = await page(phone, { kind: "android" }, true);
  await go(d, "#/m/diagnostics");
  await d.waitForSelector("#dg-setup");
  await d.click("#dg-test-ping");
  await d.selectOption("#dg-target", "gateway");
  await d.selectOption("#dg-count", "10");
  await d.check("#dg-auth");
  await runAndWait(d);
  await d.locator("#dg-result").scrollIntoViewIfNeeded();
  await shot(d, "14-ping-dark.png");
  // A computer with the local agent, wide screen: Traceroute
  const w = await page({ width: 1280, height: 860 }, { kind: "agent" });
  await go(w, "#/m/diagnostics");
  await w.waitForSelector("#dg-setup");
  await w.click("#dg-test-trace");
  await w.selectOption("#dg-target", "192.168.1.31");
  await w.check("#dg-auth");
  await runAndWait(w);
  await shot(w, "15-computer-traceroute.png");
  // A second device paired with the phone: Local speed
  const s = await page(phone, { kind: "agent", lan: true });
  await go(s, "#/m/diagnostics");
  await s.waitForSelector("#dg-setup");
  await s.click("#dg-test-speed");
  await s.selectOption("#dg-mb", "25");
  await s.check("#dg-auth");
  await runAndWait(s);
  await s.locator("#dg-result").scrollIntoViewIfNeeded();
  await shot(s, "16-local-speed.png");
} finally {
  await browser.close();
  server.kill();
}
