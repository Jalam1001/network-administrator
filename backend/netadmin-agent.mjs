#!/usr/bin/env node
// Network Administrator local agent (optional). A browser cannot open TCP or
// UDP sockets, so the web app asks this agent to run the probes that the
// shared WASM core plans. The agent decides nothing itself: it executes the
// core's actions after checking them against the same limits as the Android
// app, and listens on 127.0.0.1 only. Node 18 or newer, no dependencies.
//
//   node backend/netadmin-agent.mjs serve [--port 47123] [--allow-origin URL]
//   node backend/netadmin-agent.mjs info
//   node backend/netadmin-agent.mjs scan [RANGE] [--json]
//
// "scan" runs the same WASM core and scan driver as the app, in the terminal.
// Scan only networks you administer or have permission to scan.
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname, join } from "node:path";
import { NodeHost, hostInfo } from "./lib/host.mjs";
import { Remote } from "./lib/remote.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const firstExisting = (...paths) => paths.find((p) => existsSync(p));
const VERSION_FILE = firstExisting(join(here, "../VERSION"), join(here, "VERSION"));
const VERSION = VERSION_FILE ? readFileSync(VERSION_FILE, "utf8").trim() : "unknown";
export const DEFAULT_PORT = 47123;
export const DEFAULT_ORIGINS = ["https://jalam1001.github.io"];
export const BRIDGE_VERSION = 2;

/** The shared modules and core: from the repository, or bundled beside the agent in the release zip. */
async function loadShared() {
  const lib = firstExisting(join(here, "../web/js/lib"), join(here, "web/js/lib"));
  const wasm = firstExisting(join(here, "../dist/wasm/netadmin_core.wasm"), join(here, "../web/wasm/netadmin_core.wasm"),
    join(here, "web/wasm/netadmin_core.wasm"), join(here, "../build/netadmin_core.wasm"));
  if (!lib || !wasm) throw new Error("WASM core not found. Build it with: sh scripts/build-wasm.sh");
  const { loadCore } = await import(new URL(`file://${join(lib, "core.js")}`));
  const { ScanDriver } = await import(new URL(`file://${join(lib, "scan.js")}`));
  return { core: await loadCore(new Uint8Array(readFileSync(wasm))), ScanDriver, wasm };
}

function args(argv) {
  const out = { _: [], allowOrigin: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--port") out.port = Number(argv[++i]);
    else if (a === "--allow-origin") out.allowOrigin.push(argv[++i]);
    else if (a === "-h" || a === "--help") out.help = true;
    else out._.push(a);
  }
  return out;
}

/** Browsers may call from Pages, or from a local web server on this machine. */
export function originAllowed(origin, extra = []) {
  if (!origin) return true; // not a browser (curl, scripts): the user is on this machine
  if ([...DEFAULT_ORIGINS, ...extra].includes(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export function hostAllowed(h) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(h ?? ""));
}

export function createServer(host, { allowOrigin = [], remote = new Remote() } = {}) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const cors = {};
    if (origin && originAllowed(origin, allowOrigin)) {
      cors["access-control-allow-origin"] = origin;
      cors.vary = "Origin";
    }
    const send = (code, body) => {
      res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", ...cors });
      res.end(JSON.stringify(body));
    };
    if (!originAllowed(origin, allowOrigin)) return send(403, { ok: false, error: "origin_not_allowed" });
    // DNS rebinding guard: only answer requests addressed to this computer by its loopback name.
    if (!hostAllowed(req.headers.host)) return send(421, { ok: false, error: "host_not_allowed" });
    if (req.method === "OPTIONS") {
      const h = { ...cors, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", "access-control-max-age": "600" };
      // Chrome's Private Network Access preflight.
      if (req.headers["access-control-request-private-network"]) h["access-control-allow-private-network"] = "true";
      res.writeHead(204, h);
      return res.end();
    }
    const url = new URL(req.url, "http://127.0.0.1");
    let body = {};
    if (req.method === "POST") {
      // JSON only, so a cross-site page cannot send a "simple" request without a preflight.
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, { ok: false, error: "json_required" });
      // Remote Administration uploads files (16 MB at most, base64); everything else is small.
      const limit = url.pathname === "/api/remote" ? 23_000_000 : 1_000_000;
      let raw = "";
      for await (const c of req) {
        raw += c;
        if (raw.length > limit) return send(413, { ok: false, error: "too_large" });
      }
      try { body = raw ? JSON.parse(raw) : {}; } catch { return send(400, { ok: false, error: "bad_json" }); }
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/speed/")) {
      // Diagnostics, Local speed: N bytes of zeros, at most 100 MB.
      const n = Number(url.pathname.slice("/api/speed/".length));
      if (!(Number.isInteger(n) && n >= 1 && n <= 100_000_000)) return send(400, { ok: false, error: "bad_size" });
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(n), "cache-control": "no-store", ...cors });
      const chunk = Buffer.alloc(65536);
      let left = n;
      const pump = () => {
        while (left > 0) {
          const k = Math.min(left, chunk.length);
          left -= k;
          if (!res.write(k === chunk.length ? chunk : chunk.subarray(0, k))) return res.once("drain", pump);
        }
        res.end();
      };
      return pump();
    }
    switch (`${req.method} ${url.pathname}`) {
      case "GET /api/health":
        return send(200, { ok: true, agent: "netadmin-agent", server: "node", version: VERSION, bridgeVersion: BRIDGE_VERSION, remote: true });
      case "GET /api/host":
        return send(200, await host.hostInfo());
      case "POST /api/run": {
        // One answer per line, written as each action finishes.
        const actions = Array.isArray(body.actions) ? body.actions.slice(0, 2048) : [];
        if (!host.info) await host.hostInfo();
        res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", ...cors });
        let left = actions.length;
        if (left === 0) return res.end();
        host.run(actions, (r) => {
          res.write(JSON.stringify(r) + "\n");
          if (--left === 0) res.end();
        });
        return;
      }
      case "POST /api/remote":
        // Remote Administration (v0.8.0): SSH with this computer's own ssh and sftp programs. No passwords are kept.
        return send(200, await remote.call(body));
      case "POST /api/cancel":
        host.cancel(Array.isArray(body.ids) ? body.ids : []);
        return send(200, { ok: true });
      default:
        return send(404, { ok: false, error: "not_found" });
    }
  });
}

