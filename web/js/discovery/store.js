// The most recent discovery result, kept in this browser or app only
// (localStorage). Nothing is sent anywhere.
const KEY = "netadmin.discovery.last.v1";

export function loadLast() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    return v && Array.isArray(v.devices) ? v : null;
  } catch {
    return null;
  }
}

export function saveLast(state, source) {
  const v = {
    savedAt: Date.now(),
    source,
    range: state.range,
    phase: state.phase,
    elapsedMs: state.elapsedMs,
    total: state.total,
    probed: state.probed,
    found: state.found,
    platform: state.platform,
    network: state.network,
    methods: state.methods,
    devices: state.devices,
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
    return v;
  } catch {
    return null;
  }
}

export function clearLast() {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}
