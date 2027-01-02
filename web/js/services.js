// Module 6, Service Monitoring (v0.9.0): the screen. Watches only the services
// the user adds: web (HTTP, HTTPS), a TCP port, SSH (reads the greeting, never
// logs in) and DNS (asks a server on the network for a name). Local network
// addresses only, as Javed chose ("Just local is good enough").
//
// The WASM core checks a service before it is saved (svc.validate), plans its
// check (svc.plan: one host action and the rule for its answer), judges each
// answer (svc.judge), and works out status, uptime, outages, the list and the
// reports (svc.stats, svc.list, svc.report). Where the checks run:
//   - the Android app: its monitoring service, with the app closed (host.monitor);
//   - a browser paired with a phone server: the phone's monitoring, shown and
//     edited from here (POST /api/monitor);
//   - a browser with the computer agent: this page itself, only while it is
//     open (PageMonitor below), through the agent's actions.
import { app, esc } from "./app.js";
import { svgIcon } from "./icons.js";
import { APP_VERSION } from "./version.js";
import { ensureInventory } from "./inventory.js";

const I = {
  add: "M12 5v14M5 12h14",
  filter: "M3 5h18l-7 9v5l-4 2v-7z",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  more: "M12 5h.01M12 12h.01M12 19h.01",
  check: "M5 12l5 5L20 7",
  play: "M7 4l13 8-13 8z",
  pause: "M7 4h3v16H7zM14 4h3v16h-3z",
  stop: "M6 6h12v12H6z",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  pulse: "M3 12h4l3-8 4 16 3-8h4",
  inventory: "M4 4h16v16H4zM4 10h16M10 4v16",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  back: "M15 5l-7 7 7 7",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 12h2M18 12h2M12 4v2M12 18v2",
  http: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  https: "M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4",
  tcp: "M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3",
  ssh: "M3 4h18v16H3zM7 9l3 3-3 3M12 15h5",
  dns: "M4 5h16v14H4zM8 9h8M8 13h5",
};
const ic = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k] ?? I.pulse}"/></svg>`;

const KINDS = [
  ["http", "Web (HTTP)", 80, "Asks for a page and records the answer code"],
  ["https", "Web (HTTPS)", 443, "The same over an encrypted connection"],
  ["tcp", "TCP port", 0, "Checks that the port accepts a connection"],
  ["ssh", "SSH", 22, "Reads the server's greeting, never logs in"],
  ["dns", "DNS", 53, "Asks the server for a name"],
];
const kindOf = (k) => KINDS.find((x) => x[0] === k) ?? KINDS[2];
const INTERVALS = [1, 5, 15, 30, 60];
const TIMEOUTS = [2, 5, 10];
const DOWN_AFTER = [1, 2, 3];
const NOTIFY = [["both", "Down and back up"], ["down", "Down only"], ["off", "Off"]];
const SORTS = [["status", "Status", "Down first"], ["name", "Name", "A to Z"], ["time", "Response time", "Slowest first"], ["uptime", "Uptime", "Lowest first"]];
const FILTERS = [["all", "All services"], ["down", "Down"], ["up", "Up"], ["paused", "Paused"]];
const STATUS = { up: ["good", "Up"], down: ["bad", "Down"], paused: ["plan", "Paused"], waiting: ["info", "Not checked yet"] };
const RANGES = [["24h", "Last 24 hours", 864e5], ["7d", "Last 7 days", 6048e5], ["30d", "Last 30 days", 2592e6]];
const WIDE = 840;
const KEY = "netadmin.v1.services";

