import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createServer, hostAllowed } from "../../backend/netadmin-agent.mjs";
import { NodeHost } from "../../backend/lib/host.mjs";
import { checkContract } from "./agent-contract.mjs";

test("Node agent meets the local-server contract", async () => {
  const server = createServer(new NodeHost());
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const rows = await checkContract(base, { expectServer: "node" });
    for (const [n, o, d] of rows) assert.ok(o, `${n} ${d}`);
  } finally {
    server.close();
  }
});

test("requests addressed to another host name are refused (DNS rebinding)", async () => {
  assert.equal(hostAllowed("127.0.0.1:47123"), true);
  assert.equal(hostAllowed("localhost:47123"), true);
  assert.equal(hostAllowed("evil.example:47123"), false);
  const server = createServer(new NodeHost());
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const status = await new Promise((ok, no) => {
      http.get({ host: "127.0.0.1", port: server.address().port, path: "/api/health", headers: { host: "evil.example" } }, (r) => { r.resume(); ok(r.statusCode); }).on("error", no);
    });
    assert.equal(status, 421);
  } finally {
    server.close();
  }
});
