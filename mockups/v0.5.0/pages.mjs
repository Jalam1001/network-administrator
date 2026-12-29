// Writes the v0.5.0 Topology mock-up pages (static HTML on the real app
// stylesheet). Usage: node pages.mjs  (after gen.mjs has written gen/)
import { writeFileSync, readFileSync } from "node:fs";
import { svgIcon as ic } from "../../web/js/icons.js";
import { MODULES } from "../../web/js/modules.js";

const det = JSON.parse(readFileSync(new URL("gen/details-nas.json", import.meta.url)));
const page = (file, { theme = "light", title = "2 Network Topology", sub = "v0.5.0 · Android app", body, tag, wide = false, side = false }) => {
  const nav = side ? `<nav class="sidenav" style="display:block"><ul class="nav-list">${MODULES.map((m) =>
    `<li><a href="#"${m.id === "topology" ? ' aria-current="page"' : ""} class="${m.id === "discovery" || m.id === "topology" ? "" : "planned"}">${ic(m.id)}<span>${m.n} ${m.title}${m.id === "discovery" || m.id === "topology" ? "" : "<small>Planned</small>"}</span></a></li>`).join("")}</ul></nav>` : "";
  writeFileSync(new URL(file, import.meta.url), `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${file}</title>
<link rel="stylesheet" href="../../web/css/app.css"><link rel="stylesheet" href="mock.css"></head>
<body class="static${tag ? " has-tag" : ""}"><header class="topbar">${side ? "" : `<button class="icon-btn" aria-label="Back">${ic("back")}</button>`}
<div class="title"><h1>${title}</h1><p>${sub}</p></div><button class="icon-btn" aria-label="More options">${ic("dots")}</button></header>
<div class="layout">${nav}<main class="main${wide ? " wide" : ""}">${body}</main></div>${tag ? `<div class="mock-tag">${tag}</div>` : ""}</body></html>`);
};

const I = {
  refresh: `<svg class="ic" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>`,
  save: `<svg class="ic" viewBox="0 0 24 24"><path d="M5 3h11l3 3v15H5zM8 3v6h8V3M8 21v-7h8v7"/></svg>`,
  open: `<svg class="ic" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v12H3zM3 10h18"/></svg>`,
  upload: `<svg class="ic" viewBox="0 0 24 24"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg>`,
  share: `<svg class="ic" viewBox="0 0 24 24"><path d="M12 15V3M7 8l5-5 5 5M5 12v9h14v-9"/></svg>`,
  trash: `<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/></svg>`,
  file: `<svg class="ic" viewBox="0 0 24 24"><path d="M6 3h8l4 4v14H6zM14 3v4h4"/></svg>`,
  compare: `<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h13M13 3l4 4-4 4M20 17H7M11 13l-4 4 4 4"/></svg>`,
  map: `<svg class="ic" viewBox="0 0 24 24"><path d="M9 4l-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14"/></svg>`,
  list: `<svg class="ic" viewBox="0 0 24 24"><path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/></svg>`,
  minus: `<svg class="ic" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>`,
  plus: `<svg class="ic" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>`,
  fit: `<svg class="ic" viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>`,
  device: `<svg class="ic" viewBox="0 0 24 24"><path d="M3 5h18v11H3zM9 20h6M12 16v4"/></svg>`,
};

const source = (label = "Latest scan · today 18:10 · 2 networks") => `<div class="row"><div class="field"><label for="src">Source</label>
  <select id="src"><option>${label}</option></select></div><button class="btn sq" aria-label="Refresh: scan again and redraw">${I.refresh}</button></div>`;
const tools = (open = "", view = "map") => `<div class="toolbar">
  <button class="btn${open === "snap" ? " primary" : ""}" id="snap-btn">${I.save}Snapshot<span class="caret"></span></button>
  <button class="btn${open === "cmp" ? " primary" : ""}">${I.compare}Compare</button>
  <button class="btn${open === "exp" ? " primary" : ""}" id="exp-btn">${I.share}Export<span class="caret"></span></button></div>
  <div class="toolbar"><div class="seg" role="group" aria-label="View"><button aria-pressed="${view === "map"}">${I.map}Map</button><button aria-pressed="${view === "list"}">${I.list}List</button></div>
  <span class="grow"></span>${view === "map" ? `<div class="zoom"><button aria-label="Zoom out">${I.minus}</button><button aria-label="Fit to screen">${I.fit}</button><button aria-label="Zoom in">${I.plus}</button></div>` : ""}</div>`;
