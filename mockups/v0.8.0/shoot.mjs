// Mock-up pictures for v0.8.0 Remote Administration, taken from the real web
// app (dist/) and the real WASM core. Hosts, files, command output and host
// keys are MADE-UP sample data put into the screen; no SSH connection is made.
// Usage: node mockups/v0.8.0/shoot.mjs OUT_DIR
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { latest, before } from "../../tests/js/topology-sample.mjs";

const OUT = process.argv[2] ?? "shots";
mkdirSync(OUT, { recursive: true });
const server = spawn(process.execPath, ["tests/ui/serve.mjs", "dist", "8092"], { stdio: "inherit" });
await new Promise((r) => setTimeout(r, 800));
const BASE = "http://localhost:8092/";
const browser = await chromium.launch();

async function until(p, fn, timeout = 30000, arg = null) {
  const end = Date.now() + timeout;
  for (;;) {
    try { if (await p.evaluate(fn, arg)) return; } catch (e) { if (!/context was destroyed|navigat/i.test(e.message)) throw e; }
    if (Date.now() > end) throw new Error(`timed out: ${fn.toString().slice(0, 80)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The stand-in host, installed in the page: what it says about SSH (where, logins, keys) and a phone server menu. */
function installHost({ kind, lan }) {
  const a = window.__netadmin;
  const NOTE_PHONE = "Passwords and keys stay in the app on the phone, encrypted with Android's key store. This browser keeps only names, addresses and user names.";
  const keys = [{ id: "k1", name: "Phone key 1", type: "ED25519", publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB3k9QzX7mLqVt2Rw8yHn4sPdE6aJcKfT0uG1oZbNx5W netadmin-phone-key-1" }];
  const remote = kind === "android"
    ? { via: "direct", logins: [["password", "Password"], ["key", "SSH key on this phone"]], canRemember: true,
        rememberNote: "Kept encrypted with Android's key store on this phone. Never in exports. If unticked, it is asked each time.", keys,
        keyNote: "The private key never leaves this phone. It is encrypted with Android's key store.", askNote: "Used for this connection only." }
    : lan
      ? { via: "phone", options: [{ id: "phone", label: "Phone server at 192.168.1.37 (paired)" }, { id: "agent", label: "Computer agent on this computer (not running)" }],
          secretsNote: NOTE_PHONE, logins: [["password", "Password"], ["key", "SSH key on the phone"]], canRemember: true,
          rememberNote: "Kept encrypted on the phone, never in this browser.", keys, keyNote: "The private key stays on the phone. This browser never sees it.", askNote: "Sent to the phone server for this connection only." }
      : { via: "agent", options: [{ id: "agent", label: "Computer agent on this computer" }, { id: "phone", label: "Phone server (not paired)" }],
          secretsNote: "The agent keeps no passwords. It uses this computer's own ssh and sftp programs and the SSH keys already on it.",
          logins: [["agentKeys", "This computer's SSH keys"], ["password", "Password, asked each time"]], canRemember: false,
          noRememberNote: "The computer agent keeps no passwords, so you type it each time.", keys: [], keyNote: "",
          askNote: "Passed once to this computer's ssh program. Not kept by the agent or this browser." };
  const host = {
    kind, lan: !!lan, server: lan ? "android" : kind === "agent" ? "node" : undefined,
    base: lan ? "https://192.168.1.37:47124" : undefined, version: "0.8.0",
    label: lan ? "Web browser with a phone server on your network" : kind === "agent" ? "Web browser with the local agent" : "Android app",
    canScan: true,
    remote: { where: () => remote },
    async connect() { return host; },
    async hostInfo() {
      return { kind, platform: kind === "android" ? "Android 16 (sample)" : "Windows 10 (sample, local agent)", networks: [
        { interface: "wlan0", ipv4: kind === "android" ? "192.168.1.37" : "192.168.1.20", prefixLength: 24, gateway: "192.168.1.1", transport: "Wi-Fi", dns: ["9.9.9.9", "1.1.1.1"], isDefault: true }] };
    },
    run(actions, cb) { for (const x of actions) setTimeout(() => cb({ id: x.id, ok: false }), 50); },
    cancel() {},
    async saveFile() { return { ok: true }; },
    async legacy() { return null; },
    onNetworksChanged() {},
    async ask(what) {
      if (what === "server") return { server: { running: true, lanAllowed: true, sshAllowed: true, lanAddress: "192.168.1.37:47124", lanCode: "482 915", paired: 1,
        lanFingerprint: "3F:A9:12:7C:5E:0B:D4:81:9A:26:CC:E3:70:1F:B8:45:6D:92:0E:A7:33:C1:58:F4:2B:9D:E0:76:11:AF:64:C8" } };
      return {};
    },
  };
  a.host = host;
  return a.refreshNetworks();
}

const H = (min) => Date.UTC(2026, 11, 30, 14, 0) - min * 60000;
const SAMPLE = {
  hosts: [
    { id: "h-nas", name: "NAS", address: "192.168.1.31", port: 22, user: "admin", login: "key", keyId: "k1", remember: false,
      hostKey: { type: "ED25519", sha256: "SHA256:Xb9mO3qT7vR2kLw8sNf4yPz1cHd6uJ0eAiG5rQhK3tM", trustedAt: H(2880) }, lastConnected: H(12) },
    { id: "h-pi", name: "Raspberry Pi", address: "192.168.1.44", port: 22, user: "pi", login: "password", remember: true,
      hostKey: { type: "ED25519", sha256: "SHA256:p4Lk2Wq9ZtR7mNc1Vx8bYs3Hd5Gf0Ja6Ue2Ko9Ti4Ql", trustedAt: H(1500) }, lastConnected: H(300) },
    { id: "h-pc", name: "Office PC", address: "192.168.1.20", port: 22, user: "admin", login: "password", remember: false, hostKey: null, lastConnected: null },
  ],
  commands: [
    { id: "c-disk", name: "Disk use", command: "df -h" },
    { id: "c-up", name: "Uptime and load", command: "uptime" },
    { id: "c-who", name: "Who is logged in", command: "who" },
    { id: "c-ports", name: "Listening ports", command: "ss -tln" },
    { id: "c-nginx", name: "Restart web server", command: "sudo systemctl restart nginx" },
  ],
  history: [
    { at: H(12), hostId: "h-nas", what: "Terminal", ms: 540000, result: "Connected" },
    { at: H(20), hostId: "h-nas", what: "Command: Disk use", ms: 400, result: "Done, exit 0", detail: "df -h" },
    { at: H(26), hostId: "h-nas", what: "Files", ms: 180000, result: "Connected" },
    { at: H(95), hostId: "h-nas", what: "Terminal", ms: 0, result: "No answer" },
    { at: H(1440), hostId: "h-nas", what: "System", ms: 1200, result: "Connected" },
    { at: H(2880), hostId: "h-nas", what: "Terminal", ms: 60000, result: "Wrong password" },
  ],
};
const TERM = [
  [["admin@nas", "p"], [":", ""], ["~", "d"], ["$ ", ""], ["uptime", ""]],
  [[" 09:02:11 up 12 days,  3:41,  1 user,  load average: 0.08, 0.12, 0.10", ""]],
  [["admin@nas", "p"], [":", ""], ["~", "d"], ["$ ", ""], ["ls", ""]],
  [["backups", "d"], ["  ", ""], ["media", "d"], ["  ", ""], ["docker-compose.yml", ""], ["  ", ""], ["notes.txt", ""]],
  [["admin@nas", "p"], [":", ""], ["~", "d"], ["$ ", ""], ["df -h /srv", ""]],
  [["Filesystem      Size  Used Avail Use% Mounted on", ""]],
  [["/dev/sda1       3.6T  2.1T  1.4T  61% /srv", ""]],
  [["admin@nas", "p"], [":", ""], ["~", "d"], ["$ ", ""], ["systemctl status smbd --no-pager | head -3", ""]],
  [["● ", "p"], ["smbd.service - Samba SMB Daemon", ""]],
  [["     Loaded: loaded (/lib/systemd/system/smbd.service; enabled)", ""]],
  [["     Active: ", ""], ["active (running)", "p"], [" since Wed 2026-12-18 05:21:30 EST", ""]],
  [["admin@nas", "p"], [":", ""], ["~", "d"], ["$ ", ""]],
];
const FILES = { path: "/home/admin", items: [
  { name: "backups", dir: true, date: "Dec 29, 11:04 PM", mode: "drwxr-x---" },
  { name: "media", dir: true, date: "Dec 12, 8:15 AM", mode: "drwxr-xr-x" },
  { name: "backup-old.tar.gz", size: "1.8 GB", date: "Nov 2, 3:00 AM", mode: "-rw-r-----" },
  { name: "docker-compose.yml", size: "2.4 KB", date: "Dec 20, 6:41 PM", mode: "-rw-r--r--" },
  { name: "notes.txt", size: "812 B", date: "Dec 30, 8:55 AM", mode: "-rw-------" },
] };
const SYS = { at: H(2), sections: [
  { title: "System", rows: [{ label: "Operating system", value: "Debian GNU/Linux 12 (bookworm)", source: "/etc/os-release" }, { label: "Host name", value: "nas", source: "uname -n" },
    { label: "Kernel", value: "Linux 6.1.0-28-amd64 x86_64", source: "uname -srm" }, { label: "Uptime", value: "12 days, 3 hours", source: "/proc/uptime" }] },
  { title: "CPU", rows: [{ label: "Model", value: "Intel Celeron N5105 @ 2.00GHz", source: "/proc/cpuinfo" }, { label: "Cores", value: "4", source: "/proc/cpuinfo" },
    { label: "Load", value: "0.08, 0.12, 0.10 (1, 5, 15 min)", source: "/proc/loadavg" }] },
  { title: "Memory", rows: [{ label: "Used", value: "3.1 GB of 7.6 GB (41%)", pct: 41, source: "/proc/meminfo" }, { label: "Swap", value: "0 B of 1.0 GB", pct: 0, source: "/proc/meminfo" }] },
  { title: "Disks", rows: [{ label: "/", value: "18 GB of 58 GB (31%)", pct: 31, source: "df -P" }, { label: "/srv", value: "2.1 TB of 3.6 TB (61%)", pct: 61, source: "df -P" },
    { label: "/backup", value: "1.7 TB of 1.8 TB (94%)", pct: 94, source: "df -P" }] },
  { title: "Temperature", rows: [{ label: "CPU", value: null, source: "not reported by this host" }] },
] };
const OUT_DF = "Filesystem      Size  Used Avail Use% Mounted on\n/dev/nvme0n1p2   58G   18G   38G  31% /\n/dev/sda1       3.6T  2.1T  1.4T  61% /srv\n/dev/sdb1       1.8T  1.7T  110G  94% /backup\ntmpfs           3.8G     0  3.8G   0% /dev/shm";

async function page(viewport, hostKind, dark = false) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: dark ? "dark" : "light", locale: "en-US", timezoneId: "America/New_York" });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => { console.log(`PAGE ERROR ${e.message}`); process.exitCode = 1; });
  await p.goto(BASE);
  await until(p, () => document.documentElement.dataset.ready === "1");
  await p.evaluate(({ latest, before, SAMPLE }) => {
    const core = window.__netadmin.core;
    const scans = {};
    for (const s of latest) scans[s.network.id] = { ...s, savedAt: s.finishedAt };
    localStorage.setItem("netadmin.v1.scans", JSON.stringify(scans));
    let inv = core.call("inv.merge", { inventory: null, scans: before, now: 1 }).inventory;
    inv = core.call("inv.merge", { inventory: inv, scans: latest, now: 2 }).inventory;
    const id = (ip) => inv.devices.find((d) => d.ip === ip).id;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.20"), label: "Office PC", kind: "auto", notes: "", now: Date.UTC(2026, 11, 29, 18, 20) }).inventory;
    inv = core.call("inv.edit", { inventory: inv, id: id("192.168.1.31"), label: "NAS", kind: "auto", notes: "", now: Date.UTC(2026, 11, 29, 18, 21) }).inventory;
    localStorage.setItem("netadmin.v1.inventory", JSON.stringify(inv));
    localStorage.setItem("netadmin.v1.remote", JSON.stringify(SAMPLE));
  }, { latest, before, SAMPLE });
  await p.evaluate(installHost, hostKind);
  return p;
}

const go = async (p, hash) => { await p.evaluate((h) => { location.hash = h; }, hash); await new Promise((r) => setTimeout(r, 300)); };
const wide = (p, name) => p.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest(".pop"))
  .slice(0, 5).map((e) => `${e.tagName}#${e.id}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`)).then((l) => l.length && console.log(`WIDE in ${name}: ${l.join(" | ")}`));
const shot = async (p, name, full = false) => { await wide(p, name); await new Promise((r) => setTimeout(r, 150)); return p.screenshot({ path: `${OUT}/${name}`, fullPage: full }).then(() => console.log(`SHOT ${name}`)); };
/** Put sample session data into the screen (connected NAS, its files, system, last output) and redraw. */
const fill = (p, extra = {}) => p.evaluate(async ({ TERM, FILES, SYS, OUT_DF, extra }) => {
  const m = await import(new URL("js/remote.js", location.href).href);
  const s = m.remoteState;
  s.conn["h-nas"] = { state: "connected", since: Date.now() };
  s.term["h-nas"] = { lines: TERM };
  s.files["h-nas"] = FILES;
  s.sys["h-nas"] = SYS;
  s.output["h-nas"] = { name: "Disk use", command: "df -h", code: 0, ms: 412, at: Date.UTC(2026, 11, 30, 13, 58), text: OUT_DF };
  Object.assign(s, extra);
  m.remoteRender();
}, { TERM, FILES, SYS, OUT_DF, extra });
const call = (p, fn, ...args) => p.evaluate(async ({ fn, args }) => {
  const m = await import(new URL("js/remote.js", location.href).href);
  const d = JSON.parse(localStorage.getItem("netadmin.v1.remote"));
  const host = (id) => d.hosts.find((h) => h.id === id);
  m[fn](...args.map((x) => (typeof x === "string" && x.startsWith("@") ? host(x.slice(1)) : x)), m.remoteState.where ?? undefined);
}, { fn, args });

try {
  const phone = { width: 412, height: 915 };
  const p = await page(phone, { kind: "android" });
  await go(p, "#/");
  await p.locator("#module-remote").scrollIntoViewIfNeeded();
  await shot(p, "01-dashboard.png");
  await go(p, "#/m/remote");
  await p.waitForSelector("#rm-hosts");
  await shot(p, "02-hosts.png");
  await p.click("#rm-sort");
  await shot(p, "03-sort-menu.png");
  await p.keyboard.press("Escape");
  await p.click("#rm-export");
  await shot(p, "04-export-menu.png");
  await p.keyboard.press("Escape");
  // Add host, from the Inventory record's Connect (SSH) button
  await go(p, "#/m/inventory");
  await p.waitForSelector(".inv-row");
  await p.click('.inv-row:has-text("Office PC")');
  await p.waitForSelector("#inv-remote");
  await shot(p, "05-inventory-connect.png");
  await go(p, "#/m/remote");
  await p.click("#rm-add");
  await p.selectOption("#fm-pick", "192.168.1.20");
  await p.fill("#fm-name", "Office PC");
  await p.fill("#fm-user", "admin");
  await p.evaluate(async () => { const m = await import(new URL("js/remote.js", location.href).href); Object.assign(m.remoteState.form, { name: "Office PC", user: "admin" }); });
  await shot(p, "06-add-host-password.png");
  await p.selectOption("#fm-login", "key");
  await shot(p, "07-add-host-key.png", true);
  await p.click("#fm-cancel");
  // First connection, then a changed key
  await call(p, "trustDialog", "@h-pc", { type: "ED25519", sha256: "SHA256:7Qe2Lr9Kd4Wm1Xs8Pv3Nb6Tz0Hc5Jy2Fa7Ug9Ri1Ok" });
  await shot(p, "08-first-connection.png");
  await p.keyboard.press("Escape");
  await call(p, "changedDialog", "@h-nas", { type: "ED25519", sha256: "SHA256:Mk3Tq8Zr1Yb6Vn0Xc4Wd9Ls2Pf7Ha5Je3Gu8Oi1Rt" });
  await shot(p, "09-key-changed.png");
  await p.keyboard.press("Escape");
  // The NAS, connected: the five tabs
  await p.click('[data-host="h-nas"]');
  await fill(p, { tab: "terminal" });
  await shot(p, "10-terminal.png");
  await p.click("#rm-host-menu");
  await shot(p, "11-host-menu.png");
  await p.keyboard.press("Escape");
  await p.click("#tab-files");
  await shot(p, "12-files.png");
  await p.click('[data-file="2"]');
  await shot(p, "13-file-menu.png");
  await p.click("#fl-delete");
  await shot(p, "14-delete-confirm.png");
  await p.keyboard.press("Escape");
  await p.click("#tab-system");
  await shot(p, "15-system.png", true);
  await p.click("#tab-commands");
  await shot(p, "16-commands.png", true);
  await p.click('[data-run="c-nginx"]');
  await shot(p, "17-command-confirm.png");
  await p.keyboard.press("Escape");
  await p.click("#tab-history");
  await shot(p, "18-history.png");
  // Phone server menu: the new switch
  await go(p, "#/");
  await p.click("#more-button");
  await new Promise((r) => setTimeout(r, 600));
  await shot(p, "19-phone-server-menu.png", true);
  // Another device's browser, paired with the phone server
  const l = await page(phone, { kind: "agent", lan: true });
  await go(l, "#/m/remote");
  await l.waitForSelector("#rm-hosts");
  await shot(l, "20-web-phone-server.png");
  // A computer with the local agent: its own keys, password asked each time
  const c = await page({ width: 1280, height: 860 }, { kind: "agent" });
  await go(c, "#/m/remote");
  await c.click("#rm-add");
  await c.selectOption("#fm-login", "password");
  await shot(c, "21-computer-agent.png");
  await c.evaluate(async () => {
    const m = await import(new URL("js/remote.js", location.href).href);
    const h = JSON.parse(localStorage.getItem("netadmin.v1.remote")).hosts.find((x) => x.id === "h-pi");
    m.passwordDialog(h, window.__netadmin.host.remote.where());
  });
  await shot(c, "22-computer-password.png");
  // Tablet: hosts beside the terminal
  const t = await page({ width: 1340, height: 800 }, { kind: "android" });
  await go(t, "#/m/remote");
  await t.click('[data-host="h-nas"]');
  await fill(t, { tab: "terminal" });
  await shot(t, "23-tablet.png");
  // Dark theme
  const d = await page(phone, { kind: "android" }, true);
  await go(d, "#/m/remote");
  await d.click('[data-host="h-nas"]');
  await fill(d, { tab: "system" });
  await shot(d, "24-system-dark.png", true);
} finally {
  await browser.close();
  server.kill();
}
