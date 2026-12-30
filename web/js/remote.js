// Module 5, Remote Administration: the screen. Saved hosts (name, address,
// port, user name, how to log in, the trusted host key) are kept on this
// device. Passwords and private keys are never kept here: the Android app
// keeps them encrypted with the Android key store, a page reaches them only
// through the paired phone server, and a computer agent keeps none (it uses
// that computer's own SSH keys and asks for a password each time).
// The SSH connection itself is made by the host (app.host.remote).
import { app, esc } from "./app.js";
import { svgIcon } from "./icons.js";
import { store } from "./store.js";

const I = {
  add: "M12 5v14M5 12h14",
  search: "M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15zM16 16l5 5",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  share: "M12 15V3M7 8l5-5 5 5M5 12v9h14v-9",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  folder: "M3 6h7l2 2h9v11H3z",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  download: "M12 4v12M7 11l5 5 5-5M4 20h16",
  check: "M5 12l5 5L20 7",
  key: "M15 9a3 3 0 1 0 0-.01M13 11l-9 9M7 17l2 2M9 15l2 2",
  lock: "M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4",
  shield: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z",
  warn: "M12 3l10 18H2zM12 10v5M12 18h.01",
  term: "M3 4h18v16H3zM7 9l3 3-3 3M12 15h5",
  sys: "M4 4h16v12H4zM8 20h8M12 16v4",
  cmd: "M5 7l5 5-5 5M12 17h7",
  hist: "M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4",
  up: "M12 19V5M5 12l7-7 7 7",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
  edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  move: "M5 12h14M13 6l6 6-6 6",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6",
  play: "M7 4l13 8-13 8z",
  plug: "M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4",
  map: "M9 4l-6 2v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
  pulse: "M3 12h4l3-8 4 16 3-8h4",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
};
const ic = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k] ?? I.file}"/></svg>`;
const TABS = [["terminal", "Terminal", "term"], ["files", "Files", "folder"], ["system", "System", "sys"], ["commands", "Commands", "cmd"], ["history", "History", "hist"]];
const SORTS = [["name", "Name", "A to Z"], ["last", "Last connected", "Newest first"]];
const WIDE = 840;
const KEY = "netadmin.v1.remote";

// Kept for the life of the page.
const v = {
  root: null,
  text: "",
  sort: "name",
  menu: null, // "sort" | "exp" | "host" | {file}
  hostId: null,
  tab: "terminal",
  form: null, // {id?, name, address, port, user, login, keyId, remember}
  message: null,
  conn: {}, // hostId -> {state: "connected"|"off", since}
  files: {}, // hostId -> {path, items}
  sys: {}, // hostId -> {at, sections}
  output: {}, // hostId -> {name, command, code, ms, text}
  term: {}, // hostId -> {lines}
  textSize: 14,
};

const $ = (id) => v.root?.querySelector(`#${id}`);
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Never");
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// --------------------------------------------------------------- the data

/** Saved hosts and history on this device: no passwords, no private keys. */
export const remoteStore = {
  read() { try { const r = JSON.parse(localStorage.getItem(KEY)); return r && Array.isArray(r.hosts) ? r : { hosts: [], commands: null, history: [] }; } catch { return { hosts: [], commands: null, history: [] }; } },
  write(r) { try { localStorage.setItem(KEY, JSON.stringify(r)); return true; } catch { return false; } },
};
const data = () => remoteStore.read();
const hostById = (id) => data().hosts.find((h) => h.id === id) ?? null;

/** The read-only commands every new install starts with. */
export const STARTER_COMMANDS = [
  { id: "c-disk", name: "Disk use", command: "df -h" },
  { id: "c-up", name: "Uptime and load", command: "uptime" },
  { id: "c-who", name: "Who is logged in", command: "who" },
  { id: "c-ports", name: "Listening ports", command: "ss -tln" },
];
const commands = () => data().commands ?? STARTER_COMMANDS;

/** Counts for the dashboard card: {hosts, last}. */
export function remoteCounts() {
  const d = data();
  if (!d.hosts.length) return null;
  const last = d.hosts.filter((h) => h.lastConnected).sort((a, b) => b.lastConnected - a.lastConnected)[0];
  return { hosts: d.hosts.length, last: last?.name ?? null };
}

/** Where the connection is made from, and where secrets are kept, as the host reports it. */
function where() {
  const r = app.host.remote;
  if (!r) return null;
  return r.where();
}

