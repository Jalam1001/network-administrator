# Verification report, v0.4.0 (Phase 1 of MASTER_PRD.md)

Build: branch v0.4.0, GitHub Actions run on the branch, 28 December 2026, then merged to main; the final main build (commit 0556dca, run 52326769290) passed the same checks again, including both emulators, the upgrade and the live-site check. All results below come from that run unless marked otherwise. Emulator results are from Android emulators, not physical devices. Physical-device testing is the acceptance step (docs/ACCEPTANCE-TEST.md) and has not been done yet.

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
| Physical devices (S26, OnePlus 8 Pro, Tab A9, Windows 10, WSL2, Kali) | docs/ACCEPTANCE-TEST.md | | NOT TESTED |

Same emulator, same 10.0.2.0/24 range, full scan through the real screen: v0.3.0 took 18.2 s (API 35) and 15.5 s (API 33); v0.4.0 took 14.4 s and 14.2 s.

## Measurements

APK size: 294,847 bytes in the final main build, SHA-256 8abf2a61...ffde41141d (v0.3.0: 1,113,351 bytes), 74 percent smaller. The release build from the tag is rebuilt and its own checksum is published beside it.
WASM core: 175,197 bytes, 75,234 bytes gzipped. With the Topology code (not shipped): 230,470 bytes.
Web app (dist): 261,606 bytes in 19 files.
Platform code in the APK: 95,028 bytes of dex.
Share of logic in WASM: 2030 lines of Rust outside tests (Topology excluded) against 655 lines of Kotlin and 342 lines of shared non-screen JavaScript: 67 percent of the Android app's non-interface code, 72 percent with the Node agent (466 lines) instead of Kotlin. Every scan decision is in the core. Method: non-blank, non-comment lines, counted on the source tree; docs/ARCHITECTURE.md.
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
Not checked by automation: a real Wi-Fi network with other devices, mDNS and NetBIOS answers from real devices, Windows and macOS hosts for the agent, installing the PWA on a phone.
Fixed during this verification: the dashboard cards now name the planned release, and the elapsed time no longer wraps on phones. The hosts accepted IPv4 addresses with leading zeros (such as 192.168.1.010); both now refuse them, as the core does.