const legend = (checked = false) => `<section class="card"><div class="legend"><span><span class="ln"></span>Verified</span><span><span class="ln inf"></span>Inferred</span></div>
  <p class="note">Lines are network relationships, not cables.</p>
  <label class="check"><input type="checkbox"${checked ? " checked" : ""}><span>Show inferred routes to the gateway</span></label></section>`;
const map = (name, extra = "") => `<div class="mapframe${extra}"><img src="gen/${name}.svg" alt="Network map"></div>`;
const top = (body) => `<section class="card">${body}</section>`;

// 1 Map
page("01-phone-map.html", { body: top(source() + tools()) + legend() + map("map-light"), tag: "Mock-up · map drawn by the real core from sample data" });

// 2 Source drop-down open
page("02-phone-source-dropdown.html", { body: top(source() + tools()) + legend() + map("map-light") + `
  <div class="scrim"></div><div class="pop" style="left:16px;right:16px;top:150px" role="listbox">
  <h3>Show on the map</h3>
  <button class="opt sel"><span class="radio"></span><strong>Latest scan</strong><small>Today 18:10 · Wi-Fi and VPN · 13 on the map</small></button>
  <hr><h3>Saved snapshots (on this device)</h3>
  <button class="opt"><span class="radio"></span><strong>Home, Monday</strong><small>28 Dec 2026 20:05 · Wi-Fi · 10 on the map</small></button>
  <button class="opt"><span class="radio"></span><strong>Office, before router swap</strong><small>21 Dec 2026 09:40 · Ethernet · 17 on the map</small></button>
  <hr><button class="opt"><span class="radio"></span><strong>Imported: lab-map.json</strong><small>Opened from a file · read only</small></button></div>`,
  tag: "Mock-up · Source drop-down open" });

// 3 Device details sheet
const rows = det.rows.map((r) => `<dt>${r.label}</dt><dd>${r.value === "Unknown" ? `<span class="muted">Unknown</span>` : r.value}${r.source ? `<small>from ${r.source}</small>` : ""}</dd>`).join("");
const rels = det.relationships.map((r) => `<div class="rel${r.kind === "inferred" ? " inf" : ""}"><div><span class="badge ${r.kind === "inferred" ? "warn" : "good"}">${r.kind === "inferred" ? "Inferred" : "Verified"}</span> <strong>${r.label}</strong></div><p class="small">With ${r.with}</p><p class="note">${r.evidence}.</p></div>`).join("");
page("03-phone-device-details.html", { body: top(source() + tools()) + legend() + map("map-selected") + `<div class="scrim" style="background:rgba(11,18,32,.25)"></div>
  <section class="sheet" aria-label="Device details"><div class="grab"></div><div class="card-head"><h2>${det.title}</h2><button class="icon-btn" aria-label="Close">${ic("close")}</button></div>
  <dl class="kv small">${rows}</dl><h3>Connections</h3>${rels}</section>`, tag: "Mock-up · tap a device: details slide up" });

// 4 Snapshot menu
page("04-phone-snapshot-menu.html", { body: top(source() + tools("snap")) + legend() + map("map-light") + `
  <div class="pop" style="left:16px;top:262px"><button>${I.save}<strong>Save snapshot…</strong><small>Keep what the map shows now</small></button>
  <button>${I.open}<strong>Open a snapshot</strong><small>Same as the Source drop-down</small></button>
  <button>${I.upload}<strong>Import a file…</strong><small>A JSON snapshot from Export</small></button>
  <hr><button>${I.trash}<strong>Delete a snapshot…</strong><small>Asks before deleting</small></button></div>`, tag: "Mock-up · Snapshot menu" });

// 5 Save dialog
page("05-phone-save-snapshot.html", { body: top(source() + tools()) + legend() + map("map-light") + `<div class="scrim"></div>
  <div class="pop" style="left:20px;right:20px;top:220px;padding:20px;display:grid;gap:14px"><h2>Save snapshot</h2>
  <div class="field"><label for="nm">Name</label><input id="nm" value="Home, Tuesday" style="font-family:inherit"></div>
  <p class="note">Saves the 2 networks and 13 devices shown, with the time of the scan. Kept on this device only.</p>
  <div class="buttons"><button class="btn primary">Save</button><button class="btn">Cancel</button></div></div>`, tag: "Mock-up · Save snapshot" });

// 6 Export menu
page("06-phone-export-menu.html", { body: top(source() + tools("exp")) + legend() + map("map-light") + `
  <div class="pop" style="right:16px;top:262px"><button>${I.file}<strong>Export as SVG</strong><small>Picture of the map</small></button>
  <button>${I.file}<strong>Export as JSON</strong><small>Snapshot file, can be imported</small></button>
  <button>${I.file}<strong>Export as HTML</strong><small>Map and device table, opens anywhere</small></button></div>`, tag: "Mock-up · Export menu" });

