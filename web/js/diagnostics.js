// Module 4, Network Diagnostics: the screen. The WASM core plans each test
// (diag.plan, then diag.next for steps that depend on earlier answers), reads
// the answers (diag.result: verdict, lines, loss, latency, jitter) and writes
// the reports (diag.report). This file runs the planned probes one at a time
// through the host, keeps the history and saves files. Ping, Port check and
// Traceroute stay on the local network. The Quick check's internet checks (on
// unless turned off) ask the device's own DNS servers and make one connection
// to port 443; the screen says so before they run.
import { app, esc } from "./app.js";
import { svgIcon } from "./icons.js";
import { store } from "./store.js";
import { APP_VERSION } from "./version.js";
import { isAuthorized, setAuthorized } from "./discovery.js";
import { ensureInventory } from "./inventory.js";

const I = {
  quick: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6",
  ping: "M3 12h4l3-8 4 16 3-8h4",
  port: "M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3",
  dns: "M4 5h16v14H4zM8 9h8M8 13h5M4 9h0",
  trace: "M5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7 17h6a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h6",
  speed: "M12 14l4-6M4 18a9 9 0 1 1 16 0z",
  play: "M7 4l13 8-13 8z",
  stop: "M6 6h12v12H6z",
  share: "M12 15V3M7 8l5-5 5 5M5 12v9h14v-9",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  history: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2",
};
const ic = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k] ?? I.quick}"/></svg>`;
const ABOUT = {
  quick: "Is this device on the network, and does the router answer?",
  ping: "Round trip, loss and jitter to one device.",
  port: "Which ports a device accepts connections on.",
  dns: "Look up a name with this device's DNS server.",
  trace: "The routers on the way to a device.",
  speed: "Download speed between two of your devices.",
};
const VERDICT = { pass: ["good", "Passed"], partial: ["warn", "Partly passed"], fail: ["bad", "Failed"], stopped: ["plan", "Stopped"] };
const WIDE = 840;
const FIRST_ID = 1_000_000; // scans use small ids; this keeps the two apart

const v = {
  root: null,
  netId: null,
  target: "gateway", // "gateway" | an address from the list | "typed"
  typed: "",
  test: "quick",
  opts: { count: 10, ports: "22, 80, 443", name: "", server: "", megabytes: 10, internet: true },
  run: null, // the test running now
  shown: null, // id of the result shown
  menu: null,
  message: null,
  nextId: FIRST_ID,
};

const $ = (id) => v.root?.querySelector(`#${id}`);
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" }) : "");
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sleep = (ms, run) => new Promise((r) => { const t = setTimeout(r, ms); if (run) run.wake = () => { clearTimeout(t); r(); }; });
const runId = (r) => `${r.test}|${r.startedAt}`;

function networks() { return (app.info.networks ?? []).filter((n) => n.available && n.ipv4); }
function network() {
  const l = networks();
  return l.find((n) => n.id === v.netId) ?? l.find((n) => n.isDefault) ?? l[0] ?? null;
}
/** What the core needs to know about the host to say which tests can run. */
function hostDesc() {
  return { kind: app.host.kind, server: app.host.server ?? null, lan: !!app.host.lan, platform: app.rawInfo?.platform ?? app.host.label ?? "" };
}
function needsTarget(t) { return t === "ping" || t === "port" || t === "trace"; }

/** Devices to pick from: the gateway, then this network's devices in Device Inventory. */
function targets(net) {
  const out = [];
  if (net?.gateway) out.push({ value: "gateway", ip: net.gateway, label: `Default gateway, ${net.gateway}` });
  const inv = ensureInventory();
  if (inv && net?.subnet) {
    const l = app.core.call("inv.list", { inventory: inv, text: "", network: net.subnet, filters: {}, sort: "ip" });
    if (net.ipv4) out.push({ value: net.ipv4, ip: net.ipv4, label: `This device, ${net.ipv4}` });
    for (const x of l.items ?? []) {
      if (x.ip === net.gateway || x.ip === net.ipv4) continue;
      out.push({ value: x.ip, ip: x.ip, label: `${x.title === x.ip ? x.ip : `${x.title}, ${x.ip}`}${x.online ? "" : " (offline at last scan)"}` });
    }
  }
  return out;
}
function targetIp(net) {
  if (v.target === "typed") return v.typed.trim();
  if (v.target === "gateway") return net?.gateway ?? "";
  return v.target;
}

