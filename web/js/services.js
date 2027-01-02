// Module 6, Service Monitoring: the screen (v0.9.0 MOCK-UP stage).
// Watches only the services the user adds: web (HTTP, HTTPS), a TCP port, SSH
// (reads the greeting, never logs in) and DNS (asks a server on the network
// for a name). Local network addresses only.
// At this stage the screen shows what is kept under netadmin.v1.services and
// makes no connection. In the build the WASM core plans each check, reads the
// answers and works out status, uptime, outages and reports; the host (the
// APK's monitoring service, the phone server or the computer agent) runs the
// checks on their schedule.
import { app, esc } from "./app.js";
import { svgIcon } from "./icons.js";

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

const v = { root: null, filter: "all", sort: "status", menu: null, selected: null, tab: "overview", form: null, message: null, source: null };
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

// ---------------------------------------------------------------- data

function data() {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? { services: [], checks: {}, monitor: { running: false } }; }
  catch { return { services: [], checks: {}, monitor: { running: false } }; }
}
function save(d) { try { localStorage.setItem(KEY, JSON.stringify(d)); return true; } catch { return false; } }

/** Status, last answer, uptime and outages of one service, from its kept checks. (Moves to the WASM core in the build.) */
function stats(s, checks, now = Date.now()) {
  const l = (checks ?? []).slice().sort((a, b) => a.at - b.at);
  const last = l[l.length - 1] ?? null;
  let fails = 0;
  for (let i = l.length - 1; i >= 0 && !l[i].ok; i--) fails++;
  const status = s.paused ? "paused" : !last ? "waiting" : fails >= s.downAfter ? "down" : "up";
  const up = (ms) => { const w = l.filter((c) => c.at >= now - ms); return w.length ? Math.round((1000 * w.filter((c) => c.ok).length) / w.length) / 10 : null; };
  const outages = [];
  let run = 0; let start = null;
  for (const c of l) {
    if (!c.ok) { run++; if (run === s.downAfter) start = l[l.indexOf(c) - s.downAfter + 1].at; }
    else { if (start != null) outages.push({ start, end: c.at, reason: l.find((x) => x.at === start)?.detail ?? "" }); run = 0; start = null; }
  }
  if (start != null) outages.push({ start, end: null, reason: l.find((x) => x.at === start)?.detail ?? "" });
  let since = null;
  if (status === "down") since = outages[outages.length - 1]?.start;
  else if (status === "up") since = outages.length ? outages[outages.length - 1].end : l[0]?.at;
  const times = l.filter((c) => c.ok && c.at >= now - 864e5).map((c) => c.ms);
  return { status, last, fails, since, outages: outages.reverse(), up24: up(864e5), up7: up(6048e5), up30: up(2592e6),
    avg: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null, min: times.length ? Math.min(...times) : null, max: times.length ? Math.max(...times) : null, recent: l.slice(-8).reverse(), day: l.filter((c) => c.at >= now - 864e5) };
}

export function servicesCounts() {
  const d = data();
  if (!d.services.length) return null;
  const c = { up: 0, down: 0, paused: 0, all: d.services.length };
  for (const s of d.services) { const st = stats(s, d.checks[s.id]).status; if (c[st] != null) c[st]++; }
  return c;
}

function isLocal(a) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a.trim());
  if (!m || m.slice(1).some((x) => Number(x) > 255)) return null;
  const [p, q] = [Number(m[1]), Number(m[2])];
  return p === 10 || (p === 172 && q >= 16 && q <= 31) || (p === 192 && q === 168) || (p === 169 && q === 254) || p === 127;
}
function target(s) {
  if (s.kind === "http" || s.kind === "https") return `${s.kind}://${s.address}${(s.kind === "http" && s.port === 80) || (s.kind === "https" && s.port === 443) ? "" : `:${s.port}`}${s.path || "/"}`;
  if (s.kind === "dns") return `${s.dnsName} (${s.dnsType}) at ${s.address}`;
  return `${s.address}:${s.port}`;
}

// ---------------------------------------------------------------- pieces

function where() {
  const h = app.host;
  return h?.monitor?.where?.() ?? (h?.kind === "android" ? { via: "phone" } : { via: "none" });
}

