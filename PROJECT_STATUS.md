# Project status: Network Administrator

Governing document: MASTER_PRD.md (saved 28 December 2026). This file is updated at every milestone.

Last updated: 2 January 2027, Phase 6 (v0.9.0, Service Monitoring) built; CI and his phone test next.

## Current status

Phase 2 (v0.5.0, Network Topology) was approved and published by Javed on 29 December 2026, 20:51 UTC, after his phone test on the OnePlus 8 Pro and the Galaxy S26.

Phase 3 (Device Inventory, v0.6.0): Javed approved the menu map on 29 December 22:08 UTC ("Go ahead do the next 2 one after another": Inventory, then Diagnostics) and the mock-ups at 22:30 UTC ("Good"). Built on branch v0.6.0 and verified on CI (docs/VERIFICATION-0.6.0.md): core 58 of 58, JavaScript 27 of 27, browser 126 of 126, JVM 24 of 24, instrumented 8 of 8 on API 33 and 35, upgrade from v0.5.0 with the saved result in Topology and Inventory. Includes the fix for the rare crash found in v0.5.0's release run. Javed tried the test APK (build a21b029) on 29 December, 23:43 UTC: "Ok this wirked". Javed published v0.6.0 on 30 December, 00:51 UTC; release files checked (docs/VERIFICATION-0.6.0.md, Release). 

Phase 4 (Network Diagnostics, v0.7.0): built and verified on CI (docs/VERIFICATION-0.7.0.md): core 69 of 69, JavaScript 34 of 34, browser 162 of 162, JVM 25 of 25, instrumented 8 of 8 on API 33 and 35, upgrade from v0.6.0. Javed tried the first test APK (30 December 10:48 UTC) and asked for real DNS and internet checks; the second test APK (build 73b4d27) passed his Quick check ("Passed, Everything checked works"), and he asked for the publish link at 13:03 UTC ("Yes, send the link"). Javed published v0.7.0 on 30 December, 13:45 UTC; release files checked (docs/VERIFICATION-0.7.0.md, Release). 

