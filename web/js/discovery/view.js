// Network Discovery screen (v0.2). Renders once, then updates its regions in
// place while a scan runs, so the range field keeps focus and typing.
import { AndroidProvider, AgentProvider, AGENT_URL } from "./providers.js";
import { checkRange, ENGINE_ERRORS } from "./range.js";
import { loadLast, saveLast, clearLast } from "./store.js";

const AGENT_PREF = "netadmin.discovery.useAgent";

const s = {
  provider: null,
  status: "detecting", // detecting | android | agent | none | agent_error
  agentError: null,
  network: null,
  scan: null, // latest engine state while or after scanning
  results: null, // { devices, savedAt?, range, ... } currently shown
  authorized: false,
  range: "",
  rangeTouched: false,
  timer: null,
  message: null,
  mounted: false,
  ctx: null,
};

const $ = (id) => document.getElementById(id);

function esc(v) {
  return s.ctx.esc(v);
}

function unknown(note) {
  return `<span class="unknown"${note ? ` title="${esc(note)}"` : ""}>Unknown</span>`;
}

function fmtElapsed(ms) {
  const t = Math.max(0, ms || 0) / 1000;
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`;
}

function fmtTime(ts) {
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return String(ts);
  }
}

const REACH = {
  reachable: ["good", "Reachable"],
  mdns_only: ["warn", "Seen via mDNS only"],
  not_responding: ["bad", "Not responding"],
};

// ---------------------------------------------------------------- render

export function discoveryView(ctx) {
  s.ctx = ctx;
  return `
    <a class="back-link" href="#/">${ctx.ICONS.back}<span>Dashboard</span></a>
    <section class="card">
      <div class="module-page-head">
        <span class="icon big">${ctx.ICONS.discovery}</span>
        <div>
          <h2>Network Discovery</h2>
          <p class="module-summary">Find devices on a local network you administer.</p>
        </div>
      </div>
      <div id="disc-platform" aria-live="polite"></div>
    </section>

    <section class="card" aria-labelledby="disc-net-h">
      <div class="card-head">
        <h2 id="disc-net-h">This device's network</h2>
      </div>
      <div id="disc-network"></div>
    </section>

    <section class="card" aria-labelledby="disc-scan-h">
      <h2 id="disc-scan-h">Scan</h2>
      <label class="field-label" for="disc-range">IP address range</label>
      <input id="disc-range" class="text-input" type="text" inputmode="text" autocomplete="off"
        autocapitalize="off" spellcheck="false" placeholder="192.168.1.0/24">
      <p id="disc-range-check" class="field-help" aria-live="polite"></p>
      <label class="check">
        <input id="disc-auth" type="checkbox">
        <span>I administer this network or have permission to scan it.</span>
      </label>
      <div class="btn-row">
        <button class="btn" id="disc-start" type="button">Start Scan</button>
        <button class="btn secondary" id="disc-stop" type="button">Stop Scan</button>
        <button class="btn secondary" id="disc-refresh" type="button">Refresh</button>
      </div>
      <p class="field-help">Refresh re-reads the network details and re-checks every listed device.</p>
      <div id="disc-message" role="status"></div>
      <div id="disc-progress"></div>
    </section>

    <section class="card" aria-labelledby="disc-res-h">
      <div class="card-head">
        <h2 id="disc-res-h">Devices</h2>
        <button class="btn link" id="disc-clear" type="button">Clear saved results</button>
      </div>
      <div id="disc-results"></div>
    </section>`;
}

function renderPlatform() {
  const el = $("disc-platform");
  if (!el) return;
  if (s.status === "detecting") {
    el.innerHTML = `<p class="pill pending">Checking what this platform allows…</p>`;
  } else if (s.status === "android") {
    el.innerHTML = `<p class="pill good">Native discovery available</p>
      <p class="note">Running in the Android app. Probes are sent from this phone or tablet with ICMP,
      TCP, mDNS and NetBIOS. No root needed.</p>`;
  } else if (s.status === "agent") {
    el.innerHTML = `<p class="pill good">Connected to local agent ${esc(s.provider.version || "")}</p>
      <p class="note">Scans run on this computer through the agent at ${esc(AGENT_URL)}.</p>`;
  } else {
    el.innerHTML = `
      <div class="limit-banner" role="note">
        <strong>Scanning is not possible from a web page.</strong>
        Browsers do not let a page send ICMP (ping), probe arbitrary hosts and ports, use mDNS or
        NetBIOS, or read the ARP table. This page will not pretend otherwise.
      </div>
      <h3>Available in this browser</h3>
      <ul class="plain-list">
        <li>Checking a range with the WASM core</li>
        <li>Viewing the last saved results on this browser</li>
      </ul>
      <h3>To scan</h3>
      <ul class="plain-list">
        <li>Use the Android app (GitHub Releases), or</li>
        <li>Run the optional local agent on this computer (Node 18+, no install, no root), then connect:</li>
      </ul>
      <pre class="cmd">node backend/netadmin-agent.mjs serve</pre>
      ${s.status === "agent_error" ? `<p class="field-help bad">Could not reach the agent at
        ${esc(AGENT_URL)}: ${esc(s.agentError)}. Is it running? Safari blocks this connection;
        use Chrome, Edge or Firefox.</p>` : ""}
      <button class="btn secondary" id="disc-agent" type="button">Connect to local agent</button>`;
    $("disc-agent")?.addEventListener("click", connectAgent);
  }
}

function row(label, value, note) {
  const v = value === null || value === undefined || value === "" ? unknown(note) : esc(value);
  return `<div class="kv"><dt>${esc(label)}</dt><dd>${v}</dd></div>`;
}

function renderNetwork() {
  const el = $("disc-network");
  if (!el) return;
  const n = s.network;
  if (!s.provider) {
    el.innerHTML = `<p class="note">Not available in a browser tab: a web page cannot read the
      device's interfaces, subnet or gateway.</p>`;
    return;
  }
  if (!n) {
    el.innerHTML = `<p class="note">Reading network details…</p>`;
    return;
  }
  el.innerHTML = `
    <dl class="kv-list">
      ${row("Interface", n.interface)}
      ${row("IPv4 address", n.ipv4)}
      ${row("Subnet", n.subnet)}
      ${row("Default gateway", n.gateway)}
      ${row("Connection", n.transport)}
      ${row("DNS servers", n.dns && n.dns.length ? n.dns.join(", ") : null)}
    </dl>
    ${(n.notes || []).map((t) => `<p class="field-help">${esc(t)}</p>`).join("")}
    <p class="field-help">Source: ${esc(n.source || "unknown")}</p>`;
}

