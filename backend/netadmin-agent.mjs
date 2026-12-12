#!/usr/bin/env node
// Network Administrator local agent (optional). Gives the web dashboard the
// network access a browser cannot have, by running discovery on this
// computer and serving the results on 127.0.0.1 only. Also usable on its own
// from the terminal. Node 18 or newer, no dependencies, no root.
//
//   node backend/netadmin-agent.mjs serve [--port 47123] [--allow-origin URL] [--oui oui.csv]
//   node backend/netadmin-agent.mjs info
//   node backend/netadmin-agent.mjs scan [RANGE] [--json] [--oui oui.csv]
//
// Scan only networks you administer or have permission to scan.
import http from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Engine } from "./lib/engine.mjs";
import { networkInfo, loadOui } from "./lib/platform.mjs";

const VERSION = readFileSync(fileURLToPath(new URL("../VERSION", import.meta.url)), "utf8").trim();
export const DEFAULT_PORT = 47123;
export const DEFAULT_ORIGINS = ["https://jalam1001.github.io"];
const BRIDGE_VERSION = 1;

function args(argv) {
  const out = { _: [], allowOrigin: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--port") out.port = Number(argv[++i]);
    else if (a === "--allow-origin") out.allowOrigin.push(argv[++i]);
    else if (a === "--oui") out.oui = argv[++i];
    else if (a === "-h" || a === "--help") out.help = true;
    else out._.push(a);
  }
  return out;
}

/** Origins the browser may call from: Pages, plus any local dev server on this machine. */
export function originAllowed(origin, extra = []) {
  if (!origin) return true; // not a browser (curl, scripts): the user is on this machine
  if ([...DEFAULT_ORIGINS, ...extra].includes(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

export function createServer(engine, { allowOrigin = [] } = {}) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const send = (code, body) => {
      const h = { "content-type": "application/json", "cache-control": "no-store" };
      if (origin && originAllowed(origin, allowOrigin)) {
        h["access-control-allow-origin"] = origin;
        h.vary = "Origin";
      }
      res.writeHead(code, h);
      res.end(JSON.stringify(body));
    };
    if (!originAllowed(origin, allowOrigin)) return send(403, { ok: false, error: "origin_not_allowed" });
    if (req.method === "OPTIONS") {
      const h = {
        "access-control-allow-origin": origin, vary: "Origin",
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "content-type",
        "access-control-max-age": "600",
      };
      // Chrome's Private Network Access preflight.
      if (req.headers["access-control-request-private-network"]) h["access-control-allow-private-network"] = "true";
      res.writeHead(204, h);
      return res.end();
    }
    const url = new URL(req.url, "http://127.0.0.1");
    let body = {};
    if (req.method === "POST") {
      // JSON only, so a cross-site page cannot send a "simple" request without a preflight.
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return send(415, { ok: false, error: "json_required" });
      }
      let raw = "";
      for await (const c of req) {
        raw += c;
        if (raw.length > 65536) return send(413, { ok: false, error: "too_large" });
      }
      try { body = raw ? JSON.parse(raw) : {}; } catch { return send(400, { ok: false, error: "bad_json" }); }
    }
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case "GET /api/health":
        return send(200, { ok: true, agent: "netadmin-agent", version: VERSION, bridgeVersion: BRIDGE_VERSION });
      case "GET /api/network":
        return send(200, await networkInfo());
      case "GET /api/state":
        return send(200, engine.state());
      case "POST /api/scan":
        return send(200, engine.start(body.range));
      case "POST /api/stop":
        engine.stop();
        return send(200, { ok: true });
      case "POST /api/refresh":
        return send(200, engine.refresh(Array.isArray(body.ips) ? body.ips : []));
      default:
        return send(404, { ok: false, error: "not_found" });
    }
  });
}

const unknown = (v) => (v === null || v === undefined || v === "" ? "Unknown" : String(v));

function printNetwork(n) {
  console.log(`Interface      ${unknown(n.interface)}`);
  console.log(`IPv4 address   ${unknown(n.ipv4)}`);
  console.log(`Subnet         ${unknown(n.subnet)}`);
  console.log(`Gateway        ${unknown(n.gateway)}`);
  console.log(`MAC            ${unknown(n.selfMac)}`);
  console.log(`Default range  ${unknown(n.suggestedRange)}`);
  console.log(`Source         ${unknown(n.source)}`);
  for (const note of n.notes) console.log(`Note           ${note}`);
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
    console.log("usage: netadmin-agent.mjs serve [--port N] [--allow-origin URL] [--oui oui.csv]\n"
      + "       netadmin-agent.mjs info\n"
      + "       netadmin-agent.mjs scan [RANGE] [--json] [--oui oui.csv]\n"
      + "Scan only networks you administer or have permission to scan.");
    process.exit(a.help ? 0 : 2);
  }
  const oui = a.oui ? await loadOui(a.oui) : null;
  if (oui) console.error(`Loaded ${oui.size} OUI prefixes from ${a.oui}`);
  const engine = new Engine({ oui });

  if (cmd === "info") {
    printNetwork(await networkInfo());
    return;
  }
  if (cmd === "scan") {
    const range = a._[1] ?? (await networkInfo()).suggestedRange;
    if (!range) { console.error("No local IPv4 network found; give a RANGE."); process.exit(1); }
    const r = engine.start(range);
    if (!r.ok) { console.error(`Range rejected: ${r.error}`); process.exit(1); }
    process.on("SIGINT", () => engine.stop());
    const tick = setInterval(() => {
      const s = engine.state();
      if (!a.json) process.stderr.write(`\r${s.phase} ${s.probed}/${s.total}, ${s.found} found   `);
    }, 500);
    await engine.done;
    clearInterval(tick);
    if (!a.json) process.stderr.write("\n");
    const s = engine.state();
    if (a.json) console.log(JSON.stringify(s, null, 2));
    else printScan(s);
    return;
  }
  const port = a.port || DEFAULT_PORT;
  const server = createServer(engine, { allowOrigin: a.allowOrigin });
  server.listen(port, "127.0.0.1", () => {
    console.log(`netadmin-agent ${VERSION} listening on http://127.0.0.1:${port} (this computer only)`);
    console.log(`Allowed browser origins: ${[...DEFAULT_ORIGINS, ...a.allowOrigin].join(", ")}, http://localhost:*`);
    console.log("Open the dashboard, go to Network Discovery and choose Connect to local agent.");
    console.log("Scan only networks you administer or have permission to scan. Ctrl-C to quit.");
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
