# Architecture (v0.6.0)

v0.4.0 restores the WASM-first design from MASTER_PRD.md: one Rust core compiled to WebAssembly holds the logic, one web app is the interface, and each platform adds only a thin host for what the web platform cannot do.

```
                 web/ (one web app: HTML, CSS, ES modules)
                      |  calls  netadmin_core.wasm  (core/, Rust)
                      |
     +----------------+---------------------------+
     |                                            |
  Android app (APK)                     Web page or installed PWA
  WebView + Kotlin host                 (GitHub Pages, any browser)
  (android/)                            no sockets of its own: it finds a
                                        local server on 127.0.0.1:47123
                                                  |
                        +-------------------------+------------------------+
                        |                                                  |
            on a phone: the APK's                           on a computer (or Termux):
            Network Administrator Server                    the Node local agent
            (same Kotlin host code)                         (backend/)
```

One codebase: the APK, the web page and the PWA run the same web app files and the same WASM file. CI checks this byte for byte: every file of the web app has the same SHA-256 inside the APK, in the web app build and on the live site. Only the layer under the page differs: the in-app bridge, the APK's server, or the Node agent, and all three carry out the same three kinds of action with the same limits.

## The WASM core (core/)

Rust, compiled for wasm32-unknown-unknown with no dependencies (opt-level z, LTO). It exports a small generic interface: na_alloc and na_free for memory, and na_call(operation, JSON input), which returns a status and a JSON result (na_result_ptr, na_result_len). The same file is used by the APK, the web app and the agent; CI checks that the WASM inside the APK has the same SHA-256 as the one in the web app.

What it does:

1. Address ranges: parsing, the private/link-local/loopback rule, the 1024-address limit, the suggested range for a network, and the v0.3.0 wording of every message (ipv4.rs).
2. Network description: turns the raw interface list a host reports into the networks the screen shows, with labels, suggested ranges and notes (net.rs).
3. Packets: DNS and mDNS queries and answers, NetBIOS name and node-status packets, and parsing of the three neighbor table formats (/proc/net/arp, ip neigh, arp -a) (wire.rs).
4. The discovery engine: a state machine that plans every step of a scan (which address to probe with which method and timeout, in which order, how many at once, which name lookups to send where, when to read the neighbor table), takes the results, and builds the device list and the "How these results were obtained" notes (engine.rs).
5. Converting a v0.3.0 saved result into the v0.4.0 format.
6. Network Topology (topo.rs, compare.rs): the map model, layout, SVG, HTML and snapshot files, and the comparison of two sets of results (v0.5.0).
7. Device Inventory (inventory.rs): merging each saved result into lasting records, matching by MAC or IP, New, Online and Offline, inferred kinds with their evidence, search, filters and sorting, the record's details, edits, and CSV, JSON and HTML files and import (v0.6.0). docs/INVENTORY.md has the rules.
8. Network Diagnostics (diag.rs): which tests a host can run, the plan of probes for each (all to local addresses), reading the answers into a verdict and values (loss, latency, jitter, open ports, DNS answers, traceroute hops, download speed), and HTML, JSON and CSV reports and import (v0.7.0). The screen runs the planned probes one at a time with the same host actions as a scan; the agent adds a trace action (system traceroute) and both servers a GET /api/speed/<bytes> download. The one exception to local-only targets is the Quick check's internet connection: a single TCP step to port 443 of a public address, marked purpose "internet", allowed by both hosts and nothing else. docs/DIAGNOSTICS.md has the details.
9. Remote Administration (remote.rs, term.rs): checking hosts (local IPv4 only), rating commands that change or delete things, the read-only system information command and reading its output, folder listings and paths, hosts JSON and history CSV and HTML files and import, and a VT100/xterm terminal emulator that turns the bytes from the host into screen rows and turns keys into bytes (v0.8.0). SSH itself is platform code, because a WebAssembly module cannot open a socket and an SSH library is large and security critical: the Android app uses JSch with Bouncy Castle and keeps passwords and keys in a vault encrypted with an Android Keystore key (host/SshRemote.kt, RemoteVault.kt, KeystoreVault.kt); the agent drives the computer's own ssh, sftp and ssh-keyscan (backend/lib/remote.mjs). Both answer the same requests, checked by the same kind of tests against a throwaway SSH server (scripts/ssh-fixture.sh). The host key is verified inside each host before any sign-in. docs/REMOTE.md has the details.
10. Service Monitoring (svc.rs): checking each service (local IPv4 only, kind, port, interval, timeout, down after, notify), the plan of one check (the bytes to send, how many to read, TLS or not), judging the answer (up or down and why: answered, timeout, refused, unreachable, closed, unexpected, http-error, no-name, dns-error), the words shown for each, status, uptime, response times, outages and the graph from the history, keeping 30 days, saying when a service went down or came back, and the HTML, CSV and JSON reports (v0.9.0). Hosts add one action, svc (connect, optional TLS, send, read, with the times to connect and to the first byte). Background checks on Android run in MonitorService, a foreground service, while no WebView is open, so the Kotlin host keeps a copy of the judge (host/MonitorStore.kt) that is tested against the core's own answers (tests/fixtures/svc-judge.json, written by the Rust tests); the screen shows the core's view of the same history. Background work is platform code by nature: a service, alarms, a wake lock and notifications. In a browser with the agent, the page itself runs the checks through the agent while it is open. docs/SERVICES.md has the details.