const v = { root: null, filter: "all", sort: "status", menu: null, selected: null, tab: "overview", form: null, message: null, data: null, loaded: false, loadError: null, checking: false };
const $ = (id) => v.root?.querySelector(`#${id}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
/** The time alone for today, with the day for an older one. */
const clock = (ms) => (sameDay(ms, Date.now()) ? new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : when(ms));
function span(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
}

// ---------------------------------------------------------------- where the checks run

/** The computer agent's monitoring: this page checks, only while it is open. Kept in this browser. */
const page = {
  host: null,
  timer: null,
  busy: false,
  load() {
    try { const d = JSON.parse(localStorage.getItem(KEY) ?? "null"); if (d?.services) return { checks: {}, last: {}, running: true, ...d }; } catch { /* unreadable */ }
    return { services: [], checks: {}, last: {}, running: true };
  },
  save(d) {
    for (let i = 0; i < 4; i++) {
      try { localStorage.setItem(KEY, JSON.stringify(d)); return true; } catch {
        // Full: drop the older half of every service's checks and try again.
        for (const k of Object.keys(d.checks ?? {})) d.checks[k] = d.checks[k].slice(Math.floor(d.checks[k].length / 2));
        v.message = { text: "This browser's storage for the app is full, so the oldest checks were dropped.", tone: "warn" };
      }
    }
    return false;
  },
  async call(req) {
    const d = page.load();
    const now = Date.now();
    switch (req.op) {
      case "state": return { ok: true, ...d, active: true };
      case "save": {
        const s = { ...req.service, plan: req.plan, target: req.target };
        if (!s.id) s.id = `s${now.toString(36)}${d.services.length + 1}`;
        if (!s.createdAt) s.createdAt = now;
        const i = d.services.findIndex((x) => x.id === s.id);
        if (i < 0 && d.services.length >= 25) return { ok: false, error: "too_many" };
        if (i < 0) d.services.push(s); else d.services[i] = s;
        page.save(d);
        page.round([s.id]);
        return { ok: true, id: s.id };
      }
      case "delete": d.services = d.services.filter((x) => x.id !== req.id); delete d.checks[req.id]; delete d.last[req.id]; page.save(d); return { ok: true };
      case "pause": for (const s of d.services) if (s.id === req.id) s.paused = !!req.paused; page.save(d); return { ok: true };
      case "pauseAll": for (const s of d.services) s.paused = !!req.paused; page.save(d); return { ok: true };
      case "start": case "stop": d.running = req.op === "start"; page.save(d); return { ok: true };
      case "checkNow": await page.round(req.ids ?? []); return { ok: true };
      default: return { ok: false, error: "unknown_op" };
    }
  },
  /** Check what is due ([force] null), every service (empty) or those ids, through the agent. */
  async round(force = null) {
    if (!app.core || !page.host) return;
    const d = page.load();
    if (force === null && !d.running) return;
    const now = Date.now();
    const due = d.services.filter((s) => {
      if (s.paused) return false;
      if (force) return !force.length || force.includes(s.id);
      const l = d.checks[s.id] ?? [];
      return !l.length || l[l.length - 1].at + s.intervalMin * 60000 <= now + 1000;
    });
    if (!due.length) return;
    const answers = await Promise.all(due.map((s) => runOnce(page.host, s.plan).then((c) => [s, c])));
    let st = page.load();
    for (const [s, c] of answers) {
      const r = app.core.call("svc.record", { state: st, id: s.id, check: { ...c, at: now }, now: Date.now() });
      st = r.state;
      if (r.notify) v.message = { text: `${s.name} ${r.change === "down" ? "is down" : "is back up"}.`, tone: r.change === "down" ? "bad" : "good" };
    }
    page.save(st);
    await refresh();
  },
  attach(host) {
    clearInterval(page.timer);
    page.host = host;
    if (host) page.timer = setInterval(() => page.round(null).catch(() => {}), 15000);
  },
};

let nextId = 2_000_000; // apart from the ids of scans and Diagnostics

/** Run a planned check once through a host, and judge it with the core's rule. */
function runOnce(host, plan) {
  return new Promise((resolve) => {
    const id = nextId++;
    const t0 = performance.now();
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      resolve(app.core.call("svc.judge", { expect: plan.expect, result: r, ms: performance.now() - t0 }));
    };
    setTimeout(() => finish({ ok: false, error: "timeout" }), (plan.action.timeoutMs ?? plan.action.listenMs ?? 5000) + 5000);
    host.run([{ ...plan.action, id }], finish);
  });
}

/** The host's monitoring, or null where no check can run (a browser on its own). */
function monitor() {
  const m = app.host?.monitor ?? null;
  if (m && m.whereInfo?.page) { if (page.host !== app.host) page.attach(app.host); m.call = page.call; }
  else if (page.host) page.attach(null);
  return m;
}

// ---------------------------------------------------------------- data

let lastHost = null;
let unwatch = null;

/** Read the monitoring state again (services, checks, whether it runs) and redraw. */
export async function refresh() {
  const m = monitor();
  if (!m) { v.data = null; v.loaded = true; app.emit(); return; }
  try {
    const d = await m.call({ op: "state" });
    if (d?.ok === false && d.error) throw new Error(d.error);
    v.data = { services: [], checks: {}, last: {}, ...d };
    v.loadError = null;
  } catch (e) {
    v.loadError = `Could not read the services: ${e.message ?? e}`;
  }
  v.loaded = true;
  if (v.root && !v.form && !document.querySelector("#sv-dialog")) render();
  app.emit();
}

/** Called when the app's host may have changed (app.js listener). */
function onAppChange() {
  if (app.host === lastHost) return;
  lastHost = app.host;
  unwatch?.();
  const m = monitor();
  unwatch = m?.onChange?.(() => refresh()) ?? null;
  if (app.core) refresh();
}

/** Called once by app.js when the core is loaded: follow the host, read the state for the dashboard. */
export function initServices() {
  app.listeners.add(onAppChange);
  lastHost = undefined;
  onAppChange();
}

export function servicesCounts() {
  if (!v.data || !app.core || !v.data.services?.length) return null;
  return app.core.call("svc.list", { state: v.data, now: Date.now() }).counts;
}

function list() {
  return app.core.call("svc.list", { state: v.data ?? { services: [] }, now: Date.now(), filter: v.filter, sort: v.sort });
}
const serviceOf = (id) => v.data?.services?.find((s) => s.id === id) ?? null;
const statsOf = (s) => app.core.call("svc.stats", { service: s, checks: v.data.checks?.[s.id] ?? [], last: v.data.last?.[s.id] ?? null, now: Date.now() });
async function call(req) {
  const m = monitor();
  if (!m) return { ok: false, error: "no_host" };
  try { return await m.call(req); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
}
const ERR = { not_local: "The phone refused it: not a local network address.", too_many: "At most 25 services.", monitor_needs_pairing: "Pair this browser with the phone server first (Discovery).", no_host: "Nothing here can run checks." };
const errText = (r) => ERR[r?.error] ?? `Not done: ${r?.error ?? "no answer"}`;

// ---------------------------------------------------------------- pieces

function sourceCard() {
  const m = monitor();
  const d = v.data;
  if (!m) {
    return `<section class="card" id="sv-source"><div class="card-head"><h2>Where checks run</h2><span class="badge plan">Not available</span></div>
      <p>${app.host?.kind === "agent" && !app.host?.lan ? "Service Monitoring runs in the Android app, which keeps checking with the app closed. In this browser, pair with the phone server (Discovery, Use a phone's server) to see and change the phone's services." : "A browser on its own cannot check services. Use the Android app, pair with the phone server, or start the computer agent (see Discovery)."}</p></section>`;
  }
  const w = m.where();
  const running = !!(d?.running && d?.active);
  if (w.via === "app") {
    return `<section class="card" id="sv-source"><div class="card-head"><h2>Monitoring on this phone</h2><span class="badge ${running ? "good" : "plan"}" id="sv-running">${running ? "Running" : "Stopped"}</span></div>
      <p class="small">${running ? `Checks keep running with the app closed. Android shows a notification while they run.${d.since ? ` Started ${esc(when(d.since))}.` : ""}` : "No checks run until you start monitoring. With it on, the phone keeps checking with the app closed."}</p>
      ${running && d.notifications === false ? '<p class="note warn" id="sv-no-notes">Notifications are off for this app, so you will not be told when a service goes down. Turn them on in Android\'s settings for Network Administrator.</p>' : ""}
      <div class="buttons"><button class="btn${running ? " danger" : " primary"}" type="button" id="sv-toggle">${ic(running ? "stop" : "play")}${running ? "Stop monitoring" : "Start monitoring"}</button></div></section>`;
  }
  const opts = (w.options ?? []).map((o) => `<option value="${esc(o.id)}"${o.id === w.via ? " selected" : ""}${o.disabled ? " disabled" : ""}>${esc(o.label)}</option>`).join("");
  const note = w.via === "agent"
    ? '<p class="notice mt-8" id="sv-agent-note">Checks run only while this page is open. For checks around the clock, use the phone server: the phone keeps checking with the app closed.</p>'
    : `<p class="small mt-8" id="sv-phone-note">These are the phone's services. The phone keeps checking with the app closed; what you add or change here is kept on the phone.</p>`;
  const badge = w.via === "agent" ? (d?.running === false ? ["plan", "Stopped"] : ["good", "Running"]) : running ? ["good", "Running"] : ["plan", "Stopped"];
  const on = w.via === "agent" ? d?.running !== false : running;
  return `<section class="card" id="sv-source"><div class="card-head"><h2>Where checks run</h2><span class="badge ${badge[0]}" id="sv-running">${badge[1]}</span></div>
    <div class="field"><label for="sv-where">Source</label><select id="sv-where">${opts}</select></div>${note}
    <div class="buttons mt-8"><button class="btn${on ? " danger" : " primary"}" type="button" id="sv-toggle">${ic(on ? "stop" : "play")}${on ? (w.via === "phone" ? "Stop on the phone" : "Stop checking") : (w.via === "phone" ? "Start on the phone" : "Start checking")}</button></div></section>`;
}

