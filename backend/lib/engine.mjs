// Discovery engine for the local agent. Same methods, order and state shape
// as the Android engine (DiscoveryEngine.java), so the dashboard renders
// either one the same way. Values no method returned stay null.
import net from "node:net";
import dgram from "node:dgram";
import dns from "node:dns/promises";
import { parseRange, parseIpv4, formatIpv4, isLocal, rangeText, MAX_ADDRESSES } from "./range.mjs";
import { ptrQuery, parseDns, reverseName, messageId, nodeStatusRequest, parseNodeStatus,
  TYPE_A, TYPE_PTR } from "./wire.mjs";
import * as sys from "./platform.mjs";

export const DEFAULTS = {
  concurrency: 64,
  icmpTimeoutMs: 600,
  tcpTimeoutMs: 300,
  tcpPorts: [80, 443, 22, 445, 62078, 8080],
  nameTimeoutMs: 800,
  mdnsPort: 5353,
  mdnsGroup: "224.0.0.251",
  netbiosPort: 137,
  mdnsListenMs: 2500,
  useIcmp: true,
  readNeighbors: true,
  oui: null, // Map of "001A2B" -> organization, only if the user supplied oui.csv
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function newDevice(ip) {
  return {
    ip, reachability: null, method: null, rttMs: null, hostname: null, hostnameSource: null,
    names: [], mac: null, macSource: null, manufacturer: null, manufacturerNote: null,
    services: [], isGateway: false, isSelf: false, lastSeen: 0,
  };
}

export class Engine {
  constructor(options = {}, platform = sys) {
    this.opt = { ...DEFAULTS, ...options };
    this.sys = platform;
    this.scanId = 0;
    this.running = false;
    this.cancelled = false;
    this.mode = "idle";
    this.phase = "idle";
    this.range = null;
    this.total = 0;
    this.probed = 0;
    this.startedAt = 0;
    this.finishedAt = 0;
    this.error = null;
    this.network = null;
    this.devices = new Map();
    this.methods = [];
    this.sockets = new Set();
    this.done = Promise.resolve();
  }

  // ------------------------------------------------------------------ API

  start(text) {
    if (this.running) return { ok: false, error: "busy" };
    let r;
    try {
      r = parseRange(text);
    } catch (e) {
      return { ok: false, error: e.code ?? "syntax" };
    }
    const targets = [];
    for (let a = r.first; a <= r.last; a++) targets.push(a);
    this.#begin("scan", rangeText(r), targets.length);
    this.devices.clear();
    this.done = this.#runScan(this.scanId, r, targets);
    return { ok: true };
  }

  refresh(ips) {
    if (this.running) return { ok: false, error: "busy" };
    const targets = [];
    for (const s of ips ?? []) {
      const a = parseIpv4(s);
      if (a === null || !isLocal(a)) return { ok: false, error: "public" };
      targets.push(a);
    }
    if (!targets.length) return { ok: false, error: "empty" };
    if (targets.length > MAX_ADDRESSES) return { ok: false, error: "too_large" };
    this.#begin("refresh", this.range, targets.length);
    for (const k of [...this.devices.keys()]) if (!targets.includes(k)) this.devices.delete(k);
    for (const a of targets) if (!this.devices.has(a)) this.devices.set(a, newDevice(a));
    this.done = this.#runRefresh(this.scanId, targets);
    return { ok: true };
  }

  stop() {
    if (!this.running) return;
    this.cancelled = true;
    this.phase = "stopping";
    for (const s of this.sockets) s.destroy();
  }

  state() {
    const end = this.finishedAt || (this.startedAt ? Date.now() : 0);
    const list = [...this.devices.values()].sort((a, b) => a.ip - b.ip)
      .map((d) => ({ ...d, ip: formatIpv4(d.ip), names: [...d.names], services: [...d.services] }));
    return {
      scanId: this.scanId, mode: this.mode, running: this.running, cancelled: this.cancelled,
      phase: this.phase, range: this.range, total: this.total, probed: Math.min(this.probed, this.total),
      found: list.filter((d) => d.reachability !== "not_responding").length,
      startedAt: this.startedAt, finishedAt: this.finishedAt || null,
      elapsedMs: this.startedAt ? end - this.startedAt : 0, error: this.error,
      platform: `Local agent on ${process.platform} (Node ${process.version})`,
      network: this.network, methods: [...this.methods], devices: list,
    };
  }

  // ------------------------------------------------------------ internals

  #begin(mode, range, count) {
    this.scanId++;
    Object.assign(this, {
      running: true, cancelled: false, mode, phase: "starting", range, total: count, probed: 0,
      startedAt: Date.now(), finishedAt: 0, error: null,
    });
    this.methods = [];
  }

  #finish(id, err) {
    if (id !== this.scanId) return;
    this.running = false;
    this.finishedAt = Date.now();
    this.phase = this.cancelled ? "cancelled" : err ? "failed" : "complete";
    if (err) this.error = String(err.message ?? err);
  }

  #device(ip) {
    let d = this.devices.get(ip);
    if (!d) this.devices.set(ip, (d = newDevice(ip)));
    return d;
  }

  #live() {
    return [...this.devices.values()].filter((d) => d.reachability && d.reachability !== "not_responding");
  }

  async #pool(items, n, fn) {
    let i = 0;
    const worker = async () => {
      while (i < items.length && !this.cancelled) await fn(items[i++]);
    };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  }

  async #runScan(id, range, targets) {
    let err = null;
    let mdns = null;
    try {
      this.network = await this.sys.networkInfo();
      const icmp = this.opt.useIcmp && (await this.sys.pingAvailable());
      if (this.opt.useIcmp && !icmp) this.methods.push("ICMP: no usable ping command on this system; TCP probes only");
      this.methods.push(`Probe: ${icmp ? `ICMP echo via ping (${this.opt.icmpTimeoutMs} ms), then ` : ""}`
        + `TCP connect to ports ${this.opt.tcpPorts.join(", ")} (${this.opt.tcpTimeoutMs} ms each); `
        + "a refused connection counts as up");
      this.phase = "probing";
      mdns = await this.#mdnsOpen(range);
      if (mdns) mdns.queryServices();

      const g = this.network.gateway ? parseIpv4(this.network.gateway) : null;
      const self = this.network.ipv4 ? parseIpv4(this.network.ipv4) : null;
      const order = [...targets].sort((a, b) => (b === self) - (a === self) || (b === g) - (a === g));
      await this.#pool(order, this.opt.concurrency, async (ip) => {
        const r = await this.#probe(ip, icmp);
        this.probed++;
        if (r) Object.assign(this.#device(ip), { reachability: "reachable", method: r.method, rttMs: r.rttMs, lastSeen: Date.now() });
      });
      const answered = this.#live().length;
      if (targets.length >= 16 && answered * 10 >= targets.length * 9) {
        this.methods.push(`Warning: ${answered} of ${targets.length} addresses answered. A firewall, VPN or `
          + "proxy may be answering for absent hosts; check these results.");
      }

      if (!this.cancelled) {
        this.phase = "names";
        const alive = this.#live();
        if (mdns) for (const d of alive) mdns.queryReverse(d.ip);
        await this.#pool(alive, 32, (d) => this.#names(d));
        if (mdns) await mdns.drain(this.opt.mdnsListenMs);
      }
      if (mdns) {
        mdns.close();
        this.methods.push(`mDNS: ${mdns.responses} responses from ${mdns.responders.size} hosts`);
      }
      if (!this.cancelled && this.opt.readNeighbors) {
        this.phase = "neighbors";
        const t = await this.sys.neighborTable();
        let hits = 0;
        for (const d of this.#live()) {
          const mac = t.macs.get(formatIpv4(d.ip));
          if (mac) { this.#setMac(d, mac, "Neighbor table"); hits++; }
        }
        this.methods.push(`Neighbor table: ${t.status}; matched ${hits} devices`);
      }
      this.#roles();
    } catch (e) {
      err = e;
    } finally {
      mdns?.close();
      this.#finish(id, err);
    }
  }

  async #runRefresh(id, targets) {
    let err = null;
    try {
      this.network = await this.sys.networkInfo();
      const icmp = this.opt.useIcmp && (await this.sys.pingAvailable());
      this.phase = "probing";
      this.methods.push(`Refresh: re-probed ${targets.length} listed devices with the same probe methods`);
      await this.#pool(targets, this.opt.concurrency, async (ip) => {
        const r = await this.#probe(ip, icmp);
        this.probed++;
        const d = this.#device(ip);
        if (r) Object.assign(d, { reachability: "reachable", method: r.method, rttMs: r.rttMs, lastSeen: Date.now() });
        else Object.assign(d, { reachability: "not_responding", method: "No answer to any probe during refresh", rttMs: null });
      });
      this.#roles();
    } catch (e) {
      err = e;
    } finally {
      this.#finish(id, err);
    }
  }

  async #probe(ip, icmp) {
    const addr = formatIpv4(ip);
    if (icmp) {
      const rtt = await this.sys.ping(addr, this.opt.icmpTimeoutMs);
      if (rtt !== null) return { method: "ICMP echo reply", rttMs: rtt };
    }
    for (const port of this.opt.tcpPorts) {
      if (this.cancelled) return null;
      const r = await this.#tcp(addr, port);
      if (r) return r;
    }
    return null;
  }

  #tcp(host, port) {
    return new Promise((resolve) => {
      const t0 = process.hrtime.bigint();
      const ms = () => Math.round(Number(process.hrtime.bigint() - t0) / 1e6);
      const s = net.connect({ host, port });
      this.sockets.add(s);
      const done = (v) => { this.sockets.delete(s); s.destroy(); resolve(v); };
      s.setTimeout(this.opt.tcpTimeoutMs, () => done(null));
      s.once("connect", () => done({ method: `TCP port ${port} open`, rttMs: ms() }));
      s.once("error", (e) => done(e.code === "ECONNREFUSED"
        ? { method: `TCP port ${port} refused (host is up)`, rttMs: ms() } : null));
    });
  }

  async #names(d) {
    if (this.cancelled) return;
    const addr = formatIpv4(d.ip);
    const nb = await this.#netbios(addr);
    if (nb) {
      this.#addName(d, nb.name, "NetBIOS");
      this.#setMac(d, nb.mac, "NetBIOS node status");
    }
    if (this.cancelled) return;
    try {
      const names = await Promise.race([dns.reverse(addr), sleep(1500).then(() => [])]);
      for (const n of names) this.#addName(d, n, "Reverse DNS");
    } catch { /* no PTR record */ }
  }

  #netbios(addr) {
    return new Promise((resolve) => {
      const s = dgram.createSocket("udp4");
      const id = 0x4e00 | (parseIpv4(addr) & 0xff);
      const t = setTimeout(() => { s.close(); resolve(null); }, this.opt.nameTimeoutMs);
      s.on("error", () => { clearTimeout(t); s.close(); resolve(null); });
      s.on("message", (m, rinfo) => {
        if (rinfo.address !== addr || messageId(m) !== id) return;
        clearTimeout(t);
        s.close();
        resolve(parseNodeStatus(m));
      });
      s.send(nodeStatusRequest(id), this.opt.netbiosPort, addr, (e) => {
        if (e) { clearTimeout(t); s.close(); resolve(null); }
      });
    });
  }

  #addName(d, name, source) {
    if (!name) return;
    const n = name.endsWith(".") ? name.slice(0, -1) : name;
    if (!n || n === formatIpv4(d.ip)) return;
    if (d.names.some((e) => e.name.toLowerCase() === n.toLowerCase())) return;
    d.names.push({ name: n, source });
    if (!d.hostname) { d.hostname = n; d.hostnameSource = source; }
  }

  #setMac(d, mac, source) {
    if (!mac || d.mac) return;
    d.mac = mac;
    d.macSource = source;
    const first = parseInt(mac.slice(0, 2), 16);
    if (first & 2) {
      d.manufacturerNote = "Locally administered (often randomized) address; no manufacturer is registered for it";
    } else if (this.opt.oui) {
      const org = this.opt.oui.get(mac.replace(/:/g, "").slice(0, 6).toUpperCase());
      if (org) d.manufacturer = org;
      else d.manufacturerNote = "Prefix not found in the supplied OUI file (it may be an MA-M or MA-S block)";
    } else {
      d.manufacturerNote = "No vendor (OUI) database loaded; start the agent with --oui oui.csv to look one up";
    }
  }

  #roles() {
    const g = this.network?.gateway ? parseIpv4(this.network.gateway) : null;
    const self = this.network?.ipv4 ? parseIpv4(this.network.ipv4) : null;
    for (const d of this.devices.values()) {
      d.isGateway = d.ip === g;
      d.isSelf = d.ip === self;
      if (d.isSelf && this.network.selfMac) this.#setMac(d, this.network.selfMac, "This device");
    }
  }

  async #mdnsOpen(range) {
    const s = dgram.createSocket("udp4");
    try {
      await new Promise((res, rej) => { s.once("error", rej); s.bind(0, res); });
    } catch (e) {
      this.methods.push(`mDNS: could not open a UDP socket (${e.code ?? e.message})`);
      return null;
    }
    const self = this;
    const m = {
      responses: 0, responders: new Set(), lastSend: Date.now(), closed: false,
      send(buf, port, host) {
        m.lastSend = Date.now();
        return new Promise((r) => s.send(buf, port, host, (e) => r(e)));
      },
      async queryServices() {
        const e = await m.send(ptrQuery(0, "_services._dns-sd._udp.local"), self.opt.mdnsPort, self.opt.mdnsGroup);
        self.methods.push(e ? `mDNS: multicast query failed (${e.code ?? e.message})`
          : `mDNS: sent DNS-SD service enumeration to ${self.opt.mdnsGroup}:${self.opt.mdnsPort}`);
      },
      queryReverse(ip) {
        m.send(ptrQuery(ip & 0xffff, reverseName(ip)), self.opt.mdnsPort, formatIpv4(ip));
      },
      async drain(quietMs) {
        while (!self.cancelled && Date.now() - m.lastSend < quietMs) await sleep(100);
      },
      close() {
        if (!m.closed) { m.closed = true; s.close(); }
      },
    };
    s.on("error", () => {});
    s.on("message", (msg, rinfo) => {
      const ip = parseIpv4(rinfo.address);
      if (ip === null || ip < range.first || ip > range.last) return; // never record outside the range
      const rs = parseDns(msg);
      if (!rs.length) return;
      m.responses++;
      m.responders.add(ip);
      const d = self.#device(ip);
      if (!d.reachability) Object.assign(d, { reachability: "mdns_only", method: "Answered mDNS only", lastSeen: Date.now() });
      const rev = reverseName(ip);
      for (const r of rs) {
        if (r.type === TYPE_PTR && r.name.toLowerCase() === rev) self.#addName(d, r.data, "mDNS");
        else if (r.type === TYPE_A && r.data === rinfo.address) self.#addName(d, r.name, "mDNS");
        else if (r.type === TYPE_PTR && r.name.startsWith("_services._dns-sd")) {
          const label = r.data?.endsWith(".local") ? r.data.slice(0, -6) : r.data;
          if (label && !d.services.includes(label)) d.services.push(label);
        }
      }
    });
    return m;
  }
}