function updateRangeCheck() {
  const el = $("disc-range-check");
  if (!el) return null;
  const v = $("disc-range").value;
  if (!v.trim()) {
    el.textContent = "Enter a range to scan.";
    el.className = "field-help";
    return null;
  }
  const r = checkRange(s.ctx.core(), v);
  if (!r) {
    el.textContent = "Range check unavailable (WASM core not loaded); the scanner checks it instead.";
    el.className = "field-help";
    return { ok: true };
  }
  el.textContent = r.ok
    ? `${r.count} address${r.count === 1 ? "" : "es"}: ${r.first}${r.count > 1 ? ` to ${r.last}` : ""}`
    : r.message;
  el.className = `field-help ${r.ok ? "" : "bad"}`;
  return r;
}

function renderControls() {
  const running = !!(s.scan && s.scan.running);
  const check = updateRangeCheck();
  const start = $("disc-start"), stop = $("disc-stop"), refresh = $("disc-refresh");
  if (!start) return;
  const can = !!s.provider;
  start.disabled = !can || running || !s.authorized || !(check && check.ok);
  stop.disabled = !can || !running;
  refresh.disabled = !can || running || !s.authorized;
  $("disc-range").disabled = running;
  $("disc-auth").disabled = running;
  const clear = $("disc-clear");
  if (clear) clear.hidden = !loadLast();
}

