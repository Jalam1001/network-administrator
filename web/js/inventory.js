// Module 3, Device Inventory: the screen. The WASM core keeps the record
// (inv.* operations): it merges every finished Network Discovery result,
// matches devices by MAC or IP, marks New, Online and Offline, infers each
// device's kind with its evidence, and writes the CSV, JSON and HTML files.
// This file shows the record, passes on the user's edits and saves files.
// Nothing here invents a device or a value.
import { app, esc } from "./app.js";
import { svgIcon } from "./icons.js";
import { store } from "./store.js";
import { APP_VERSION } from "./version.js";
import { refreshSaved, scanRunning, isAuthorized, setAuthorized } from "./discovery.js";

const I = {
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  filter: "M3 5h18l-7 9v5l-4 2v-7z",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  share: "M12 15V3M7 8l5-5 5 5M5 12v9h14v-9",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  search: "M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15zM16 16l5 5",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  map: "M9 4l-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  check: "M5 12l5 5L20 7",
  pulse: "M3 12h4l3-8 4 16 3-8h4",
  term: "M3 4h18v16H3zM7 9l3 3-3 3M12 15h5",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  // Device kinds
  Router: "M4 14h16v6H4zM8 17h.01M12 17h.01M8 14l-2-6M16 14l2-6M12 14V6",
  Computer: "M3 5h18v11H3zM9 20h6M12 16v4",
  "Phone or tablet": "M7 2h10v20H7zM11 18h2",
  Printer: "M6 9V3h12v6M6 18H3v-8h18v8h-3M6 14h12v7H6z",
  "TV or media": "M3 8h18v12H3zM8 3l4 5 4-5M10 12v5l4-2.5z",
  Storage: "M4 5h16v5H4zM4 14h16v5H4zM8 7.5h.01M8 16.5h.01",
  "Smart home": "M3 11l9-7 9 7v9H3zM10 20v-5h4v5",
  Other: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12h.01M12 12h.01M16 12h.01",
  Unknown: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 1-1 1.7M12 17h.01",
};
const ic = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k] ?? I.Unknown}"/></svg>`;
const KINDS = ["Router", "Computer", "Phone or tablet", "Printer", "TV or media", "Storage", "Smart home", "Other", "Unknown"];
const SORTS = [["lastSeen", "Last seen", "Newest first"], ["firstSeen", "First seen", "Newest first"], ["name", "Name", "A to Z"], ["ip", "IP address", "Lowest first"]];
const STATUS = { online: ["good", "Online"], offline: ["warn", "Offline"], new: ["info", "New"] };
const TAG = { verified: ["good", "Verified"], inferred: ["warn", "Inferred"], unavailable: ["plan", "Unavailable"], yours: ["info", "Yours"] };
const WIDE = 840;
const emptyFilters = () => ({ online: false, offline: false, new: false, hasMac: false, hasLabel: false, kinds: [] });

// Kept for the life of the page.
const v = {
  root: null,
  text: "",
  network: "all",
  filters: emptyFilters(),
  sort: "lastSeen",
  menu: null, // "filter" | "sort" | "exp"
  selected: null,
  message: null,
  busy: false,
  lastNew: 0, // new devices found by the last scan, for Discovery's message
};

const $ = (id) => v.root?.querySelector(`#${id}`);
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Unknown");
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ------------------------------------------------------------ the record

/** The inventory, built once from the results already saved on this device. */
export function ensureInventory() {
  if (!app.core) return null;
  const inv = store.inventory();
  if (inv) return inv;
  // Results saved before v0.6.0: the latest scan of each network and every
  // Topology snapshot, merged oldest first. Nothing they add is marked New.
  const scans = [...Object.values(store.all()), ...store.snapshots().flatMap((s) => s.scans ?? [])];
  const r = app.core.call("inv.merge", { inventory: null, scans, seed: true, now: Date.now() });
  store.setInventory(r.inventory);
  return r.inventory;
}

/** Add a saved Discovery result to the inventory (store.save calls this). */
export function recordScan(scan) {
  if (!app.core || !scan || scan.running) return null;
  const had = store.inventory();
  const inv = ensureInventory();
  if (!had) return null; // just built from everything saved, this scan included
  const r = app.core.call("inv.merge", { inventory: inv, scans: [scan], now: Date.now() });
  if (r.merged) store.setInventory(r.inventory);
  v.lastNew = r.new?.length ?? 0;
  return r;
}
store.onSave.push(recordScan);

