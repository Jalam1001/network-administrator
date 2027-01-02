# Network Administrator

An app for administering local networks you are responsible for. Version v0.9.0 is built WASM-first: one Rust core compiled to WebAssembly makes every decision, one web app is the user interface, and small hosts supply what a browser cannot (network sockets and network details).

The same web app and the same WASM file run in three places, one codebase:

1. The Android app (APK). A thin Kotlin host shows the web app in the system WebView and opens the sockets the core asks for.
2. A web page in a browser, from GitHub Pages.
3. The same page installed as an app (PWA).

A browser cannot open network sockets, so the page and the PWA scan through a local server on 127.0.0.1:47123 and find it by themselves:

On an Android phone or tablet, the APK's second icon, Network Administrator Server, starts that server with one tap (a notification with Stop shows while it runs). It uses the app's own network code.
On a computer (Windows, Linux, WSL2, macOS), the local agent, a small Node program, is that server. It also runs in Termux on Android.

Both servers answer the same interface, and CI checks both against the same contract. CI also checks that the APK, the web app and the live site carry the same files, byte for byte.

Product website: https://jalam1001.github.io/network-administrator/
Web app: https://jalam1001.github.io/network-administrator/app/
Android APK: https://github.com/Jalam1001/network-administrator/releases/download/v0.9.0/network-administrator-v0.9.0.apk
All releases: https://github.com/Jalam1001/network-administrator/releases

Project plan: MASTER_PRD.md. Where things stand: PROJECT_STATUS.md.

## What v0.9.0 does

