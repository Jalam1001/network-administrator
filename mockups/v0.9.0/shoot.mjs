// Mock-up pictures for v0.9.0 Service Monitoring, taken from the real web app
// (dist/) and the real WASM core. Services, check results and outages are
// MADE-UP sample data put into the screen; no check is run. Picture 19 is a
// drawing of Android's notifications, not a screenshot of Android.
// Usage: node mockups/v0.9.0/shoot.mjs OUT_DIR
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { latest, before } from "../../tests/js/topology-sample.mjs";

const OUT = process.argv[2] ?? "shots";
mkdirSync(OUT, { recursive: true });
const server = spawn(process.execPath, ["tests/ui/serve.mjs", "dist", "8093"], { stdio: "inherit" });
await new Promise((r) => setTimeout(r, 800));
const BASE = "http://localhost:8093/";
const browser = await chromium.launch();

async function until(p, fn, timeout = 30000) {
  const end = Date.now() + timeout;
  for (;;) {
    try { if (await p.evaluate(fn)) return; } catch (e) { if (!/context was destroyed|navigat/i.test(e.message)) throw e; }
    if (Date.now() > end) throw new Error(`timed out: ${fn.toString().slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The stand-in host: where checks run, as each kind of host will say. */
function installHost({ kind, lan }) {
  const a = window.__netadmin;
  const monitor = kind === "android" ? { via: "phone" }
    : lan ? { via: "phone", options: [{ id: "phone", label: "Phone 192.168.1.37 (paired), keeps checking" }, { id: "agent", label: "Agent on this computer (not running)" }] }
      : { via: "agent", options: [{ id: "agent", label: "Computer agent on this computer" }, { id: "phone", label: "Phone server (not paired)" }] };
  const host = {
    kind, lan: !!lan, server: lan ? "android" : kind === "agent" ? "node" : undefined,
    base: lan ? "https://192.168.1.37:47124" : undefined, version: "0.9.0",
    label: lan ? "Web browser with a phone server on your network" : kind === "agent" ? "Web browser with the local agent" : "Android app",
    canScan: true,
    monitor: { where: () => monitor },
    remote: { where: () => ({ via: "direct", logins: [["password", "Password"]], canRemember: false, keys: [] }) },
    async connect() { return host; },
    async hostInfo() {
      return { kind, platform: kind === "android" ? "Android 16 (sample)" : "Windows 10 (sample, local agent)", networks: [
        { interface: "wlan0", ipv4: kind === "android" ? "192.168.1.37" : "192.168.1.20", prefixLength: 24, gateway: "192.168.1.1", transport: "Wi-Fi", dns: ["192.168.1.1"], isDefault: true }] };
    },
    run(actions, cb) { for (const x of actions) setTimeout(() => cb({ id: x.id, ok: false }), 50); },
    cancel() {},
    async saveFile() { return { ok: true }; },
    async legacy() { return null; },
    onNetworksChanged() {},
    async ask() { return {}; },
  };
  a.host = host;
  return a.refreshNetworks();
}

/** Services and 30 days of made-up checks, relative to now. */
function sample() {
  const now = Date.now();
  const M = 60000;
  const svc = (id, name, kind, address, port, extra) => ({ id, name, kind, address, port, path: "/", dnsName: "", dnsType: "A", intervalMin: 5, timeoutS: 5, downAfter: 2, notify: "both", paused: false, createdAt: now - 31 * 1440 * M, ...extra });
  const services = [
    svc("s-router", "Router admin page", "https", "192.168.1.1", 443),
    svc("s-nasweb", "NAS web page", "http", "192.168.1.31", 5000),
    svc("s-nasssh", "NAS SSH", "ssh", "192.168.1.31", 22, { intervalMin: 15 }),
    svc("s-dns", "Router DNS", "dns", "192.168.1.1", 53, { dnsName: "nas.lan", intervalMin: 15 }),
    svc("s-rdp", "Office PC remote desktop", "tcp", "192.168.1.20", 3389, { intervalMin: 15, notify: "down" }),
    svc("s-printer", "Printer", "tcp", "192.168.1.23", 631, { intervalMin: 30, paused: true }),
  ];
  const base = { "s-router": 18, "s-nasweb": 34, "s-nasssh": 11, "s-dns": 6, "s-rdp": 9, "s-printer": 25 };
  const okText = { "s-router": "200 OK", "s-nasweb": "200 OK", "s-nasssh": "SSH-2.0-OpenSSH_9.2p1 Debian-2", "s-dns": "nas.lan is 192.168.1.31", "s-rdp": "Port open", "s-printer": "Port open" };
  const down = {
    "s-nasweb": [[now - 37 * M, now + M, "No answer in 5 s"], [now - 2 * 1440 * M - 300 * M, now - 2 * 1440 * M - 280 * M, "Connection refused"]],
    "s-router": [[now - 6 * 1440 * M - 90 * M, now - 6 * 1440 * M - 80 * M, "No answer in 5 s"]],
    "s-rdp": [[now - 1440 * M + 200 * M, now - 1440 * M + 245 * M, "Connection refused"]],
  };
  const checks = {};
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (const s of services) {
    const l = [];
    const stop = s.paused ? now - 3 * 1440 * M : now;
    for (let t = now - 30 * 1440 * M; t <= stop; t += (t > now - 1440 * M ? s.intervalMin : Math.max(30, s.intervalMin)) * M) {
      const o = (down[s.id] ?? []).find(([a, b]) => t >= a && t < b);
      const peak = new Date(t).getHours() >= 19 && new Date(t).getHours() <= 22 ? 1.8 : 1;
      l.push(o ? { at: t, ok: false, ms: null, detail: o[2] } : { at: t, ok: true, ms: Math.round(base[s.id] * peak * (0.7 + rnd() * 0.8)), detail: okText[s.id] });
    }
    checks[s.id] = l;
  }
  return { services, checks, monitor: { running: true, since: now - 3 * 1440 * M - 125 * M } };
}

async function page(viewport, hostKind, { dark = false, stopped = false } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: dark ? "dark" : "light", locale: "en-US", timezoneId: "America/New_York" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => { console.log(`PAGE ERROR ${e.message}`); process.exitCode = 1; });
  await p.goto(BASE);
  await until(p, () => document.documentElement.dataset.ready === "1");
  await p.evaluate(({ latest, before, S, stopped }) => {
    const core = window.__netadmin.core;
    const scans = {};
    for (const s of latest) scans[s.network.id] = { ...s, savedAt: s.finishedAt };
    localStorage.setItem("netadmin.v1.scans", JSON.stringify(scans));
    let inv = core.call("inv.merge", { inventory: null, scans: before, now: 1 }).inventory;
    inv = core.call("inv.merge", { inventory: inv, scans: latest, now: 2 }).inventory;
    const id = (ip) => inv.devices.find((d) => d.ip === ip).id;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.20"), label: "Office PC", kind: "auto", notes: "", now: Date.UTC(2026, 11, 29, 18, 20) }).inventory;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.31"), label: "NAS", kind: "auto", notes: "", now: Date.UTC(2026, 11, 29, 18, 21) }).inventory;
    localStorage.setItem("netadmin.v1.inventory", JSON.stringify(inv));
    const d = (new Function(`return (${S})()`))();
    if (stopped) d.monitor = { running: false };
    localStorage.setItem("netadmin.v1.services", JSON.stringify(d));
  }, { latest, before, S: sample.toString(), stopped });
  await p.evaluate(installHost, hostKind);
  return p;
}

const go = async (p, hash) => { await p.evaluate((h) => { location.hash = h; scrollTo(0, 0); }, hash); await new Promise((r) => setTimeout(r, 300)); };
const wide = (p, name) => p.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest(".pop"))
  .slice(0, 5).map((e) => `${e.tagName}#${e.id}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`)).then((l) => l.length && console.log(`WIDE in ${name}: ${l.join(" | ")}`));
const shot = async (p, name, full = false) => { await wide(p, name); await new Promise((r) => setTimeout(r, 150)); return p.screenshot({ path: `${OUT}/${name}`, fullPage: full }).then(() => console.log(`SHOT ${name}`)); };
const state = (p, fn, arg = null) => p.evaluate(async ({ fn, arg }) => {
  const m = await import(new URL("js/services.js", location.href).href);
  (new Function("m", "arg", `return (${fn})(m, arg)`))(m, arg);
}, { fn: fn.toString(), arg });
const esc = async (p) => { await p.keyboard.press("Escape"); await p.mouse.click(5, 300); await new Promise((r) => setTimeout(r, 150)); };

/** A drawing of Android's notification shade with this app's two kinds of notification. */
function notificationsHtml(dark) {
  const bg = dark ? "#0b1220" : "#e2e8f0"; const card = dark ? "#1e293b" : "#ffffff"; const text = dark ? "#f8fafc" : "#0f172a"; const muted = dark ? "#cbd5e1" : "#334155";
  const n = (title, body, when, extra = "", tone = "#1d4ed8") => `<div class="n"><div class="top"><span class="dot" style="background:${tone}"></span><b>Network Administrator</b> · ${when}</div><div class="t">${title}</div><div class="b">${body}</div>${extra}</div>`;
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><style>
    body{margin:0;background:${bg};font-family:Roboto,system-ui,sans-serif;color:${text};padding:18px 14px}
    .label{background:#fef3c7;color:#78350f;border-radius:10px;padding:10px 12px;font-weight:700;font-size:15px;margin-bottom:16px}
    h1{font-size:17px;color:${muted};margin:6px 4px 10px;font-weight:700}
    .n{background:${card};border-radius:20px;padding:14px 16px;margin-bottom:12px;box-shadow:0 1px 3px rgba(0,0,0,.25)}
    .top{font-size:14px;color:${muted};display:flex;align-items:center;gap:6px}.dot{width:14px;height:14px;border-radius:50%;display:inline-block}
    .t{font-size:19px;font-weight:700;margin-top:6px}.b{font-size:17px;color:${muted};margin-top:2px}
    .acts{display:flex;gap:22px;margin-top:10px}.acts span{color:${dark ? "#93c5fd" : "#1d4ed8"};font-weight:700;font-size:16px}
    .perm{background:${card};border-radius:26px;padding:22px;margin-top:22px}.perm .t{font-size:20px}.perm .acts{justify-content:flex-end}
  </style></head><body>
    <div class="label">Drawing, not a screenshot: how the app's notifications will look on Android.</div>
    <h1>Ongoing, while monitoring runs</h1>
    ${n("Monitoring 6 services, 1 down", "NAS web page is down. Next checks in 5 min.", "now", '<div class="acts"><span>Open</span><span>Stop</span></div>')}
    <h1>Alerts, one for each change</h1>
    ${n("NAS web page is down", "No answer in 5 s, 2 checks in a row. 192.168.1.31:5000", "9:14 PM", "", "#b91c1c")}
    ${n("Office PC remote desktop is back up", "Down for 45 min. Answered in 9 ms.", "Yesterday", "", "#166534")}
    <h1>The first time you start monitoring (Android 13 and newer)</h1>
    <div class="perm"><div class="t">Allow Network Administrator to send you notifications?</div><div class="acts"><span>Don't allow</span><span>Allow</span></div></div>
  </body></html>`;
}

try {
  const phone = { width: 412, height: 915 };
  const p = await page(phone, { kind: "android" });
  await go(p, "#/");
  await p.locator("#module-services").scrollIntoViewIfNeeded();
  await shot(p, "01-dashboard.png");
  await go(p, "#/m/services");
  await p.waitForSelector("#sv-list");
  await shot(p, "02-services.png", true);
  await p.click("#sv-filter"); await shot(p, "03-filter-menu.png"); await esc(p);
  await p.click("#sv-sort"); await shot(p, "04-sort-menu.png"); await esc(p);
  await p.click("#sv-more"); await shot(p, "05-more-menu.png");
  await p.click("#mm-export"); await shot(p, "06-export-report.png"); await p.keyboard.press("Escape");
  // Add service: a web page, then a DNS check
  await p.click("#sv-add");
  await p.selectOption("#fm-kind", "https");
  await p.selectOption("#fm-pick", "192.168.1.1");
  await p.fill("#fm-name", "Router admin page");
  await p.click("#fm-test");
  await state(p, (m) => { m.servicesState.form.result = { text: "Answered in 21 ms: 200 OK. The router's certificate is its own (not checked), as on most home routers.", tone: "good" }; m.servicesRender(); });
  await shot(p, "07-add-web.png", true);
  await p.selectOption("#fm-kind", "dns");
  await p.fill("#fm-name", "Router DNS");
  await p.fill("#fm-dnsname", "nas.lan");
  await p.selectOption("#fm-interval", "15");
  await state(p, (m) => { m.servicesState.form.name = "Router DNS"; m.servicesState.form.dnsName = "nas.lan"; m.servicesState.form.result = null; m.servicesRender(); });
  await shot(p, "08-add-dns.png", true);
  await p.click("#fm-cancel");
  // From a device in Inventory
  await go(p, "#/m/inventory");
  await p.waitForSelector(".inv-row");
  await p.click('.inv-row:has-text("NAS")');
  await p.waitForSelector("#inv-monitor");
  await shot(p, "09-inventory-monitor.png");
  await p.click("#inv-monitor");
  await p.waitForSelector("#sv-form");
  await p.selectOption("#fm-kind", "ssh");
  await p.fill("#fm-name", "NAS SSH");
  await state(p, (m) => { m.servicesState.form.name = "NAS SSH"; m.servicesRender(); });
  await shot(p, "10-add-from-inventory.png", true);
  await p.fill("#fm-address", "8.8.8.8");
  await p.click("#fm-save");
  await shot(p, "11-public-refused.png");
  await p.click("#fm-cancel");
  // A service that is down, one that is up
  await go(p, "#/m/services");
  await p.click('[data-id="s-nasweb"]');
  await shot(p, "12-detail-down.png", true);
  await p.click("#sv-back");
  await p.click('[data-id="s-router"]');
  await shot(p, "13-detail-up.png", true);
  await p.click("#tab-outages"); await shot(p, "14-outages.png", true);
  await p.click("#tab-settings"); await shot(p, "15-settings-tab.png", true);
  await p.click("#sv-svc-more"); await shot(p, "16-service-menu.png");
  await p.click("#sm-delete"); await shot(p, "17-delete-confirm.png"); await p.keyboard.press("Escape");
  // From a device on the Topology map
  const net = await p.evaluate(() => Object.values(JSON.parse(localStorage.getItem("netadmin.v1.scans")))[0].network.subnet);
  await go(p, `#/m/topology?net=${encodeURIComponent(net)}&ip=192.168.1.31`);
  await p.waitForSelector("#open-monitor");
  await shot(p, "18-topology-monitor.png");
  // Android's notifications (a drawing)
  const n = await (await browser.newContext({ viewport: phone, deviceScaleFactor: 2 })).newPage();
  await n.setContent(notificationsHtml(false));
  await shot(n, "19-notifications.png");
  // Monitoring stopped: the start card
  const s = await page(phone, { kind: "android" }, { stopped: true });
  await go(s, "#/m/services");
  await shot(s, "20-start-monitoring.png");
  // Another device's browser, with the phone server; a computer with the agent
  const l = await page(phone, { kind: "agent", lan: true });
  await go(l, "#/m/services");
  await shot(l, "21-web-phone-server.png");
  const c = await page({ width: 1280, height: 860 }, { kind: "agent" });
  await go(c, "#/m/services");
  await shot(c, "22-web-computer-agent.png");
  // Tablet: list beside the details
  const t = await page({ width: 1340, height: 800 }, { kind: "android" });
  await go(t, "#/m/services");
  await t.click('[data-id="s-nasweb"]');
  await shot(t, "23-tablet.png");
  // Dark theme
  const d = await page(phone, { kind: "android" }, { dark: true });
  await go(d, "#/m/services");
  await d.click('[data-id="s-router"]');
  await shot(d, "24-detail-dark.png", true);
} finally {
  await browser.close();
  server.kill();
}