/** Counts for the dashboard card: {all, new}. */
export function inventoryCounts() {
  const inv = store.inventory();
  if (!app.core || !inv) return null;
  const l = app.core.call("inv.list", { inventory: inv, filters: {}, sort: "lastSeen" });
  return { all: l.total, new: l.counts.new };
}

/** New devices the last saved scan added (read once by Discovery). */
export function takeNewCount() {
  const n = v.lastNew;
  v.lastNew = 0;
  return n;
}

function save(inv) {
  if (!store.setInventory(inv)) { v.message = { text: "Not saved: this device's storage for the app is full.", tone: "bad" }; return false; }
  return true;
}

const query = () => ({ text: v.text, network: v.network, filters: v.filters, sort: v.sort });
const activeFilters = () => ["online", "offline", "new", "hasMac", "hasLabel"].filter((k) => v.filters[k]).length + v.filters.kinds.length;

// ---------------------------------------------------------------- pieces

function controls(l) {
  const nets = l.networks;
  const opts = [`<option value="all"${v.network === "all" ? " selected" : ""}>All networks (${l.total})</option>`]
    .concat(nets.map((n) => `<option value="${esc(n.key)}"${v.network === n.key ? " selected" : ""}>${esc(n.label)} (${n.count})</option>`)).join("");
  const canRefresh = app.host.canScan && !!app.core && !v.busy && !scanRunning() && Object.keys(store.all()).length > 0;
  const nf = activeFilters();
  return `<div class="topo-controls" id="inv-controls">
    <div class="field search"><label for="inv-search">Search</label><span class="search-box">${ic("search")}<input id="inv-search" type="search" autocomplete="off" placeholder="Name, IP, MAC, label or note" value="${esc(v.text)}"></span></div>
    <div class="row"><div class="field"><label for="inv-network">Network</label><select id="inv-network">${opts}</select></div>
      <button class="btn sq" type="button" id="inv-refresh" aria-label="Refresh: re-check the listed devices"${canRefresh ? "" : " disabled"}>${ic("refresh")}</button></div>
    <div class="tgrid">
      <button class="btn${v.menu === "filter" || nf ? " primary" : ""}" type="button" id="inv-filter" aria-haspopup="menu" aria-expanded="${v.menu === "filter"}">${ic("filter")}<span class="lbl">${nf ? `Filter (${nf})` : "Filter"}<span class="caret"></span></span></button>
      <button class="btn${v.menu === "sort" ? " primary" : ""}" type="button" id="inv-sort" aria-haspopup="menu" aria-expanded="${v.menu === "sort"}">${ic("sort")}<span class="lbl">Sort<span class="caret"></span></span></button>
      <button class="btn${v.menu === "exp" ? " primary" : ""}" type="button" id="inv-export" aria-haspopup="menu" aria-expanded="${v.menu === "exp"}">${ic("share")}<span class="lbl">Export<span class="caret"></span></span></button>
    </div>
    <p id="inv-message" class="note${v.message?.tone ? ` ${v.message.tone}` : ""}" role="status">${esc(v.message?.text ?? "")}</p>
  </div>`;
}

function rowHtml(x) {
  const [tone, word] = STATUS[x.status] ?? ["plan", "Unknown"];
  const mac = x.mac ? `<span class="mono">${esc(x.mac)}</span>` : "MAC Unknown";
  const sub = x.title !== x.ip && x.name && x.name !== x.title ? ` · ${esc(x.name)}` : "";
  return `<button type="button" class="lrow inv-row${x.online ? "" : " off"}" data-id="${esc(x.id)}" id="inv-${esc(x.id)}">${ic(x.kind)}<strong>${esc(x.title)}</strong><span class="badge ${tone}">${word}</span>
    <small><span class="mono">${esc(x.ip)}</span> · ${mac} · seen ${esc(when(x.lastSeen))}${sub}</small></button>`;
}

