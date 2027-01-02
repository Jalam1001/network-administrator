// The shared app shell: top bar, module menu, dashboard, placeholder pages,
// theme, About and the local agent. The same file runs on GitHub Pages and
// inside the Android app. All decisions about networks are made by the WASM
// core (js/lib/core.js); see js/discovery.js for module 1.
import { APP_NAME, APP_VERSION, APP_BUILD, LAN_PORT } from "./version.js";
import { MODULES, moduleById } from "./modules.js";
import { svgIcon } from "./icons.js";
import { loadCore } from "./lib/core.js";
import { detectHost, AgentHost, BrowserHost, loopbackPermission, localPermission, onAndroid, savedLan, saveLan, normalizeAddress } from "./host.js";
import { store, importV030 } from "./store.js";
import { mountDiscovery, unmountDiscovery } from "./discovery.js";
import { mountTopology, unmountTopology } from "./topology.js";
import { mountInventory, unmountInventory, ensureInventory, inventoryCounts } from "./inventory.js";
import { mountDiagnostics, unmountDiagnostics } from "./diagnostics.js";
import { mountRemote, unmountRemote, remoteCounts } from "./remote.js";
import { mountServices, unmountServices, servicesCounts, initServices } from "./services.js";

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (s) => document.querySelector(s);

export const app = {
  core: null,
  coreError: null,
  selftest: null,
  host: detectHost(),
  rawInfo: null,
  info: { networks: [], notes: [] },
  agentError: null,
  /** Local server state for a browser: "looking", "needs-tap" (the browser will ask permission), "blocked", "connected", "lost". */
  agentState: "looking",
  /** A phone server on the network: the last problem, as {text, link?}. */
  lanError: null,
  listeners: new Set(),
  /** Re-read the host's networks; the core describes them. */
  async refreshNetworks() {
    try {
      this.rawInfo = await this.host.hostInfo();
      this.info = this.core ? this.core.call("net.describe", { host: this.rawInfo }) : { networks: [], notes: [] };
    } catch (e) {
      this.info = { networks: [], notes: [`Could not read network details: ${e.message ?? e}`] };
    }
    this.emit();
  },
  emit() { for (const f of this.listeners) f(); },
};

// ------------------------------------------------------------------ theme

function applyTheme() {
  const t = store.settings().theme;
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}

// ------------------------------------------------------------- navigation

function navList(current) {
  const item = (href, icon, label, active, planned) =>
    `<li><a href="${href}"${active ? ' aria-current="page"' : ""}${planned ? ' class="planned"' : ""}>${svgIcon(icon)}<span>${esc(label)}${planned ? "<small>Planned</small>" : ""}</span></a></li>`;
  return `<ul class="nav-list">${item("#/", "home", "Dashboard", current === "dashboard")}${MODULES.map((m) =>
    item(`#/m/${m.id}`, m.id, `${m.n}  ${m.title}`, current === m.id, !m.implemented)).join("")}</ul>`;
}

function openDrawer(open) {
  $("#drawer").hidden = !open;
  $("#drawer-scrim").hidden = !open;
  $("#menu-button").setAttribute("aria-expanded", String(open));
  if (open) $("#drawer a[aria-current]")?.focus();
}

