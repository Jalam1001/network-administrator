// Network Diagnostics through the real WASM core (diag.* operations) and the
// Node agent's host: which tests a host can run, plans that stay on the local
// network, answers read into results, and the reports. Live probes go only to
// loopback addresses.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { core as loadCore } from "./helpers.mjs";
import { NodeHost } from "../../backend/lib/host.mjs";

let core;
before(async () => { core = await loadCore(); });

const LAN = { id: "wlan0", label: "Wi-Fi", ipv4: "192.168.1.10", subnet: "192.168.1.0/24", gateway: "192.168.1.1", dns: ["192.168.1.1", "8.8.8.8"] };
const LOOP = { id: "lo", label: "Loopback", ipv4: "127.0.0.1", subnet: "127.0.0.0/8", gateway: "127.0.0.1", dns: [] };
const tests = (host, network = LAN) => Object.fromEntries(core.call("diag.tests", { host, network }).tests.map((t) => [t.id, t]));

/** Run a plan's actions one at a time through a host, as the screen does. */
async function runPlan(host, plan) {
  const out = [];
  for (const a of plan.actions) out.push(await new Promise((ok) => host.run([a], ok)));
  return out;
}

test("the core reports Diagnostics as built in", () => {
  assert.equal(core.info.diagnostics, true);
});

test("which tests each host can run", () => {
  const b = tests({ kind: "browser" });
  assert.ok(Object.values(b).every((t) => !t.available), "a plain browser sends no probes");
  const a = tests({ kind: "android" });
  assert.ok(a.quick.available && a.ping.available && a.port.available && a.dns.available);
  assert.equal(a.trace.available, false);
  assert.match(a.trace.why, /computer/);
  assert.equal(a.speed.available, false);
  const n = tests({ kind: "agent", server: "node" });
  assert.equal(n.trace.available, true, "the agent on a computer runs traceroute");
  assert.equal(n.speed.available, false, "speed to the same computer measures nothing");
  const lan = tests({ kind: "agent", server: "android", lan: true });
  assert.equal(lan.speed.available, true, "a page paired with a phone server can time a download");
  assert.equal(lan.trace.available, false);
});

test("plans stay on the local network", () => {
  const host = { kind: "android" };
  const p = (test, options) => core.call("diag.plan", { test, network: LAN, host, options, firstId: 1000000 });
  assert.equal(p("ping", { target: "8.8.8.8" }).ok, false);
  assert.match(p("ping", { target: "8.8.8.8" }).message, /strictly local/);
  assert.equal(p("ping", { target: "printer" }).ok, false);
  const ping = p("ping", { target: "192.168.1.20", count: 5 });
  assert.equal(ping.ok, true);
  assert.equal(ping.actions.length, 5);
  assert.ok(ping.actions.every((a) => a.kind === "reach" && a.ip === "192.168.1.20" && a.id >= 1000000));
  assert.equal(ping.nextId, 1000005);
  const port = p("port", { target: "192.168.1.20", ports: "22, 80 443,80" });
  assert.deepEqual(port.actions.map((a) => a.steps[0].tcp), [22, 80, 443]);
  const many = Array.from({ length: 21 }, (_, i) => i + 1).join(",");
  assert.match(p("port", { target: "192.168.1.20", ports: many }).message, /At most 20/);
  assert.equal(p("port", { target: "192.168.1.20", ports: "http" }).ok, false);
  // DNS lookup: the local server first; a DNS server this device is set to use may be on the internet; no other public one.
  const dns = p("dns", { name: "printer.lan" });
  assert.equal(dns.actions[0].sends[0].ip, "192.168.1.1");
  assert.equal(dns.actions[0].sends[0].port, 53);
  assert.equal(p("dns", { name: "printer.lan", server: "8.8.8.8" }).ok, true, "this device uses 8.8.8.8");
  assert.equal(p("dns", { name: "printer.lan", server: "1.1.1.1" }).ok, false, "this device does not use 1.1.1.1");
  // Quick check: internet checks off = gateway and local DNS only; on (default) = also the device's own public DNS server.
  const local = p("quick", { internet: false });
  assert.ok(local.actions.every((a) => (a.ip ?? a.sends[0].ip) === "192.168.1.1"), "quick check, internet off: gateway and local DNS only");
  const quick = p("quick", {});
  assert.equal(quick.internet, true);
  assert.deepEqual(quick.actions.filter((a) => a.kind === "udp").map((a) => a.dnsServer), ["192.168.1.1", "8.8.8.8"]);
  assert.ok(quick.actions.every((a) => a.kind !== "reach" || a.ip === "192.168.1.1"), "no internet connection is planned before a DNS answer");
});