function bodyHtml(l) {
  if (!l.total) {
    return `<section class="card" id="inv-empty"><h2>No devices yet</h2>
      <p>The inventory is built from Network Discovery results. Every scan you run is added here by itself.</p>
      <div class="buttons"><a class="btn primary" href="#/m/discovery">Open Network Discovery</a></div></section>`;
  }
  const banner = l.counts.new && !v.filters.new
    ? `<div class="notice inv-banner" id="inv-banner"><p><strong>${plural(l.counts.new, "new device")}</strong> since you last looked.</p>
        <div class="buttons"><button class="btn" type="button" id="inv-show-new">Show them</button><button class="btn" type="button" id="inv-mark-seen">Mark as seen</button></div></div>` : "";
  const c = l.counts;
  const head = `<p class="note" id="inv-summary">${plural(l.shown, "device")} shown of ${c.all}: ${c.online} online, ${c.offline} offline${c.new ? `, ${c.new} new` : ""}. ${l.lastScan ? `Status as of the last scan, ${esc(when(l.lastScan))}.` : ""}</p>`;
  const clear = activeFilters() || v.text ? `<button class="link-btn" type="button" id="inv-clear">Clear search and filters</button>` : "";
  const rows = l.items.length ? l.items.map(rowHtml).join("") : `<p class="note">No device matches. ${clear}</p>`;
  return `${banner}<section class="card" id="inv-list"><div class="card-head"><h2>Devices</h2>${l.items.length ? clear : ""}</div>${head}<div class="inv-rows">${rows}</div></section>`;
}

