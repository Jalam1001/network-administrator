import { APP_NAME, APP_VERSION } from "./version.js";
import { MODULES, ICONS } from "./modules.js";
import { instantiateCore, runSelfTest } from "./selftest.js";
import { discoveryView, mountDiscovery, unmountDiscovery, updateDiscovery, discoveryAvailability }
  from "./discovery/view.js";

const state = {
  wasm: { status: "loading", report: null, error: null, bytes: null, core: null },
};

const isAndroidApp = /NetworkAdministratorAndroid\//.test(navigator.userAgent);
const platformLabel = isAndroidApp ? "Android app (WebView)" : "Web browser";

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function loadWasm() {
  try {
    const res = await fetch("wasm/netadmin_core.wasm", { cache: "no-cache" });
    const bytes = res.headers.get("content-length");
    const core = await instantiateCore(res);
    state.wasm.core = core;
    state.wasm.report = runSelfTest(core, APP_VERSION);
    state.wasm.bytes = bytes ? Number(bytes) : null;
    state.wasm.status = state.wasm.report.failed === 0 ? "ok" : "fail";
  } catch (e) {
    state.wasm.status = "error";
    state.wasm.error = String(e && e.message || e);
  }
  render();
}

function wasmSummary() {
  const w = state.wasm;
  if (w.status === "loading") return { tone: "pending", text: "Loading…" };
  if (w.status === "error") return { tone: "bad", text: "Failed to load" };
  const r = w.report;
  return {
    tone: w.status === "ok" ? "good" : "bad",
    text: `Self-test ${r.passed}/${r.total} passed`,
  };
}

function overallStatus() {
  const w = state.wasm.status;
  if (w === "loading") return { tone: "pending", text: "Starting up" };
  if (w === "ok") return { tone: "good", text: "Operational" };
  return { tone: "bad", text: "Core problem detected" };
}

function statusRow(label, value, tone = "neutral") {
  return `<div class="status-row"><dt>${esc(label)}</dt>` +
    `<dd><span class="dot ${tone}" aria-hidden="true"></span>${esc(value)}</dd></div>`;
}

function statusCard() {
  const o = overallStatus();
  const w = wasmSummary();
  const implemented = MODULES.filter((m) => m.implemented).length;
  return `
  <section class="card status-card" aria-labelledby="status-h">
    <div class="card-head">
      <h2 id="status-h">System status</h2>
      <span class="pill ${o.tone}">${esc(o.text)}</span>
    </div>
    <dl class="status-list">
      ${statusRow("Web runtime", "Running", "good")}
      ${statusRow("WASM core", w.text, w.tone)}
      ${statusRow("Platform", platformLabel)}
      ${statusRow("Connectivity (reported by device)", navigator.onLine ? "Online" : "Offline",
        navigator.onLine ? "good" : "warn")}
      ${statusRow("Network modules", `${implemented} of ${MODULES.length} implemented`,
        implemented ? "good" : "warn")}
      ${(() => { const d = discoveryAvailability(isAndroidApp);
        return statusRow("Network Discovery scanning", d.text, d.tone); })()}
    </dl>
    <a class="text-link" href="#/system">View WASM self-test details</a>
  </section>`;
}

function homeView() {
  const cards = MODULES.map((m) => `
    <li>
      <a class="module-card" href="#/${m.id}">
        <span class="icon">${ICONS[m.id]}</span>
        <span class="module-text">
          <span class="module-title">${esc(m.title)}</span>
          <span class="module-summary">${esc(m.summary)}</span>
        </span>
        <span class="badge${m.implemented ? " ready" : ""}">${m.implemented ? "Available" : "Placeholder"}</span>
      </a>
    </li>`).join("");
  return `
    ${statusCard()}
    <section aria-labelledby="modules-h">
      <h2 id="modules-h" class="section-h">Modules</h2>
      <p class="note">Version ${APP_VERSION} adds Network Discovery. The other modules are
      placeholders with no working network functions yet.</p>
      <ul class="module-grid">${cards}</ul>
    </section>`;
}

function moduleView(m) {
  return `
    <a class="back-link" href="#/">${ICONS.back}<span>Dashboard</span></a>
    <section class="card module-page">
      <div class="module-page-head">
        <span class="icon big">${ICONS[m.id]}</span>
        <div>
          <h2>${esc(m.title)}</h2>
          <p class="module-summary">${esc(m.summary)}</p>
        </div>
      </div>
      <div class="placeholder-banner" role="note">
        <strong>Not implemented.</strong> This is a placeholder page in v${APP_VERSION}.
        Nothing on this page performs any network operation.
      </div>
      <h3>Planned scope (subject to change)</h3>
      <ul class="plain-list">${m.planned.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
      <p class="note">This module will be built in a future release.</p>
    </section>`;
}

