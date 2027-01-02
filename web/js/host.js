// Where the app runs, and what it can ask of the operating system. Every
// host answers the same calls, so the screens and the WASM core do not care
// which one they talk to:
//
//   AndroidHost  inside the Android app: a message channel (NetAdminHost)
//                that only the bundled page's origin can use.
//   AgentHost    a browser talking to a local server on http://127.0.0.1:47123:
//                the Node agent on a computer (backend/netadmin-agent.mjs), or
//                the Android app's own server (Network Administrator Server
//                icon) for a browser on the phone. Both answer the same calls.
//                Or, once paired, the app's server for other devices at
//                https://<phone address>:47124 (the same calls, with a token).
//   BrowserHost  a browser on its own. Browsers cannot open sockets, so it
//                cannot scan, and says so. It never fakes a result.

export const AGENT_URL = "http://127.0.0.1:47123";

/** Chrome's Local Network Access: requests from a public page to 127.0.0.1
 * say so, which also exempts them from mixed-content blocking once allowed.
 * Browsers that do not know the option ignore it. */
const LOOPBACK = (() => {
  // Some Chromium versions know targetAddressSpace but not the value
  // "loopback" and would reject every request; leave it out there.
  try { new Request("http://127.0.0.1/", { targetAddressSpace: "loopback" }); return { targetAddressSpace: "loopback" }; } catch { return {}; }
})();

/** The same for an address on the home network ("local" in current Chrome, "private" in older drafts). */
const LOCAL = (() => {
  for (const v of ["local", "private"]) {
    try { new Request("https://192.168.0.1/", { targetAddressSpace: v }); return { targetAddressSpace: v }; } catch { /* not this value */ }
  }
  return {};
})();

const space = (base) => (/^https?:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:|\/|$)/.test(base) ? LOOPBACK : LOCAL);

const LAN_KEY = "netadmin.v1.lanServer";

/** The phone server this browser paired with: {base, token}, or null. */
export function savedLan() {
  try { const v = JSON.parse(localStorage.getItem(LAN_KEY)); return v?.base ? v : null; } catch { return null; }
}
export function saveLan(v) { if (v) localStorage.setItem(LAN_KEY, JSON.stringify(v)); else localStorage.removeItem(LAN_KEY); }