function detailsHtml(id) {
  const det = app.core.call("inv.details", { inventory: store.inventory(), id });
  if (!det) return "";
  const [tone, word] = STATUS[det.status] ?? ["plan", "Unknown"];
  // Verified is the normal case, so only the other three are marked; a line under the status says so.
  const tag = (t) => { if (t === "verified") return ""; const [c, w] = TAG[t] ?? TAG.unavailable; return `<span class="badge ${c} tag">${w}</span>`; };
  const value = (r) => (r.time ? esc(when(r.value)) : r.value === "Unknown" ? '<span class="muted">Unknown</span>' : esc(r.value));
  const sect = (s) => `<h3>${esc(s.title)}</h3><dl class="kv small inv-kv">${s.rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${value(r)} ${tag(r.tag)}${r.source ? `<small>from ${esc(r.source)}</small>` : ""}${r.note ? `<small>${esc(r.note)}</small>` : ""}</dd>`).join("")}</dl>`;
  const k = det.kind;
  const kind = `<h3>Kind</h3><dl class="kv small inv-kv"><dt>Kind</dt><dd>${esc(k.value)} ${tag(k.tag)}${k.note ? `<small>${esc(k.note)}</small>` : ""}</dd></dl>`;
  const notes = `<h3>Your notes</h3>${det.notes ? `<p class="small inv-notes">${esc(det.notes)}</p>` : '<p class="note">None. Add some with Edit.</p>'}`;
  const hist = `<h3>History</h3><ul class="inv-history small">${det.history.map((h) => `<li><span class="muted">${esc(when(h.at))}</span> ${esc(h.text)}</li>`).join("")}</ul>`;
  const onMap = onTopology(det);
  const [identity, network, seen] = det.sections;
  return `<div class="card-head"><h2 id="details-title">${esc(det.title)}</h2><button class="icon-btn" type="button" id="details-close" aria-label="Close the details">${svgIcon("close")}</button></div>
    <p><span class="badge ${tone}">${word}</span> <span class="mono">${esc(det.ip)}</span></p>
    <p class="note" id="inv-legend">Each value comes from a scan or the operating system (verified), unless it is marked ${tag("inferred")} ${tag("unavailable")} or ${tag("yours")}.</p>
    <div class="tgrid two">
      <button class="btn" type="button" id="inv-edit">${ic("edit")}<span class="lbl">Edit</span></button>
      <a class="btn" id="inv-diagnose" href="#/m/diagnostics?net=${encodeURIComponent(det.network)}&ip=${encodeURIComponent(det.ip)}">${ic("pulse")}<span class="lbl">Diagnose</span></a>
      <a class="btn${onMap ? "" : " disabled"}" id="inv-topology" ${onMap ? `href="#/m/topology?net=${encodeURIComponent(det.network)}&ip=${encodeURIComponent(det.ip)}"` : 'aria-disabled="true"'}>${ic("map")}<span class="lbl">Show in Topology</span></a>
      <a class="btn" id="inv-remote" href="#/m/remote?ip=${encodeURIComponent(det.ip)}&name=${encodeURIComponent(det.title)}">${ic("term")}<span class="lbl">Connect (SSH)</span></a>
      <a class="btn" id="inv-monitor" href="#/m/services?add=1&from=inventory&ip=${encodeURIComponent(det.ip)}&name=${encodeURIComponent(det.title)}">${ic("bell")}<span class="lbl">Monitor</span></a>
      <button class="btn danger" type="button" id="inv-forget">${ic("trash")}<span class="lbl">Forget…</span></button>
    </div>
    ${onMap ? "" : '<p class="note">Not on the Topology map: the latest scan of its network did not find it at this address.</p>'}
    ${sect(identity)}${sect(network)}${kind}${sect(seen)}${notes}${hist}`;
}

/** Is this device on the map (the latest scan of its network found it at this IP)? */
function onTopology(det) {
  return Object.values(store.all()).some((s) => (s.network?.subnet ?? s.range) === det.network
    && (s.devices ?? []).some((d) => d.ip === det.ip && d.reachability !== "not_responding"));
}

function menuHtml(l) {
  if (v.menu === "filter") {
    const box = (id, label, on, count) => `<label class="check pop-check" for="${id}"><input type="checkbox" id="${id}"${on ? " checked" : ""}><span>${label}${count != null ? ` <small>(${count})</small>` : ""}</span></label>`;
    const c = l.counts;
    const kinds = l.kinds.filter((k) => k.count > 0 || v.filters.kinds.includes(k.kind));
    return `<div class="pop" id="filter-menu" role="menu"><h3>Status</h3>
      ${box("f-online", "Online", v.filters.online, c.online)}${box("f-offline", "Offline", v.filters.offline, c.offline)}${box("f-new", "New", v.filters.new, c.new)}
      <h3>Details</h3>${box("f-mac", "Has a MAC address", v.filters.hasMac, c.withMac)}${box("f-label", "Has your label", v.filters.hasLabel, c.withLabel)}
      <h3>Kind</h3>${kinds.map((k) => box(`f-kind-${KINDS.indexOf(k.kind)}`, esc(k.kind), v.filters.kinds.includes(k.kind), k.count)).join("") || '<p class="note">No devices yet.</p>'}
      <hr><button type="button" role="menuitem" id="f-clear"${activeFilters() ? "" : " disabled"}>${ic("filter")}<strong>Clear filters</strong><small>Show every device</small></button></div>`;
  }
  if (v.menu === "sort") {
    return `<div class="pop" id="sort-menu" role="menu">${SORTS.map(([k, label, how]) =>
      `<button type="button" role="menuitemradio" aria-checked="${v.sort === k}" data-sort="${k}">${v.sort === k ? ic("check") : ic("sort")}<strong>${label}</strong><small>${how}</small></button>`).join("")}</div>`;
  }
  if (v.menu === "exp") {
    const n = l.shown;
    const what = activeFilters() || v.text || v.network !== "all" ? `The ${plural(n, "device")} shown` : `All ${plural(n, "device")}`;
    return `<div class="pop" id="exp-menu" role="menu">
      <button type="button" role="menuitem" id="exp-csv"${n ? "" : " disabled"}>${ic("file")}<strong>Export as CSV</strong><small>${what}, for a spreadsheet</small></button>
      <button type="button" role="menuitem" id="exp-json"${n ? "" : " disabled"}>${ic("file")}<strong>Export as JSON</strong><small>${what}, can be imported</small></button>
      <button type="button" role="menuitem" id="exp-html"${n ? "" : " disabled"}>${ic("file")}<strong>Export as HTML</strong><small>${what}, a table that opens anywhere</small></button>
      <hr><button type="button" role="menuitem" id="inv-import">${ic("upload")}<strong>Import a JSON file…</strong><small>An inventory exported from this app</small></button></div>`;
  }
  return "";
}

// --------------------------------------------------------------- render

function list() {
  return app.core.call("inv.list", { inventory: ensureInventory(), ...query() });
}

function render() {
  if (!v.root) return;
  if (!app.core) { v.root.innerHTML = `<section class="card"><p class="note">${esc(app.coreError ?? "Loading the WASM core…")}</p></section>`; return; }
  const l = list();
  if (v.network !== "all" && !l.networks.some((n) => n.key === v.network)) { v.network = "all"; return render(); }
  const wide = innerWidth >= WIDE;
  const det = v.selected ? detailsHtml(v.selected) : "";
  if (v.selected && !det) v.selected = null;
  const focus = document.activeElement?.id === "inv-search" ? document.activeElement.selectionStart : null;
  v.root.innerHTML = wide && det
    ? `<div class="tab3"><div class="tab3-main">${controls(l)}<div id="inv-body">${bodyHtml(l)}</div></div><aside class="side card" id="details" aria-labelledby="details-title">${det}</aside></div>`
    : `${controls(l)}<div id="inv-body">${bodyHtml(l)}</div>${det ? `<div class="scrim light" id="sheet-scrim"></div><section class="sheet" id="details" aria-labelledby="details-title"><div class="grab"></div>${det}</section>` : ""}`;
  v.root.classList.toggle("wide", wide && !!det);
  v.root.insertAdjacentHTML("beforeend", `<input type="file" id="inv-file" accept=".json,application/json" hidden>`);
  if (v.menu) {
    v.root.insertAdjacentHTML("beforeend", menuHtml(l));
    placeMenu();
  }
  if (focus != null) { const s = $("inv-search"); s.focus(); s.setSelectionRange(focus, focus); }
  v.root.querySelector(`[data-id="${CSS.escape(v.selected ?? "")}"]`)?.classList.add("sel");
}

/** Typing in Search redraws only the list, so the keyboard stays up. */
function renderBody() {
  const b = $("inv-body");
  if (!b) return render();
  b.innerHTML = bodyHtml(list());
}

function placeMenu() {
  const btn = $({ filter: "inv-filter", sort: "inv-sort", exp: "inv-export" }[v.menu]);
  const m = v.root.querySelector(".pop");
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  m.style.maxHeight = `${Math.max(240, innerHeight - r.bottom - 16)}px`;
  if (v.menu === "filter") m.style.left = `${Math.max(8, r.left)}px`;
  else if (v.menu === "sort") m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 316))}px`;
  else m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
}