// ---------------------------------------------------------------- pieces

function viaHtml(w) {
  if (app.host.kind === "android") return "";
  const opts = (w.options ?? []).map((o) => `<option value="${esc(o.id)}"${o.id === w.via ? " selected" : ""}>${esc(o.label)}</option>`).join("");
  return `<div class="field"><label for="rm-via">Connect through</label><select id="rm-via">${opts}</select></div>
    <p class="note" id="rm-secrets">${esc(w.secretsNote)}</p>`;
}

function hostsControls() {
  return `<div class="topo-controls" id="rm-controls">
    <div class="field search"><label for="rm-search">Search</label><span class="search-box">${ic("search")}<input id="rm-search" type="search" autocomplete="off" placeholder="Name, address or user" value="${esc(v.text)}"></span></div>
    <div class="tgrid">
      <button class="btn primary" type="button" id="rm-add">${ic("add")}<span class="lbl">Add host</span></button>
      <button class="btn${v.menu === "sort" ? " primary" : ""}" type="button" id="rm-sort" aria-haspopup="menu" aria-expanded="${v.menu === "sort"}">${ic("sort")}<span class="lbl">Sort<span class="caret"></span></span></button>
      <button class="btn${v.menu === "exp" ? " primary" : ""}" type="button" id="rm-export" aria-haspopup="menu" aria-expanded="${v.menu === "exp"}">${ic("share")}<span class="lbl">Export<span class="caret"></span></span></button>
    </div>
    <p id="rm-message" class="note${v.message?.tone ? ` ${v.message.tone}` : ""}" role="status">${esc(v.message?.text ?? "")}</p>
  </div>`;
}

function loginWord(h) {
  return { password: "Password", key: "SSH key", agentKeys: "Computer's keys" }[h.login] ?? "Password";
}

function hostRow(h) {
  const trusted = h.hostKey ? '<span class="badge good">Key trusted</span>' : '<span class="badge plan">Not connected yet</span>';
  return `<button type="button" class="lrow rm-row" data-host="${esc(h.id)}" id="rm-${esc(h.id)}">${ic("term")}<strong>${esc(h.name)}</strong>${trusted}
    <small><span class="mono">${esc(h.user)}@${esc(h.address)}:${h.port}</span> · ${loginWord(h)} · last connected ${esc(when(h.lastConnected))}</small></button>`;
}

function hostsHtml() {
  const d = data();
  const t = v.text.trim().toLowerCase();
  let list = d.hosts.filter((h) => !t || [h.name, h.address, h.user].some((x) => String(x).toLowerCase().includes(t)));
  list = v.sort === "last" ? list.sort((a, b) => (b.lastConnected ?? 0) - (a.lastConnected ?? 0)) : list.sort((a, b) => a.name.localeCompare(b.name));
  const body = !d.hosts.length
    ? `<p>No hosts saved yet. Add a computer or device you administer that runs an SSH server.</p>`
    : list.length ? `<div class="inv-rows">${list.map(hostRow).join("")}</div>` : '<p class="note">No host matches.</p>';
  return `<section class="card" id="rm-hosts"><div class="card-head"><h2>Hosts</h2><span class="badge info">${plural(d.hosts.length, "host")}</span></div>${body}</section>`;
}