Phase 5 (Remote Administration, v0.8.0): Javed said "Go ahead" to the plan (30 December 14:09 UTC), approved the menu map at 14:57 UTC ("Draw them") and the 24 mock-ups at 16:02 UTC ("Build it"). Built on branch v0.8-remote and verified on CI (docs/VERIFICATION-0.8.0.md): core 82 of 82, JavaScript 41 of 41 (7 of them the agent's SSH against a throwaway test server), browser 190 of 190, JVM 34 of 34 (9 of them the Android SSH and vault), instrumented 9 of 9 on API 33 and 35, the upgrade from v0.7.0, and SSH through the app's own screen on both emulators. His tries of the first two test APKs found three things (Start the server looked like text; the address and code were off the screen; the keyboard closed while typing), all fixed with tests. The third test APK (build 77e6e88) passed on his Jambo phone on 1 January 2027, 11:53 UTC, SSH into his Galaxy Tab's Termux: "Perfect. It connects and all the options are running". Javed published v0.8.0 on 1 January 2027, 11:55 UTC; the release was checked (docs/VERIFICATION-0.8.0.md). 

Phase 6 (Service Monitoring, v0.9.0): plan relayed 1 January 2027 14:49 UTC; his answers: no packet capture ("I already got pcap droid working, so maybe we skip this", 18:46 UTC), local addresses only ("Just local is good enough", 18:48 UTC). Menu map approved 2 January 03:22 UTC ("Draw them"), 24 mock-ups approved 11:05 UTC ("Build it"). Built on branch v0.9-services; verification in docs/VERIFICATION-0.9.0.md. Exact next task: CI, then a test APK for his phone.

## Audit of the existing project (28 December 2026)

Repository: main is at 11194d1 (v0.3.0 test results). Branches: main, v0.4.0 (this work). Release tags: v0.1.0, v0.2.0, v0.3.0, all published 12 December 2026 from main. CI: one workflow (.github/workflows/build.yml), last run on main and on the v0.3.0 tag passed.

v0.1.0: foundation. Rust core compiled to WASM (checksum and CRC-32 self-test), web dashboard with nine module cards, WebView APK.
v0.2.0: Network Discovery in the web dashboard. Rust WASM core for range checks only; the scan engine was Java in the APK and a separate Node engine in the local agent (two copies of the same logic).
v0.3.0: rewritten as a native Kotlin/Compose app. WASM core, web app, WebView and agent removed. The website became a product information page only. Tested in CI: 23 JVM tests, 10 instrumented tests on Android 13 and 15 emulators, upgrade over v0.2.0, a real UI scan. Not tested on a physical device.

Live website: https://jalam1001.github.io/network-administrator/ serves the v0.3.0 product page, which is documentation and downloads only. There is no working web app or PWA at present.

Application id io.github.jalam1001.netadmin, public development signing key android/keystore/public-dev.jks, versionCode 300. Both are kept, so v0.4.0 can install over v0.3.0.

Known limits carried from v0.3.0 (docs/DISCOVERY.md): Android apps cannot read the neighbor table or their own MAC address, so most MAC addresses are Unknown; Manufacturer is always Unknown because no openly licensed vendor (OUI) list is bundled.

## Android APK plan (Phase 1, v0.4.0)

v0.4.0 ships an Android APK and the web app from the same files. The APK is not dropped for the web: it is built, tested on emulators, checked for upgrade over v0.3.0 and attached to the v0.4.0 release, like v0.3.0.

How the WASM core runs in the APK: scripts/build-web.sh assembles dist/ (the web app plus netadmin_core.wasm). The Android build bundles dist/ as APK assets (android/app/build.gradle, assets.srcDirs). MainActivity shows it in the system WebView, served by androidx.webkit's WebViewAssetLoader from https://appassets.androidplatform.net/, so ES modules and WebAssembly run exactly as on GitHub Pages. The .wasm file is stored uncompressed. CI checks that the .wasm inside the APK has the same SHA-256 as the one deployed to the web app, which proves both targets run the same core. Nothing is loaded from the internet; any other request is refused.

What the Android host does natively, and why (android/app/src/main/java/io/github/jalam1001/netadmin/):
- Lists the device's networks (NetworkReader.kt, ConnectivityManager): only the operating system knows interfaces, addresses, gateways and DNS servers. Raw values only; the core derives subnets, ranges and notes.
- Runs the core's network actions (host/Probes.kt): TCP connect, ICMP through InetAddress.isReachable, UDP datagrams for mDNS, NetBIOS and DNS, and the neighbor table text. WebAssembly and WebView JavaScript cannot open sockets. The host decides nothing about what to probe or what an answer means.
- Checks every action before sending (host/Rules.kt): private, link-local and loopback targets only; UDP only to DNS (the network's own DNS servers), NetBIOS and mDNS. This holds whatever the page asks.
- Holds the Wi-Fi multicast lock during mDNS (CHANGE_WIFI_MULTICAST_STATE): some Wi-Fi drivers drop multicast replies without it.
- Saves export files through the system save dialog, and opens files for import (WebView has no download or file picker of its own).
- Reads the last result v0.3.0 saved in SQLite once (host/LegacyStore.kt), so it is still shown after the update; the core converts it.
- Tells the page when networks change (ConnectivityManager callback).
- Message channel (host/HostBridge.kt): androidx.webkit addWebMessageListener, limited to the app's own origin, so no other page could use it.

Kept from v0.3.0: application id io.github.jalam1001.netadmin, the public development signing key, permissions (INTERNET, ACCESS_NETWORK_STATE, CHANGE_WIFI_MULTICAST_STATE; no runtime prompts, no root), minSdk 26, targetSdk 35. versionCode becomes 400.

Tests for the APK in Phase 1: JVM unit tests of the host's probes and limits on loopback; instrumented tests on Android 13 and 15 emulators; the release APK installed over the published v0.3.0 APK with its saved result carried over; a real scan driven through the screen; startup time, APK size and memory recorded. Physical-device steps for the Galaxy S26, OnePlus 8 Pro and Tab A9 go in docs/ACCEPTANCE-TEST.md for his final check.

## Gap analysis against MASTER_PRD.md

Status words: Completed and verified, Implemented but not verified, Partially implemented, Not implemented, Blocked.

### Phase 1, WASM architecture restoration (v0.4.0)

| Requirement | Status | Evidence or gap |
|---|---|---|
| Recover WASM and web components from earlier releases | Completed and verified | core/, web/, backend/ restored from v0.2.0 and rewritten; CI builds and tests them. |
| Discovery logic in the shared WASM core | Completed and verified | core/src/engine.rs plans every step; 32 core tests, 8 engine tests, browser and emulator scans pass. |
| One core for APK and web, no duplicated logic | Completed and verified | CI checks the WASM in the APK has the same SHA-256 as the web app's. Kotlin and Node hosts only run three action kinds. |
| Local agent for browsers | Completed and verified | backend/; command line scan and browser scan through the agent pass on CI. Not yet run on Windows, WSL2 or Kali. |
| Minimal Android host | Completed and verified (emulator) | android/: WebView, origin-limited message bridge, probes, limits, v0.3.0 result reader. 6 JVM tests, 6 instrumented tests on API 33 and 35. |
| Shared web UI and PWA | Completed and verified | Dashboard, menu, side list, Discovery, placeholders, themes, manifest, service worker; 40 browser checks pass. |
| Preserve methods, permissions, range checks, saved results, device fields | Completed and verified (emulator) | Same probes and wording, same three permissions, range checks tested, saved results per network. |
| APK upgrade from v0.3.0 | Completed and verified (emulator) | Installs over the published v0.3.0 APK and shows its saved result, API 33 and 35. |
| Emulator tests and physical-device procedure | Completed (emulator); physical NOT TESTED | docs/ACCEPTANCE-TEST.md covers S26, OnePlus 8 Pro, Tab A9, Windows 10, WSL2, Kali. |
| Metrics | Completed | APK 294,795 bytes, WASM 175,197 bytes, 67 percent of non-interface logic in WASM, startup, scan, memory: docs/VERIFICATION-0.4.0.md. |
| Phone server: the web page and PWA in a phone browser scan through the APK (asked for 28 December 16:31 UTC) | Completed and verified (emulator) | Network Administrator Server icon, AgentServer.kt on 127.0.0.1:47123, 8 JVM tests, instrumented test, 14 contract checks shared with the Node agent, the page in Chrome 109 and 124 on emulators finds it by itself and scans. Physical phone NOT TESTED. |
| Phone browser: Download the server and Start the server on the page (asked for 28 December 19:41 UTC) | Completed and verified (emulator) | Asks first, downloads the tested APK; Start opens the app's server through an intent link, falls back to the download when the app is missing; tested in Chrome and a Custom Tab. |
| Other devices on the network: phone server over https with pairing (asked for 28 December 21:15 UTC, "Then do https", "0.4") | Completed and verified (emulators; hardware: OnePlus 8 Pro and S26, 29 December) | Off by default; app shows its Wi-Fi address, a 6-digit code and the certificate fingerprint; self-signed certificate made on the phone; address box on the page; the phone serves the web app too. |
| A new build always replaces a kept copy | Completed and verified | Build id per build (header, About, build.json), one cache per build, check at start; browser test. |
| One codebase for web page, PWA and APK | Completed and verified | Every web app file identical in the APK, the build and the live site (SHA-256, CI). |
| Page finds a local server by itself | Completed and verified | Polls every 3 s while visible; one tap first where Chrome's Local Network Access asks permission (seen in Chromium 161). |
| Node agent in Termux | Implemented, not verified | $PREFIX/etc/resolv.conf, ip route get, ip addr fallback. Not run in Termux. |
| Website and web app on GitHub Pages | Implemented, deploys on merge to main | Pages job and a live-site check from CI. |
| MASTER_PRD.md and PROJECT_STATUS.md | Completed | These two files. |

### Phase 2, Network Topology (v0.5.0)

| Requirement | Status | Evidence or gap |
|---|---|---|
| Scanning device and gateway | Completed and verified (browser and emulator) | core/src/topo.rs: this device per network, the gateway from the OS default route. |
| Discovered devices | Completed and verified (browser and emulator) | Every device of the latest scan of each network (or a snapshot). |
| Network interfaces and subnets | Completed and verified (browser and emulator) | One group per network and subnet; devices outside the subnet in a group of their own. |
| Accessible VPN peers | Scope set by Javed | "Strictly local area network": a VPN network the device scanned in Discovery is drawn like any other network, but no VPN overlay range (NetBird 100.64.0.0/10) is scanned. VPN work is Phase 8 (v0.11.0). |
| Zooming, panning and device selection | Completed and verified (browser and emulator) | Buttons, pinch, drag; tap or Enter opens the details. |
| Detailed device properties | Completed and verified (browser and emulator) | Details sheet (phone) or side panel (tablet), each value with its source, each connection verified or inferred with evidence. |
| Saved topology snapshots | Completed and verified (browser and emulator) | Save, open, import, delete; on this device only. |
| Topology comparison | Completed and verified (browser and emulator) | core/src/compare.rs: New, Gone, Changed, Same; match by MAC, else IP; response times not compared; marks on the map; JSON export. |
| SVG, JSON and HTML exports | Completed and verified (browser and emulator) | Picture, importable snapshot file, standalone HTML with no scripts. |
| Verified vs inferred, no fabricated physical links | Completed and verified (browser and emulator) | Solid and dashed lines with a legend; no cable, switch port or access point is ever drawn. |

### Phase 3, Device Inventory (v0.6.0)

| Requirement | Status | Evidence or gap |
|---|---|---|
| IP and MAC addresses | Completed and verified (browser and emulator) | Current IP and every IP used, MAC with its source; most Android scans have no MAC (platform limit, docs/DISCOVERY.md). |
| Hostnames and manufacturers | Completed and verified; manufacturer Unavailable | Names with their source, newest first. No openly licensed vendor list is bundled, so Manufacturer is Unavailable with the reason. |
| Device classification | Completed and verified (browser and emulator) | Inferred from role, mDNS services, ports and NetBIOS, with the evidence; you can set it. |
| Network interface and subnet | Completed and verified | From the scan's network (operating system). |
| First and last detected | Completed and verified | Plus last checked and scans that found it. |
| Online and offline status | Completed and verified | At the last scan of its network; no background checks (Service Monitoring, Phase 6). |
| Labels and notes | Completed and verified | Edit; kept by scans and imports. |
| Search, filtering and sorting | Completed and verified | Search, Network drop-down, Filter and Sort menus. |
| Historical device records | Completed and verified | Dated history per device (last 40 changes). |
| New-device detection | Completed and verified | New, banner, Show them, Mark as seen, dashboard count, Discovery message. |
| CSV, JSON and HTML exports | Completed and verified | JSON imports back, here or on another device. |
| Verified, inferred and unavailable | Completed and verified | Values verified unless marked Inferred, Unavailable or Yours. |

### Phase 4, Network Diagnostics (v0.7.0)

Local first. Javed chose strictly local on 29 December 23:44 UTC; on 30 December, after his phone showed DNS and Internet Not checked (its DNS servers are 9.9.9.9 and 1.1.1.1), he asked for those checks ("We need to add those checks that fail since it's only local"). Ping, Port check and Traceroute stay local; the Quick check's DNS and internet checks (a box, on by default) and DNS lookup to the device's own DNS servers may leave the local network, and the screen says so. docs/DIAGNOSTICS.md.

| Requirement | Status | Evidence or gap |
|---|---|---|
| Ping | Completed, in CI | 5 to 50 probes, one a second; Android uses InetAddress.isReachable (ICMP or TCP 7), the agent the system ping. |
| Latency, packet loss, jitter | Completed, in CI | Fastest, average, slowest, loss and jitter, one bar per probe. |
| Traceroute where the platform allows | Completed on the agent; not possible on Android | Android apps cannot set the hop limit without root; the app says so. The agent runs traceroute or tracert. |
| DNS checks | Completed, in CI | A and PTR lookups to a DNS server on the local network only. |
| Gateway checks | Completed, in CI | Quick check: three probes to the gateway. |
| TCP port checks | Completed, in CI | Up to 20 ports, Open, Closed or No answer. |
| Internet checks | Completed, in CI | Quick check: the device's own DNS servers, then one TCP connection to example.com on port 443 (nothing sent). Works, No connection or Not known, measured. Can be turned off (then local only). |
| Local throughput tests | Completed, in CI (between devices) | Download timed from a paired phone server; off on the same device. |
| Saved diagnostic reports | Completed, in CI | History on the device; HTML, JSON (imports back) and CSV. |

### Phase 5, Remote Administration (v0.8.0)

Strictly local: hosts must have a private, link-local or loopback IPv4 address; names and public addresses are refused by the core and again by each host. docs/REMOTE.md.

| Requirement | Status | Evidence or gap |
|---|---|---|
| SSH connectivity | Completed, in CI | Android: JSch 2.28.10 with Bouncy Castle. Computer agent: the computer's own OpenSSH. Tested against a throwaway OpenSSH server on the CI runner. |
| Saved connection profiles | Completed, in CI | Hosts with name, address, port, user, password or key; edit, delete (asks first); Connect (SSH) from Inventory and Topology. |
| Remote terminal | Completed, in CI | xterm-compatible emulator in the WASM core (term.rs); extra keys row with sticky Ctrl; text size. |
| SFTP file operations | Completed, in CI | List, open, upload and download (16 MB), rename, move, new folder, delete; changes ask first. |
| Remote system information | Completed, in CI | One read-only command, read by the core: OS, uptime, load, CPU, memory, disks, network, users. |
| User-defined admin commands | Completed, in CI | Saved commands; the core rates each; changing or deleting commands ask first. |
| Connection history | Completed, in CI | Connections and commands, 300 newest, on the device; CSV and HTML exports. |
| Secure credential storage | Completed, in CI | Android Keystore AES-256-GCM vault; nothing secret in the browser or the agent; exports never hold a password or key. |
| SSH host-key verification | Completed, in CI | Trust on first use with the SHA-256 fingerprint; checked inside each host before any login; a changed key stops the connection. |
| Windows 10 agent password sign-in | Not verified | Depends on the computer's OpenSSH honouring SSH_ASKPASS_REQUIRE; key sign-in does not. |

### Phase 6, Service Monitoring (v0.9.0)

Strictly local: services must have a private, link-local or loopback IPv4 address. docs/SERVICES.md.

| Requirement | Status | Evidence or gap |
|---|---|---|
| Service checks | Built, CI pending | Web (HTTP, HTTPS), TCP port, SSH greeting, DNS; planned and judged by the core (svc.rs). |
| Schedules and thresholds | Built, CI pending | Interval 1 to 60 minutes, timeout, down after 1 to 3 failures, at most 25 services. |
| Background monitoring on Android | Built, CI pending | MonitorService foreground service with notification and Stop; alarms as a backstop; Doze measured on the emulator only. |
| Alerts | Built, CI pending | Down and back-up notifications, per service. |
| Uptime and history | Built, CI pending | 30 days; 24 h, 7 d, 30 d uptime; response graph; outages. |
| Reports | Built, CI pending | HTML, CSV, JSON, one service or all. |
| Browser | Built, CI pending | Paired phone: the phone's monitoring. Agent: the page checks while open. |
| Restart after reboot | Not done | Open the app and tap Start. |
| Packet capture | Dropped by Javed | "I already got pcap droid working". |

### Phases 7 to 10

Not implemented. Modules 7 to 9 are placeholder pages with their planned scope.

## Human approval status

v0.4.0 PRD (28 December 12:25 UTC): superseded by the master PRD (13:14 UTC).
Menu map: approved 28 December 12:56 UTC ("Draw them").
Architecture and the Phase 1 screens (dashboard, menu, Discovery): approved 28 December 13:46 UTC ("Go ahead ... do with this architecture we are following").
Phone server for phone browsers: asked for 28 December 16:31 UTC ("It should go everywhere where it's needed. And whatever the version we are on right now"); 16:33 UTC: one unified codebase for web page, web app and APK.
19:37 UTC: he wants to try it before publishing; test APK on the apk-drop branch. 19:41 UTC: his flow for the page: download the server after asking, then Start.
Phase 1 release: approved and published by Javed, 29 December 2026.
Phase 2 mock-ups (ten pictures): approved 29 December 2026 ("No netbird here. Its strictly local area network.").
Phase 2 release: approved and published by Javed, 29 December 2026, 20:51 UTC.
Phase 3 menu map: approved 29 December 2026, 22:08 UTC ("Go ahead do the next 2 one after another", Inventory then Diagnostics). Phase 3 mock-ups: approved 22:30 UTC ("Good").
Phase 3 test APK: works on his phone, 23:43 UTC ("Ok this wirked"). Phase 3 release: published by Javed, 30 December 2026, 00:51 UTC.
Phase 4 (Diagnostics) menu map: sent 29 December 23:34 UTC; build approved earlier ("Go ahead do the next 2"). Internet check: "Strictly local" (23:44 UTC), then on 30 December 10:48 UTC, after his first try of the test APK: "We need to add those checks that fail since it's only local" (DNS and internet checks added). Second test APK passed his Quick check; release published by Javed, 30 December 2026, 13:45 UTC.
Phase 6 (Service Monitoring) plan: relayed 1 January 2027 14:49 UTC; local only (18:48 UTC, "Just local is good enough"); no packet capture (18:46 UTC). Menu map: approved 2 January 03:22 UTC ("Draw them"). Mock-ups (24 pictures): approved 11:05 UTC ("Build it").
Phase 5 (Remote Administration) plan: "Go ahead" (30 December 14:09 UTC). Menu map: approved 14:57 UTC ("Draw them"). Mock-ups (24 pictures): approved 16:02 UTC ("Build it"). Phone pass on the third test APK: 1 January 2027, 11:53 UTC ("Perfect. It connects and all the options are running", "That's with the app").

## Architectural decisions

WASM ABI: one generic call, an operation name and a JSON argument in, JSON out (na_call). No generated bindings, no Rust dependencies.
The core plans every network step and interprets every answer. Hosts only execute actions of three kinds (reach, udp, neighbors) and enforce limits: private, link-local and loopback targets only, UDP only to DNS on the network's own DNS servers, NetBIOS and mDNS.
Reverse DNS: v0.3.0 used Android's resolver. The core now builds PTR queries and sends them to the network's DNS servers over UDP 53, so the logic is shared. To be documented in DISCOVERY.md.
Android UI: the shared web UI in a WebView, as the v0.4.0 PRD asks, replacing Compose.

## Test results

CI, 28 December 2026, branch v0.4.0: core 32 of 32 (40 of 40 with Topology), engine 8 of 8, browser 40 of 40, JVM 6 of 6, instrumented 6 of 6 on API 33 and on API 35, upgrade from v0.3.0 and real UI scan PASS on both emulators, no crash. Details: docs/VERIFICATION-0.4.0.md. Physical devices: not yet tested.

## Outstanding issues

v0.5.0's rare crash (the page messaging the app while its screen closes) is fixed in v0.6.0.

Physical-device acceptance not done yet, including Chrome on a phone through the server icon (step A8): the emulator images have Chrome 109 and 124, older than the Local Network Access prompt that current Chrome shows. Android 10 and later block the neighbor table, so MAC addresses on Android come only from NetBIOS (as in v0.3.0). The APK is signed with a public development key. github.io and Actions artifact downloads are blocked from the development environment, so the live site is checked from CI and a browser.