The dashboard shows the status (where the app runs, the WASM core version, this device's networks) and the nine modules. Network Discovery, Network Topology, Device Inventory, Network Diagnostics, Remote Administration and Service Monitoring work. The other three are marked Planned with the release they are planned for; Resource Monitoring is next, in v0.10.0.

Service Monitoring (new in v0.9.0) watches the services you add on your local network, and nothing else: it scans nothing. Addresses must be private, link-local or loopback; public ones are refused.

1. Kinds: web (HTTP or HTTPS: one GET, any answer below 500 counts as up, so a login page is up; HTTPS accepts the device's own certificate, as home routers use one), TCP port (it connects), SSH (reads the server's greeting, never logs in) and DNS (asks a server on your network for a name, A or AAAA).
2. Each service has its own interval (1, 5, 15, 30 or 60 minutes), timeout (2, 5 or 10 s), "down after" (1, 2 or 3 failed checks in a row) and notify setting (down and back up, down only, off).
3. The Android app checks in the background with the app closed, as a foreground service with its notification and Stop; it posts an alert when a service goes down or comes back. With the screen off for a long time, Android's Doze can space checks out whatever the interval (docs/SERVICES.md has what was measured).
4. A dashboard with up, down and paused counts; per service: status and since when, 24-hour, 7-day and 30-day uptime, a response-time graph, recent checks and outages. 30 days are kept. Add from the screen, or from Monitor on a device in Inventory or Topology.
5. Reports as HTML, CSV (every check) or JSON, for 24 hours, 7 days or 30 days, for all services or one.
6. In a browser: paired with the phone server, it shows and changes the phone's monitoring (the phone keeps checking); with the computer agent, the page checks, only while it is open.

How it works and its limits: docs/SERVICES.md.

Remote Administration (since v0.8.0) connects over SSH to computers on your local network that you administer. Hosts must have a private, link-local or loopback IPv4 address; public addresses and names are refused.

1. Hosts: a list of saved hosts (name, address, port, user, how to sign in) with Add, Edit, Delete (asks first), and Connect (SSH) from an Inventory record or the Topology map.
2. Host keys: the first time, the app shows the host's key fingerprint (SHA-256) and asks you to trust it. The key is checked on every connection before any password is sent; if it changes, the app stops and shows the old and new fingerprints.
3. Sign-in: a password or a key. On Android, saved passwords and the app's own SSH keys are encrypted with a key in the Android Keystore (AES-256-GCM) and never leave the phone; the app can make an Ed25519 key, import one, and show the public key to copy. The browser stores no passwords. The computer agent stores none either: it uses the computer's own SSH keys, or asks for the password each time.
4. Five tabs: Terminal (a full terminal with an extra keys row: Esc, Tab, Ctrl, arrows), Files (browse, upload up to 16 MB, download, rename, move, new folder, delete; changes ask first), System (operating system, uptime, load, memory, disks, network, logged-in users), Commands (your own commands; commands that change or delete things ask first) and History (each connection and command, on this device).
5. Export hosts and commands as JSON (can be imported), CSV or HTML; no passwords or keys are ever exported.
6. In a browser, SSH goes through the computer agent or a paired phone. The phone server does SSH only on its paired network connection and only when Allow remote administration (SSH) through this server is on in its menu (off by default); its 127.0.0.1 server never does.

How it works and its limits: docs/REMOTE.md.

Network Diagnostics (since v0.7.0) troubleshoots your local network. Ping, Port check and Traceroute go only to private, link-local or loopback addresses. The Quick check can also check DNS and the internet (a box, on by default): it asks the DNS server this device uses and connects once to example.com on port 443, and the screen says so before it runs.

1. Six tests: Quick check (this device, the gateway and the DNS server on your network), Ping (5 to 50 probes: loss, fastest, average, slowest, jitter, one bar per probe), Port check (up to 20 TCP ports, with presets), DNS lookup (a name or a reverse lookup, asked of a DNS server on your network), Traceroute (through the local agent on a computer; Android apps cannot set the hop limit without root) and Local speed (a timed download from a phone server this page is paired with).
2. Pick the device from a drop-down (the gateway, that network's devices in Device Inventory) or type an address. A public address is refused before anything is sent.
3. A permission tick, a progress line and Stop. Each result says Passed, Partly passed, Failed or Stopped; the Quick check's internet line says Works, No connection or Not known.
4. History on the device; Run again, Delete, Delete all; reports as HTML, JSON (can be imported) or CSV. Diagnose in an Inventory record or a Topology device's details opens Ping for that device.

Device Inventory (since v0.6.0) keeps a lasting record of every device Network Discovery found:

1. Every finished scan and every Refresh is added by itself. On first start, v0.6.0 builds the inventory from the scans and snapshots already saved on the device, with their dates.
2. A search box (name, IP, MAC, label or note), a Network drop-down and a Refresh button; Filter (Online, Offline, New, Has a MAC address, Has your label, each kind), Sort (last seen, first seen, name, IP address) and Export menus.
3. Each row shows the name, Online, Offline or New, the IP and MAC address and when it was last seen. A banner counts new devices, with Show them and Mark as seen.
4. A device's record (a sheet on phones, a panel on tablets): identity, network, kind, first and last seen, the IP addresses it used, a dated history of changes, and your own label, kind and notes. Every value is marked Verified, Inferred or Unavailable. Forget removes a record (asks first).
5. A device is matched to its record by MAC address when both have one, otherwise by IP address on the same network. Most Android scans have no MAC address, so a device that moves to another address can show up as new. Online and Offline mean at the last scan of its network; nothing is checked in the background. New means not seen in any earlier scan of that network. The kind is inferred from what the device answered (gateway role, mDNS services, ports, NetBIOS), with the evidence, unless you set it. Manufacturer is Unavailable: no openly licensed vendor list is bundled.
6. Export as CSV, JSON (can be imported, on another device too) or HTML (a table, no scripts). Import merges a file into the inventory and keeps your own labels and notes.

Discovery results have an Open in Inventory button, and a device's details on the Topology map open its record; the record has Show in Topology.

Network Topology (since v0.5.0) draws a map from Network Discovery results, for the local network:

1. One box per network and subnet, with this device, the gateway and each device found. Zoom with the buttons or by pinching, drag to pan, tap a device for its details (a sheet on phones, a panel beside the map on tablets). A List view shows the same devices grouped by network.
2. Solid lines are verified (the operating system reported it, or the device answered a probe); dashed lines are inferred and say why. Lines are network relationships, never cables: no method available without root can see a cable, switch port or access point, so none is drawn. Inferred routes to the gateway are hidden unless you tick the box.
3. Source drop-down: the latest scan of each network, a saved snapshot, or an imported file. Refresh re-checks the listed devices and redraws.
4. Snapshots: save what the map shows, open, import a file, delete (asks first). Kept on this device only.
5. Compare: pick Before and After; it counts New, Gone, Changed and Same devices and lists each change, such as a hostname or reachability. Devices are matched by MAC address when both scans have one, otherwise by IP address; response times are not compared. Show changes on the map marks New and Changed devices.
6. Export as SVG (picture), JSON (snapshot file, can be imported) or HTML (map and device table, no scripts). The comparison can be exported as JSON.

Discovery results have a Show in Topology button.

Network Discovery keeps everything v0.3.0 did:

1. Lists this device's networks (interface, IPv4 address, subnet, gateway, connection type, DNS servers) and follows changes. You pick the network to scan from a drop-down.
2. Finds active devices with ICMP echo, TCP connect and mDNS, and shows for each one the IP address, hostname (reverse DNS, mDNS, NetBIOS) with its source, MAC address where one can be read, manufacturer (Unknown in this version), response time, reachability and which probe answered. Nothing is guessed: a value no method returned is shown as Unknown.
3. Start Scan, Stop Scan and Refresh, with progress, elapsed time and a running count. The app stays usable during a scan, and the scan keeps running when you leave the screen.
4. A range field checked as you type: CIDR, a range or one address; private, link-local and loopback addresses only, at most 1024 per scan.
5. A scan starts only after ticking "I administer this network or have permission to scan it".
6. The last result for each network is saved on the device and shown again later. Saved results, snapshots and the phone server pairing are kept when the APK is upgraded. Nothing is sent anywhere.

How each value is obtained and every known limitation: docs/DISCOVERY.md. Architecture: docs/ARCHITECTURE.md. Building: docs/BUILD.md. How each test works: docs/DIAGNOSTICS.md. Physical-device test steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.9.0.md.

## Android app

Android 13 or later is the supported target; it installs on Android 8.0 and later. It needs a current Android System WebView (updated through Google Play). It asks for INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE for scanning, and FOREGROUND_SERVICE and FOREGROUND_SERVICE_SPECIAL_USE for the server icon; all are granted at install without a prompt. POST_NOTIFICATIONS is asked once, only when you first tap the server icon on Android 13 or later. No location permission, no root.

Download network-administrator-v0.9.0.apk on the phone or tablet and open it. It installs over v0.1.0 to v0.8.0 (same application id io.github.jalam1001.netadmin and signing key). With adb:

```
adb install -r network-administrator-v0.9.0.apk
```

## Web app and PWA

Open https://jalam1001.github.io/network-administrator/app/ in a current browser. It can be installed as an app from the browser menu and then opens offline. In a plain browser it shows the dashboard and the modules but cannot scan.

## Scanning from a browser

On the phone or tablet: open the web app in the browser and go to Network Discovery. The first time, tap Download the server (the page asks first, then Android asks to install the app). After that, tap Start the server: the app's server starts, a notification with Stop shows, and the page connects by itself. The app's own Network Administrator Server icon starts it too. Newer Chrome versions may ask once whether the page may reach this device; choose Allow. On Android 13 and later the server asks once to show notifications, so that the notification with Stop can appear.

On a computer: needs Node 18 or newer. Download network-administrator-agent-v0.9.0.zip from the release, unzip it, and in a terminal in that folder run:

```
node netadmin-agent.mjs serve
```

It listens on 127.0.0.1 port 47123, on this computer only. Open the web app; it connects by itself. The agent also works on its own:

```
node netadmin-agent.mjs scan 192.168.1.0/24
```

The server answers only requests from the published web app or a page on this device's localhost, addressed to 127.0.0.1 or localhost, and it probes only private, link-local and loopback addresses.

From another device on the network (a computer, a tablet, another phone): on the phone with the app, open the menu (three dots), start the server and turn on Allow other devices on this network. It is off by default. The app reads the phone's own address from Android and shows it, for example https://192.168.1.37:47124, with a 6-digit pairing code and its certificate's SHA-256 fingerprint. On the other device, open the web app (or that address itself: the phone serves the web app too), enter the address and the code under Use a phone on your network, and tap Connect to the phone. The browser keeps the pairing and connects by itself next time.

The connection is https with a certificate the phone makes for itself (EC P-256, its addresses in Subject Alternative Name, valid 397 days, the key never leaves the phone). No certificate authority issues certificates for an address on a home network, so the first time the browser warns that it does not know the certificate (in Chrome: "Your connection is not private", NET::ERR_CERT_AUTHORITY_INVALID). That is expected; choose Advanced, then Proceed, once per browser; the fingerprint in the app lets you check in the browser's certificate details that it is your phone. Every request except the health check and pairing needs the token from pairing. The code stays the same, so several devices can pair with it, until you tap New pairing code; after five wrong codes the phone shows a new one by itself and waits half a minute. Forget paired devices in the menu removes every pairing. While other devices are allowed, the app keeps the phone and its Wi-Fi awake, so they can still reach it with the screen off; turn the switch off when you are done. Newer Chrome versions also ask once whether the page may reach devices on the local network; choose Allow.

## Building

Rust (the version in core/rust-toolchain.toml, with the wasm32-unknown-unknown target), Node 18+, and for the APK JDK 17 and the Android SDK with platform 35:

```
sh scripts/build-web.sh
```

```
cd android && ./gradlew testReleaseUnitTest assembleRelease
```

Full instructions and the tests: docs/BUILD.md.

## Layout

```
network-administrator/
  VERSION              the version number; every part checks against it
  core/                Rust WASM core: ranges, packets, discovery engine, results, Topology (v0.5.0), Inventory (v0.6.0), Diagnostics (v0.7.0), Remote Administration and a terminal emulator (v0.8.0), Service Monitoring (v0.9.0)
  web/                 the shared web app: dashboard, modules, Discovery screen, PWA files
  android/             thin Android host: WebView, sockets, network details, SSH (JSch) and the Keystore vault
  backend/             local agent for computers and Termux (Node)
  site/                product website (GitHub Pages root; the web app is served at /app/)
  tests/               range vectors, engine tests (Node), browser tests
  scripts/             build, version check, emulator and upgrade checks
  docs/                architecture, discovery methods, build, acceptance test, verification
  .github/workflows/   build, test, Pages and release
```

## Continuous integration and release

.github/workflows/build.yml runs on GitHub-hosted runners. On every push it checks the version, runs the core tests, builds the WASM core and the web app, runs the engine tests, the local-server contract and the browser tests (headless Chromium, finding the local agent by itself and scanning through it), builds the APK and checks that it carries every web app file byte for byte, and on Android 13 and 15 emulators runs the instrumented tests, an upgrade from the published v0.3.0 APK with a saved result, and the web app in Chrome scanning through the phone server. A push to main deploys the website and the web app to GitHub Pages, checks every live file against the build, and runs the live page in desktop Chromium and in Chrome on an emulator. A tag vX.Y.Z attaches the APK, the WASM core, the web app zip, the agent zip and the test reports to that release.

## Signing

The APK is signed with android/keystore/public-dev.jks, a key whose passwords are in android/app/build.gradle. It is deliberately public so that builds upgrade over each other and anyone can reproduce one. It provides no authenticity guarantee. Before distribution beyond testing, a private release key should be kept in GitHub Actions secrets.

## Roadmap

From MASTER_PRD.md, one phase per release: v0.4.0 WASM architecture and Discovery, v0.5.0 Network Topology, v0.6.0 Device Inventory, v0.7.0 Diagnostics, v0.8.0 Remote Administration, v0.9.0 Service Monitoring (this release), v0.10.0 Resource Monitoring, v0.11.0 VPN Management, v0.12.0 Settings, v1.0.0.

## License

MIT. See LICENSE.