function controls(l) {
  const c = l.counts;
  const f = v.filter !== "all";
  return `<div class="topo-controls" id="sv-controls">
    <div class="sumgrid three" id="sv-counts"><div class="sum new"><b>${c.up + c.waiting}</b><span>Up</span></div><div class="sum gone"><b>${c.down}</b><span>Down</span></div><div class="sum"><b>${c.paused}</b><span>Paused</span></div></div>
    <button class="btn primary block" type="button" id="sv-add"${monitor() ? "" : " disabled"}>${ic("add")}Add service</button>
    <div class="tgrid">
      <button class="btn${v.menu === "filter" || f ? " primary" : ""}" type="button" id="sv-filter" aria-haspopup="menu" aria-expanded="${v.menu === "filter"}">${ic("filter")}<span class="lbl">${f ? FILTERS.find((x) => x[0] === v.filter)[1] : "Filter"}<span class="caret"></span></span></button>
      <button class="btn${v.menu === "sort" ? " primary" : ""}" type="button" id="sv-sort" aria-haspopup="menu" aria-expanded="${v.menu === "sort"}">${ic("sort")}<span class="lbl">Sort<span class="caret"></span></span></button>
      <button class="btn${v.menu === "more" ? " primary" : ""}" type="button" id="sv-more" aria-haspopup="menu" aria-expanded="${v.menu === "more"}">${ic("more")}<span class="lbl">More<span class="caret"></span></span></button>
    </div>
    <p id="sv-message" class="note${v.message?.tone ? ` ${v.message.tone}` : ""}" role="status">${esc(v.message?.text ?? v.loadError ?? "")}</p></div>`;
}

function rowHtml(x) {
  const s = x.service; const st = x.stats;
  const [tone, word] = STATUS[st.status] ?? STATUS.waiting;
  const last = st.last ? `${esc(clock(st.last.at))}, ${st.last.ok ? `${Math.round(st.last.ms ?? 0)} ms` : "no answer"}` : "";
  const up = st.up24 != null ? ` · 24 h uptime ${st.up24}%` : "";
  return `<button type="button" class="lrow sv-row${st.status === "down" ? " down" : ""}${s.paused ? " off" : ""}" data-id="${esc(s.id)}" id="sv-${esc(s.id)}">${ic(s.kind)}<strong>${esc(s.name)}</strong><span class="badge ${tone}">${word}</span>
    <small>${esc(st.kindTitle)} · <span class="mono">${esc(s.kind === "dns" ? s.address : `${s.address}:${s.port}`)}</span>${last ? ` · ${last}` : ""}${up}</small></button>`;
}

function listCard(l) {
  if (!v.loaded) return `<section class="card" id="sv-list"><p class="note">Reading the services…</p></section>`;
  if (!l.counts.all) {
    return `<section class="card" id="sv-empty"><h2>No services yet</h2><p>Add the services you want watched: a web page on your router or NAS, a TCP port, an SSH server or a DNS server on your network.</p>
      <p class="note">Only the services you add are checked. Nothing is scanned.</p></section>`;
  }
  return `<section class="card" id="sv-list"><div class="card-head"><h2>Services</h2><span class="badge info">${plural(l.items.length, "service")}${v.filter !== "all" ? ` of ${l.counts.all}` : ""}</span></div>
    <div class="inv-rows">${l.items.length ? l.items.map(rowHtml).join("") : '<p class="note">None match this filter.</p>'}</div></section>`;
}