// ---------------------------------------------------------------- pieces

function setupCard(av) {
  const net = network();
  const nets = networks();
  const busy = !!v.run;
  const netSel = nets.length > 1
    ? `<div class="field"><label for="dg-network">Network</label><select id="dg-network"${busy ? " disabled" : ""}>${nets.map((n) => `<option value="${esc(n.id)}"${n.id === net?.id ? " selected" : ""}>${esc(n.label)}${n.isDefault ? " (default)" : ""}</option>`).join("")}</select></div>`
    : `<p class="small" id="dg-network-line"><strong>Network:</strong> ${net ? `${esc(net.label)}, this device <span class="mono">${esc(net.ipv4)}</span>` : "none connected"}</p>`;
  const tiles = av.tests.map((t) => `<button type="button" class="btn dg-tile${v.test === t.id ? " primary" : ""}" id="dg-test-${t.id}" data-test="${t.id}" aria-pressed="${v.test === t.id}"${t.available && !busy ? "" : " disabled"}>
      ${ic(t.id)}<strong>${esc(t.title)}</strong><small>${t.available ? esc(ABOUT[t.id]) : "Not available here"}</small></button>`).join("");
  const cur = av.tests.find((t) => t.id === v.test);
  return `<section class="card" id="dg-setup"><h2>Run a test</h2>${netSel}
    <div class="dg-tiles" role="group" aria-label="Test">${tiles}</div>
    ${cur && !cur.available ? `<p class="note warn" id="dg-why">${esc(cur.why)}</p>` : settingsHtml(net, av)}
  </section>`;
}

