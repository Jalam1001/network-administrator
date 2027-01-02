// Service Monitoring (v0.9.0) through the real WASM core (svc.* operations)
// and the Node agent's host: a service is checked and planned, each kind of
// check runs against a test server on loopback, the answers are judged, and
// status, uptime, outages, the list and the reports come out right. Live
// checks go only to loopback addresses.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import dgram from "node:dgram";
import { core as loadCore, dnsResponse } from "./helpers.mjs";
import { NodeHost, checkAction } from "../../backend/lib/host.mjs";

let core;
const host = new NodeHost();
const servers = [];
before(async () => { core = await loadCore(); await host.hostInfo(); });
after(() => { for (const s of servers) s.close(); });

const listen = (onConn) => new Promise((ok) => { const s = net.createServer(onConn); servers.push(s); s.listen(0, "127.0.0.1", () => ok(s.address().port)); });
const run = (a) => new Promise((ok) => host.run([{ ...a, id: Math.floor(Math.random() * 1e6) }], ok));
const svc = (over) => core.call("svc.validate", { service: { name: "Test", kind: "tcp", address: "127.0.0.1", port: 1, intervalMin: 5, timeoutS: 2, downAfter: 2, notify: "both", ...over } });
async function check(over) {
  const v = svc(over);
  assert.ok(v.ok, JSON.stringify(v.errors));
  const plan = core.call("svc.plan", { service: v.service });
  const t0 = performance.now();
  const r = await run(plan.action);
  const c = core.call("svc.judge", { expect: plan.expect, result: r, ms: performance.now() - t0 });
  return { c, text: core.call("svc.detail", { service: v.service, check: c }).text, service: v.service, plan };
}

test("the core knows svc.* and the agent's rules keep checks local", () => {
  assert.equal(core.call("svc.limits").maxServices, 25);
  const bad = core.call("svc.validate", { service: { name: "x", kind: "http", address: "8.8.8.8", port: 80 } });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.address, /public address/);
  assert.equal(checkAction({ kind: "svc", ip: "8.8.8.8", port: 80, timeoutMs: 1000 }, {}), "target is not a private, link-local or loopback address");
  assert.equal(checkAction({ kind: "svc", ip: "192.168.1.5", port: 80, timeoutMs: 60000 }, {}), "bad timeout");
  assert.equal(checkAction({ kind: "svc", ip: "192.168.1.5", port: 80, timeoutMs: 1000, readBytes: 5000 }, {}), "bad read size");
  assert.equal(checkAction({ kind: "svc", ip: "192.168.1.5", port: 80, timeoutMs: 1000, send: Buffer.alloc(600).toString("base64") }, {}), "bad payload");
  assert.equal(checkAction({ kind: "svc", ip: "192.168.1.5", port: 80, timeoutMs: 1000, readBytes: 512 }, {}), null);
});

test("web check: status line read, a login page counts as up, a server error as down", async () => {
  let reply = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";
  let asked = "";
  const port = await listen((s) => s.once("data", (d) => { asked = d.toString(); s.end(reply); }));
  let r = await check({ kind: "http", port, path: "/status" });
  assert.equal(r.c.ok, true, JSON.stringify(r.c));
  assert.equal(r.c.n, 200);
  assert.equal(r.text, "200 OK");
  assert.match(asked, /^GET \/status HTTP\/1\.1\r\nHost: 127\.0\.0\.1:\d+\r\n/);
  assert.ok(r.c.ms >= 0 && r.c.ms < 2000);
  reply = "HTTP/1.1 401 Unauthorized\r\n\r\n";
  r = await check({ kind: "http", port });
  assert.equal(r.c.ok, true);
  reply = "HTTP/1.1 503 Service Unavailable\r\n\r\n";
  r = await check({ kind: "http", port });
  assert.deepEqual([r.c.ok, r.c.code, r.text], [false, "http-error", "Server error: 503 Service Unavailable"]);
});