function formHtml(w) {
  const f = v.form;
  const inv = store.inventory();
  const devices = (inv?.devices ?? []).filter((x) => x.ip).slice(0, 40);
  const addrOpts = [`<option value="">Type an address below</option>`].concat(devices.map((x) =>
    `<option value="${esc(x.ip)}"${x.ip === f.address ? " selected" : ""}>${esc(x.label || x.hostname || x.ip)} · ${esc(x.ip)}</option>`)).join("");
  const logins = w.logins.map(([k, label]) => `<option value="${k}"${f.login === k ? " selected" : ""}>${esc(label)}</option>`).join("");
  let login = "";
  if (f.login === "password" && !w.canRemember) {
    login = `<p class="note mt-12">${esc(w.noRememberNote)}</p>`;
  } else if (f.login === "password") {
    login = `<div class="field mt-12"><label for="fm-pass">Password</label><input id="fm-pass" type="password" autocomplete="off" value="${esc(f.password ?? "")}" placeholder="Asked each time if left empty"></div>
      <label class="check mt-8" for="fm-remember"><input type="checkbox" id="fm-remember"${f.remember ? " checked" : ""}${w.canRemember ? "" : " disabled"}><span>Remember the password${w.canRemember ? `<small class="block muted">${esc(w.rememberNote)}</small>` : `<small class="block muted">${esc(w.noRememberNote)}</small>`}</span></label>`;
  } else if (f.login === "key") {
    const keys = (w.keys ?? []).map((k) => `<option value="${esc(k.id)}"${f.keyId === k.id ? " selected" : ""}>${esc(k.name)} (${esc(k.type)})</option>`).join("");
    const k = (w.keys ?? []).find((x) => x.id === f.keyId);
    login = `<div class="field mt-12"><label for="fm-key">Key</label><select id="fm-key">${keys}</select></div>
      <div class="buttons mt-8"><button class="btn" type="button" id="fm-newkey">${ic("key")}Make a new key</button><button class="btn" type="button" id="fm-importkey">${ic("upload")}Import a key file…</button></div>
      ${k ? `<p class="small mt-8"><strong>Public key</strong>, to add to the host's <span class="mono">~/.ssh/authorized_keys</span>:</p><pre class="rm-pub mono" id="fm-pub">${esc(k.publicKey)}</pre>
      <button class="btn" type="button" id="fm-copy">Copy the public key</button>` : ""}
      <p class="note mt-8">${esc(w.keyNote)}</p>`;
  } else if (f.login === "agentKeys") {
    login = `<p class="note mt-12">The agent logs in with the SSH keys already on this computer (in <span class="mono">~/.ssh</span> or its SSH agent). Nothing is saved by this app.</p>`;
  }
  return `<section class="card" id="rm-form"><div class="card-head"><h2>${f.id ? `Edit ${esc(f.name)}` : "Add host"}</h2><button class="icon-btn" type="button" id="fm-close" aria-label="Close without saving">${svgIcon("close")}</button></div>
    <div class="field mt-8"><label for="fm-name">Name</label><input id="fm-name" class="text" value="${esc(f.name)}" placeholder="For example: NAS"></div>
    <div class="field mt-12"><label for="fm-pick">Device from your inventory</label><select id="fm-pick">${addrOpts}</select></div>
    <div class="row mt-12"><div class="field"><label for="fm-address">Address</label><input id="fm-address" value="${esc(f.address)}" placeholder="192.168.1.31" inputmode="decimal"></div>
      <div class="field rm-port"><label for="fm-port">Port</label><input id="fm-port" value="${esc(f.port)}" inputmode="numeric"></div></div>
    <div class="field mt-12"><label for="fm-user">User name</label><input id="fm-user" value="${esc(f.user)}" autocapitalize="off" placeholder="admin"></div>
    <div class="field mt-12"><label for="fm-login">Login</label><select id="fm-login">${logins}</select></div>
    ${login}
    <p id="fm-result" class="note${f.result?.tone ? ` ${f.result.tone}` : ""}" role="status">${esc(f.result?.text ?? "")}</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="fm-save">Save</button><button class="btn" type="button" id="fm-test">Test connection</button><button class="btn" type="button" id="fm-cancel">Cancel</button></div>
  </section>`;
}

function hostHead(h) {
  const c = v.conn[h.id];
  const on = c?.state === "connected";
  return `<section class="card${v.tab === "terminal" ? " on-term" : ""}" id="rm-host"><div class="card-head"><h2 id="host-title">${esc(h.name)}</h2>
      <span class="buttons"><span class="badge ${on ? "good" : "plan"}" id="rm-state">${on ? "Connected" : "Not connected"}</span>
      <button class="icon-btn" type="button" id="rm-host-menu" aria-haspopup="menu" aria-expanded="${v.menu === "host"}" aria-label="More for this host">${svgIcon("dots")}</button></span></div>
    <p class="mono rm-addr">${esc(h.user)}@${esc(h.address)}:${h.port}</p>
    ${h.hostKey ? `<p class="small rm-keyline">${ic("shield")} <strong>${esc(h.hostKey.type)}</strong> host key trusted</p>` : '<p class="small rm-keyline">Host key not trusted yet: it is shown the first time you connect.</p>'}
    <div class="rm-tabs" role="tablist">${TABS.map(([k, label, icon]) => `<button type="button" role="tab" id="tab-${k}" aria-selected="${v.tab === k}">${ic(icon)}<span>${label}</span></button>`).join("")}</div>
  </section>`;
}