const hasPing = (() => { try { execFileSync("ping", ["-c", "1", "-W", "1", "127.0.0.1"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("ping and port check on loopback through the agent's host", async (t) => {
  const host = new NodeHost();
  await host.hostInfo();
  const h = { kind: "agent", server: "node", platform: "test" };
  const srv = net.createServer((s) => s.end());
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const open = srv.address().port;
  try {
    const ping = core.call("diag.plan", { test: "ping", network: LOOP, host: h, options: { target: "127.0.0.1", count: 3 }, firstId: 1000000 });
    const pr = await runPlan(host, ping);
    const r = core.call("diag.result", { plan: ping, results: pr, network: LOOP, host: h, startedAt: 1, finishedAt: 2 });
    assert.equal(r.samples.length, 3);
    if (hasPing) {
      assert.equal(r.verdict, "pass", JSON.stringify(r));
      assert.equal(r.stats.received, 3);
      assert.ok(r.lines.some((l) => l.label === "Answered" && l.value.startsWith("3 of 3")));
    } else {
      t.diagnostic("no ping command on this machine: the ping part only checks that nothing was made up");
      assert.equal(r.verdict, "fail");
    }

    const port = core.call("diag.plan", { test: "port", network: LOOP, host: h, options: { target: "127.0.0.1", ports: `${open}, 1` }, firstId: 2000000 });
    const res = core.call("diag.result", { plan: port, results: await runPlan(host, port), network: LOOP, host: h, startedAt: 1, finishedAt: 2 });
    const line = (p) => res.lines.find((l) => l.label === `Port ${p}`);
    assert.match(line(open).value, /^Open/, JSON.stringify(res.lines));
    assert.match(line(1).value, /^Closed|^No answer/);
  } finally {
    srv.close();
  }
});

test("traceroute through the agent: runs, or says the tool is missing", async () => {
  const host = new NodeHost();
  await host.hostInfo();
  const h = { kind: "agent", server: "node" };
  const plan = core.call("diag.plan", { test: "trace", network: LOOP, host: h, options: { target: "127.0.0.1" }, firstId: 3000000 });
  assert.equal(plan.actions[0].kind, "trace");
  const [raw] = await runPlan(host, plan);
  const r = core.call("diag.result", { plan, results: [raw], network: LOOP, host: h, startedAt: 1, finishedAt: 2 });
  if (raw.ok) assert.equal(r.verdict, "pass", JSON.stringify(r));
  else assert.match(raw.error, /not installed|traceroute|tracert/i);
  // A public target is refused by the host before anything runs.
  const bad = await new Promise((ok) => host.run([{ id: 9, kind: "trace", ip: "8.8.8.8", maxHops: 5, timeoutMs: 500 }], ok));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /refused/);
});

test("the internet connection is planned only after a DNS answer, to port 443, once; the hosts allow nothing more", async () => {
  const host = new NodeHost();
  await host.hostInfo();
  const plan = core.call("diag.plan", { test: "quick", network: LAN, host: { kind: "agent", server: "node" }, options: {}, firstId: 1000000 });
  assert.equal(core.call("diag.next", { plan, results: [] }).actions.length, 0, "no DNS answer: no connection");
  // The agent's rules: a public address only with purpose "internet", one TCP step to port 443.
  const ask = (a) => new Promise((ok) => host.run([{ id: 7, kind: "reach", ip: "93.184.215.14", steps: [{ tcp: 443, timeoutMs: 100 }], ...a }], ok));
  assert.match((await ask({})).error ?? "", /refused/, "public address without the purpose");
  assert.match((await ask({ purpose: "internet", steps: [{ tcp: 80, timeoutMs: 100 }] })).error ?? "", /refused/, "only port 443");
  assert.match((await ask({ purpose: "internet", ip: "192.168.1.1" })).error ?? "", /refused/, "not for a local address");
  assert.match((await ask({ purpose: "internet", steps: [{ icmp: true, timeoutMs: 100 }] })).error ?? "", /refused/, "no ICMP");
});

test("a stopped test says so; reports in three formats; import", () => {
  const h = { kind: "android" };
  const plan = core.call("diag.plan", { test: "ping", network: LAN, host: h, options: { target: "192.168.1.20", count: 4 }, firstId: 1000000 });
  const results = [{ id: 1000000, ok: true, rttMs: 3, step: 0 }];
  const r = core.call("diag.result", { plan, results, network: LAN, host: h, cancelled: true, startedAt: 1767052800000, finishedAt: 1767052801000 });
  assert.equal(r.verdict, "stopped");
  assert.match(r.summary, /^Stopped/);
  const sp = core.call("diag.result", { plan: { test: "speed", target: "https://192.168.1.10:47124", actions: [] }, results: [], network: LAN, host: { kind: "agent", lan: true }, speed: { bytes: 10e6, ms: 1000 }, startedAt: 1, finishedAt: 2 });
  assert.ok(sp.lines.some((l) => l.value === "80.0 Mbit/s"), JSON.stringify(sp.lines));
  const runs = [r, sp];
  const json = core.call("diag.report", { runs, format: "json", tzOffsetMin: 0, generated: "now", appVersion: "0.7.0" }).text;
  assert.equal(JSON.parse(json).format, "network-administrator-diagnostics");
  const back = core.call("diag.import", { text: json });
  assert.equal(back.ok, true);
  assert.equal(back.runs.length, 2);
  assert.equal(core.call("diag.import", { text: "{}" }).ok, false);
  const csv = core.call("diag.report", { runs, format: "csv", tzOffsetMin: 0 }).text;
  assert.ok(csv.startsWith("\ufeff") || csv.split("\n").length >= 3);
  const html = core.call("diag.report", { runs, format: "html", tzOffsetMin: 0, generated: "now" }).text;
  assert.match(html, /Only the Quick check.s internet checks/);
});
