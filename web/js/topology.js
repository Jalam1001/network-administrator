// Module 2, Network Topology: the screen. The WASM core builds the map from
// Network Discovery results (topo.* operations): groups per network and
// subnet, this device, the gateway and every device, with each relationship
// marked verified or inferred. This file shows it, keeps snapshots, compares
// two scans and saves exports. Nothing here invents a device or a link.
import { app, esc } from "./app.js";
import { svgIcon } from "./icons.js";
import { store } from "./store.js";
import { APP_VERSION } from "./version.js";
import { refreshSaved, scanRunning, isAuthorized, setAuthorized } from "./discovery.js";

const I = {
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  save: "M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7",
  open: "M3 6h7l2 2h9v12H3zM3 10h18",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  share: "M12 15V3M7 8l5-5 5 5M5 12v9h14v-9",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  compare: "M4 7h13M13 3l4 4-4 4M20 17H7M11 13l-4 4 4 4",
  map: "M9 4l-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
  list: "M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01",
  minus: "M5 12h14", plus: "M12 5v14M5 12h14", fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  device: "M3 5h18v11H3zM9 20h6M12 16v4", close: "M6 6l12 12M18 6L6 18",
};
const ic = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k]}"/></svg>`;
const REACH = { reachable: ["good", "Reachable"], mdns_only: ["info", "mDNS only"], not_responding: ["warn", "Not responding"] };
const WIDE = 840;

// Kept for the life of the page.
const t = {
  root: null,
  source: "latest", // "latest", "snap:<id>" or "import"
  imported: null, // {name, createdAt, scans, file}
  view: "map", // "map", "list" or "compare"
  zoom: null, // null = fit to width, else scale
  tx: 0,
  ty: 0,
  selected: null,
  showInferred: false,
  menu: null, // "snap" | "exp"
  message: null, // {text, tone}
  before: null, // compare: source keys
  after: "latest",
  marks: false, // show comparison marks on the map
  busy: false,
  dragged: false,
};

const $ = (id) => t.root?.querySelector(`#${id}`);
const dark = () => {
  const th = document.documentElement.dataset.theme;
  return th ? th === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "unknown time");
const deviceCount = (scans) => scans.reduce((n, s) => n + (s.devices?.length ?? 0), 0);
const kinds = (scans) => [...new Set(scans.map((s) => s.network?.transport ?? "Network"))].join(" and ");

/** The latest saved Discovery result of each network. */
const RANK = { "Wi-Fi": 0, Ethernet: 1, Cellular: 2, VPN: 9 };
export function latestScans() {
  // The local networks first (Wi-Fi, Ethernet), a VPN last.
  const rank = (s) => RANK[s.network?.transport] ?? 5;
  return Object.values(store.all()).filter((s) => s && Array.isArray(s.devices))
    .sort((a, b) => rank(a) - rank(b) || (a.network?.label ?? "").localeCompare(b.network?.label ?? ""));
}
const newest = (scans) => Math.max(0, ...scans.map((s) => s.finishedAt ?? s.savedAt ?? 0));

/** {key, title, detail, scans, when} for every source the drop-downs offer. */
function sources() {
  const list = [];
  const l = latestScans();
  list.push({ key: "latest", group: "Latest scan", title: "Latest scan", scans: l, when: newest(l) });
  for (const s of store.snapshots()) list.push({ key: `snap:${s.id}`, group: "Saved snapshots (on this device)", title: s.name, scans: s.scans, when: s.createdAt, snap: s });
  if (t.imported) list.push({ key: "import", group: "Imported", title: `Imported: ${t.imported.file ?? t.imported.name}`, scans: t.imported.scans, when: t.imported.createdAt });
  return list;
}
const source = (key = t.source) => sources().find((s) => s.key === key) ?? sources()[0];
const optionText = (s) => `${s.title} · ${when(s.when)}`;