function overflowMenu() {
  const t = store.settings().theme;
  const radio = (v, label) => `<button type="button" role="menuitemradio" aria-checked="${t === v}" data-theme-pick="${v}">${label}</button>`;
  let agent = "";
  if (app.host.kind === "android") agent = `<hr><h3>Phone server</h3><div id="phone-server"><p class="small menu-note">Reading…</p></div>`;
  if (app.host.kind !== "android") {
    const where = onAndroid() ? "the Network Administrator Server icon" : "node netadmin-agent.mjs serve";
    agent = `<hr><h3>Local server</h3>` + (app.host.kind === "agent"
      ? `<p class="small menu-note">Connected${app.host.lan ? ` to the phone server at <span class="mono">${esc(app.host.base)}</span>` : app.host.server === "android" ? " to the Android app" : ""}, version ${esc(app.host.version)}</p>`
        + (app.host.lan ? `<button type="button" role="menuitem" data-action="lan-forget">Forget this phone server</button>` : "")
      : `<p class="small menu-note">${app.agentState === "blocked" ? "This browser blocks the page from reaching the server. Allow it in this site's settings." : `Not found. Start it with ${esc(where)}; this page connects by itself.`}</p>`
        + `<button type="button" role="menuitem" data-action="agent-on">Connect now</button>`);
  }
  return `<h3>Theme</h3>${radio("system", "System")}${radio("light", "Light")}${radio("dark", "Dark")}${agent}<hr><button type="button" role="menuitem" data-action="about">About</button>`;
}

/** The app's own server, in the Android app's menu: start and stop it, allow other devices, see the address and pairing code. */
function phoneServerHtml(st) {
  const on = st.running;
  let h = `<p class="small menu-note" id="ps-state">${on ? "Running on this phone. A browser on this phone connects by itself." : esc(st.error ?? "Off.")}</p>
    <button type="button" role="menuitem" data-action="ps-toggle" id="ps-toggle" class="menu-btn${on ? " stop" : ""}">${on ? "Stop the server" : "Start the server"}</button>
    <label class="menu-check"><input type="checkbox" id="ps-lan"${st.lanAllowed ? " checked" : ""}> Allow other devices on this network</label>`;
  // What another device needs comes first, in large type, right under its switch (Javed, 31 Dec: "No port no 6 digit").
  if (st.lanAddress) {
    h += `<div class="menu-pair"><p class="small menu-note">On another device, open the web app, then enter this address and code:</p>
      <p class="menu-big mono" id="ps-address">${esc(st.lanAddress)}</p>
      <p class="small menu-note">Pairing code</p><p class="menu-code mono" id="ps-code">${esc(st.lanCode ?? "")}</p></div>`;
  } else if (st.lanAllowed && on && st.lanError) h += `<p class="small menu-note bad">${esc(st.lanError)}</p>`;
  else if (st.lanAllowed && !on) h += `<p class="small menu-note">Other devices can connect while the server runs.</p>`;
  h += `<label class="menu-check"><input type="checkbox" id="ps-ssh"${st.sshAllowed ? " checked" : ""}> Allow remote administration (SSH) through this server</label>
    <p class="small menu-note">${st.sshAllowed ? "On. Only browsers paired with this phone can use it. Passwords and keys stay in this app." : "Off. Paired pages can scan through the server but cannot open SSH connections."}</p>`;
  if (st.lanAddress) {
    h += `<button type="button" role="menuitem" data-action="ps-newcode">New pairing code</button>
      <p class="small menu-note">The code stays the same until you ask for a new one. While other devices are allowed, the phone stays awake so they can reach it. Turn this off when you are done.</p>
      <p class="small menu-note">The first time, the browser warns that it does not know this phone's certificate. That is expected: the certificate was made on this phone. Choose Advanced, then Proceed. To be sure it is this phone, its certificate's SHA-256 fingerprint is:</p>
      <p class="small menu-note mono menu-fp" id="ps-fingerprint">${esc(st.lanFingerprint ?? "")}</p>
      <button type="button" role="menuitem" data-action="ps-forget">Forget paired devices (${st.paired ?? 0})</button>`;
  }
  return h;
}

let serverTimer = null;
async function refreshPhoneServer(cmd = "status", extra = {}) {
  const el = $("#phone-server");
  if (!el || app.host.kind !== "android") return;
  const m = await app.host.ask("server", { cmd, ...extra });
  const now = $("#phone-server");
  if (!now || !m?.server) return;
  // The menu asks for the state every 2 s. Redraw only when it changed: a redraw
  // replaces the buttons, and a tap that lands during it would be lost.
  const html = phoneServerHtml(m.server);
  if (now.dataset.html === html && cmd === "status") return;
  now.dataset.html = html;
  now.innerHTML = html;
}