function sourceCard(d) {
  const w = where();
  const running = !!d.monitor?.running;
  if (w.via === "phone" && app.host?.kind === "android") {
    return `<section class="card" id="sv-source"><div class="card-head"><h2>Monitoring on this phone</h2><span class="badge ${running ? "good" : "plan"}" id="sv-running">${running ? "Running" : "Stopped"}</span></div>
      <p class="small">${running ? `Checks keep running with the app closed. Android shows a notification while they run.${d.monitor.since ? ` Started ${esc(when(d.monitor.since))}.` : ""}` : "No checks run until you start monitoring."}</p>
      <div class="buttons"><button class="btn${running ? " danger" : " primary"}" type="button" id="sv-toggle">${ic(running ? "stop" : "play")}${running ? "Stop monitoring" : "Start monitoring"}</button></div></section>`;
  }
  const opts = (w.options ?? []).map((o) => `<option value="${esc(o.id)}"${o.id === (v.source ?? w.via) ? " selected" : ""}>${esc(o.label)}</option>`).join("");
  const note = (v.source ?? w.via) === "agent"
    ? '<p class="notice mt-8" id="sv-agent-note">Checks run only while this page is open. For checks around the clock, use the phone server: the phone keeps checking with the app closed.</p>'
    : (v.source ?? w.via) === "phone" ? `<p class="small mt-8" id="sv-phone-note">These are the phone's services. The phone keeps checking with the app closed; what you add or change here is kept on the phone.${running ? "" : " Monitoring is stopped on the phone."}</p>` : "";
  return `<section class="card" id="sv-source"><div class="card-head"><h2>Where checks run</h2><span class="badge ${running ? "good" : "plan"}" id="sv-running">${running ? "Running" : "Stopped"}</span></div>
    ${opts ? `<div class="field"><label for="sv-where">Source</label><select id="sv-where">${opts}</select></div>` : '<p class="note">A browser on its own cannot check services. Start the phone server or the computer agent.</p>'}${note}</section>`;
}

function controls(list) {
  const c = { up: 0, down: 0, paused: 0 };
  for (const x of list) if (c[x.st.status] != null) c[x.st.status]++;
  const f = v.filter !== "all";
  return `<div class="topo-controls" id="sv-controls">
    <div class="sumgrid three" id="sv-counts"><div class="sum new"><b>${c.up}</b><span>Up</span></div><div class="sum gone"><b>${c.down}</b><span>Down</span></div><div class="sum"><b>${c.paused}</b><span>Paused</span></div></div>
    <button class="btn primary block" type="button" id="sv-add">${ic("add")}Add service</button>
    <div class="tgrid">
      <button class="btn${v.menu === "filter" || f ? " primary" : ""}" type="button" id="sv-filter" aria-haspopup="menu" aria-expanded="${v.menu === "filter"}">${ic("filter")}<span class="lbl">${f ? FILTERS.find((x) => x[0] === v.filter)[1] : "Filter"}<span class="caret"></span></span></button>
      <button class="btn${v.menu === "sort" ? " primary" : ""}" type="button" id="sv-sort" aria-haspopup="menu" aria-expanded="${v.menu === "sort"}">${ic("sort")}<span class="lbl">Sort<span class="caret"></span></span></button>
      <button class="btn${v.menu === "more" ? " primary" : ""}" type="button" id="sv-more" aria-haspopup="menu" aria-expanded="${v.menu === "more"}">${ic("more")}<span class="lbl">More<span class="caret"></span></span></button>
    </div>
    <p id="sv-message" class="note${v.message?.tone ? ` ${v.message.tone}` : ""}" role="status">${esc(v.message?.text ?? "")}</p></div>`;
}

