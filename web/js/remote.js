// Module 5, Remote Administration: the screen. Saved hosts (name, address,
// port, user name, how to log in, the trusted host key) are kept on this
// device. Passwords and private keys are never kept by the page: the Android
// app keeps them encrypted with the Android key store, a page paired with the
// phone server reaches them only through that server, and the computer agent
// keeps none (it uses that computer's own SSH keys and asks for a password).
//
// The WASM core checks hosts, spots commands that delete, stop, restart or
// change something (those ask first), runs the terminal screen, and reads
// system information and file lists. The host makes the SSH connection
// (app.host.remote) and checks the host key before any login.
import { app, esc, connectAgent, pairLan } from "./app.js";
import { svgIcon } from "./icons.js";
import { store } from "./store.js";
import { APP_VERSION } from "./version.js";

const I = {
  add: "M12 5v14M5 12h14",
  search: "M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15zM16 16l5 5",
  sort: "M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4",
  share: "M12 15V3M7 8l5-5 5 5M5 12v9h14v-9",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  folder: "M3 6h7l2 2h9v11H3z",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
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
  pulse: "M3 12h4l3-8 4 16 3-8h4",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
};
const ic = (k) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${I[k] ?? I.file}"/></svg>`;
const TABS = [["terminal", "Terminal", "term"], ["files", "Files", "folder"], ["system", "System", "sys"], ["commands", "Commands", "cmd"], ["history", "History", "hist"]];
const SORTS = [["name", "Name", "A to Z"], ["last", "Last connected", "Newest first"]];
const WIDE = 840;
const KEY = "netadmin.v1.remote";
const MAX_HISTORY = 300;
const SCROLLBACK = 1000;

/** Error codes from the hosts, in plain words. */
const ERRORS = {
  not_local: "Only devices on your local network can be reached (private, link-local or loopback addresses).",
  bad_host: "This host's details are not valid. Edit it.", bad_port: "The port must be from 1 to 65535.", bad_user: "The user name is not valid.",
  bad_login: "This way of logging in is not available here. Edit the host and pick another.",
  not_trusted: "The host key is not trusted yet.", key_changed: "The host key changed, so the connection was stopped.",
  auth_failed: "The host refused the login: wrong user name, password or key.", password_needed: "A password is needed.",
  key_missing: "The SSH key for this host is not on this device any more. Edit the host and pick a key.",
  refused: "The host refused the connection: is an SSH server running on that port?",
  no_answer: "No answer from the host. Check that it is on and on this network.",
  no_ssh: "This computer has no ssh program. Install OpenSSH (on Windows: Settings, Optional features, OpenSSH Client).",
  not_found: "Not found on the host.", denied: "The host does not allow that (permission denied).",
  too_large: "Files over 16 MB are not sent here.", remote_off: "Remote administration is off on the phone server. Turn it on in the app's menu, Phone server.",
  remote_needs_pairing: "Remote administration works only through a paired phone server. Pair this page with the phone's network address (Allow other devices on this network), even on the same phone.",
  not_paired: "This browser is not paired with the phone server.", closed: "The connection closed.", too_many: "Too many terminals are open. Close one first.",
  bad_key: "That is not a private key file this app can read.", passphrase_needed: "This key has a passphrase.", wrong_passphrase: "That passphrase is not right.",
  bad_path: "That path is not valid.", bad_command: "Enter a command.", failed: "The host could not do that.",
};
const say = (r) => ERRORS[r?.error] ?? (r?.error ? `It did not work (${r.error}).` : "It did not work.");

// Kept for the life of the page.
const v = {
  root: null,
  w: null, // what the host can do: {via, canRemember, keys, logins, ...}
  text: "",
  sort: "name",
  menu: null, // "sort" | "exp" | "host" | {file}
  hostId: null,
  tab: "terminal",
  form: null,
  message: null,
  conn: {}, // hostId -> {state, sid, termId, since, error}
  term: {}, // hostId -> {scroll: [rows], view}
  files: {}, // hostId -> {path, items, busy, error}
  sys: {}, // hostId -> {at, sections, note, busy, error}
  output: {}, // hostId -> {name, command, code, ms, at, text, busy}
  pw: {}, // hostId -> a password typed for this visit (not kept anywhere)
  verified: {}, // hostId -> host key checked this visit
  textSize: 14,
  ctrl: false,
};