function showOverflow(open) {
  const m = $("#overflow");
  clearInterval(serverTimer);
  if (open) {
    m.innerHTML = overflowMenu();
    m.hidden = false;
    m.querySelector("button")?.focus();
    if (app.host.kind === "android") {
      refreshPhoneServer();
      serverTimer = setInterval(() => { if (!m.hidden) refreshPhoneServer(); }, 2000); // the pairing code changes after each pairing
    }
  } else m.hidden = true;
  $("#more-button").setAttribute("aria-expanded", String(open));
}

/** True when this page was opened from the phone server itself (https://<phone>:47124). */
export const servedByPhone = () => location.protocol === "https:" && location.port === String(LAN_PORT);

/** The phone server this page should use: the paired one, or the phone that served this page. */
export function lanBase() {
  const s = savedLan();
  if (s) return s.base;
  if (location.protocol === "https:" && location.port === String(LAN_PORT)) return location.origin;
  return null;
}

/** Try the paired phone server on the network once. */
async function connectLan({ quiet = true } = {}) {
  const s = savedLan();
  if (!s?.token) return false;
  try {
    app.host = await new AgentHost(s.base, s.token).connect(quiet ? 2500 : 4000);
    app.agentError = null;
    app.lanError = null;
    app.agentState = "connected";
    await app.refreshNetworks();
    return true;
  } catch (e) {
    if (e.code === "not_paired") {
      saveLan({ base: s.base });
      app.lanError = { text: "The phone server no longer knows this browser (its paired devices were forgotten). Enter the pairing code again." };
      app.emit();
    }
    return false;
  }
}

/** Pair with a phone server: the address and code the app shows. Called from the Connect to the phone button. */
export async function pairLan(address, code) {
  const base = normalizeAddress(address, LAN_PORT);
  if (!base) { app.lanError = { text: "That is not an address. Enter it as the app shows it, for example 192.168.1.37:47124." }; app.emit(); return false; }
  if (!/^\d{6}$/.test(String(code ?? "").replace(/\s/g, ""))) { app.lanError = { text: "Enter the 6-digit pairing code the app shows." }; app.emit(); return false; }
  const h = new AgentHost(base);
  if ((await localPermission()) === "denied") {
    app.lanError = { text: "This browser blocks this page from reaching devices on your local network. In this site's settings, allow Local network access, then try again." };
    app.emit();
    return false;
  }
  try {
    // A tap: where the browser asks before a page may reach the local network, it asks now (choose Allow).
    await h.connect(15000);
  } catch (e) {
    const perm = await localPermission();
    if (e.code !== "not_paired" && (perm === "prompt" || perm === "denied")) {
      app.lanError = { text: perm === "denied"
        ? "This browser blocks this page from reaching devices on your local network. In this site's settings, allow Local network access, then try again."
        : "This browser asks before a web page may reach devices on your local network, and it was not allowed. Tap Connect to the phone again and choose Allow." };
      app.emit();
      return false;
    }
    if (e.code !== "not_paired") {
      app.lanError = {
        text: `No answer from ${base}. Check that the server runs and Allow other devices is on. The first time, this browser must also trust the phone's certificate: open the address, check the fingerprint against the app, choose Advanced, then Proceed, and come back here.`,
        link: base + "/",
      };
      app.emit();
      return false;
    }
  }
  try {
    const token = await h.pair(code);
    saveLan({ base, token });
    await h.connect(5000);
  } catch (e) {
    app.lanError = { text: e.code === "wrong_code" ? "That pairing code is not right. Check the code the app shows now (it changes after each pairing)."
      : e.code === "try_later" ? "Too many wrong codes. The phone waits half a minute, then shows a new code." : `Pairing did not work: ${e.message ?? e}` };
    app.emit();
    return false;
  }
  app.host = h;
  app.lanError = null;
  app.agentError = null;
  app.agentState = "connected";
  await app.refreshNetworks();
  return true;
}