function renderMessage() {
  const el = $("disc-message");
  if (!el) return;
  el.innerHTML = s.message ? `<p class="field-help ${s.message.tone || ""}">${esc(s.message.text)}</p>` : "";
}

function renderProgress() {
  const el = $("disc-progress");
  if (!el) return;
  const st = s.scan;
  if (!st || !st.startedAt) {
    el.innerHTML = "";
    return;
  }
  const pct = st.total ? Math.round((100 * st.probed) / st.total) : 0;
  const phase = {
    starting: "Starting", probing: "Probing addresses", names: "Looking up names (DNS, mDNS, NetBIOS)",
    neighbors: "Reading the neighbor table", stopping: "Stopping", complete: "Complete",
    cancelled: "Stopped", failed: "Failed",
  }[st.phase] || st.phase;
  el.innerHTML = `
    <div class="progress-head">
      <strong>${esc(st.mode === "refresh" ? `Refresh: ${phase}` : phase)}</strong>
      <span>${st.probed} / ${st.total} probed</span>
    </div>
    <progress class="progress" max="${st.total || 1}" value="${st.probed}"
      aria-label="Scan progress">${pct}%</progress>
    <dl class="kv-list compact">
      ${row("Elapsed", fmtElapsed(st.elapsedMs))}
      ${row("Devices found", String(st.found))}
      ${row("Range", st.range)}
    </dl>
    ${st.error ? `<p class="field-help bad">${esc(st.error)}</p>` : ""}`;
}

function deviceCard(d) {
  const [tone, label] = REACH[d.reachability] || ["pending", d.reachability || "Unknown"];
  const tags = [d.isSelf && "This device", d.isGateway && "Default gateway"].filter(Boolean)
    .map((t) => `<span class="tag">${esc(t)}</span>`).join("");
  const host = d.hostname ? `${esc(d.hostname)} <span class="src">${esc(d.hostnameSource)}</span>` : unknown();
  const mac = d.mac ? `<span class="mono">${esc(d.mac)}</span> <span class="src">${esc(d.macSource)}</span>`
    : unknown("No method returned a MAC address for this device");
  const maker = d.manufacturer ? esc(d.manufacturer) : unknown(d.manufacturerNote);
  const rtt = d.rttMs === null || d.rttMs === undefined ? unknown() : `${esc(d.rttMs)} ms`;
  const other = (d.names || []).slice(1).map((n) => `${esc(n.name)} (${esc(n.source)})`).join(", ");
  return `
    <li class="device">
      <div class="device-head">
        <span class="device-ip mono">${esc(d.ip)}</span>
        <span class="pill ${tone}">${esc(label)}</span>
      </div>
      ${tags ? `<div class="tags">${tags}</div>` : ""}
      <dl class="kv-list compact">
        <div class="kv"><dt>Hostname</dt><dd>${host}</dd></div>
        <div class="kv"><dt>MAC address</dt><dd>${mac}</dd></div>
        <div class="kv"><dt>Manufacturer</dt><dd>${maker}</dd></div>
        <div class="kv"><dt>Response time</dt><dd>${rtt}</dd></div>
        <div class="kv"><dt>Detected by</dt><dd>${d.method ? esc(d.method) : unknown()}</dd></div>
        ${other ? `<div class="kv"><dt>Other names</dt><dd>${other}</dd></div>` : ""}
        ${d.services && d.services.length ? `<div class="kv"><dt>mDNS services</dt><dd>${esc(d.services.join(", "))}</dd></div>` : ""}
      </dl>
      ${d.manufacturerNote && !d.manufacturer && d.mac ? `<p class="field-help">${esc(d.manufacturerNote)}</p>` : ""}
    </li>`;
}

