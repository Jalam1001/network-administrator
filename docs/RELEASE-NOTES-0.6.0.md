Network Administrator v0.6.0: Device Inventory, a lasting record of every device Network Discovery found on your local network.

This is Phase 3 of MASTER_PRD.md. The same Rust WASM core that runs every scan and draws the map now keeps the inventory, and the same web app shows it in the Android app and in the browser.

Device Inventory:

- Every finished scan and every Refresh is added by itself. On first start, v0.6.0 builds the inventory from the scans and Topology snapshots already saved on the device, with their dates.
- A search box (name, IP, MAC, label or note), a Network drop-down and a Refresh button, then Filter (Online, Offline, New, Has a MAC address, Has your label, each kind), Sort (last seen, first seen, name, IP address) and Export menus.
- Each row: the name, Online, Offline or New, the IP and MAC address, and when it was last seen. A banner counts new devices, with Show them and Mark as seen. The dashboard card counts known and new devices.
- A device's record (a sheet on phones, a panel on tablets): identity, network, kind, first and last seen, the IP addresses it used, a dated history of changes, and your own label, kind and notes. Every value is marked Verified, Inferred, Unavailable or Yours. Forget removes a record after asking.
- Export as CSV (for a spreadsheet), JSON (can be imported, on another device too) or HTML (a table, no scripts). Import merges a file into the inventory and keeps your own labels and notes.
- Discovery results have an Open in Inventory button; a device's details on the Topology map open its record, and the record has Show in Topology.

How the inventory decides, so nothing is invented:

- A device is matched to its record by MAC address when both have one, otherwise by IP address on the same network. Android apps rarely get MAC addresses, so on a phone a device that moves to another address can show up as a new device.
- Online and Offline mean at the last scan of its network. Nothing is checked in the background; that is Service Monitoring, a later phase.
- New means not seen in any earlier scan of that network. The first scan of a network, and everything carried over from earlier versions, is not marked New.
- The kind (Router, Computer, Phone or tablet, Printer, TV or media, Storage, Smart home, Other) is inferred from what the device answered, such as the gateway role, mDNS services, open ports or a NetBIOS answer, and the record says which. Otherwise it is Unknown, until you set it.
- Manufacturer stays Unavailable: no openly licensed vendor list is bundled.

Also fixed: a rare crash, present since v0.4.0, when the app's screen closed just as the page sent it a message.

Everything v0.5.0 and v0.4.0 did still works and is tested again: scans through the app, the Topology map with snapshots, comparison and exports, the phone server for the phone's browser, and other devices pairing with the phone over https with the 6-digit code.

Scope: the local network. Scans stay limited to private, link-local and loopback addresses.

Files:

network-administrator-v0.6.0.apk: the Android app. Android 13 or later is the supported target (installs on 8.0+); needs a current Android System WebView. Installs over v0.5.0 (same app id and signing key) and keeps your saved scans, snapshots and phone server pairing. No new permissions. No root. Scan only networks you administer or have permission to scan. Signed with a public development key; see README, Signing.

network-administrator-web-v0.6.0.zip: the web app, the same files served at https://jalam1001.github.io/network-administrator/app/.

network-administrator-agent-v0.6.0.zip: the local agent for Windows, Linux, WSL2 and macOS. Needs Node 18 or newer; run `node netadmin-agent.mjs serve` and connect from the web app.

netadmin-core-v0.6.0.wasm: the WASM core on its own (the same file is inside the APK and the web app).

How each value is obtained: docs/DISCOVERY.md and docs/INVENTORY.md. Physical-device steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.6.0.md.