// 7 Compare
const item = (k, name, ip, text) => `<div class="chg-item ${k}"><div class="card-head"><strong>${name}</strong><span class="ip">${ip}</span></div><p class="small">${text}</p></div>`;
page("07-phone-compare.html", { sub: "Compare two scans", body: `<section class="card"><h2>Compare</h2>
  <div class="field"><label for="b">Before</label><select id="b"><option>Home, Monday · 28 Dec 20:05</option></select></div>
  <div class="field"><label for="a">After</label><select id="a"><option>Latest scan · today 18:10</option></select></div>
  <div class="sumgrid"><div class="sum new"><b>1</b><span>New</span></div><div class="sum gone"><b>1</b><span>Gone</span></div><div class="sum chg"><b>2</b><span>Changed</span></div><div class="sum"><b>6</b><span>Same</span></div></div>
  <p class="note">Wi-Fi · wlan0 · 192.168.1.0/24 compared. VPN · tun0 is only in After, so it is not compared.</p></section>
  <section class="card"><h3>New</h3><div class="chg-list">${item("new", "192.168.1.52", "192.168.1.52", "Not in Before. Found by ICMP echo reply.")}</div>
  <h3>Gone</h3><div class="chg-list">${item("gone", "camera-porch.lan", "192.168.1.70", "In Before, not found in After.")}</div>
  <h3>Changed</h3><div class="chg-list">${item("chg", "nas.lan", "192.168.1.31", `Hostname: nas-old.lan<span class="arrow">→</span>nas.lan`)}
  ${item("chg", "old-laptop.lan", "192.168.1.60", `Reachability: Reachable<span class="arrow">→</span>Not responding`)}</div>
  <button class="link-btn">Show the 6 unchanged devices</button>
  <p class="note">Devices are matched by MAC address when both scans have one, otherwise by IP address. Response times change from scan to scan, so they are not compared.</p>
  <div class="buttons"><button class="btn">${I.map}Show changes on the map</button><button class="btn">${I.share}Export comparison</button></div></section>`, tag: "Mock-up · Compare (new in the master PRD)" });

// 8 List view
const lrow = (name, ip, badge, tone, note, off = false) => `<div class="lrow${off ? " off" : ""}">${I.device}<strong>${name}</strong><span class="badge ${tone}">${badge}</span><small><span class="mono">${ip}</span> · ${note}</small></div>`;
page("08-phone-list.html", { body: top(source() + tools("", "list")) + `<section class="card"><h2>Wi-Fi · wlan0 · 192.168.1.0/24</h2><p class="note">8 on the map · gateway 192.168.1.1</p>
  ${lrow("This device", "192.168.1.37", "This device", "info", "Verified: reported by the phone")}
  ${lrow("router.lan", "192.168.1.1", "Gateway", "good", "Verified: default route; TCP port 80 open")}
  ${lrow("OFFICE-PC", "192.168.1.20", "Reachable", "good", "Verified: TCP port 445 open")}
  ${lrow("printer.local", "192.168.1.23", "mDNS only", "info", "Verified: answered mDNS")}
  ${lrow("nas.lan", "192.168.1.31", "Reachable", "good", "Verified: TCP port 22 open")}
  ${lrow("old-laptop.lan", "192.168.1.60", "Not responding", "warn", "Inferred: seen before, no answer now", true)}</section>
  <section class="card"><h2>VPN · tun0 · 10.8.0.0/24</h2><p class="note">3 on the map</p>
  ${lrow("homelab-pi", "10.8.0.5", "Reachable", "good", "Verified: TCP port 22 open")}</section>`, tag: "Mock-up · List view, same devices" });

// 9 Tablet
page("09-tablet-topology.html", { side: true, wide: true, sub: "v0.5.0 · Android app (tablet)", body: `<div class="tab3"><div style="display:grid;gap:16px">${top(`<div class="toolbar"><div class="field" style="flex:1"><label>Source</label><select><option>Latest scan · today 18:10 · 2 networks</option></select></div><button class="btn sq" style="align-self:end">${I.refresh}</button></div>` + tools())}
  ${map("map-tablet")}</div><aside class="side card"><div class="card-head"><h2>${det.title}</h2><button class="icon-btn">${ic("close")}</button></div><dl class="kv small">${rows}</dl><h3>Connections</h3>${rels}</aside></div>`,
  tag: "Mock-up · tablet: module list, map, details side by side" });

// 10 Dark
page("10-phone-dark.html", { theme: "dark", body: top(source() + tools()) + legend() + map("map-dark"), tag: "Mock-up · dark theme" });
console.log("pages written");
