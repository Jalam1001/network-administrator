// The nine module categories, numbered as in every earlier release. v0.4.0
// implements module 1; the others are placeholders with their planned scope.
export const MODULES = [
  { id: "discovery", n: 1, title: "Network Discovery", summary: "Find devices on networks you administer.", implemented: true },
  { id: "topology", n: 2, title: "Network Topology", summary: "Map how discovered devices relate.", release: "v0.5.0", planned: [
    "Map of this device, the gateway and discovered devices, grouped by network and subnet",
    "Zoom, pan, device details, saved snapshots and comparison",
    "Export as SVG, JSON and HTML; verified and inferred relationships kept apart"] },
  { id: "inventory", n: 3, title: "Device Inventory", summary: "Keep a record of known devices.", release: "v0.6.0", planned: [
    "Device records with names, MAC and IP history, first and last seen, labels and notes",
    "Search, filters, new-device detection", "Export as CSV, JSON and HTML"] },
  { id: "diagnostics", n: 4, title: "Network Diagnostics", summary: "Troubleshoot connectivity.", release: "v0.7.0", planned: [
    "Ping, latency, packet loss and traceroute where the platform allows",
    "DNS, gateway, TCP and internet checks", "Local throughput tests and saved reports"] },
  { id: "remote", n: 5, title: "Remote Administration", summary: "Manage hosts over secure channels.", release: "v0.8.0", planned: [
    "SSH sessions and SFTP with host-key checks", "Saved profiles and commands, connection history",
    "Credentials kept encrypted, never in plain storage"] },
  { id: "services", n: 6, title: "Service Monitoring", summary: "Watch the health of network services.", release: "v0.9.0", planned: [
    "HTTP, HTTPS, TCP, SSH and DNS checks at set intervals", "Response time and uptime history", "Local notifications"] },
  { id: "resources", n: 7, title: "Resource Monitoring", summary: "CPU, memory, disk and bandwidth.", release: "v0.10.0", planned: [
    "Metrics from this device and from authorized hosts", "History, graphs and thresholds", "Nothing shown that a host does not report"] },
  { id: "vpn", n: 8, title: "VPN Management", summary: "VPN interfaces, peers and tunnels.", release: "v0.11.0", planned: [
    "NetBird and WireGuard interfaces and reachable peers", "Peer status and latency, routes where visible", "VPN diagnostics and profiles"] },
  { id: "settings", n: 9, title: "Settings", summary: "Application preferences.", release: "v0.12.0", planned: [
    "Appearance, text size and scan parameters", "Backup, restore, import and export", "Permissions and data retention"] },
];
export const moduleById = (id) => MODULES.find((m) => m.id === id);