const $ = (id) => v.root?.querySelector(`#${id}`) ?? document.getElementById(id);
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "Never");
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const core = (op, arg) => app.core.call(op, arg);
const newId = (p) => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e8).toString(36)}`;

// --------------------------------------------------------------- the data

/** Saved hosts, commands and history on this device: no passwords, no private keys. */
export const remoteStore = {
  read() {
    try { const r = JSON.parse(localStorage.getItem(KEY)); if (r && Array.isArray(r.hosts)) return { history: [], commands: null, ...r }; } catch { /* nothing saved */ }
    return { hosts: [], commands: null, history: [] };
  },
  write(r) { try { localStorage.setItem(KEY, JSON.stringify({ ...r, history: (r.history ?? []).slice(0, MAX_HISTORY) })); return true; } catch { return false; } },
};
const data = () => remoteStore.read();
const hostById = (id) => data().hosts.find((h) => h.id === id) ?? null;
function updateHost(id, patch) {
  const d = data();
  const h = d.hosts.find((x) => x.id === id);
  if (!h) return null;
  Object.assign(h, patch);
  remoteStore.write(d);
  return h;
}
function addHistory(hostId, what, result, extra = {}) {
  const d = data();
  d.history = [{ at: Date.now(), hostId, what, result, ...extra }, ...(d.history ?? [])];
  remoteStore.write(d);
}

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

/** What the host sends for a saved host: the details only (never a password). */
const wire = (h) => ({ id: h.id, address: h.address, port: Number(h.port), user: h.user, login: h.login, keyId: h.keyId ?? undefined });
const auth = (h) => (v.pw[h.id] ? { password: v.pw[h.id] } : {});
const remote = () => app.host.remote;

// ------------------------------------------------------- host description

function viaText() {
  const w = v.w;
  if (!w?.ok) return "";
  if (w.via === "direct") return "";
  if (w.via === "phone") return `Phone server at ${(app.host.base ?? "").replace(/^https:\/\//, "")} (paired)`;
  return "Computer agent on this computer";
}
function secretsNote() {
  const w = v.w;
  if (w?.via === "phone") return "Passwords and keys stay in the app on the phone, encrypted with Android's key store. This browser keeps only names, addresses and user names.";
  if (w?.via === "agent") return "The agent keeps no passwords. It uses this computer's own ssh and sftp programs and the SSH keys already on it.";
  return "";
}
const LOGIN_LABEL = { password: "Password", key: "SSH key", agentKeys: "Computer's keys" };
function loginOptions() {
  const w = v.w;
  if (w?.via === "agent") return [["agentKeys", "This computer's SSH keys"], ["password", "Password, asked each time"]];
  if (w?.via === "phone") return [["password", "Password"], ["key", "SSH key on the phone"]];
  return [["password", "Password"], ["key", "SSH key on this phone"]];
}

// ---------------------------------------------------------------- pieces

function viaHtml() {
  if (app.host.kind === "android" || !v.w?.ok) return "";
  const opts = [`<option value="current" selected>${esc(viaText())}</option>`];
  if (app.host.lan) opts.push('<option value="agent">Computer agent on this computer</option>');
  opts.push('<option value="pair">Pair with a phone server…</option>');
  return `<div class="field"><label for="rm-via">Connect through</label><select id="rm-via">${opts.join("")}</select></div>
    <p class="note" id="rm-secrets">${esc(secretsNote())}</p>`;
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

function hostRow(h) {
  const trusted = h.hostKey ? '<span class="badge good">Key trusted</span>' : '<span class="badge plan">Not connected yet</span>';
  return `<button type="button" class="lrow rm-row" data-host="${esc(h.id)}" id="rm-${esc(h.id)}">${ic("term")}<strong>${esc(h.name)}</strong>${trusted}
    <small><span class="mono">${esc(h.user)}@${esc(h.address)}:${h.port}</span> · ${LOGIN_LABEL[h.login] ?? "Password"} · last connected ${esc(when(h.lastConnected))}</small></button>`;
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

function formHtml() {
  const f = v.form;
  const inv = store.inventory();
  const devices = (inv?.devices ?? []).filter((x) => x.ip && x.ip !== "Unknown").slice(0, 60);
  const addrOpts = [`<option value="">Type an address below</option>`].concat(devices.map((x) =>
    `<option value="${esc(x.ip)}"${x.ip === f.address ? " selected" : ""}>${esc(x.label || x.hostname || x.ip)} · ${esc(x.ip)}</option>`)).join("");
  const logins = loginOptions().map(([k, label]) => `<option value="${k}"${f.login === k ? " selected" : ""}>${esc(label)}</option>`).join("");
  const w = v.w ?? {};
  const err = (field) => (f.errors?.[field] ? `<small class="bad" id="fe-${field}">${esc(f.errors[field])}</small>` : "");
  let login = "";
  if (f.login === "password" && !w.canRemember) {
    login = `<p class="note mt-12">The computer agent keeps no passwords, so you type it each time.</p>`;
  } else if (f.login === "password") {
    login = `<div class="field mt-12"><label for="fm-pass">Password</label><input id="fm-pass" type="password" autocomplete="off" value="${esc(f.password ?? "")}" placeholder="${f.hasPassword ? "Remembered. Type to change it." : "Asked each time if left empty"}"></div>
      <label class="check mt-8" for="fm-remember"><input type="checkbox" id="fm-remember"${f.remember ? " checked" : ""}><span>Remember the password<small class="block muted">${w.via === "phone" ? "Kept encrypted on the phone, never in this browser." : "Kept encrypted with Android's key store on this phone. Never in exports. If unticked, it is asked each time."}</small></span></label>`;
  } else if (f.login === "key") {
    const keys = w.keys ?? [];
    const opts = keys.length ? keys.map((k) => `<option value="${esc(k.id)}"${f.keyId === k.id ? " selected" : ""}>${esc(k.name)} (${esc(k.type)})</option>`).join("") : '<option value="">No key yet: make or import one</option>';
    const k = keys.find((x) => x.id === f.keyId);
    login = `<div class="field mt-12"><label for="fm-key">Key</label><select id="fm-key">${opts}</select>${err("key")}</div>
      <div class="buttons mt-8"><button class="btn" type="button" id="fm-newkey">${ic("key")}Make a new key</button><button class="btn" type="button" id="fm-importkey">${ic("upload")}Import a key file…</button></div>
      ${k ? `<p class="small mt-8"><strong>Public key</strong>, to add to the host's <span class="mono">~/.ssh/authorized_keys</span>:</p><pre class="rm-pub mono" id="fm-pub">${esc(k.publicKey)}</pre>
      <button class="btn" type="button" id="fm-copy">Copy the public key</button>` : ""}
      <p class="note mt-8">${w.via === "phone" ? "The private key stays on the phone. This browser never sees it." : "The private key never leaves this phone. It is encrypted with Android's key store."}</p>`;
  } else if (f.login === "agentKeys") {
    login = `<p class="note mt-12">The agent logs in with the SSH keys already on this computer (in <span class="mono">~/.ssh</span> or its SSH agent). Nothing is saved by this app.</p>`;
  }
  return `<section class="card" id="rm-form"><div class="card-head"><h2>${f.isNew ? "Add host" : `Edit ${esc(f.name)}`}</h2><button class="icon-btn" type="button" id="fm-close" aria-label="Close without saving">${svgIcon("close")}</button></div>
    <div class="field mt-8"><label for="fm-name">Name</label><input id="fm-name" class="text" value="${esc(f.name)}" maxlength="60" placeholder="For example: NAS"${f.errors?.name ? ' aria-invalid="true"' : ""}>${err("name")}</div>
    <div class="field mt-12"><label for="fm-pick">Device from your inventory</label><select id="fm-pick">${addrOpts}</select></div>
    <div class="row mt-12"><div class="field"><label for="fm-address">Address</label><input id="fm-address" value="${esc(f.address)}" placeholder="192.168.1.31" inputmode="decimal"${f.errors?.address ? ' aria-invalid="true"' : ""}>${err("address")}</div>
      <div class="field rm-port"><label for="fm-port">Port</label><input id="fm-port" value="${esc(f.port)}" inputmode="numeric"${f.errors?.port ? ' aria-invalid="true"' : ""}>${err("port")}</div></div>
    <div class="field mt-12"><label for="fm-user">User name</label><input id="fm-user" value="${esc(f.user)}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="admin"${f.errors?.user ? ' aria-invalid="true"' : ""}>${err("user")}</div>
    <div class="field mt-12"><label for="fm-login">Login</label><select id="fm-login">${logins}</select></div>
    ${login}
    <p id="fm-result" class="note${f.result?.tone ? ` ${f.result.tone}` : ""}" role="status">${esc(f.result?.text ?? "")}</p>
    <div class="buttons mt-12"><button class="btn primary" type="button" id="fm-save"${f.busy ? " disabled" : ""}>Save</button><button class="btn" type="button" id="fm-test"${f.busy ? " disabled" : ""}>Test connection</button><button class="btn" type="button" id="fm-cancel">Cancel</button></div>
  </section>`;
}

function hostHead(h) {
  const c = v.conn[h.id];
  const on = c?.state === "connected";
  const word = on ? "Connected" : c?.state === "connecting" ? "Connecting…" : "Not connected";
  return `<section class="card${v.tab === "terminal" ? " on-term" : ""}" id="rm-host"><div class="card-head"><h2 id="host-title">${esc(h.name)}</h2>
      <span class="buttons"><span class="badge ${on ? "good" : c?.state === "connecting" ? "warn" : "plan"}" id="rm-state">${word}</span>
      <button class="icon-btn" type="button" id="rm-host-menu" aria-haspopup="menu" aria-expanded="${v.menu === "host"}" aria-label="More for this host">${svgIcon("dots")}</button></span></div>
    <p class="mono rm-addr">${esc(h.user)}@${esc(h.address)}:${h.port}</p>
    ${h.hostKey ? `<p class="small rm-keyline">${ic("shield")} <strong>${esc(h.hostKey.type)}</strong> host key trusted</p>` : '<p class="small rm-keyline">Host key not trusted yet: it is shown the first time you connect.</p>'}
    <div class="rm-tabs" role="tablist">${TABS.map(([k, label, icon]) => `<button type="button" role="tab" id="tab-${k}" aria-selected="${v.tab === k}">${ic(icon)}<span>${label}</span></button>`).join("")}</div>
  </section>`;
}

/** Terminal rows ([[text, classes], ...]); every character is escaped. */
function rowHtml(row, cursorX = -1) {
  let out = "";
  let x = 0;
  for (const [t, c] of row) {
    const chars = [...t];
    if (cursorX >= x && cursorX < x + chars.length) {
      const i = cursorX - x;
      const seg = (s) => (s ? (c ? `<span class="${esc(c)}">${esc(s)}</span>` : esc(s)) : "");
      out += seg(chars.slice(0, i).join("")) + `<span class="cursor">${esc(chars[i])}</span>` + seg(chars.slice(i + 1).join(""));
    } else out += c ? `<span class="${esc(c)}">${esc(t)}</span>` : esc(t);
    x += chars.length;
  }
  if (cursorX >= x) out += " ".repeat(cursorX - x) + '<span class="cursor"> </span>';
  return out;
}
function screenHtml(h) {
  const t = v.term[h.id];
  if (!t?.view) return "";
  const cur = t.view.cursor;
  const lines = (t.view.alt ? [] : t.scroll.map((r) => rowHtml(r))).concat(t.view.screen.map((r, y) => rowHtml(r, cur.visible && y === cur.y ? cur.x : -1)));
  // Drop blank rows under the cursor so the prompt sits at the bottom of what is shown.
  let end = lines.length;
  const lastUsed = t.view.alt ? t.view.screen.length : Math.max(cur.y + 1, ...t.view.screen.map((r, y) => (r.length ? y + 1 : 0)));
  end = (t.view.alt ? 0 : t.scroll.length) + lastUsed;
  return lines.slice(0, end).join("\n");
}

function terminalHtml(h) {
  const c = v.conn[h.id];
  if (c?.state !== "connected") {
    return `<section class="card" id="rm-term">${c?.error ? `<p class="note bad" id="rm-term-error">${esc(c.error)}</p>` : "<p>Not connected.</p>"}
      <div class="buttons"><button class="btn primary" type="button" id="rm-connect"${c?.state === "connecting" ? " disabled" : ""}>${ic("plug")}${c?.state === "connecting" ? "Connecting…" : "Connect"}</button></div></section>`;
  }
  const keys = ["Esc", "Tab", "Ctrl", "↑", "↓", "←", "→", "|", "/", "-"];
  return `<section class="card rm-termcard" id="rm-term">
    <div class="rm-termbar"><span class="small">Text size</span><button class="btn sq" type="button" id="rm-smaller" aria-label="Smaller text">−</button><button class="btn sq" type="button" id="rm-bigger" aria-label="Bigger text">+</button>
      <button class="btn danger" type="button" id="rm-disconnect">Disconnect</button></div>
    <div class="rm-screenwrap"><pre class="term" id="rm-screen" tabindex="0" aria-label="Terminal for ${esc(h.name)}. Tap to type.">${screenHtml(h)}</pre>
      <textarea id="rm-input" class="rm-input" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="Type into the terminal"></textarea></div>
    <div class="rm-keys" aria-label="Extra keys">${keys.map((k) => `<button type="button" class="key${k === "Ctrl" && v.ctrl ? " on" : ""}" data-key="${esc(k)}"${k === "Ctrl" ? ` aria-pressed="${v.ctrl}"` : ""}>${esc(k)}</button>`).join("")}</div>
  </section>`;
}

function filesHtml(h) {
  const f = v.files[h.id];
  if (!f || (!f.items && !f.error)) return `<section class="card" id="rm-files"><p class="note">${f?.busy ? "Reading the folder…" : "Connect to see the files."}</p>${f?.busy ? "" : `<div class="buttons"><button class="btn primary" type="button" id="fl-load">${ic("plug")}Connect</button></div>`}</section>`;
  const rows = (f.items ?? []).map((x, i) => `<div class="lrow rm-file" id="file-${i}">${ic(x.dir ? "folder" : x.link ? "link" : "file")}${x.dir ? `<button type="button" class="link-btn mono rm-open" data-open="${i}">${esc(x.name)}</button>` : `<strong class="mono">${esc(x.name)}</strong>`}
      <button class="icon-btn" type="button" data-file="${i}" aria-label="More for ${esc(x.name)}" aria-haspopup="menu">${svgIcon("dots")}</button>
      <small>${x.dir ? "Folder" : esc(x.size ?? "")} · ${esc(x.date)} · <span class="mono">${esc(x.mode)}</span>${x.target ? ` · to <span class="mono">${esc(x.target)}</span>` : ""}</small></div>`).join("");
  return `<section class="card" id="rm-files">
    <div class="row rm-path"><button class="btn sq" type="button" id="fl-up" aria-label="Up one folder"${f.path === "/" || f.busy ? " disabled" : ""}>${ic("up")}</button><span class="mono rm-pathtext" id="fl-path">${esc(f.path)}</span><button class="btn sq" type="button" id="fl-refresh" aria-label="Refresh"${f.busy ? " disabled" : ""}>${ic("refresh")}</button></div>
    <div class="buttons mt-8"><button class="btn" type="button" id="fl-upload"${f.busy ? " disabled" : ""}>${ic("upload")}Upload</button><button class="btn" type="button" id="fl-mkdir"${f.busy ? " disabled" : ""}>${ic("folder")}New folder</button></div>
    <p class="note mt-8${f.error ? " bad" : f.msgTone ? ` ${f.msgTone}` : ""}" id="fl-message" role="status">${esc(f.error ?? f.msg ?? (f.busy ? "Working…" : `${plural(f.items?.length ?? 0, "item")}. Delete and replacing a file always ask first.`))}</p>
    <div class="inv-rows">${rows}</div><input type="file" id="fl-file" hidden></section>`;
}

function systemHtml(h) {
  const s = v.sys[h.id];
  if (!s?.sections) {
    return `<section class="card" id="rm-system"><div class="card-head"><h2>System</h2></div>
      ${s?.error ? `<p class="note bad">${esc(s.error)}</p>` : `<p class="note">${s?.busy ? "Reading…" : "Read the host's operating system, uptime, CPU, memory and disks."}</p>`}
      <div class="buttons"><button class="btn primary" type="button" id="sy-refresh"${s?.busy ? " disabled" : ""}>${ic("refresh")}${s?.busy ? "Reading…" : "Read now"}</button></div></section>`;
  }
  const val = (r) => (r.value == null ? '<span class="badge plan tag">Unavailable</span>' : esc(r.value));
  const bar = (r) => (r.pct != null ? `<span class="rm-bar" role="img" aria-label="${r.pct} percent used"><span data-pct="${Math.max(0, Math.min(100, Number(r.pct) || 0))}" class="${r.pct >= 90 ? "hi" : ""}"></span></span>` : "");
  const sect = (x) => `<h3>${esc(x.title)}</h3><dl class="kv small inv-kv">${x.rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${val(r)}${bar(r)}${r.source ? `<small>from <span class="mono">${esc(r.source)}</span></small>` : ""}${r.note ? `<small>${esc(r.note)}</small>` : ""}</dd>`).join("")}</dl>`;
  return `<section class="card" id="rm-system"><div class="card-head"><h2>System</h2><button class="btn" type="button" id="sy-refresh"${s.busy ? " disabled" : ""}>${ic("refresh")}Refresh</button></div>
    <p class="note">Read from ${esc(h.name)}'s own commands at ${esc(when(s.at))}. Nothing is shown that the host did not report.</p>
    ${s.note ? `<p class="note warn">${esc(s.note)}</p>` : ""}${s.error ? `<p class="note bad">${esc(s.error)}</p>` : ""}
    ${s.sections.map(sect).join("")}</section>`;
}

function commandsHtml(h) {
  const o = v.output[h.id];
  const rows = commands().map((c) => {
    const r = core("rm.risk", { command: c.command });
    return `<div class="lrow rm-cmd" id="cmd-${esc(c.id)}">${ic("cmd")}<button type="button" class="link-btn rm-cmdname" data-edit-cmd="${esc(c.id)}">${esc(c.name)}</button>
      <button class="btn" type="button" data-run="${esc(c.id)}"${o?.busy ? " disabled" : ""}>${ic("play")}Run</button>
      <small><span class="mono">${esc(c.command)}</span>${r.asks ? ' · <span class="badge warn">Asks first</span>' : ""}</small></div>`;
  }).join("");
  const out = o ? `<section class="card" id="rm-output"><div class="card-head"><h2>${esc(o.name)}</h2>${o.busy ? '<span class="badge warn">Running…</span>' : o.error ? '<span class="badge bad">Not run</span>' : `<span class="badge ${o.code === 0 ? "good" : "bad"}">${o.code == null ? "Stopped" : `Exit ${o.code}`}</span>`}</div>
      <p class="small mono">${esc(o.command)}${o.ms != null ? ` · ${o.ms} ms` : ""} · ${esc(when(o.at))}</p>${o.error ? `<p class="note bad">${esc(o.error)}</p>` : `<pre class="term out" id="rm-out">${esc(o.text ?? "")}${o.err ? `<span class="f9">${esc(o.err)}</span>` : ""}</pre>`}
      ${o.timedOut ? '<p class="note warn">Stopped after the time limit; the output so far is shown.</p>' : ""}${o.truncated ? '<p class="note warn">Only the first 2 MB of output are shown.</p>' : ""}</section>` : "";
  return `<section class="card" id="rm-commands"><div class="card-head"><h2>Commands</h2><button class="btn" type="button" id="cm-add">${ic("add")}Add command</button></div>
    <p class="note">Runs on ${esc(h.name)} only. Any command that deletes, stops, restarts or changes something asks before it runs. Tap a name to edit it.</p>
    <div class="inv-rows">${rows}</div></section>${out}`;
}

const dur = (ms) => (ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60000)} min`);
function historyHtml(h) {
  const list = data().history.filter((x) => x.hostId === h.id).sort((a, b) => b.at - a.at);
  const tone = (r) => (r === "Connected" || r.startsWith("Done") ? "good" : r.startsWith("Key changed") ? "bad" : "warn");
  const icon = (w) => (w === "Terminal" ? "term" : w === "Files" ? "folder" : w === "System" ? "sys" : w.startsWith("Host key") ? "shield" : "cmd");
  const rows = list.map((x) => `<div class="lrow rm-hist">${ic(icon(x.what))}<strong>${esc(x.what)}</strong><span class="badge ${tone(x.result)}">${esc(x.result)}</span>
    <small>${esc(when(x.at))}${x.ms ? ` · ${esc(dur(x.ms))}` : ""}${x.detail ? ` · <span class="mono">${esc(x.detail)}</span>` : ""}</small></div>`).join("");
  return `<section class="card" id="rm-history"><div class="card-head"><h2>History</h2><span class="badge info">${plural(list.length, "entry", "entries")}</span></div>
    <p class="note">Kept on this device. Command output is not kept, only what ran and its result.</p>
    <div class="inv-rows">${rows || '<p class="note">Nothing yet.</p>'}</div></section>`;
}

function menuHtml() {
  if (v.menu === "sort") {
    return `<div class="pop" id="sort-menu" role="menu">${SORTS.map(([k, label, how]) =>
      `<button type="button" role="menuitemradio" aria-checked="${v.sort === k}" data-sort="${k}">${v.sort === k ? ic("check") : ic("sort")}<strong>${label}</strong><small>${how}</small></button>`).join("")}</div>`;
  }
  if (v.menu === "exp") {
    const d = data();
    return `<div class="pop" id="exp-menu" role="menu">
      <button type="button" role="menuitem" id="exp-hosts"${d.hosts.length ? "" : " disabled"}>${ic("file")}<strong>Export hosts (JSON)</strong><small>Names, addresses, users and trusted keys. No passwords or keys.</small></button>
      <button type="button" role="menuitem" id="exp-csv"${d.history.length ? "" : " disabled"}>${ic("file")}<strong>Export history as CSV</strong><small>Every connection, for a spreadsheet</small></button>
      <button type="button" role="menuitem" id="exp-html"${d.history.length ? "" : " disabled"}>${ic("file")}<strong>Export history as HTML</strong><small>A table that opens anywhere</small></button>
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
    const x = v.files[v.hostId]?.items?.[v.menu.file];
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
  const err = app.lanError?.text ?? "";
  const why = v.w && !v.w.ok ? say(v.w) : "A web browser cannot open SSH connections by itself.";
  return `<section class="card" id="rm-nossh"><h2>Remote administration needs the app or a server</h2>
    <p>${esc(why)}</p>
    <p class="mt-8">Use the Android app, pair this page with a phone server (in the app: menu, Phone server, Allow other devices and Allow remote administration), or start the local agent on a computer.</p>
    <h3 class="mt-12">Pair with a phone server</h3>
    <div class="row mt-8"><div class="field"><label for="rm-pair-address">Phone's address</label><input id="rm-pair-address" placeholder="192.168.1.37:47124"></div>
      <div class="field rm-port"><label for="rm-pair-code">Code</label><input id="rm-pair-code" inputmode="numeric" maxlength="7" placeholder="123456"></div></div>
    <p class="note bad">${esc(err)}</p>
    <div class="buttons mt-8"><button class="btn primary" type="button" id="rm-pair">Pair</button><button class="btn" type="button" id="rm-agent">Use the computer agent</button></div></section>`;
}

function render() {
  if (!v.root) return;
  if (!app.core) { v.root.innerHTML = `<section class="card"><p class="note">${esc(app.coreError ?? "Loading the WASM core…")}</p></section>`; return; }
  if (!app.host.remote || !v.w?.ok) { v.root.classList.remove("wide"); v.root.innerHTML = noSsh(); return; }
  const h = v.hostId ? hostById(v.hostId) : null;
  if (v.hostId && !h) v.hostId = null;
  const wide = innerWidth >= WIDE;
  const focused = document.activeElement;
  const focusId = focused?.id;
  // A box being typed in keeps its focus and caret through a redraw (a phone's keyboard closes when it loses them).
  const caret = focusId && /^(INPUT|TEXTAREA)$/.test(focused.tagName) && focused.type !== "checkbox" && focused.type !== "file"
    ? { start: focused.selectionStart, end: focused.selectionEnd } : null;
  window.__netadmin && (window.__netadmin.remoteRenders = (window.__netadmin.remoteRenders ?? 0) + 1);
  const left = `${viaHtml()}${hostsControls()}${hostsHtml()}`;
  let right = "";
  if (v.form) right = formHtml();
  else if (h) right = hostHead(h) + { terminal: terminalHtml, files: filesHtml, system: systemHtml, commands: commandsHtml, history: historyHtml }[v.tab](h);
  v.root.innerHTML = wide
    ? `<div class="rm-split"><div class="tab3-main">${left}</div><div class="tab3-main" id="rm-right">${right || '<section class="card"><p class="note">Pick a host, or add one.</p></section>'}</div></div>`
    : right ? `<div class="tab3-main">${h && !v.form ? `<button class="link-btn" type="button" id="rm-back">← All hosts</button>` : ""}${right}</div>` : `<div class="tab3-main">${left}</div>`;
  v.root.classList.toggle("wide", wide);
  // Sizes go through the style object: the page's Content Security Policy refuses style attributes.
  const scr = $("rm-screen");
  if (scr) scr.style.fontSize = `${v.textSize}px`;
  for (const b of v.root.querySelectorAll(".rm-bar [data-pct]")) b.style.width = `${b.dataset.pct}%`;
  v.root.insertAdjacentHTML("beforeend", `<input type="file" id="rm-file" accept=".json,application/json" hidden><input type="file" id="rm-keyfile" hidden>`);
  if (v.menu) { v.root.insertAdjacentHTML("beforeend", menuHtml()); placeMenu(); }
  if (v.hostId) v.root.querySelector(`[data-host="${CSS.escape(v.hostId)}"]`)?.classList.add("sel");
  if (focusId === "rm-input") $("rm-input")?.focus({ preventScroll: true });
  else if (caret) {
    const el = $(focusId);
    if (el && el !== document.activeElement) {
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(caret.start ?? el.value.length, caret.end ?? el.value.length); } catch { /* some input types have no caret */ }
    }
  }
  scrollScreen();
}

function scrollScreen() {
  const s = $("rm-screen");
  if (s) s.scrollTop = s.scrollHeight;
}

/** Only the terminal's screen, so the keyboard and the page stay where they are. */
function renderScreen() {
  const h = hostById(v.hostId);
  const s = $("rm-screen");
  if (!h || !s || v.tab !== "terminal") return render();
  s.innerHTML = screenHtml(h);
  scrollScreen();
}

function placeMenu() {
  const m = v.root.querySelector(".pop");
  const btn = v.menu?.file != null ? v.root.querySelector(`[data-file="${v.menu.file}"]`) : $({ sort: "rm-sort", exp: "rm-export", host: "rm-host-menu" }[v.menu]);
  if (!btn || !m) return;
  const r = btn.getBoundingClientRect();
  const below = innerHeight - r.bottom;
  if (below < 300 && r.top > below) m.style.bottom = `${innerHeight - r.top + 6}px`;
  else m.style.top = `${r.bottom + 6}px`;
  m.style.maxHeight = `${Math.max(240, Math.max(below, r.top) - 16)}px`;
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

/** Ask, and resolve to true (the danger button) or false. */
function confirmAsk({ title, body, ok, mono }) {
  return new Promise((resolve) => {
    let answer = false;
    dialog(`<form method="dialog" class="dlg" id="confirm-dialog"><h2>${esc(title)}</h2>
      <p class="mt-8">${esc(body)}</p>${mono ? `<pre class="rm-pub mono mt-8">${esc(mono)}</pre>` : ""}
      <div class="buttons mt-12"><button class="btn danger" type="button" id="cf-ok">${esc(ok)}</button><button class="btn" type="button" id="cf-cancel" autofocus>Cancel</button></div></form>`, (d) => {
      d.querySelector("#cf-cancel").onclick = () => d.close();
      d.querySelector("#cf-ok").onclick = () => { answer = true; d.close(); };
      d.addEventListener("close", () => resolve(answer));
    });
  });
}

/** One line of text, or null when cancelled. */
function askText({ title, label, value = "", ok = "OK", note = "", mono = true, type = "text" }) {
  return new Promise((resolve) => {
    let answer = null;
    dialog(`<form method="dialog" class="dlg" id="text-dialog"><h2>${esc(title)}</h2>
      <div class="field mt-12"><label for="tx-value">${esc(label)}</label><input id="tx-value" class="${mono ? "" : "text"}" type="${type}" value="${esc(value)}" autocapitalize="off" autocomplete="off" spellcheck="false"></div>
      ${note ? `<p class="note mt-8">${esc(note)}</p>` : ""}
      <div class="buttons mt-12"><button class="btn primary" type="submit" id="tx-ok">${esc(ok)}</button><button class="btn" type="button" id="tx-cancel">Cancel</button></div></form>`, (d) => {
      const i = d.querySelector("#tx-value");
      d.querySelector("#tx-cancel").onclick = () => d.close();
      d.querySelector("form").onsubmit = (e) => { e.preventDefault(); answer = i.value; d.close(); };
      d.addEventListener("close", () => resolve(answer));
      setTimeout(() => { i.focus(); i.select?.(); }, 50);
    });
  });
}

/** First connection: show the host's key and ask before trusting it. Resolves to true when trusted. */
export function trustDialog(h, key) {
  return new Promise((resolve) => {
    let answer = false;
    dialog(`<form method="dialog" class="dlg" id="trust-dialog"><h2>${ic("shield")} First connection to ${esc(h.name)}</h2>
      <p class="mt-8">This app has not seen <span class="mono">${esc(h.address)}</span> before. Check that this fingerprint is the host's own before you trust it.</p>
      <dl class="kv small mt-12 rm-fpkv"><dt>Key type</dt><dd>${esc(key.type)}</dd><dt>Fingerprint</dt><dd class="mono rm-fp">${esc(key.sha256)}</dd></dl>
      <p class="note mt-8">On the host, this shows its fingerprint:</p><pre class="rm-pub mono">ssh-keygen -lf /etc/ssh/ssh_host_${esc(String(key.type).toLowerCase())}_key.pub</pre>
      <div class="buttons mt-12"><button class="btn primary" type="button" id="tr-ok">Trust and connect</button><button class="btn" type="button" id="tr-cancel">Cancel</button></div></form>`, (d) => {
      d.querySelector("#tr-cancel").onclick = () => d.close();
      d.querySelector("#tr-ok").onclick = () => { answer = true; d.close(); };
      d.addEventListener("close", () => resolve(answer));
    });
  });
}

/** The host's key is not the one trusted: stop, with Do not connect as the default. Resolves to true only when the user replaces the key. */
export function changedDialog(h, key, trusted) {
  return new Promise((resolve) => {
    let replace = false;
    const t = trusted ?? h.hostKey ?? {};
    dialog(`<form method="dialog" class="dlg danger-dlg" id="changed-dialog"><h2 class="bad">${ic("warn")} Warning: ${esc(h.name)}'s host key changed</h2>
      <p class="mt-8"><strong>The connection was stopped.</strong> The host at <span class="mono">${esc(h.address)}</span> answered with a different key from the one you trusted.</p>
      <p class="mt-8">This happens when the host was reinstalled or its SSH server was set up again. It can also mean another device is pretending to be it. Nothing was sent: no password and no key.</p>
      <dl class="kv small mt-12 rm-fpkv"><dt>Trusted</dt><dd class="mono rm-fp">${esc(t.type)} ${esc(t.sha256)}<small>since ${esc(when(t.trustedAt))}</small></dd>
        <dt>Now</dt><dd class="mono rm-fp bad">${esc(key.type)} ${esc(key.sha256)}</dd></dl>
      <div class="buttons mt-12"><button class="btn primary" type="button" id="ch-stop" autofocus>Do not connect</button><button class="btn danger" type="button" id="ch-replace">Replace the saved key…</button></div></form>`, (d) => {
      d.querySelector("#ch-stop").onclick = () => d.close();
      d.querySelector("#ch-replace").onclick = () => { replace = true; d.close(); };
      d.addEventListener("close", async () => {
        if (!replace) return resolve(false);
        resolve(await confirmAsk({ title: `Replace ${h.name}'s host key?`, ok: "Replace and connect",
          body: "Only do this if you know why the key changed, for example because you reinstalled the host. From now on the app trusts the new key and refuses the old one.", mono: `${key.type} ${key.sha256}` }));
      });
    });
  });
}

