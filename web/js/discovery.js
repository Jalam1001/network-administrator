// Module 1, Network Discovery: the screen. The scan itself is planned and
// interpreted by the WASM core (scan.* operations) and executed by the host;
// this file only shows state and passes on taps. Same behaviour as v0.3.0,
// plus a Network drop-down for devices with more than one network.
import { app, esc, connectAgent, pairLan, lanBase, servedByPhone } from "./app.js";
import { svgIcon } from "./icons.js";
import { ScanDriver } from "./lib/scan.js";
import { store } from "./store.js";
import { onAndroid } from "./host.js";
import { APK_URL, APK_PACKAGE, APP_VERSION } from "./version.js";
import { takeNewCount } from "./inventory.js";

const DOWNLOADED = "netadmin.v1.serverDownloaded";
/** Opens the app's Network Administrator Server through an Android intent link.
 * If the app is not installed, Chrome goes to the fallback: the APK download. */
const startServerLink = () =>
  `intent://server/start#Intent;scheme=netadmin;package=${APK_PACKAGE};S.browser_fallback_url=${encodeURIComponent(APK_URL)};end`;

const PHASE = {
  idle: "Idle", starting: "Starting", probing: "Probing addresses", names: "Looking up names (DNS, mDNS, NetBIOS)",
  neighbors: "Reading the neighbor table", stopping: "Stopping", complete: "Complete", cancelled: "Stopped", failed: "Failed",
};
const REACH = { reachable: ["good", "Reachable"], mdns_only: ["warn", "Seen via mDNS only"], not_responding: ["bad", "Not responding"] };

// Kept for the life of the page, so a scan keeps running while you look at other modules.
const d = {
  askDownload: false,
  lanAddress: null,
  lanCode: "",
  lanBusy: false,
  startTapped: false,
  networkId: null,
  rangeText: "",
  rangeTouched: false,
  authorized: false,
  live: null,
  message: null,
  methodsOpen: false,
  driver: null,
  root: null,
};

const $ = (id) => d.root?.querySelector(`#${id}`);