function terminalHtml(h) {
  const t = v.term[h.id];
  const on = v.conn[h.id]?.state === "connected";
  if (!on) return `<section class="card" id="rm-term"><p>Not connected.</p><div class="buttons"><button class="btn primary" type="button" id="rm-connect">${ic("plug")}Connect</button></div></section>`;
  const keys = ["Esc", "Tab", "Ctrl", "↑", "↓", "←", "→", "|", "/", "-"];
  return `<section class="card rm-termcard" id="rm-term">
    <div class="rm-termbar"><span class="small">Text size</span><button class="btn sq" type="button" id="rm-smaller" aria-label="Smaller text">−</button><button class="btn sq" type="button" id="rm-bigger" aria-label="Bigger text">+</button>
      <button class="btn danger" type="button" id="rm-disconnect">Disconnect</button></div>
    <pre class="term" id="rm-screen" tabindex="0" aria-label="Terminal for ${esc(h.name)}" style="font-size:${v.textSize}px">${screenHtml(t?.lines ?? [])}<span class="cursor"> </span></pre>
    <div class="rm-keys" aria-label="Extra keys">${keys.map((k) => `<button type="button" class="key" data-key="${esc(k)}">${esc(k)}</button>`).join("")}</div>
  </section>`;
}

/** Terminal lines as [[text, colour class], ...] segments; every character is escaped. */
const screenHtml = (lines) => lines.map((l) => l.map(([t, c]) => (c ? `<span class="${esc(c)}">${esc(t)}</span>` : esc(t))).join("")).join("\n");

function filesHtml(h) {
  const f = v.files[h.id];
  if (!f) return `<section class="card"><p class="note">Connect to see the files.</p><div class="buttons"><button class="btn primary" type="button" id="rm-connect">${ic("plug")}Connect</button></div></section>`;
  const rows = f.items.map((x, i) => `<div class="lrow rm-file" id="file-${i}">${ic(x.dir ? "folder" : "file")}<strong class="mono">${esc(x.name)}</strong>
      <button class="icon-btn" type="button" data-file="${i}" aria-label="More for ${esc(x.name)}" aria-haspopup="menu">${svgIcon("dots")}</button>
      <small>${x.dir ? "Folder" : esc(x.size)} · ${esc(x.date)} · <span class="mono">${esc(x.mode)}</span></small></div>`).join("");
  return `<section class="card" id="rm-files">
    <div class="row rm-path"><button class="btn sq" type="button" id="fl-up" aria-label="Up one folder">${ic("up")}</button><span class="mono rm-pathtext" id="fl-path">${esc(f.path)}</span><button class="btn sq" type="button" id="fl-refresh" aria-label="Refresh">${ic("refresh")}</button></div>
    <div class="buttons mt-8"><button class="btn" type="button" id="fl-upload">${ic("upload")}Upload</button><button class="btn" type="button" id="fl-mkdir">${ic("folder")}New folder</button></div>
    <p class="note mt-8">${plural(f.items.length, "item")}. Delete and replacing a file always ask first.</p>
    <div class="inv-rows">${rows}</div></section>`;
}