/** Asked when the password is not remembered (always, through a computer agent). Resolves to {password, remember} or null. */
export function passwordDialog(h, wrong = false) {
  return new Promise((resolve) => {
    let answer = null;
    const w = v.w ?? {};
    dialog(`<form method="dialog" class="dlg" id="password-dialog"><h2>${ic("lock")} Password for ${esc(h.user)}@${esc(h.name)}</h2>
      ${wrong ? '<p class="note bad mt-8">The host refused that password. Try again.</p>' : ""}
      <div class="field mt-12"><label for="pw-pass">Password</label><input id="pw-pass" type="password" autocomplete="off"></div>
      ${w.canRemember ? `<label class="check mt-8" for="pw-remember"><input type="checkbox" id="pw-remember"><span>Remember it<small class="block muted">${w.via === "phone" ? "Kept encrypted on the phone." : "Kept encrypted with Android's key store."}</small></span></label>` : ""}
      <p class="note mt-8">${w.via === "agent" ? "Passed once to this computer's ssh program. Not kept by the agent or this browser." : w.via === "phone" ? "Sent to the phone server for this visit only, unless you tick Remember it." : "Used for this visit only, unless you tick Remember it."}</p>
      <div class="buttons mt-12"><button class="btn primary" type="submit" id="pw-ok">Connect</button><button class="btn" type="button" id="pw-cancel">Cancel</button></div></form>`, (d) => {
      const i = d.querySelector("#pw-pass");
      d.querySelector("#pw-cancel").onclick = () => d.close();
      d.querySelector("form").onsubmit = (e) => { e.preventDefault(); if (i.value) answer = { password: i.value, remember: !!d.querySelector("#pw-remember")?.checked }; d.close(); };
      d.addEventListener("close", () => resolve(answer));
      setTimeout(() => i.focus(), 50);
    });
  });
}