function selectHtml(id, value, label, filter = () => true) {
  const groups = new Map();
  for (const s of sources().filter(filter)) {
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group).push(`<option value="${esc(s.key)}"${s.key === value ? " selected" : ""}>${esc(optionText(s))}</option>`);
  }
  const opts = [...groups].map(([g, o]) => `<optgroup label="${esc(g)}">${o.join("")}</optgroup>`).join("");
  return `<div class="field"><label for="${id}">${label}</label><select id="${id}">${opts}</select></div>`;
}

const cols = () => {
  const w = t.root?.clientWidth ?? 400;
  return w < 600 ? 2 : Math.max(2, Math.min(4, Math.floor((w - (w >= WIDE ? 420 : 40)) / 216)));
};

// ---------------------------------------------------------------- pieces

function controls() {
  const src = source();
  const canRefresh = t.source === "latest" && app.host.canScan && !!app.core && !t.busy && !scanRunning();
  return `<div class="topo-controls" id="topo-controls">
    <div class="row">${selectHtml("topo-source", t.source, "Source")}
      <button class="btn sq" type="button" id="topo-refresh" aria-label="Refresh: re-check the listed devices and redraw"${canRefresh ? "" : " disabled"}>${ic("refresh")}</button></div>
    <div class="tgrid">
      <button class="btn${t.menu === "snap" ? " primary" : ""}" type="button" id="topo-snap" aria-haspopup="menu" aria-expanded="${t.menu === "snap"}">${ic("save")}<span class="lbl">Snapshot<span class="caret"></span></span></button>
      <button class="btn${t.view === "compare" ? " primary" : ""}" type="button" id="topo-compare">${ic("compare")}<span class="lbl">Compare</span></button>
      <button class="btn${t.menu === "exp" ? " primary" : ""}" type="button" id="topo-export" aria-haspopup="menu" aria-expanded="${t.menu === "exp"}"${src.scans.length ? "" : " disabled"}>${ic("share")}<span class="lbl">Export<span class="caret"></span></span></button>
    </div>
    ${t.view === "compare" ? "" : `<div class="row2"><div class="seg" role="group" aria-label="View">
        <button type="button" id="view-map" aria-pressed="${t.view === "map"}">${ic("map")}Map</button>
        <button type="button" id="view-list" aria-pressed="${t.view === "list"}">${ic("list")}List</button></div>
      ${t.view === "map" ? `<div class="zoom"><button type="button" id="zoom-out" aria-label="Zoom out">${ic("minus")}</button><button type="button" id="zoom-fit" aria-label="Fit to the screen">${ic("fit")}</button><button type="button" id="zoom-in" aria-label="Zoom in">${ic("plus")}</button></div>` : ""}</div>`}
    <p id="topo-message" class="note${t.message?.tone ? ` ${t.message.tone}` : ""}" role="status">${esc(t.message?.text ?? "")}</p>
  </div>`;
}

function legend() {
  return `<div class="legend-strip" id="topo-legend"><div class="legend"><span><span class="ln"></span>Verified</span><span><span class="ln inf"></span>Inferred</span></div>
    <p class="note">Lines are network relationships, not cables.</p>
    <label class="check" for="show-inferred"><input type="checkbox" id="show-inferred"${t.showInferred ? " checked" : ""}><span>Show inferred routes to the gateway</span></label></div>`;
}

function emptyNote() {
  return `<section class="card" id="topo-empty"><h2>No scan results yet</h2>
    <p>The map is drawn from Network Discovery results. Run a scan there first, or import a snapshot file.</p>
    <div class="buttons"><a class="btn primary" href="#/m/discovery">Open Network Discovery</a></div></section>`;
}

function marksFor(scans) {
  if (!t.marks || t.view !== "map" || !t.before) return [];
  const c = app.core.call("topo.compare", { before: source(t.before).scans, after: scans });
  return [...c.new.map((x) => ({ ip: x.ip, kind: "new" })), ...c.changed.map((x) => ({ ip: x.ip, kind: "changed" }))];
}