function rowHtml(x) {
  const [tone, word] = STATUS[x.st.status];
  const last = x.st.last ? (x.st.last.ok ? `${x.st.last.ms} ms` : "no answer") : "";
  const up = x.st.up24 != null ? ` · 24 h uptime ${x.st.up24}%` : "";
  return `<button type="button" class="lrow sv-row${x.st.status === "down" ? " down" : ""}${x.s.paused ? " off" : ""}" data-id="${esc(x.s.id)}" id="sv-${esc(x.s.id)}">${ic(x.s.kind)}<strong>${esc(x.s.name)}</strong><span class="badge ${tone}">${word}</span>
    <small>${esc(kindOf(x.s.kind)[1])} · <span class="mono">${esc(x.s.kind === "dns" ? x.s.address : `${x.s.address}:${x.s.port}`)}</span>${x.st.last ? ` · ${esc(clock(x.st.last.at))}, ${esc(last)}` : ""}${up}</small></button>`;
}

function listed(d) {
  let l = d.services.map((s) => ({ s, st: stats(s, d.checks[s.id]) }));
  if (v.filter !== "all") l = l.filter((x) => x.st.status === v.filter);
  const rank = { down: 0, up: 1, waiting: 2, paused: 3 };
  const by = {
    status: (a, b) => rank[a.st.status] - rank[b.st.status] || a.s.name.localeCompare(b.s.name),
    name: (a, b) => a.s.name.localeCompare(b.s.name),
    time: (a, b) => (b.st.avg ?? -1) - (a.st.avg ?? -1),
    uptime: (a, b) => (a.st.up24 ?? 101) - (b.st.up24 ?? 101),
  };
  return l.sort(by[v.sort]);
}

function listCard(d, l) {
  if (!d.services.length) {
    return `<section class="card" id="sv-empty"><h2>No services yet</h2><p>Add the services you want watched: a web page on your router or NAS, a TCP port, an SSH server or a DNS server on your network.</p>
      <p class="note">Only the services you add are checked. Nothing is scanned.</p></section>`;
  }
  return `<section class="card" id="sv-list"><div class="card-head"><h2>Services</h2><span class="badge info">${plural(l.length, "service")}${v.filter !== "all" ? ` of ${d.services.length}` : ""}</span></div>
    <div class="inv-rows">${l.length ? l.map(rowHtml).join("") : '<p class="note">None match this filter.</p>'}</div></section>`;
}

function graph(st, s) {
  const day = st.day;
  if (!day.length) return '<p class="note">No checks in the last 24 hours.</p>';
  const W = 600; const H = 96; const now = Date.now();
  const max = Math.max(50, ...day.filter((c) => c.ok).map((c) => c.ms));
  const x = (t) => ((t - (now - 864e5)) / 864e5) * W;
  const pts = day.filter((c) => c.ok).map((c) => `${x(c.at).toFixed(1)},${(H - 6 - (c.ms / max) * (H - 16)).toFixed(1)}`).join(" ");
  const bad = day.filter((c) => !c.ok).map((c) => `<rect class="lost" x="${x(c.at).toFixed(1)}" y="0" width="3" height="${H}"/>`).join("");
  return `<figure class="sv-graph" id="sv-graph"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Response time over the last 24 hours">${bad}<polyline points="${pts}"/></svg>
    <figcaption class="small"><span>24 h ago</span><span>Highest ${max} ms</span><span>Now</span></figcaption>
    <p class="small sv-legend"><span class="sw line"></span> Response time <span class="sw miss"></span> No answer</p></figure>`;
}

function detailHead(s, st) {
  const [tone, word] = STATUS[st.status];
  const since = st.since ? ` since ${esc(clock(st.since))} (${esc(span(Date.now() - st.since))})` : "";
  return `<div class="card-head"><h2 id="details-title">${ic(s.kind)} ${esc(s.name)}</h2><span class="buttons">
      <button class="icon-btn" type="button" id="sv-svc-more" aria-haspopup="menu" aria-expanded="${v.menu === "svc"}" aria-label="More for this service">${ic("more")}</button>
      <button class="icon-btn" type="button" id="details-close" aria-label="Back to all services">${svgIcon("close")}</button></span></div>
    <p><span class="badge ${tone}" id="sv-state">${word}</span><strong>${since}</strong></p>
    <p class="mono small sv-target">${esc(target(s))}</p>
    <dl class="kv small"><dt>Last check</dt><dd>${st.last ? `${esc(when(st.last.at))}, ${st.last.ok ? `${st.last.ms} ms` : "no answer"}${st.last.detail ? `<small>${esc(st.last.detail)}</small>` : ""}` : "Not checked yet"}</dd>
      <dt>Checks</dt><dd>Every ${s.intervalMin} min, down after ${plural(s.downAfter, "failed check")} in a row</dd></dl>
    <div class="buttons"><button class="btn primary" type="button" id="sv-check-now">${ic("refresh")}Check now</button><button class="btn" type="button" id="sv-pause">${ic(s.paused ? "play" : "pause")}${s.paused ? "Resume" : "Pause"}</button></div>
    <div class="rm-tabs" role="tablist">${[["overview", "Overview", "chart"], ["outages", "Outages", "list"], ["settings", "Settings", "gear"]].map(([k, label, icon]) =>
      `<button type="button" role="tab" id="tab-${k}" aria-selected="${v.tab === k}">${ic(icon)}<span>${label}</span></button>`).join("")}</div>`;
}

