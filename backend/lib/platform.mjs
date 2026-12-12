// Operating-system access for the local agent: network details, ICMP via the
// system ping command, and the neighbor (ARP) table. Each function reports
// what it could not do instead of guessing.
import os from "node:os";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parseIpv4, formatIpv4, suggestRange, mask } from "./range.mjs";

const run = (cmd, args, timeout = 3000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout), stderr: String(stderr), err }));
  });

async function defaultGateway() {
  if (process.platform === "linux" || process.platform === "android") {
    try {
      const t = await readFile("/proc/net/route", "utf8");
      for (const line of t.split("\n").slice(1)) {
        const f = line.trim().split(/\s+/);
        if (f.length > 3 && f[1] === "00000000" && (parseInt(f[3], 16) & 2)) {
          const g = Buffer.from(f[2], "hex").reverse();
          return { iface: f[0], gateway: [...g].join("."), source: "/proc/net/route" };
        }
      }
    } catch { /* restricted on Android; try ip route */ }
    const r = await run("ip", ["-4", "route", "show", "default"]);
    const m = /default via (\S+)(?: dev (\S+))?/.exec(r.stdout);
    if (m) return { iface: m[2] ?? null, gateway: m[1], source: "ip route" };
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

const prefixOf = (netmask) => {
  const n = parseIpv4(netmask);
  if (n === null) return null;
  let p = 0;
  while (p < 32 && ((n >>> (31 - p)) & 1)) p++;
  return mask(p) === n ? p : null;
};

export async function networkInfo() {
  const gw = await defaultGateway();
  const ifs = os.networkInterfaces();
  const cands = [];
  for (const [name, list] of Object.entries(ifs)) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" && a.family !== 4) continue;
      if (a.internal) continue;
      cands.push({ name, ...a });
    }
  }
  const g = gw.gateway ? parseIpv4(gw.gateway) : null;
  // Prefer the interface that holds the default route, then one whose subnet holds the gateway.
  let pick = cands.find((c) => c.name === gw.iface || c.address === gw.iface);
  if (!pick && g !== null) {
    pick = cands.find((c) => {
      const p = prefixOf(c.netmask), a = parseIpv4(c.address);
      return p !== null && ((a & mask(p)) >>> 0) === ((g & mask(p)) >>> 0);
    });
  }
  pick ??= cands[0];
  const notes = [];
  if (!pick) notes.push("No non-loopback IPv4 interface found.");
  const ipv4 = pick ? parseIpv4(pick.address) : null;
  const prefixLength = pick ? prefixOf(pick.netmask) : null;
  if (!gw.gateway) notes.push("Default gateway could not be read on this system.");
  if (ipv4 !== null && prefixLength !== null && suggestRange(ipv4, prefixLength) === null) {
    notes.push("This network uses addresses outside private, link-local and loopback space. "
      + "Discovery only scans those ranges, so no default range is offered.");
  }
  const mac = pick && pick.mac && pick.mac !== "00:00:00:00:00:00" ? pick.mac.toLowerCase() : null;
  return {
    available: ipv4 !== null && prefixLength !== null,
    interface: pick?.name ?? null,
    ipv4: ipv4 === null ? null : formatIpv4(ipv4),
    prefixLength,
    subnet: ipv4 === null || prefixLength === null ? null
      : `${formatIpv4((ipv4 & mask(prefixLength)) >>> 0)}/${prefixLength}`,
    gateway: gw.gateway,
    transport: null,
    dns: [],
    selfMac: mac,
    suggestedRange: ipv4 === null || prefixLength === null ? null : suggestRange(ipv4, prefixLength),
    source: `Node os.networkInterfaces()${gw.source ? ` and ${gw.source}` : ""}`,
    notes,
  };
}

let pingChecked = null;
/** Is a usable ping command present? Checked once. */
export async function pingAvailable() {
  if (pingChecked === null) {
    const r = await run("ping", process.platform === "win32" ? ["-n", "1", "-w", "300", "127.0.0.1"]
      : ["-c", "1", "-W", "1", "127.0.0.1"]);
    pingChecked = r.ok;
  }
  return pingChecked;
}