function mapHtml(scans) {
  const r = app.core.call("topo.view", { scans, cols: cols(), dark: dark(), selected: t.selected, showInferred: t.showInferred, marks: marksFor(scans), title: "Network topology" });
  t.model = r.model;
  const marks = t.marks && t.before ? `<p class="note" id="marks-note">Marked against ${esc(source(t.before).title)}: New and Changed devices. <button class="link-btn" type="button" id="marks-off">Hide the marks</button></p>` : "";
  const notes = (r.model.notes ?? []).map((n) => `<p class="note">${esc(n)}</p>`).join("");
  return `${marks}<div class="mapframe" id="map-frame"><div class="map-view" id="map-view"><div class="map-inner" id="map-inner">${r.svg}</div></div></div>${notes}`;
}

function listHtml(scans) {
  const m = app.core.call("topo.build", { scans, cols: 2 });
  t.model = m;
  return m.groups.map((g) => {
    const rows = m.nodes.filter((n) => n.group === g.id && n.role !== "segment").map((n) => {
      const e = m.edges.find((x) => x.drawnByDefault && (x.from === n.id || x.to === n.id)) ?? m.edges.find((x) => x.from === n.id || x.to === n.id);
      const [tone, word] = n.role === "self" ? ["info", "This device"] : n.role === "gateway" ? ["good", "Gateway"] : REACH[n.reachability] ?? ["plan", "Unknown"];
      const off = n.reachability === "not_responding";
      const how = e ? `${e.kind === "verified" ? "Verified" : "Inferred"}: ${e.evidence}` : "No relationship recorded";
      return `<button type="button" class="lrow${off ? " off" : ""}" data-node="${esc(n.id)}">${ic("device")}<strong>${esc(n.label)}</strong><span class="badge ${tone}">${word}</span>
        <small><span class="mono">${esc(n.ip ?? "")}</span> · ${esc(how)}</small></button>`;
    }).join("");
    return `<section class="card" id="list-${esc(g.id)}"><h2>${esc(g.label)}</h2><p class="note">${g.nodeCount} on the map${g.gateway ? ` · gateway ${esc(g.gateway)}` : ""}${g.scannedAt ? ` · scanned ${esc(when(g.scannedAt))}` : ""}</p>${rows || '<p class="note">No devices.</p>'}</section>`;
  }).join("");
}

function compareHtml() {
  const all = sources();
  if (all.length < 2) {
    return `<section class="card" id="compare-card"><h2>Compare</h2><p>To compare, save a snapshot first (Snapshot, then Save snapshot), scan again later, and compare the two. Or import a snapshot file.</p>
      <div class="buttons"><button class="btn" type="button" id="compare-close">${ic("map")}Back to the map</button></div></section>`;
  }
  if (!t.before || !all.some((s) => s.key === t.before) || t.before === t.after) t.before = all.find((s) => s.key !== t.after)?.key ?? null;
  const b = source(t.before);
  const a = source(t.after);
  const c = app.core.call("topo.compare", { before: b.scans, after: a.scans });
  const s = c.summary;
  const item = (x) => `<div class="chg-item ${x.kind === "changed" ? "chg" : x.kind}"><div class="card-head"><strong>${esc(x.title === x.ip ? "No name" : x.title)}</strong><span class="ip">${esc(x.ip)}</span></div><p class="small">${esc(x.text)}</p></div>`;
  const sect = (title, items) => (items.length ? `<h3>${title}</h3><div class="chg-list">${items.map(item).join("")}</div>` : "");
  const nc = c.notCompared.map((x) => `${x.label} is only in ${x.side === "after" ? "After" : "Before"}, so it is not compared.`).join(" ");
  const nets = c.networks.map((n) => n.label).join(", ");
  return `<section class="card" id="compare-card"><div class="card-head"><h2>Compare</h2><button class="link-btn" type="button" id="compare-close">Back to the map</button></div>
    ${selectHtml("compare-before", t.before, "Before", (x) => x.key !== t.after)}
    ${selectHtml("compare-after", t.after, "After", (x) => x.key !== t.before)}
    <div class="sumgrid" id="compare-summary"><div class="sum new"><b>${s.new}</b><span>New</span></div><div class="sum gone"><b>${s.gone}</b><span>Gone</span></div><div class="sum chg"><b>${s.changed}</b><span>Changed</span></div><div class="sum"><b>${s.same}</b><span>Same</span></div></div>
    <p class="note">${nets ? `Compared: ${esc(nets)}.` : "No network is in both."} ${esc(nc)}</p></section>
    <section class="card" id="compare-list">${sect("New", c.new)}${sect("Gone", c.gone)}${sect("Changed", c.changed)}
    ${!c.new.length && !c.gone.length && !c.changed.length ? '<p class="note">No differences.</p>' : ""}
    <p class="note">${esc(c.rules)}</p>
    <div class="buttons"><button class="btn" type="button" id="compare-map">${ic("map")}Show changes on the map</button><button class="btn" type="button" id="compare-export">${ic("share")}Export comparison</button></div></section>`;
}

