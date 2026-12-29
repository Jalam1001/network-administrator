Network Administrator v0.5.0: Network Topology, a map of what Network Discovery found on your local network.

This is Phase 2 of MASTER_PRD.md. The same Rust WASM core that runs every scan now builds the map, and the same web app shows it in the Android app and in the browser.

Network Topology:

- One box per network and subnet, with this device, the gateway and every device found. Zoom with the buttons or by pinching, drag to pan, tap a device for its details: a sheet on phones, a panel beside the map on tablets. A List view shows the same devices grouped by network.
- Solid lines are verified (the operating system reported it, or the device answered a probe). Dashed lines are inferred, and each says why. Lines are network relationships, not cables: no method available without root can see a cable, switch port or access point, so none is drawn.
- Source drop-down: the latest scan of each network, a saved snapshot, or an imported file. Refresh re-checks the listed devices (after the same permission tick as Discovery) and redraws.
- Snapshots: Save, Open, Import a file, Delete (asks first). Kept on this device only.
- Compare: pick Before and After; it counts New, Gone, Changed and Same devices and lists each change. Devices are matched by MAC address when both scans have one, otherwise by IP address. Response times are not compared, because they change from scan to scan. Show changes on the map marks New and Changed devices.
- Export as SVG (a picture of the map), JSON (a snapshot file that can be imported again) or HTML (map and device table, no scripts, opens anywhere). The comparison exports as JSON.

Network Discovery is unchanged apart from a Show in Topology button under the results. Everything v0.4.0 did still works and is tested again: scans through the app, the phone server for the phone's browser, and other devices pairing with the phone over https with the 6-digit code.

Scope: the local network. Scans stay limited to private, link-local and loopback addresses, as in v0.4.0. VPN management, including NetBird, is its own later phase (v0.11.0).

Files:

network-administrator-v0.5.0.apk: the Android app. Android 13 or later is the supported target (installs on 8.0+); needs a current Android System WebView. Installs over v0.4.0 (same app id and signing key) and keeps your saved scans and phone server pairing. No new permissions. No root. Scan only networks you administer or have permission to scan. Signed with a public development key; see README, Signing.

network-administrator-web-v0.5.0.zip: the web app, the same files served at https://jalam1001.github.io/network-administrator/app/.

network-administrator-agent-v0.5.0.zip: the local agent for Windows, Linux, WSL2 and macOS. Needs Node 18 or newer; run `node netadmin-agent.mjs serve` and connect from the web app.

netadmin-core-v0.5.0.wasm: the WASM core on its own (the same file is inside the APK and the web app).

How each value is obtained: docs/DISCOVERY.md. Physical-device steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.5.0.md.
