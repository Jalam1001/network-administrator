// Sample Discovery results for the v0.5.0 Topology mock-ups. Made-up
// addresses and names; the real app uses the user's own scan results.
const wifi = (devices, finishedAt) => ({
  phase: "complete", range: "192.168.1.0/24", finishedAt, platform: "Android 16 (API 36)",
  network: { id: "wlan0|192.168.1.0/24", label: "Wi-Fi · wlan0 · 192.168.1.0/24", interface: "wlan0", ipv4: "192.168.1.37",
    prefixLength: 24, subnet: "192.168.1.0/24", gateway: "192.168.1.1", transport: "Wi-Fi" },
  devices,
});
const vpn = (finishedAt) => ({
  phase: "complete", range: "10.8.0.0/24", finishedAt,
  network: { id: "tun0|10.8.0.0/24", label: "VPN · tun0 · 10.8.0.0/24", interface: "tun0", ipv4: "10.8.0.2", prefixLength: 24, subnet: "10.8.0.0/24", transport: "VPN" },
  devices: [
    { ip: "10.8.0.1", reachability: "reachable", method: "TCP port 443 open", rttMs: 38 },
    { ip: "10.8.0.2", reachability: "reachable", method: "isReachable", isSelf: true, rttMs: 0 },
    { ip: "10.8.0.5", reachability: "reachable", method: "TCP port 22 open", rttMs: 41, names: [{ name: "homelab-pi", source: "Reverse DNS" }] },
  ],
});
const base = [
  { ip: "192.168.1.1", reachability: "reachable", method: "TCP port 80 open", rttMs: 3, isGateway: true, names: [{ name: "router.lan", source: "Reverse DNS" }] },
  { ip: "192.168.1.37", reachability: "reachable", method: "isReachable", isSelf: true, rttMs: 0 },
  { ip: "192.168.1.20", reachability: "reachable", method: "TCP port 445 open", rttMs: 6, names: [{ name: "OFFICE-PC", source: "NetBIOS" }], mac: "3c:52:82:1a:44:09", macSource: "NetBIOS node status" },
  { ip: "192.168.1.23", reachability: "mdns_only", method: "Answered mDNS only", names: [{ name: "printer.local", source: "mDNS" }], services: ["_ipp._tcp", "_printer._tcp"] },
  { ip: "192.168.1.31", reachability: "reachable", method: "TCP port 22 open", rttMs: 9, names: [{ name: "nas.lan", source: "Reverse DNS" }] },
  { ip: "192.168.1.44", reachability: "reachable", method: "TCP port 8008 open", rttMs: 14, names: [{ name: "living-room-tv.lan", source: "Reverse DNS" }], services: ["_googlecast._tcp"] },
  { ip: "192.168.1.52", reachability: "reachable", method: "ICMP echo reply", rttMs: 21 },
  { ip: "192.168.1.60", reachability: "not_responding", method: "No answer to any probe during refresh", names: [{ name: "old-laptop.lan", source: "Reverse DNS" }] },
];
// Latest scan, 29 December 2026 18:10 UTC.
export const latest = [wifi(base, Date.UTC(2026, 11, 29, 18, 10)), vpn(Date.UTC(2026, 11, 29, 18, 11))];
// Saved snapshot "Home, Monday", 28 December 2026 20:05 UTC, for the comparison.
export const before = [wifi(base.filter((d) => d.ip !== "192.168.1.52").map((d) =>
  d.ip === "192.168.1.60" ? { ...d, reachability: "reachable", method: "TCP port 22 open", rttMs: 11 }
  : d.ip === "192.168.1.31" ? { ...d, names: [{ name: "nas-old.lan", source: "Reverse DNS" }] } : d)
  .concat([{ ip: "192.168.1.70", reachability: "reachable", method: "TCP port 80 open", rttMs: 12, names: [{ name: "camera-porch.lan", source: "Reverse DNS" }] }]),
  Date.UTC(2026, 11, 28, 20, 5))];