function keyDialog(h) {
  const k = h.hostKey;
  dialog(`<form method="dialog" class="dlg" id="hostkey-dialog"><h2>${ic("shield")} ${esc(h.name)}'s host key</h2>
    ${k ? `<dl class="kv small mt-12 rm-fpkv"><dt>Key type</dt><dd>${esc(k.type)}</dd><dt>Fingerprint</dt><dd class="mono rm-fp">${esc(k.sha256)}</dd><dt>Trusted</dt><dd>${esc(when(k.trustedAt))}</dd></dl>
      <p class="note mt-8">Every connection checks that the host shows this key, before any password or key is used.</p>` : '<p class="mt-8">No key trusted yet. It is shown the first time you connect.</p>'}
    <div class="buttons mt-12"><button class="btn primary" type="button" id="hk-close">Close</button></div></form>`, (d) => { d.querySelector("#hk-close").onclick = () => d.close(); });
}

// ---------------------------------------------------------- connecting

/** Check the host key (once per visit), asking to trust a new one. Resolves to true when the key is the trusted one. */
async function verify(h, force = false) {
  if (v.verified[h.id] && !force) return true;
  const p = await remote().call({ op: "probe", host: wire(h) });
  if (!p?.ok) { addHistory(h.id, "Connect", short(p)); throw Object.assign(new Error(say(p)), { r: p }); }
  if (p.state === "same") {
    if (!h.hostKey || h.hostKey.sha256 !== p.key.sha256) updateHost(h.id, { hostKey: { type: p.key.type, sha256: p.key.sha256, trustedAt: p.trusted?.trustedAt ?? Date.now() } });
    v.verified[h.id] = true;
    return true;
  }
  const yes = p.state === "new" ? await trustDialog(h, p.key) : await changedDialog(h, p.key, p.trusted);
  if (p.state === "changed") addHistory(h.id, "Host key", yes ? "Replaced the trusted key" : "Key changed, not connected", { detail: p.key.sha256 });
  if (!yes) return false;
  const t = await remote().call({ op: "trust", host: wire(h), key: p.key });
  if (!t?.ok) throw Object.assign(new Error(say(t)), { r: t });
  updateHost(h.id, { hostKey: { type: t.key.type, sha256: t.key.sha256, trustedAt: t.key.trustedAt ?? Date.now() } });
  if (p.state === "new") addHistory(h.id, "Host key", "Trusted on first connection", { detail: t.key.sha256 });
  v.verified[h.id] = true;
  return true;
}