function overviewHtml(s, st) {
  const pct = (p) => (p == null ? '<span class="muted">No checks</span>' : `<b class="${p >= 99 ? "good" : p >= 95 ? "warn" : "bad"}">${p}%</b>`);
  return `<h3>Uptime</h3><div class="sumgrid three sv-uptime" id="sv-uptime"><div class="sum"><b>${pct(st.up24)}</b><span>24 hours</span></div><div class="sum"><b>${pct(st.up7)}</b><span>7 days</span></div><div class="sum"><b>${pct(st.up30)}</b><span>30 days</span></div></div>
    <h3>Response time, last 24 hours</h3>${graph(st, s)}
    ${st.avg != null ? `<p class="small" id="sv-times">Average <strong>${st.avg} ms</strong>, fastest ${st.min} ms, slowest ${st.max} ms.</p>` : ""}
    <h3>Recent checks</h3><ul class="inv-history small" id="sv-recent">${st.recent.map((c) => `<li><span class="muted">${esc(clock(c.at))}</span> ${c.ok ? `<span class="badge good tag">Answered</span> ${c.ms} ms${c.detail ? `, ${esc(c.detail)}` : ""}` : `<span class="badge bad tag">No answer</span> ${esc(c.detail && c.detail !== "No answer" ? c.detail : "")}`}</li>`).join("")}</ul>`;
}

function outagesHtml(s, st) {
  if (!st.outages.length) return `<p class="note" id="sv-no-outages">No outages in the kept history (30 days).</p>`;
  return `<p class="small">${plural(st.outages.length, "outage")} in the last 30 days. An outage starts at the first of ${plural(s.downAfter, "failed check")} in a row and ends at the next answer.</p>
    <div class="chg-list" id="sv-outages">${st.outages.map((o) => `<div class="chg-item ${o.end ? "chg" : "gone"}"><strong>${o.end ? esc(span(o.end - o.start)) : "Still down"}</strong>
      <span class="small">${esc(when(o.start))} to ${o.end ? esc(when(o.end)) : "now"}</span>${o.reason ? `<span class="small muted">${esc(o.reason)}</span>` : ""}</div>`).join("")}</div>`;
}

function settingsHtml(s) {
  return `<dl class="kv small" id="sv-settings"><dt>Kind</dt><dd>${esc(kindOf(s.kind)[1])}</dd><dt>Address</dt><dd class="mono">${esc(s.address)}</dd>
    ${s.kind === "dns" ? `<dt>Name</dt><dd class="mono">${esc(s.dnsName)}</dd><dt>Record</dt><dd>${esc(s.dnsType)}</dd>` : `<dt>Port</dt><dd class="mono">${s.port}</dd>`}
    ${s.kind === "http" || s.kind === "https" ? `<dt>Path</dt><dd class="mono">${esc(s.path || "/")}</dd>` : ""}
    <dt>Interval</dt><dd>Every ${s.intervalMin} min</dd><dt>Timeout</dt><dd>${s.timeoutS} s</dd><dt>Down after</dt><dd>${plural(s.downAfter, "failed check")} in a row</dd>
    <dt>Notify</dt><dd>${esc(NOTIFY.find((n) => n[0] === s.notify)[1])}</dd><dt>Added</dt><dd>${esc(when(s.createdAt))}</dd></dl>
    <div class="buttons mt-12"><button class="btn" type="button" id="sv-edit">${ic("edit")}Edit</button></div>`;
}

