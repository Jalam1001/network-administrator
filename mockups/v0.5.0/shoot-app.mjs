// Screenshots of the built v0.5.0 web app (mockups/app-dist) with sample
// scans and one saved snapshot, to compare the real screens with the mock-ups.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { latest, before } from "./app-sample.mjs";
const dir = fileURLToPath(new URL(".", import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const srv = spawn(process.execPath, [`${dir}serve.mjs`, `${dir}../app-dist`, "8080"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));
const scans = Object.fromEntries(latest.map((s) => [s.network.id, { ...s, savedAt: s.finishedAt }]));
const snaps = [{ id: "s1", name: "Home, Monday", createdAt: Date.UTC(2026, 11, 28, 20, 5), scans: before }];
const browser = await chromium.launch();
async function open(vp, theme) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 2, bypassCSP: true }); // only for the Roboto font tag below
  await ctx.addInitScript(([a, b, t]) => {
    if (!localStorage.getItem("seeded")) { localStorage.setItem("netadmin.v1.scans", a); localStorage.setItem("netadmin.v1.snapshots", b); localStorage.setItem("seeded", "1"); }
    if (t) localStorage.setItem("netadmin.v1.settings", JSON.stringify({ theme: t }));
  }, [JSON.stringify(scans), JSON.stringify(snaps), theme]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
  await p.goto("http://localhost:8080/#/m/topology");
  await p.waitForSelector("#map-view svg", { timeout: 15000 });
  await p.addStyleTag({ content: "body,button,input,select{font-family:Roboto,sans-serif!important}" });
  await p.waitForTimeout(400);
  return p;
}
const shot = async (p, n, full = false) => { await p.screenshot({ path: `${out}/${n}.png`, fullPage: full }); console.log("SHOT", n); };
let p = await open({ width: 412, height: 915 });
await shot(p, "a01-map");
await shot(p, "a01b-map-full", true);
await p.locator("#map-view [data-node]").nth(4).click(); await p.waitForSelector("#details"); await p.waitForTimeout(200);
await shot(p, "a02-details");
await p.click("#details-close");
await p.click("#topo-snap"); await shot(p, "a03-snapshot-menu"); await p.click("#topo-snap");
await p.click("#topo-export"); await shot(p, "a04-export-menu"); await p.click("#topo-export");
await p.click("#topo-snap"); await p.click("#snap-save"); await p.waitForTimeout(200); await shot(p, "a05-save-dialog"); await p.click("#snap-save-cancel");
await p.click("#view-list"); await shot(p, "a06-list", true); await p.click("#view-map");
await p.click("#topo-compare"); await p.waitForSelector("#compare-summary"); await shot(p, "a07-compare", true);
await p.click("#compare-map"); await p.waitForSelector("#marks-note"); await shot(p, "a08-compare-map", true);
await p.close();
p = await open({ width: 412, height: 915 }, "dark");
await shot(p, "a09-dark");
await p.close();
p = await open({ width: 1280, height: 800 });
await p.locator("#map-view [data-node]").nth(4).click(); await p.waitForSelector("aside#details"); await p.waitForTimeout(300);
await shot(p, "a10-tablet");
await browser.close();
srv.kill();
