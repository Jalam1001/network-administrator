Network Administrator v0.4.0: one WASM core and one web app for Android, the browser and the computer.

This is Phase 1 of MASTER_PRD.md. The app is WASM-first again: a Rust core compiled to WebAssembly plans every scan and builds every result, and the same web app is the interface everywhere. The Android app is a thin host around the system WebView, the web app runs from GitHub Pages and installs as a PWA, and the local agent lets a browser on a computer scan that computer's networks.

Network Discovery keeps everything v0.3.0 did (network details, ICMP, TCP and mDNS probes, hostnames from reverse DNS, mDNS and NetBIOS, MAC addresses where they can be read, Start, Stop, Refresh, range checks, the permission box, saved results). New: a drop-down to pick which network to scan, one saved result per network, reverse DNS asked directly of the network's DNS servers, and a redesigned high-contrast interface with a menu, a module list on wide screens, and Light, Dark and System themes. The other eight modules are marked Planned with their release; Network Topology comes next, in v0.5.0.

Scanning from a browser: the Android app includes the Network Administrator Server. On the phone, the web page's Start the server button (or the server's own icon) starts it and the page connects by itself. For other devices on the network, turn on Allow other devices in the app's menu (off by default): the app shows the phone's address and a pairing code; the web app on a computer or another phone connects over https after pairing. The certificate is made on the phone, so each browser warns once before you choose to proceed.

Files:

network-administrator-v0.4.0.apk: the Android app. Android 13 or later is the supported target (installs on 8.0+); needs a current Android System WebView. Installs over v0.1.0 to v0.3.0 (same app id and signing key) and carries over the v0.3.0 saved result. The only runtime permission is notifications, asked once for the server's notification with Stop. No root. Scan only networks you administer or have permission to scan. Signed with a public development key; see README, Signing.

network-administrator-web-v0.4.0.zip: the web app, the same files served at https://jalam1001.github.io/network-administrator/app/.

network-administrator-agent-v0.4.0.zip: the local agent for Windows, Linux, WSL2 and macOS. Needs Node 18 or newer; run `node netadmin-agent.mjs serve` and connect from the web app, or `node netadmin-agent.mjs scan`.

netadmin-core-v0.4.0.wasm: the WASM core on its own (the same file is inside the APK and the web app).

Limitations and how each value is obtained: docs/DISCOVERY.md. Physical-device steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.4.0.md.