const unknown = (v) => (v === null || v === undefined || v === "" ? "Unknown" : String(v));

function printNetworks(d) {
  for (const n of d.networks) {
    console.log(`${n.label}${n.isDefault ? "  (default)" : ""}`);
    console.log(`  IPv4 address   ${unknown(n.ipv4)}`);
    console.log(`  Gateway        ${unknown(n.gateway)}`);
    console.log(`  DNS            ${n.dns.length ? n.dns.join(", ") : "Unknown"}`);
    console.log(`  MAC            ${unknown(n.selfMac)}`);
    console.log(`  Default range  ${unknown(n.suggestedRange)}`);
    for (const note of n.notes) console.log(`  Note           ${note}`);
  }
  for (const note of d.notes) console.log(`Note: ${note}`);
}

function printScan(s) {
  console.log(`\n${s.found} devices in ${s.range}, ${s.probed}/${s.total} addresses probed, `
    + `${(s.elapsedMs / 1000).toFixed(1)} s, ${s.phase}\n`);
  for (const d of s.devices) {
    const role = [d.isSelf && "this device", d.isGateway && "gateway"].filter(Boolean).join(", ");
    console.log(`${d.ip}${role ? `  (${role})` : ""}`);
    console.log(`  Hostname      ${d.hostname ? `${d.hostname} (${d.hostnameSource})` : "Unknown"}`);
    console.log(`  MAC           ${d.mac ? `${d.mac} (${d.macSource})` : "Unknown"}`);
    console.log(`  Manufacturer  ${unknown(d.manufacturer)}`);
    console.log(`  Response      ${d.rttMs === null ? "Unknown" : `${d.rttMs} ms`}`);
    console.log(`  Status        ${d.reachability}: ${d.method}`);
    if (d.services.length) console.log(`  mDNS services ${d.services.join(", ")}`);
  }
  console.log("\nMethods:");
  for (const m of s.methods) console.log(`  ${m}`);
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0] ?? "serve";
  if (a.help || !["serve", "info", "scan"].includes(cmd)) {
    console.log("usage: netadmin-agent.mjs serve [--port N] [--allow-origin URL]\n"
      + "       netadmin-agent.mjs info\n"
      + "       netadmin-agent.mjs scan [RANGE] [--json]\n"
      + "Scan only networks you administer or have permission to scan.");
    process.exit(a.help ? 0 : 2);
  }
  const host = new NodeHost();
  if (cmd === "info" || cmd === "scan") {
    const { core, ScanDriver } = await loadShared();
    const info = await host.hostInfo();
    const d = core.call("net.describe", { host: info });
    if (cmd === "info") return printNetworks(d);
    const network = d.networks.find((n) => !a._[1] || n.suggestedRange === a._[1]) ?? d.networks[0] ?? {};
    const range = a._[1] ?? network.suggestedRange;
    if (!range) { console.error("No local IPv4 network found; give a RANGE."); process.exit(1); }
    let last = null;
    const driver = new ScanDriver(core, host, (s) => {
      last = s;
      if (!a.json && s.running) process.stderr.write(`\r${s.phase} ${s.probed}/${s.total}, ${s.found} found   `);
    }, { interval: 500 });
    const r = driver.start({ range, network, host: info });
    if (!r.ok) { console.error(`Range rejected: ${r.message}`); process.exit(1); }
    process.on("SIGINT", () => driver.stop());
    const s = await driver.done;
    if (!a.json) process.stderr.write("\n");
    if (a.json) console.log(JSON.stringify(s ?? last, null, 2));
    else printScan(s ?? last);
    return;
  }
  const port = a.port || DEFAULT_PORT;
  const server = createServer(host, { allowOrigin: a.allowOrigin });
  server.listen(port, "127.0.0.1", () => {
    console.log(`netadmin-agent ${VERSION} listening on http://127.0.0.1:${port} (this computer only)`);
    console.log(`Allowed browser origins: ${[...DEFAULT_ORIGINS, ...a.allowOrigin].join(", ")}, http://localhost:*`);
    console.log("Open the web app, then choose Local agent, Connect from the menu.");
    console.log("Scan only networks you administer or have permission to scan. Ctrl-C to quit.");
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
}