test("SSH check reads the greeting and never sends anything", async () => {
  let got = 0;
  const port = await listen((s) => { s.on("data", (d) => { got += d.length; }); s.write("SSH-2.0-OpenSSH_9.6 test\r\n"); setTimeout(() => s.end(), 300); });
  const r = await check({ kind: "ssh", port });
  assert.equal(r.c.ok, true, JSON.stringify(r.c));
  assert.equal(r.text, "SSH-2.0-OpenSSH_9.6 test");
  assert.equal(got, 0);
  const web = await listen((s) => s.once("data", () => s.end("HTTP/1.1 200 OK\r\n\r\n")));
  const w = await check({ kind: "ssh", port: web, timeoutS: 2 });
  assert.equal(w.c.ok, false, "a web server sends no greeting: no answer in time");
  assert.equal(w.c.code, "timeout");
});

test("TCP check: open, refused", async () => {
  const port = await listen((s) => s.end());
  let r = await check({ kind: "tcp", port });
  assert.deepEqual([r.c.ok, r.text], [true, "Port open"]);
  const free = await new Promise((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
  r = await check({ kind: "tcp", port: free });
  assert.deepEqual([r.c.ok, r.c.code, r.text], [false, "refused", "Connection refused"]);
});

test("DNS check asks the server for the name and reads the answer", async () => {
  // The rule listens on port 53 of the server: this test server answers from a loopback port, so the
  // planned action is pointed at it (the agent allows any port on loopback).
  const sock = dgram.createSocket("udp4");
  await new Promise((ok) => sock.bind(0, "127.0.0.1", ok));
  sock.on("message", (m, r) => {
    const id = m.readUInt16BE(0);
    const name = m.toString("latin1", 13, 13 + m[12]);
    sock.send(name === "nas" ? dnsResponse(id, [["nas.lan", 1, "192.168.1.31"]]) : Buffer.from([m[0], m[1], 0x81, 0x83, 0, 0, 0, 0, 0, 0, 0, 0]), r.port, r.address);
  });
  servers.push({ close: () => sock.close() });
  for (const [name, ok, code, text] of [["nas.lan", true, "answered", "nas.lan is 192.168.1.31"], ["nothere.lan", false, "no-name", "The server does not know nothere.lan"]]) {
    const v = svc({ kind: "dns", dnsName: name }).service;
    const plan = core.call("svc.plan", { service: v });
    plan.action.sends[0].port = sock.address().port;
    const r = await run(plan.action);
    const c = core.call("svc.judge", { expect: plan.expect, result: r, ms: 5 });
    assert.deepEqual([c.ok, c.code, core.call("svc.detail", { service: v, check: c }).text], [ok, code, text]);
  }
});

test("status, outages, list and reports from kept checks", () => {
  const now = Date.UTC(2027, 0, 2, 12, 0);
  const M = 60000;
  const s = { ...svc({ kind: "tcp", port: 22, name: "NAS SSH" }).service, id: "a" };
  let state = { services: [s, { ...s, id: "b", name: "Printer", paused: true }], checks: {}, last: {} };
  const changes = [];
  for (const [t, ok] of [[-25, true], [-20, false], [-15, true], [-10, false], [-5, false], [0, true]]) {
    const r = core.call("svc.record", { state, id: "a", check: { at: now + t * M, ok, ms: ok ? 9 : null, code: ok ? "answered" : "timeout" }, now: now + t * M });
    state = r.state;
    if (r.change) changes.push(`${r.change}${r.notify ? "!" : ""}`);
  }
  assert.deepEqual(changes, ["down!", "up!"], "one failure alone is not down; two in a row are");
  const st = core.call("svc.stats", { service: s, checks: state.checks.a, last: state.last.a, now });
  assert.equal(st.status, "up");
  assert.equal(st.outages.length, 1);
  assert.equal(st.outages[0].end - st.outages[0].start, 10 * M);
  assert.equal(st.up24, 50);
  const l = core.call("svc.list", { state, now, sort: "status" });
  assert.deepEqual(l.items.map((i) => i.stats.status), ["up", "paused"]);
  const html = core.call("svc.report", { state, now, format: "html", range: "24h", generated: "now" }).text;
  assert.match(html, /Service Monitoring report/);
  assert.match(html, /NAS SSH/);
  const csv = core.call("svc.report", { state, now, format: "csv", range: "24h" }).text;
  assert.equal(csv.trim().split("\n").length, 7);
  const json = JSON.parse(core.call("svc.report", { state, now, format: "json", range: "7d", ids: ["a"] }).text);
  assert.equal(json.services.length, 1);
  assert.equal(json.format, "network-administrator-services");
});
