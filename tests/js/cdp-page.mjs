// Reads or taps the web app's page in Chrome on an Android emulator through
// Chrome's DevTools socket (adb forward tcp:PORT localabstract:chrome_devtools_remote).
// Used by the phone-browser check only when Chrome hides the page from the
// accessibility tree. Usage:
//   node cdp-page.mjs PORT URL_PART text           prints the page's visible text
//   node cdp-page.mjs PORT URL_PART click LABEL    clicks the button, link or label with that text
//   node cdp-page.mjs PORT URL_PART fill ID VALUE  types VALUE into the field with that id
//   node cdp-page.mjs PORT URL_PART clickid ID     clicks the element with that id
//   node cdp-page.mjs PORT URL_PART eval EXPR      prints the JSON value of EXPR (awaited)
//   node cdp-page.mjs PORT URL_PART front          brings that tab to the front
const [port, urlPart, cmd, label] = process.argv.slice(2);
const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = pages.find((p) => p.type === "page" && p.url.includes(urlPart));
if (!page) { console.error(`no Chrome tab with ${urlPart}: ${pages.map((p) => p.url).join(", ")}`); process.exit(3); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
let id = 0;
const call = (method, params) => new Promise((ok) => {
  const n = ++id;
  ws.addEventListener("message", function on(ev) {
    const m = JSON.parse(ev.data);
    if (m.id === n) { ws.removeEventListener("message", on); ok(m); }
  });
  ws.send(JSON.stringify({ id: n, method, params }));
});
// userGesture: a click counts as a tap, so a link to the app (intent://) may open it.
const evaluate = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true, userGesture: true })).result?.result?.value;
if (cmd === "text") {
  console.log(await evaluate("document.body.innerText"));
} else if (cmd === "click") {
  const ok = await evaluate(`(() => {
    const want = ${JSON.stringify(label)};
    const els = [...document.querySelectorAll("button, a, label, input[type=checkbox]")];
    const el = els.find((e) => (e.innerText || e.value || "").trim() === want) || els.find((e) => (e.innerText || "").includes(want));
    if (!el) return false;
    el.scrollIntoView({ block: "center" });
    el.click();
    return true;
  })()`);
  if (!ok) { console.error(`nothing to click with the text ${label}`); process.exit(4); }
  console.log(`clicked ${label}`);
} else if (cmd === "fill") {
  const ok = await evaluate(`(() => {
    const el = document.getElementById(${JSON.stringify(label)});
    if (!el) return false;
    el.focus();
    el.value = ${JSON.stringify(process.argv[6] ?? "")};
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!ok) { console.error(`no field ${label}`); process.exit(4); }
  console.log(`filled ${label}`);
} else if (cmd === "clickid") {
  const ok = await evaluate(`(() => { const el = document.getElementById(${JSON.stringify(label)}); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  if (!ok) { console.error(`no element ${label}`); process.exit(4); }
  console.log(`clicked #${label}`);
} else if (cmd === "front") {
  await call("Page.bringToFront", {});
  console.log("brought to the front");
} else if (cmd === "eval") {
  const r = await call("Runtime.evaluate", { expression: label, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) { console.error(r.result.exceptionDetails.exception?.description ?? "exception"); process.exit(4); }
  console.log(JSON.stringify(r.result?.result?.value ?? null));
} else {
  console.error("usage: node cdp-page.mjs PORT URL_PART text|click LABEL"); process.exit(2);
}
ws.close();
