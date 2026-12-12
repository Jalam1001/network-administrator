// Tests for the local agent: shared range vectors, wire formats, the engine
// against fake services on loopback addresses, and the HTTP API's origin
// rules. Usage: node backend/test/agent-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import net from "node:net";
import dgram from "node:dgram";
import { fileURLToPath } from "node:url";
import { parseRange, formatIpv4, suggestRange, parseIpv4 } from "../lib/range.mjs";
import { ptrQuery, parseDns, parseNodeStatus, nodeStatusRequest, messageId, reverseName, TYPE_A, TYPE_PTR } from "../lib/wire.mjs";
import { Engine } from "../lib/engine.mjs";
import { createServer, originAllowed } from "../netadmin-agent.mjs";

let passed = 0, failed = 0;
const results = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    results.push(`PASS  ${name}`);
  } catch (e) {
    failed++;
    results.push(`FAIL  ${name}\n      ${String(e.stack ?? e).split("\n").slice(0, 3).join("\n      ")}`);
  }
}

// ---------------------------------------------------------------- helpers

function encName(name) {
  const parts = [];
  for (const l of name.split(".")) { const b = Buffer.from(l); parts.push(Buffer.from([b.length]), b); }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function dnsResponse(id, records) {
  const head = Buffer.from([id >> 8, id & 255, 0x84, 0, 0, 0, 0, records.length, 0, 0, 0, 0]);
  const body = records.map(([name, type, data]) => {
    const rd = type === TYPE_A ? Buffer.from(data.split(".").map(Number)) : encName(data);
    const fixed = Buffer.alloc(10);
    fixed.writeUInt16BE(type, 0); fixed.writeUInt16BE(0x8001, 2); fixed.writeUInt32BE(120, 4);
    fixed.writeUInt16BE(rd.length, 8);
    return Buffer.concat([encName(name), fixed, rd]);
  });
  return Buffer.concat([head, ...body]);
}

function nbResponse(id, names, mac) {
  const q = nodeStatusRequest(id);
  const head = Buffer.from([id >> 8, id & 255, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
  const fixed = Buffer.from([0, 0x21, 0, 1, 0, 0, 0, 0, 0, 0]);
  const entries = names.map(([n, suffix, group]) => {
    const b = Buffer.alloc(18, 0x20);
    b.write(n, 0, "latin1"); b[15] = suffix; b[16] = group ? 0x84 : 0x04; b[17] = 0;
    return b;
  });
  const rd = Buffer.concat([Buffer.from([names.length]), ...entries, Buffer.from(mac), Buffer.alloc(40)]);
  fixed.writeUInt16BE(rd.length, 8);
  return Buffer.concat([head, q.subarray(12, 46), fixed, rd]);
}

const udpServer = (host, answer) => new Promise((res) => {
  const s = dgram.createSocket("udp4");
  s.on("message", (m, r) => { const a = answer(m); if (a) s.send(a, r.port, r.address); });
  s.bind(0, host, () => res(s));
});

// ------------------------------------------------------------------ tests

const vectorsPath = fileURLToPath(new URL("../../tests/range-vectors.txt", import.meta.url));

await test("shared range vectors", () => {
  let n = 0;
  for (const line of readFileSync(vectorsPath, "utf8").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const i = line.indexOf("|");
    const input = line.slice(0, i), want = line.slice(i + 1).trim();
    let got;
    try {
      const r = parseRange(input);
      got = `ok ${formatIpv4(r.first)} ${formatIpv4(r.last)} ${r.count}`;
    } catch (e) {
      got = `err ${e.code}`;
    }
    assert.equal(got, want, `input [${input}]`);
    n++;
  }
  assert.ok(n >= 30);
});

await test("range suggestion", () => {
  const a = parseIpv4("192.168.1.77");
  assert.equal(suggestRange(a, 24), "192.168.1.0/24");
  assert.equal(suggestRange(a, 16), "192.168.1.0/24");
  assert.equal(suggestRange(a, 27), "192.168.1.64/27");
  assert.equal(suggestRange(parseIpv4("100.70.1.2"), 24), null);
});

await test("DNS query and response parsing", () => {
  const q = ptrQuery(0x1234, "_services._dns-sd._udp.local");
  assert.deepEqual([...q.subarray(0, 6)], [0x12, 0x34, 0, 0, 0, 1]);
  assert.equal(q.length, 12 + 1 + 9 + 1 + 7 + 1 + 4 + 1 + 5 + 1 + 4);
  assert.equal(reverseName(parseIpv4("192.168.1.10")), "10.1.168.192.in-addr.arpa");
  const r = dnsResponse(7, [["10.1.168.192.in-addr.arpa", TYPE_PTR, "printer.local"],
    ["printer.local", TYPE_A, "192.168.1.10"]]);
  assert.equal(messageId(r), 7);
  const rs = parseDns(r);
  assert.equal(rs.length, 2);
  assert.equal(rs[0].data, "printer.local");
  assert.equal(rs[1].data, "192.168.1.10");
  for (let cut = 0; cut < r.length; cut++) parseDns(r.subarray(0, cut)); // never throws
  const loop = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 0, 0, 0]);
  assert.equal(parseDns(loop).length, 0);
});

await test("NetBIOS node status parsing", () => {
  const r = nbResponse(1, [["WORKGROUP", 0, true], ["DESKTOP-ABC", 0, false]], [0, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e]);
  assert.deepEqual(parseNodeStatus(r), { name: "DESKTOP-ABC", mac: "00:1a:2b:3c:4d:5e" });
  const z = nbResponse(1, [["NAS", 0x20, false]], [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(parseNodeStatus(z), { name: "NAS", mac: null });
  for (let cut = 0; cut < r.length; cut++) parseNodeStatus(r.subarray(0, cut));
});

// Fake services: TCP on 127.0.0.2, mDNS on 127.0.0.3, NetBIOS on 127.0.0.4,
// and a stray answerer on 127.0.0.9 (outside the scanned range).
const tcp = net.createServer((c) => c.destroy());
await new Promise((r) => tcp.listen(0, "127.0.0.2", r));
const tcpPort = tcp.address().port;
const mdnsAnswer = (m) => (messageId(m) === 0
  ? dnsResponse(0, [["_services._dns-sd._udp.local", TYPE_PTR, "_ipp._tcp.local"],
    ["fake-mdns.local", TYPE_A, "127.0.0.3"]])
  : dnsResponse(messageId(m), [["3.0.0.127.in-addr.arpa", TYPE_PTR, "fake-mdns.local"]]));
const mdns = await udpServer("127.0.0.3", mdnsAnswer);
const nb = await udpServer("127.0.0.4", (m) => nbResponse(messageId(m),
  [["WORKGROUP", 0, true], ["FAKE-PC", 0, false]], [0, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e]));
const stray = await udpServer("127.0.0.9", () => null);
mdns.on("message", (m, r) => stray.send(mdnsAnswer(m), r.port, r.address));

const fakeSys = {
  networkInfo: async () => ({ available: true, interface: "lo", ipv4: "127.0.0.1", prefixLength: 29,
    subnet: "127.0.0.0/29", gateway: "127.0.0.2", selfMac: null, suggestedRange: "127.0.0.0/29",
    source: "test", notes: [], dns: [], transport: null }),
  pingAvailable: async () => false,
  ping: async () => null,
  neighborTable: async () => ({ macs: new Map([["127.0.0.5", "02:aa:bb:cc:dd:ee"]]), status: "fake table" }),
};
const opts = (o = {}) => ({ tcpPorts: [tcpPort], mdnsGroup: "127.0.0.3", mdnsPort: mdns.address().port,
  netbiosPort: nb.address().port, mdnsListenMs: 600, nameTimeoutMs: 400, useIcmp: false, ...o });

let scanReport = null;
await test("engine scan on loopback finds hosts, names and MACs", async () => {
  const e = new Engine(opts(), fakeSys);
  assert.deepEqual(e.start("127.0.0.1-127.0.0.6"), { ok: true });
  assert.deepEqual(e.start("127.0.0.1"), { ok: false, error: "busy" });
  await e.done;
  const s = e.state();
  scanReport = s;
  const dev = (ip) => s.devices.find((d) => d.ip === ip);
  assert.equal(s.phase, "complete");
  assert.equal(s.total, 6);
  assert.equal(s.probed, 6);
  assert.equal(s.found, 6);
  assert.equal(dev("127.0.0.2").method, `TCP port ${tcpPort} open`);
  assert.match(dev("127.0.0.5").method, /refused/);
  assert.equal(dev("127.0.0.3").hostname, "fake-mdns.local");
  assert.deepEqual(dev("127.0.0.3").services, ["_ipp._tcp"]);
  assert.equal(dev("127.0.0.4").hostname, "FAKE-PC");
  assert.equal(dev("127.0.0.4").mac, "00:1a:2b:3c:4d:5e");
  assert.equal(dev("127.0.0.4").manufacturer, null);
  assert.equal(dev("127.0.0.5").mac, "02:aa:bb:cc:dd:ee");
  assert.match(dev("127.0.0.5").manufacturerNote, /Locally administered/);
  assert.equal(dev("127.0.0.6").mac, null);
  assert.ok(dev("127.0.0.2").isGateway && dev("127.0.0.1").isSelf);
  assert.ok(!s.devices.some((d) => d.ip === "127.0.0.9"), "recorded a host outside the range");
});

await test("engine uses a user-supplied OUI file", async () => {
  const e = new Engine(opts({ oui: new Map([["001A2B", "Example Org"]]) }), fakeSys);
  e.start("127.0.0.4");
  await e.done;
  assert.equal(e.state().devices[0].manufacturer, "Example Org");
});

await test("engine rejects bad ranges", () => {
  const e = new Engine(opts(), fakeSys);
  assert.deepEqual(e.start("8.8.8.0/24"), { ok: false, error: "public" });
  assert.deepEqual(e.start("10.0.0.0/16"), { ok: false, error: "too_large" });
  assert.deepEqual(e.refresh(["1.1.1.1"]), { ok: false, error: "public" });
});

await test("stop ends a slow scan quickly", async () => {
  const silent = await udpServer("127.0.0.1", () => null);
  const e = new Engine(opts({ netbiosPort: silent.address().port, mdnsPort: silent.address().port,
    mdnsGroup: "127.0.0.1", nameTimeoutMs: 3000 }), fakeSys);
  e.start("127.0.0.1-127.0.0.200");
  await new Promise((r) => setTimeout(r, 800));
  const t0 = Date.now();
  e.stop();
  await e.done;
  const took = Date.now() - t0;
  silent.close();
  assert.equal(e.state().phase, "cancelled");
  assert.ok(took < 4000, `stop took ${took} ms`);
});

await test("refresh marks hosts that stopped answering", async () => {
  const e = new Engine(opts({ tcpPorts: [tcpPort], tcpTimeoutMs: 200 }), {
    ...fakeSys, neighborTable: async () => ({ macs: new Map(), status: "" }),
  });
  e.start("127.0.0.2");
  await e.done;
  assert.equal(e.state().devices[0].reachability, "reachable");
  e.refresh(["127.0.0.2", "10.255.255.254"]);
  await e.done;
  const s = e.state();
  assert.equal(s.mode, "refresh");
  assert.equal(s.devices.length, 2);
});

await test("HTTP API: origins, preflight and JSON-only POST", async () => {
  assert.ok(originAllowed("https://jalam1001.github.io"));
  assert.ok(originAllowed("http://localhost:8080"));
  assert.ok(!originAllowed("https://evil.example"));
  assert.ok(!originAllowed("https://jalam1001.github.io.evil.example"));
  const e = new Engine(opts(), fakeSys);
  const server = createServer(e);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const h = await fetch(`${base}/api/health`, { headers: { origin: "https://jalam1001.github.io" } });
  assert.equal(h.status, 200);
  assert.equal(h.headers.get("access-control-allow-origin"), "https://jalam1001.github.io");
  assert.equal((await h.json()).agent, "netadmin-agent");
  const bad = await fetch(`${base}/api/health`, { headers: { origin: "https://evil.example" } });
  assert.equal(bad.status, 403);
  const pre = await fetch(`${base}/api/scan`, { method: "OPTIONS", headers: {
    origin: "https://jalam1001.github.io", "access-control-request-method": "POST",
    "access-control-request-private-network": "true" } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-private-network"), "true");
  const simple = await fetch(`${base}/api/scan`, { method: "POST", headers: { "content-type": "text/plain" },
    body: JSON.stringify({ range: "127.0.0.2" }) });
  assert.equal(simple.status, 415);
  const pub = await fetch(`${base}/api/scan`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ range: "8.8.8.8" }) });
  assert.deepEqual(await pub.json(), { ok: false, error: "public" });
  const ok = await fetch(`${base}/api/scan`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ range: "127.0.0.2-127.0.0.3" }) });
  assert.deepEqual(await ok.json(), { ok: true });
  await e.done;
  const st = await (await fetch(`${base}/api/state`)).json();
  assert.equal(st.phase, "complete");
  assert.equal(st.found, 2);
  server.close();
});

tcp.close(); mdns.close(); nb.close(); stray.close();

for (const r of results) console.log(r);
console.log(`\n${passed}/${passed + failed} passed (node ${process.version})`);
if (process.env.AGENT_TEST_REPORT && scanReport) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.env.AGENT_TEST_REPORT, JSON.stringify({ passed, failed, results, sampleScan: scanReport }, null, 2));
}
process.exit(failed ? 1 : 0);