function systemHtml(h) {
  const s = v.sys[h.id];
  if (!s) return `<section class="card"><p class="note">Connect to read the system information.</p></section>`;
  const val = (r) => (r.value == null ? '<span class="badge plan tag">Unavailable</span>' : esc(r.value));
  const bar = (r) => (r.pct != null ? `<span class="rm-bar" role="img" aria-label="${r.pct} percent used"><span style="width:${r.pct}%" class="${r.pct >= 90 ? "hi" : ""}"></span></span>` : "");
  const sect = (x) => `<h3>${esc(x.title)}</h3><dl class="kv small inv-kv">${x.rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${val(r)}${bar(r)}${r.source ? `<small>from <span class="mono">${esc(r.source)}</span></small>` : ""}${r.note ? `<small>${esc(r.note)}</small>` : ""}</dd>`).join("")}</dl>`;
  return `<section class="card" id="rm-system"><div class="card-head"><h2>System</h2><button class="btn" type="button" id="sy-refresh">${ic("refresh")}Refresh</button></div>
    <p class="note">Read from ${esc(h.name)}'s own commands at ${esc(when(s.at))}. Nothing is shown that the host did not report.</p>
    ${s.sections.map(sect).join("")}</section>`;
}

function commandsHtml(h) {
  const o = v.output[h.id];
  const rows = commands().map((c) => {
    const r = riskOf(c.command);
    return `<div class="lrow rm-cmd" id="cmd-${esc(c.id)}">${ic("cmd")}<strong>${esc(c.name)}</strong>
      <button class="btn" type="button" data-run="${esc(c.id)}">${ic("play")}Run</button>
      <small><span class="mono">${esc(c.command)}</span>${r ? ' · <span class="badge warn">Asks first</span>' : ""}</small></div>`;
  }).join("");
  const out = o ? `<section class="card" id="rm-output"><div class="card-head"><h2>${esc(o.name)}</h2><span class="badge ${o.code === 0 ? "good" : "bad"}">Exit ${o.code}</span></div>
      <p class="small mono">${esc(o.command)} · ${o.ms} ms · ${esc(when(o.at))}</p><pre class="term out">${esc(o.text)}</pre></section>` : "";
  return `<section class="card" id="rm-commands"><div class="card-head"><h2>Commands</h2><button class="btn" type="button" id="cm-add">${ic("add")}Add command</button></div>
    <p class="note">Runs on ${esc(h.name)} only. Any command that deletes, stops, restarts or changes something asks before it runs.</p>
    <div class="inv-rows">${rows}</div></section>${out}`;
}

function historyHtml(h) {
  const list = data().history.filter((x) => x.hostId === h.id).sort((a, b) => b.at - a.at);
  const tone = (r) => (r === "Connected" || r.startsWith("Done") ? "good" : r.startsWith("Key changed") ? "bad" : "warn");
  const rows = list.map((x) => `<div class="lrow rm-hist">${ic(x.what === "Terminal" ? "term" : x.what === "Files" ? "folder" : x.what === "System" ? "sys" : "cmd")}<strong>${esc(x.what)}</strong><span class="badge ${tone(x.result)}">${esc(x.result)}</span>
    <small>${esc(when(x.at))}${x.ms ? ` · ${esc(dur(x.ms))}` : ""}${x.detail ? ` · <span class="mono">${esc(x.detail)}</span>` : ""}</small></div>`).join("");
  return `<section class="card" id="rm-history"><div class="card-head"><h2>History</h2><span class="badge info">${plural(list.length, "entry", "entries")}</span></div>
    <p class="note">Kept on this device. Command output is not kept, only what ran and its result.</p>
    <div class="inv-rows">${rows || '<p class="note">Nothing yet.</p>'}</div></section>`;
}

const dur = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);

/** Commands that delete, stop, restart or change something ask first. (Moves to the WASM core in the build.) */
export function riskOf(cmd) {
  const c = ` ${String(cmd).toLowerCase()} `;
  const words = ["rm ", "rmdir", "mv ", "dd ", "mkfs", "shutdown", "reboot", "poweroff", "halt", "kill", "systemctl stop", "systemctl restart", "systemctl disable",
    "service ", "chmod", "chown", "truncate", "apt ", "apt-get", "dnf ", "yum ", "pacman", "> ", "tee ", "sed -i", "userdel", "passwd", "iptables", "ufw "];
  return words.some((w) => c.includes(` ${w}`) || (w.startsWith(">") && c.includes(w)));
}

function menuHtml() {
  if (v.menu === "sort") {
    return `<div class="pop" id="sort-menu" role="menu">${SORTS.map(([k, label, how]) =>
      `<button type="button" role="menuitemradio" aria-checked="${v.sort === k}" data-sort="${k}">${v.sort === k ? ic("check") : ic("sort")}<strong>${label}</strong><small>${how}</small></button>`).join("")}</div>`;
  }
  if (v.menu === "exp") {
    return `<div class="pop" id="exp-menu" role="menu">
      <button type="button" role="menuitem" id="exp-hosts">${ic("file")}<strong>Export hosts (JSON)</strong><small>Names, addresses, users and trusted keys. No passwords or keys.</small></button>
      <button type="button" role="menuitem" id="exp-csv">${ic("file")}<strong>Export history as CSV</strong><small>Every connection, for a spreadsheet</small></button>
      <button type="button" role="menuitem" id="exp-html">${ic("file")}<strong>Export history as HTML</strong><small>A table that opens anywhere</small></button>
      <hr><button type="button" role="menuitem" id="rm-import">${ic("upload")}<strong>Import hosts…</strong><small>A hosts file exported from this app</small></button></div>`;
  }
  if (v.menu === "host") {
    return `<div class="pop" id="host-menu" role="menu">
      <button type="button" role="menuitem" id="hm-edit">${ic("edit")}<strong>Edit</strong><small>Name, address, user and login</small></button>
      <button type="button" role="menuitem" id="hm-key">${ic("shield")}<strong>Show host key</strong><small>The fingerprint you trusted</small></button>
      <button type="button" role="menuitem" id="hm-inventory">${ic("list")}<strong>Open in Inventory</strong><small>This device's record</small></button>
      <button type="button" role="menuitem" id="hm-diagnose">${ic("pulse")}<strong>Diagnose</strong><small>Ping and port checks</small></button>
      <hr><button type="button" role="menuitem" id="hm-delete">${ic("trash")}<strong>Delete host…</strong><small>Its saved login and history</small></button></div>`;
  }
  if (v.menu?.file != null) {
    const x = v.files[v.hostId]?.items[v.menu.file];
    if (!x) return "";
    return `<div class="pop" id="file-menu" role="menu"><h3 class="mono">${esc(x.name)}</h3>
      ${x.dir ? `<button type="button" role="menuitem" id="fl-open">${ic("folder")}<strong>Open</strong><small>Show what is inside</small></button>`
        : `<button type="button" role="menuitem" id="fl-download">${ic("download")}<strong>Download</strong><small>Save a copy on this device</small></button>`}
      <button type="button" role="menuitem" id="fl-rename">${ic("edit")}<strong>Rename…</strong><small>Asks before replacing a file</small></button>
      <button type="button" role="menuitem" id="fl-move">${ic("move")}<strong>Move…</strong><small>To another folder on ${esc(hostById(v.hostId)?.name ?? "the host")}</small></button>
      <hr><button type="button" role="menuitem" id="fl-delete">${ic("trash")}<strong>Delete…</strong><small>Asks first. Cannot be undone.</small></button></div>`;
  }
  return "";
}

// --------------------------------------------------------------- render

function noSsh() {
  return `<section class="card" id="rm-nossh"><h2>Remote administration needs the app or a server</h2>
    <p>A web browser cannot open SSH connections by itself. Use the Android app, pair this page with a phone server, or start the local agent on a computer.</p></section>`;
}

function render() {
  if (!v.root) return;
  const w = where();
  if (!w) { v.root.innerHTML = noSsh(); return; }
  const h = v.hostId ? hostById(v.hostId) : null;
  if (v.hostId && !h) v.hostId = null;
  const wide = innerWidth >= WIDE;
  const left = `${viaHtml(w)}${hostsControls()}${hostsHtml()}`;
  let right = "";
  if (v.form) right = formHtml(w);
  else if (h) right = hostHead(h) + { terminal: terminalHtml, files: filesHtml, system: systemHtml, commands: commandsHtml, history: historyHtml }[v.tab](h);
  v.root.innerHTML = wide
    ? `<div class="rm-split"><div class="tab3-main">${left}</div><div class="tab3-main" id="rm-right">${right || '<section class="card"><p class="note">Pick a host, or add one.</p></section>'}</div></div>`
    : right ? `<div class="tab3-main">${h && !v.form ? `<button class="link-btn" type="button" id="rm-back">← All hosts</button>` : ""}${right}</div>` : `<div class="tab3-main">${left}</div>`;
  v.root.classList.toggle("wide", wide);
  if (v.menu) { v.root.insertAdjacentHTML("beforeend", menuHtml()); placeMenu(); }
  if (v.hostId) v.root.querySelector(`[data-host="${CSS.escape(v.hostId)}"]`)?.classList.add("sel");
}

function placeMenu() {
  const m = v.root.querySelector(".pop");
  const btn = v.menu?.file != null ? v.root.querySelector(`[data-file="${v.menu.file}"]`) : $({ sort: "rm-sort", exp: "rm-export", host: "rm-host-menu" }[v.menu]);
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  const below = innerHeight - r.bottom;
  if (below < 300 && r.top > below) m.style.bottom = `${innerHeight - r.top + 6}px`;
  else m.style.top = `${r.bottom + 6}px`;
  m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
}

// --------------------------------------------------------------- dialogs

function dialog(html, wire) {
  document.querySelector("#rm-dialog")?.remove();
  const d = document.createElement("dialog");
  d.id = "rm-dialog";
  d.innerHTML = html;
  document.body.append(d);
  d.addEventListener("close", () => d.remove());
  wire?.(d);
  d.showModal();
  return d;
}

/** First connection: show the host's key and ask before trusting it. */
export function trustDialog(h, key, onTrust) {
  return dialog(`<form method="dialog" class="dlg" id="trust-dialog"><h2>${ic("shield")} First connection to ${esc(h.name)}</h2>
    <p class="mt-8">This app has not seen <span class="mono">${esc(h.address)}</span> before. Check that this fingerprint is the host's own before you trust it.</p>
    <dl class="kv small mt-12 rm-fpkv"><dt>Key type</dt><dd>${esc(key.type)}</dd><dt>Fingerprint</dt><dd class="mono rm-fp">${esc(key.sha256)}</dd></dl>
    <p class="note mt-8">On the host, this shows its fingerprint:</p><pre class="rm-pub mono">ssh-keygen -lf /etc/ssh/ssh_host_${esc(key.type.toLowerCase())}_key.pub</pre>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="tr-ok">Trust and connect</button><button class="btn" type="button" id="tr-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#tr-cancel").onclick = () => d.close();
    d.querySelector("#tr-ok").onclick = () => { d.close(); onTrust?.(); };
  });
}

