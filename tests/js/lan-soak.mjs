// Plays the second phone against the Android app's server for other devices
// while the phone with the app has its screen off (run from the emulator
// check): pairs with the code, runs a scan-sized batch (254 reach actions)
// and checks health every 3 s the way the page does, for SECONDS. Reports the
// slowest health answer and how many checks a 2.5 s or an 8 s wait would miss.
// The phone's certificate is self-signed and the test does not check it
// (the browser tests and emulator Chrome check the certificate path).
// Usage: node lan-soak.mjs BASE CODE SECONDS SUBNET_PREFIX
import https from "node:https";

const [base, code, seconds = "60", prefix = "10.0.2."] = process.argv.slice(2);
const ORIGIN = "https://jalam1001.github.io";
function req(method, path, { token, body, timeoutMs = 30000, stream } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    // With a Content-Length, as browsers send it (the phone server reads no chunked bodies).
    const r = https.request({ host: u.hostname, port: u.port, path: u.pathname, method, rejectUnauthorized: false, agent: false,
      headers: { origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(data ? { "content-type": "application/json", "content-length": data.length } : {}) } }, (res) => {
      let text = "";
      res.on("data", (c) => { text += c; stream?.(c); });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    r.setTimeout(timeoutMs, () => r.destroy(new Error(`no answer in ${timeoutMs} ms`)));
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}
const p = await req("POST", "/api/pair", { body: { code } });
const token = JSON.parse(p.text).token;
if (!token) { console.log(`RESULT: FAIL: pairing answered ${p.status} ${p.text}`); process.exit(1); }
console.log("paired with the phone's server");
const actions = [];
for (let i = 1; i <= 254; i++) actions.push({ id: i, kind: "reach", ip: `${prefix}${i}`, steps: [{ icmp: true, timeoutMs: 1000 }, { tcp: 80, timeoutMs: 800 }, { tcp: 443, timeoutMs: 800 }] });
let lines = 0;
const t0 = Date.now();
const scan = req("POST", "/api/run", { token, body: { actions }, timeoutMs: 600000, stream: (c) => { lines += String(c).split("\n").length - 1; } })
  .then((r) => ({ status: r.status, ms: Date.now() - t0 })).catch((e) => ({ error: e.message }));
const times = [];
let failed = 0;
const end = Date.now() + Number(seconds) * 1000;
while (Date.now() < end) {
  const t = Date.now();
  try {
    const h = await req("GET", "/api/health", { token, timeoutMs: 15000 });
    const j = JSON.parse(h.text);
    if (!j.paired) failed++;
    times.push(Date.now() - t);
  } catch (e) { failed++; times.push(15000); console.log(`health: ${e.message}`); }
  await new Promise((r) => setTimeout(r, 3000));
}
const s = await scan;
const worst = Math.max(...times);
const over = (ms) => times.filter((x) => x > ms).length;
console.log(`health checks: ${times.length}, failed ${failed}, slowest ${worst} ms, median ${times.sort((a, b) => a - b)[times.length >> 1]} ms`);
console.log(`checks over 2.5 s (the old page's wait): ${over(2500)}; over 8 s (the page's wait now): ${over(8000)}`);
console.log(`scan batch: ${JSON.stringify(s)}, ${lines} of ${actions.length} answers streamed`);
const ok = failed === 0 && over(8000) === 0 && lines === actions.length;
console.log(`RESULT: ${ok ? "PASS" : "FAIL"}`);
process.exit(ok ? 0 : 1);
