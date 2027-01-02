// The local agent's host adapter: the operating-system calls the shared core
// cannot make from a browser. It lists this computer's networks and runs
// the core's actions (TCP connect, ICMP through the system ping command, UDP
// datagrams, the neighbor table). It decides nothing about what to probe;
// the WASM core does. Every action is checked against the same limits as in
// the Android app before anything is sent.
import os from "node:os";
import dns from "node:dns";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";

const run = (cmd, args, timeout = 3000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout), stderr: String(stderr), err }));
  });

// --------------------------------------------------------------- addresses

export function parseIpv4(s) {
  // No leading zeros: "010" could be read as octal by other tools.
  const m = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(String(s ?? ""));
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;
}

/** Private, link-local and loopback, the only space the app may probe. */
export function isLocal(a) {
  if (a === null) return false;
  return (a >>> 24) === 10 || (a >>> 20) === 0xac1 || (a >>> 16) === 0xc0a8
    || (a >>> 16) === 0xa9fe || (a >>> 24) === 127;
}
const isLoopback = (a) => a !== null && (a >>> 24) === 127;

const prefixOf = (netmask) => {
  const n = parseIpv4(netmask);
  if (n === null) return null;
  let p = 0;
  while (p < 32 && ((n >>> (31 - p)) & 1)) p++;
  return p;
};

// ----------------------------------------------------------------- networks

async function defaultGateway() {
  if (process.platform === "linux" || process.platform === "android") {
    try {
      const t = await readFile("/proc/net/route", "utf8");
      for (const line of t.split("\n").slice(1)) {
        const f = line.trim().split(/\s+/);
        if (f.length > 3 && f[1] === "00000000" && (parseInt(f[3], 16) & 2)) {
          return { iface: f[0], gateway: [...Buffer.from(f[2], "hex").reverse()].join("."), source: "/proc/net/route" };
        }
      }
    } catch { /* not readable; try ip route */ }
    const r = await run("ip", ["-4", "route", "show", "default"]);
    const m = /default via (\S+)(?: dev (\S+))?/.exec(r.stdout);
    if (m) return { iface: m[2] ?? null, gateway: m[1], source: "ip route" };
    // Android (Termux): the default route is in a per-network table, so ask
    // which route an outside address would take. Nothing is sent.
    const g = await run("ip", ["-4", "route", "get", "1.1.1.1"]);
    const m2 = /via (\S+)(?:.* dev (\S+))?/.exec(g.stdout);
    if (m2) return { iface: m2[2] ?? null, gateway: m2[1], source: "ip route get" };
    return { iface: null, gateway: null, source: null };
  }
  if (process.platform === "darwin" || process.platform.endsWith("bsd")) {
    const r = await run("route", ["-n", "get", "default"]);
    const g = /gateway:\s*(\S+)/.exec(r.stdout), i = /interface:\s*(\S+)/.exec(r.stdout);
    return { iface: i?.[1] ?? null, gateway: g?.[1] ?? null, source: "route -n get default" };
  }
  if (process.platform === "win32") {
    const r = await run("route", ["print", "-4", "0.0.0.0"]);
    const m = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)/m.exec(r.stdout);
    return { iface: m?.[2] ?? null, gateway: m?.[1] ?? null, source: "route print" };
  }
  return { iface: null, gateway: null, source: null };
}

async function dnsServers() {
  // Termux keeps its resolver file under $PREFIX/etc.
  const files = [process.env.PREFIX && `${process.env.PREFIX}/etc/resolv.conf`, "/etc/resolv.conf"].filter(Boolean);
  for (const f of files) {
    try {
      const t = await readFile(f, "utf8");
      const list = [...t.matchAll(/^nameserver\s+(\d+\.\d+\.\d+\.\d+)/gm)].map((m) => m[1]);
      if (list.length) return list;
    } catch { /* try the next one */ }
  }
  // No resolv.conf (Windows): the servers Node's resolver read from the system settings.
  return dns.getServers().filter((s) => /^\d+\.\d+\.\d+\.\d+$/.test(s));
}

