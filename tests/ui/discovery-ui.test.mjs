// Discovery screen test: renders the real web/js modules in jsdom, with the
// real WASM core and the local agent's real engine behind a fake Android
// bridge (window.NetAdminAndroid), and scans loopback addresses only.
//   JSDOM_DIR=/path/containing/node_modules node tests/ui/discovery-ui.test.mjs
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Engine } from "../../backend/lib/engine.mjs";

const require = createRequire((process.env.JSDOM_DIR || process.cwd()) + "/");
const { JSDOM } = require("jsdom");
const root = new URL("../../", import.meta.url);

const results = [];
let failed = 0;
async function test(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { failed++; results.push(`FAIL  ${name}\n      ${String(e.stack || e).split("\n").slice(0, 4).join("\n      ")}`); }
}

const dom = new JSDOM(`<!doctype html><main id="main"></main>`, { url: "https://jalam1001.github.io/network-administrator/" });
for (const k of ["window", "document", "localStorage", "HTMLElement", "Event"]) globalThis[k] = dom.window[k];
const { instantiateCore } = await import("../../web/js/selftest.js");
const { ICONS } = await import("../../web/js/modules.js");
const view = await import("../../web/js/discovery/view.js");
const core = await instantiateCore(new Uint8Array(await readFile(new URL("dist/wasm/netadmin_core.wasm", root))));

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ctx = { esc, ICONS, core: () => core };
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 15000) {
  const t = Date.now();
  while (!cond()) { if (Date.now() - t > ms) throw new Error("timed out"); await sleep(50); }
}
function mount() {
  view.unmountDiscovery();
  $("main").innerHTML = view.discoveryView(ctx);
  return view.mountDiscovery();
}
function type(el, v) { el.value = v; el.dispatchEvent(new dom.window.Event("input")); }
function tick(el, v) { el.checked = v; el.dispatchEvent(new dom.window.Event("change")); }

const NET = { available: true, interface: "lo", ipv4: "127.0.0.1", prefixLength: 29, subnet: "127.0.0.0/29",
  gateway: null, transport: "test", dns: [], suggestedRange: "127.0.0.1-127.0.0.6", source: "fake bridge", notes: [] };

// ------------------------------------------------------------------ browser only

await test("browser tab without bridge shows limits and cannot scan", async () => {
  delete globalThis.NetAdminAndroid;
  await mount();
  const p = $("disc-platform").textContent;
  assert.match(p, /Scanning is not possible from a web page/);
  assert.match(p, /Connect to local agent/);
  assert.match($("disc-network").textContent, /Not available in a browser tab/);
  type($("disc-range"), "192.168.1.0/24");
  tick($("disc-auth"), true);
  assert.equal($("disc-start").disabled, true);
  assert.match($("disc-range-check").textContent, /254 addresses/);
  assert.equal(view.discoveryAvailability(false).tone, "warn");
});

await test("range field reports WASM errors", async () => {
  type($("disc-range"), "8.8.8.0/24");
  assert.match($("disc-range-check").textContent, /Only private/);
  type($("disc-range"), "10.0.0.0/20");
  assert.match($("disc-range-check").textContent, /at most 1024/);
});

// ------------------------------------------------------------------ fake bridge

const engine = new Engine({ icmpTimeoutMs: 200, tcpTimeoutMs: 200, nameTimeoutMs: 200, mdnsListenMs: 300 });
globalThis.NetAdminAndroid = {
  version: () => 1,
  networkInfo: () => JSON.stringify(NET),
  startScan: (r) => JSON.stringify(engine.start(r)),
  stopScan: () => engine.stop(),
  refresh: (csv) => JSON.stringify(engine.refresh(csv ? csv.split(",") : [])),
  state: () => JSON.stringify(engine.state()),
};
localStorage.clear();
view.resetDiscoveryState();