/** Try the local server once. Called on a tap, and by the watcher every few seconds. */
export async function connectAgent({ quiet = false } = {}) {
  if (app.host.kind === "android") return false;
  try {
    app.host = await new AgentHost().connect(quiet ? 1200 : 2500);
    app.agentError = null;
    app.agentState = "connected";
    await app.refreshNetworks();
    return true;
  } catch (e) {
    if (await connectLan({ quiet })) return true;
    if (!quiet) {
      app.agentError = onAndroid()
        ? "The server did not answer. Open the Network Administrator Server icon on this phone, then try again."
        : `The local agent did not answer at 127.0.0.1:47123 (${e.message ?? e}). Start it with: node netadmin-agent.mjs serve`;
      app.emit();
    }
    return false;
  }
}

/** A browser looks for the local server every few seconds while the page is visible,
 * connects as soon as it answers, and goes back to view-only if it stops. */
let watching = false;
let missed = 0;
async function watchAgent() {
  if (watching || app.host.kind === "android") return;
  watching = true;
  try {
    if (app.host.kind === "agent") {
      // A phone on the network can be slow to answer while it scans: wait longer for it, and give up
      // only after two missed checks in a row, so a slow answer is not taken for a stopped server.
      try { await app.host.connect(app.host.lan ? 8000 : 2500); missed = 0; } catch (e) {
        if (++missed < 2 && e.code !== "not_paired") return;
        missed = 0;
        if (e.code === "not_paired") {
          const s = savedLan();
          if (s) saveLan({ base: s.base });
          app.lanError = { text: "The phone server no longer knows this browser (its paired devices were forgotten). Enter the pairing code again." };
        }
        const wasLan = app.host.lan;
        app.host = new BrowserHost();
        app.agentState = "lost";
        app.agentError = wasLan
          ? "The phone stopped answering (its server stopped, Allow other devices was turned off, or it left this Wi-Fi). This page goes back to view-only and connects again when the phone is back."
          : "The local server stopped. This page goes back to view-only and connects again when the server is back.";
        await app.refreshNetworks();
      }
      return;
    }
    if (savedLan()?.token && !["prompt", "denied"].includes(await localPermission()) && await connectLan()) return;
    const perm = await loopbackPermission();
    if (perm === "prompt") {
      // Chrome asks the user first; the first request should come from a tap.
      if (app.agentState !== "needs-tap") { app.agentState = "needs-tap"; app.emit(); }
      return;
    }
    if (perm === "denied") {
      if (app.agentState !== "blocked") { app.agentState = "blocked"; app.emit(); }
      return;
    }
    if (!(await connectAgent({ quiet: true })) && app.agentState !== "lost" && app.agentState !== "looking") {
      app.agentState = "looking";
      app.emit();
    }
  } finally {
    watching = false;
  }
}

function startWatching() {
  if (app.host.kind === "android") return;
  setInterval(() => { if (!document.hidden) watchAgent(); }, 3000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) watchAgent(); });
}