/** os.networkInterfaces(), or on Android (Termux), where that call is refused, `ip -4 -o addr`. */
async function interfaces() {
  try {
    return { list: os.networkInterfaces(), source: "Node os.networkInterfaces()" };
  } catch {
    const r = await run("ip", ["-4", "-o", "addr", "show"]);
    const list = {};
    for (const m of r.stdout.matchAll(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)\/(\d+)/gm)) {
      const p = Number(m[3]);
      const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
      const netmask = [24, 16, 8, 0].map((sh) => (mask >>> sh) & 255).join(".");
      (list[m[1]] ??= []).push({ family: "IPv4", address: m[2], netmask, internal: m[2].startsWith("127."), mac: null });
    }
    return { list, source: "ip -4 -o addr" };
  }
}

function transportOf(name) {
  const n = name.toLowerCase();
  if (/^(wl|wlan|wlp|wifi|en0$|airport)/.test(n)) return "wifi";
  if (/^(tun|tap|wg|utun|ppp|ipsec|zt|tailscale)/.test(n)) return "vpn";
  if (/^(eth|en|eno|ens|enp|em)/.test(n)) return "ethernet";
  return null;
}

let pingChecked = null;
async function pingAvailable() {
  if (pingChecked === null) {
    const r = await run("ping", process.platform === "win32" ? ["-n", "1", "-w", "300", "127.0.0.1"]
      : ["-c", "1", "-W", "1", "127.0.0.1"]);
    pingChecked = r.ok;
  }
  return pingChecked;
}

/** Raw facts about this computer's IPv4 networks. The core derives the rest. */
export async function hostInfo() {
  const gw = await defaultGateway();
  const dns = await dnsServers();
  const networks = [];
  const ifs = await interfaces();
  for (const [name, list] of Object.entries(ifs.list)) {
    for (const a of list ?? []) {
      if ((a.family !== "IPv4" && a.family !== 4) || a.internal) continue;
      const prefixLength = prefixOf(a.netmask);
      const ip = parseIpv4(a.address);
      const g = parseIpv4(gw.gateway);
      const holdsGw = g !== null && prefixLength !== null
        && ((ip >>> (32 - prefixLength)) === (g >>> (32 - prefixLength)) || prefixLength === 0);
      const isDefault = name === gw.iface || (gw.iface === null && holdsGw);
      networks.push({
        interface: name,
        ipv4: a.address,
        prefixLength,
        gateway: isDefault || holdsGw ? gw.gateway : null,
        transport: transportOf(name),
        dns: isDefault ? dns : [],
        selfMac: a.mac && a.mac !== "00:00:00:00:00:00" ? a.mac : null,
        isDefault,
      });
    }
  }
  return {
    kind: "agent",
    platform: `${os.type()} ${os.release()} (local agent, Node ${process.versions.node})`,
    source: `${ifs.source}${gw.source ? ` and ${gw.source}` : ""}`,
    icmp: (await pingAvailable()) ? "ping" : null,
    networks,
  };
}

// ------------------------------------------------------------------ actions

const MAX_STEPS = 20;
const MAX_SENDS = 1100;
const MAX_PACKETS = 2048;
const UDP_PORTS = new Set([53, 137, 5353]);

