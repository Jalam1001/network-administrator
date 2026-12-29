// Screenshots every mock-up page with Chromium (CI). Usage: node shoot.mjs <out dir>
import { chromium } from "playwright";
import { readdirSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const dir = fileURLToPath(new URL(".", import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const f of readdirSync(dir).filter((f) => f.endsWith(".html")).sort()) {
  const tablet = f.includes("tablet");
  const ctx = await browser.newContext({ viewport: tablet ? { width: 1280, height: 800 } : { width: 412, height: 915 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(`file://${dir}${f}`);
  // Android's system font, as the app shows it in the WebView.
  await p.addStyleTag({ content: "body,button,input,select{font-family:Roboto,sans-serif!important}" });
  await p.waitForTimeout(300);
  await p.screenshot({ path: `${out}/${f.replace(".html", ".png")}` });
  console.log("SHOT", f);
  await ctx.close();
}
await browser.close();
