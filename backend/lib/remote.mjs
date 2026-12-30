// Remote Administration (v0.8.0) for the local agent on a computer. The
// agent has no SSH library and keeps no passwords: it runs the computer's own
// OpenSSH programs (ssh, sftp, ssh-keyscan) with the SSH keys already on the
// computer, or with a password the page sends for one connection, handed to
// ssh through a short-lived SSH_ASKPASS helper and never written down.
//
// Host keys: the agent keeps the keys you trusted (not secret) in
// ~/.netadmin-agent/known-hosts.json, one per saved host, and connects with
// StrictHostKeyChecking=yes against exactly that key. A host that shows any
// other key is refused before a password or key is used.
//
// Targets: private, link-local and loopback IPv4 addresses only, like every
// other module.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync, existsSync, chmodSync, renameSync } from "node:fs";
import { homedir, tmpdir, platform } from "node:os";
import { join } from "node:path";
import { parseIpv4, isLocal } from "./host.mjs";

const WIN = platform() === "win32";
export const MAX_FILE = 16 * 1024 * 1024;
const NULL_FILE = WIN ? "NUL" : "/dev/null";
const PREFERRED = ["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", "rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"];

/** Key type as the screen shows it. */
export function keyType(alg) {
  if (alg === "ssh-ed25519") return "ED25519";
  if (alg.startsWith("ecdsa-")) return "ECDSA";
  if (alg.includes("rsa")) return "RSA";
  return alg.toUpperCase();
}

/** OpenSSH's fingerprint: SHA256 of the key blob, base64 without padding. */
export function fingerprint(b64) {
  return "SHA256:" + createHash("sha256").update(Buffer.from(b64, "base64")).digest("base64").replace(/=+$/, "");
}