function aboutDialog() {
  const d = $("#about");
  const st = app.selftest;
  const where = app.host.kind === "android" ? "Android app (the system WebView runs the shared web app)" : app.host.label;
  d.innerHTML = `<h2 id="about-title">About ${APP_NAME}</h2>
    <dl class="kv mt-12">
      <dt>Version</dt><dd>${APP_VERSION}, build ${esc(APP_BUILD)}</dd>
      <dt>Running in</dt><dd>${esc(where)}</dd>
      <dt>Platform</dt><dd>${esc(app.rawInfo?.platform ?? "Unknown")}</dd>
      <dt>WASM core</dt><dd>${app.core ? `netadmin-core ${esc(app.core.info.version)}, ${app.core.bytes.toLocaleString("en")} bytes` : esc(app.coreError ?? "Not loaded")}</dd>
      <dt>Core self-test</dt><dd>${st ? `${st.passed} of ${st.total} passed` : "Not run"}</dd>
    </dl>
    <p class="small mt-12">Every scan decision is made by the WASM core. The Android app and the local agent only open the sockets it asks for, and only to private, link-local and loopback addresses.</p>
    <p class="small mt-8">Source: <a href="https://github.com/Jalam1001/network-administrator" target="_blank" rel="noopener">github.com/Jalam1001/network-administrator</a></p>
    <div class="buttons mt-16"><button class="btn primary" type="button" id="about-close">Close</button></div>`;
  d.showModal();
  $("#about-close").onclick = () => d.close();
}

// ------------------------------------------------------------------ pages

function statusCard() {
  const ok = app.core && app.selftest && app.selftest.passed === app.selftest.total;
  const where = app.host.kind === "android" ? "Android app" : app.host.label;
  const nets = app.info.networks ?? [];
  const icon = (t) => ({ "Wi-Fi": "wifi", VPN: "lock", Ethernet: "ethernet", Cellular: "cellular" }[t] ?? "network");
  const list = nets.length
    ? nets.map((n) => `<div class="net-row">${svgIcon(icon(n.transport))}<div>${esc(n.transport)} · ${esc(n.interface ?? "unknown")} · <span class="mono">${esc(n.ipv4 ?? "no IPv4")}</span>${n.isDefault ? ' <span class="badge info">Default</span>' : ""}</div></div>`).join("")
    : `<p class="note">${app.host.canScan ? "No active network. Connect to Wi-Fi or Ethernet."
      : onAndroid() ? "This page scans through the Network Administrator Server on this phone. Open Network Discovery to download or start it."
      : "A browser on its own cannot see this device's networks. Run the local agent on this computer; this page finds it by itself."}</p>`;
  return `<section class="card" id="status-card" aria-labelledby="status-title">
    <div class="card-head"><h2 id="status-title">Status</h2><span class="badge ${ok ? "good" : app.core ? "bad" : "warn"}">${ok ? "Ready" : app.core ? "Core problem" : app.coreError ? "Core not loaded" : "Starting"}</span></div>
    <p>Running in: ${esc(where)}${app.core ? ` (WASM core ${esc(app.core.info.version)})` : ""}</p>
    ${app.coreError ? `<p class="note bad">${esc(app.coreError)}</p>` : ""}
    ${app.updateNote ? `<p class="note bad" id="update-note">${esc(app.updateNote)}</p>` : ""}
    <div>${list}</div>
  </section>`;
}

function dashboard() {
  const cards = MODULES.map((m) => `<a class="module-card${m.implemented ? "" : " planned"}" href="#/m/${m.id}" id="module-${m.id}">
      <span class="tile">${svgIcon(m.id)}</span><strong>${m.n}&nbsp; ${esc(m.title)}</strong><p>${esc(m.summary)}</p>
      <span>${m.implemented ? '<span class="badge good">Works</span>' : `<span class="badge plan">Planned for ${esc(m.release)}</span>`}${m.id === "inventory" ? inventoryBadges() : m.id === "remote" ? remoteBadges() : m.id === "services" ? servicesBadges() : ""}</span></a>`).join("");
  return `${statusCard()}<h2>Modules</h2><div class="module-grid">${cards}</div>`;
}

function inventoryBadges() {
  const c = inventoryCounts();
  if (!c) return "";
  return ` <span class="badge info" id="inventory-count">${c.all} known</span>${c.new ? ` <span class="badge warn" id="inventory-new">${c.new} new</span>` : ""}`;
}

function remoteBadges() {
  const c = remoteCounts();
  if (!c) return "";
  return ` <span class="badge info" id="remote-count">${c.hosts} ${c.hosts === 1 ? "host" : "hosts"}</span>${c.last ? `<span class="small block muted" id="remote-last">Last: ${esc(c.last)}</span>` : ""}`;
}

