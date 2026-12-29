// A stand-in for the Android app's server for other devices, for the desktop
// browser tests: the same contract as AgentServer with lan (https, pairing
// with a 6-digit code, a token on every request but health and pair, the web
// app's own files), passing the network calls on to a Node agent.
// The real phone server is tested by LanServerTest (JVM) and on emulators.
// Usage: node lan-mock.mjs CERT KEY DIST PORT AGENT_URL CODE [BIND_ADDRESS]
import https from "node:https";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { randomBytes } from "node:crypto";

const [cert, key, dist, port, agent, firstCode, bind = "127.0.0.1"] = process.argv.slice(2);
let code = firstCode;
const tokens = new Set();
let healthDelay = 0; // test control: how slow health answers, as a busy phone might be
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const allowed = (o, host) => !o || o === "https://jalam1001.github.io" || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) || o === `https://${host}`;

https.createServer({ cert: readFileSync(cert), key: readFileSync(key) }, async (req, res) => {
  const url = new URL(req.url, "https://x");
  const origin = req.headers.origin;
  const cors = allowed(origin, req.headers.host) && origin ? { "access-control-allow-origin": origin, vary: "Origin" } : {};
  const json = (status, o) => { res.writeHead(status, { ...cors, "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
    const p = url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname;
    const file = normalize(join(dist, decodeURIComponent(p)));
    if (!file.startsWith(normalize(dist))) return json(404, { ok: false });
    try { const b = await readFile(file); res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }); return res.end(b); }
    catch { return json(404, { ok: false, error: "not_found" }); }
  }
  if (!allowed(origin, req.headers.host)) return json(403, { ok: false, error: "origin_not_allowed" });
  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type, authorization", "access-control-allow-private-network": "true" });
    return res.end();
  }
  let body = "";
  for await (const c of req) body += c;
  const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  const paired = tokens.has(token);
  if (url.pathname === "/api/test-slow-health") { healthDelay = Number(url.searchParams.get("ms") ?? 0); return json(200, { ok: true, healthDelay }); }
  if (url.pathname === "/api/health") {
    if (healthDelay) await new Promise((r) => setTimeout(r, healthDelay));
    const h = await (await fetch(agent + "/api/health")).json();
    return json(200, { ...h, server: "android", lan: true, paired });
  }
  if (url.pathname === "/api/pair") {
    const given = String(JSON.parse(body || "{}").code ?? "");
    if (given !== code) return json(403, { ok: false, error: "wrong_code" });
    const t = randomBytes(32).toString("hex");
    tokens.add(t);
    return json(200, { ok: true, token: t });
  }
  if (!paired) return json(401, { ok: false, error: "not_paired" });
  const r = await fetch(agent + url.pathname, { method: req.method, headers: { "content-type": "application/json" }, body: req.method === "POST" ? body : undefined });
  res.writeHead(r.status, { ...cors, "content-type": r.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
  for await (const c of r.body) res.write(c);
  res.end();
}).listen(Number(port), bind, () => console.log(`phone server stand-in on https://${bind}:${port}`));