const short = (r) => ({ auth_failed: "Wrong password or key", key_changed: "Key changed, not connected", no_answer: "No answer", refused: "Refused", not_local: "Not on the local network" }[r?.error] ?? "Did not work");

/**
 * Run one host call with the key check and, when needed, the password
 * question. `fn(auth)` makes the call. Resolves to its answer, or null when
 * the user stopped (cancelled a question).
 */
async function withLogin(h, fn) {
  if (!(await verify(h))) return null;
  let wrong = false;
  for (let tries = 0; tries < 4; tries++) {
    const r = await fn(auth(h));
    if (r?.error === "key_changed") {
      v.verified[h.id] = false;
      if (!(await verify(h, true))) return null;
      continue;
    }
    if (r?.error === "not_trusted") { v.verified[h.id] = false; if (!(await verify(h, true))) return null; continue; }
    const needs = r?.error === "password_needed" || (r?.error === "auth_failed" && h.login === "password" && tries < 3);
    if (!needs) return r;
    if (r.error === "auth_failed") { wrong = true; delete v.pw[h.id]; }
    const p = await passwordDialog(h, wrong);
    if (!p) return null;
    v.pw[h.id] = p.password;
    if (p.remember && v.w?.canRemember) {
      await remote().call({ op: "setPassword", hostId: h.id, password: p.password });
      updateHost(h.id, { remember: true });
    }
  }
  return { ok: false, error: "auth_failed" };
}

function cols() {
  const s = $("rm-screen") ?? v.root;
  const probe = document.createElement("span");
  probe.className = "term";
  probe.style.cssText = `position:absolute;visibility:hidden;padding:0;min-height:0;font-size:${v.textSize}px`;
  probe.textContent = "0".repeat(50);
  document.body.append(probe);
  const cw = probe.getBoundingClientRect().width / 50 || 8;
  const lh = parseFloat(getComputedStyle(probe).lineHeight) || v.textSize * 1.45;
  probe.remove();
  const width = (s?.clientWidth || Math.min(innerWidth - 64, 900)) - 24;
  return { cols: Math.max(20, Math.min(300, Math.floor(width / cw))), rows: Math.max(8, Math.min(60, Math.floor((innerHeight * 0.38) / lh))) };
}

async function connectTerminal(h) {
  const c = (v.conn[h.id] = { state: "connecting" });
  render();
  try {
    const size = cols();
    const termId = core("term.open", size).id;
    v.term[h.id] = { termId, scroll: [], view: core("term.view", { id: termId }) };
    const r = await withLogin(h, (a) => remote().shell({ host: wire(h), auth: a, ...size }, (e) => onShellEvent(h, e)));
    if (!r) { v.conn[h.id] = { state: "off" }; core("term.close", { id: termId }); return render(); }
    if (!r.ok) {
      v.conn[h.id] = { state: "off", error: say(r) };
      addHistory(h.id, "Terminal", short(r));
      core("term.close", { id: termId });
      return render();
    }
    Object.assign(c, { state: "connected", sid: r.sid, termId, since: Date.now() });
    updateHost(h.id, { lastConnected: Date.now() });
    render();
    $("rm-input")?.focus({ preventScroll: true });
  } catch (e) {
    v.conn[h.id] = { state: "off", error: e.message ?? String(e) };
    render();
  }
}

function onShellEvent(h, e) {
  const t = v.term[h.id];
  const c = v.conn[h.id];
  if (!t) return;
  if (e.type === "data") {
    const view = core("term.feed", { id: t.termId, data: e.data });
    if (view.ok === false) return;
    t.scroll.push(...view.scrolled);
    if (t.scroll.length > SCROLLBACK) t.scroll.splice(0, t.scroll.length - SCROLLBACK);
    t.view = view;
    if (v.hostId === h.id && v.tab === "terminal") renderScreen();
  } else if (e.type === "closed") {
    if (c?.state === "connected" || c?.state === "connecting") {
      const ms = c.since ? Date.now() - c.since : 0;
      addHistory(h.id, "Terminal", e.error ? short(e) : "Connected", { ms });
      v.conn[h.id] = { state: "off", error: e.error ? say(e) : "The session ended." };
      if (v.hostId === h.id) render();
    }
  }
}

/**
 * Keys go to the host one request at a time, in order: fast typing or a paste
 * would otherwise race (each key is its own request through a server) and
 * arrive mixed up. Keys typed while a request is out are sent together next.
 */
function sendBytes(h, b64) {
  const c = v.conn[h.id];
  if (c?.state !== "connected" || !b64) return;
  (c.pending ??= []).push(b64);
  if (c.sending) return;
  c.sending = true;
  const next = () => {
    if (!c.pending.length || v.conn[h.id] !== c || c.state !== "connected") { c.sending = false; return; }
    const bytes = c.pending.splice(0).map((x) => atob(x)).join("");
    remote().call({ op: "shellInput", sid: c.sid, data: btoa(bytes) })
      .then((r) => { if (r && !r.ok && r.error === "closed") { c.sending = false; return onShellEvent(h, { type: "closed" }); } next(); })
      .catch(() => { c.sending = false; });
  };
  next();
}

function sendKey(key, text = "", ctrl = false) {
  const h = hostById(v.hostId);
  const c = h && v.conn[h.id];
  const t = h && v.term[h.id];
  if (!t || c?.state !== "connected") return;
  const useCtrl = ctrl || v.ctrl;
  if (v.ctrl && (key || text)) { v.ctrl = false; v.root.querySelector('[data-key="Ctrl"]')?.classList.remove("on"); }
  const r = core("term.key", { id: t.termId, key, text, ctrl: useCtrl });
  sendBytes(h, r.data);
}

function disconnect(h) {
  const c = v.conn[h.id];
  if (c?.sid) remote().call({ op: "shellClose", sid: c.sid }).catch(() => {});
  if (c?.state === "connected") addHistory(h.id, "Terminal", "Connected", { ms: Date.now() - (c.since ?? Date.now()) });
  if (v.term[h.id]) core("term.close", { id: v.term[h.id].termId });
  delete v.term[h.id];
  v.conn[h.id] = { state: "off" };
}

function leaveHost(id) {
  const h = hostById(id);
  if (h) disconnect(h);
  delete v.pw[id];
  delete v.verified[id];
}

// ------------------------------------------------------------- files

async function home(h) {
  const r = await withLogin(h, (a) => remote().call({ op: "exec", host: wire(h), auth: a, command: "pwd", timeoutMs: 15000 }));
  if (!r) return null;
  if (!r.ok) throw Object.assign(new Error(say(r)), { r });
  const p = r.out.trim().split(/\r?\n/)[0];
  return p.startsWith("/") ? p : `/${p.replace(/\\/g, "/")}`;
}