function servicesBadges() {
  const c = servicesCounts();
  if (!c) return "";
  return ` <span class="badge good" id="services-up">${c.up + c.waiting} up</span>${c.down ? ` <span class="badge bad" id="services-down">${c.down} down</span>` : ""}${c.paused ? ` <span class="badge plan" id="services-paused">${c.paused} paused</span>` : ""}`;
}

function placeholder(m) {
  return `<section class="card" id="placeholder-${m.id}">
    <div class="card-head"><h2>${m.n}&nbsp; ${esc(m.title)}</h2><span class="badge plan">Planned for ${esc(m.release)}</span></div>
    <p>${esc(m.summary)}</p>
    <p class="note">This module is not built yet and performs no network operations.</p>
    <h3>Planned scope</h3>
    <ul class="planned-list">${m.planned.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
    <div class="buttons"><a class="btn" href="#/">Back to the dashboard</a></div>
  </section>`;
}

let current = null;

function route() {
  const h = location.hash || "#/";
  const m = /^#\/m\/([a-z]+)/.exec(h);
  const mod = m ? moduleById(m[1]) : null;
  const page = mod ? mod.id : "dashboard";
  if (current === "discovery" && page !== "discovery") unmountDiscovery();
  if (current === "topology" && page !== "topology") unmountTopology();
  if (current === "inventory") unmountInventory();
  if (current === "diagnostics") unmountDiagnostics();
  if (current === "remote") unmountRemote();
  if (current === "services") unmountServices();
  current = page;
  $("#page-title").textContent = mod ? `${mod.n}  ${mod.title}` : APP_NAME;
  $("#page-sub").textContent = mod ? "" : subtitle();
  $("#menu-button").hidden = !!mod;
  $("#back-button").hidden = !mod;
  const main = $("#main");
  if (page === "dashboard") main.innerHTML = dashboard();
  else if (page === "discovery") mountDiscovery(main);
  else if (page === "topology") mountTopology(main);
  else if (page === "inventory") mountInventory(main);
  else if (page === "diagnostics") mountDiagnostics(main);
  else if (page === "remote") mountRemote(main);
  else if (page === "services") mountServices(main);
  else main.innerHTML = placeholder(mod);
  const nav = navList(page);
  $("#sidenav").innerHTML = nav;
  $("#drawer").innerHTML = `<div class="drawer-head"><h2>Modules</h2><button class="icon-btn" type="button" id="drawer-close" aria-label="Close the module menu">${svgIcon("close")}</button></div>${nav}`;
  $("#drawer-close").onclick = () => openDrawer(false);
  openDrawer(false);
  document.title = mod ? `${mod.title} · ${APP_NAME}` : APP_NAME;
}

function subtitle() {
  // One short line under the title; the dashboard's Status card says the rest in full.
  const where = app.host.kind === "android" ? "Android app" : app.host.lan ? "Browser, phone server" : app.host.kind === "agent" ? "Browser, local server" : "Web browser";
  return `v${APP_VERSION} · build ${APP_BUILD} · ${where}`;
}

/** A browser may still run a copy it kept from an older build. build.json is
 * never taken from the copy: if it names another build, get the new service
 * worker and load the page again, once. */
async function checkForNewerBuild() {
  if (app.host.kind === "android" || APP_BUILD === "dev") return;
  try {
    const r = await fetch(new URL("../build.json", import.meta.url), { cache: "no-store" });
    const b = await r.json();
    app.latestBuild = b.build;
    if (!b.build || b.build === APP_BUILD) return;
    try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch { /* no service worker */ }
    if (sessionStorage.getItem("netadmin.reloadedFor") !== b.build) {
      sessionStorage.setItem("netadmin.reloadedFor", b.build);
      location.reload();
    } else {
      app.updateNote = `A newer version (build ${b.build}) is available. Close this page and open it again.`;
      app.emit();
    }
  } catch { /* offline: keep the kept copy */ }
}

