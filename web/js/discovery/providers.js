// Where discovery runs. The dashboard talks to one of these with the same
// calls and gets the same JSON state, so the screen does not care which.
//
// AndroidProvider: the native engine in the Android app (window.NetAdminAndroid).
// AgentProvider: the optional local agent (backend/netadmin-agent.mjs) on
//   http://127.0.0.1:47123, for desktop browsers.
// A plain browser tab has neither, and says so; it never fakes a scan.

export const AGENT_URL = "http://127.0.0.1:47123";

export class AndroidProvider {
  constructor(bridge) {
    this.bridge = bridge;
    this.kind = "android";
    this.label = "Android app (native engine)";
  }
  static detect() {
    const b = globalThis.NetAdminAndroid;
    return b && typeof b.startScan === "function" ? new AndroidProvider(b) : null;
  }
  async info() { return JSON.parse(this.bridge.networkInfo()); }
  async start(range) { return JSON.parse(this.bridge.startScan(range)); }
  async stop() { this.bridge.stopScan(); return { ok: true }; }
  async refresh(ips) { return JSON.parse(this.bridge.refresh(ips.join(","))); }
  async state() { return JSON.parse(this.bridge.state()); }
}

export class AgentProvider {
  constructor(base = AGENT_URL) {
    this.base = base;
    this.kind = "agent";
    this.label = "Local agent on this computer";
  }
  async #get(path) {
    const r = await fetch(this.base + path, { cache: "no-store" });
    if (!r.ok) throw new Error(`agent answered HTTP ${r.status}`);
    return r.json();
  }
  async #post(path, body) {
    const r = await fetch(this.base + path, {
      method: "POST", cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    if (!r.ok && r.status !== 200) throw new Error(`agent answered HTTP ${r.status}`);
    return r.json();
  }
  /** Resolves to the provider if the agent answers, otherwise throws. */
  async connect(timeoutMs = 2500) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(this.base + "/api/health", { cache: "no-store", signal: ctl.signal });
      const h = await r.json();
      if (h.agent !== "netadmin-agent") throw new Error("not a Network Administrator agent");
      this.version = h.version;
      return this;
    } finally {
      clearTimeout(t);
    }
  }
  info() { return this.#get("/api/network"); }
  start(range) { return this.#post("/api/scan", { range }); }
  stop() { return this.#post("/api/stop"); }
  refresh(ips) { return this.#post("/api/refresh", { ips }); }
  state() { return this.#get("/api/state"); }
}