/** Same rules as the Android host: local targets only, a few UDP services. */
export function checkAction(a, info) {
  const dns = new Set((info?.networks ?? []).flatMap((n) => n.dns ?? []));
  if (a.kind === "reach" && a.purpose === "internet") {
    // Diagnostics internet check (v0.7.0): one TCP connection to port 443 of a public address; nothing is sent over it.
    const ip = parseIpv4(a.ip);
    if (ip === null || isLocal(ip) || ip >>> 24 === 0 || ip >>> 24 >= 224 || ip >>> 22 === 0x191) return "not a public address";
    const s = Array.isArray(a.steps) && a.steps.length === 1 ? a.steps[0] : null;
    if (!s || s.icmp || s.tcp !== 443) return "the internet check only connects to TCP port 443";
    if (!(Number(s.timeoutMs) > 0 && Number(s.timeoutMs) <= 5000)) return "bad timeout";
    return null;
  }
  if (a.kind === "reach") {
    const ip = parseIpv4(a.ip);
    if (!isLocal(ip)) return "target is not a private, link-local or loopback address";
    if (!Array.isArray(a.steps) || a.steps.length === 0 || a.steps.length > MAX_STEPS) return "bad steps";
    for (const s of a.steps) {
      const t = Number(s.timeoutMs);
      if (!(t > 0 && t <= 10000)) return "bad timeout";
      if (!s.icmp && !(Number.isInteger(s.tcp) && s.tcp > 0 && s.tcp < 65536)) return "bad step";
    }
    return null;
  }
  if (a.kind === "udp") {
    if (!Array.isArray(a.sends) || a.sends.length > MAX_SENDS) return "bad sends";
    if (!(Number(a.listenMs) > 0 && Number(a.listenMs) <= 10000)) return "bad listen time";
    for (const s of a.sends) {
      const ip = parseIpv4(s.ip);
      const port = Number(s.port);
      if (typeof s.data !== "string" || s.data.length > 700) return "bad payload";
      if (s.ip === "224.0.0.251" && port === 5353) continue;
      if (dns.has(s.ip) && port === 53) continue;
      if (!isLocal(ip)) return "target is not a private, link-local or loopback address";
      if (!isLoopback(ip) && !UDP_PORTS.has(port)) return "UDP port not allowed";
    }
    return null;
  }
  if (a.kind === "svc") {
    // Service Monitoring (v0.9.0): one connection to a local address.
    if (!isLocal(parseIpv4(a.ip))) return "target is not a private, link-local or loopback address";
    const port = Number(a.port);
    if (!(Number.isInteger(port) && port > 0 && port < 65536)) return "bad port";
    const t = Number(a.timeoutMs);
    if (!(t > 0 && t <= 10000)) return "bad timeout";
    if (a.send != null && (typeof a.send !== "string" || Buffer.from(a.send, "base64").length > 512)) return "bad payload";
    const rb = Number(a.readBytes ?? 0);
    if (!(Number.isInteger(rb) && rb >= 0 && rb <= 1024)) return "bad read size";
    return null;
  }
  if (a.kind === "neighbors") return null;
  if (a.kind === "trace") {
    // Diagnostics (v0.7.0): strictly local, so only a local target.
    if (!isLocal(parseIpv4(a.ip))) return "target is not a private, link-local or loopback address";
    const hops = Number(a.maxHops);
    const t = Number(a.timeoutMs);
    if (!(Number.isInteger(hops) && hops >= 1 && hops <= 30)) return "bad hop limit";
    if (!(t > 0 && t <= 5000)) return "bad timeout";
    return null;
  }
  return "unknown action";
}

function tcpTry(ip, port, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const ms = () => Number(process.hrtime.bigint() - t0) / 1e6;
    const s = net.connect({ host: ip, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeoutMs, () => done(null));
    s.once("connect", () => done({ rttMs: ms(), detail: "open" }));
    s.once("error", (e) => done(e.code === "ECONNREFUSED" ? { rttMs: ms(), detail: "refused" } : null));
  });
}