/** "192.168.1.37", "192.168.1.37:47124" or "https://192.168.1.37:47124/..." → "https://192.168.1.37:47124"; null if it is not an address. */
export function normalizeAddress(text, port) {
  let t = String(text ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  if (!t) return null;
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(t);
  if (!m) return null;
  if (/^\d/.test(m[1]) && m[1].split(".").some((x) => Number(x) > 255)) return null;
  return `https://${m[1].toLowerCase()}:${m[2] ?? port}`;
}

export const onAndroid = () => /Android/i.test(navigator.userAgent);

/** "granted", "prompt", "denied", or "unknown" when the browser has no such permission. */
export async function loopbackPermission(names = ["loopback-network", "local-network"]) {
  // Only the current names: older Chromium answers "prompt" for the legacy
  // "local-network-access" name although it never asks, so it is not used.
  for (const name of names) {
    try {
      const st = await navigator.permissions.query({ name });
      return st.state;
    } catch { /* this browser does not know the name */ }
  }
  return "unknown";
}

/** The permission for addresses on the home network (Local Network Access). */
export const localPermission = () => loopbackPermission(["local-network"]);

function download(name, mime, text) {
  const url = URL.createObjectURL(new Blob([typeof text === "string" ? text : text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { ok: true };
}

const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/**
 * Remote Administration (v0.8.0) through a host: call(req) for one SSH call
 * ({op, ...}: where, probe, trust, exec, sftp, keys, ...), and shell(req,
 * onEvent) for a terminal, whose output comes as events {type: "data" |
 * "closed", ...}. The host connects; the page never sees a saved password or key.
 */
class Remote {
  constructor(call, shell) { this.call = call; this.shellImpl = shell; this.cached = null; }
  async where(fresh = false) {
    if (!this.cached || fresh) this.cached = await this.call({ op: "where" }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    return this.cached;
  }
  shell(req, onEvent) { return this.shellImpl(req, onEvent); }
}

/**
 * Service Monitoring (v0.9.0) through a host: call(req) with {op: state | save
 * | delete | pause | pauseAll | start | stop | checkNow, ...}. The Android app
 * keeps checking with the app closed (its monitoring service); a browser
 * paired with a phone server shows and edits the phone's monitoring. A browser
 * with the computer agent checks from the page itself, only while it is open
 * (services.js, PageMonitor).
 */
export class Monitor {
  constructor(call, where) { this.call = call; this.whereInfo = where; this.listeners = new Set(); }
  where() { return this.whereInfo; }
  onChange(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  changed() { for (const f of this.listeners) f(); }
}

export class BrowserHost {
  kind = "browser";
  label = "Web browser";
  canScan = false;
  async hostInfo() { return { kind: "browser", platform: navigator.userAgent.includes("Android") ? "Browser on Android" : "Web browser", networks: [] }; }
  run(actions, onResult) { for (const a of actions) onResult({ id: a.id, ok: false, error: "This browser cannot open network sockets" }); }
  cancel() {}
  async saveFile(name, mime, text) { return download(name, mime, text); }
  async saveBytes(name, mime, data64) { return download(name, mime, fromB64(data64)); }
  async legacy() { return null; }
  onNetworksChanged() {}
}

export class AndroidHost {
  kind = "android";
  label = "Android app";
  canScan = true;
  constructor(channel) {
    this.ch = channel;
    this.n = 0;
    this.waiting = new Map();
    this.listeners = [];
    this.shells = new Map();
    this.early = {};
    this.remote = new Remote(async (req) => (await this.ask("remote", { req })).result, async (req, onEvent) => {
      const r = (await this.ask("remote", { req: { ...req, op: "shellOpen" } })).result;
      if (r?.ok) {
        this.shells.set(r.sid, (e) => { if (e.type === "closed") this.shells.delete(r.sid); onEvent(e); });
        for (const e of this.early[r.sid] ?? []) this.shells.get(r.sid)?.(e);
        delete this.early[r.sid];
      }
      return r;
    });
    this.monitor = new Monitor(async (req) => (await this.ask("monitor", { req })).result, { via: "app" });
    channel.addEventListener("message", (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.event === "networksChanged") { for (const f of this.listeners) f(); return; }
      if (m.event === "monitorChanged") { this.monitor.changed(); return; }
      if (m.remote) { const f = this.shells.get(m.remote.sid); if (f) f(m.remote); else (this.early[m.remote.sid] ??= []).push(m.remote); return; }
      const w = this.waiting.get(m.n);
      if (w) w(m);
    });
  }
  static detect() {
    const ch = globalThis.NetAdminHost;
    return ch && typeof ch.postMessage === "function" ? new AndroidHost(ch) : null;
  }
  send(op, body = {}) {
    const n = ++this.n;
    this.ch.postMessage(JSON.stringify({ n, op, ...body }));
    return n;
  }
  ask(op, body) {
    return new Promise((resolve) => {
      const n = this.send(op, body);
      this.waiting.set(n, (m) => { this.waiting.delete(n); resolve(m); });
    });
  }
  async hostInfo() { return (await this.ask("hostInfo")).info; }
  async appInfo() { return this.ask("appInfo"); }
  run(actions, onResult) {
    let left = actions.length;
    const n = this.send("run", { actions });
    this.waiting.set(n, (m) => {
      if (!m.result) return;
      onResult(m.result);
      if (--left === 0) this.waiting.delete(n);
    });
  }
  cancel(ids) { if (ids?.length) this.send("cancel", { ids }); }
  async saveFile(name, mime, text) { return this.ask("saveFile", { name, mime, text }); }
  /** A file downloaded from a host (base64), through the system's save dialog. */
  async saveBytes(name, mime, data64) { return this.ask("saveFile", { name, mime, data64 }); }
  async legacy() { return (await this.ask("legacy")).saved; }
  onNetworksChanged(f) { this.listeners.push(f); }
}

export class AgentHost {
  kind = "agent";
  label = "Web browser with the local server";
  canScan = true;
  constructor(base = AGENT_URL, token = null) {
    this.base = base;
    this.token = token;
    this.lan = base !== AGENT_URL;
    if (this.lan) this.label = "Web browser with a phone server on your network";
    this.opts = space(base);
  }
  headers(extra = {}) { return this.token ? { ...extra, authorization: `Bearer ${this.token}` } : extra; }
  /** Resolves to this host if the agent answers, otherwise throws. A phone server that wants pairing throws with code "not_paired". */
  async connect(timeoutMs = 2500) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(this.base + "/api/health", { ...this.opts, cache: "no-store", signal: ctl.signal, headers: this.headers() });
      const h = await r.json();
      if (h.agent !== "netadmin-agent") throw new Error("not a Network Administrator agent");
      this.server = h.server ?? "node"; // "android" for the app's own server
      if (h.bridgeVersion !== 2) throw new Error(`agent ${h.version} is not compatible with this version; use the v0.4.0 agent`);
      this.version = h.version;
      if (h.lan && !h.paired) throw Object.assign(new Error("this browser is not paired with the phone server"), { code: "not_paired" });
      return this;
    } finally {
      clearTimeout(t);
    }
  }
  /** Pair with the code the phone shows; keeps and returns the token. Throws with code "wrong_code" or "try_later". */
  async pair(code) {
    const r = await fetch(this.base + "/api/pair", { ...this.opts, method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: String(code ?? "").replace(/\D/g, "") }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.token) { this.token = j.token; return j.token; }
    throw Object.assign(new Error(j.error ?? `HTTP ${r.status}`), { code: j.error ?? "error" });
  }
  async hostInfo() {
    const r = await fetch(this.base + "/api/host", { ...this.opts, cache: "no-store", headers: this.headers() });
    if (!r.ok) throw new Error(`agent answered HTTP ${r.status}`);
    return r.json();
  }
  /** One request for a batch of actions; answers stream back one per line. */
  run(actions, onResult) {
    const fail = (e) => { for (const a of actions) if (!seen.has(a.id)) onResult({ id: a.id, ok: false, error: String(e?.message ?? e) }); };
    const seen = new Set();
    fetch(this.base + "/api/run", { ...this.opts, method: "POST", cache: "no-store", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify({ actions }) })
      .then(async (r) => {
        if (!r.ok) throw new Error(`agent answered HTTP ${r.status}`);
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i);
            buf = buf.slice(i + 1);
            if (!line.trim()) continue;
            const res = JSON.parse(line);
            seen.add(res.id);
            onResult(res);
          }
        }
        fail(new Error("the agent stopped answering"));
      })
      .catch(fail);
  }
  /** Diagnostics, Local speed: download n bytes from the server and time it. Resolves to {bytes, ms} or {error}. */
  async speed(bytes, signal) {
    const t0 = performance.now();
    try {
      const r = await fetch(`${this.base}/api/speed/${bytes}`, { ...this.opts, cache: "no-store", headers: this.headers(), signal });
      if (!r.ok) return { error: `the server answered HTTP ${r.status}` };
      const reader = r.body.getReader();
      let got = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        got += value.length;
      }
      return { bytes: got, ms: Math.max(1, Math.round(performance.now() - t0)) };
    } catch (e) {
      return { error: signal?.aborted ? "stopped" : String(e?.message ?? e) };
    }
  }
  cancel(ids) {
    if (!ids?.length) return;
    fetch(this.base + "/api/cancel", { ...this.opts, method: "POST", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify({ ids }) }).catch(() => {});
  }
  async saveFile(name, mime, text) { return download(name, mime, text); }
  async saveBytes(name, mime, data64) { return download(name, mime, fromB64(data64)); }
  async legacy() { return null; }
  onNetworksChanged() {}
  /** Service Monitoring: the phone's own monitoring (POST /api/monitor, paired browsers only); the computer agent has none, so the page checks (services.js). */
  get monitor() {
    if (this._monitor) return this._monitor;
    if (this.server === "android" && this.lan) {
      const addr = this.base.replace(/^https:\/\//, "").replace(/:\d+$/, "");
      this._monitor = new Monitor(async (req) => {
        const r = await fetch(this.base + "/api/monitor", { ...this.opts, method: "POST", cache: "no-store", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify(req) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok && !j.error) return { ok: false, error: `http_${r.status}` };
        return j;
      }, { via: "phone", options: [{ id: "phone", label: `Phone ${addr} (paired)` }, { id: "agent", label: "Agent on this computer (not connected)", disabled: true }] });
    } else if (this.server === "node") {
      this._monitor = new Monitor(null, { via: "agent", page: true, options: [{ id: "agent", label: "Computer agent on this computer" }, { id: "phone", label: "Phone server (not paired)", disabled: true }] });
    } else {
      this._monitor = null;
    }
    return this._monitor;
  }
  /** Remote Administration: POST /api/remote; a terminal's output is read by asking for new events (long polling). */
  get remote() {
    if (this._remote) return this._remote;
    const call = async (req, signal) => {
      const r = await fetch(this.base + "/api/remote", { ...this.opts, method: "POST", cache: "no-store", signal, headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify(req) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok && !j.error) return { ok: false, error: `http_${r.status}` };
      return j;
    };
    const shell = async (req, onEvent) => {
      const r = await call({ ...req, op: "shellOpen" });
      if (!r?.ok) return r;
      (async () => {
        let from = 0;
        for (let fails = 0; fails < 5;) {
          let e;
          try { e = await call({ op: "shellEvents", sid: r.sid, from, waitMs: 20000 }); } catch { fails++; await new Promise((x) => setTimeout(x, 1000)); continue; }
          if (!e?.ok) { onEvent({ type: "closed", error: e?.error ?? "closed" }); return; }
          fails = 0;
          from = e.next;
          for (const x of e.events) onEvent(x);
          if (e.closed || e.events.some((x) => x.type === "closed")) return;
        }
        onEvent({ type: "closed", error: "no_answer" });
      })();
      return r;
    };
    this._remote = new Remote(call, shell);
    return this._remote;
  }
}

/** The Android app's channel, or a plain browser. A local server is found by app.js, which looks for one every few seconds. */
export function detectHost() {
  return AndroidHost.detect() ?? new BrowserHost();
}
