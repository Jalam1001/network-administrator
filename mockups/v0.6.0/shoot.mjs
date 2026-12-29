// Mock-up pictures for v0.6.0 Device Inventory, taken from the real web app
// (dist/) with made-up sample data (tests/js/topology-sample.mjs): a saved
// snapshot from Monday and Tuesday's latest scan, merged by the real WASM core.
// Usage: node mockups/v0.6.0/shoot.mjs OUT_DIR
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { latest, before } from "../../tests/js/topology-sample.mjs";

const OUT = process.argv[2] ?? "shots";
mkdirSync(OUT, { recursive: true });
const server = spawn(process.execPath, ["tests/ui/serve.mjs", "dist", "8091"], { stdio: "inherit" });
await new Promise((r) => setTimeout(r, 800));
const BASE = "http://localhost:8091/";
const browser = await chromium.launch();

async function until(p, fn, timeout = 15000, arg = null) {
  const end = Date.now() + timeout;
  for (;;) {
    try { if (await p.evaluate(fn, arg)) return; } catch (e) { if (!/context was destroyed|navigat/i.test(e.message)) throw e; }
    if (Date.now() > end) throw new Error(`timed out: ${fn.toString().slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function page(viewport, dark = false) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: dark ? "dark" : "light", locale: "en-US", timezoneId: "America/New_York" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => { console.log(`PAGE ERROR ${e.message}`); process.exitCode = 1; });
  await p.goto(BASE);
  await until(p, () => document.documentElement.dataset.ready === "1");
  await p.evaluate(({ latest, before }) => {
    const core = window.__netadmin.core;
    const scans = {};
    for (const s of latest) scans[s.network.id] = { ...s, savedAt: s.finishedAt };
    localStorage.setItem("netadmin.v1.scans", JSON.stringify(scans));
    localStorage.setItem("netadmin.v1.snapshots", JSON.stringify([{ id: "s1", name: "Home, Monday", createdAt: before[0].finishedAt, scans: before }]));
    let inv = core.call("inv.merge", { inventory: null, scans: before, now: 1 }).inventory;
    inv = core.call("inv.merge", { inventory: inv, scans: latest, now: 2 }).inventory;
    const id = (ip) => inv.devices.find((d) => d.ip === ip).id;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.20"), label: "Office PC", kind: "auto", notes: "Javed's desk. Windows 11.", now: Date.UTC(2026, 11, 29, 18, 20) }).inventory;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.31"), label: "", kind: "Storage", notes: "Backups every night at 2", now: Date.UTC(2026, 11, 29, 18, 21) }).inventory;
    localStorage.setItem("netadmin.v1.inventory", JSON.stringify(inv));
  }, { latest, before });
  return p;
}

const go = async (p, hash) => { await p.goto(`${BASE}${hash}`); await until(p, () => document.documentElement.dataset.ready === "1"); };
const shot = (p, name, full = false) => p.screenshot({ path: `${OUT}/${name}`, fullPage: full }).then(() => console.log(`SHOT ${name}`));

try {
  const phone = { width: 412, height: 915 };
  let p = await page(phone);
  await go(p, "#/");
  await shot(p, "01-dashboard.png");
  await go(p, "#/m/inventory");
  await p.waitForSelector(".inv-row");
  await shot(p, "02-inventory-list.png");
  await shot(p, "02b-inventory-list-full.png", true);
  await p.click("#inv-filter");
  await shot(p, "03-filter-menu.png");
  await p.keyboard.press("Escape");
  await p.click("#inv-sort");
  await shot(p, "04-sort-menu.png");
  await p.keyboard.press("Escape");
  await p.click("#inv-export");
  await shot(p, "05-export-menu.png");
  await p.keyboard.press("Escape");
  await p.click('.inv-row:has-text("nas.lan")');
  await p.waitForSelector("#details");
  await shot(p, "06-device-record.png");
  await p.evaluate(() => { document.getElementById("details").scrollTop = 99999; });
  await shot(p, "06b-device-record-history.png");
  await p.click("#inv-edit");
  await p.waitForSelector("#ed-label");
  await shot(p, "07-edit.png");
  await p.click("#ed-cancel");
  await p.click("#inv-forget");
  await shot(p, "08-forget.png");
  await p.click("#fg-cancel");
  await p.click("#details-close");
  await p.click("#inv-show-new");
  await shot(p, "09-new-only.png");
  await go(p, "#/m/topology");
  await p.waitForSelector("#map-view [data-node]");
  await p.locator('#map-view [data-node="wlan0|192.168.1.0/24/192.168.1.44"]').click();
  await p.waitForSelector("#open-inventory");
  await shot(p, "10-topology-open-in-inventory.png");
  await p.close();

  p = await page(phone, true);
  await go(p, "#/m/inventory");
  await p.waitForSelector(".inv-row");
  await shot(p, "11-inventory-dark.png");

  p = await page({ width: 1280, height: 800 });
  await go(p, "#/m/inventory");
  await p.click('.inv-row:has-text("Office PC")');
  await p.waitForSelector("aside#details");
  await shot(p, "12-tablet.png");
} finally {
  await browser.close();
  server.kill();
}
