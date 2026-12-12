// Module registry. Every module in v0.1 is a placeholder: `implemented` is
// false for all of them and the UI says so. Icons are inline SVG (24x24,
// stroke-based) so there are no icon-font or image dependencies.

const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" ` +
  `stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const ICONS = {
  discovery: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/><circle cx="11" cy="11" r="1.5" fill="currentColor"/><path d="M7.5 11a3.5 3.5 0 0 1 3.5-3.5"/>'),
  topology: svg('<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M10.8 7.2 6.2 16.8M13.2 7.2l4.6 9.6M7.5 19h9"/>'),
  inventory: svg('<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/>'),
  diagnostics: svg('<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>'),
  remote: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 10 3 2.5L7 15M12.5 15H17"/>'),
  services: svg('<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.5 2.5L16 9.5"/>'),
  resources: svg('<rect x="6" y="6" width="12" height="12" rx="1.5"/><rect x="9.5" y="9.5" width="5" height="5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>'),
  vpn: svg('<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.2 7.5 9.5 4.3-1.3 7.5-5 7.5-9.5V6z"/><rect x="9" y="11" width="6" height="5" rx="1"/><path d="M10.2 11V9.5a1.8 1.8 0 0 1 3.6 0V11"/>'),
  settings: svg('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>'),
  home: svg('<path d="m3 11 9-7 9 7"/><path d="M5 10v10h14V10"/>'),
  status: svg('<path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="5"/>'),
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
};

export const MODULES = [
  {
    id: "discovery",
    title: "Network Discovery",
    summary: "Find hosts and services on local networks.",
    planned: [
      "Enumerate interfaces and subnets on the current device",
      "Host discovery (ARP, ICMP, mDNS/DNS-SD, SSDP where the platform allows)",
      "Port and service detection with explicit user consent per scan",
    ],
  },
  {
    id: "topology",
    title: "Network Topology",
    summary: "Map how discovered devices connect.",
    planned: [
      "Graph view built from discovery and inventory data",
      "Gateway, switch and subnet grouping",
      "Export to plain text and Graphviz DOT",
    ],
  },
  {
    id: "inventory",
    title: "Device Inventory",
    summary: "Keep a record of known devices.",
    planned: [
      "Local device database with names, MAC/IP history and notes",
      "Import from discovery results and manual entry",
      "Export and import as JSON or CSV",
    ],
  },
  {
    id: "diagnostics",
    title: "Network Diagnostics",
    summary: "Troubleshoot connectivity.",
    planned: [
      "DNS lookup, HTTP(S) reachability and latency checks",
      "Ping and traceroute where the platform permits raw or ICMP sockets",
      "Subnet calculator and packet checksum tools built on the WASM core",
    ],
  },
  {
    id: "remote",
    title: "Remote Administration",
    summary: "Manage hosts over secure channels.",
    planned: [
      "SSH sessions to saved hosts",
      "Saved command snippets",
      "Credentials kept in the platform keystore, never in plain storage",
    ],
  },
  {
    id: "services",
    title: "Service Monitoring",
    summary: "Watch the health of network services.",
    planned: [
      "Scheduled TCP, HTTP and DNS checks",
      "Uptime history and alert thresholds",
      "Local notifications on state changes",
    ],
  },
  {
    id: "resources",
    title: "Resource Monitoring",
    summary: "Track CPU, memory, disk and bandwidth.",
    planned: [
      "Metrics from this device",
      "Metrics from remote hosts via agents or standard exporters",
      "Simple time-series charts",
    ],
  },
  {
    id: "vpn",
    title: "VPN Management",
    summary: "Manage VPN profiles and tunnels.",
    planned: [
      "WireGuard profile import, export and QR codes",
      "Tunnel status where the platform exposes it",
      "Key generation in the WASM core",
    ],
  },
  {
    id: "settings",
    title: "Settings",
    summary: "Application preferences.",
    planned: [
      "Theme and text size",
      "Data export, import and reset",
      "Per-module permissions overview",
    ],
  },
];

for (const m of MODULES) m.implemented = false;