function detailsHtml(id, scans) {
  const det = app.core.call("topo.details", { scans, cols: cols(), id });
  if (!det) return "";
  const rows = det.rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${r.value === "Unknown" ? '<span class="muted">Unknown</span>' : esc(r.value)}${r.source ? `<small>from ${esc(r.source)}</small>` : ""}</dd>`).join("");
  const rels = det.relationships.map((r) => `<div class="rel${r.kind === "inferred" ? " inf" : ""}"><div><span class="badge ${r.kind === "inferred" ? "warn" : "good"}">${r.kind === "inferred" ? "Inferred" : "Verified"}</span> <strong>${esc(r.label)}</strong></div>
    <p class="small">With ${esc(r.with)}</p><p class="note">${esc(r.evidence)}.</p></div>`).join("");
  const ip = det.rows.find((r) => r.label === "IP address")?.value;
  const net = /\|([^|]+)\/[^/]+$/.exec(id)?.[1];
  const inv = ip && ip !== "Unknown" && net ? `<div class="buttons"><a class="btn" id="open-inventory" href="#/m/inventory?net=${encodeURIComponent(net)}&ip=${encodeURIComponent(ip)}">${svgIcon("inventory")}Open in Inventory</a><a class="btn" id="open-diagnostics" href="#/m/diagnostics?net=${encodeURIComponent(net)}&ip=${encodeURIComponent(ip)}">${svgIcon("diagnostics")}Diagnose</a><a class="btn" id="open-remote" href="#/m/remote?ip=${encodeURIComponent(ip)}">${svgIcon("remote")}Connect (SSH)</a><a class="btn" id="open-monitor" href="#/m/services?add=1&from=topology&ip=${encodeURIComponent(ip)}">${svgIcon("services")}Monitor</a></div>` : "";
  return `<div class="card-head"><h2 id="details-title">${esc(det.title)}</h2><button class="icon-btn" type="button" id="details-close" aria-label="Close the details">${svgIcon("close")}</button></div>
    ${inv}<dl class="kv small">${rows}</dl><h3>Connections</h3>${rels || '<p class="note">None recorded.</p>'}`;
}

function menuHtml() {
  if (t.menu === "snap") {
    const has = store.snapshots().length > 0;
    return `<div class="pop" id="snap-menu" role="menu">
      <button type="button" role="menuitem" id="snap-save"${latestOrShownScans().length ? "" : " disabled"}>${ic("save")}<strong>Save snapshot…</strong><small>Keep what the map shows now</small></button>
      <button type="button" role="menuitem" id="snap-open"${has ? "" : " disabled"}>${ic("open")}<strong>Open a snapshot</strong><small>${has ? "Same as the Source drop-down" : "No snapshots saved yet"}</small></button>
      <button type="button" role="menuitem" id="snap-import">${ic("upload")}<strong>Import a file…</strong><small>A JSON snapshot from Export</small></button>
      <hr><button type="button" role="menuitem" id="snap-delete"${has ? "" : " disabled"}>${ic("trash")}<strong>Delete a snapshot…</strong><small>Asks before deleting</small></button></div>`;
  }
  if (t.menu === "exp") {
    return `<div class="pop" id="exp-menu" role="menu">
      <button type="button" role="menuitem" id="exp-svg">${ic("file")}<strong>Export as SVG</strong><small>Picture of the map</small></button>
      <button type="button" role="menuitem" id="exp-json">${ic("file")}<strong>Export as JSON</strong><small>Snapshot file, can be imported</small></button>
      <button type="button" role="menuitem" id="exp-html">${ic("file")}<strong>Export as HTML</strong><small>Map and device table, opens anywhere</small></button></div>`;
  }
  return "";
}

const latestOrShownScans = () => source().scans;

// --------------------------------------------------------------- render

function render() {
  if (!t.root) return;
  if (!app.core) { t.root.innerHTML = `<section class="card"><p class="note">${esc(app.coreError ?? "Loading the WASM core…")}</p></section>`; return; }
  const src = source();
  if (t.source !== src.key) t.source = src.key;
  let body;
  if (t.view === "compare") body = compareHtml();
  else if (!src.scans.length) body = emptyNote();
  else body = (t.view === "map" ? legend() + mapHtml(src.scans) : listHtml(src.scans));
  const wide = innerWidth >= WIDE;
  const det = t.selected && t.view !== "compare" ? detailsHtml(t.selected, src.scans) : "";
  if (t.selected && !det) t.selected = null;
  t.root.innerHTML = wide && det
    ? `<div class="tab3"><div class="tab3-main">${controls()}${body}</div><aside class="side card" id="details" aria-labelledby="details-title">${det}</aside></div>`
    : `${controls()}${body}${det ? `<div class="scrim light" id="sheet-scrim"></div><section class="sheet" id="details" aria-labelledby="details-title"><div class="grab"></div>${det}</section>` : ""}`;
  t.root.classList.toggle("wide", wide && !!det);
  t.root.insertAdjacentHTML("beforeend", `<input type="file" id="topo-file" accept=".json,application/json" hidden>`);
  if (t.menu) {
    t.root.insertAdjacentHTML("beforeend", menuHtml());
    placeMenu();
  }
  layoutMap();
}

function placeMenu() {
  const btn = $(t.menu === "snap" ? "topo-snap" : "topo-export");
  const m = t.root.querySelector(".pop");
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  if (t.menu === "snap") m.style.left = `${Math.max(8, r.left)}px`;
  else m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
}

// ------------------------------------------------------ zoom and panning

function mapSize() {
  const svg = $("map-inner")?.querySelector("svg");
  return svg ? { w: Number(svg.getAttribute("width")), h: Number(svg.getAttribute("height")) } : null;
}

function layoutMap() {
  const view = $("map-view");
  const inner = $("map-inner");
  const size = mapSize();
  if (!view || !inner || !size) return;
  const fw = view.clientWidth;
  const fit = fw / size.w;
  const s = t.zoom ?? fit;
  const cw = size.w * s;
  const ch = size.h * s;
  const vh = t.zoom == null ? ch : Math.min(ch, Math.round(innerHeight * 0.7));
  view.style.height = `${Math.round(vh)}px`;
  if (t.zoom == null) { t.tx = 0; t.ty = 0; }
  t.tx = cw <= fw ? (fw - cw) / 2 : Math.min(0, Math.max(fw - cw, t.tx));
  t.ty = ch <= vh ? 0 : Math.min(0, Math.max(vh - ch, t.ty));
  inner.style.transform = `translate(${t.tx}px, ${t.ty}px) scale(${s})`;
  view.classList.toggle("zoomed", t.zoom != null);
  view.dataset.scale = s.toFixed(3);
}

function zoomBy(f, cx, cy) {
  const view = $("map-view");
  const size = mapSize();
  if (!view || !size) return;
  const fit = view.clientWidth / size.w;
  const old = t.zoom ?? fit;
  let s = Math.min(4, Math.max(fit, old * f));
  if (Math.abs(s - fit) < 0.01) { t.zoom = null; layoutMap(); return; }
  // Keep the point under (cx, cy) in place.
  const px = cx ?? view.clientWidth / 2;
  const py = cy ?? Math.min(view.clientHeight, innerHeight * 0.35);
  t.tx = px - ((px - t.tx) / old) * s;
  t.ty = py - ((py - t.ty) / old) * s;
  t.zoom = s;
  layoutMap();
}

const pointers = new Map();
let pinch = null;
let downAt = null;

function onPointerDown(e) {
  if (!e.target.closest("#map-view")) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  downAt = { x: e.clientX, y: e.clientY };
  t.dragged = false;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) };
  }
}

function onPointerMove(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const view = $("map-view");
  if (pointers.size === 2 && pinch) {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch.d > 0) {
      const r = view.getBoundingClientRect();
      zoomBy(d / pinch.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    }
    pinch.d = d;
    t.dragged = true;
    return;
  }
  if (Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 8) t.dragged = true;
  if (t.zoom != null) {
    t.tx += e.clientX - p.x;
    t.ty += e.clientY - p.y;
    layoutMap();
  }
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
}

function onPointerUp(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
}

// ------------------------------------------------------------- actions

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function save(ext, mime, text) {
  const name = `network-topology-${stamp()}.${ext}`;
  try {
    const r = await app.host.saveFile(name, mime, text);
    t.message = r?.ok === false ? { text: r.error ? `Not saved: ${r.error}` : "Not saved.", tone: "warn" } : { text: `Saved ${name}.`, tone: "good" };
  } catch (e) {
    t.message = { text: `Not saved: ${e.message ?? e}`, tone: "bad" };
  }
  render();
}

function exportAs(kind) {
  const src = source();
  t.menu = null;
  const title = src.key === "latest" ? "Network topology" : `Network topology: ${src.title}`;
  if (kind === "svg") return save("svg", "image/svg+xml", app.core.call("topo.view", { scans: src.scans, cols: cols(), export: true, showInferred: t.showInferred, title }).svg);
  if (kind === "json") return save("json", "application/json", app.core.call("topo.exportJson", { scans: src.scans, cols: cols(), name: src.key === "latest" ? "Latest scan" : src.title, createdAt: Date.now(), appVersion: APP_VERSION }).text);
  return save("html", "text/html", app.core.call("topo.html", { scans: src.scans, cols: cols(), title, generated: new Date().toLocaleString(), source: src.key === "latest" ? "Network Discovery results, latest scan of each network" : src.title }).html);
}

function exportCompare() {
  const b = source(t.before);
  const a = source(t.after);
  const c = app.core.call("topo.compare", { before: b.scans, after: a.scans });
  const out = { format: "network-administrator-comparison", formatVersion: 1, appVersion: APP_VERSION, createdAt: Date.now(),
    before: { name: b.title, at: b.when }, after: { name: a.title, at: a.when }, ...c };
  return save("json", "application/json", JSON.stringify(out, null, 2));
}

function dialog(html, wire) {
  const d = document.createElement("dialog");
  d.id = "topo-dialog";
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  wire(d);
  d.showModal();
  return d;
}

function saveDialog() {
  t.menu = null;
  render();
  const src = source();
  const n = deviceCount(src.scans);
  dialog(`<form method="dialog" class="dlg"><h2>Save snapshot</h2>
    <div class="field mt-12"><label for="snap-name">Name</label><input id="snap-name" class="text" maxlength="60" value="${esc(`Snapshot ${when(Date.now())}`)}"></div>
    <p class="note mt-8">Saves the ${src.scans.length} network${src.scans.length === 1 ? "" : "s"} and ${n} devices shown, with the time of each scan. Kept on this device only.</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="snap-save-ok">Save</button><button class="btn" type="button" id="snap-save-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#snap-save-cancel").onclick = () => d.close();
    d.querySelector("#snap-save-ok").onclick = () => {
      const name = d.querySelector("#snap-name").value.trim() || "Snapshot";
      const s = store.addSnapshot(name, structuredClone(src.scans));
      d.close();
      t.message = s ? { text: `Snapshot "${name}" saved on this device.`, tone: "good" } : { text: "The snapshot could not be saved: this device's storage for the app is full.", tone: "bad" };
      render();
    };
  });
}