function detailHtml(d) {
  const s = d.services.find((x) => x.id === v.selected);
  if (!s) return "";
  const st = stats(s, d.checks[s.id]);
  const body = { overview: overviewHtml, outages: outagesHtml, settings: settingsHtml }[v.tab](s, st);
  return `${detailHead(s, st)}<div id="sv-tab-body">${body}</div>`;
}

function formHtml() {
  const f = v.form;
  const k = kindOf(f.kind);
  const err = (n) => (f.errors?.[n] ? `<small class="err" id="err-${n}">${esc(f.errors[n])}</small>` : "");
  const sel = (id, label, list, cur, fmt) => `<div class="field mt-12"><label for="${id}">${label}</label><select id="${id}">${list.map((x) => { const [val, text] = Array.isArray(x) ? x : [x, fmt(x)]; return `<option value="${esc(val)}"${String(val) === String(cur) ? " selected" : ""}>${esc(text)}</option>`; }).join("")}</select></div>`;
  const web = f.kind === "http" || f.kind === "https";
  const picks = f.picks?.length ? `<div class="field mt-12"><label for="fm-pick">Device from your inventory</label><select id="fm-pick"><option value="">Type the address below</option>${f.picks.map((p) => `<option value="${esc(p.ip)}"${p.ip === f.address ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></div>` : "";
  return `<section class="card" id="sv-form"><div class="card-head"><h2>${f.isNew ? "Add service" : `Edit ${esc(f.name)}`}</h2><button class="icon-btn" type="button" id="fm-close" aria-label="Close without saving">${svgIcon("close")}</button></div>
    ${f.from ? `<p class="note" id="fm-from">From ${esc(f.from)}.</p>` : ""}
    ${sel("fm-kind", "Kind", KINDS.map((x) => [x[0], x[1]]), f.kind)}<p class="small muted">${esc(k[3])}.</p>
    <div class="field mt-12"><label for="fm-name">Name</label><input id="fm-name" class="text" maxlength="60" value="${esc(f.name)}" placeholder="For example: NAS web page"${f.errors?.name ? ' aria-invalid="true"' : ""}>${err("name")}</div>
    ${picks}
    <div class="row mt-12"><div class="field"><label for="fm-address">${f.kind === "dns" ? "DNS server address" : "Address on your network"}</label><input id="fm-address" inputmode="decimal" autocomplete="off" value="${esc(f.address)}" placeholder="192.168.1.31"${f.errors?.address ? ' aria-invalid="true"' : ""}></div>
      ${f.kind === "dns" ? "" : `<div class="field rm-port"><label for="fm-port">Port</label><input id="fm-port" inputmode="numeric" value="${esc(f.port)}"${f.errors?.port ? ' aria-invalid="true"' : ""}></div>`}</div>${err("address")}${err("port")}
    ${web ? `<div class="field mt-12"><label for="fm-path">Path</label><input id="fm-path" autocomplete="off" value="${esc(f.path)}" placeholder="/"></div>` : ""}
    ${f.kind === "dns" ? `<div class="field mt-12"><label for="fm-dnsname">Name to look up</label><input id="fm-dnsname" autocomplete="off" autocapitalize="off" value="${esc(f.dnsName)}" placeholder="nas.home.arpa"></div>
      ${sel("fm-dnstype", "Record type", [["A", "A (IPv4 address)"], ["AAAA", "AAAA (IPv6 address)"]], f.dnsType)}` : ""}
    ${sel("fm-interval", "Check every", INTERVALS, f.intervalMin, (n) => `${n} min`)}
    ${sel("fm-timeout", "Timeout", TIMEOUTS, f.timeoutS, (n) => `${n} s`)}
    ${sel("fm-downafter", "Down after", DOWN_AFTER, f.downAfter, (n) => `${plural(n, "failed check")} in a row`)}
    ${sel("fm-notify", "Notify", NOTIFY, f.notify)}
    <p id="fm-result" class="note${f.result?.tone ? ` ${f.result.tone}` : ""}" role="status">${esc(f.result?.text ?? "")}</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="fm-save">Save</button><button class="btn" type="button" id="fm-test">Test now</button><button class="btn" type="button" id="fm-cancel">Cancel</button></div></section>`;
}

function menuHtml(d) {
  if (v.menu === "filter") {
    return `<div class="pop" id="filter-menu" role="menu">${FILTERS.map(([k, label]) => {
      const n = k === "all" ? d.services.length : d.services.filter((s) => stats(s, d.checks[s.id]).status === k).length;
      return `<button type="button" role="menuitemradio" aria-checked="${v.filter === k}" data-filter="${k}">${v.filter === k ? ic("check") : ic("filter")}<strong>${label}</strong><small>${plural(n, "service")}</small></button>`; }).join("")}</div>`;
  }
  if (v.menu === "sort") {
    return `<div class="pop" id="sort-menu" role="menu">${SORTS.map(([k, label, how]) => `<button type="button" role="menuitemradio" aria-checked="${v.sort === k}" data-sort="${k}">${v.sort === k ? ic("check") : ic("sort")}<strong>${label}</strong><small>${how}</small></button>`).join("")}</div>`;
  }
  if (v.menu === "more") {
    const any = d.services.length > 0;
    const allPaused = any && d.services.every((s) => s.paused);
    return `<div class="pop" id="more-menu" role="menu">
      <button type="button" role="menuitem" id="mm-check-all"${any ? "" : " disabled"}>${ic("refresh")}<strong>Check all now</strong><small>${plural(d.services.filter((s) => !s.paused).length, "service")}, once</small></button>
      <button type="button" role="menuitem" id="mm-pause-all"${any ? "" : " disabled"}>${ic(allPaused ? "play" : "pause")}<strong>${allPaused ? "Resume all" : "Pause all"}</strong><small>${allPaused ? "Start checking every service again" : "Stop checking every service, keep the history"}</small></button>
      <hr><button type="button" role="menuitem" id="mm-export"${any ? "" : " disabled"}>${ic("file")}<strong>Export report…</strong><small>HTML, JSON or CSV, for 24 hours, 7 days or 30 days</small></button></div>`;
  }
  if (v.menu === "svc") {
    return `<div class="pop" id="svc-menu" role="menu">
      <button type="button" role="menuitem" id="sm-export">${ic("file")}<strong>Export this service…</strong><small>Its report as HTML, JSON or CSV</small></button>
      <a class="pop-link" role="menuitem" id="sm-inventory" href="#/m/inventory?ip=${encodeURIComponent(d.services.find((s) => s.id === v.selected)?.address ?? "")}">${ic("inventory")}<strong>Open in Inventory</strong><small>The device this service runs on</small></a>
      <a class="pop-link" role="menuitem" id="sm-diagnose" href="#/m/diagnostics?ip=${encodeURIComponent(d.services.find((s) => s.id === v.selected)?.address ?? "")}">${ic("pulse")}<strong>Diagnose</strong><small>Ping, ports and DNS for this device</small></a>
      <hr><button type="button" role="menuitem" id="sm-delete" class="danger">${ic("trash")}<strong>Delete…</strong><small>Stops its checks and removes its history</small></button></div>`;
  }
  return "";
}

// --------------------------------------------------------------- render

function render() {
  if (!v.root) return;
  const d = data();
  if (v.form) { v.root.innerHTML = formHtml(); v.root.classList.remove("wide"); return; }
  const l = listed(d);
  const wide = innerWidth >= WIDE;
  const det = v.selected ? detailHtml(d) : "";
  if (v.selected && !det) v.selected = null;
  const main = `${sourceCard(d)}${controls(d.services.map((s) => ({ s, st: stats(s, d.checks[s.id]) })))}<div id="sv-body">${listCard(d, l)}</div>`;
  if (det && wide) v.root.innerHTML = `<div class="tab3 sv-wide"><div class="tab3-main">${main}</div><aside class="side card sv-detail" id="details" aria-labelledby="details-title">${det}</aside></div>`;
  else if (det) v.root.innerHTML = `<button class="link-btn sv-back" type="button" id="sv-back">${ic("back")}All services</button><section class="card sv-detail" id="details" aria-labelledby="details-title">${det}</section>`;
  else v.root.innerHTML = main;
  v.root.classList.toggle("wide", wide && !!det);
  if (v.menu) { v.root.insertAdjacentHTML("beforeend", menuHtml(d)); placeMenu(); }
  v.root.querySelector(`[data-id="${CSS.escape(v.selected ?? "")}"]`)?.classList.add("sel");
}

function placeMenu() {
  const btn = $({ filter: "sv-filter", sort: "sv-sort", more: "sv-more", svc: "sv-svc-more" }[v.menu]);
  const m = v.root.querySelector(".pop");
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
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

export function exportDialog(one) {
  v.menu = null; render();
  const d = data();
  const s = one ? d.services.find((x) => x.id === v.selected) : null;
  return dialog(`<form method="dialog" class="dlg"><h2>${s ? `Export ${esc(s.name)}` : "Export report"}</h2>
    <p class="mt-8">${s ? "Status, uptime, response times and outages of this service." : `Status, uptime, response times and outages of ${plural(d.services.length, "service")}.`}</p>
    <div class="field mt-12"><label for="ex-range">Period</label><select id="ex-range">${RANGES.map(([k, label]) => `<option value="${k}"${k === "7d" ? " selected" : ""}>${label}</option>`).join("")}</select></div>
    <div class="field mt-12"><label for="ex-format">Format</label><select id="ex-format"><option value="html">HTML, a report that opens anywhere</option><option value="csv">CSV, every check, for a spreadsheet</option><option value="json">JSON, every check and setting</option></select></div>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="ex-ok">Save</button><button class="btn" type="button" id="ex-cancel">Cancel</button></div></form>`, (dl) => {
    dl.querySelector("#ex-cancel").onclick = () => dl.close();
    dl.querySelector("#ex-ok").onclick = () => dl.close();
  });
}

export function deleteDialog() {
  v.menu = null; render();
  const d = data();
  const s = d.services.find((x) => x.id === v.selected);
  if (!s) return null;
  const n = (d.checks[s.id] ?? []).length;
  return dialog(`<form method="dialog" class="dlg"><h2>Delete ${esc(s.name)}?</h2>
    <p class="mt-8">Stops checking <span class="mono">${esc(target(s))}</span> and removes its history (${plural(n, "check")}). Reports you exported are not touched. This cannot be undone.</p>
    <p class="note mt-8">To stop checks for a while and keep the history, use Pause instead.</p>
    <div class="buttons mt-12"><button class="btn danger" type="button" id="dl-ok">Delete</button><button class="btn" type="button" id="dl-cancel">Cancel</button></div></form>`, (dl) => {
    dl.querySelector("#dl-cancel").onclick = () => dl.close();
    dl.querySelector("#dl-ok").onclick = () => {
      d.services = d.services.filter((x) => x.id !== s.id); delete d.checks[s.id]; save(d);
      v.selected = null; v.message = { text: `${s.name} deleted.`, tone: "good" }; dl.close(); render();
    };
  });
}

function blankForm(extra = {}) {
  return { isNew: true, kind: "http", name: "", address: "", port: 80, path: "/", dnsName: "", dnsType: "A", intervalMin: 5, timeoutS: 5, downAfter: 2, notify: "both", picks: inventoryPicks(), ...extra };
}
function inventoryPicks() {
  try {
    const inv = JSON.parse(localStorage.getItem("netadmin.v1.inventory") ?? "null");
    return (inv?.devices ?? []).filter((x) => x.ip).slice(0, 30).map((x) => ({ ip: x.ip, label: `${x.label || x.name || x.ip}${x.label || x.name ? `, ${x.ip}` : ""}` }));
  } catch { return []; }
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
export function checkForm() {
  readForm();
  const f = v.form;
  const e = {};
  if (!f.name.trim()) e.name = "Give it a name.";
  const loc = isLocal(f.address);
  if (loc === null) e.address = "Type an IPv4 address, like 192.168.1.31.";
  else if (!loc) e.address = "This is a public address. Service Monitoring checks only addresses on your local network (10.x, 172.16 to 31.x, 192.168.x).";
  if (f.kind !== "dns" && !(Number(f.port) >= 1 && Number(f.port) <= 65535)) e.port = "A port from 1 to 65535.";
  f.errors = e;
  return !Object.keys(e).length;
}

// ---------------------------------------------------------------- mount

function onClick(e) {
  const b = e.target.closest("button, a.btn, a.pop-link, [data-id]");
  const menuBtn = ["sv-filter", "sv-sort", "sv-more", "sv-svc-more"].includes(b?.id);
  if (v.menu && !e.target.closest(".pop") && !menuBtn) { v.menu = null; render(); if (!b) return; }
  if (!b || b.disabled) return;
  if (b.dataset.id) { v.selected = b.dataset.id; v.tab = "overview"; v.menu = null; return render(); }
  if (b.dataset.sort) { v.sort = b.dataset.sort; v.menu = null; return render(); }
  if (b.dataset.filter) { v.filter = b.dataset.filter; v.menu = null; return render(); }
  if (b.id?.startsWith("tab-")) { v.tab = b.id.slice(4); return render(); }
  const toggle = (m) => { v.menu = v.menu === m ? null : m; render(); };
  const d = data();
  switch (b.id) {
    case "sv-filter": return toggle("filter");
    case "sv-sort": return toggle("sort");
    case "sv-more": return toggle("more");
    case "sv-svc-more": return toggle("svc");
    case "sv-add": v.form = blankForm(); return render();
    case "sv-back": case "details-close": v.selected = null; return render();
    case "fm-close": case "fm-cancel": v.form = null; return render();
    case "fm-save": if (!checkForm()) return render(); v.form = null; v.message = { text: "Saved. The first check runs now.", tone: "good" }; return render();
    case "fm-test": if (!checkForm()) return render(); v.form.result = { text: "Checking…" }; return render();
    case "sv-toggle": d.monitor = { ...d.monitor, running: !d.monitor?.running, since: Date.now() }; save(d); return render();
    case "sv-pause": { const s = d.services.find((x) => x.id === v.selected); if (s) { s.paused = !s.paused; save(d); } return render(); }
    case "sv-edit": { const s = d.services.find((x) => x.id === v.selected); if (s) v.form = { ...s, isNew: false, picks: [] }; return render(); }
    case "mm-export": return exportDialog(false);
    case "sm-export": return exportDialog(true);
    case "sm-delete": return deleteDialog();
    case "mm-pause-all": { const all = d.services.every((s) => s.paused); for (const s of d.services) s.paused = !all; save(d); v.menu = null; return render(); }
    case "mm-check-all": v.menu = null; v.message = { text: "Checking every service once…" }; return render();
    default:
  }
}

function onChange(e) {
  const id = e.target.id;
  if (id === "sv-where") { v.source = e.target.value; return render(); }
  if (!v.form) return;
  if (id === "fm-kind") {
    readForm();
    const k = kindOf(v.form.kind);
    if (k[2]) v.form.port = k[2];
    return render();
  }
  if (id === "fm-pick" && e.target.value) { readForm(); v.form.address = e.target.value; return render(); }
}

/** Open from a device's Monitor button in Inventory or Topology: #/m/services?add=1&ip=…&name=… */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  if (q.get("add") && q.get("ip")) {
    const name = q.get("name") ?? "";
    v.form = blankForm({ address: q.get("ip"), name: name && name !== q.get("ip") ? `${name} web page` : "", from: `${name || q.get("ip")} in ${q.get("from") === "topology" ? "Network Topology" : "Device Inventory"}` });
  }
}

let lastWidth = innerWidth;
function onResize() { if (innerWidth === lastWidth) return; lastWidth = innerWidth; render(); }

export function mountServices(main) {
  lastWidth = innerWidth;
  v.root = main;
  v.menu = null;
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = null;
  addEventListener("resize", onResize);
  readLink();
  render();
}

export function unmountServices() {
  if (!v.root) return;
  v.root.classList.remove("wide");
  removeEventListener("resize", onResize);
  document.querySelector("#sv-dialog")?.remove();
  v.root = null;
  v.form = null;
}

// For the mock-up pictures and the tests: the screen's state.
export const servicesState = v;
export const servicesRender = () => render();