async function ping(ip, timeoutMs) {
  const args = process.platform === "win32" ? ["-n", "1", "-w", String(timeoutMs), ip]
    : process.platform === "darwin" ? ["-c", "1", "-W", String(timeoutMs), "-n", ip]
      : ["-c", "1", "-W", String(Math.max(1, Math.ceil(timeoutMs / 1000))), "-n", ip];
  const t0 = process.hrtime.bigint();
  const r = await run("ping", args, timeoutMs + 1500);
  if (!r.ok) return null;
  if (process.platform === "win32" && !/TTL=/i.test(r.stdout)) return null;
  const m = /time[=<]\s*([\d.]+)\s*ms/i.exec(r.stdout);
  return { rttMs: m ? Number(m[1]) : Number(process.hrtime.bigint() - t0) / 1e6, detail: "ping" };
}

async function reach(a) {
  for (let i = 0; i < a.steps.length; i++) {
    const s = a.steps[i];
    const r = s.icmp ? await ping(a.ip, s.timeoutMs) : await tcpTry(a.ip, s.tcp, s.timeoutMs);
    if (r) return { id: a.id, ok: true, step: i, rttMs: r.rttMs, detail: r.detail };
  }
  return { id: a.id, ok: false };
}

/**
 * Service Monitoring (v0.9.0): connect (TLS for HTTPS, where the device's own
 * certificate is accepted: this only asks whether it answers), send what the
 * core planned, read up to readBytes bytes or the first line. The core's rule
 * (svc.judge) says what the answer means.
 */
function svc(a) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const ms = () => Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10;
    const read = Number(a.readBytes ?? 0);
    const send = a.send ? Buffer.from(a.send, "base64") : null;
    let rtt = null;
    let first = null;
    const chunks = [];
    let got = 0;
    let finished = false;
    const sock = net.connect({ host: a.ip, port: Number(a.port) });
    let s = sock;
    const done = (v) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { s.destroy(); sock.destroy(); } catch { /* closed */ }
      resolve({ id: a.id, ...v });
    };
    const answer = () => done({ ok: true, rttMs: rtt, ...(first != null ? { firstMs: first } : {}), data: Buffer.concat(chunks).subarray(0, read).toString("base64") });
    const timer = setTimeout(() => (rtt == null ? done({ ok: false, error: "timeout" }) : got ? answer() : done(read ? { ok: false, error: "timeout" } : { ok: true, rttMs: rtt })), Number(a.timeoutMs));
    sock.once("error", (e) => done({ ok: false, error: e.code === "ECONNREFUSED" ? "connection refused" : e.code === "EHOSTUNREACH" || e.code === "ENETUNREACH" ? "host unreachable" : String(e.message).slice(0, 80) }));
    sock.once("connect", () => {
      rtt = ms();
      if (!read && !send) return done({ ok: true, rttMs: rtt });
      const go = () => {
        s.on("data", (d) => {
          if (first == null) first = ms();
          chunks.push(d);
          got += d.length;
          if (got >= read || d.includes(0x0a)) answer();
        });
        s.once("end", answer);
        if (send) s.write(send);
      };
      if (a.tls) {
        s = tls.connect({ socket: sock, rejectUnauthorized: false, servername: undefined });
        s.once("error", (e) => done({ ok: false, error: String(e.message).slice(0, 80) }));
        s.once("secureConnect", go);
      } else go();
    });
  });
}

const sessions = new Map();

function udp(a) {
  return new Promise((resolve) => {
    const packets = [];
    let sent = 0;
    let error = null;
    const sock = dgram.createSocket({ type: "udp4" });
    const t0 = process.hrtime.bigint();
    const finish = () => {
      clearTimeout(timer);
      sessions.delete(a.id);
      try { sock.close(); } catch { /* closed */ }
      resolve({ id: a.id, ok: sent > 0 || a.sends.length === 0, sent, error, packets });
    };
    const timer = setTimeout(finish, a.listenMs);
    sessions.set(a.id, finish);
    sock.on("message", (msg, rinfo) => {
      if (packets.length < MAX_PACKETS && msg.length <= 9000) {
        packets.push({ ip: rinfo.address, port: rinfo.port, rttMs: Math.round(Number(process.hrtime.bigint() - t0) / 1e5) / 10, data: msg.toString("base64") });
      }
    });
    sock.on("error", (e) => { error = e.message; });
    sock.bind(0, () => {
      for (const s of a.sends) {
        const buf = Buffer.from(s.data, "base64");
        sock.send(buf, Number(s.port), s.ip, (e) => {
          if (e) error = e.message; else sent++;
        });
      }
    });
  });
}