function rerenderShell() {
  if (current === "dashboard") $("#main").innerHTML = dashboard();
  $("#page-sub").textContent = current === "dashboard" ? subtitle() : "";
}

// ------------------------------------------------------------------ start

async function start() {
  applyTheme();
  $("#menu-button").innerHTML = svgIcon("menu");
  $("#back-button").innerHTML = svgIcon("back");
  $("#more-button").innerHTML = svgIcon("dots");
  $("#menu-button").onclick = () => openDrawer($("#drawer").hidden);
  $("#drawer-scrim").onclick = () => openDrawer(false);
  $("#back-button").onclick = () => { location.hash = "#/"; };
  $("#more-button").onclick = (e) => { e.stopPropagation(); showOverflow($("#overflow").hidden); };
  document.addEventListener("click", (e) => { if (!$("#overflow").contains(e.target)) showOverflow(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { showOverflow(false); openDrawer(false); } });
  $("#overflow").onchange = async (e) => {
    if (e.target.id === "ps-lan") { e.target.disabled = true; await refreshPhoneServer("lan", { on: e.target.checked }); }
    if (e.target.id === "ps-ssh") { e.target.disabled = true; await refreshPhoneServer("ssh", { on: e.target.checked }); }
  };
  $("#overflow").onclick = async (e) => {
    if (e.target.closest("label")) { e.stopPropagation(); return; }
    const b = e.target.closest("button");
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.themePick) { store.setSettings({ theme: b.dataset.themePick }); applyTheme(); showOverflow(false); }
    else if (b.dataset.action === "about") { showOverflow(false); aboutDialog(); }
    else if (b.dataset.action === "lan-forget") {
      saveLan(null);
      app.host = new BrowserHost();
      app.agentState = "looking";
      await app.refreshNetworks();
      showOverflow(false);
    }
    else if (b.dataset.action === "ps-toggle") { b.disabled = true; await refreshPhoneServer(b.textContent.startsWith("Stop") ? "stop" : "start"); }
    else if (b.dataset.action === "ps-forget") { b.disabled = true; await refreshPhoneServer("forget"); }
    else if (b.dataset.action === "ps-newcode") { b.disabled = true; await refreshPhoneServer("newcode"); }
    else if (b.dataset.action === "agent-on") { b.disabled = true; b.textContent = "Connecting…"; await connectAgent(); showOverflow(true); }
  };
  window.addEventListener("hashchange", route);
  app.listeners.add(rerenderShell);
  route();

  try {
    const t0 = performance.now();
    app.core = await loadCore(fetch(new URL("../wasm/netadmin_core.wasm", import.meta.url), { cache: "no-cache" }));
    app.coreLoadMs = performance.now() - t0;
    app.selftest = app.core.call("core.selftest");
  } catch (e) {
    app.coreError = `The WASM core could not be loaded: ${e.message ?? e}`;
  }
  checkForNewerBuild();
  if (app.host.kind !== "android") await watchAgent();
  app.host.onNetworksChanged(() => app.refreshNetworks());
  if (app.host.kind !== "agent") await app.refreshNetworks();
  if (app.core) {
    try { if (await importV030(app.core, app.host, app.info.networks)) app.emit(); } catch { /* nothing to carry over */ }
    try { ensureInventory(); app.emit(); } catch { /* storage disabled: the inventory is built when first opened */ }
    initServices();
  }
  startWatching();
  app.pairLan = pairLan; // for the emulator check of a second page pairing from another origin
  window.__netadmin = app; // read by the Android instrumented tests and the browser tests
  document.documentElement.dataset.ready = "1";

  if ("serviceWorker" in navigator && app.host.kind !== "android" && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline copy is optional */ });
  }
}

start();
