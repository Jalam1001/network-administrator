# Verification report, v0.4.0 (Phase 1 of MASTER_PRD.md)

Build: branch v0.4.0, 28 December 2026, merged to main; the final main build (commit dc8c558) passed every check, including both emulators, the upgrade, the phone server in Chrome and the live-site checks. All results below come from that run unless marked otherwise. Emulator results are from Android emulators, not physical devices. Physical-device testing is the acceptance step (docs/ACCEPTANCE-TEST.md) and has not been done yet.

## Environment

CI runner: GitHub-hosted ubuntu-24.04. Rust 1.100.1, wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright 1.49.1. JDK 17, Android SDK 35.
Emulators: sdk_gphone64_x86_64 (Pixel 6 profile), Android 13 (API 33) with WebView 109.0.5414.123, and Android 15 (API 35) with WebView 124.0.6367.219.

## Results

| Check | Expected | Actual | Result |
|---|---|---|---|
| Version consistent (VERSION, core, web app, service worker, site, README) | 0.4.0 everywhere | "version 0.4.0 consistent" | PASS |
| Core unit tests, v0.4.0 build | all pass | 32 of 32 | PASS |
| Core unit tests with the Topology code (v0.5.0 work, not shipped) | all pass | 40 of 40 | PASS |
| Discovery engine tests, Node host on loopback (ported from v0.3.0's engine tests) | all pass | 8 of 8 | PASS |
| Local agent command line: info, then a scan of 127.0.0.1-127.0.0.4 | networks listed, scan completes | 4 devices, 2.5 s, complete | PASS |
| Browser tests, headless Chromium (dashboard, 9 modules and Back, Discovery without agent, agent connect, range checks, permission box, scan, navigation during a scan, Stop, saved result after reload, Refresh, Clear, dark theme, wide layout, PWA manifest and service worker) | all pass | 40 of 40 | PASS |
| JVM unit tests of the Android host | all pass | 6 of 6 | PASS |
| APK signed, app id, version | io.github.jalam1001.netadmin, versionCode 400, 0.4.0, same key as before | as expected; signer "Network Administrator public development key" | PASS |
| APK permissions | INTERNET, ACCESS_NETWORK_STATE, CHANGE_WIFI_MULTICAST_STATE only | as expected | PASS |
| Same WASM core in the APK and the web app | identical SHA-256 | 9f9780fb...ac7ac2450 in both | PASS |
| APK assets are exactly the web app's files; WASM stored uncompressed | yes | yes | PASS |
| Instrumented tests, API 33 and API 35 (host: networks, gateway probe, DNS over UDP, neighbor table; web app in the WebView: core loads, self-test 8 of 8, 9 cards, scan through the screen, Stop) | 6 of 6 on each | 6 of 6 on each | PASS (emulator) |
| Upgrade: install the published v0.3.0 APK, scan in it, install v0.4.0 over it | installs as an update, version 0.4.0 | UPGRADE: PASS on both | PASS (emulator) |
| v0.3.0 saved result shown after the upgrade | "carried over from v0.3.0" with the v0.3.0 devices | shown on both, 4 devices in 10.0.2.1-10.0.2.254 | PASS (emulator) |
| Real UI run of the release APK through adb and uiautomator: dashboard, a Planned module, system Back, Discovery, permission box, full scan, results, dark theme | completes, device cards shown | 4 devices on both | PASS (emulator) |
| Crash log | no crash | no crash on both | PASS (emulator) |
| GitHub Pages deploy and live-site check | landing page, web app at /app/, live WASM equals this build | landing 200 and mentions v0.4.0, /app/ 200, live WASM SHA-256 equals the build, manifest, service worker, icons and screenshots 200 | PASS |
| Physical devices: OnePlus 8 Pro as the phone server, S26 as the other device (Javed, 29 December, build 9b581ab) | acceptance step A10 | see the network section below | PASS (hardware, A10 only) |
| Physical devices: the other acceptance steps (A1 to A9) on the S26, OnePlus 8 Pro and Tab A9; Windows 10, WSL2 and Kali with the agent | docs/ACCEPTANCE-TEST.md | | NOT TESTED |

Same emulator, same 10.0.2.0/24 range, full scan through the real screen: v0.3.0 took 18.2 s (API 35) and 15.5 s (API 33); v0.4.0 took 14.4 s and 14.2 s.

## One codebase: web page, installed web app and APK

| Check | Expected | Actual | Result |
|---|---|---|---|
| Every web app file in the APK, byte for byte | same SHA-256 for each file | 18 of 18 files identical (apk-report.txt) | PASS |
| Every file of the live web app (the page and the installed PWA load the same files) against the build | same SHA-256 for each file | 18 of 18 files identical, from the live site after the deploy | PASS |
| Only the layer under the page differs | in-app bridge, phone server or Node agent | the bridge and the phone server share ActionRunner.kt; the phone server and the Node agent pass the same 14 contract checks (tests/js/agent-contract.mjs) | PASS |

## Phone server (Network Administrator Server icon)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Server unit tests on the JVM (health, origins, host name guard, preflight, JSON only, streamed answers, cancel, busy port) | all pass | 8 of 8 | PASS |
| Node agent against the same contract, plus the host-name guard | all pass | 2 of 2 test files, 14 contract checks | PASS |
| Icon starts the server, scans through it, Stop ends it (instrumented test) | server answers, gateway probe works, public address refused, stops | server up in 5.7 s (API 35) and 6.6 s (API 33), gateway answered, 8.8.8.8 refused, stopped | PASS (emulator) |
| Phone server against the contract, from the runner through adb forward | 14 of 14 | 14 of 14 on API 33 and 35 | PASS (emulator) |
| This build's web app in Chrome on the emulator (Chrome 124 on Android 15, Chrome 109 on Android 13), through the phone server | page connects by itself, scans, goes view-only when the server stops | connected by itself in 10 to 12 s, scan complete with 4 devices, view-only 3 to 5 s after Stop | PASS (emulator) |
| Browser tests: the page finds the Node agent by itself, goes view-only when it stops, reconnects when it is back | no button pressed | found 3.0 s after the agent started; view-only and reconnect both seen | PASS |
| The live page (https://jalam1001.github.io) in current desktop Chromium 161 with the Node agent | asks for one tap while permission is "prompt"; after Allow connects by itself and scans; next visit connects with no tap | as expected; scan of 127.0.0.1-127.0.0.4 complete, 4 devices, 2.7 s (Allow given through the DevTools protocol, no person on CI) | PASS |
| The live page in Chrome 124 on the Android 15 emulator through the phone server | connects by itself, scans, view-only after Stop | connected in 17.5 s with no prompt, scan complete with 3 devices, view-only 5.1 s after Stop | PASS (emulator) |
| Phone browser page: Download the server asks first and points at the tested APK; Start the server is an intent link to the app with the APK download as fallback (browser test, Android user agent) | as described | as described | PASS |
| Start the server on the page in Chrome, with the server off (Android 13 and 15 emulators) | server starts, page connects by itself | server running in 2.8 to 4.1 s, page connected 3.3 to 3.5 s later, scan complete, view-only after Stop | PASS (emulator) |
| Start the server in a Chrome Custom Tab, as the Claude app opens links (Chrome 109 and 124) | server starts, page connects by itself | server running in 1.0 to 1.7 s, page connected | PASS (emulator) |
| Start the server with the app not installed | Chrome goes to the APK download | Chrome asked "Do you want to download network-administrator-v0.4.0-test.apk anyway?" (not answered by the test) | PASS (emulator) |
| A new build replaces the copy a browser kept | next visit shows the new build, by itself | build id changed on the next visit with no other step | PASS |
| Header and About show the build id | build id, never "dev" on the published site | as expected | PASS |
| Chrome on a physical phone | | | NOT TESTED (acceptance step A8) |

What Chrome does: current Chromium (161 on the CI runner) applies Local Network Access. A public page such as github.io may reach 127.0.0.1 only after the person allows it; until then the permission reads "prompt" and Chromium refuses the request ("Permission was denied for this request to access the loopback address space"). The page therefore does not poll in that state: it shows "Connect to the server", and the tap lets Chromium ask. After Allow the page connects by itself, and on later visits it connects with no tap. The Chrome versions on the emulator images (109 and 124) are older and connect with no prompt. Which Chrome version Javed's phones run, and the exact wording of its prompt there, is for acceptance step A8.

## Other devices on the network (phone server over https)

Certificate approach: a self-signed certificate made on the phone (CertMaker.kt: EC P-256, SHA-256 with ECDSA, the phone's private addresses, 127.0.0.1 and localhost in Subject Alternative Name, server authentication only, not a CA, 397 days). No certificate authority issues a certificate for an address on a home network, and a public name for the phone would need a domain and DNS for every user, so this is the approach that works without setup. Each browser warns once; after Proceed it keeps the exception for that address.

| Check | Expected | Actual | Result |
|---|---|---|---|
| Server tests on the JVM (LanServerTest, 10 tests: real TLS handshake with host name check, pairing, token, the code stays for a second device, New pairing code, 5 wrong codes then a new code and a 30 s wait, forget, health within 1.5 s during a long scan, web app files, origins, address-only host) | all pass | 10/10 | PASS |
| A client with the normal trust store | refuses the phone's certificate | refused (SSL handshake) | PASS |
| Browser tests with a stand-in for the phone (address box, untrusted certificate message, wrong code, right code, scan, a 4 s health answer is not taken for a stop, next visit connects by itself, Forget, the phone's own page shows only pairing and fills its address, a second browser pairs with the same code) | as described | 63/63 browser checks | PASS |
| App menu on Android 13 and 15 emulators: Allow other devices off by default; on: address, code and fingerprint shown; notification shows the same address and code | as described | address https://10.0.2.16:47124, 6-digit code, SHA-256 fingerprint; notification matches | PASS (emulator) |
| Chrome 109 and 124 open the phone's address | certificate warning | "Your connection is not private ... NET::ERR_CERT_AUTHORITY_INVALID"; Advanced: "This server could not prove that it is 10.0.2.16 ... Proceed to 10.0.2.16 (unsafe)" | PASS (emulator) |
| After Proceed: the page the phone serves pairs with the code and scans | connected, scan complete | paired in 0.1 to 1.3 s, "Scan complete: 4 devices" in 40 to 53 s | PASS (emulator) |
| A page from another origin (localhost copy, and the live github.io page in the main run) pairs with the same code | paired, code unchanged | paired; the code stayed the same | PASS (emulator) |
| A second phone (played from the test machine) runs a full 254-address scan batch while the phone's screen is off and Android holds it in light idle, checking health every 3 s | no missed check, scan finishes | 25 checks on each emulator, none failed, slowest 115 to 333 ms; 254 of 254 answers; the server's wake lock was held | PASS (emulator) |
| Allow other devices turned off | the page stops using the phone, its https address stops answering | stopped within 0.2 to 1.9 s; "Failed to fetch" after | PASS (emulator) |
| Live github.io page in the newest Chromium (161) reaching https on a private address (10.1.0.216, stand-in for the phone) | permission asked, then pairs and scans | the local-network permission reads "prompt"; Chromium refuses until it is allowed ("Permission was denied for this request to access the local address space"); after Allow, paired and "Scan complete: 4 devices" | PASS (stand-in) |
| A real phone and a second device on a real Wi-Fi network (Javed, 29 December 14:12 UTC, test APK build 9b581ab: OnePlus 8 Pro running the server with Allow other devices on, S26 connected with the address, port and pairing code) | connects, the code stays the same, a scan of the local network finishes | connected; "the pairing code didn't change"; the scan "found all the devices": 7 on both phones | PASS (hardware) |
| First two-phone test (28 December, build c12e354) | as above | phone 2 lost the server partway through a scan and phone 1's code changed; fixed in 9b581ab (see Open defects) | FAIL, fixed |

What Javed will see the first time on each other device: the certificate warning above (Chrome; other browsers word it their own way), and on newer Chrome a question whether the page may reach devices on the local network. The emulator images' Chrome (109, 124) does not ask the second question; Chromium 161 does.

## Measurements

APK size: 332,238 bytes with the phone server and network access (main build c12e354, the test APK on the apk-drop branch, SHA-256 19ce494bb285cbb2ca51834244484e791cb181ef3ff4831ad0937aa6550b46f3); 304,703 with the phone server only, 294,847 before it; v0.3.0: 1,113,351 bytes, so 70 percent smaller than v0.3.0. The release build from the tag is rebuilt and its own checksum is published beside it.
WASM core: 175,197 bytes, 75,234 bytes gzipped. With the Topology code (not shipped): 230,470 bytes.
Web app (dist): 261,606 bytes in 19 files.
Platform code in the APK: 132,848 bytes of dex (107,492 before network access, 95,028 before the phone server).
Share of logic in WASM: 2030 lines of Rust outside tests (Topology excluded) against 1013 lines of Kotlin (about 330 of them the phone server) and 366 lines of shared non-screen JavaScript: 60 percent of the Android app's non-interface code, 70 percent with the Node agent (500 lines) instead of Kotlin. Every scan decision is in the core. Method: non-blank, non-comment lines, counted on the source tree; docs/ARCHITECTURE.md.
Startup: Android cold start to first frame (am start TotalTime) 1,035 to 1,638 ms on API 35 and 1,324 to 2,414 ms on API 33; app ready with the core loaded and self-tested, measured in the instrumented test, 1,800 ms (API 35) and 3,005 ms (API 33). Browser: page ready in 142 ms, WASM core loaded in 8.6 ms (headless Chromium on the runner).
Scan time: 254 addresses on the emulator, 13.0 to 14.4 s; 8 loopback addresses through the browser and agent, 2.7 s.
Stop: 61 ms (API 35) and 160 ms (API 33) in the WebView, 33 ms in the browser.
Memory after a full scan, dumpsys meminfo TOTAL PSS: 66,641 kB (API 35), 79,883 kB (API 33).

## Logs

Attached to the release and kept as CI artifacts: core-test-report.txt, engine-test-report.txt, agent-cli-report.txt, web-ui-report.txt (with web-ui screenshots in the web-reports artifact), android-unit-test-report.txt, apk-report.txt, emulator-api33 and emulator-api35 instrumented-tests and release-apk-checks logs with screenshots.

## Open defects and limits

No open defects from the automated tests.
On Android 10 and later the neighbor table cannot be read (EACCES on /proc/net/arp, netlink refused), as in v0.3.0, so MAC addresses come only from NetBIOS. Unchanged and documented.
Reverse DNS now goes straight to the network's DNS servers. On the emulator the DNS query to 10.0.2.3 got an answer; whether this helps with Private DNS on a real phone is still to be checked (acceptance step A5).
Not checked by automation: a real Wi-Fi network with other devices (the phone server for other devices was tested on the emulator's own address and with a stand-in on the CI runner), mDNS and NetBIOS answers from real devices, Windows and macOS hosts for the agent, installing the PWA on a phone.
Fixed after Javed's two-phone test (29 December): phone 2 lost the server partway through a scan while phone 1's notification still showed, with another code. The code changed because the old rule gave a new code after each pairing (the page never re-pairs by itself, and health checks never count as wrong tries); the code now stays until New pairing code. The most likely cause of the drop is phone 1 sleeping with its screen off (a foreground service alone keeps neither the CPU nor Wi-Fi awake) together with the page's 2 s wait and a single missed check: the server now holds a wake lock and a low-latency Wi-Fi lock while other devices are allowed, and the page waits 8 s and needs two missed checks. Also: the certificate is no longer replaced when an address changes (that would have made a trusting browser fail silently), mobile data addresses are not offered, a chunked request body is refused plainly, and the page the phone serves shows only pairing. The emulators could not reproduce a real phone's sleep, so this fix waits for Javed's retest.
Fixed during this verification: a browser could keep showing an older copy of the page after a new build (seen on Javed's phone); each build now has an id, its own cache and a check at start. Inline style attributes that the page's Content Security Policy blocked (spacing in the menu and About; the browser tests now fail on any such violation); the page now connects by itself instead of waiting for a Connect press; the dashboard cards now name the planned release, and the elapsed time no longer wraps on phones. The hosts accepted IPv4 addresses with leading zeros (such as 192.168.1.010); both now refuse them, as the core does.