function settingsHtml(net, av) {
  const busy = !!v.run;
  const dis = busy ? " disabled" : "";
  let fields = "";
  if (needsTarget(v.test)) {
    const list = targets(net);
    if (v.target !== "typed" && !list.some((t) => t.value === v.target)) v.target = list[0]?.value ?? "typed";
    const opts = list.map((t) => `<option value="${esc(t.value)}"${v.target === t.value ? " selected" : ""}>${esc(t.label)}</option>`).join("")
      + `<option value="typed"${v.target === "typed" ? " selected" : ""}>Type an address…</option>`;
    fields += `<div class="field"><label for="dg-target">Device</label><select id="dg-target"${dis}>${opts}</select></div>`;
    if (v.target === "typed") fields += `<div class="field"><label for="dg-typed">Address on your network</label><input id="dg-typed" inputmode="decimal" autocomplete="off" placeholder="192.168.1.20" value="${esc(v.typed)}"${dis}></div>`;
  }
  if (v.test === "ping") {
    fields += `<div class="field"><label for="dg-count">Probes</label><select id="dg-count"${dis}>${[5, 10, 20, 50].map((n) => `<option value="${n}"${v.opts.count === n ? " selected" : ""}>${n}, one a second</option>`).join("")}</select></div>`;
  }
  if (v.test === "port") {
    fields += `<div class="field"><label for="dg-ports">Ports, up to 20</label><input id="dg-ports" autocomplete="off" value="${esc(v.opts.ports)}"${dis}></div>
      <div class="buttons dg-presets">${[["Web", "80, 443, 8080, 8443"], ["Remote", "22, 23, 3389, 5900"], ["Files", "21, 139, 445, 2049"], ["Printer", "515, 631, 9100"]].map(([n, p]) => `<button type="button" class="btn" data-ports="${p}"${dis}>${n}</button>`).join("")}</div>`;
  }
  if (v.test === "dns") {
    const local = av.localDns ?? [];
    const other = av.otherDns ?? [];
    const servers = [...local, ...other];
    const opts = local.map((s) => `<option value="${esc(s)}"${v.opts.server === s ? " selected" : ""}>${esc(s)}, this device's DNS server</option>`).join("")
      + other.map((s) => `<option value="${esc(s)}"${v.opts.server === s ? " selected" : ""}>${esc(s)}, this device's DNS server, on the internet</option>`).join("")
      + (net?.gateway && !servers.includes(net.gateway) ? `<option value="${esc(net.gateway)}"${v.opts.server === net.gateway ? " selected" : ""}>${esc(net.gateway)}, the default gateway</option>` : "");
    if (!servers.includes(v.opts.server) && v.opts.server !== net?.gateway) v.opts.server = servers[0] ?? net?.gateway ?? "";
    fields += `<div class="field"><label for="dg-name">Name, or an address for a reverse lookup</label><input id="dg-name" autocomplete="off" autocapitalize="off" placeholder="printer.lan" value="${esc(v.opts.name)}"${dis}></div>
      <div class="field"><label for="dg-server">DNS server</label><select id="dg-server"${dis}>${opts || "<option value=\"\">None on this network</option>"}</select></div>`;
    if (other.includes(v.opts.server)) fields += `<p class="note warn" id="dg-leaves">This question goes to ${esc(v.opts.server)}, on the internet: it leaves your local network.</p>`;
  }
  if (v.test === "speed") {
    fields += `<p class="small">From the phone server this page is paired with, <span class="mono">${esc((app.host.base ?? "").replace(/^https?:\/\//, ""))}</span>.</p>
      <div class="field"><label for="dg-mb">Download size</label><select id="dg-mb"${dis}>${[5, 10, 25, 50].map((n) => `<option value="${n}"${v.opts.megabytes === n ? " selected" : ""}>${n} MB</option>`).join("")}</select></div>`;
  }
  if (v.test === "quick") {
    const dns = [...(av.localDns ?? []), ...(av.otherDns ?? [])].slice(0, 2);
    fields += `<p class="small">Checks this device's address and the default gateway${net?.gateway ? ` <span class="mono">${esc(net.gateway)}</span>` : ""}.</p>
      <label class="check" for="dg-inet"><input type="checkbox" id="dg-inet"${v.opts.internet ? " checked" : ""}${dis}><span>Also check DNS and the internet</span></label>
      <p class="note${v.opts.internet ? " warn" : ""}" id="dg-inet-note">${v.opts.internet
        ? `Asks the DNS server this device uses${dns.length ? ` (${esc(dns.join(", "))})` : ""} for example.com, then connects once to it on port 443. These two leave your local network; nothing is sent over the connection.`
        : `Only the local network is checked${(av.localDns ?? []).length ? ", with this network's own DNS server" : ""}.`}</p>`;
  }
  const ok = isAuthorized();
  const progress = v.run ? `<div class="dg-progress" id="dg-progress" role="status"><span class="spinner" aria-hidden="true"></span><span>${esc(v.run.status)}</span></div>` : "";
  return `<div class="dg-fields">${fields}</div>
    <label class="check" for="dg-auth"><input type="checkbox" id="dg-auth"${ok ? " checked" : ""}${dis}><span>I administer this network or have permission to test it.</span></label>
    <div class="buttons">${v.run
      ? `<button class="btn danger" type="button" id="dg-stop">${ic("stop")}Stop</button>`
      : `<button class="btn primary" type="button" id="dg-run"${ok ? "" : " disabled"}>${ic("play")}Run ${esc(av.tests.find((t) => t.id === v.test)?.title ?? "")}</button>`}</div>
    ${progress}<p id="dg-message" class="note${v.message?.tone ? ` ${v.message.tone}` : ""}" role="status">${esc(v.message?.text ?? "")}</p>`;
}

function sparkline(r) {
  const s = (r.samples ?? []).map((x) => (x && typeof x === "object" ? x.rttMs : x) ?? null);
  if (r.test !== "ping" || s.length < 2) return "";
  const max = Math.max(1, ...s.filter((x) => x != null));
  const w = 8, gap = 3, h = 48;
  const bars = s.map((x, i) => x == null
    ? `<rect class="lost" x="${i * (w + gap)}" y="0" width="${w}" height="${h}"><title>Probe ${i + 1}: no answer</title></rect>`
    : `<rect x="${i * (w + gap)}" y="${h - Math.max(3, (x / max) * h)}" width="${w}" height="${Math.max(3, (x / max) * h)}"><title>Probe ${i + 1}: ${x} ms</title></rect>`).join("");
  return `<figure class="dg-spark"><svg viewBox="0 0 ${s.length * (w + gap)} ${h}" preserveAspectRatio="none" role="img" aria-label="Round trip of each probe">${bars}</svg>
    <figcaption class="note">Each bar is one probe; taller is slower, a red bar got no answer.</figcaption></figure>`;
}