function graph(st) {
  const day = st.day ?? [];
  if (!day.length) return '<p class="note">No checks in the last 24 hours.</p>';
  const W = 600; const H = 96; const now = Date.now();
  const max = Math.max(50, ...day.filter((c) => c.ok && c.ms != null).map((c) => c.ms));
  const x = (t) => ((t - (now - 864e5)) / 864e5) * W;
  const pts = day.filter((c) => c.ok && c.ms != null).map((c) => `${x(c.at).toFixed(1)},${(H - 6 - (c.ms / max) * (H - 16)).toFixed(1)}`).join(" ");
  const bad = day.filter((c) => !c.ok).map((c) => `<rect class="lost" x="${x(c.at).toFixed(1)}" y="0" width="3" height="${H}"/>`).join("");
  return `<figure class="sv-graph" id="sv-graph"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Response time over the last 24 hours">${bad}<polyline points="${pts}"/></svg>
    <figcaption class="small"><span>24 h ago</span><span>Highest ${Math.round(max)} ms</span><span>Now</span></figcaption>
    <p class="small sv-legend"><span class="sw line"></span> Response time <span class="sw miss"></span> No answer</p></figure>`;
}

function detailHead(s, st) {
  const [tone, word] = STATUS[st.status] ?? STATUS.waiting;
  const since = st.since ? ` since ${esc(clock(st.since))} (${esc(span(Date.now() - st.since))})` : "";
  const last = st.last;
  return `<div class="card-head"><h2 id="details-title">${ic(s.kind)} ${esc(s.name)}</h2><span class="buttons">
      <button class="icon-btn" type="button" id="sv-svc-more" aria-haspopup="menu" aria-expanded="${v.menu === "svc"}" aria-label="More for this service">${ic("more")}</button>
      <button class="icon-btn" type="button" id="details-close" aria-label="Back to all services">${svgIcon("close")}</button></span></div>
    <p><span class="badge ${tone}" id="sv-state">${word}</span><strong>${since}</strong></p>
    <p class="mono small sv-target">${esc(st.target)}</p>
    <dl class="kv small"><dt>Last check</dt><dd id="sv-last">${last ? `${esc(when(last.at))}, ${last.ok ? `${Math.round(last.ms ?? 0)} ms` : "no answer"}<small>${esc(last.detail)}</small>` : "Not checked yet"}</dd>
      <dt>Checks</dt><dd>Every ${s.intervalMin} min, down after ${plural(s.downAfter, "failed check")} in a row</dd></dl>
    <div class="buttons"><button class="btn primary" type="button" id="sv-check-now"${v.checking ? " disabled" : ""}>${ic("refresh")}${v.checking ? "Checking…" : "Check now"}</button><button class="btn" type="button" id="sv-pause">${ic(s.paused ? "play" : "pause")}${s.paused ? "Resume" : "Pause"}</button></div>
    <div class="rm-tabs" role="tablist">${[["overview", "Overview", "chart"], ["outages", "Outages", "list"], ["settings", "Settings", "gear"]].map(([k, label, icon]) =>
      `<button type="button" role="tab" id="tab-${k}" aria-selected="${v.tab === k}">${ic(icon)}<span>${label}</span></button>`).join("")}</div>`;
}

function overviewHtml(s, st) {
  const pct = (p) => (p == null ? '<span class="muted">No checks</span>' : `<b class="${p >= 99 ? "good" : p >= 95 ? "warn" : "bad"}">${p}%</b>`);
  return `<h3>Uptime</h3><div class="sumgrid three sv-uptime" id="sv-uptime"><div class="sum"><b>${pct(st.up24)}</b><span>24 hours</span></div><div class="sum"><b>${pct(st.up7)}</b><span>7 days</span></div><div class="sum"><b>${pct(st.up30)}</b><span>30 days</span></div></div>
    <h3>Response time, last 24 hours</h3>${graph(st)}
    ${st.avg != null ? `<p class="small" id="sv-times">Average <strong>${st.avg} ms</strong>, fastest ${st.min} ms, slowest ${st.max} ms.</p>` : ""}
    <h3>Recent checks</h3>${st.recent?.length ? `<ul class="inv-history small" id="sv-recent">${st.recent.map((c) => `<li><span class="muted">${esc(clock(c.at))}</span> ${c.ok ? `<span class="badge good tag">Answered</span> ${Math.round(c.ms ?? 0)} ms, ${esc(c.detail)}` : `<span class="badge bad tag">No answer</span> ${esc(c.detail)}`}</li>`).join("")}</ul>` : '<p class="note">None yet.</p>'}`;
}

function outagesHtml(s, st) {
  if (!st.outages?.length) return `<p class="note" id="sv-no-outages">No outages in the kept history (30 days).</p>`;
  return `<p class="small">${plural(st.outages.length, "outage")} in the last 30 days. An outage starts at the first of ${plural(s.downAfter, "failed check")} in a row and ends at the next answer.</p>
    <div class="chg-list" id="sv-outages">${st.outages.map((o) => `<div class="chg-item ${o.end ? "chg" : "gone"}"><strong>${o.end ? esc(span(o.end - o.start)) : "Still down"}</strong>
      <span class="small">${esc(when(o.start))} to ${o.end ? esc(when(o.end)) : "now"}</span>${o.reason ? `<span class="small muted">${esc(o.reason)}</span>` : ""}</div>`).join("")}</div>`;
}