/** The host's key is not the one trusted: stop, with Do not connect as the default. */
export function changedDialog(h, key) {
  return dialog(`<form method="dialog" class="dlg danger-dlg" id="changed-dialog"><h2 class="bad">${ic("warn")} Warning: ${esc(h.name)}'s host key changed</h2>
    <p class="mt-8"><strong>The connection was stopped.</strong> The host at <span class="mono">${esc(h.address)}</span> answered with a different key from the one you trusted.</p>
    <p class="mt-8">This happens when the host was reinstalled or its SSH server was set up again. It can also mean another device is pretending to be it. Nothing was sent: no password and no key.</p>
    <dl class="kv small mt-12 rm-fpkv"><dt>Trusted</dt><dd class="mono rm-fp">${esc(h.hostKey?.type)} ${esc(h.hostKey?.sha256)}<small>since ${esc(when(h.hostKey?.trustedAt))}</small></dd>
      <dt>Now</dt><dd class="mono rm-fp bad">${esc(key.type)} ${esc(key.sha256)}</dd></dl>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="ch-stop" autofocus>Do not connect</button><button class="btn danger" type="button" id="ch-replace">Replace the saved key…</button></div></form>`, (d) => {
    d.querySelector("#ch-stop").onclick = () => d.close();
  });
}