function resultHtml(r) {
  if (!r) return "";
  const [tone, word] = VERDICT[r.verdict] ?? VERDICT.stopped;
  const tag = (t) => (t === "inferred" ? '<span class="badge warn tag">Inferred</span>' : t === "unavailable" ? '<span class="badge plan tag">Unavailable</span>' : "");
  const lines = (r.lines ?? []).map((l) => `<dt>${esc(l.label)}</dt><dd><span class="dg-v ${esc(l.tone)}">${esc(l.value)}</span> ${tag(l.tag)}${l.note ? `<small>${esc(l.note)}</small>` : ""}</dd>`).join("");
  return `<section class="card" id="dg-result"><div class="card-head"><h2>${esc(r.title)}: ${esc(r.target)}</h2><span class="badge ${tone}" id="dg-verdict">${word}</span></div>
    <p id="dg-summary">${esc(r.summary)}</p>
    ${sparkline(r)}
    <dl class="kv small dg-kv">${lines}</dl>
    <p class="note">${esc(r.network ?? "")} · ${esc(when(r.startedAt))} · ${r.scope === "internet" ? "Part of this test left the local network" : "Local network only"}</p>
    <div class="buttons"><button class="btn" type="button" id="dg-again"${v.run ? " disabled" : ""}>${ic("play")}Run again</button><button class="btn danger" type="button" id="dg-delete">${ic("trash")}Delete</button></div></section>`;
}

function historyHtml(runs) {
  const rows = runs.map((r) => {
    const [tone, word] = VERDICT[r.verdict] ?? VERDICT.stopped;
    return `<button type="button" class="lrow dg-row" data-run="${esc(runId(r))}">${ic(r.test)}<strong>${esc(r.title)}: ${esc(r.target)}</strong><span class="badge ${tone}">${word}</span>
      <small>${esc(when(r.startedAt))} · ${esc(r.summary)}</small></button>`;
  }).join("");
  return `<section class="card" id="dg-history"><div class="card-head"><h2>History</h2>
      <button class="btn" type="button" id="dg-export" aria-haspopup="menu" aria-expanded="${v.menu === "exp"}">${ic("share")}Export<span class="caret"></span></button></div>
    ${runs.length ? `<p class="note">${plural(runs.length, "result")}, kept on this device only.</p><div class="dg-rows">${rows}</div>` : '<p class="note" id="dg-history-empty">No results yet. Each test you run is kept here.</p>'}</section>`;
}

function menuHtml(runs) {
  const n = runs.length;
  const dis = n ? "" : " disabled";
  return `<div class="pop" id="dg-exp-menu" role="menu">
    <button type="button" role="menuitem" id="dgx-html"${dis}>${ic("file")}<strong>Report as HTML</strong><small>${plural(n, "result")}, opens in any browser</small></button>
    <button type="button" role="menuitem" id="dgx-json"${dis}>${ic("file")}<strong>Report as JSON</strong><small>${plural(n, "result")}, can be imported</small></button>
    <button type="button" role="menuitem" id="dgx-csv"${dis}>${ic("file")}<strong>Report as CSV</strong><small>${plural(n, "result")}, for a spreadsheet</small></button>
    <hr><button type="button" role="menuitem" id="dgx-import">${ic("upload")}<strong>Import a JSON report…</strong><small>Results exported from this app</small></button>
    <button type="button" role="menuitem" id="dgx-clear"${dis}>${ic("trash")}<strong>Delete all results…</strong><small>Clears the history on this device</small></button></div>`;
}

// --------------------------------------------------------------- render

function render() {
  if (!v.root) return;
  if (!app.core) { v.root.innerHTML = `<section class="card"><p class="note">${esc(app.coreError ?? "Loading the WASM core…")}</p></section>`; return; }
  const net = network();
  const av = app.core.call("diag.tests", { host: hostDesc(), network: net ?? {} });
  if (!av.tests.some((t) => t.id === v.test && t.available)) v.test = av.tests.find((t) => t.available)?.id ?? v.test;
  const runs = store.diagnostics();
  const shown = v.shown ? runs.find((r) => runId(r) === v.shown) : null;
  const wide = innerWidth >= WIDE;
  const main = `${setupCard(av)}${resultHtml(shown)}`;
  v.root.innerHTML = wide
    ? `<div class="tab3"><div class="tab3-main">${main}</div><aside class="side">${historyHtml(runs)}</aside></div>`
    : `${main}${historyHtml(runs)}`;
  v.root.insertAdjacentHTML("beforeend", `<input type="file" id="dg-file" accept=".json,application/json" hidden>`);
  if (v.menu) { v.root.insertAdjacentHTML("beforeend", menuHtml(runs)); placeMenu(); }
  if (shown) v.root.querySelector(`[data-run="${CSS.escape(v.shown)}"]`)?.classList.add("sel");
}