function settingsHtml(s) {
  return `<dl class="kv small" id="sv-settings"><dt>Kind</dt><dd>${esc(kindOf(s.kind)[1])}</dd><dt>Address</dt><dd class="mono">${esc(s.address)}</dd>
    ${s.kind === "dns" ? `<dt>Name</dt><dd class="mono">${esc(s.dnsName)}</dd><dt>Record</dt><dd>${esc(s.dnsType)}</dd>` : `<dt>Port</dt><dd class="mono">${s.port}</dd>`}
    ${s.kind === "http" || s.kind === "https" ? `<dt>Path</dt><dd class="mono">${esc(s.path || "/")}</dd>` : ""}
    <dt>Interval</dt><dd>Every ${s.intervalMin} min</dd><dt>Timeout</dt><dd>${s.timeoutS} s</dd><dt>Down after</dt><dd>${plural(s.downAfter, "failed check")} in a row</dd>
    <dt>Notify</dt><dd>${esc((NOTIFY.find((n) => n[0] === s.notify) ?? NOTIFY[0])[1])}</dd><dt>Added</dt><dd>${esc(when(s.createdAt))}</dd></dl>
    <div class="buttons mt-12"><button class="btn" type="button" id="sv-edit">${ic("edit")}Edit</button></div>`;
}

function detailHtml() {
  const s = serviceOf(v.selected);
  if (!s) return "";
  const st = statsOf(s);
  const body = { overview: overviewHtml, outages: outagesHtml, settings: settingsHtml }[v.tab](s, st);
  return `${detailHead(s, st)}<div id="sv-tab-body">${body}</div>`;
}

