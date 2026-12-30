Network Administrator v0.7.0: Network Diagnostics, troubleshooting on your local network, with a real internet check.

This is Phase 4 of MASTER_PRD.md. The same Rust WASM core plans every test and reads every answer, in the Android app and in the browser.

Network Diagnostics:

- Six tests: Quick check (this device, the gateway and the local DNS server), Ping (5 to 50 probes, loss, fastest, average, slowest and jitter, one bar per probe), Port check (up to 20 TCP ports, with presets), DNS lookup (a name or a reverse lookup, asked of a DNS server on your network), Traceroute (through the local agent on a computer) and Local speed (a timed download from a paired phone server).
- Pick the device from a drop-down: the default gateway, the devices of that network in Device Inventory, or type an address.
- A permission tick before any test runs, a progress line and a Stop button.
- Each result: Passed, Partly passed, Failed or Stopped, a plain summary and the measured values.
- History of every test, kept on the device. Run again, Delete, Delete all. Reports as HTML, JSON (can be imported) or CSV.
- Diagnose buttons in a device's Inventory record and in its Topology details.

Local first: Ping, Port check and Traceroute go only to private, link-local or loopback addresses; a public address is refused before anything is sent, and the hosts refuse it again. Two things may leave the local network, and the screen says so first: the Quick check's DNS and internet checks (a box, on by default: a question to the DNS server this device uses, then one connection to example.com on port 443, with nothing sent over it), and a DNS lookup sent to one of this device's own DNS servers on the internet.

What the phone cannot do, and says so: Traceroute (Android apps cannot set the hop limit without root) and Local speed on the same device. Both work from a computer with the local agent, or, for speed, from another device paired with the phone.

Also fixed: with an older Android System WebView, Open in Inventory opened the list without picking the device or network (found by the Android 13 emulator test). The website now shows the Inventory and Diagnostics screenshots.

Everything v0.6.0, v0.5.0 and v0.4.0 did still works and is tested again: scans, Topology with snapshots and comparison, Device Inventory with its record, exports and import, the phone server for the phone's browser, and other devices pairing with the phone over https with the 6-digit code.

Files:

network-administrator-v0.7.0.apk: the Android app. Android 13 or later is the supported target (installs on 8.0+); needs a current Android System WebView. Installs over v0.6.0 (same app id and signing key) and keeps your saved scans, snapshots, inventory and phone server pairing. No new permissions. No root. Test only networks you administer or have permission to test. Signed with a public development key; see README, Signing.

network-administrator-web-v0.7.0.zip: the web app, the same files served at https://jalam1001.github.io/network-administrator/app/.

network-administrator-agent-v0.7.0.zip: the local agent for Windows, Linux, WSL2 and macOS. Needs Node 18 or newer; run `node netadmin-agent.mjs serve` and connect from the web app. Traceroute uses the system traceroute (Linux, macOS) or tracert (Windows).

netadmin-core-v0.7.0.wasm: the WASM core on its own (the same file is inside the APK and the web app).

How each test works: docs/DIAGNOSTICS.md. Physical-device steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.7.0.md.