The core never touches the network itself. It returns actions, and the host carries them out. There are three kinds:

reach: probe one address with a list of steps (ICMP echo or a TCP connect to a port, each with a timeout); the host reports which step answered, the response time and how (echo, open, refused).
udp: send a few datagrams and listen for answers for a set time (DNS PTR to the network's DNS servers, mDNS, NetBIOS); the host returns the packets it received.
neighbors: read the operating system's neighbor table; the host returns the raw text of each source it tried.

The host also enforces the same safety rules before it opens anything: only private, link-local and loopback targets; UDP only to port 53 on the DNS servers the operating system reports, 137, 5353 and the mDNS group; small payloads, a limit on sends and a 10-second limit on listening.

## The web app (web/)

Plain ES modules, no framework and no build step. app.js holds the shell (top bar, menu drawer, side list on wide screens, theme, About) and the dashboard; modules.js lists the nine modules and the release each is planned for; discovery.js is the Network Discovery screen; lib/scan.js feeds host results to the core and publishes a snapshot five times a second; store.js keeps the last result per network in the browser's local storage. host.js chooses the host: the Android bridge, the local agent, or a plain browser that cannot scan. The service worker (sw.js) and manifest make it an installable PWA that opens offline; the service worker is not used inside the Android app, which loads the files from the APK.

## Android host (android/)

A plain Activity with one WebView. AndroidX WebKit's WebViewAssetLoader serves the web app from the APK's assets at https://appassets.androidplatform.net, and any other address is refused. The page talks to Kotlin through addWebMessageListener, limited to that origin. The Kotlin code:

MainActivity.kt: the WebView, Back through its history, edge-to-edge insets, file save and open dialogs, and a network-change callback.
host/Probes.kt: carries out reach, udp and neighbors with Java sockets and InetAddress.isReachable.
host/Rules.kt: the safety checks above, again on the Android side.
host/NetworkReader.kt: interfaces, addresses, gateway, DNS servers and connection type from ConnectivityManager.
host/LegacyStore.kt: reads the v0.3.0 SQLite result once, read-only, so it can be carried over.
host/ActionRunner.kt: carries out the core's actions with a pool of 64 probe threads and the Wi-Fi multicast lock for mDNS; shared by the bridge and the server.
host/HostBridge.kt: the in-app message channel.
host/AgentServer.kt, AgentService.kt, ServerActivity.kt: the phone server and its icon.

## The phone server (Network Administrator Server)

The APK has a second launcher icon. Tapping it starts AgentService, a foreground service with a notification and Stop, which runs AgentServer.kt on 127.0.0.1:47123. AgentServer serves exactly the local agent's interface below with the same ActionRunner the in-app bridge uses, so a browser on the phone (the web page or the installed PWA) scans with the app's own network code. It is plain sockets with no libraries. Like the Node agent it accepts browser calls only from the published web app and from pages on the device's own localhost (Origin and CORS), only requests addressed to 127.0.0.1 or localhost (a guard against DNS rebinding), and only JSON POST bodies (which forces a CORS preflight); the page marks its requests with targetAddressSpace "loopback" for Chrome's Local Network Access. tests/js/agent-contract.mjs is one contract test that both servers must pass.

On a phone browser the page offers Download the server (the tested APK, after asking) and Start the server, an intent:// link to netadmin://server/start that opens the server activity, with the APK download as Chrome's fallback when the app is not installed. A web page cannot see whether an app is installed, so the page says so and lets either button cover both cases.

For other devices on the network the same service, when the user turns on Allow other devices (off by default; the switch, address, pairing code and fingerprint are in the app's menu, read through the bridge's server request), starts a second AgentServer with its Lan settings: TLS on every address, port 47124. CertMaker.kt makes a self-signed certificate on the phone (EC P-256, SHA-256 with ECDSA, the phone's private addresses, 127.0.0.1 and localhost in Subject Alternative Name, server authentication only, 397 days), kept in a PKCS #12 file in the app's private storage and made again only when the phone has an address the certificate does not cover. Pairing.kt holds the 6-digit code and the paired devices (SHA-256 hashes of 32-byte random tokens): POST /api/pair with the code returns a token, which every request except health and pair must carry; the code stays until the user asks for a new one or five wrong codes are tried, which also make pairing wait 30 seconds. While other devices are allowed the service holds a partial wake lock and a low-latency Wi-Fi lock, so the server answers with the screen off. The certificate is made once and kept while it is valid, whatever the addresses, because each browser trusts that one certificate; the server listens on every address, so a network change only changes the address shown. Mobile data addresses are not offered. The host must be an address, never a name (DNS rebinding), and the page the phone serves itself (its own origin) is allowed beside the published web app. The phone also serves the web app's files on that port, so a browser can open the phone's address directly. On the page, AgentHost takes the address and token, marks requests with targetAddressSpace "local" where Chrome knows it, keeps the pairing in local storage, and the CSP allows https://*:47124. LanServerTest.kt tests the server with a real TLS handshake on the JVM; tests/ui/lan-mock.mjs stands in for the phone in the browser tests.

Each build is stamped with an id (the commit, by scripts/build-web.sh) in js/version.js, sw.js and build.json. The service worker keeps one cache per build and serves the network first, and the page compares its build with build.json at start and loads the new one once if they differ, so a browser's kept copy never outlives a new build. The header and About show the build.

## Local agent (backend/)

netadmin-agent.mjs is a small HTTP server on 127.0.0.1:47123 (GET /api/health, GET /api/host, POST /api/run streaming results, POST /api/cancel) that accepts calls from the published web app and from localhost. lib/host.mjs does the same three actions as the Android host with Node sockets and the system ping command. It also has a command line (info, scan) that runs the same WASM core and scan driver without a browser. In Termux on Android it reads $PREFIX/etc/resolv.conf, finds the gateway with ip route get when /proc/net/route is closed, and lists addresses with ip addr when Node cannot.

## What is not in WASM, and why

Code that has to be platform code: opening sockets, sending ICMP, reading the interface list and the neighbor table, the WebView itself, file dialogs and network-change notifications. WebAssembly has no access to the network or the operating system, and browsers do not let web pages open raw sockets at all; this is the reason a browser on its own cannot scan.

Code that is in JavaScript rather than Rust: the screens (the DOM is only reachable from JavaScript), local storage, the timer that batches results (lib/scan.js), and the small adapter that talks to each host (host.js). None of these decide what a scan does.

Measured share for v0.4.0, counting non-blank, non-comment lines outside test code: WASM core 2030 lines (Topology code not counted, it is not in this build); platform-specific code 1013 lines of Kotlin (Android, of which about 330 are the phone server) or 500 lines of Node (agent); shared JavaScript outside the screens 366 lines. So for the Android app 2030 of 3409 lines of non-interface code (60 percent) are in the WASM core, and for the agent 2030 of 2896 (70 percent). The phone server is platform code by nature: a server socket, an Android service and its notification. Every scan decision (what to probe, how, in which order, what a reply means, what is shown) is made in the core; the hosts only carry out the three actions.

## Saved data

Browser and PWA: local storage of that browser, keys netadmin.v1.scans (the latest result of each network), netadmin.v1.snapshots (Topology snapshots) netadmin.v1.inventory (Device Inventory, v0.6.0) netadmin.v1.diagnostics (Diagnostics history, v0.7.0) netadmin.v1.remote (Remote Administration hosts, commands and history, v0.8.0, never a password or key) and netadmin.v1.services (Service Monitoring services and checks when the page monitors through the agent, v0.9.0). The Android app keeps its monitored services and 30 days of checks in monitor.json in its private storage. Android also keeps the Remote Administration vault (trusted host keys, remembered passwords, the app's SSH keys) in its private storage, encrypted with AES-256-GCM under an Android Keystore key; the agent keeps trusted host keys in ~/.netadmin-agent/known-hosts.json. Android: the WebView's local storage inside the app's private storage. When v0.4.0 first starts after an upgrade it reads the v0.3.0 result from netadmin.db and files it under the matching network, marked "carried over from v0.3.0". Nothing is uploaded.