async function listFiles(h, path) {
  const f = (v.files[h.id] ??= {});
  f.busy = true;
  f.error = null;
  f.msg = null;
  render();
  try {
    const p = path ?? f.path ?? (await home(h));
    if (p == null) { f.busy = false; return render(); }
    const r = await withLogin(h, (a) => remote().call({ op: "sftp", host: wire(h), auth: a, action: "ls", path: p }));
    if (!r) { f.busy = false; return render(); }
    if (!r.ok) { f.error = say(r); f.busy = false; if (!f.items) f.items = null; return render(); }
    if (!f.items) addHistory(h.id, "Files", "Connected", { detail: p });
    f.items = core("rm.ls", { text: r.text }).items;
    f.path = p;
    updateHost(h.id, { lastConnected: Date.now() });
  } catch (e) { f.error = e.message ?? String(e); }
  f.busy = false;
  render();
}

const join = (base, name) => core("rm.path", { path: base, name });

async function fileAction(h, req, okText) {
  const f = v.files[h.id];
  f.busy = true;
  render();
  const r = await withLogin(h, (a) => remote().call({ op: "sftp", host: wire(h), auth: a, ...req }));
  f.busy = false;
  if (!r) return render();
  if (!r.ok) { f.msg = null; f.error = say(r); return render(); }
  f.error = null;
  await listFiles(h, f.path);
  f.msg = okText;
  f.msgTone = "good";
  render();
  return r;
}

async function onFileMenu(id) {
  const h = hostById(v.hostId);
  const f = v.files[h.id];
  const x = f?.items?.[v.menu?.file];
  v.menu = null;
  render();
  if (!x) return;
  const path = join(f.path, x.name).path;
  if (id === "fl-open") return listFiles(h, path);
  if (id === "fl-download") {
    f.busy = true; render();
    const r = await withLogin(h, (a) => remote().call({ op: "sftp", host: wire(h), auth: a, action: "get", path }));
    f.busy = false;
    if (!r) return render();
    if (!r.ok) { f.error = say(r); return render(); }
    const s = await app.host.saveBytes(x.name, "application/octet-stream", r.data);
    f.error = null;
    f.msg = s?.ok === false ? (s.cancelled ? "Not saved." : `Not saved: ${s.error ?? ""}`) : `Downloaded ${x.name} (${core("rm.ls", { text: "" }) && (x.size ?? "")}).`;
    f.msgTone = s?.ok === false ? "warn" : "good";
    return render();
  }
  if (id === "fl-rename") {
    const n = await askText({ title: `Rename ${x.name}`, label: "New name", value: x.name, ok: "Rename" });
    if (n == null || n === x.name) return;
    const to = join(f.path, n);
    if (!to.ok) { f.error = to.message; return render(); }
    if (f.items.some((y) => y.name === n) && !(await confirmAsk({ title: `Replace ${n}?`, body: `A file named ${n} is already in this folder. Renaming replaces it. This cannot be undone.`, ok: "Replace" }))) return;
    return fileAction(h, { action: "rename", path, to: to.path }, `Renamed to ${n}.`);
  }
  if (id === "fl-move") {
    const dest = await askText({ title: `Move ${x.name}`, label: "To this folder on the host", value: f.path, ok: "Move", note: "A full path, for example /home/admin/backups." });
    if (dest == null) return;
    const to = join(dest, x.name);
    if (!dest.startsWith("/") || !to.ok) { f.error = "Enter a full path that starts with /."; return render(); }
    if (to.path === path) return;
    return fileAction(h, { action: "rename", path, to: to.path }, `Moved to ${dest}.`);
  }
  if (id === "fl-delete") {
    const yes = await confirmAsk({ title: `Delete ${x.name}?`, ok: "Delete", mono: path,
      body: x.dir ? `Deletes this folder from ${h.name}. It must be empty. This cannot be undone.` : `Deletes it from ${h.name}. This cannot be undone.` });
    if (!yes) return;
    return fileAction(h, { action: x.dir ? "rmdir" : "rm", path }, `${x.name} deleted.`);
  }
}

async function upload(file) {
  const h = hostById(v.hostId);
  const f = v.files[h?.id];
  if (!file || !f?.path) return;
  if (file.size > (v.w?.maxFile ?? 16 * 1024 * 1024)) { f.error = ERRORS.too_large; return render(); }
  const okName = core("rm.nameOk", { name: file.name }).ok;
  if (!okName) { f.error = "That file's name cannot be used on the host."; return render(); }
  if (f.items.some((y) => y.name === file.name) && !(await confirmAsk({ title: `Replace ${file.name}?`, body: `A file named ${file.name} is already in ${f.path} on ${h.name}. Uploading replaces it. This cannot be undone.`, ok: "Replace" }))) return;
  const b = new Uint8Array(await file.arrayBuffer());
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return fileAction(h, { action: "put", path: join(f.path, file.name).path, data: btoa(s) }, `Uploaded ${file.name}.`);
}

// ---------------------------------------------------------- system, commands

async function readSystem(h) {
  const s = (v.sys[h.id] ??= {});
  s.busy = true;
  s.error = null;
  render();
  try {
    const cmd = core("rm.sysinfoCommand", {}).command;
    const t0 = Date.now();
    const r = await withLogin(h, (a) => remote().call({ op: "exec", host: wire(h), auth: a, command: cmd, timeoutMs: 20000 }));
    if (r && !r.ok) { s.error = say(r); addHistory(h.id, "System", short(r)); }
    else if (r) {
      Object.assign(s, core("rm.sysinfo", { text: r.out }), { at: Date.now() });
      addHistory(h.id, "System", "Connected", { ms: Date.now() - t0 });
      updateHost(h.id, { lastConnected: Date.now() });
    }
  } catch (e) { s.error = e.message ?? String(e); }
  s.busy = false;
  render();
}

async function runCommand(h, c) {
  const risk = core("rm.risk", { command: c.command });
  if (risk.asks && !(await confirmAsk({ title: `Run ${c.name}?`, ok: "Run", mono: c.command, body: `This command ${risk.reason} on ${h.name}. Run it only if you mean to.` }))) return;
  v.output[h.id] = { name: c.name, command: c.command, busy: true, at: Date.now() };
  render();
  try {
    const r = await withLogin(h, (a) => remote().call({ op: "exec", host: wire(h), auth: a, command: c.command, timeoutMs: 60000 }));
    if (!r) { delete v.output[h.id]; return render(); }
    if (!r.ok) { v.output[h.id] = { name: c.name, command: c.command, at: Date.now(), error: say(r) }; addHistory(h.id, `Command: ${c.name}`, short(r), { detail: c.command }); }
    else {
      v.output[h.id] = { name: c.name, command: c.command, at: Date.now(), code: r.code, ms: r.ms, text: r.out, err: r.err, timedOut: r.timedOut, truncated: r.truncated };
      addHistory(h.id, `Command: ${c.name}`, r.code == null ? "Stopped at the time limit" : `Done, exit ${r.code}`, { ms: r.ms, detail: c.command });
      updateHost(h.id, { lastConnected: Date.now() });
    }
  } catch (e) { v.output[h.id] = { name: c.name, command: c.command, at: Date.now(), error: e.message ?? String(e) }; }
  render();
}

function commandDialog(existing) {
  const c = existing ?? { name: "", command: "" };
  dialog(`<form method="dialog" class="dlg" id="command-dialog"><h2>${existing ? `Edit ${esc(c.name)}` : "Add command"}</h2>
    <div class="field mt-12"><label for="cd-name">Name</label><input id="cd-name" class="text" maxlength="60" value="${esc(c.name)}" placeholder="For example: Free memory"></div>
    <div class="field mt-12"><label for="cd-command">Command</label><input id="cd-command" maxlength="2000" value="${esc(c.command)}" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="free -m"></div>
    <p class="note mt-8" id="cd-risk"></p><p class="note bad" id="cd-error"></p>
    <div class="buttons mt-12"><button class="btn primary" type="submit" id="cd-ok">Save</button>${existing ? '<button class="btn danger" type="button" id="cd-delete">Delete</button>' : ""}<button class="btn" type="button" id="cd-cancel">Cancel</button></div></form>`, (d) => {
    const name = d.querySelector("#cd-name"), cmd = d.querySelector("#cd-command");
    const show = () => {
      const r = core("rm.checkCommand", { name: name.value, command: cmd.value });
      d.querySelector("#cd-risk").textContent = cmd.value.trim() ? (r.asks ? `It will ask before it runs: it ${r.reason}.` : "It runs without asking: it only reads.") : "";
      return r;
    };
    cmd.oninput = show;
    show();
    d.querySelector("#cd-cancel").onclick = () => d.close();
    d.querySelector("#cd-delete")?.addEventListener("click", () => {
      const dd = data();
      dd.commands = commands().filter((x) => x.id !== existing.id);
      remoteStore.write(dd);
      d.close();
      render();
    });
    d.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      const r = show();
      if (!r.ok) { d.querySelector("#cd-error").textContent = r.errors.map((x) => x.message).join(" "); return; }
      const dd = data();
      const list = commands();
      const item = { id: existing?.id ?? newId("c-"), name: name.value.trim(), command: cmd.value.trim() };
      dd.commands = existing ? list.map((x) => (x.id === existing.id ? item : x)) : [...list, item];
      remoteStore.write(dd);
      d.close();
      render();
    };
  });
}

// -------------------------------------------------------- hosts and keys

function newForm(extra = {}) {
  const login = loginOptions()[0][0];
  return { isNew: true, id: newId("h-"), name: "", address: "", port: "22", user: "", login, keyId: v.w?.keys?.[0]?.id ?? null, remember: false, ...extra };
}

