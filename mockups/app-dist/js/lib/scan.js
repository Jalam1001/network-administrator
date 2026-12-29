// Runs one Network Discovery scan: the core decides every step and the host
// only executes the actions it hands out (probe an address, send datagrams
// and collect answers, read the neighbor table). No DOM here, so the Android
// app, the browser with the local agent, the agent's command line and the
// tests all use this same file.

export class ScanDriver {
  /**
   * core: Core from core.js. host: { run(actions, onResult), cancel(ids) }.
   * onUpdate(snapshot) is called about every `interval` ms and at the end.
   */
  constructor(core, host, onUpdate = () => {}, { interval = 200, now = () => Date.now() } = {}) {
    this.core = core;
    this.host = host;
    this.onUpdate = onUpdate;
    this.interval = interval;
    this.now = now;
    this.pending = [];
    this.flushQueued = false;
    this.timer = null;
    this.running = false;
    this.done = null;
  }

  /** Start a scan (kind "scan") or a refresh (kind "refresh"). */
  begin(kind, input) {
    if (this.running) return { ok: false, code: "busy", message: "A scan is already running." };
    const r = this.core.call(kind === "refresh" ? "scan.refresh" : "scan.start", { ...input, now: this.now() });
    if (!r.ok) return r;
    this.running = true;
    this.done = new Promise((resolve) => { this.resolveDone = resolve; });
    this.timer = setInterval(() => this.publish(), this.interval);
    this.onUpdate(r.snapshot);
    this.dispatch(r.actions);
    if (!this.core.call("scan.feed", { results: [], now: this.now() }).running) this.finish();
    return { ok: true };
  }

  start(input) { return this.begin("scan", input); }
  refresh(input) { return this.begin("refresh", input); }

  dispatch(actions) {
    if (!actions || actions.length === 0) return;
    const ids = new Set(actions.map((a) => a.id));
    let answered = 0;
    try {
      this.host.run(actions, (res) => {
        if (!ids.has(res.id)) return;
        answered++;
        this.accept(res);
      });
    } catch (e) {
      for (const a of actions) this.accept({ id: a.id, ok: false, error: String(e && e.message || e) });
    }
  }

  /** Results are fed to the core in small batches, not one call per answer. */
  accept(res) {
    if (!this.running) return;
    this.pending.push(res);
    if (!this.flushQueued) {
      this.flushQueued = true;
      setTimeout(() => this.flush(), 0);
    }
  }

  flush() {
    this.flushQueued = false;
    if (!this.running || this.pending.length === 0) return;
    const results = this.pending;
    this.pending = [];
    const r = this.core.call("scan.feed", { results, now: this.now() });
    this.dispatch(r.actions);
    if (!r.running) this.finish();
  }

  publish() {
    this.onUpdate(this.core.call("scan.snapshot", { now: this.now() }));
  }

  finish() {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer);
    const snap = this.core.call("scan.snapshot", { now: this.now() });
    this.onUpdate(snap);
    this.resolveDone(snap);
  }

  /** Stop now. Probes already sent end on their own short timeouts. */
  stop() {
    if (!this.running) return null;
    const r = this.core.call("scan.stop", { now: this.now() });
    try { this.host.cancel(r.cancel); } catch { /* the host may not support cancelling */ }
    this.pending = [];
    this.finish();
    return r.snapshot;
  }
}