await test("Android bridge: start needs authorization, scan completes and is saved", async () => {
  await mount();
  assert.match($("disc-platform").textContent, /Native discovery available/);
  assert.equal($("disc-range").value, "127.0.0.1-127.0.0.6", "range prefilled from suggestedRange");
  assert.match($("disc-network").textContent, /127\.0\.0\.0\/29/);
  assert.match($("disc-network").textContent, /Default gateway\s*Unknown/);
  assert.equal($("disc-start").disabled, true, "disabled until authorized");
  tick($("disc-auth"), true);
  assert.equal($("disc-start").disabled, false);
  $("disc-start").click();
  await until(() => /Complete/.test($("disc-progress").textContent));
  const prog = $("disc-progress").textContent;
  assert.match(prog, /6 \/ 6 probed/);
  assert.match(prog, /Devices found\s*\d+/);
  assert.ok($("disc-progress").querySelector("progress"), "progress bar shown");
  const cards = document.querySelectorAll(".device");
  assert.ok(cards.length >= 1, "at least one device");
  const first = cards[0].textContent;
  assert.match(first, /127\.0\.0\.1/);
  assert.match(first, /MAC address\s*Unknown/, "missing MAC is marked Unknown");
  assert.match(first, /Manufacturer\s*Unknown/);
  assert.match($("disc-message").textContent, /saved on this device/);
  const saved = JSON.parse(localStorage.getItem("netadmin.discovery.last.v1"));
  assert.equal(saved.range, "127.0.0.1-127.0.0.6");
  assert.equal(saved.devices.length, cards.length);
});

await test("saved results show after reopening the screen", async () => {
  view.resetDiscoveryState();
  $("main").innerHTML = "";
  await mount();
  assert.match($("disc-results").textContent, /Saved results from/);
});

await test("Stop cancels a running scan", async () => {
  type($("disc-range"), "127.0.1.0/22");
  tick($("disc-auth"), true);
  $("disc-start").click();
  await until(() => engine.state().running && engine.state().probed > 0);
  assert.equal($("disc-stop").disabled, false);
  const t = Date.now();
  $("disc-stop").click();
  await until(() => /Stopped/.test($("disc-progress").textContent), 8000);
  assert.ok(Date.now() - t < 8000);
  assert.match($("disc-message").textContent, /Scan stopped/);
  assert.equal($("disc-start").disabled, false);
});

await test("Refresh re-checks listed devices and keeps the list", async () => {
  type($("disc-range"), "127.0.0.1-127.0.0.3");
  $("disc-start").click();
  await until(() => /Complete/.test($("disc-progress").textContent));
  const before = document.querySelectorAll(".device").length;
  $("disc-refresh").click();
  await until(() => /Refresh complete/.test($("disc-message").textContent));
  assert.equal(document.querySelectorAll(".device").length, before);
  assert.equal(engine.state().mode, "refresh");
});

await test("engine strings are escaped (no HTML injection)", async () => {
  const evil = { ...JSON.parse(globalThis.NetAdminAndroid.state()), running: true, phase: "probing",
    devices: [{ ip: "127.0.0.9", reachability: "reachable", method: "<b>x</b>", rttMs: 1,
      hostname: "<img src=x onerror=alert(1)>", hostnameSource: "mDNS", names: [], mac: null,
      services: ["<script>"], isGateway: false, isSelf: false }] };
  const real = globalThis.NetAdminAndroid.state;
  globalThis.NetAdminAndroid.state = () => JSON.stringify(evil);
  try {
    await mount();
    await sleep(100);
    assert.equal($("disc-results").querySelector("img, script, b"), null);
    assert.match($("disc-results").textContent, /<img src=x onerror=alert\(1\)>/);
  } finally {
    globalThis.NetAdminAndroid.state = real;
  }
});

view.unmountDiscovery();
const summary = `${results.length - failed}/${results.length} passed`;
console.log(results.join("\n") + `\n\n${summary}`);
if (process.env.UI_TEST_REPORT) await writeFile(process.env.UI_TEST_REPORT, JSON.stringify({ results, summary }, null, 2));
process.exit(failed ? 1 : 0);