export class RemoteStore {
  constructor(dir = process.env.NETADMIN_AGENT_HOME ?? join(homedir(), ".netadmin-agent")) {
    this.dir = dir;
    this.file = join(dir, "known-hosts.json");
  }
  read() {
    try { const v = JSON.parse(readFileSync(this.file, "utf8")); return v && typeof v === "object" ? v : {}; } catch { return {}; }
  }
  write(v) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(v, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
  /** The trusted key of a saved host, if its address and port are the ones it was trusted for. */
  trusted(h) {
    const k = this.read()[h.id];
    return k && k.address === h.address && Number(k.port) === Number(h.port) ? k : null;
  }
  trust(h, key) {
    const all = this.read();
    all[h.id] = { address: h.address, port: Number(h.port), alg: key.alg, type: key.type, sha256: key.sha256, blob: key.blob, trustedAt: Date.now() };
    this.write(all);
    return all[h.id];
  }
  forget(id) {
    const all = this.read();
    delete all[id];
    this.write(all);
  }
}

/** Check a host the page sends: id, local IPv4 address, port, user name. Returns an error code or null. */
export function checkHost(h) {
  if (!h || typeof h !== "object") return "bad_host";
  if (typeof h.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(h.id)) return "bad_host";
  const ip = parseIpv4(String(h.address ?? ""));
  if (ip === null || !isLocal(ip)) return "not_local";
  const port = Number(h.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "bad_port";
  if (!/^[A-Za-z0-9._@$\\-]{1,32}$/.test(String(h.user ?? "")) || String(h.user).startsWith("-")) return "bad_user";
  return null;
}

function run(cmd, args, { env, input, timeoutMs = 20000, maxBytes = MAX_FILE * 2 } = {}) {
  return new Promise((resolve) => {
    let out = [], err = [], size = 0, done = false;
    let p;
    try {
      p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      return resolve({ code: -1, out: Buffer.alloc(0), err: String(e.message ?? e), missing: true });
    }
    const finish = (r) => { if (!done) { done = true; clearTimeout(t); resolve(r); } };
    const t = setTimeout(() => { p.kill("SIGKILL"); finish({ code: -1, out: Buffer.concat(out), err: Buffer.concat(err).toString(), timedOut: true }); }, timeoutMs);
    p.on("error", (e) => finish({ code: -1, out: Buffer.alloc(0), err: String(e.message ?? e), missing: e.code === "ENOENT" }));
    p.stdout.on("data", (c) => { size += c.length; if (size <= maxBytes) out.push(c); });
    p.stderr.on("data", (c) => { if (err.length < 200) err.push(c); });
    p.on("close", (code) => finish({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString(), tooBig: size > maxBytes }));
    p.stdin.on("error", () => {});
    if (input != null) p.stdin.end(input); else p.stdin.end();
  });
}

/** What went wrong, from ssh's or sftp's own words. */
export function sshError(text, r = {}) {
  const t = String(text);
  if (r.missing) return "no_ssh";
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|host key .* mismatch|No .* host key is known/i.test(t)) return "key_changed";
  if (/Permission denied|Authentication failed|Too many authentication failures/i.test(t)) return "auth_failed";
  if (/Connection refused/i.test(t)) return "refused";
  if (/timed out|No route to host|Network is unreachable|Could not resolve|Connection reset|Connection closed/i.test(t) || r.timedOut) return "no_answer";
  return "failed";
}

/** The keys a host shows (ssh-keyscan), the strongest first. */
export async function scanKeys(h) {
  const r = await run("ssh-keyscan", ["-T", "6", "-p", String(h.port), "-t", "ed25519,ecdsa,rsa", h.address], { timeoutMs: 15000 });
  if (r.missing) return { ok: false, error: "no_ssh" };
  const keys = [];
  for (const line of r.out.toString().split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [, alg, blob] = line.trim().split(/\s+/);
    if (!alg || !blob || !/^[A-Za-z0-9+/=]+$/.test(blob)) continue;
    keys.push({ alg, blob, type: keyType(alg), sha256: fingerprint(blob) });
  }
  keys.sort((a, b) => PREFERRED.indexOf(a.alg) - PREFERRED.indexOf(b.alg));
  if (!keys.length) return { ok: false, error: sshError(r.err, r) === "failed" ? "no_answer" : sshError(r.err, r) };
  return { ok: true, key: keys[0], keys };
}

/**
 * Everything ssh and sftp need for one connection: options that trust exactly
 * the saved key, and the login. Returns {args, env, cleanup} or {error}.
 */
function connection(store, h, auth = {}) {
  const k = store.trusted(h);
  if (!k) return { error: "not_trusted" };
  const dir = mkdtempSync(join(tmpdir(), "netadmin-ssh-"));
  const known = join(dir, "known_hosts");
  const name = Number(h.port) === 22 ? h.address : `[${h.address}]:${h.port}`;
  writeFileSync(known, `${name} ${k.alg} ${k.blob}\n`, { mode: 0o600 });
  const algs = k.alg === "ssh-rsa" ? "rsa-sha2-512,rsa-sha2-256,ssh-rsa" : k.alg;
  const opts = ["-F", "none", "-o", `UserKnownHostsFile=${known}`, "-o", `GlobalKnownHostsFile=${NULL_FILE}`, "-o", "StrictHostKeyChecking=yes",
    "-o", `HostKeyAlgorithms=${algs}`, "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "LogLevel=ERROR",
    "-o", "UpdateHostKeys=no", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes"];
  const env = {};
  if (h.login === "password") {
    if (typeof auth.password !== "string" || !auth.password) { rmSync(dir, { recursive: true, force: true }); return { error: "password_needed" }; }
    const helper = join(dir, WIN ? "askpass.cmd" : "askpass.sh");
    // The helper prints the password from its environment; the password is never written to disk.
    writeFileSync(helper, WIN ? "@echo off\r\nsetlocal EnableDelayedExpansion\r\necho(!NETADMIN_PW!\r\n" : "#!/bin/sh\nprintf '%s\\n' \"$NETADMIN_PW\"\n", { mode: 0o700 });
    if (!WIN) chmodSync(helper, 0o700);
    Object.assign(env, { SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY || ":0", NETADMIN_PW: auth.password });
    // BatchMode=no first, because sftp -b asks ssh for batch mode, which would refuse the password helper (ssh takes the first value given).
    opts.push("-o", "BatchMode=no", "-o", "PreferredAuthentications=password,keyboard-interactive", "-o", "PubkeyAuthentication=no", "-o", "NumberOfPasswordPrompts=1", "-o", "IdentitiesOnly=yes");
  } else {
    opts.push("-o", "BatchMode=yes", "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no", "-o", "PreferredAuthentications=publickey");
  }
  return { opts, env, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** sftp batch-file quoting: double quotes, with backslash escapes. */
const q = (p) => `"${String(p).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const remotePath = (p) => typeof p === "string" && p.startsWith("/") && p.length <= 4096 && !/[\0\r\n]/.test(p);

export class Remote {
  constructor(store = new RemoteStore()) {
    this.store = store;
    this.shells = new Map();
    this.next = 1;
  }

  where() {
    return { via: "agent", secrets: "none", canRemember: false, keys: [], logins: ["agentKeys", "password"], maxFile: MAX_FILE };
  }

  async probe(h) {
    const bad = checkHost(h);
    if (bad) return { ok: false, error: bad };
    const s = await scanKeys(h);
    if (!s.ok) return s;
    const t = this.store.trusted(h);
    let state = "new";
    if (t) state = s.keys.some((k) => k.alg === t.alg && k.sha256 === t.sha256) ? "same" : "changed";
    const key = state === "same" ? s.keys.find((k) => k.sha256 === t.sha256) : s.key;
    return { ok: true, state, key: { type: key.type, alg: key.alg, sha256: key.sha256 }, trusted: t ? { type: t.type, sha256: t.sha256, trustedAt: t.trustedAt } : null };
  }

  /** Trust the key the host shows now, if it is the one the page showed the user. */
  async trust(h, shown) {
    const bad = checkHost(h);
    if (bad) return { ok: false, error: bad };
    const s = await scanKeys(h);
    if (!s.ok) return s;
    const k = s.keys.find((x) => x.sha256 === shown?.sha256 && x.alg === shown?.alg);
    if (!k) return { ok: false, error: "key_changed" };
    const t = this.store.trust(h, k);
    return { ok: true, key: { type: t.type, alg: t.alg, sha256: t.sha256, trustedAt: t.trustedAt } };
  }

  forget(id) {
    if (typeof id === "string") this.store.forget(id);
    return { ok: true };
  }

  async exec(h, auth, command, timeoutMs = 30000) {
    const bad = checkHost(h);
    if (bad) return { ok: false, error: bad };
    if (typeof command !== "string" || !command.trim() || command.length > 4000) return { ok: false, error: "bad_command" };
    const c = connection(this.store, h, auth);
    if (c.error) return { ok: false, error: c.error };
    const t0 = Date.now();
    try {
      const r = await run("ssh", [...c.opts, "-T", "-p", String(h.port), "-l", h.user, h.address, "--", command], { env: c.env, timeoutMs: Math.min(Math.max(timeoutMs, 1000), 120000), maxBytes: 2_000_000 });
      const ms = Date.now() - t0;
      if (r.code === 255 || r.missing || (r.timedOut && !r.out.length)) return { ok: false, error: sshError(r.err, r), detail: r.err.slice(0, 400) };
      return { ok: true, code: r.timedOut ? null : r.code, out: r.out.toString("utf8"), err: r.err.slice(0, 4000), ms, timedOut: !!r.timedOut, truncated: !!r.tooBig };
    } finally { c.cleanup(); }
  }

  async sftp(h, auth, req) {
    const bad = checkHost(h);
    if (bad) return { ok: false, error: bad };
    const { action, path, to, data } = req ?? {};
    if (!remotePath(path) || (to !== undefined && !remotePath(to))) return { ok: false, error: "bad_path" };
    const c = connection(this.store, h, auth);
    if (c.error) return { ok: false, error: c.error };
    const dir = mkdtempSync(join(tmpdir(), "netadmin-sftp-"));
    const local = join(dir, "file");
    try {
      let batch;
      switch (action) {
        case "ls": batch = `cd ${q(path)}\nls -la\n`; break;
        case "mkdir": batch = `mkdir ${q(path)}\n`; break;
        case "rename": batch = `rename ${q(path)} ${q(to)}\n`; break;
        case "rm": batch = `rm ${q(path)}\n`; break;
        case "rmdir": batch = `rmdir ${q(path)}\n`; break;
        case "get": batch = `get ${q(path)} ${q(local)}\n`; break;
        case "put": {
          const b = Buffer.from(String(data ?? ""), "base64");
          if (b.length > MAX_FILE) return { ok: false, error: "too_large" };
          writeFileSync(local, b, { mode: 0o600 });
          batch = `put ${q(local)} ${q(path)}\n`;
          break;
        }
        default: return { ok: false, error: "bad_action" };
      }
      const r = await run("sftp", [...c.opts, "-q", "-b", "-", "-P", String(h.port), `${h.user}@${h.address}`], { env: c.env, input: batch, timeoutMs: 120000, maxBytes: 4_000_000 });
      if (r.code !== 0) {
        const e = sshError(r.err, r);
        if (e === "failed") {
          if (/No such file|not found/i.test(r.err)) return { ok: false, error: "not_found", detail: r.err.slice(0, 300) };
          if (/Permission denied/i.test(r.err) && !/publickey|password/i.test(r.err)) return { ok: false, error: "denied", detail: r.err.slice(0, 300) };
          if (/Failure|exists/i.test(r.err)) return { ok: false, error: "failed", detail: r.err.slice(0, 300) };
        }
        return { ok: false, error: e, detail: r.err.slice(0, 300) };
      }
      if (action === "ls") return { ok: true, text: r.out.toString("utf8").split(/\r?\n/).filter((l) => !/^sftp>/.test(l)).join("\n") };
      if (action === "get") {
        if (!existsSync(local)) return { ok: false, error: "not_found" };
        const b = readFileSync(local);
        if (b.length > MAX_FILE) return { ok: false, error: "too_large" };
        return { ok: true, data: b.toString("base64"), bytes: b.length };
      }
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); c.cleanup(); }
  }

  /**
   * A terminal: ssh -tt, so the host gives it a terminal of its own. Events go to onEvent({type, ...}).
   * Answers once the host has signed us in (its first output) or refused, so a wrong password is
   * reported like any other call and the page can ask again.
   */
  async shellOpen(h, auth, cols, rows, onEvent, waitMs = 20000) {
    const r = this.shellStart(h, auth, cols, rows, onEvent);
    if (!r.ok) return r;
    const s = this.shells.get(r.sid);
    const end = Date.now() + waitMs;
    while (!s.sent && !s.closed && Date.now() < end) await new Promise((res) => { s.ready = res; setTimeout(res, 250); });
    s.ready = null;
    if (s.closed && !s.sent) {
      const last = s.events[s.events.length - 1];
      this.shells.delete(r.sid);
      return { ok: false, error: last?.error ?? "failed", detail: last?.detail };
    }
    return r;
  }

  shellStart(h, auth, cols, rows, onEvent) {
    const bad = checkHost(h);
    if (bad) return { ok: false, error: bad };
    const c = connection(this.store, h, auth);
    if (c.error) return { ok: false, error: c.error };
    const C = Math.min(Math.max(Number(cols) || 80, 20), 300), R = Math.min(Math.max(Number(rows) || 24, 5), 120);
    // ssh cannot pass the window size without a terminal on this side, so the shell is told it.
    // TERM is the screen the page draws (core/src/term.rs), whatever this computer's own terminal is.
    const start = `stty cols ${C} rows ${R} 2>/dev/null; exec "\${SHELL:-/bin/sh}" -l`;
    let p;
    try {
      p = spawn("ssh", [...c.opts, "-tt", "-p", String(h.port), "-l", h.user, h.address, "--", start], { env: { ...process.env, ...c.env, TERM: "xterm-256color" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (e) { c.cleanup(); return { ok: false, error: "no_ssh" }; }
    const sid = `s${this.next++}${randomBytes(6).toString("hex")}`;
    let err = "";
    const s = { p, events: [], wake: null, closed: false, started: Date.now(), sent: false };
    const push = (e) => { s.events.push(e); if (s.events.length > 4000) s.events.splice(0, s.events.length - 4000); onEvent?.(e); s.wake?.(); s.ready?.(); };
    p.stdout.on("data", (b) => { s.sent = true; push({ type: "data", data: b.toString("base64") }); });
    p.stderr.on("data", (b) => { err += b.toString(); if (err.length > 4000) err = err.slice(-4000); if (s.sent) push({ type: "data", data: b.toString("base64") }); });
    p.on("error", () => {});
    p.on("close", (code) => {
      c.cleanup();
      s.closed = true;
      const error = code === 255 && !s.sent ? sshError(err) : null;
      push({ type: "closed", code, error, detail: error ? err.slice(0, 300) : undefined });
      setTimeout(() => this.shells.delete(sid), 60000);
    });
    p.stdin.on("error", () => {});
    this.shells.set(sid, s);
    return { ok: true, sid };
  }

  shellInput(sid, data) {
    const s = this.shells.get(sid);
    if (!s || s.closed) return { ok: false, error: "closed" };
    const b = Buffer.from(String(data ?? ""), "base64");
    if (b.length > 65536) return { ok: false, error: "too_large" };
    s.p.stdin.write(b);
    return { ok: true };
  }

  shellClose(sid) {
    const s = this.shells.get(sid);
    if (s && !s.closed) s.p.kill();
    return { ok: true };
  }

  /** Events of a shell after index `from` (waits up to waitMs for the first one). */
  async shellEvents(sid, from = 0, waitMs = 25000) {
    const s = this.shells.get(sid);
    if (!s) return { ok: false, error: "closed" };
    if (s.events.length <= from && !s.closed) await new Promise((r) => { s.wake = r; setTimeout(r, waitMs); });
    s.wake = null;
    return { ok: true, events: s.events.slice(from), next: s.events.length, closed: s.closed };
  }

  /** One call per request from the page: POST /api/remote {op, ...}. */
  async call(b) {
    switch (b?.op) {
      case "where": return { ok: true, ...this.where() };
      case "probe": return this.probe(b.host);
      case "trust": return this.trust(b.host, b.key);
      case "forget": return this.forget(b.hostId);
      case "exec": return this.exec(b.host, b.auth, b.command, b.timeoutMs);
      case "sftp": return this.sftp(b.host, b.auth, b);
      case "shellOpen": return this.shellOpen(b.host, b.auth, b.cols, b.rows);
      case "shellInput": return this.shellInput(b.sid, b.data);
      case "shellResize": return { ok: true, note: "not_supported" };
      case "shellClose": return this.shellClose(b.sid);
      case "shellEvents": return this.shellEvents(b.sid, Number(b.from) || 0, Math.min(Number(b.waitMs) || 25000, 25000));
      default: return { ok: false, error: "bad_op" };
    }
  }
}
