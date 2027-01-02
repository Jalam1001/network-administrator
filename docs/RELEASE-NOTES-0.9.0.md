Network Administrator v0.9.0: Service Monitoring for the services on your local network.

This is Phase 6 of MASTER_PRD.md. The same Rust WASM core plans every check, reads every answer and works out uptime and outages, in the Android app and in the browser.

Service Monitoring:

- Add the services that matter to you: web pages (HTTP or HTTPS), TCP ports, SSH servers and DNS servers. Local addresses only (private, link-local, loopback); a public address is refused before anything is sent. Nothing is scanned.
- Each service has its own interval (1 to 60 minutes), timeout, how many failed checks in a row count as down, and notifications (down and back up, down only, off).
- The Android app checks in the background with the app closed, with an ongoing notification and Stop, and alerts you when a service goes down or comes back.
- Dashboard with up, down and paused counts; each service shows its status and since when, uptime over 24 hours, 7 days and 30 days, a response-time graph, recent checks and outages. 30 days are kept.
- Check now, Pause, Edit, Delete (asks first). Monitor from a device's Inventory record or the Topology map fills in the address.
- Reports as HTML, CSV or JSON, for one service or all.
- In a browser paired with the phone server, the page shows and changes the phone's monitoring. With the computer agent, the page checks while it is open.

HTTPS checks accept the device's own certificate without checking it (home devices use self-signed ones). Monitoring does not start again by itself after the phone restarts. Details: docs/SERVICES.md.

Everything v0.8.0 to v0.4.0 did still works and is tested again: scans, Topology, Device Inventory, Diagnostics, Remote Administration over SSH, the phone server and pairing.

Files:

network-administrator-v0.9.0.apk: the Android app. Android 13 or later is the supported target (installs on 8.0+); needs a current Android System WebView. Installs over v0.8.0 (same app id and signing key) and keeps your saved data. No new permissions. No root. Signed with a public development key; see README, Signing.

network-administrator-web-v0.9.0.zip: the web app, the same files served at https://jalam1001.github.io/network-administrator/app/.

network-administrator-agent-v0.9.0.zip: the local agent for Windows, Linux, WSL2 and macOS. Needs Node 18 or newer.

netadmin-core-v0.9.0.wasm: the WASM core on its own.

Physical-device steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.9.0.md.