/** Check the form with the core. Returns the clean host or null (errors shown). */
function checkForm() {
  const f = v.form;
  const r = core("rm.check", { host: { name: f.name, address: f.address, port: f.port, user: f.user, login: f.login } });
  f.errors = Object.fromEntries(r.errors.map((e) => [e.field, e.message]));
  if (f.login === "key" && !f.keyId) f.errors.key = "Make or import a key first.";
  if (Object.keys(f.errors).length) { f.result = { text: "Check the marked fields.", tone: "bad" }; render(); return null; }
  return { ...r.host, id: f.id, keyId: f.login === "key" ? f.keyId : undefined, remember: f.login === "password" && !!f.remember && !!v.w?.canRemember };
}

async function saveForm() {
  const f = v.form;
  const h = checkForm();
  if (!h) return;
  const d = data();
  const old = d.hosts.find((x) => x.id === h.id);
  if (d.hosts.some((x) => x.id !== h.id && x.address === h.address && Number(x.port) === Number(h.port) && x.user === h.user && x.login === h.login)) {
    f.result = { text: `${h.user}@${h.address}:${h.port} is already saved with this login.`, tone: "bad" };
    return render();
  }
  const moved = old && (old.address !== h.address || Number(old.port) !== Number(h.port));
  const saved = { ...(old ?? {}), ...h, hostKey: moved ? null : old?.hostKey ?? f.hostKey ?? null, lastConnected: old?.lastConnected ?? f.lastConnected ?? null };
  d.hosts = old ? d.hosts.map((x) => (x.id === h.id ? saved : x)) : [...d.hosts, saved];
  if (!remoteStore.write(d)) { f.result = { text: "Not saved: this device's storage for the app is full.", tone: "bad" }; return render(); }
  if (moved) { await remote().call({ op: "forget", hostId: h.id }).catch(() => {}); delete v.verified[h.id]; }
  if (v.w?.canRemember && h.login === "password") {
    if (f.password && h.remember) await remote().call({ op: "setPassword", hostId: h.id, password: f.password });
    else if (!h.remember) await remote().call({ op: "setPassword", hostId: h.id });
  }
  if (f.password && !h.remember) v.pw[h.id] = f.password;
  v.form = null;
  v.hostId = h.id;
  v.message = { text: `${h.name} saved.`, tone: "good" };
  render();
}

async function testForm() {
  const f = v.form;
  const h = checkForm();
  if (!h) return;
  if (f.password) v.pw[h.id] = f.password;
  f.busy = true;
  f.result = { text: "Connecting…" };
  render();
  const test = { ...h, name: h.name };
  try {
    const r = await withLogin(test, (a) => remote().call({ op: "exec", host: wire(test), auth: a, command: "echo netadmin-ok", timeoutMs: 15000 }));
    f.result = !r ? { text: "Test stopped." } : r.ok && r.out.includes("netadmin-ok") ? { text: `Connected and logged in to ${h.address} as ${h.user}.`, tone: "good" } : { text: say(r), tone: "bad" };
    const k = v.verified[h.id] ? await remote().call({ op: "probe", host: wire(test) }) : null;
    if (k?.ok && k.state === "same") f.hostKey = { type: k.key.type, sha256: k.key.sha256, trustedAt: k.trusted?.trustedAt ?? Date.now() };
  } catch (e) { f.result = { text: e.message ?? String(e), tone: "bad" }; }
  f.busy = false;
  render();
}

async function refreshWhere() {
  v.w = await app.host.remote?.where(true);
}

async function newKey() {
  const r = await remote().call({ op: "keyNew", name: `Phone key ${(v.w?.keys?.length ?? 0) + 1}` });
  if (!r?.ok) { v.form.result = { text: say(r), tone: "bad" }; return render(); }
  await refreshWhere();
  v.form.keyId = r.key.id;
  v.form.result = { text: "Key made. Add its public key to the host, then Test connection.", tone: "good" };
  render();
}

async function importKey(file) {
  if (!file) return;
  if (file.size > 64 * 1024) { v.form.result = { text: ERRORS.bad_key, tone: "bad" }; return render(); }
  const text = await file.text();
  let r = await remote().call({ op: "keyImport", name: file.name.replace(/\.(pem|key)$/i, "").slice(0, 60), text });
  if (r?.error === "passphrase_needed" || r?.error === "wrong_passphrase") {
    const pp = await askText({ title: "Key passphrase", label: "Passphrase", type: "password", ok: "Import", note: "Used once to open the key; the key is then kept encrypted on the phone without it." });
    if (pp == null) return;
    r = await remote().call({ op: "keyImport", name: file.name.slice(0, 60), text, passphrase: pp });
  }
  if (!r?.ok) { v.form.result = { text: say(r), tone: "bad" }; return render(); }
  await refreshWhere();
  v.form.keyId = r.key.id;
  v.form.result = { text: `Imported ${r.key.name}.`, tone: "good" };
  render();
}

