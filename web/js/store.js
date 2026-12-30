// Results kept on this device only (browser localStorage, or the Android
// app's private WebView storage, which is excluded from backup). One saved
// scan per network, as v0.3.0 kept one saved scan.

const KEY = "netadmin.v1.scans";
const SETTINGS = "netadmin.v1.settings";
const IMPORTED = "netadmin.v1.importedV030";
const SNAPSHOTS = "netadmin.v1.snapshots";
const INVENTORY = "netadmin.v1.inventory";
const DIAGNOSTICS = "netadmin.v1.diagnostics";

function read(key, fallback) {
  try {
    const t = localStorage.getItem(key);
    return t ? JSON.parse(t) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // storage full or disabled (private browsing)
  }
}

export const store = {
  all() { return read(KEY, {}); },
  get(networkId) { return this.all()[networkId] ?? null; },
  /** Save a finished scan for its network. Returns the saved record or null. */
  save(networkId, snapshot, now = Date.now()) {
    const all = this.all();
    const saved = { ...snapshot, savedAt: now };
    all[networkId] = saved;
    if (!write(KEY, all)) return null;
    for (const f of this.onSave) { try { f(saved); } catch { /* a listener never stops a save */ } }
    return saved;
  },
  /** Called with every saved scan (Device Inventory keeps a record of each). */
  onSave: [],
  clear(networkId) {
    const all = this.all();
    delete all[networkId];
    write(KEY, all);
  },
  settings() { return { theme: "system", ...read(SETTINGS, {}) }; },
  setSettings(patch) { write(SETTINGS, { ...this.settings(), ...patch }); },
  importedV030() { return read(IMPORTED, false); },
  /** Saved Topology snapshots, newest first: {id, name, createdAt, scans}. */
  snapshots() { return read(SNAPSHOTS, []).sort((a, b) => b.createdAt - a.createdAt); },
  snapshot(id) { return this.snapshots().find((x) => x.id === id) ?? null; },
  /** Keep a snapshot of the given scans. Returns it, or null if storage is full. */
  addSnapshot(name, scans, now = Date.now()) {
    const s = { id: `s${now.toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`, name, createdAt: now, scans };
    return write(SNAPSHOTS, [s, ...this.snapshots()]) ? s : null;
  },
  deleteSnapshot(id) { write(SNAPSHOTS, this.snapshots().filter((x) => x.id !== id)); },
  markImportedV030() { write(IMPORTED, true); },
  /** Device Inventory (v0.6.0): the core's record, or null before it is first built. */
  inventory() { return read(INVENTORY, null); },
  setInventory(inv) { return write(INVENTORY, inv); },
  clearInventory() { try { localStorage.removeItem(INVENTORY); } catch { /* storage disabled */ } },
  /** Network Diagnostics (v0.7.0): finished test results, newest first, at most 100. */
  diagnostics() { const r = read(DIAGNOSTICS, []); return Array.isArray(r) ? r : []; },
  setDiagnostics(runs) { return write(DIAGNOSTICS, runs.slice(0, 100)); },
};

/**
 * Carry over the result v0.3.0 saved in SQLite (Android only). The core
 * converts it; it is filed under the network whose default range matches,
 * otherwise under the default network.
 */
export async function importV030(core, host, networks) {
  if (host.kind !== "android" || store.importedV030()) return null;
  const saved = await host.legacy();
  store.markImportedV030();
  if (!saved) return null;
  const snap = core.call("scan.importV030", { saved });
  const match = networks.find((n) => n.suggestedRange && n.suggestedRange === snap.range) ?? networks.find((n) => n.isDefault) ?? networks[0];
  const id = match?.id ?? "v0.3.0";
  if (match && !snap.network) snap.network = match;
  if (store.get(id)) return null; // a newer result is already there
  store.save(id, snap, snap.savedAt ?? Date.now());
  return id;
}
