// The shared app shell: top bar, module menu, dashboard, placeholder pages,
// theme, About and the local agent. The same file runs on GitHub Pages and
// inside the Android app. All decisions about networks are made by the WASM
// core (js/lib/core.js); see js/discovery.js for module 1.
import { APP_NAME, APP_VERSION, APP_BUILD } from "./version.js";
import { MODULES, moduleById } from "./modules.js";
import { svgIcon } from "./icons.js";
import { loadCore } from "./lib/core.js";
import { detectHost, AgentHost, BrowserHost, loopbackPermission, onAndroid } from "./host.js";
import { store, importV030 } from "./store.js";
import { mountDiscovery, unmountDiscovery } from "./discovery.js";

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
  if (app.host.kind !== "android") {
    const where = onAndroid() ? "the Network Administrator Server icon" : "node netadmin-agent.mjs serve";
    agent = `<hr><h3>Local server</h3>` + (app.host.kind === "agent"
      ? `<p class="small menu-note">Connected${app.host.server === "android" ? " to the Android app" : ""}, version ${esc(app.host.version)}</p>`
      : `<p class="small menu-note">${app.agentState === "blocked" ? "This browser blocks the page from reaching the server. Allow it in this site's settings." : `Not found. Start it with ${esc(where)}; this page connects by itself.`}</p>`
        + `<button type="button" role="menuitem" data-action="agent-on">Connect now</button>`);
  }
  return `<h3>Theme</h3>${radio("system", "System")}${radio("light", "Light")}${radio("dark", "Dark")}${agent}<hr><button type="button" role="menuitem" data-action="about">About</button>`;
}

function showOverflow(open) {
  const m = $("#overflow");
  if (open) {
    m.innerHTML = overflowMenu();
    m.hidden = false;
    m.querySelector("button")?.focus();
  } else m.hidden = true;
  $("#more-button").setAttribute("aria-expanded", String(open));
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
async function watchAgent() {
  if (watching || app.host.kind === "android") return;
  watching = true;
  try {
    if (app.host.kind === "agent") {
      try { await app.host.connect(2000); } catch {
        app.host = new BrowserHost();
        app.agentState = "lost";
        app.agentError = "The local server stopped. This page goes back to view-only and connects again when the server is back.";
        await app.refreshNetworks();
      }
      return;
    }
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
      <span>${m.implemented ? '<span class="badge good">Works</span>' : `<span class="badge plan">Planned for ${esc(m.release)}</span>`}</span></a>`).join("");
  return `${statusCard()}<h2>Modules</h2><div class="module-grid">${cards}</div>`;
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
  current = page;
  $("#page-title").textContent = mod ? `${mod.n}  ${mod.title}` : APP_NAME;
  $("#page-sub").textContent = mod ? "" : subtitle();
  $("#menu-button").hidden = !!mod;
  $("#back-button").hidden = !mod;
  const main = $("#main");
  if (page === "dashboard") main.innerHTML = dashboard();
  else if (page === "discovery") mountDiscovery(main);
  else main.innerHTML = placeholder(mod);
  const nav = navList(page);
  $("#sidenav").innerHTML = nav;
  $("#drawer").innerHTML = `<div class="drawer-head"><h2>Modules</h2><button class="icon-btn" type="button" id="drawer-close" aria-label="Close the module menu">${svgIcon("close")}</button></div>${nav}`;
  $("#drawer-close").onclick = () => openDrawer(false);
  openDrawer(false);
  document.title = mod ? `${mod.title} · ${APP_NAME}` : APP_NAME;
}

function subtitle() {
  return `v${APP_VERSION} · build ${APP_BUILD} · ${app.host.kind === "android" ? "Android app" : app.host.label}`;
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
  $("#overflow").onclick = async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    e.stopPropagation();
    if (b.dataset.themePick) { store.setSettings({ theme: b.dataset.themePick }); applyTheme(); showOverflow(false); }
    else if (b.dataset.action === "about") { showOverflow(false); aboutDialog(); }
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
  }
  startWatching();
  window.__netadmin = app; // read by the Android instrumented tests and the browser tests
  document.documentElement.dataset.ready = "1";

  if ("serviceWorker" in navigator && app.host.kind !== "android" && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(() => { /* offline copy is optional */ });
  }
}

start();