// ------------------------------------------------------------- actions

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function saveFile(ext, mime, text, n) {
  const name = `device-inventory-${stamp()}.${ext}`;
  try {
    const r = await app.host.saveFile(name, mime, text);
    v.message = r?.ok === false ? { text: r.error ? `Not saved: ${r.error}` : "Not saved.", tone: "warn" } : { text: `Saved ${name} (${plural(n, "device")}).`, tone: "good" };
  } catch (e) {
    v.message = { text: `Not saved: ${e.message ?? e}`, tone: "bad" };
  }
  render();
}

function exportAs(format) {
  v.menu = null;
  const r = app.core.call("inv.export", { inventory: store.inventory(), query: query(), format, now: Date.now(), tzOffsetMin: -new Date().getTimezoneOffset(),
    generated: new Date().toLocaleString(), title: "Device Inventory", appVersion: APP_VERSION });
  const mime = { csv: "text/csv", json: "application/json", html: "text/html" }[format];
  return saveFile(format, mime, r.text, r.count);
}

async function importFile(file) {
  if (!file) return;
  const r = app.core.call("inv.import", { inventory: ensureInventory(), text: await file.text(), now: Date.now() });
  if (!r.ok) v.message = { text: `Not imported: ${r.message}`, tone: "bad" };
  else if (save(r.inventory)) v.message = { text: `Imported ${file.name}: ${plural(r.added, "device")} added, ${r.updated} updated. Your own labels and notes were kept.`, tone: "good" };
  render();
}

function dialog(html, wire) {
  const d = document.createElement("dialog");
  d.id = "inv-dialog";
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  wire(d);
  d.showModal();
  return d;
}