function systemView() {
  const w = state.wasm;
  let body;
  if (w.status === "loading") {
    body = `<p>Running self-test…</p>`;
  } else if (w.status === "error") {
    body = `<div class="placeholder-banner bad" role="alert"><strong>WASM core failed to load.</strong>
      ${esc(w.error)}</div>`;
  } else {
    const r = w.report;
    const rows = r.results.map((t) => `
      <li class="test ${t.ok ? "ok" : "fail"}">
        <span class="test-mark">${t.ok ? "PASS" : "FAIL"}</span>
        <span class="test-name">${esc(t.name)}</span>
        <span class="test-values">expected ${esc(t.expected)}, got ${esc(t.actual)}</span>
      </li>`).join("");
    body = `
      <p class="pill ${w.status === "ok" ? "good" : "bad"}">${r.passed} of ${r.total} checks passed
        in ${r.durationMs.toFixed(2)} ms</p>
      <ul class="test-list">${rows}</ul>
      <p class="note">These checks run inside the WebAssembly module compiled from the Rust
      core (core/). Expected values are published test vectors (RFC 1071, the CRC-32 check
      value) plus one cross-check against an independent JavaScript CRC-32.
      ${w.bytes ? `Module size: ${w.bytes} bytes.` : ""}</p>
      <button class="btn" id="rerun" type="button">Run again</button>`;
  }
  return `
    <a class="back-link" href="#/">${ICONS.back}<span>Dashboard</span></a>
    <section class="card">
      <h2>WASM self-test</h2>
      ${body}
    </section>`;
}

function navHtml(current) {
  const items = [{ id: "", title: "Dashboard", icon: ICONS.home },
    ...MODULES.map((m) => ({ id: m.id, title: m.title, icon: ICONS[m.id] })),
    { id: "system", title: "Self-test", icon: ICONS.status }];
  return items.map((i) => `
    <a href="#/${i.id}" class="nav-item${i.id === current ? " active" : ""}"
       ${i.id === current ? 'aria-current="page"' : ""}>
      ${i.icon}<span>${esc(i.title)}</span></a>`).join("");
}

function route() {
  const id = (location.hash.replace(/^#\/?/, "") || "").split(/[/?]/)[0];
  if (!id) return { id: "", title: "Dashboard", html: homeView };
  if (id === "system") return { id, title: "WASM self-test", html: systemView };
  if (id === "discovery") return { id, title: "Network Discovery", html: () => discoveryView(viewCtx) };
  const m = MODULES.find((x) => x.id === id);
  if (m) return { id, title: m.title, html: () => moduleView(m) };
  return { id: "", title: "Not found", html: () =>
    `<section class="card"><h2>Page not found</h2><a class="text-link" href="#/">Back to dashboard</a></section>` };
}

let lastRoute = null;
const viewCtx = { esc, ICONS, core: () => state.wasm.core };

function render() {
  const r = route();
  $("#sidenav").innerHTML = navHtml(r.id);
  // The discovery page keeps its own state and updates itself in place;
  // re-rendering it would reset the range field mid-edit.
  if (r.id === "discovery" && lastRoute === "discovery") {
    updateDiscovery();
    return;
  }
  if (lastRoute === "discovery") unmountDiscovery();
  $("#main").innerHTML = r.html();
  if (r.id === "discovery") mountDiscovery();
  document.title = r.id ? `${r.title} · ${APP_NAME}` : APP_NAME;
  const rerun = $("#rerun");
  if (rerun) rerun.addEventListener("click", () => {
    state.wasm = { status: "loading", report: null, error: null, bytes: null };
    render();
    loadWasm();
  });
  if (lastRoute !== null && lastRoute !== r.id) {
    window.scrollTo(0, 0);
    $("#main").focus({ preventScroll: true });
  }
  lastRoute = r.id;
}

$("#app-name").textContent = APP_NAME;
$("#app-version").textContent = `v${APP_VERSION}`;
window.addEventListener("hashchange", render);
window.addEventListener("online", render);
window.addEventListener("offline", render);
render();
loadWasm();
