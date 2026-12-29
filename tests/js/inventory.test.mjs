// Device Inventory through the real WASM core (inv.* operations), as the
// screen calls it: build from saved results, merge a later scan, list with
// search, filters and sorting, details, edits, exports and import. Uses the
// Topology sample data (made-up addresses and names).
import { test, before as setup } from "node:test";
import assert from "node:assert/strict";
import { core as loadCore } from "./helpers.mjs";
import { latest, before } from "./topology-sample.mjs";

let core;
let inv; // after "before", then "latest"
setup(async () => {
  core = await loadCore();
  inv = core.call("inv.merge", { inventory: null, scans: before, now: 1 }).inventory;
  inv = core.call("inv.merge", { inventory: inv, scans: latest, now: 2 }).inventory;
});

const list = (q = {}) => core.call("inv.list", { inventory: inv, ...q });
const byIp = (ip) => inv.devices.find((d) => d.ip === ip);

test("the core reports Inventory as built in", () => {
  assert.equal(core.info.inventory, true);
});

test("first build from saved results marks nothing New", () => {
  const seeded = core.call("inv.merge", { inventory: null, scans: [...latest, ...before], seed: true, now: 1 });
  assert.equal(seeded.merged, 3);
  assert.equal(seeded.new.length, 0);
  assert.ok(seeded.inventory.devices.every((d) => !d.isNew));
  // The same results again change nothing.
  const again = core.call("inv.merge", { inventory: seeded.inventory, scans: latest, now: 2 });
  assert.equal(again.merged, 0);
});

test("a later scan: new, offline and seen-again devices", () => {
  const l = list();
  assert.equal(l.total, 12); // 9 Wi-Fi + 3 VPN
  assert.equal(byIp("192.168.1.52").isNew, true);
  assert.equal(byIp("192.168.1.70").online, false, "not found in the later full scan");
  assert.ok(byIp("192.168.1.70").history.some((h) => h.text === "Not found in a scan of its network"));
  assert.equal(byIp("192.168.1.60").online, false, "did not answer");
  assert.equal(byIp("192.168.1.20").timesSeen, 2);
  assert.equal(byIp("192.168.1.20").matchedBy, "mac");
  assert.ok(byIp("192.168.1.31").history.some((h) => h.text === "New name: nas.lan (Reverse DNS)"));
  assert.deepEqual(l.newIds, [byIp("192.168.1.52").id]);
  assert.equal(l.counts.new, 1);
  assert.equal(l.networks.length, 2);
});

test("kinds are inferred with evidence, never invented", () => {
  const kind = (ip) => byIp(ip).kindAuto?.kind ?? "Unknown";
  assert.equal(kind("192.168.1.1"), "Router");
  assert.equal(kind("192.168.1.20"), "Computer");
  assert.equal(kind("192.168.1.23"), "Printer");
  assert.equal(kind("192.168.1.44"), "TV or media");
  assert.equal(kind("192.168.1.37"), "Phone or tablet");
  assert.equal(kind("192.168.1.52"), "Unknown");
  assert.match(byIp("192.168.1.23").kindAuto.evidence, /_ipp\._tcp/);
});

test("search, network, filters and sort", () => {
  assert.equal(list({ text: "office" }).shown, 1);
  assert.equal(list({ text: "3c:52" }).items[0].ip, "192.168.1.20");
  assert.equal(list({ network: "10.8.0.0/24" }).shown, 3);
  assert.equal(list({ filters: { offline: true } }).shown, 2);
  assert.equal(list({ filters: { online: true, new: true } }).shown, 10);
  assert.equal(list({ filters: { hasMac: true } }).shown, 1);
  assert.deepEqual(list({ filters: { kinds: ["Printer", "Router"] } }).items.map((x) => x.ip).sort(), ["192.168.1.1", "192.168.1.23"]);
  const ips = list({ sort: "ip", network: "192.168.1.0/24" }).items.map((x) => x.ip);
  assert.equal(ips[0], "192.168.1.1");
  assert.equal(ips.at(-1), "192.168.1.70");
  assert.equal(list({ sort: "name" }).items[0].title, "10.8.0.1");
});

test("details: every value tagged, manufacturer unavailable, history newest first", () => {
  const d = core.call("inv.details", { inventory: inv, id: byIp("192.168.1.31").id });
  assert.equal(d.title, "nas.lan");
  const rows = d.sections.flatMap((s) => s.rows);
  for (const r of rows) assert.ok(["verified", "inferred", "unavailable", "yours"].includes(r.tag), JSON.stringify(r));
  assert.equal(rows.find((r) => r.label === "Manufacturer").tag, "unavailable");
  assert.ok(!rows.some((r) => r.label === "Your label"), "no label row until one is set");
  assert.equal(rows.find((r) => r.label === "Other names").value, "nas-old.lan (Reverse DNS)");
  assert.equal(rows.find((r) => r.label === "Matched by").value, "IP address only");
  assert.equal(d.kind.tag, "inferred");
  assert.ok(d.history[0].at >= d.history.at(-1).at);
});

test("edit, mark as seen and forget", () => {
  const id = byIp("192.168.1.52").id;
  let r = core.call("inv.edit", { inventory: inv, id, label: "Kitchen speaker", kind: "TV or media", notes: "On the shelf", now: 3 });
  assert.ok(r.ok);
  let l = core.call("inv.list", { inventory: r.inventory, text: "shelf" });
  assert.equal(l.items[0].title, "Kitchen speaker");
  assert.equal(l.items[0].kind, "TV or media");
  r = core.call("inv.markSeen", { inventory: r.inventory, now: 4 });
  assert.equal(r.marked, 1);
  r = core.call("inv.forget", { inventory: r.inventory, id });
  assert.equal(core.call("inv.list", { inventory: r.inventory }).total, 11);
});

test("exports: CSV for spreadsheets, JSON that imports back, HTML without scripts", () => {
  const csv = core.call("inv.export", { inventory: inv, format: "csv", tzOffsetMin: -300, query: {} });
  assert.equal(csv.count, 12);
  assert.equal(csv.text.split("\r\n").length, 14);
  assert.match(csv.text, /"192\.168\.1\.20"/);
  assert.match(csv.text, /2026-12-29T13:10:00-05:00/);
  const html = core.call("inv.export", { inventory: inv, format: "html", generated: "test", query: { network: "10.8.0.0/24" } });
  assert.equal(html.count, 3);
  assert.ok(!/<script/i.test(html.text));
  const json = core.call("inv.export", { inventory: inv, format: "json", appVersion: "0.6.0", now: 5, query: {} });
  const empty = core.call("inv.empty").inventory;
  const imp = core.call("inv.import", { inventory: empty, text: json.text });
  assert.equal(imp.ok, true);
  assert.equal(imp.added, 12);
  const again = core.call("inv.import", { inventory: imp.inventory, text: json.text });
  assert.equal(again.added, 0);
  assert.equal(again.updated, 12);
  assert.equal(core.call("inv.import", { inventory: empty, text: "{}" }).ok, false);
});

test("links: find a device by network and IP", () => {
  const r = core.call("inv.find", { inventory: inv, network: "192.168.1.0/24", ip: "192.168.1.44" });
  assert.equal(r.id, byIp("192.168.1.44").id);
});