async function deleteHost(h) {
  if (!(await confirmAsk({ title: `Delete ${h.name}?`, ok: "Delete", body: "Removes this host, its trusted key, its remembered password and its history from this device. The host itself is not touched." }))) return;
  leaveHost(h.id);
  await remote().call({ op: "forget", hostId: h.id }).catch(() => {});
  const d = data();
  d.hosts = d.hosts.filter((x) => x.id !== h.id);
  d.history = d.history.filter((x) => x.hostId !== h.id);
  remoteStore.write(d);
  v.hostId = null;
  v.message = { text: `${h.name} deleted.`, tone: "good" };
  render();
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function exportAs(format) {
  v.menu = null;
  const d = data();
  const text = core("rm.export", { hosts: d.hosts, history: d.history, commands: commands(), format, now: Date.now(), tzOffsetMin: -new Date().getTimezoneOffset(), generated: new Date().toLocaleString(), appVersion: APP_VERSION }).text;
  const name = format === "json" ? `remote-hosts-${stamp()}.json` : `remote-history-${stamp()}.${format}`;
  const mime = { csv: "text/csv", json: "application/json", html: "text/html" }[format];
  try {
    const r = await app.host.saveFile(name, mime, text);
    v.message = r?.ok === false ? { text: r.cancelled ? "Not saved." : `Not saved: ${r.error ?? ""}`, tone: "warn" } : { text: `Saved ${name}.`, tone: "good" };
  } catch (e) { v.message = { text: `Not saved: ${e.message ?? e}`, tone: "bad" }; }
  render();
}

async function importHosts(file) {
  if (!file) return;
  const r = core("rm.import", { text: await file.text() });
  if (!r.ok) { v.message = { text: `Not imported: ${r.message}`, tone: "bad" }; return render(); }
  const d = data();
  let added = 0;
  for (const h of r.hosts) {
    if (d.hosts.some((x) => x.address === h.address && Number(x.port) === Number(h.port) && x.user === h.user)) continue;
    // The trusted key in a file is shown, but trusted again on this device at the first connection.
    d.hosts.push({ ...h, id: newId("h-"), hostKey: null, login: loginOptions().some(([k]) => k === h.login) ? h.login : loginOptions()[0][0], remember: false, lastConnected: null });
    added++;
  }
  const have = new Set(commands().map((c) => c.command));
  d.commands = [...commands(), ...r.commands.filter((c) => !have.has(c.command)).map((c) => ({ ...c, id: newId("c-") }))];
  remoteStore.write(d);
  v.message = { text: `Imported ${plural(added, "host")}${r.skipped ? `, ${r.skipped} skipped (not on the local network or not valid)` : ""}. Each host key is checked again at the first connection.`, tone: "good" };
  render();
}

// ---------------------------------------------------------------- actions

function openHost(id) {
  if (v.hostId && v.hostId !== id) leaveHost(v.hostId);
  scrollTo(0, 0);
  v.hostId = id;
  v.form = null;
  v.menu = null;
  v.tab = "terminal";
  render();
}

async function onTab(tab) {
  v.tab = tab;
  v.menu = null;
  render();
  const h = hostById(v.hostId);
  if (!h) return;
  if (tab === "files" && !v.files[h.id]?.items && !v.files[h.id]?.busy) listFiles(h);
  if (tab === "system" && !v.sys[h.id]?.sections && !v.sys[h.id]?.busy) readSystem(h);
}

async function onClick(e) {
  const b = e.target.closest("button, a.btn");
  const menuBtn = ["rm-sort", "rm-export", "rm-host-menu"].includes(b?.id) || b?.dataset.file != null;
  if (v.menu && !e.target.closest(".pop") && !menuBtn) { v.menu = null; render(); if (!b) return; }
  if (e.target.closest("#rm-screen")) { $("rm-input")?.focus({ preventScroll: true }); return; }
  if (!b || b.disabled) return;
  const h = hostById(v.hostId);
  if (b.dataset.host) return openHost(b.dataset.host);
  if (b.dataset.sort) { v.sort = b.dataset.sort; v.menu = null; return render(); }
  if (b.dataset.file != null) { v.menu = v.menu?.file === Number(b.dataset.file) ? null : { file: Number(b.dataset.file) }; return render(); }
  if (b.dataset.open != null) { const f = v.files[h.id]; return listFiles(h, join(f.path, f.items[Number(b.dataset.open)].name).path); }
  if (b.dataset.key) {
    const k = b.dataset.key;
    if (k === "Ctrl") { v.ctrl = !v.ctrl; b.classList.toggle("on", v.ctrl); b.setAttribute("aria-pressed", String(v.ctrl)); $("rm-input")?.focus({ preventScroll: true }); return; }
    const map = { "↑": "Up", "↓": "Down", "←": "Left", "→": "Right", Esc: "Esc", Tab: "Tab" };
    if (map[k]) sendKey(map[k]); else sendKey("", k);
    $("rm-input")?.focus({ preventScroll: true });
    return;
  }
  if (b.dataset.run && h) { const c = commands().find((x) => x.id === b.dataset.run); if (c) runCommand(h, c); return; }
  if (b.dataset.editCmd) return commandDialog(commands().find((x) => x.id === b.dataset.editCmd));
  if (b.id?.startsWith("tab-")) return onTab(b.id.slice(4));
  if (b.id?.startsWith("fl-") && ["fl-open", "fl-download", "fl-rename", "fl-move", "fl-delete"].includes(b.id)) return onFileMenu(b.id);
  const toggle = (m) => { v.menu = v.menu === m ? null : m; render(); };
  switch (b.id) {
    case "rm-add": if (v.hostId) leaveHost(v.hostId); v.form = newForm(); v.hostId = null; scrollTo(0, 0); return render();
    case "rm-sort": return toggle("sort");
    case "rm-export": return toggle("exp");
    case "rm-host-menu": return toggle("host");
    case "rm-back": leaveHost(v.hostId); v.hostId = null; render(); return scrollTo(0, 0);
    case "fm-close": case "fm-cancel": v.form = null; return render();
    case "fm-save": return saveForm();
    case "fm-test": return testForm();
    case "fm-newkey": return newKey();
    case "fm-importkey": return $("rm-keyfile")?.click();
    case "fm-copy": {
      const t = $("fm-pub")?.textContent ?? "";
      try { await navigator.clipboard.writeText(t); v.form.result = { text: "Public key copied.", tone: "good" }; } catch {
        const r = document.createRange(); r.selectNodeContents($("fm-pub")); getSelection().removeAllRanges(); getSelection().addRange(r);
        v.form.result = { text: "Selected: copy it with your device's copy command." };
      }
      return render();
    }
    case "rm-connect": return h && connectTerminal(h);
    case "rm-disconnect": if (h) { disconnect(h); render(); } return;
    case "rm-smaller": v.textSize = Math.max(10, v.textSize - 1); return resizeTerm();
    case "rm-bigger": v.textSize = Math.min(24, v.textSize + 1); return resizeTerm();
    case "fl-load": return h && listFiles(h);
    case "fl-up": { const f = v.files[h.id]; return listFiles(h, join(f.path, "..").path); }
    case "fl-refresh": return listFiles(h, v.files[h.id]?.path);
    case "fl-upload": return $("fl-file")?.click();
    case "fl-mkdir": {
      const n = await askText({ title: "New folder", label: "Folder name", ok: "Make it" });
      if (n == null || !n.trim()) return;
      const p = join(v.files[h.id].path, n.trim());
      if (!p.ok) { v.files[h.id].error = p.message; return render(); }
      return fileAction(h, { action: "mkdir", path: p.path }, `Folder ${n.trim()} made.`);
    }
    case "sy-refresh": return h && readSystem(h);
    case "cm-add": return commandDialog(null);
    case "hm-edit": v.menu = null; v.form = { ...h, port: String(h.port), isNew: false, hasPassword: !!h.remember }; return render();
    case "hm-key": v.menu = null; render(); return keyDialog(h);
    case "hm-inventory": v.menu = null; location.hash = `#/m/inventory?ip=${encodeURIComponent(h.address)}`; return;
    case "hm-diagnose": v.menu = null; location.hash = `#/m/diagnostics?ip=${encodeURIComponent(h.address)}`; return;
    case "hm-delete": v.menu = null; render(); return deleteHost(h);
    case "exp-hosts": return exportAs("json");
    case "exp-csv": return exportAs("csv");
    case "exp-html": return exportAs("html");
    case "rm-import": v.menu = null; render(); return $("rm-file")?.click();
    case "rm-pair": return pairLan($("rm-pair-address")?.value, $("rm-pair-code")?.value).then(() => refreshWhere()).then(render);
    case "rm-agent": return connectAgent().then(() => refreshWhere()).then(render);
    default:
  }
}

function resizeTerm() {
  const h = hostById(v.hostId);
  const t = h && v.term[h.id];
  render();
  if (!t) return;
  const size = cols();
  t.view = core("term.resize", { id: t.termId, ...size });
  const c = v.conn[h.id];
  if (c?.sid) remote().call({ op: "shellResize", sid: c.sid, ...size }).catch(() => {});
  renderScreen();
}

async function onChange(e) {
  const id = e.target.id;
  if (id === "rm-file") return importHosts(e.target.files?.[0]);
  if (id === "rm-keyfile") return importKey(e.target.files?.[0]);
  if (id === "fl-file") return upload(e.target.files?.[0]);
  if (id === "rm-via") {
    const val = e.target.value;
    e.target.value = "current";
    if (val === "agent") { await connectAgent(); await refreshWhere(); return render(); }
    if (val === "pair") { v.w = { ok: false, error: "" }; return render(); }
    return;
  }
  const f = v.form;
  if (!f) return;
  if (id === "fm-login") { f.login = e.target.value; return render(); }
  if (id === "fm-pick" && e.target.value) {
    f.address = e.target.value;
    const dev = (store.inventory()?.devices ?? []).find((x) => x.ip === f.address);
    if (!f.name && dev) f.name = (dev.label || dev.hostname || "").slice(0, 60);
    return render();
  }
  if (id === "fm-remember") f.remember = e.target.checked;
  if (id === "fm-key") { f.keyId = e.target.value; return render(); }
}

function onInput(e) {
  const t = e.target;
  if (t.id === "rm-search") { v.text = t.value; const b = $("rm-hosts"); if (b) b.outerHTML = hostsHtml(); return; }
  if (t.id === "rm-input") {
    const s = t.value;
    t.value = "";
    if (s) sendKey("", s);
    return;
  }
  const f = v.form;
  if (f) {
    const k = { "fm-name": "name", "fm-address": "address", "fm-port": "port", "fm-user": "user", "fm-pass": "password" }[t.id];
    if (k) f[k] = t.value;
  }
}

/** Keys the terminal needs that typing does not give: Enter, Backspace, arrows, Tab, Escape, Ctrl and Alt combinations. */
function onKeyDown(e) {
  if (e.target.id !== "rm-input") return;
  const special = ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Delete", "Insert", "F1", "F2", "F3", "F4", "F10"];
  if (special.includes(e.key)) { e.preventDefault(); sendKey(e.key); return; }
  if ((e.ctrlKey || e.altKey) && e.key.length === 1) { e.preventDefault(); const h = hostById(v.hostId); const t = v.term[h?.id]; if (t) sendBytes(h, core("term.key", { id: t.termId, text: e.key, ctrl: e.ctrlKey, alt: e.altKey }).data); }
}

/** Soft keyboards send Backspace as an input event, not a key. */
function onBeforeInput(e) {
  if (e.target.id !== "rm-input") return;
  if (e.inputType === "deleteContentBackward") { e.preventDefault(); sendKey("Backspace"); }
  else if (e.inputType === "insertLineBreak") { e.preventDefault(); sendKey("Enter"); }
}

function onKey(e) {
  if (!v.root || e.key !== "Escape" || document.querySelector("#rm-dialog") || e.target.id === "rm-input") return;
  if (v.menu) { v.menu = null; render(); }
}

let resizeTimer = null;
let lastWidth = innerWidth;
function onResize() {
  // Only a change of width changes the layout. A phone's keyboard changes only the height,
  // and a redraw then would take the focus from the box being typed in and close the keyboard.
  // The open terminal is the exception: it fits its rows to the space left (its own box keeps the focus).
  const widthChanged = innerWidth !== lastWidth;
  lastWidth = innerWidth;
  const term = v.term[v.hostId] && v.conn[v.hostId]?.state === "connected" && v.tab === "terminal" && !v.form;
  if (!widthChanged && !term) return;
  clearTimeout(resizeTimer); resizeTimer = setTimeout(() => (term ? resizeTerm() : render()), 200);
}
function onAppChange() {
  // The host changed (paired, agent found or lost): read what it can do again.
  if (!v.root || document.querySelector("#rm-dialog") || v.form || document.activeElement?.id === "rm-input" || document.activeElement?.id === "rm-search") return;
  if (app.host.remote !== lastRemote) { lastRemote = app.host.remote; refreshWhere().then(render); }
}
let lastRemote = null;

/** Open a host from Inventory or Topology: #/m/remote?ip=… (an existing host, or the Add host form with the address filled in). */
function readLink() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const ip = q.get("ip");
  if (!ip) return;
  const h = data().hosts.find((x) => x.address === ip);
  if (h) { v.hostId = h.id; v.form = null; return; }
  v.form = newForm({ address: ip, name: (q.get("name") ?? "").slice(0, 60) });
}

export async function mountRemote(main) {
  lastWidth = innerWidth;
  v.root = main;
  v.menu = null;
  main.onclick = onClick;
  main.onchange = onChange;
  main.oninput = onInput;
  main.addEventListener("keydown", onKeyDown);
  main.addEventListener("beforeinput", onBeforeInput);
  document.addEventListener("keydown", onKey);
  addEventListener("resize", onResize);
  app.listeners.add(onAppChange);
  main.innerHTML = '<section class="card"><p class="note">Loading…</p></section>';
  lastRemote = app.host.remote;
  v.w = app.host.remote ? await app.host.remote.where() : null;
  if (v.root !== main) return;
  readLink();
  render();
}

export function unmountRemote() {
  if (!v.root) return;
  v.root.classList.remove("wide");
  v.root.removeEventListener("keydown", onKeyDown);
  v.root.removeEventListener("beforeinput", onBeforeInput);
  document.removeEventListener("keydown", onKey);
  removeEventListener("resize", onResize);
  app.listeners.delete(onAppChange);
  document.querySelector("#rm-dialog")?.remove();
  for (const id of Object.keys(v.conn)) leaveHost(id);
  v.root = null;
}

// For the tests and mock-ups: the screen's state and a redraw.
export const remoteState = v;
export const remoteRender = render;