/** One ICMP echo via the system ping command. Returns RTT in ms or null. */
export async function ping(ip, timeoutMs) {
  const args = process.platform === "win32" ? ["-n", "1", "-w", String(timeoutMs), ip]
    : process.platform === "darwin" ? ["-c", "1", "-W", String(timeoutMs), "-n", ip]
      : ["-c", "1", "-W", String(Math.max(1, Math.ceil(timeoutMs / 1000))), "-n", ip];
  const t0 = process.hrtime.bigint();
  const r = await run("ping", args, timeoutMs + 1500);
  if (!r.ok) return null;
  // Windows prints "TTL=" only for real replies ("Destination host unreachable" exits 0 too).
  if (process.platform === "win32" && !/TTL=/i.test(r.stdout)) return null;
  const m = /time[=<]\s*([\d.]+)\s*ms/i.exec(r.stdout);
  return m ? Math.round(Number(m[1])) : Math.round(Number(process.hrtime.bigint() - t0) / 1e6);
}

/** Read the neighbor table. Returns { macs: Map(ip -> mac), status }. */
export async function neighborTable() {
  const macs = new Map();
  const status = [];
  const add = (ip, mac) => {
    const m = /^([0-9a-f]{1,2})([:-][0-9a-f]{1,2}){5}$/i.exec(mac ?? "");
    if (!m || parseIpv4(ip) === null) return;
    const v = mac.toLowerCase().split(/[:-]/).map((x) => x.padStart(2, "0")).join(":");
    if (v !== "00:00:00:00:00:00" && v !== "ff:ff:ff:ff:ff:ff") macs.set(ip, v);
  };
  if (process.platform === "linux" || process.platform === "android") {
    try {
      const t = await readFile("/proc/net/arp", "utf8");
      let n = 0;
      for (const line of t.split("\n").slice(1)) {
        const f = line.trim().split(/\s+/);
        if (f.length >= 4 && f[2] !== "0x0") { add(f[0], f[3]); n++; }
      }
      status.push(`/proc/net/arp read, ${n} entries`);
    } catch (e) {
      status.push(`/proc/net/arp not readable (${e.code ?? e.message})`);
    }
    if (macs.size === 0) {
      const r = await run("ip", ["-4", "neigh", "show"]);
      if (r.ok) {
        for (const line of r.stdout.split("\n")) {
          const m = /^(\S+) .*lladdr (\S+)/.exec(line);
          if (m) add(m[1], m[2]);
        }
        status.push(`ip neigh read`);
      } else {
        status.push(`ip neigh failed (${(r.stderr || r.err?.message || "").trim().slice(0, 80)})`);
      }
    }
  } else {
    const r = await run("arp", ["-a"]);
    if (r.ok) {
      for (const line of r.stdout.split("\n")) {
        const m = /\(?(\d+\.\d+\.\d+\.\d+)\)?\s+(?:at\s+)?([0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5})/i.exec(line);
        if (m) add(m[1], m[2]);
      }
      status.push(`arp -a read, ${macs.size} entries`);
    } else {
      status.push(`arp -a failed`);
    }
  }
  return { macs, status: status.join("; ") };
}

/**
 * Optional vendor lookup from a file the user downloads themselves from the
 * IEEE Registration Authority (oui.csv). Nothing is bundled.
 */
export async function loadOui(path) {
  const text = await readFile(path, "utf8");
  const map = new Map();
  for (const line of text.split(/\r?\n/).slice(1)) {
    const cells = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
      } else if (c === '"') q = true;
      else if (c === ",") { cells.push(cur); cur = ""; } else cur += c;
    }
    cells.push(cur);
    if (cells.length >= 3 && /^[0-9A-F]{6}$/i.test(cells[1])) map.set(cells[1].toUpperCase(), cells[2].trim());
  }
  return map;
}