function placeMenu() {
  const btn = $("dg-export");
  const m = v.root.querySelector(".pop");
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  const below = innerHeight - r.bottom - 16;
  if (below >= Math.min(m.scrollHeight, 360) || below >= r.top) {
    m.style.top = `${r.bottom + 6}px`;
    m.style.maxHeight = `${Math.max(160, below)}px`;
  } else {
    // Not enough room under the button (it is low on the screen): open upwards.
    m.style.bottom = `${innerHeight - r.top + 6}px`;
    m.style.maxHeight = `${Math.max(160, r.top - 16)}px`;
  }
}

function setStatus(text) {
  if (!v.run) return;
  v.run.status = text;
  const p = $("dg-progress");
  if (p) p.lastElementChild.textContent = text;
}

// ------------------------------------------------------------- running

/** One planned action through the host; resolves with its answer, or a timeout. */
function one(a) {
  const limit = a.kind === "reach" ? (a.steps ?? []).reduce((t, s) => t + (s.timeoutMs ?? 1000), 0) + 5000
    : a.kind === "udp" ? (a.listenMs ?? 2500) + 5000
      : a.kind === "trace" ? (a.maxHops ?? 15) * (a.timeoutMs ?? 1000) * 3 + 15000 : 15000;
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(t); v.run && (v.run.pending = null); resolve(r); } };
    const t = setTimeout(() => finish({ id: a.id, ok: false, error: "no answer in time" }), limit);
    if (v.run) v.run.pending = { id: a.id, finish };
    try { app.host.run([a], (r) => { if (r?.id === a.id) finish(r); }); } catch (e) { finish({ id: a.id, ok: false, error: String(e?.message ?? e) }); }
  });
}

function progressText(plan, i, results) {
  const n = plan.actions.length;
  if (plan.test === "ping") {
    const last = results[results.length - 1];
    return `Probe ${i} of ${n}${last ? `: ${last.ok ? `${Number(last.rttMs).toFixed(1)} ms` : "no answer"}` : ""}`;
  }
  if (plan.test === "port") return `Port ${i} of ${n}`;
  if (plan.test === "trace") return "Tracing the route… this can take up to a minute.";
  return `Step ${i} of ${n}`;
}

