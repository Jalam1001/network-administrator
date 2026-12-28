// Network Discovery end to end on loopback: the real WASM core, the shared
// scan driver and the local agent's host adapter, against fake mDNS and
// NetBIOS servers. Ported from v0.3.0's DiscoveryEngineTest (JVM).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import dgram from "node:dgram";
import { core as loadCore, dnsResponse, netbiosResponse, udpServer, idOf } from "./helpers.mjs";
import { ScanDriver } from "../../web/js/lib/scan.js";
import { NodeHost } from "../../backend/lib/host.mjs";

let core, tcp, mdns, netbios, stray, silent;
const hostInfo = {
  kind: "agent", platform: "Node test", source: "test", icmp: null,
  networks: [{ interface: "lo", ipv4: "127.0.0.1", prefixLength: 29, gateway: "127.0.0.2", transport: "loopback", isDefault: true }],
};

before(async () => {
  core = await loadCore();
  tcp = net.createServer((s) => s.destroy());
  await new Promise((r) => tcp.listen(0, "127.0.0.2", r));
  stray = dgram.createSocket("udp4");
  await new Promise((r) => stray.bind(0, "127.0.0.9", r));
  mdns = await udpServer("127.0.0.3", (q) => idOf(q) === 0
    ? dnsResponse(0, [["_services._dns-sd._udp.local", 12, "_ipp._tcp.local"], ["_services._dns-sd._udp.local", 12, "_http._tcp.local"], ["fake-mdns.local", 1, "127.0.0.3"]])
    : dnsResponse(idOf(q), [["3.0.0.127.in-addr.arpa", 12, "fake-mdns.local"]]), stray);
  netbios = await udpServer("127.0.0.4", (q) => netbiosResponse(idOf(q), [["WORKGROUP", 0, true], ["FAKE-PC", 0, false]], [0, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e]), stray);
  silent = await udpServer("127.0.0.1", () => null);
});

after(() => { tcp.close(); for (const s of [mdns, netbios, stray, silent]) s.close(); });

const network = () => core.call("net.describe", { host: hostInfo }).networks[0];
const options = (o = {}) => ({
  icmp: false, tcpPorts: [tcp.address().port], mdnsGroup: "127.0.0.3", mdnsPort: mdns.address().port,
  netbiosPort: netbios.address().port, mdnsListenMs: 600, nameTimeoutMs: 400, neighbors: false, reverseDns: false, ...o,
});

function driver(updates = []) {
  const host = new NodeHost();
  host.info = hostInfo;
  return new ScanDriver(core, host, (s) => updates.push(s), { interval: 50 });
}

test("scan finds hosts, names and MAC", async () => {
  const d = driver();
  assert.deepEqual(d.start({ range: "127.0.0.1-127.0.0.6", network: network(), host: hostInfo, options: options() }), { ok: true });
  const s = await d.done;
  const dev = (ip) => s.devices.find((x) => x.ip === ip);
  assert.equal(s.phase, "complete");
  assert.equal(s.running, false);
  assert.equal(s.total, 6);
  assert.equal(s.probed, 6);
  assert.equal(s.found, 6);
  assert.equal(dev("127.0.0.2").method, `TCP port ${tcp.address().port} open`);
  assert.match(dev("127.0.0.5").method, /refused/);
  assert.equal(dev("127.0.0.3").hostname, "fake-mdns.local");
  assert.equal(dev("127.0.0.3").hostnameSource, "mDNS");
  assert.ok(dev("127.0.0.3").services.includes("_ipp._tcp"));
  assert.equal(dev("127.0.0.4").hostname, "FAKE-PC");
  assert.equal(dev("127.0.0.4").mac, "00:1a:2b:3c:4d:5e");
  assert.equal(dev("127.0.0.4").macSource, "NetBIOS node status");
  assert.equal(dev("127.0.0.4").manufacturer, null);
  assert.equal(dev("127.0.0.5").mac, null);
  assert.ok(dev("127.0.0.2").isGateway);
  assert.ok(dev("127.0.0.1").isSelf);
  assert.equal(dev("127.0.0.9"), undefined, "stray host outside the range was recorded");
  assert.notEqual(dev("127.0.0.2").rttMs, null);
  assert.equal(s.platform, "Node test");
  assert.equal(s.network.subnet, "127.0.0.0/29");
  assert.ok(s.methods.some((m) => m.startsWith("mDNS:")));
  assert.deepEqual(s.devices.map((x) => x.ip), [1, 2, 3, 4, 5, 6].map((i) => `127.0.0.${i}`));
});

test("rejects bad ranges and concurrent scans", async () => {
  const d = driver();
  const base = { network: network(), host: hostInfo, options: options() };
  assert.equal(d.start({ ...base, range: "8.8.8.0/24" }).code, "public");
  assert.equal(d.start({ ...base, range: "10.0.0.0/16" }).code, "too_large");
  assert.equal(d.start({ ...base, range: "not a range" }).code, "syntax");
  assert.deepEqual(d.start({ ...base, range: "127.0.0.1-127.0.0.6" }), { ok: true });
  assert.equal(d.start({ ...base, range: "127.0.0.1" }).code, "busy");
  assert.equal(d.refresh({ ...base, devices: [{ ip: "127.0.0.1" }] }).code, "busy");
  await d.done;
});