function renderResults() {
  const el = $("disc-results");
  if (!el) return;
  const r = s.results;
  if (!r) {
    el.innerHTML = `<p class="note">No results yet. ${s.provider ? "Start a scan." : ""}</p>`;
    return;
  }
  const head = r.savedAt
    ? `<p class="note">Saved results from ${esc(fmtTime(r.savedAt))}: ${r.devices.length} device${r.devices.length === 1 ? "" : "s"}
       in ${esc(r.range || "unknown range")}${r.platform ? `, scanned by ${esc(r.platform)}` : ""}${r.phase === "cancelled" ? " (scan was stopped early)" : ""}.</p>`
    : "";
  const list = r.devices.length
    ? `<ul class="device-list">${r.devices.map(deviceCard).join("")}</ul>`
    : `<p class="note">No devices answered.</p>`;
  const methods = (r.methods || []).length
    ? `<details class="methods"><summary>How these results were obtained</summary>
       <ul class="plain-list">${r.methods.map((m) => `<li>${esc(m)}</li>`).join("")}</ul></details>`
    : "";
  el.innerHTML = head + list + methods;
}

function renderAll() {
  renderPlatform();
  renderNetwork();
  renderControls();
  renderMessage();
  renderProgress();
  renderResults();
}

// --------------------------------------------------------------- actions

async function loadNetwork() {
  if (!s.provider) return;
  try {
    s.network = await s.provider.info();
  } catch (e) {
    s.network = null;
    s.message = { tone: "bad", text: `Could not read network details: ${e.message || e}` };
  }
  if (!s.rangeTouched && s.network && s.network.suggestedRange && $("disc-range")) {
    $("disc-range").value = s.network.suggestedRange;
  }
  renderNetwork();
  renderControls();
  renderMessage();
}

async function connectAgent() {
  s.status = "detecting";
  renderPlatform();
  try {
    s.provider = await new AgentProvider().connect();
    s.status = "agent";
    try { localStorage.setItem(AGENT_PREF, "1"); } catch { /* ignore */ }
    await resumeIfRunning();
  } catch (e) {
    s.provider = null;
    s.status = "agent_error";
    s.agentError = e.name === "AbortError" ? "no answer" : (e.message || String(e));
  }
  renderAll();
  loadNetwork();
}

async function resumeIfRunning() {
  try {
    const st = await s.provider.state();
    if (st && st.running) {
      s.scan = st;
      s.results = { ...st };
      poll();
    }
  } catch { /* nothing to resume */ }
}

function stopPolling() {
  if (s.timer) clearTimeout(s.timer);
  s.timer = null;
}

let mergeBase = null; // devices shown before a refresh, to keep their names and MACs

async function poll() {
  stopPolling();
  if (!s.mounted || !s.provider) return;
  let st;
  try {
    st = await s.provider.state();
  } catch (e) {
    s.message = { tone: "bad", text: `Lost contact with the scanner: ${e.message || e}` };
    renderMessage();
    return;
  }
  s.scan = st;
  if (st.mode === "refresh" && mergeBase) {
    const byIp = new Map(st.devices.map((d) => [d.ip, d]));
    s.results = { ...st, devices: mergeBase.map((old) => {
      const n = byIp.get(old.ip);
      if (!n || !n.reachability) return old;
      return { ...old, reachability: n.reachability, method: n.method, rttMs: n.rttMs,
        lastSeen: n.lastSeen || old.lastSeen, isGateway: n.isGateway, isSelf: n.isSelf };
    }) };
  } else {
    s.results = { ...st };
  }
  renderProgress();
  renderResults();
  renderControls();
  if (st.running) {
    s.timer = setTimeout(poll, 400);
  } else {
    const saved = saveLast(s.results, s.provider.kind);
    const what = st.mode === "refresh" ? "Refresh" : "Scan";
    s.message = st.phase === "failed"
      ? { tone: "bad", text: `${what} failed: ${st.error || "unknown error"}` }
      : { tone: st.phase === "cancelled" ? "warn" : "good",
          text: `${what} ${st.phase === "cancelled" ? "stopped" : "complete"}: ${s.results.found ?? s.results.devices.length} devices.`
            + (saved ? " Results saved on this device." : " Results could not be saved (storage unavailable).") };
    if (saved) s.results = saved;
    mergeBase = null;
    renderMessage();
    renderResults();
    renderControls();
  }
}