function deleteDialog() {
  t.menu = null;
  render();
  const snaps = store.snapshots();
  dialog(`<form method="dialog" class="dlg"><h2>Delete a snapshot</h2>
    <div class="field mt-12"><label for="del-pick">Snapshot</label><select id="del-pick">${snaps.map((s) => `<option value="${esc(s.id)}">${esc(`${s.name} · ${when(s.createdAt)}`)}</option>`).join("")}</select></div>
    <p class="note mt-8">The snapshot is removed from this device. Files you exported are not touched. This cannot be undone.</p>
    <div class="buttons mt-12"><button class="btn danger" type="button" id="del-ok">Delete</button><button class="btn" type="button" id="del-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#del-cancel").onclick = () => d.close();
    d.querySelector("#del-ok").onclick = () => {
      const id = d.querySelector("#del-pick").value;
      const s = store.snapshot(id);
      store.deleteSnapshot(id);
      if (t.source === `snap:${id}`) t.source = "latest";
      if (t.before === `snap:${id}`) t.before = null;
      d.close();
      t.message = { text: `Snapshot "${s?.name ?? ""}" deleted.`, tone: "good" };
      render();
    };
  });
}

function refreshDialog() {
  const nets = latestScans().map((s) => s.network?.label ?? s.range).filter(Boolean);
  dialog(`<form method="dialog" class="dlg"><h2>Refresh the map</h2>
    <p class="mt-8">Re-checks every listed device on ${esc(nets.join(", ") || "the saved networks")}, then redraws the map. Networks this device is not on now are left as they are.</p>
    <label class="check mt-12" for="refresh-auth"><input type="checkbox" id="refresh-auth"${isAuthorized() ? " checked" : ""}><span>I administer this network or have permission to scan it.</span></label>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="refresh-ok"${isAuthorized() ? "" : " disabled"}>Refresh</button><button class="btn" type="button" id="refresh-cancel">Cancel</button></div></form>`, (d) => {
    const ok = d.querySelector("#refresh-ok");
    d.querySelector("#refresh-auth").onchange = (e) => { ok.disabled = !e.target.checked; };
    d.querySelector("#refresh-cancel").onclick = () => d.close();
    ok.onclick = async () => {
      setAuthorized(true);
      d.close();
      t.busy = true;
      t.message = { text: "Refreshing…" };
      render();
      const r = await refreshSaved((label) => { t.message = { text: `Refreshing ${label}…` }; const m = $("topo-message"); if (m) m.textContent = t.message.text; });
      t.busy = false;
      t.message = r.message ? { text: r.message, tone: "warn" }
        : { text: `Refreshed ${r.done.length ? r.done.join(", ") : "nothing"}.${r.skipped.length ? ` Not on this device now: ${r.skipped.join(", ")}.` : ""}`, tone: r.done.length ? "good" : "warn" };
      render();
    };
  });
}

async function importFile(file) {
  if (!file) return;
  const text = await file.text();
  const r = app.core.call("topo.import", { text });
  if (!r.ok) { t.message = { text: `Not imported: ${r.message}`, tone: "bad" }; render(); return; }
  t.imported = { ...r.snapshot, file: file.name };
  t.source = "import";
  t.selected = null;
  t.message = { text: `Imported ${file.name} (${r.snapshot.scans.length} network${r.snapshot.scans.length === 1 ? "" : "s"}). It is shown but not kept; use Save snapshot to keep it.`, tone: "good" };
  render();
}

function select(id) {
  t.selected = id;
  render();
  $("details")?.querySelector("#details-close")?.focus();
}

// ---------------------------------------------------------------- mount

function onClick(e) {
  const b = e.target.closest("button, [data-node]");
  if (t.menu && !e.target.closest(".pop") && b?.id !== "topo-snap" && b?.id !== "topo-export") { t.menu = null; render(); if (!b) return; }
  if (!b || b.disabled) return;
  const node = e.target.closest("[data-node]");
  if (node && !b.closest(".pop")) {
    if (t.dragged) { t.dragged = false; return; }
    return select(node.dataset.node);
  }
  switch (b.id) {
    case "topo-refresh": return refreshDialog();
    case "topo-snap": t.menu = t.menu === "snap" ? null : "snap"; return render();
    case "topo-export": t.menu = t.menu === "exp" ? null : "exp"; return render();
    case "topo-compare": t.view = t.view === "compare" ? "map" : "compare"; t.selected = null; t.marks = false; t.menu = null; return render();
    case "compare-close": t.view = "map"; return render();
    case "compare-map": t.source = t.after; t.view = "map"; t.marks = true; return render();
    case "compare-export": return exportCompare();
    case "marks-off": t.marks = false; return render();
    case "view-map": t.view = "map"; return render();
    case "view-list": t.view = "list"; return render();
    case "zoom-in": return zoomBy(1.25);
    case "zoom-out": return zoomBy(1 / 1.25);
    case "zoom-fit": t.zoom = null; return layoutMap();
    case "details-close": t.selected = null; return render();
    case "snap-save": return saveDialog();
    case "snap-open": t.menu = null; render(); return $("topo-source")?.focus();
    case "snap-import": t.menu = null; render(); return $("topo-file")?.click();
    case "snap-delete": return deleteDialog();
    case "exp-svg": return exportAs("svg");
    case "exp-json": return exportAs("json");
    case "exp-html": return exportAs("html");
    default:
  }
}

function onChange(e) {
  const id = e.target.id;
  if (id === "topo-source") { t.source = e.target.value; t.selected = null; t.zoom = null; t.marks = false; t.message = null; render(); }
  else if (id === "show-inferred") { t.showInferred = e.target.checked; render(); }
  else if (id === "compare-before") { t.before = e.target.value; render(); }
  else if (id === "compare-after") { t.after = e.target.value; render(); }
  else if (id === "topo-file") importFile(e.target.files?.[0]);
}

function onKey(e) {
  if (!t.root) return;
  if (e.key === "Escape") {
    if (t.menu) { t.menu = null; render(); } else if (t.selected) { t.selected = null; render(); }
  } else if ((e.key === "Enter" || e.key === " ") && e.target.closest?.("#map-view [data-node]")) {
    e.preventDefault();
    select(e.target.closest("[data-node]").dataset.node);
  }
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
function onAppChange() { if (t.root && !t.busy && !document.querySelector("#topo-dialog")) render(); }

/** Open with a device picked, from Device Inventory: #/m/topology?net=<subnet>&ip=<address> */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const ip = q.get("ip");
  if (!ip || !app.core) return;
  const net = q.get("net");
  const nodes = app.core.call("topo.build", { scans: latestScans(), cols: 2 }).nodes;
  const n = nodes.find((x) => x.ip === ip && net && x.id.includes(`|${net}/`)) ?? nodes.find((x) => x.ip === ip);
  t.source = "latest";
  t.view = "map";
  t.marks = false;
  t.selected = n?.id ?? null;
  t.message = n ? null : { text: `${ip} is not on the map: the latest scan did not find it.`, tone: "warn" };
}

export function mountTopology(main) {
  lastWidth = innerWidth;
  t.root = main;
  t.menu = null;
  readLink();
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = null;
  main.addEventListener("pointerdown", onPointerDown);
  main.addEventListener("pointermove", onPointerMove);
  main.addEventListener("pointerup", onPointerUp);
  main.addEventListener("pointercancel", onPointerUp);
  document.addEventListener("keydown", onKey);
  addEventListener("resize", onResize);
  app.listeners.add(onAppChange);
  render();
}

export function unmountTopology() {
  if (!t.root) return;
  t.root.removeEventListener("pointerdown", onPointerDown);
  t.root.removeEventListener("pointermove", onPointerMove);
  t.root.removeEventListener("pointerup", onPointerUp);
  t.root.removeEventListener("pointercancel", onPointerUp);
  t.root.classList.remove("wide");
  document.removeEventListener("keydown", onKey);
  removeEventListener("resize", onResize);
  app.listeners.delete(onAppChange);
  document.querySelector("#topo-dialog")?.remove();
  t.root = null;
}

// For the tests: the screen's state without the DOM.
export const topologyState = t;