function editDialog() {
  const det = app.core.call("inv.details", { inventory: store.inventory(), id: v.selected });
  if (!det) return;
  const autoText = det.kind.tag === "inferred" || det.kind.tag === "unavailable"
    ? `As found: ${det.kind.value}` : "As found by the app";
  const opts = [`<option value="auto"${det.kindUser ? "" : " selected"}>${esc(autoText)}</option>`]
    .concat(KINDS.map((k) => `<option value="${esc(k)}"${det.kindUser === k ? " selected" : ""}>${esc(k)}</option>`)).join("");
  dialog(`<form method="dialog" class="dlg"><h2>Edit ${esc(det.title)}</h2>
    <div class="field mt-12"><label for="ed-label">Your label</label><input id="ed-label" class="text" maxlength="80" value="${esc(det.label)}" placeholder="For example: Living room TV"></div>
    <div class="field mt-12"><label for="ed-kind">Kind</label><select id="ed-kind">${opts}</select></div>
    <div class="field mt-12"><label for="ed-notes">Your notes</label><textarea id="ed-notes" class="text" rows="4" maxlength="2000">${esc(det.notes)}</textarea></div>
    <p class="note mt-8">Kept on this device only. Scans never change your label, kind or notes.</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="ed-ok">Save</button><button class="btn" type="button" id="ed-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#ed-cancel").onclick = () => d.close();
    d.querySelector("#ed-ok").onclick = () => {
      const r = app.core.call("inv.edit", { inventory: store.inventory(), id: det.id, now: Date.now(),
        label: d.querySelector("#ed-label").value, kind: d.querySelector("#ed-kind").value, notes: d.querySelector("#ed-notes").value });
      d.close();
      if (r.ok && save(r.inventory)) v.message = { text: "Saved.", tone: "good" };
      render();
    };
  });
}

function forgetDialog() {
  const det = app.core.call("inv.details", { inventory: store.inventory(), id: v.selected });
  if (!det) return;
  dialog(`<form method="dialog" class="dlg"><h2>Forget ${esc(det.title)}?</h2>
    <p class="mt-8">Removes this device's record from the inventory, with its history, your label and notes. Files you exported are not touched. This cannot be undone.</p>
    <p class="note mt-8">If a later scan finds it again, it comes back as a new record.</p>
    <div class="buttons mt-12"><button class="btn danger" type="button" id="fg-ok">Forget</button><button class="btn" type="button" id="fg-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#fg-cancel").onclick = () => d.close();
    d.querySelector("#fg-ok").onclick = () => {
      const r = app.core.call("inv.forget", { inventory: store.inventory(), id: det.id });
      d.close();
      if (r.ok && save(r.inventory)) { v.selected = null; v.message = { text: `${det.title} forgotten.`, tone: "good" }; }
      render();
    };
  });
}

function refreshDialog() {
  const nets = Object.values(store.all()).map((s) => s.network?.label ?? s.range).filter(Boolean);
  dialog(`<form method="dialog" class="dlg"><h2>Refresh the inventory</h2>
    <p class="mt-8">Re-checks every device in the latest scan of ${esc(nets.join(", ") || "the saved networks")}, then updates Online and Offline. Networks this device is not on now are left as they are.</p>
    <label class="check mt-12" for="refresh-auth"><input type="checkbox" id="refresh-auth"${isAuthorized() ? " checked" : ""}><span>I administer this network or have permission to scan it.</span></label>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="refresh-ok"${isAuthorized() ? "" : " disabled"}>Refresh</button><button class="btn" type="button" id="refresh-cancel">Cancel</button></div></form>`, (d) => {
    const ok = d.querySelector("#refresh-ok");
    d.querySelector("#refresh-auth").onchange = (e) => { ok.disabled = !e.target.checked; };
    d.querySelector("#refresh-cancel").onclick = () => d.close();
    ok.onclick = async () => {
      setAuthorized(true);
      d.close();
      v.busy = true;
      v.message = { text: "Refreshing…" };
      render();
      const r = await refreshSaved((label) => { v.message = { text: `Refreshing ${label}…` }; const m = $("inv-message"); if (m) m.textContent = v.message.text; });
      v.busy = false;
      v.message = r.message ? { text: r.message, tone: "warn" }
        : { text: `Refreshed ${r.done.length ? r.done.join(", ") : "nothing"}.${r.skipped.length ? ` Not on this device now: ${r.skipped.join(", ")}.` : ""}`, tone: r.done.length ? "good" : "warn" };
      render();
    };
  });
}

function select(id) {
  v.selected = id;
  v.menu = null;
  render();
  $("details")?.querySelector("#details-close")?.focus();
}

// ---------------------------------------------------------------- mount