test("stop cancels quickly and keeps this device and the gateway", async () => {
  const d = driver();
  const o = options({ netbiosPort: silent.address().port, mdnsPort: silent.address().port, mdnsGroup: "127.0.0.1", nameTimeoutMs: 3000 });
  d.start({ range: "127.0.0.1-127.0.0.200", network: network(), host: hostInfo, options: o });
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(d.running);
  const t0 = Date.now();
  d.stop();
  const s = await d.done;
  const took = Date.now() - t0;
  assert.equal(s.phase, "cancelled");
  assert.ok(s.cancelled);
  assert.ok(took < 1000, `stop took ${took} ms`);
  assert.ok(s.devices.find((x) => x.ip === "127.0.0.1")?.isSelf);
  assert.ok(s.devices.find((x) => x.ip === "127.0.0.2")?.isGateway);
  const again = driver();
  assert.deepEqual(again.start({ range: "127.0.0.2", network: network(), host: hostInfo, options: o }), { ok: true });
  again.stop();
  await again.done;
});

test("refresh keeps names and marks silent hosts", async () => {
  const d = driver();
  d.start({ range: "127.0.0.3-127.0.0.4", network: network(), host: hostInfo, options: options() });
  const first = await d.done;
  const r = driver();
  // Port 1 on 127.0.0.7 is never answered by anything that listens, but loopback refuses,
  // so make no probe possible for the absent host: an empty port list.
  r.refresh({ devices: first.devices, network: network(), host: hostInfo, range: first.range, options: options() });
  const s = await r.done;
  assert.equal(s.mode, "refresh");
  assert.equal(s.devices.find((x) => x.ip === "127.0.0.4").hostname, "FAKE-PC");
  assert.match(s.devices.find((x) => x.ip === "127.0.0.4").method, /refused/);
  const absent = driver();
  absent.refresh({ devices: [{ ip: "127.0.0.7" }], network: network(), host: hostInfo, options: options({ tcpPorts: [] }) });
  const a = await absent.done;
  assert.equal(a.devices[0].reachability, "not_responding");
  assert.equal(a.devices[0].rttMs, null);
  assert.equal(a.found, 0);
  assert.equal(driver().refresh({ devices: [{ ip: "1.2.3.4" }], network: network(), host: hostInfo }).code, "public");
  assert.equal(driver().refresh({ devices: [], network: network(), host: hostInfo }).code, "empty");
});

test("publishes progress while running", async () => {
  const updates = [];
  const d = driver(updates);
  d.start({ range: "127.0.0.1-127.0.0.40", network: network(), host: hostInfo,
    options: options({ netbiosPort: silent.address().port, mdnsPort: silent.address().port, nameTimeoutMs: 2000 }) });
  await new Promise((r) => setTimeout(r, 600));
  const mid = updates.at(-1);
  assert.ok(mid.running);
  assert.ok(mid.elapsedMs >= 400, `elapsed not advancing: ${mid.elapsedMs}`);
  assert.equal(mid.total, 40);
  assert.ok(updates.length >= 5, `only ${updates.length} updates`);
  d.stop();
  await d.done;
});

test("neighbor table reports what happened", async () => {
  const host = new NodeHost();
  host.info = hostInfo;
  const r = await new Promise((res) => host.run([{ id: 1, kind: "neighbors" }], res));
  assert.ok(r.sources.length > 0);
  console.log("Neighbor table on this machine:", r.sources.map((s) => `${s.name} ${s.ok ? "read" : s.error}`).join("; "));
});

test("host refuses actions outside the limits", async () => {
  const host = new NodeHost();
  host.info = hostInfo;
  const ask = (a) => new Promise((res) => host.run([a], res));
  assert.match((await ask({ id: 1, kind: "reach", ip: "8.8.8.8", steps: [{ tcp: 80, timeoutMs: 100 }] })).error, /refused/);
  assert.match((await ask({ id: 2, kind: "udp", listenMs: 100, sends: [{ ip: "192.168.1.5", port: 9, data: "AA==" }] })).error, /port not allowed/);
  assert.match((await ask({ id: 3, kind: "udp", listenMs: 100, sends: [{ ip: "1.1.1.1", port: 53, data: "AA==" }] })).error, /refused/);
  assert.match((await ask({ id: 4, kind: "shell", cmd: "rm" })).error, /unknown action/);
});

test("unknown stays null and a snapshot is plain JSON", async () => {
  const d = driver();
  d.start({ range: "127.0.0.5", network: network(), host: hostInfo, options: options({ mdnsPort: 1, netbiosPort: 1 }) });
  const s = await d.done;
  const dev = s.devices.find((x) => x.ip === "127.0.0.5");
  assert.equal(dev.mac, null);
  assert.equal(dev.manufacturer, null);
  assert.notEqual(dev.hostname, "127.0.0.5");
  const j = JSON.stringify(s);
  assert.match(j, /"phase":"complete"/);
  assert.match(j, /"reachability":"reachable"/);
  assert.match(j, /"subnet":"127.0.0.0\/29"/);
});