/** Anything that deletes, replaces, stops or restarts asks first. */
export function confirmDialog({ title, body, ok, mono }) {
  return dialog(`<form method="dialog" class="dlg" id="confirm-dialog"><h2>${esc(title)}</h2>
    <p class="mt-8">${esc(body)}</p>${mono ? `<pre class="rm-pub mono mt-8">${esc(mono)}</pre>` : ""}
    <div class="buttons mt-12"><button class="btn danger" type="button" id="cf-ok">${esc(ok)}</button><button class="btn" type="button" id="cf-cancel" autofocus>Cancel</button></div></form>`, (d) => {
    d.querySelector("#cf-cancel").onclick = () => d.close();
    d.querySelector("#cf-ok").onclick = () => d.close();
  });
}

/** Asked when the password is not remembered (always, through a computer agent). */
export function passwordDialog(h, w) {
  return dialog(`<form method="dialog" class="dlg" id="password-dialog"><h2>${ic("lock")} Password for ${esc(h.user)}@${esc(h.name)}</h2>
    <div class="field mt-12"><label for="pw-pass">Password</label><input id="pw-pass" type="password" autocomplete="off"></div>
    <p class="note mt-8">${esc(w.askNote)}</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="pw-ok">Connect</button><button class="btn" type="button" id="pw-cancel">Cancel</button></div></form>`, (d) => {
    d.querySelector("#pw-cancel").onclick = () => d.close();
  });
}

// ---------------------------------------------------------------- actions

function openHost(id) {
  scrollTo(0, 0);
  v.hostId = id;
  v.form = null;
  v.menu = null;
  v.tab = "terminal";
  render();
}

function newForm(w) {
  return { name: "", address: "", port: "22", user: "", login: w.logins[0][0], keyId: w.keys?.[0]?.id ?? null, remember: false };
}