function onClick(e) {
  const b = e.target.closest("button, a.btn, [data-id]");
  const menuBtn = ["inv-filter", "inv-sort", "inv-export"].includes(b?.id);
  if (v.menu && !e.target.closest(".pop") && !menuBtn) { v.menu = null; render(); if (!b) return; }
  if (e.target.id === "sheet-scrim") { v.selected = null; return render(); }
  if (!b || b.disabled) return;
  if (b.dataset.id) return select(b.dataset.id);
  if (b.dataset.sort) { v.sort = b.dataset.sort; v.menu = null; return render(); }
  const toggle = (m) => { v.menu = v.menu === m ? null : m; render(); };
  switch (b.id) {
    case "inv-refresh": return refreshDialog();
    case "inv-filter": return toggle("filter");
    case "inv-sort": return toggle("sort");
    case "inv-export": return toggle("exp");
    case "f-clear": v.filters = emptyFilters(); return render();
    case "inv-clear": v.filters = emptyFilters(); v.text = ""; return render();
    case "inv-show-new": v.filters = { ...emptyFilters(), new: true }; return render();
    case "inv-mark-seen": {
      const r = app.core.call("inv.markSeen", { inventory: store.inventory(), now: Date.now() });
      if (save(r.inventory)) v.message = { text: `${plural(r.marked, "device")} marked as seen.`, tone: "good" };
      return render();
    }
    case "details-close": v.selected = null; return render();
    case "inv-edit": return editDialog();
    case "inv-forget": return forgetDialog();
    case "inv-topology": if (b.getAttribute("aria-disabled") === "true") e.preventDefault(); return;
    case "exp-csv": return exportAs("csv");
    case "exp-json": return exportAs("json");
    case "exp-html": return exportAs("html");
    case "inv-import": v.menu = null; render(); return $("inv-file")?.click();
    default:
  }
}

function onChange(e) {
  const id = e.target.id;
  const f = v.filters;
  if (id === "inv-network") { v.network = e.target.value; v.selected = null; return render(); }
  if (id === "inv-file") return importFile(e.target.files?.[0]);
  const flags = { "f-online": "online", "f-offline": "offline", "f-new": "new", "f-mac": "hasMac", "f-label": "hasLabel" };
  if (flags[id]) { f[flags[id]] = e.target.checked; return render(); }
  if (id.startsWith("f-kind-")) {
    const k = KINDS[Number(id.slice(7))];
    f.kinds = e.target.checked ? [...new Set([...f.kinds, k])] : f.kinds.filter((x) => x !== k);
    return render();
  }
}

function onInput(e) {
  if (e.target.id === "inv-search") { v.text = e.target.value; renderBody(); }
}

function onKey(e) {
  if (!v.root || e.key !== "Escape" || document.querySelector("#inv-dialog")) return;
  if (v.menu) { v.menu = null; render(); } else if (v.selected) { v.selected = null; render(); }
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
function onAppChange() { if (v.root && !v.busy && !document.querySelector("#inv-dialog") && document.activeElement?.id !== "inv-search") render(); }

/** Open with a device or a network picked, from links in Discovery and Topology: #/m/inventory?net=…&ip=…&mac=… */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  if (![...q.keys()].length || !app.core) return;
  const net = q.get("net");
  if (net && !q.get("ip")) { v.network = net; v.selected = null; return; }
  const r = app.core.call("inv.find", { inventory: ensureInventory(), network: net ?? "", ip: q.get("ip"), mac: q.get("mac") });
  if (r.id) { v.selected = r.id; v.network = "all"; v.filters = emptyFilters(); v.text = ""; }
  else v.message = { text: "That device is not in the inventory yet.", tone: "warn" };
}

export function mountInventory(main) {
  lastWidth = innerWidth;
  v.root = main;
  v.menu = null;
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = onInput;
  document.addEventListener("keydown", onKey);
  addEventListener("resize", onResize);
  app.listeners.add(onAppChange);
  readLink();
  render();
}

export function unmountInventory() {
  if (!v.root) return;
  v.root.classList.remove("wide");
  document.removeEventListener("keydown", onKey);
  removeEventListener("resize", onResize);
  app.listeners.delete(onAppChange);
  document.querySelector("#inv-dialog")?.remove();
  v.root = null;
}

// For the tests: the screen's state without the DOM.
export const inventoryState = v;
