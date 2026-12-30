// Remote Administration (v0.8.0) through the local agent, against the test
// SSH server from scripts/ssh-fixture.sh (127.0.0.1:2222). Skipped when no
// fixture is running. Never connects to any other machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import { Remote, RemoteStore, checkHost, fingerprint, sshError } from "../../backend/lib/remote.mjs";

const PW = process.env.FIXTURE_PASSWORD ?? "fixture-Pass-2026";
const up = await new Promise((r) => { const s = net.connect(2222, "127.0.0.1"); s.on("connect", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); });
const opts = { skip: up ? false : "no SSH fixture on 127.0.0.1:2222 (sh scripts/ssh-fixture.sh start)" };
const dir = mkdtempSync(join(tmpdir(), "netadmin-agent-test-"));
const remote = new Remote(new RemoteStore(dir));
const host = { id: "h-test", name: "Fixture", address: "127.0.0.1", port: 2222, user: "netadmin-test", login: "password" };
const keys = { ...host, id: "h-keys", login: "agentKeys" };
const auth = { password: PW };

test("host checks: local addresses only", () => {
  assert.equal(checkHost(host), null);
  assert.equal(checkHost({ ...host, address: "8.8.8.8" }), "not_local");
  assert.equal(checkHost({ ...host, address: "nas.lan" }), "not_local");
  assert.equal(checkHost({ ...host, user: "-oProxyCommand=x" }), "bad_user");
  assert.equal(checkHost({ ...host, port: 0 }), "bad_port");
  assert.equal(checkHost({ ...host, id: "../x" }), "bad_host");
  assert.equal(fingerprint(Buffer.from("abc").toString("base64")), "SHA256:ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0");
  assert.equal(sshError("Permission denied (publickey,password)."), "auth_failed");
  assert.equal(sshError("@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@"), "key_changed");
});

test("first connection: new key, refused until trusted, then trusted", opts, async () => {
  const p = await remote.probe(host);
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.state, "new");
  assert.equal(p.key.type, "ED25519");
  assert.match(p.key.sha256, /^SHA256:/);
  const before = await remote.exec(host, auth, "echo hi");
  assert.equal(before.error, "not_trusted", "nothing connects before the key is trusted");
  const t = await remote.trust(host, p.key);
  assert.equal(t.ok, true);
  assert.equal((await remote.probe(host)).state, "same");
});

test("password login: commands, wrong password", opts, async () => {
  const r = await remote.exec(host, auth, "echo hello; id -un; exit 3");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.out, "hello\nnetadmin-test\n");
  assert.equal(r.code, 3);
  const bad = await remote.exec(host, { password: "wrong" }, "echo hi");
  assert.equal(bad.error, "auth_failed");
  assert.equal((await remote.exec(host, {}, "echo hi")).error, "password_needed");
});

test("this computer's own keys", opts, async () => {
  const p = await remote.probe(keys);
  await remote.trust(keys, p.key);
  const r = await remote.exec(keys, {}, "echo key-login");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.out.trim(), "key-login");
});

test("a changed host key stops the connection", opts, async () => {
  const st = remote.store.read();
  st[host.id].sha256 = "SHA256:somethingelse";
  st[host.id].blob = Buffer.from("not the key").toString("base64");
  remote.store.write(st);
  assert.equal((await remote.probe(host)).state, "changed");
  const r = await remote.exec(host, auth, "echo hi");
  assert.equal(r.ok, false);
  assert.equal(r.error, "key_changed");
  const p = await remote.probe(host);
  await remote.trust(host, p.key);
  assert.equal((await remote.exec(host, auth, "echo back")).out, "back\n");
});

test("files: list, upload, download, rename, folder, delete", opts, async () => {
  const home = "/home/netadmin-test/files";
  const ls = await remote.sftp(host, auth, { action: "ls", path: home });
  assert.equal(ls.ok, true, JSON.stringify(ls));
  assert.match(ls.text, /hello\.txt/);
  assert.match(ls.text, /sub dir/);
  const put = await remote.sftp(host, auth, { action: "put", path: `${home}/up "q".txt`, data: Buffer.from("uploaded\n").toString("base64") });
  assert.equal(put.ok, true, JSON.stringify(put));
  const get = await remote.sftp(host, auth, { action: "get", path: `${home}/up "q".txt` });
  assert.equal(Buffer.from(get.data, "base64").toString(), "uploaded\n");
  assert.equal((await remote.sftp(host, auth, { action: "rename", path: `${home}/up "q".txt`, to: `${home}/renamed.txt` })).ok, true);
  assert.equal((await remote.sftp(host, auth, { action: "mkdir", path: `${home}/new folder` })).ok, true);
  assert.equal((await remote.sftp(host, auth, { action: "rmdir", path: `${home}/new folder` })).ok, true);
  assert.equal((await remote.sftp(host, auth, { action: "rm", path: `${home}/renamed.txt` })).ok, true);
  assert.equal((await remote.sftp(host, auth, { action: "get", path: `${home}/renamed.txt` })).ok, false);
  assert.equal((await remote.sftp(host, auth, { action: "ls", path: "relative" })).error, "bad_path");
});

test("terminal: open, type, read, close", opts, async (t) => {
  const bad = await remote.shellOpen(host, { password: "wrong" }, 80, 24);
  assert.equal(bad.error, "auth_failed", "a wrong password is answered as such, so the page can ask again");
  const o = await remote.shellOpen(host, auth, 80, 24);
  assert.equal(o.ok, true, JSON.stringify(o));
  t.after(() => remote.shellClose(o.sid));
  let from = 0, text = "";
  const read = async (until) => {
    const end = Date.now() + 15000;
    while (Date.now() < end && !until.test(text)) {
      const e = await remote.shellEvents(o.sid, from, 2000);
      from = e.next;
      for (const x of e.events) if (x.type === "data") text += Buffer.from(x.data, "base64").toString();
      if (e.closed) break;
    }
    return until.test(text);
  };
  remote.shellInput(o.sid, Buffer.from("echo $((6*7))-term; echo \"T=$TERM\"; tput cols\r").toString("base64"));
  assert.ok(await read(/42-term/), text);
  assert.ok(await read(/T=xterm-256color/), "the host was told the terminal type: " + text);
  assert.ok(await read(/\n80\r?\n/), "the shell was told the terminal's width: " + text);
  remote.shellInput(o.sid, Buffer.from("exit\r").toString("base64"));
  const end = Date.now() + 10000;
  let closed = false;
  while (!closed && Date.now() < end) { const e = await remote.shellEvents(o.sid, from, 1000); from = e.next; closed = e.closed; }
  assert.ok(closed);
  rmSync(dir, { recursive: true, force: true });
});