function formHtml() {
  const f = v.form;
  const k = kindOf(f.kind);
  const err = (n) => (f.errors?.[n] ? `<small class="err" id="err-${n}">${esc(f.errors[n])}</small>` : "");
  const sel = (id, label, items, cur, fmt) => `<div class="field mt-12"><label for="${id}">${label}</label><select id="${id}">${items.map((x) => { const [val, text] = Array.isArray(x) ? x : [x, fmt(x)]; return `<option value="${esc(val)}"${String(val) === String(cur) ? " selected" : ""}>${esc(text)}</option>`; }).join("")}</select></div>`;
  const web = f.kind === "http" || f.kind === "https";
  const picks = f.picks?.length ? `<div class="field mt-12"><label for="fm-pick">Device from your inventory</label><select id="fm-pick"><option value="">Type the address below</option>${f.picks.map((p) => `<option value="${esc(p.ip)}"${p.ip === f.address ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div>` : "";
  return `<section class="card" id="sv-form"><div class="card-head"><h2>${f.isNew ? "Add service" : `Edit ${esc(f.name)}`}</h2><button class="icon-btn" type="button" id="fm-close" aria-label="Close without saving">${svgIcon("close")}</button></div>
    ${f.from ? `<p class="note" id="fm-from">From ${esc(f.from)}.</p>` : ""}
    ${sel("fm-kind", "Kind", KINDS.map((x) => [x[0], x[1]]), f.kind)}<p class="small muted">${esc(k[3])}.</p>
    <div class="field mt-12"><label for="fm-name">Name</label><input id="fm-name" class="text" maxlength="60" value="${esc(f.name)}" placeholder="For example: NAS web page"${f.errors?.name ? ' aria-invalid="true"' : ""}>${err("name")}</div>
    ${picks}
    <div class="row mt-12"><div class="field"><label for="fm-address">${f.kind === "dns" ? "DNS server address" : "Address on your network"}</label><input id="fm-address" inputmode="decimal" autocomplete="off" value="${esc(f.address)}" placeholder="192.168.1.31"${f.errors?.address ? ' aria-invalid="true"' : ""}></div>
      ${f.kind === "dns" ? "" : `<div class="field rm-port"><label for="fm-port">Port</label><input id="fm-port" inputmode="numeric" value="${esc(f.port)}"${f.errors?.port ? ' aria-invalid="true"' : ""}></div>`}</div>${err("address")}${err("port")}
    ${web ? `<div class="field mt-12"><label for="fm-path">Path</label><input id="fm-path" autocomplete="off" autocapitalize="off" value="${esc(f.path)}" placeholder="/"${f.errors?.path ? ' aria-invalid="true"' : ""}>${err("path")}</div>` : ""}
    ${f.kind === "dns" ? `<div class="field mt-12"><label for="fm-dnsname">Name to look up</label><input id="fm-dnsname" autocomplete="off" autocapitalize="off" value="${esc(f.dnsName)}" placeholder="nas.lan"${f.errors?.dnsName ? ' aria-invalid="true"' : ""}>${err("dnsName")}</div>
      ${sel("fm-dnstype", "Record type", [["A", "A (IPv4 address)"], ["AAAA", "AAAA (IPv6 address)"]], f.dnsType)}` : ""}
    ${sel("fm-interval", "Check every", INTERVALS, f.intervalMin, (n) => `${n} min`)}
    ${sel("fm-timeout", "Timeout", TIMEOUTS, f.timeoutS, (n) => `${n} s`)}
    ${sel("fm-downafter", "Down after", DOWN_AFTER, f.downAfter, (n) => `${plural(n, "failed check")} in a row`)}
    ${sel("fm-notify", "Notify", NOTIFY, f.notify)}
    <p id="fm-result" class="note${f.result?.tone ? ` ${f.result.tone}` : ""}" role="status">${esc(f.result?.text ?? "")}</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="fm-save"${f.busy ? " disabled" : ""}>Save</button><button class="btn" type="button" id="fm-test"${f.busy ? " disabled" : ""}>Test now</button><button class="btn" type="button" id="fm-cancel">Cancel</button></div></section>`;
}

function menuHtml(l) {
  const services = v.data?.services ?? [];
  if (v.menu === "filter") {
    const n = { all: l.counts.all, down: l.counts.down, up: l.counts.up + l.counts.waiting, paused: l.counts.paused };
    return `<div class="pop" id="filter-menu" role="menu">${FILTERS.map(([k, label]) =>
      `<button type="button" role="menuitemradio" aria-checked="${v.filter === k}" data-filter="${k}">${v.filter === k ? ic("check") : ic("filter")}<strong>${label}</strong><small>${plural(n[k], "service")}</small></button>`).join("")}</div>`;
  }
  if (v.menu === "sort") {
    return `<div class="pop" id="sort-menu" role="menu">${SORTS.map(([k, label, how]) => `<button type="button" role="menuitemradio" aria-checked="${v.sort === k}" data-sort="${k}">${v.sort === k ? ic("check") : ic("sort")}<strong>${label}</strong><small>${how}</small></button>`).join("")}</div>`;
  }
  if (v.menu === "more") {
    const any = services.length > 0;
    const allPaused = any && services.every((s) => s.paused);
    return `<div class="pop" id="more-menu" role="menu">
      <button type="button" role="menuitem" id="mm-check-all"${any && !v.checking ? "" : " disabled"}>${ic("refresh")}<strong>Check all now</strong><small>${plural(services.filter((s) => !s.paused).length, "service")}, once</small></button>
      <button type="button" role="menuitem" id="mm-pause-all"${any ? "" : " disabled"}>${ic(allPaused ? "play" : "pause")}<strong>${allPaused ? "Resume all" : "Pause all"}</strong><small>${allPaused ? "Start checking every service again" : "Stop checking every service, keep the history"}</small></button>
      <hr><button type="button" role="menuitem" id="mm-export"${any ? "" : " disabled"}>${ic("file")}<strong>Export report…</strong><small>HTML, JSON or CSV, for 24 hours, 7 days or 30 days</small></button></div>`;
  }
  if (v.menu === "svc") {
    const s = serviceOf(v.selected);
    return `<div class="pop" id="svc-menu" role="menu">
      <button type="button" role="menuitem" id="sm-export">${ic("file")}<strong>Export this service…</strong><small>Its report as HTML, JSON or CSV</small></button>
      <a class="pop-link" role="menuitem" id="sm-inventory" href="#/m/inventory?ip=${encodeURIComponent(s?.address ?? "")}">${ic("inventory")}<strong>Open in Inventory</strong><small>The device this service runs on</small></a>
      <a class="pop-link" role="menuitem" id="sm-diagnose" href="#/m/diagnostics?ip=${encodeURIComponent(s?.address ?? "")}">${ic("pulse")}<strong>Diagnose</strong><small>Ping, ports and DNS for this device</small></a>
      <hr><button type="button" role="menuitem" id="sm-delete" class="danger">${ic("trash")}<strong>Delete…</strong><small>Stops its checks and removes its history</small></button></div>`;
  }
  return "";
}

// --------------------------------------------------------------- render

function render() {
  if (!v.root) return;
  if (!app.core) { v.root.innerHTML = `<section class="card"><p class="note">${esc(app.coreError ?? "Loading the WASM core…")}</p></section>`; return; }
  if (v.form) { v.root.innerHTML = formHtml(); v.root.classList.remove("wide"); return; }
  const l = list();
  const wide = innerWidth >= WIDE;
  const det = v.selected ? detailHtml() : "";
  if (v.selected && !det) v.selected = null;
  const main = `${sourceCard()}${controls(l)}<div id="sv-body">${listCard(l)}</div>`;
  if (det && wide) v.root.innerHTML = `<div class="tab3 sv-wide"><div class="tab3-main">${main}</div><aside class="side card sv-detail" id="details" aria-labelledby="details-title">${det}</aside></div>`;
  else if (det) v.root.innerHTML = `<button class="link-btn sv-back" type="button" id="sv-back">${ic("back")}All services</button><section class="card sv-detail" id="details" aria-labelledby="details-title">${det}</section>`;
  else v.root.innerHTML = main;
  v.root.classList.toggle("wide", wide && !!det);
  if (v.menu) { v.root.insertAdjacentHTML("beforeend", menuHtml(l)); placeMenu(); }
  v.root.querySelector(`[data-id="${CSS.escape(v.selected ?? "")}"]`)?.classList.add("sel");
}

function placeMenu() {
  const btn = $({ filter: "sv-filter", sort: "sv-sort", more: "sv-more", svc: "sv-svc-more" }[v.menu]);
  const m = v.root.querySelector(".pop");
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  m.style.maxHeight = `${Math.max(240, innerHeight - r.bottom - 16)}px`;
  if (v.menu === "filter") m.style.left = `${Math.max(8, r.left)}px`;
  else if (v.menu === "sort") m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 316))}px`;
  else m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
}

function dialog(html, wire) {
  const dl = document.createElement("dialog");
  dl.id = "sv-dialog";
  dl.innerHTML = html;
  document.body.append(dl);
  dl.addEventListener("close", () => dl.remove());
  wire?.(dl);
  dl.showModal();
  return dl;
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function exportDialog(one) {
  v.menu = null; render();
  const s = one ? serviceOf(v.selected) : null;
  const n = v.data?.services?.length ?? 0;
  return dialog(`<form method="dialog" class="dlg"><h2>${s ? `Export ${esc(s.name)}` : "Export report"}</h2>
    <p class="mt-8">${s ? "Status, uptime, response times and outages of this service." : `Status, uptime, response times and outages of ${plural(n, "service")}.`}</p>
    <div class="field mt-12"><label for="ex-range">Period</label><select id="ex-range">${RANGES.map(([k, label]) => `<option value="${k}"${k === "7d" ? " selected" : ""}>${label}</option>`).join("")}</select></div>
    <div class="field mt-12"><label for="ex-format">Format</label><select id="ex-format"><option value="html">HTML, a report that opens anywhere</option><option value="csv">CSV, every check, for a spreadsheet</option><option value="json">JSON, every check and setting</option></select></div>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="ex-ok">Save</button><button class="btn" type="button" id="ex-cancel">Cancel</button></div></form>`, (dl) => {
    dl.querySelector("#ex-cancel").onclick = () => dl.close();
    dl.querySelector("#ex-ok").onclick = async () => {
      const range = dl.querySelector("#ex-range").value;
      const format = dl.querySelector("#ex-format").value;
      dl.close();
      const r = app.core.call("svc.report", { state: v.data, ids: s ? [s.id] : [], range, format, now: Date.now(), tzOffsetMin: -new Date().getTimezoneOffset(), generated: new Date().toLocaleString(), appVersion: APP_VERSION });
      const name = `service-monitoring-${s ? `${s.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-` : ""}${range}-${stamp()}.${format}`;
      const mime = { csv: "text/csv", json: "application/json", html: "text/html" }[format];
      try {
        const res = await app.host.saveFile(name, mime, r.text);
        v.message = res?.ok === false ? { text: res.cancelled ? "Not saved." : `Not saved: ${res.error ?? ""}`, tone: "warn" } : { text: `Saved ${name}.`, tone: "good" };
      } catch (e) { v.message = { text: `Not saved: ${e.message ?? e}`, tone: "bad" }; }
      render();
    };
  });
}

export function deleteDialog() {
  v.menu = null; render();
  const s = serviceOf(v.selected);
  if (!s) return null;
  const n = (v.data.checks?.[s.id] ?? []).length;
  const st = statsOf(s);
  return dialog(`<form method="dialog" class="dlg"><h2>Delete ${esc(s.name)}?</h2>
    <p class="mt-8">Stops checking <span class="mono">${esc(st.target)}</span> and removes its history (${plural(n, "check")}). Reports you exported are not touched. This cannot be undone.</p>
    <p class="note mt-8">To stop checks for a while and keep the history, use Pause instead.</p>
    <div class="buttons mt-12"><button class="btn danger" type="button" id="dl-ok">Delete</button><button class="btn" type="button" id="dl-cancel">Cancel</button></div></form>`, (dl) => {
    dl.querySelector("#dl-cancel").onclick = () => dl.close();
    dl.querySelector("#dl-ok").onclick = async () => {
      dl.close();
      const r = await call({ op: "delete", id: s.id });
      if (r?.ok) { v.selected = null; v.message = { text: `${s.name} deleted.`, tone: "good" }; } else v.message = { text: errText(r), tone: "bad" };
      await refresh();
      render();
    };
  });
}

function inventoryPicks() {
  try {
    const inv = ensureInventory();
    if (!inv || !app.core) return [];
    const l = app.core.call("inv.list", { inventory: inv, text: "", network: "all", filters: {}, sort: "ip" });
    return (l.items ?? []).filter((x) => x.ip).slice(0, 60).map((x) => ({ ip: x.ip, label: x.title && x.title !== x.ip ? `${x.title}, ${x.ip}` : x.ip }));
  } catch { return []; }
}

function blankForm(extra = {}) {
  return { isNew: true, kind: "http", name: "", address: "", port: 80, path: "/", dnsName: "", dnsType: "A", intervalMin: 5, timeoutS: 5, downAfter: 2, notify: "both", picks: inventoryPicks(), ...extra };
}

function readForm() {
  const f = v.form;
  const val = (id) => $(id)?.value;
  f.kind = val("fm-kind") ?? f.kind;
  f.name = val("fm-name") ?? f.name;
  f.address = val("fm-address") ?? f.address;
  if ($("fm-port")) f.port = val("fm-port");
  if ($("fm-path")) f.path = val("fm-path");
  if ($("fm-dnsname")) f.dnsName = val("fm-dnsname");
  if ($("fm-dnstype")) f.dnsType = val("fm-dnstype");
  f.intervalMin = Number(val("fm-interval") ?? f.intervalMin);
  f.timeoutS = Number(val("fm-timeout") ?? f.timeoutS);
  f.downAfter = Number(val("fm-downafter") ?? f.downAfter);
  f.notify = val("fm-notify") ?? f.notify;
}

/** The core checks the form: {ok, errors, service}. */
export function checkForm() {
  readForm();
  const f = v.form;
  const r = app.core.call("svc.validate", { service: { ...f, id: f.id ?? null, paused: !!f.paused, createdAt: f.createdAt ?? null } });
  f.errors = r.ok ? null : Object.fromEntries(Object.entries(r.errors ?? {}));
  return r;
}

async function saveForm() {
  const r = checkForm();
  if (!r.ok) return render();
  const f = v.form;
  f.busy = true; render();
  const plan = app.core.call("svc.plan", { service: r.service });
  const target = app.core.call("svc.stats", { service: r.service, checks: [], last: null, now: Date.now() }).target;
  const res = await call({ op: "save", service: r.service, plan, target });
  f.busy = false;
  if (!res?.ok) { f.result = { text: errText(res), tone: "bad" }; return render(); }
  v.form = null;
  v.message = { text: `Saved ${r.service.name}. The first check runs now.`, tone: "good" };
  if (!f.isNew) v.selected = r.service.id;
  await refresh();
  render();
}

async function testForm() {
  const r = checkForm();
  if (!r.ok) return render();
  const f = v.form;
  f.busy = true; f.result = { text: "Checking…" }; render();
  const plan = app.core.call("svc.plan", { service: r.service });
  const c = await runOnce(app.host, plan);
  const text = app.core.call("svc.detail", { service: r.service, check: c }).text;
  f.busy = false;
  const httpsNote = r.service.kind === "https" && c.ok ? " The device's own certificate is accepted (not checked), as most home routers and NAS boxes use one." : "";
  f.result = c.ok ? { text: `Answered in ${Math.round(c.ms ?? 0)} ms: ${text}.${httpsNote}`, tone: "good" } : { text: `No answer: ${text}.`, tone: "bad" };
  if (v.form === f) render();
}

// ---------------------------------------------------------------- mount

async function onClick(e) {
  const b = e.target.closest("button, a.btn, a.pop-link, [data-id]");
  const menuBtn = ["sv-filter", "sv-sort", "sv-more", "sv-svc-more"].includes(b?.id);
  if (v.menu && !e.target.closest(".pop") && !menuBtn) { v.menu = null; render(); if (!b) return; }
  if (!b || b.disabled) return;
  if (b.dataset.id) { v.selected = b.dataset.id; v.tab = "overview"; v.menu = null; return render(); }
  if (b.dataset.sort) { v.sort = b.dataset.sort; v.menu = null; return render(); }
  if (b.dataset.filter) { v.filter = b.dataset.filter; v.menu = null; return render(); }
  if (b.id?.startsWith("tab-")) { v.tab = b.id.slice(4); return render(); }
  const toggle = (m) => { v.menu = v.menu === m ? null : m; render(); };
  const s = serviceOf(v.selected);
  switch (b.id) {
    case "sv-filter": return toggle("filter");
    case "sv-sort": return toggle("sort");
    case "sv-more": return toggle("more");
    case "sv-svc-more": return toggle("svc");
    case "sv-add": v.form = blankForm(); return render();
    case "sv-back": case "details-close": v.selected = null; return render();
    case "fm-close": case "fm-cancel": v.form = null; return render();
    case "fm-save": return saveForm();
    case "fm-test": return testForm();
    case "sv-toggle": {
      const w = monitor()?.where();
      const on = w?.via === "agent" ? v.data?.running !== false : !!(v.data?.running && v.data?.active);
      b.disabled = true;
      const r = await call({ op: on ? "stop" : "start" });
      if (r?.ok === false) v.message = { text: errText(r), tone: "bad" };
      await new Promise((x) => setTimeout(x, 600));
      await refresh();
      return render();
    }
    case "sv-pause": if (s) { await call({ op: "pause", id: s.id, paused: !s.paused }); await refresh(); } return render();
    case "sv-edit": if (s) v.form = { ...s, isNew: false, picks: inventoryPicks() }; return render();
    case "sv-check-now": case "mm-check-all": {
      v.menu = null;
      v.checking = true; v.message = { text: b.id === "mm-check-all" ? "Checking every service once…" : `Checking ${s?.name ?? ""}…` }; render();
      const r = await call({ op: "checkNow", ids: b.id === "mm-check-all" ? [] : [s.id] });
      v.checking = false;
      v.message = r?.ok === false ? { text: errText(r), tone: "bad" } : { text: "Checked.", tone: "good" };
      await refresh();
      return render();
    }
    case "mm-export": return exportDialog(false);
    case "sm-export": return exportDialog(true);
    case "sm-delete": return deleteDialog();
    case "mm-pause-all": {
      const all = (v.data?.services ?? []).every((x) => x.paused);
      v.menu = null;
      await call({ op: "pauseAll", paused: !all });
      await refresh();
      return render();
    }
    default:
  }
}

function onChange(e) {
  const id = e.target.id;
  if (!v.form) return;
  if (id === "fm-kind") {
    readForm();
    const k = kindOf(v.form.kind);
    if (k[2]) v.form.port = k[2];
    v.form.errors = null; v.form.result = null;
    return render();
  }
  if (id === "fm-pick" && e.target.value) { readForm(); v.form.address = e.target.value; return render(); }
}

/** Open from a device's Monitor button in Inventory or Topology: #/m/services?add=1&ip=…&name=… */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  if (q.get("add") && q.get("ip") && monitor()) {
    const name = q.get("name") ?? "";
    const from = q.get("from") === "topology" ? "Network Topology" : "Device Inventory";
    v.form = blankForm({ address: q.get("ip"), name: name && name !== q.get("ip") ? `${name} web page` : "", from: `${name || q.get("ip")} in ${from}` });
    history.replaceState(null, "", "#/m/services");
  }
}

let lastWidth = innerWidth;
function onResize() { if (innerWidth === lastWidth) return; lastWidth = innerWidth; if (!v.form) render(); }
let ticker = null;

export function mountServices(main) {
  lastWidth = innerWidth;
  v.root = main;
  v.menu = null;
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = null;
  addEventListener("resize", onResize);
  onAppChange();
  readLink();
  render();
  refresh();
  // The phone checks on its own; the page re-reads its state now and then to show new checks.
  ticker = setInterval(() => { if (!v.form && !document.querySelector("#sv-dialog") && !v.menu) refresh(); }, 30000);
}

export function unmountServices() {
  if (!v.root) return;
  v.root.classList.remove("wide");
  removeEventListener("resize", onResize);
  clearInterval(ticker);
  document.querySelector("#sv-dialog")?.remove();
  v.root = null;
  v.form = null;
}

// For the tests: the screen's state.
export const servicesState = v;
export const servicesRender = () => render();
export const servicesPage = page;