export function fmtElapsed(ms) {
  const t = Math.max(0, ms) / 1000;
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`;
}

function networks() { return (app.info.networks ?? []).filter((n) => n.available); }
function network() { return networks().find((n) => n.id === d.networkId) ?? null; }
function running() { return !!d.driver?.running; }

function pickNetwork() {
  const list = networks();
  if (!list.some((n) => n.id === d.networkId)) d.networkId = (list.find((n) => n.isDefault) ?? list[0])?.id ?? null;
  if (!d.rangeTouched) d.rangeText = network()?.suggestedRange ?? d.rangeText;
}

function rangeCheck() {
  if (!app.core) return { state: "empty" };
  return app.core.call("range.check", { text: d.rangeText });
}

/** What the device list shows: the live scan for this network, or its saved result. */
function shown() {
  if (d.live && (d.live.network?.id ?? null) === d.networkId) return { ...d.live, savedAt: d.live.running ? null : d.live.savedAt };
  return d.networkId ? store.get(d.networkId) : null;
}

const icon = (t) => ({ "Wi-Fi": "wifi", VPN: "lock", Ethernet: "ethernet", Cellular: "cellular" }[t] ?? "network");
const val = (v, mono = false) => (v === null || v === undefined || v === "" ? "Unknown" : mono ? `<span class="mono">${esc(v)}</span>` : esc(v));

/** Pair with the Android app's server on another phone (or the phone that served this page). */
function lanPanel() {
  if (d.lanAddress === null) d.lanAddress = (lanBase() ?? "").replace(/^https:\/\//, "");
  const e = app.lanError;
  return `<div class="panel mt-12" id="lan-panel"><p><strong>Use a phone on your network</strong></p>
    <p class="small">On the phone with the Network Administrator app: open the menu (three dots), start the server and turn on <strong>Allow other devices on this network</strong>. It shows an address and a pairing code.</p>
    <div class="field mt-8"><label for="lan-address">Phone server address</label>
      <input id="lan-address" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="192.168.1.37:47124" value="${esc(d.lanAddress)}"></div>
    <div class="field mt-8"><label for="lan-code">Pairing code</label>
      <input id="lan-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="6 digits" value="${esc(d.lanCode)}"></div>
    <div class="buttons"><button class="btn primary" type="button" id="lan-connect"${d.lanBusy ? " disabled" : ""}>${d.lanBusy ? "Connecting…" : "Connect to the phone"}</button></div>
    ${e ? `<p class="note bad" id="lan-error">${esc(e.text)}${e.link ? ` <a href="${esc(e.link)}" target="_blank" rel="noopener" id="lan-open">Open ${esc(e.link)}</a>` : ""}</p>` : ""}</div>`;
}

function networksCard() {
  const nets = app.info.networks ?? [];
  if (!app.host.canScan && servedByPhone()) {
    // Opened from the phone server itself: the only thing to do here is pair with that phone.
    return `<section class="card" id="network-card"><h2>Networks on the phone</h2>
      <p>This page comes from the phone with the Network Administrator app. Enter the pairing code the app shows to scan through it.</p>
      ${app.agentState === "lost" ? `<p class="note bad" id="agent-error">The phone stopped answering. This page connects again when it is back (check that the server runs and Allow other devices is on).</p>` : ""}
      ${lanPanel()}</section>`;
  }
  if (!app.host.canScan) {
    const st = app.agentState;
    const downloaded = localStorage.getItem(DOWNLOADED) === "1";
    const steps = onAndroid()
      ? (d.askDownload
        ? `<div class="panel" id="download-ask"><p><strong>Download the Network Administrator app?</strong></p>
          <p class="small">It is the server this page scans through (about 300 KB, from the project's GitHub). After the download, open it: Android asks whether to install it. Then come back here and tap Start the server.</p>
          <div class="buttons"><a class="btn primary" id="download-yes" href="${esc(APK_URL)}" download>Download</a><button class="btn" type="button" id="download-no">Not now</button></div></div>`
        : `<p>To scan from this browser, this page needs the Network Administrator Server, which comes with the Android app.</p>
          <div class="buttons">
            <a class="btn${downloaded ? " primary" : ""}" id="start-server" href="${esc(startServerLink())}">Start the server</a>
            <button class="btn${downloaded ? "" : " primary"}" type="button" id="download-server">${downloaded ? "Download again" : "Download the server"}</button></div>
          <p class="small">${downloaded
            ? "Installed it? Tap Start the server. This page cannot see whether the app is installed: if it is not, Start opens the download instead."
            : "First time: tap Download the server and install it. If the app is already installed, tap Start the server."} The app's own <strong>Network Administrator Server</strong> icon starts it too.</p>
          ${d.startTapped && !app.host.canScan ? `<p class="note" id="start-wait">Waiting for the server… If nothing happens within a few seconds, the app may not be installed yet.</p>` : ""}`)
      : `<p>On a computer, the small local agent does the scanning for this page. On an Android phone or tablet, use the Network Administrator app.</p>
      <ol class="planned-list small"><li>Download network-administrator-agent-v${APP_VERSION}.zip from the <a href="https://github.com/Jalam1001/network-administrator/releases/latest" target="_blank" rel="noopener">latest release</a> and unzip it.</li>
      <li>In a terminal there, run <code class="mono">node netadmin-agent.mjs serve</code> (Node 18 or newer).</li><li>Come back here. This page connects by itself within a few seconds.</li></ol>`;
    const state = st === "needs-tap"
      ? `<p class="note">This browser asks your permission before a web page can reach a server on this device. Tap the button, then choose Allow.</p>`
      : st === "blocked"
        ? `<p class="note bad">This browser blocks this page from reaching the server. In the site settings for this page, allow Local network (or Loopback network), then reload.</p>`
        : `<p class="note" id="agent-looking">${st === "lost" ? "The server stopped." : "Looking for the server"} · checking every few seconds.</p>`;
    return `<section class="card" id="network-card"><h2>Networks on this device</h2>
      <p class="notice">This page cannot scan by itself: browsers do not let web pages open network sockets.</p>
      ${steps}${state}${lanPanel()}
      <div class="buttons"><button class="btn primary" type="button" id="agent-connect">${st === "needs-tap" ? "Connect to the server" : "Connect now"}</button></div>
      ${app.agentError ? `<p class="note bad" id="agent-error">${esc(app.agentError)}</p>` : ""}</section>`;
  }
  const rows = nets.map((n) => `<div class="net-row" id="net-${esc(n.interface)}">${svgIcon(icon(n.transport))}<div>
      <strong>${esc(n.transport)} · ${esc(n.interface ?? "unknown")}</strong>${n.isDefault ? ' <span class="badge info">Default</span>' : ""}
      <dl class="kv small mt-6"><dt>IPv4 address</dt><dd>${val(n.ipv4 && n.prefixLength != null ? `${n.ipv4}/${n.prefixLength}` : n.ipv4, true)}</dd>
      <dt>Subnet</dt><dd>${val(n.subnet, true)}</dd><dt>Default gateway</dt><dd>${val(n.gateway, true)}</dd>
      <dt>DNS servers</dt><dd>${val(n.dns.join(", "), true)}</dd><dt>MAC address</dt><dd>${val(n.selfMac, true)}</dd></dl>
      ${n.notes.map((t) => `<p class="note">${esc(t)}</p>`).join("")}</div></div>`).join("");
  const general = (app.info.notes ?? []).map((t) => `<p class="note">${esc(t)}</p>`).join("");
  return `<section class="card" id="network-card"><h2>Networks on this device</h2>${rows || ""}${general}
    <p class="note">Source: ${esc(app.info.source ?? "unknown")}</p></section>`;
}

function scanCard() {
  const opts = networks().map((n) => `<option value="${esc(n.id)}"${n.id === d.networkId ? " selected" : ""}>${esc(n.label)}${n.isDefault ? " (default)" : ""}</option>`).join("");
  return `<section class="card" id="scan-card"><h2>Scan</h2>
    <div class="field"><label for="network-select">Network</label>
      <select id="network-select"${networks().length ? "" : " disabled"}>${opts || "<option>No network to scan</option>"}</select></div>
    <div class="field"><label for="range-input">IP address range</label>
      <input id="range-input" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="192.168.1.0/24" value="${esc(d.rangeText)}" aria-describedby="range-check">
      <p id="range-check" class="note" aria-live="polite"></p></div>
    <label class="check" for="auth-checkbox"><input type="checkbox" id="auth-checkbox"${d.authorized ? " checked" : ""}><span>I administer this network or have permission to scan it.</span></label>
    <div class="buttons"><button class="btn primary" type="button" id="start-scan">Start Scan</button>
      <button class="btn" type="button" id="stop-scan">Stop Scan</button><button class="btn" type="button" id="refresh">Refresh</button></div>
    <p class="note">Refresh re-reads the network details and re-checks every listed device.</p>
    <p id="scan-message" aria-live="polite"></p>
    <div id="scan-progress" hidden></div></section>`;
}

function resultsCard() {
  return `<section class="card" id="results-card"><div class="card-head"><h2 id="results-title">Devices</h2>
    <button class="link-btn" type="button" id="clear-saved" hidden>Clear saved results</button></div><div id="results-body"></div></section>`;
}

function updateControls() {
  if (!d.root) return;
  const r = rangeCheck();
  const rc = $("range-check");
  const input = $("range-input");
  if (rc) {
    rc.className = `note${r.state === "invalid" ? " bad" : r.state === "ok" ? " good" : ""}`;
    rc.textContent = r.state === "ok" ? r.description : r.state === "invalid" ? r.message : "Enter a range to scan.";
    input.setAttribute("aria-invalid", String(r.state === "invalid"));
  }
  const busy = running();
  const can = app.host.canScan && !!app.core;
  if (input) input.disabled = busy || !can;
  if ($("network-select")) $("network-select").disabled = busy || !can || networks().length === 0;
  if ($("auth-checkbox")) $("auth-checkbox").disabled = busy || !can;
  if ($("start-scan")) $("start-scan").disabled = !can || busy || !d.authorized || r.state !== "ok";
  if ($("stop-scan")) $("stop-scan").disabled = !busy;
  if ($("refresh")) $("refresh").disabled = !can || busy || !d.authorized;
  const msg = $("scan-message");
  if (msg) {
    msg.textContent = d.message?.text ?? "";
    msg.className = d.message ? `note ${d.message.tone ?? ""}` : "";
  }
}

function updateProgress() {
  const p = $("scan-progress");
  const s = d.live;
  if (!p) return;
  if (!s || !s.startedAt || (s.network?.id ?? null) !== d.networkId) { p.hidden = true; return; }
  p.hidden = false;
  const phase = (s.mode === "refresh" ? "Refresh: " : "") + (PHASE[s.phase] ?? s.phase);
  p.innerHTML = `<div class="card-head"><strong id="scan-phase">${esc(phase)}</strong><span class="muted small">${s.probed} / ${s.total} probed</span></div>
    <progress max="${Math.max(1, s.total)}" value="${s.probed}" aria-label="Addresses probed"></progress>
    <div class="stats"><dl class="kv"><dt>Elapsed</dt><dd id="elapsed">${fmtElapsed(s.elapsedMs)}</dd></dl><dl class="kv"><dt>Devices found</dt><dd id="found">${s.found}</dd></dl></div>
    <dl class="kv"><dt>Range</dt><dd>${val(s.range, true)}</dd></dl>${s.error ? `<p class="note bad">${esc(s.error)}</p>` : ""}`;
}

function savedHeader(r) {
  const n = r.devices.length;
  const t = new Date(r.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return `Saved results from ${t}: ${n} device${n === 1 ? "" : "s"} in ${r.range ?? "unknown range"}`
    + (r.platform ? `, scanned by ${r.platform}` : "") + (r.phase === "cancelled" ? " (scan was stopped early)" : "")
    + (r.importedFrom ? ", carried over from v0.3.0" : "") + ".";
}

function deviceCard(x) {
  const [tone, label] = REACH[x.reachability] ?? ["plan", "Unknown"];
  const tags = [x.isSelf && "This device", x.isGateway && "Default gateway"].filter(Boolean);
  const src = (s) => (s ? `<small>${esc(s)}</small>` : "");
  const other = (x.names ?? []).slice(1).map((n) => `${n.name} (${n.source})`).join(", ");
  return `<article class="device${x.reachability === "not_responding" ? " off" : ""}" id="device-${esc(x.ip)}">
    <div class="device-head"><span class="ip">${esc(x.ip)}</span><span class="badge ${tone}">${label}</span></div>
    ${tags.length ? `<div class="tags">${tags.map((t) => `<span class="badge info">${t}</span>`).join("")}</div>` : ""}
    <dl class="kv"><dt>Hostname</dt><dd>${val(x.hostname)}${src(x.hostname && x.hostnameSource)}</dd>
      <dt>MAC address</dt><dd>${val(x.mac, true)}${src(x.mac && x.macSource)}</dd>
      <dt>Manufacturer</dt><dd>${val(x.manufacturer)}${x.manufacturer == null && x.mac && x.manufacturerNote ? src(x.manufacturerNote) : ""}</dd>
      <dt>Response time</dt><dd>${x.rttMs == null ? "Unknown" : `${x.rttMs} ms`}</dd>
      <dt>Detected by</dt><dd>${val(x.method)}</dd>
      ${other ? `<dt>Other names</dt><dd>${esc(other)}</dd>` : ""}
      ${x.services?.length ? `<dt>mDNS services</dt><dd class="mono">${esc(x.services.join(", "))}</dd>` : ""}</dl></article>`;
}

function updateResults() {
  const body = $("results-body");
  if (!body) return;
  const r = shown();
  const saved = d.networkId ? store.get(d.networkId) : null;
  $("clear-saved").hidden = !saved;
  if (!r) {
    body.innerHTML = `<p class="note">${app.host.canScan ? "No results yet. Start a scan." : "No results on this device."}</p>`;
    $("results-title").textContent = "Devices";
    return;
  }
  $("results-title").textContent = `Devices (${r.devices.length})`;
  const header = r.savedAt ? `<p class="note" id="saved-header">${esc(savedHeader(r))}</p>` : "";
  const list = r.devices.length ? `<div class="devices">${r.devices.map(deviceCard).join("")}</div>` : `<p class="note">No devices answered.</p>`;
  const methods = r.methods?.length
    ? `<button class="link-btn" type="button" id="methods-toggle" aria-expanded="${d.methodsOpen}">${d.methodsOpen ? "Hide how these results were obtained" : "How these results were obtained"}</button>
       ${d.methodsOpen ? `<ul class="methods" id="methods">${r.methods.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}` : "";
  const inv = r.network?.subnet ?? r.range;
  const topo = r.devices.length && !r.running ? `<div class="buttons mt-8"><a class="btn" href="#/m/topology" id="show-topology">${svgIcon("topology")}Show in Topology</a>
    <a class="btn" href="#/m/inventory${inv ? `?net=${encodeURIComponent(inv)}` : ""}" id="open-inventory">${svgIcon("inventory")}Open in Inventory</a></div>` : "";
  body.innerHTML = header + list + methods + topo;
}

function updateAll() {
  pickNetwork();
  updateControls();
  updateProgress();
  updateResults();
}

function onSnapshot(s) {
  d.live = s;
  if (!d.root) return;
  updateProgress();
  updateResults();
  if (!s.running) updateControls();
}

function finished(s, kind) {
  const id = s.network?.id ?? d.networkId;
  const saved = store.save(id, s);
  if (saved) d.live = saved;
  const what = kind === "refresh" ? "Refresh" : "Scan";
  const verb = s.phase === "cancelled" ? "stopped" : "complete";
  const fresh = saved ? takeNewCount() : 0;
  d.message = { text: `${what} ${verb}: ${s.found} device${s.found === 1 ? "" : "s"}.${saved ? " Results saved on this device." : " Results could not be saved."}${fresh ? ` ${fresh} new device${fresh === 1 ? "" : "s"} in Device Inventory.` : ""}`, tone: s.phase === "cancelled" ? "warn" : "good" };
  app.emit();
  if (d.root) updateAll();
}

function begin(kind) {
  const net = network();
  if (!net || !app.core) return;
  if (!d.driver) d.driver = new ScanDriver(app.core, app.host, onSnapshot);
  d.driver.host = app.host;
  d.message = null;
  let r;
  if (kind === "refresh") {
    const list = shown()?.devices ?? [];
    if (list.length === 0) {
      d.message = { text: "Network details re-read. There are no listed devices to re-check." };
      updateControls();
      return;
    }
    r = d.driver.refresh({ devices: list, network: net, host: app.rawInfo, range: shown()?.range });
  } else {
    r = d.driver.start({ range: d.rangeText, network: net, host: app.rawInfo });
  }
  if (!r.ok) {
    d.message = { text: r.message, tone: "bad" };
  } else {
    d.driver.done.then((s) => finished(s, kind));
  }
  updateControls();
}

export function mountDiscovery(main) {
  d.root = main;
  pickNetwork();
  main.innerHTML = networksCard() + scanCard() + resultsCard();
  main.oninput = (e) => {
    if (e.target.id === "range-input") { d.rangeText = e.target.value; d.rangeTouched = true; updateControls(); }
    else if (e.target.id === "lan-address") d.lanAddress = e.target.value;
    else if (e.target.id === "lan-code") d.lanCode = e.target.value;
  };
  main.onchange = (e) => {
    if (e.target.id === "auth-checkbox") { d.authorized = e.target.checked; updateControls(); }
    if (e.target.id === "network-select") {
      d.networkId = e.target.value;
      d.rangeTouched = false;
      d.rangeText = network()?.suggestedRange ?? "";
      $("range-input").value = d.rangeText;
      d.message = null;
      updateAll();
    }
  };
  main.onclick = async (e) => {
    const link = e.target.closest("a");
    if (link?.id === "download-yes") {
      localStorage.setItem(DOWNLOADED, "1");
      d.askDownload = false;
      setTimeout(onAppChange, 300); // let the download start first
      return;
    }
    if (link?.id === "start-server") {
      d.startTapped = true;
      setTimeout(() => { if (d.root) onAppChange(); }, 300);
      return; // the link itself opens the app
    }
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.id === "start-scan") begin("scan");
    else if (b.id === "stop-scan") d.driver?.stop();
    else if (b.id === "refresh") { await app.refreshNetworks(); begin("refresh"); }
    else if (b.id === "clear-saved") {
      store.clear(d.networkId);
      if (!running()) d.live = null;
      d.message = null;
      updateAll();
    } else if (b.id === "methods-toggle") { d.methodsOpen = !d.methodsOpen; updateResults(); }
    else if (b.id === "download-server") { d.askDownload = true; onAppChange(); }
    else if (b.id === "download-no") { d.askDownload = false; onAppChange(); }
    else if (b.id === "lan-connect") {
      d.lanBusy = true;
      onAppChange();
      const ok = await pairLan(d.lanAddress, d.lanCode);
      d.lanBusy = false;
      if (ok) d.lanCode = "";
      if (d.root) mountDiscovery(d.root);
    }
    else if (b.id === "agent-connect") {
      b.disabled = true;
      b.textContent = "Connecting…";
      await connectAgent();
      if (d.root) mountDiscovery(d.root);
    }
  };
  app.listeners.add(onAppChange);
  updateAll();
}

function onAppChange() {
  if (!d.root) return;
  // Networks changed (Android callback, agent connected or Refresh): redraw the networks card only.
  const card = $("network-card");
  const before = d.networkId;
  pickNetwork();
  if (card) card.outerHTML = networksCard();
  if ($("network-select") && (before !== d.networkId || $("network-select").options.length !== networks().length)) {
    $("scan-card").outerHTML = scanCard();
  }
  updateAll();
}

/** True while a Discovery scan or refresh runs (Topology checks it before its own Refresh). */
export const scanRunning = () => running();
export const isAuthorized = () => d.authorized;
export function setAuthorized(v) { d.authorized = !!v; }

/**
 * Topology's Refresh: re-check the listed devices of each saved network that
 * this device is on now, one network after another, with the same driver as
 * Discovery's Refresh (the core runs one scan at a time). Returns
 * {done: [network labels], skipped: [labels], message}.
 */
export async function refreshSaved(onProgress = () => {}) {
  const out = { done: [], skipped: [] };
  if (!app.core || !app.host.canScan) return { ...out, message: "This page cannot scan here." };
  if (running()) return { ...out, message: "A scan is already running in Network Discovery." };
  if (!d.authorized) return { ...out, message: "Tick the permission box first." };
  await app.refreshNetworks();
  if (!d.driver) d.driver = new ScanDriver(app.core, app.host, onSnapshot);
  d.driver.host = app.host;
  for (const saved of Object.values(store.all())) {
    const net = networks().find((n) => n.id === saved.network?.id);
    const label = saved.network?.label ?? saved.range ?? "a network";
    if (!net || !saved.devices?.length) { out.skipped.push(label); continue; }
    onProgress(label);
    const r = d.driver.refresh({ devices: saved.devices, network: net, host: app.rawInfo, range: saved.range });
    if (!r.ok) { out.skipped.push(label); continue; }
    const snap = await d.driver.done;
    const kept = store.save(net.id, snap);
    if (kept) d.live = kept;
    out.done.push(label);
  }
  app.emit();
  return out;
}

export function unmountDiscovery() {
  app.listeners.delete(onAppChange);
  d.root = null;
}

// For the tests: the screen's state without the DOM.
export const discoveryState = d;