async function runTest() {
  if (v.run || !app.core) return;
  const net = network();
  const host = hostDesc();
  const options = { ...v.opts, target: targetIp(net) };
  const plan = app.core.call("diag.plan", { test: v.test, network: net ?? {}, host, options, firstId: v.nextId, server: (app.host.base ?? "").replace(/^https?:\/\//, "") });
  if (!plan.ok) { v.message = { text: plan.message, tone: "bad" }; return render(); }
  v.nextId = plan.nextId ?? v.nextId + 1000;
  if (v.nextId > 2_000_000_000) v.nextId = FIRST_ID;
  v.message = null;
  v.run = { plan, results: [], cancelled: false, status: "Starting…", pending: null, abort: null, wake: null };
  const run = v.run;
  render();
  const startedAt = Date.now();
  let speed = null;
  if (plan.test === "speed") {
    setStatus(`Downloading ${Math.round(plan.speedBytes / 1e6)} MB…`);
    run.abort = new AbortController();
    speed = await app.host.speed(plan.speedBytes, run.abort.signal);
  } else {
    for (let round = 0; round < 3 && !run.cancelled; round++) {
      const start = run.results.length;
      for (let i = start; i < plan.actions.length && !run.cancelled; i++) {
        const a = plan.actions[i];
        setStatus(a.label === "internet" ? "Connecting to example.com on port 443…" : progressText(plan, i + 1, run.results));
        run.results.push(await one(a));
        setStatus(progressText(plan, i + 1, run.results));
        if (a.gapMs && i < plan.actions.length - 1 && !run.cancelled) await sleep(a.gapMs, run);
      }
      // Steps that depend on these answers (the internet connection after a DNS answer).
      const more = app.core.call("diag.next", { plan, results: run.results });
      if (!more.actions?.length) break;
      plan.actions.push(...more.actions);
      plan.nextId = more.nextId;
      v.nextId = Math.max(v.nextId, more.nextId);
    }
  }
  const r = app.core.call("diag.result", { plan, results: run.results, network: net ?? {}, host, cancelled: run.cancelled, startedAt, finishedAt: Date.now(), speed });
  v.run = null;
  const runs = [r, ...store.diagnostics()];
  if (!store.setDiagnostics(runs)) v.message = { text: "Not kept in the history: this device's storage for the app is full.", tone: "warn" };
  v.shown = runId(r);
  render();
  $("dg-result")?.scrollIntoView({ block: "nearest" });
}

function stopTest() {
  const run = v.run;
  if (!run) return;
  run.cancelled = true;
  setStatus("Stopping…");
  run.abort?.abort();
  run.wake?.();
  if (run.pending) {
    try { app.host.cancel([run.pending.id]); } catch { /* the host may not support cancelling */ }
    run.pending.finish({ id: run.pending.id, ok: false, error: "stopped" });
  }
}

// --------------------------------------------------------------- files

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function exportAs(format) {
  v.menu = null;
  const runs = store.diagnostics();
  const r = app.core.call("diag.report", { runs, format, tzOffsetMin: -new Date().getTimezoneOffset(), generated: new Date().toLocaleString(), appVersion: APP_VERSION });
  const name = `network-diagnostics-${stamp()}.${format}`;
  const mime = { csv: "text/csv", json: "application/json", html: "text/html" }[format];
  try {
    const s = await app.host.saveFile(name, mime, r.text);
    v.message = s?.ok === false ? { text: s.error ? `Not saved: ${s.error}` : "Not saved.", tone: "warn" } : { text: `Saved ${name} (${plural(runs.length, "result")}).`, tone: "good" };
  } catch (e) {
    v.message = { text: `Not saved: ${e.message ?? e}`, tone: "bad" };
  }
  render();
}

async function importFile(file) {
  if (!file) return;
  const r = app.core.call("diag.import", { text: await file.text() });
  if (!r.ok) { v.message = { text: `Not imported: ${r.message}`, tone: "bad" }; return render(); }
  const have = store.diagnostics();
  const ids = new Set(have.map(runId));
  const add = (r.runs ?? []).filter((x) => x && x.test && x.startedAt && !ids.has(runId(x)));
  const all = [...have, ...add].sort((a, b) => b.startedAt - a.startedAt);
  if (store.setDiagnostics(all)) v.message = { text: `Imported ${file.name}: ${plural(add.length, "result")} added${add.length < (r.runs ?? []).length ? ", the others were already here" : ""}.`, tone: "good" };
  render();
}

function dialog(html, wire) {
  const d = document.createElement("dialog");
  d.id = "dg-dialog";
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  wire(d);
  d.showModal();
}

function clearDialog() {
  v.menu = null;
  render();
  dialog(`<form method="dialog" class="dlg"><h2>Delete all results?</h2>
    <p class="mt-8">Removes every Diagnostics result from this device. Reports you saved are not touched. This cannot be undone.</p>
    <div class="buttons mt-12"><button class="btn danger" type="button" id="dgc-ok">Delete all</button><button class="btn" type="button" id="dgc-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#dgc-cancel").onclick = () => d.close();
    d.querySelector("#dgc-ok").onclick = () => {
      d.close();
      store.setDiagnostics([]);
      v.shown = null;
      v.message = { text: "All results deleted.", tone: "good" };
      render();
    };
  });
}

// ---------------------------------------------------------------- mount

function onClick(e) {
  const b = e.target.closest("button, a.btn");
  if (v.menu && !e.target.closest(".pop") && b?.id !== "dg-export") { v.menu = null; render(); if (!b) return; }
  if (!b || b.disabled) return;
  if (b.dataset.test) { v.test = b.dataset.test; v.message = null; return render(); }
  if (b.dataset.run) { v.shown = v.shown === b.dataset.run ? null : b.dataset.run; render(); return $("dg-result")?.scrollIntoView({ block: "nearest" }); }
  if (b.dataset.ports) { v.opts.ports = b.dataset.ports; return render(); }
  switch (b.id) {
    case "dg-run": return runTest();
    case "dg-stop": return stopTest();
    case "dg-again": {
      const r = store.diagnostics().find((x) => runId(x) === v.shown);
      if (r) { v.test = r.test; if (needsTarget(r.test)) setTarget(r.target); }
      return runTest();
    }
    case "dg-delete": {
      store.setDiagnostics(store.diagnostics().filter((x) => runId(x) !== v.shown));
      v.shown = null;
      v.message = { text: "Result deleted.", tone: "good" };
      return render();
    }
    case "dg-export": v.menu = v.menu ? null : "exp"; return render();
    case "dgx-html": return exportAs("html");
    case "dgx-json": return exportAs("json");
    case "dgx-csv": return exportAs("csv");
    case "dgx-import": v.menu = null; render(); return $("dg-file")?.click();
    case "dgx-clear": return clearDialog();
    default:
  }
}

function setTarget(ip) {
  const net = network();
  if (ip && ip === net?.gateway) v.target = "gateway";
  else if (targets(net).some((t) => t.value === ip)) v.target = ip;
  else { v.target = "typed"; v.typed = ip ?? ""; }
}

function onChange(e) {
  const id = e.target.id;
  if (id === "dg-network") { v.netId = e.target.value; v.target = "gateway"; return render(); }
  if (id === "dg-target") { v.target = e.target.value; render(); if (v.target === "typed") $("dg-typed")?.focus(); return; }
  if (id === "dg-count") v.opts.count = Number(e.target.value);
  if (id === "dg-mb") v.opts.megabytes = Number(e.target.value);
  if (id === "dg-server") { v.opts.server = e.target.value; return render(); }
  if (id === "dg-inet") { v.opts.internet = e.target.checked; return render(); }
  if (id === "dg-auth") { setAuthorized(e.target.checked); const r = $("dg-run"); if (r) r.disabled = !e.target.checked; }
  if (id === "dg-file") importFile(e.target.files?.[0]);
}

function onInput(e) {
  const id = e.target.id;
  if (id === "dg-typed") v.typed = e.target.value;
  if (id === "dg-ports") v.opts.ports = e.target.value;
  if (id === "dg-name") v.opts.name = e.target.value;
}

function onKey(e) {
  if (!v.root || document.querySelector("#dg-dialog")) return;
  if (e.key === "Escape" && v.menu) { v.menu = null; render(); }
  if (e.key === "Enter" && ["dg-typed", "dg-ports", "dg-name"].includes(e.target.id) && !v.run && isAuthorized()) { e.preventDefault(); runTest(); }
}

let resizeTimer = null;
let lastWidth = innerWidth;
function onResize() {
  // Only a change of width changes the layout. A phone's keyboard changes only the height,
  // and a redraw then would take the focus from the box being typed in and close the keyboard.
  if (innerWidth === lastWidth) return;
  lastWidth = innerWidth;
  clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150);
}
function onAppChange() {
  const typing = ["dg-typed", "dg-ports", "dg-name"].includes(document.activeElement?.id);
  if (v.root && !v.run && !typing && !document.querySelector("#dg-dialog")) render();
}

/** Open with a device picked, from Inventory and Topology: #/m/diagnostics?net=<subnet>&ip=<address> */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  if (![...q.keys()].length) return;
  const net = q.get("net");
  const n = networks().find((x) => x.subnet === net);
  if (n) v.netId = n.id;
  const ip = q.get("ip");
  if (ip) { v.test = "ping"; setTarget(ip); v.shown = null; }
}

export function mountDiagnostics(main) {
  lastWidth = innerWidth;
  v.root = main;
  v.menu = null;
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = onInput;
  document.addEventListener("keydown", onKey);
  addEventListener("resize", onResize);
  app.listeners.add(onAppChange);
  if (app.core) readLink();
  render();
}

export function unmountDiagnostics() {
  if (!v.root) return;
  stopTest();
  document.removeEventListener("keydown", onKey);
  removeEventListener("resize", onResize);
  app.listeners.delete(onAppChange);
  document.querySelector("#dg-dialog")?.remove();
  v.root = null;
}

// For the tests: the screen's state without the DOM.
export const diagnosticsState = v;
