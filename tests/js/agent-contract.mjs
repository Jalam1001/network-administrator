// The local-server contract that both servers must meet: the Node agent
// (backend/netadmin-agent.mjs) and the Android app's own server
// (AgentServer.kt). The web page talks to either one the same way.
// checkContract(base) runs every check against a server at base and returns
// [name, ok, detail] rows. Used by tests/js/agent-server.test.mjs and, against
// the Android app's server, by the emulator job (adb forward).
export async function checkContract(base, { expectServer } = {}) {
  const rows = [];
  const ok = (name, cond, detail = "") => rows.push([name, !!cond, detail]);
  const PAGES = "https://jalam1001.github.io";
  const h = await fetch(`${base}/api/health`).then((r) => r.json());
  ok("health names the agent and bridge version 2", h.agent === "netadmin-agent" && h.bridgeVersion === 2, JSON.stringify(h));
  if (expectServer) ok(`server is "${expectServer}"`, h.server === expectServer, h.server);

  let r = await fetch(`${base}/api/health`, { headers: { origin: PAGES } });
  ok("the published web app's origin is allowed (CORS)", r.status === 200 && r.headers.get("access-control-allow-origin") === PAGES);
  r = await fetch(`${base}/api/health`, { headers: { origin: "https://evil.example" } });
  ok("any other web origin is refused", r.status === 403, `HTTP ${r.status}`);
  r = await fetch(`${base}/api/health`, { headers: { origin: "http://localhost:8080" } });
  ok("a page on this device's localhost is allowed", r.status === 200);

  r = await fetch(`${base}/api/run`, { method: "OPTIONS", headers: { origin: PAGES, "access-control-request-method": "POST",
    "access-control-request-headers": "content-type", "access-control-request-private-network": "true" } });
  ok("preflight answers with methods, headers and private-network permission",
    r.status === 204 && /POST/.test(r.headers.get("access-control-allow-methods") ?? "")
    && /content-type/i.test(r.headers.get("access-control-allow-headers") ?? "")
    && r.headers.get("access-control-allow-private-network") === "true", `HTTP ${r.status}`);

  r = await fetch(`${base}/api/run`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
  ok("POST without application/json is refused", r.status === 415, `HTTP ${r.status}`);

  const host = await fetch(`${base}/api/host`).then((x) => x.json());
  ok("host info lists networks", Array.isArray(host.networks), `${host.networks?.length} networks`);

  const actions = [
    { id: 1, kind: "reach", ip: "127.0.0.1", steps: [{ tcp: 9, timeoutMs: 300 }, { tcp: Number(new URL(base).port), timeoutMs: 300 }] },
    { id: 2, kind: "reach", ip: "8.8.8.8", steps: [{ tcp: 53, timeoutMs: 300 }] },
    { id: 3, kind: "neighbors" },
  ];
  r = await fetch(`${base}/api/run`, { method: "POST", headers: { "content-type": "application/json", origin: PAGES }, body: JSON.stringify({ actions }) });
  const lines = (await r.text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const by = Object.fromEntries(lines.map((l) => [l.id, l]));
  ok("run streams one answer per action", lines.length === 3 && r.headers.get("content-type")?.startsWith("application/x-ndjson"), `${lines.length} lines`);
  ok("a loopback probe answers", by[1]?.ok === true && typeof by[1].rttMs === "number", JSON.stringify(by[1]));
  ok("a public address is refused, nothing sent", by[2]?.ok === false && /refused|not a private/.test(by[2].error ?? ""), JSON.stringify(by[2]));
  ok("the neighbor table outcome is reported", by[3]?.ok === true && Array.isArray(by[3].sources));

  r = await fetch(`${base}/api/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [99] }) });
  ok("cancel is accepted", r.status === 200);
  // v0.7.0, Diagnostics Local speed: a download of exactly the size asked for.
  r = await fetch(`${base}/api/speed/250000`, { headers: { origin: PAGES } });
  const got = r.status === 200 ? (await r.arrayBuffer()).byteLength : -1;
  ok("speed download sends the size asked for", got === 250000, `HTTP ${r.status}, ${got} bytes`);
  r = await fetch(`${base}/api/speed/0`);
  await r.arrayBuffer().catch(() => null);
  ok("speed download refuses a bad size", r.status === 400, `HTTP ${r.status}`);
  r = await fetch(`${base}/api/nothing`);
  ok("unknown paths answer 404", r.status === 404, `HTTP ${r.status}`);
  return rows;
}

// Command line: node tests/js/agent-contract.mjs http://127.0.0.1:47123 [server]
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const rows = await checkContract(process.argv[2], { expectServer: process.argv[3] });
  for (const [n, o, d] of rows) console.log(`${o ? "PASS" : "FAIL"}  ${n}${d ? `  (${d})` : ""}`);
  const bad = rows.filter((x) => !x[1]).length;
  console.log(`\n${rows.length - bad}/${rows.length} server contract checks passed`);
  process.exit(bad ? 1 : 0);
}
