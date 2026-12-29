// Network Topology through the real WASM core (topo.* operations), as the
// screen calls it: build, draw, details, comparison with marks, exports and
// import, with the sample data that drew the v0.5.0 mock-ups.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { core as loadCore } from "./helpers.mjs";
import { latest, before as earlier } from "./topology-sample.mjs";

let core;
before(async () => { core = await loadCore(); });

test("the core reports Topology as built in", () => {
  assert.equal(core.info.topology, true);
});

test("map: every network, this device, the gateway and each device; no physical links", () => {
  const r = core.call("topo.view", { scans: latest, cols: 2 });
  assert.equal(r.model.groups.length, 2);
  const roles = r.model.nodes.map((n) => n.role);
  assert.equal(roles.filter((x) => x === "self").length, 2);
  assert.equal(roles.filter((x) => x === "gateway").length, 1);
  assert.equal(r.model.stats.devices, 11); // 8 on Wi-Fi, 3 on the VPN
  assert.ok(r.svg.startsWith("<svg") && r.svg.includes('data-node="wlan0|192.168.1.0/24/192.168.1.31"'));
  assert.ok(!/cable|switch port|access point/i.test(r.svg));
  for (const e of r.model.edges) assert.ok(["verified", "inferred"].includes(e.kind) && e.evidence.length > 10, JSON.stringify(e));
});

test("inferred routes are drawn only when asked", () => {
  const off = core.call("topo.view", { scans: latest, cols: 2 }).svg;
  const on = core.call("topo.view", { scans: latest, cols: 2, showInferred: true }).svg;
  assert.ok(on.length > off.length);
});

test("details: values with their source, and each connection verified or inferred with evidence", () => {
  const d = core.call("topo.details", { scans: latest, cols: 2, id: "wlan0|192.168.1.0/24/192.168.1.31" });
  assert.equal(d.title, "nas.lan");
  assert.deepEqual(d.rows.find((r) => r.label === "Hostname"), { label: "Hostname", value: "nas.lan", source: "Reverse DNS" });
  assert.equal(d.rows.find((r) => r.label === "MAC address").value, "Unknown");
  assert.deepEqual(d.relationships.map((r) => r.kind), ["verified", "inferred"]);
});

test("compare: new, gone, changed and same; the VPN only in After is not compared", () => {
  const c = core.call("topo.compare", { before: earlier, after: latest });
  assert.deepEqual(c.summary, { new: 1, gone: 1, changed: 2, same: 5 });
  assert.equal(c.new[0].ip, "192.168.1.52");
  assert.equal(c.gone[0].title, "camera-porch.lan");
  assert.deepEqual(c.changed.map((x) => x.text), ["Hostname: nas-old.lan → nas.lan", "Reachability: Reachable → Not responding"]);
  assert.equal(c.notCompared.length, 1);
  assert.equal(c.notCompared[0].side, "after");
});

test("comparison marks: New and Changed shown on the After map", () => {
  const svg = core.call("topo.view", { scans: latest, cols: 2, marks: [{ ip: "192.168.1.52", kind: "new" }, { ip: "192.168.1.31", kind: "changed" }] }).svg;
  assert.ok(svg.includes(">New<") && svg.includes(">Changed<"));
});

test("exports: SVG without app hooks, HTML without scripts, JSON that imports again", () => {
  const svg = core.call("topo.view", { scans: latest, cols: 2, export: true }).svg;
  assert.ok(!svg.includes("data-node"));
  const html = core.call("topo.html", { scans: latest, cols: 2, title: "Home", generated: "now", source: "test" }).html;
  assert.ok(html.startsWith("<!doctype html>") && !/<script/i.test(html));
  const json = core.call("topo.exportJson", { scans: latest, cols: 2, name: "Home", createdAt: 1, appVersion: "0.5.0" }).text;
  const back = core.call("topo.import", { text: json });
  assert.equal(back.ok, true);
  assert.equal(back.snapshot.scans.length, 2);
  assert.equal(back.snapshot.name, "Home");
});

test("import refuses files that are not snapshots, and public addresses", () => {
  assert.equal(core.call("topo.import", { text: "{}" }).ok, false);
  const bad = JSON.stringify({ format: "network-administrator-topology", formatVersion: 1, scans: [{ devices: [{ ip: "8.8.8.8" }] }] });
  const r = core.call("topo.import", { text: bad });
  assert.equal(r.ok, false);
  assert.match(r.message, /outside private/);
});
