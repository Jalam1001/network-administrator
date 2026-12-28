// The published web app (a public https page) in desktop Chromium, with the
// Node agent on this machine's 127.0.0.1:47123: the page should find the
// agent by itself and scan through it. Records what Chromium's Local Network
// Access does (permission state, prompt, mixed content). Usage:
//   node live-agent.mjs URL OUT_DIR
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";

const URL_ = process.argv[2];
const OUT = process.argv[3] ?? ".";
const rows = [];
const check = (name, ok, detail = "") => { rows.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const note = (t) => console.log(`NOTE  ${t}`);

async function until(p, fn, timeout, arg = null) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await p.evaluate(fn, arg)) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
}

const browser = await chromium.launch();
note(`Chromium ${browser.version()}`);
try {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const consoleLines = [];
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleLines.push(`${m.type()}: ${m.text()}`); });
  await p.goto(`${URL_}#/m/discovery`);
  check("live page loads and the WASM core is ready", await until(p, () => document.documentElement.dataset.ready === "1", 20000));
  const perm = await p.evaluate(async () => {
    const out = {};
    for (const name of ["loopback-network", "local-network", "local-network-access"]) {
      try { out[name] = (await navigator.permissions.query({ name })).state; } catch { out[name] = "unknown name"; }
    }
    return out;
  });
  note(`permission states: ${JSON.stringify(perm)}`);
  let connected = await until(p, () => window.__netadmin?.host?.kind === "agent", 8000);
  if (!connected && perm["loopback-network"] === "prompt") {
    // Chromium with Local Network Access: the page must not poll behind the
    // person's back; it asks for one tap, and Chromium then shows its prompt.
    const st = await p.evaluate(() => window.__netadmin?.agentState);
    check("with Chromium's permission not yet given, the page asks for one tap", st === "needs-tap" && (await p.textContent("#network-card")).includes("Connect to the server"), `state ${st}`);
    await p.screenshot({ path: `${OUT}/live-needs-tap.png`, fullPage: true });
    // No person is here to answer Chromium's prompt, so give the permission
    // through the DevTools protocol, which is what tapping Allow records.
    const { targetInfo } = await (await ctx.newCDPSession(p)).send("Target.getTargetInfo");
    const cdp = await browser.newBrowserCDPSession();
    for (const name of ["loopback-network", "local-network"]) {
      try {
        await cdp.send("Browser.setPermission", { permission: { name }, setting: "granted", origin: new URL(URL_).origin, browserContextId: targetInfo.browserContextId });
        note(`granted ${name} for ${new URL(URL_).origin} (stand-in for tapping Allow)`);
      } catch (e) { note(`Browser.setPermission ${name}: ${String(e.message).split("\n")[0]}`); }
    }
    note(`permission after Allow: ${await p.evaluate(async () => { try { return (await navigator.permissions.query({ name: "loopback-network" })).state; } catch { return "unknown"; } })}`);
    connected = await until(p, () => window.__netadmin?.host?.kind === "agent", 10000);
    check("after Allow, the page connects by itself", connected, `state ${await p.evaluate(() => window.__netadmin?.agentState)}`);
    // A later visit: the permission is remembered and the page connects with no tap.
    await p.reload();
    await until(p, () => document.documentElement.dataset.ready === "1", 20000);
    connected = await until(p, () => window.__netadmin?.host?.kind === "agent", 10000);
    check("on the next visit the page connects with no tap", connected);
  } else {
    check("public page finds the local agent by itself", connected, `state ${await p.evaluate(() => window.__netadmin?.agentState)}`);
  }
  if (connected) {
    await p.waitForSelector("#range-input:not([disabled])", { timeout: 10000 });
    await p.fill("#range-input", "127.0.0.1-127.0.0.4");
    await p.check("#auth-checkbox");
    const t0 = Date.now();
    await p.click("#start-scan");
    const done = await until(p, () => /Scan complete/.test(document.getElementById("scan-message")?.textContent ?? ""), 60000);
    check("scan from the public page through the agent", done, `${await p.textContent("#scan-message")} in ${Date.now() - t0} ms`);
    await p.screenshot({ path: `${OUT}/live-agent-scan.png`, fullPage: true });
  }
  for (const l of consoleLines.slice(0, 10)) note(`console ${l}`);
} catch (e) {
  check(`run: ${e.message}`, false);
} finally {
  await browser.close();
}
const bad = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length - bad}/${rows.length} live checks passed`);
writeFileSync(`${OUT}/live-agent-report.json`, JSON.stringify(rows, null, 2));
process.exit(bad ? 1 : 0);
