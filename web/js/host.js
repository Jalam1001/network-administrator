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

export const onAndroid = () => /Android/i.test(navigator.userAgent);

/** "granted", "prompt", "denied", or "unknown" when the browser has no such permission. */
export async function loopbackPermission() {
  // Only the current names: older Chromium answers "prompt" for the legacy
  // "local-network-access" name although it never asks, so it is not used.
  for (const name of ["loopback-network", "local-network"]) {
    try {
      const st = await navigator.permissions.query({ name });
      return st.state;
    } catch { /* this browser does not know the name */ }
  }
  return "unknown";
}

function download(name, mime, text) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { ok: true };
}

export class BrowserHost {
  kind = "browser";
  label = "Web browser";
  canScan = false;
  async hostInfo() { return { kind: "browser", platform: navigator.userAgent.includes("Android") ? "Browser on Android" : "Web browser", networks: [] }; }
  run(actions, onResult) { for (const a of actions) onResult({ id: a.id, ok: false, error: "This browser cannot open network sockets" }); }
  cancel() {}
  async saveFile(name, mime, text) { return download(name, mime, text); }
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
    channel.addEventListener("message", (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.event === "networksChanged") { for (const f of this.listeners) f(); return; }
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
  async legacy() { return (await this.ask("legacy")).saved; }
  onNetworksChanged(f) { this.listeners.push(f); }
}

export class AgentHost {
  kind = "agent";
  label = "Web browser with the local server";
  canScan = true;
  constructor(base = AGENT_URL) { this.base = base; }
  /** Resolves to this host if the agent answers, otherwise throws. */
  async connect(timeoutMs = 2500) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(this.base + "/api/health", { ...LOOPBACK, cache: "no-store", signal: ctl.signal });
      const h = await r.json();
      if (h.agent !== "netadmin-agent") throw new Error("not a Network Administrator agent");
      this.server = h.server ?? "node"; // "android" for the app's own server
      if (h.bridgeVersion !== 2) throw new Error(`agent ${h.version} is not compatible with this version; use the v0.4.0 agent`);
      this.version = h.version;
      return this;
    } finally {
      clearTimeout(t);
    }
  }
  async hostInfo() {
    const r = await fetch(this.base + "/api/host", { ...LOOPBACK, cache: "no-store" });
    if (!r.ok) throw new Error(`agent answered HTTP ${r.status}`);
    return r.json();
  }
  /** One request for a batch of actions; answers stream back one per line. */
  run(actions, onResult) {
    const fail = (e) => { for (const a of actions) if (!seen.has(a.id)) onResult({ id: a.id, ok: false, error: String(e?.message ?? e) }); };
    const seen = new Set();
    fetch(this.base + "/api/run", { ...LOOPBACK, method: "POST", cache: "no-store", headers: { "content-type": "application/json" }, body: JSON.stringify({ actions }) })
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
  cancel(ids) {
    if (!ids?.length) return;
    fetch(this.base + "/api/cancel", { ...LOOPBACK, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) }).catch(() => {});
  }
  async saveFile(name, mime, text) { return download(name, mime, text); }
  async legacy() { return null; }
  onNetworksChanged() {}
}

/** The Android app's channel, or a plain browser. A local server is found by app.js, which looks for one every few seconds. */
export function detectHost() {
  return AndroidHost.detect() ?? new BrowserHost();
}
