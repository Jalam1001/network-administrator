// The published web app (public https page) in the newest desktop Chromium,
// reaching a phone server on the home network: what Chromium's Local Network
// Access does for a page on github.io calling https://<private address>:47124,
// and that pairing and a scan work there. A stand-in (lan-mock.mjs) plays the
// phone on this machine's own private address; the real phone server is
// tested by LanServerTest and on the emulators. Usage:
//   node live-lan.mjs URL OUT_DIR PRIVATE_IP CODE
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

const [URL_, OUT, IP, CODE] = process.argv.slice(2);
const rows = [];
const check = (name, ok, detail = "") => { rows.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const note = (t) => console.log(`NOTE  ${t}`);
async function until(p, fn, timeout, arg = null) {
  const end = Date.now() + timeout;
  for (;;) {
    try { if (await p.evaluate(fn, arg)) return true; } catch { /* reloading */ }
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}
const state = (p) => p.evaluate(async () => {
  let perm;
  try { perm = (await navigator.permissions.query({ name: "local-network" })).state; } catch { perm = "unknown name"; }
  return { perm, host: window.__netadmin?.host?.kind, lan: window.__netadmin?.host?.lan, error: window.__netadmin?.lanError?.text };
});

const browser = await chromium.launch();
/** What tapping Allow on Chromium's local network prompt records (no person is here to tap it). */
async function allowLocal(ctx, p) {
  const { targetInfo } = await (await ctx.newCDPSession(p)).send("Target.getTargetInfo");
  const cdp = await browser.newBrowserCDPSession();
  try {
    await cdp.send("Browser.setPermission", { permission: { name: "local-network" }, setting: "granted", origin: new URL(URL_).origin, browserContextId: targetInfo.browserContextId });
    note(`granted local-network for ${new URL(URL_).origin} (stand-in for tapping Allow)`);
  } catch (e) { note(`Browser.setPermission local-network: ${String(e.message).split("\n")[0]}`); }
}
note(`Chromium ${browser.version()}; phone server stand-in at https://${IP}:47124`);
try {
  // 1. A browser that does not trust the phone's certificate yet.
  let ctx = await browser.newContext({ viewport: { width: 412, height: 915 } });
  let p = await ctx.newPage();
  await p.goto(`${URL_}#/m/discovery`);
  await until(p, () => document.documentElement.dataset.ready === "1", 20000);
  await allowLocal(ctx, p);
  await p.fill("#lan-address", `${IP}:47124`);
  await p.fill("#lan-code", CODE);
  await p.click("#lan-connect");
  await until(p, () => !!document.getElementById("lan-error"), 25000);
  const s1 = await state(p);
  note(`untrusted certificate: ${JSON.stringify(s1)}`);
  check("live page, certificate not trusted yet: the page explains how to trust it", /trust the phone's certificate/.test(s1.error ?? ""));
  await ctx.close();

  // 2. After the user chose to trust it (this context accepts the test certificate).
  ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, ignoreHTTPSErrors: true });
  p = await ctx.newPage();
  const consoleLines = [];
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleLines.push(`${m.type()}: ${m.text()}`); });
  await p.goto(`${URL_}#/m/discovery`);
  await until(p, () => document.documentElement.dataset.ready === "1", 20000);
  note(`before connecting: ${JSON.stringify(await state(p))}`);
  await p.fill("#lan-address", `${IP}:47124`);
  await p.fill("#lan-code", CODE);
  await p.click("#lan-connect");
  let ok = await until(p, () => window.__netadmin?.host?.lan === true, 12000);
  const s2 = await state(p);
  note(`after the first tap (nobody answers Chromium's prompt in a test): connected ${ok}, ${JSON.stringify(s2)}`);
  if (!ok && s2.perm === "prompt") check("with Chromium's local network permission not given, the page says to tap again and choose Allow", /choose Allow/.test(s2.error ?? ""), s2.error ?? "");
  if (!ok) {
    await allowLocal(ctx, p);
    await p.fill("#lan-code", CODE);
    await p.click("#lan-connect");
    ok = await until(p, () => window.__netadmin?.host?.lan === true, 15000);
  }
  check("live page pairs with the phone server on a private address and connects", ok, JSON.stringify(await state(p)));
  if (ok) {
    await p.fill("#range-input", "127.0.0.1-127.0.0.4");
    await p.check("#auth-checkbox");
    await p.click("#start-scan");
    const done = await until(p, () => /Scan complete/.test(document.getElementById("scan-message")?.textContent ?? ""), 60000);
    check("scan from the live page through the phone server", done, await p.textContent("#scan-message"));
    await p.screenshot({ path: `${OUT}/live-lan-scan.png`, fullPage: true });
  }
  for (const l of consoleLines.slice(0, 10)) note(`console ${l}`);
} catch (e) {
  check(`live network test run: ${e.message.split("\n")[0]}`, false);
} finally {
  await browser.close();
}
writeFileSync(`${OUT}/live-lan-report.json`, JSON.stringify(rows, null, 2));
process.exit(rows.some((r) => !r.ok) ? 1 : 0);