function onClick(e) {
  const b = e.target.closest("button, a.btn");
  const menuBtn = ["rm-sort", "rm-export", "rm-host-menu"].includes(b?.id) || b?.dataset.file != null;
  if (v.menu && !e.target.closest(".pop") && !menuBtn) { v.menu = null; render(); if (!b) return; }
  if (!b || b.disabled) return;
  const w = where();
  if (b.dataset.host) return openHost(b.dataset.host);
  if (b.dataset.sort) { v.sort = b.dataset.sort; v.menu = null; return render(); }
  if (b.dataset.file != null) { v.menu = v.menu?.file === Number(b.dataset.file) ? null : { file: Number(b.dataset.file) }; return render(); }
  if (b.id?.startsWith("tab-")) { v.tab = b.id.slice(4); v.menu = null; return render(); }
  const toggle = (m) => { v.menu = v.menu === m ? null : m; render(); };
  switch (b.id) {
    case "rm-add": v.form = newForm(w); v.hostId = null; scrollTo(0, 0); return render();
    case "rm-sort": return toggle("sort");
    case "rm-export": return toggle("exp");
    case "rm-host-menu": return toggle("host");
    case "rm-back": v.hostId = null; render(); return scrollTo(0, 0);
    case "fm-close": case "fm-cancel": v.form = null; return render();
    case "rm-smaller": v.textSize = Math.max(11, v.textSize - 1); return render();
    case "rm-bigger": v.textSize = Math.min(24, v.textSize + 1); return render();
    case "hm-edit": { const h = hostById(v.hostId); v.menu = null; v.form = { ...h, port: String(h.port) }; return render(); }
    case "fl-delete": {
      const x = v.files[v.hostId]?.items[v.menu.file];
      v.menu = null; render();
      return confirmDialog({ title: `Delete ${x.name}?`, body: `Deletes it from ${hostById(v.hostId).name}. This cannot be undone.`, ok: "Delete", mono: `${v.files[v.hostId].path}/${x.name}` });
    }
    default:
  }
  if (b.dataset.run) {
    const c = commands().find((x) => x.id === b.dataset.run);
    if (c && riskOf(c.command)) return confirmDialog({ title: `Run ${c.name}?`, body: `This command can stop, restart, delete or change something on ${hostById(v.hostId).name}.`, ok: "Run", mono: c.command });
  }
}

function onChange(e) {
  const id = e.target.id;
  const f = v.form;
  if (!f) return;
  if (id === "fm-login") { f.login = e.target.value; return render(); }
  if (id === "fm-pick" && e.target.value) { f.address = e.target.value; return render(); }
  if (id === "fm-remember") f.remember = e.target.checked;
  if (id === "fm-key") { f.keyId = e.target.value; return render(); }
}

function onInput(e) {
  if (e.target.id === "rm-search") { v.text = e.target.value; const b = $("rm-hosts"); if (b) b.outerHTML = hostsHtml(); }
  const f = v.form;
  if (f) {
    const k = { "fm-name": "name", "fm-address": "address", "fm-port": "port", "fm-user": "user", "fm-pass": "password" }[e.target.id];
    if (k) f[k] = e.target.value;
  }
}

function onKey(e) {
  if (!v.root || e.key !== "Escape" || document.querySelector("#rm-dialog")) return;
  if (v.menu) { v.menu = null; render(); }
}

let resizeTimer = null;
function onResize() { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 150); }

/** Open a host from Inventory or Topology: #/m/remote?ip=… (an existing host, or the Add host form with the address filled in). */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const ip = q.get("ip");
  if (!ip) return;
  const h = data().hosts.find((x) => x.address === ip);
  if (h) { v.hostId = h.id; v.form = null; return; }
  const w = where();
  if (w) v.form = { ...newForm(w), address: ip, name: q.get("name") ?? "" };
}

export function mountRemote(main) {
  v.root = main;
  v.menu = null;
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = onInput;
  document.addEventListener("keydown", onKey);
  addEventListener("resize", onResize);
  readLink();
  render();
}

export function unmountRemote() {
  if (!v.root) return;
  v.root.classList.remove("wide");
  document.removeEventListener("keydown", onKey);
  removeEventListener("resize", onResize);
  document.querySelector("#rm-dialog")?.remove();
  v.root = null;
}

// For the mock-ups and tests: the screen's state and a redraw.
export const remoteState = v;
export const remoteRender = render;