async function startScan() {
  const check = updateRangeCheck();
  if (!s.provider || !s.authorized || !(check && check.ok)) return;
  s.message = null;
  const r = await s.provider.start($("disc-range").value);
  if (!r.ok) {
    s.message = { tone: "bad", text: ENGINE_ERRORS[r.error] || `Scan refused: ${r.error}` };
    renderMessage();
    return;
  }
  mergeBase = null;
  renderMessage();
  poll();
}

async function stopScan() {
  if (!s.provider) return;
  await s.provider.stop();
  poll();
}

async function refresh() {
  if (!s.provider) return;
  s.message = null;
  await loadNetwork();
  const devices = (s.results && s.results.devices) || [];
  if (!devices.length) {
    s.message = { tone: "", text: "Network details re-read. There are no listed devices to re-check." };
    renderMessage();
    return;
  }
  mergeBase = devices;
  const r = await s.provider.refresh(devices.map((d) => d.ip));
  if (!r.ok) {
    mergeBase = null;
    s.message = { tone: "bad", text: ENGINE_ERRORS[r.error] || `Refresh refused: ${r.error}` };
    renderMessage();
    return;
  }
  poll();
}

// ------------------------------------------------------------- lifecycle

export async function mountDiscovery() {
  s.mounted = true;
  s.message = null;
  const input = $("disc-range");
  input.value = s.range || (s.network && s.network.suggestedRange) || "";
  input.addEventListener("input", () => {
    s.range = input.value;
    s.rangeTouched = true;
    renderControls();
  });
  const auth = $("disc-auth");
  auth.checked = s.authorized;
  auth.addEventListener("change", () => {
    s.authorized = auth.checked;
    renderControls();
  });
  $("disc-start").addEventListener("click", startScan);
  $("disc-stop").addEventListener("click", stopScan);
  $("disc-refresh").addEventListener("click", refresh);
  $("disc-clear").addEventListener("click", () => {
    clearLast();
    if (!(s.scan && s.scan.running)) s.results = null;
    renderResults();
    renderControls();
  });

  if (!s.results) s.results = loadLast();
  if (!s.provider) {
    s.provider = AndroidProvider.detect();
    s.status = s.provider ? "android" : "none";
  }
  renderAll();
  if (s.provider) {
    await loadNetwork();
    await resumeIfRunning();
  } else {
    let want = false;
    try { want = localStorage.getItem(AGENT_PREF) === "1"; } catch { /* ignore */ }
    if (want) connectAgent();
  }
}

/** Called by the app when something outside the page changes (WASM loaded, online state). */
export function updateDiscovery() {
  if (s.mounted) renderControls();
}

export function unmountDiscovery() {
  s.mounted = false;
  stopPolling();
}

/** For the dashboard's status card. */
export function discoveryAvailability(isAndroidApp) {
  if (AndroidProvider.detect()) return { tone: "good", text: "Available (native)" };
  if (s.status === "agent") return { tone: "good", text: "Available (local agent)" };
  return isAndroidApp ? { tone: "bad", text: "Native bridge missing" }
    : { tone: "warn", text: "Needs the Android app or local agent" };
}

/** Test hook: forget in-memory screen state (as on a fresh page load). */
export function resetDiscoveryState() {
  stopPolling();
  Object.assign(s, { provider: null, status: "detecting", agentError: null, network: null, scan: null,
    results: null, authorized: false, range: "", rangeTouched: false, message: null, mounted: false });
}