/** System traceroute (Linux, macOS) or tracert (Windows), numeric; the core reads the text. */
async function trace(a) {
  const hops = Number(a.maxHops);
  const secs = Math.max(1, Math.ceil(Number(a.timeoutMs) / 1000));
  const win = process.platform === "win32";
  const tool = win ? "tracert" : "traceroute";
  const args = win ? ["-d", "-h", String(hops), "-w", String(Number(a.timeoutMs)), a.ip] : ["-n", "-q", "1", "-m", String(hops), "-w", String(secs), a.ip];
  const r = await run(tool, args, hops * secs * 1000 * (win ? 3 : 1) + 5000);
  if (!r.ok && !r.stdout) return { id: a.id, ok: false, tool, error: r.err?.code === "ENOENT" ? `${tool} is not installed on this computer` : (r.stderr || r.err?.message || "failed").trim().slice(0, 120) };
  return { id: a.id, ok: true, tool: `${tool} ${args.join(" ")}`, text: String(r.stdout).slice(0, 20000) };
}

async function neighbors(a) {
  const sources = [];
  if (process.platform === "linux" || process.platform === "android") {
    try {
      sources.push({ name: "/proc/net/arp", ok: true, text: await readFile("/proc/net/arp", "utf8") });
    } catch (e) {
      sources.push({ name: "/proc/net/arp", ok: false, error: e.code ?? e.message });
    }
    const r = await run("ip", ["-4", "neigh", "show"]);
    sources.push(r.ok ? { name: "ip neigh", ok: true, text: r.stdout }
      : { name: "ip neigh", ok: false, error: (r.stderr || r.err?.message || "").trim().slice(0, 80) });
  } else {
    const r = await run("arp", ["-a"]);
    sources.push(r.ok ? { name: "arp -a", ok: true, text: r.stdout } : { name: "arp -a", ok: false, error: "arp -a failed" });
  }
  return { id: a.id, ok: true, sources };
}

/** A host for the scan driver: runs every action, at most `limit` at a time. */
export class NodeHost {
  constructor({ limit = 64 } = {}) {
    this.limit = limit;
    this.active = 0;
    this.queue = [];
    this.info = null;
  }
  async hostInfo() {
    this.info = await hostInfo();
    return this.info;
  }
  async one(a) {
    const why = checkAction(a, this.info);
    if (why) return { id: a.id, ok: false, error: `refused: ${why}` };
    try {
      if (a.kind === "reach") return await reach(a);
      if (a.kind === "udp") return await udp(a);
      if (a.kind === "trace") return await trace(a);
      if (a.kind === "svc") return await svc(a);
      return await neighbors(a);
    } catch (e) {
      return { id: a.id, ok: false, error: String(e?.message ?? e) };
    }
  }
  run(actions, onResult) {
    for (const a of actions) {
      // UDP sessions and the neighbor read run at once; probes share the limit.
      if (a.kind !== "reach") this.one(a).then(onResult);
      else this.queue.push([a, onResult]);
    }
    this.pump();
  }
  pump() {
    while (this.active < this.limit && this.queue.length) {
      const [a, cb] = this.queue.shift();
      this.active++;
      this.one(a).then((r) => { this.active--; cb(r); this.pump(); });
    }
  }
  cancel(ids) {
    const set = new Set(ids);
    this.queue = this.queue.filter(([a]) => !set.has(a.id));
    for (const id of ids) sessions.get(id)?.();
  }
}
