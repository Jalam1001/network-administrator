# Verification report, v0.5.0 (Phase 2 of MASTER_PRD.md, Network Topology)

Build: branch v0.5.0, 29 December 2026, CI run 52600309561 (commit ebf75e2). Every check below passed in that run unless marked otherwise. The main build after the merge repeats all of them and adds the live-site checks and the test APK. Emulator results are from Android emulators, not physical devices. On 29 December 2026 (20:50 UTC) Javed tested the test APK (build 224dbb3, SHA-256 cfb5fe67a767567316891c0abb33a4101b93162482e50301153ef7f4869368a3) and the web app on his two phones, the OnePlus 8 Pro and the Galaxy S26: "Ok tested works on both phones". See Physical devices below.

Scope set by Javed (29 December): "No netbird here. Its strictly local area network." Scans stay limited to private, link-local and loopback addresses, as in v0.4.0. A VPN network that Discovery scanned is drawn like any other network; no VPN overlay range (NetBird 100.64.0.0/10) is scanned. VPN work is Phase 8 (v0.11.0).

## Environment

CI runner: GitHub-hosted ubuntu-24.04. Rust 1.100.1, wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright 1.49.1. JDK 17, Android SDK 35.
Emulators: sdk_gphone64_x86_64, Android 13 (API 33) with WebView and Chrome 109.0.5414.123, and Android 15 (API 35) with WebView and Chrome 124.0.6367.219.

## Topology (new in v0.5.0)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Core unit tests (Discovery engine, Topology, comparison) | all pass | 43 of 43 | PASS |
| Topology through the real WASM core (tests/js/topology.test.mjs): groups, roles, verified and inferred edges with evidence, inferred routes only on request, details with sources, comparison, marks, exports, import checks | all pass | 8 of 8 | PASS |
| No physical link drawn | no cable, switch port or access point on the map | none, in the core test and the browser test | PASS |
| Browser: map drawn from the saved scan, Source drop-down, legend | as described | 10 devices from a loopback scan; legend says "not cables" | PASS |
| Browser: zoom in, drag to pan, Fit | scale changes, map moves, Fit restores | 0.871 to 1.088, moved, restored | PASS |
| Browser: tap a device, details with each connection marked; close | as described | as described | PASS |
| Browser: Show inferred routes to the gateway | map redrawn with the box ticked | redrawn (that scan had no inferred route to draw) | PASS |
| Browser: List view | the same devices | 10 rows | PASS |
| Browser: Snapshot menu, Save snapshot | 4 entries; kept on this device | 4 entries; saved in the browser's storage | PASS |
| Browser: Export as SVG, JSON and HTML | files saved; SVG without app hooks; JSON is a snapshot file; HTML without scripts | about 8.8 KB, 16 KB and 15 KB files, as expected | PASS |
| Browser: Compare the snapshot with a later, wider scan | 4 new addresses | 4 New, 0 Gone, 0 Changed, 8 Same; matching rule shown | PASS |
| Browser: Show changes on the map | New devices marked | marked | PASS |
| Browser: Import a file; refuse a file that is not a snapshot | imported and shown; refused with a reason | as expected | PASS |
| Browser: open the saved snapshot from the drop-down; Delete a snapshot | same map; removed, back to the latest scan | as expected | PASS |
| Browser: Refresh from the map | re-checks the listed devices and redraws | "Refreshed Ethernet · eth0 · 10.1.0.0/20." | PASS |
| Browser: dark theme map; wide screen with details beside the map | as described | as described | PASS |
| Browser: Topology with no results, and in a plain browser | says so and links to Discovery; Refresh off | as expected | PASS |
| Instrumented test, API 33 and 35: Topology after a scan through the screen, the gateway's details | gateway 10.0.2.2 on the map, details with Verified | as expected on both | PASS (emulator) |
| Real UI run through adb and uiautomator: Network Topology, then a device's details | map and details shown | shown on both | PASS (emulator) |
| Upgrade: install the published v0.4.0 APK, scan in it, install v0.5.0 over it | installs as an update, version 0.5.0, the v0.4.0 result shown, Topology draws it | UPGRADE: PASS, SAVED RESULT CARRIED OVER: PASS, Topology drew it, on both | PASS (emulator) |

## v0.4.0 features, tested again (version integrity)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Browser checks from v0.4.0: dashboard, modules, Discovery without and with the local agent, range checks, permission box, scan, navigation during a scan, Stop, saved result, Refresh, Clear, agent stop and reconnect, themes, PWA, new build replaces the kept copy, phone browser Download and Start | all pass | all pass (part of 94 of 94) | PASS |
| Network access from another device (stand-in phone): certificate step, wrong code refused, pairing, scan, slow phone not taken for a stopped one, Forget, page served by the phone, second browser with the same code | all pass | all pass (part of 94 of 94) | PASS |
| Discovery engine tests on loopback | all pass | 10 of 10 (with the 8 Topology tests: 18 of 18) | PASS |
| JVM unit tests of the Android host (probes, limits, phone server, pairing, https server) | all pass | 24 of 24 | PASS |
| Instrumented tests, API 33 and 35 (host, web app in the WebView, phone server, Start in a Chrome Custom Tab) | 8 of 8 on each | 8 of 8 on each | PASS (emulator) |
| Phone server contract, from the runner | 14 of 14 | 14 of 14 on both | PASS (emulator) |
| Web app in Chrome on the emulator through the phone server; Start with the app missing | connects, scans, view-only after Stop; download fallback | PASS on both | PASS (emulator) |
| Second phone through https with pairing, screen off and idle (the case Javed's hardware test passed in v0.4.0) | no failed health check, code unchanged | 25 checks, 0 failed, slowest 101 ms (API 33) and 86 ms (API 35) | PASS (emulator) |
| Crash log | no crash | no crash on both | PASS (emulator) |

## APK and core

| Check | Expected | Actual | Result |
|---|---|---|---|
| Version consistent | 0.5.0 everywhere | "version 0.5.0 consistent" | PASS |
| APK app id and version | io.github.jalam1001.netadmin, versionCode 500, 0.5.0, same signing key | as expected | PASS |
| APK permissions | the same as v0.4.0, nothing new | INTERNET, ACCESS_NETWORK_STATE, CHANGE_WIFI_MULTICAST_STATE, FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE, POST_NOTIFICATIONS, WAKE_LOCK | PASS |
| Same WASM core in the APK and the web app; every web file in the APK byte for byte | identical | 20 of 20 files identical | PASS |
| Sizes | | APK 421,373 bytes (v0.4.0 test build 333,154); WASM core 251,763 bytes (v0.4.0 175,197; Topology and comparison add about 77 KB) | measured |
| Memory after the UI run | | TOTAL PSS 76.4 MB (API 33), 59.0 MB (API 35) | measured (emulator) |
| Full scan through the screen, 10.0.2.0/24 | | 14.1 s (API 33), 15.4 s (API 35) | measured (emulator) |

## Physical devices

| Check | Expected | Actual | Result |
|---|---|---|---|
| Test APK 224dbb3 and the web app on the OnePlus 8 Pro and the Galaxy S26 (Javed, 29 December 2026) | works | his words: "Ok tested works on both phones" | PASS (hardware) |
| Which steps he tried | | he did not list them; his report covers the app and the web app working on both phones | |
| Export on a phone (Android's save dialog), snapshot comparison over time (T3), Export as HTML (T4) | | not mentioned in his report | NOT TESTED on a phone |
| Tab A9, and computers with the agent (Windows 10, WSL2, Kali) | | | NOT TESTED |

The release is built from main after this report was added; it differs from the tested build 224dbb3 only in this file and PROJECT_STATUS.md (no code, web or Android change), as in v0.4.0. The build id in the header will be the release commit.

## Release

Javed published v0.5.0 on 29 December 2026, 20:51 UTC, at main 359064d (docs only since the tested build 224dbb3). The release build ran every check again; the Android 15 emulator needed two re-runs for test-timing problems (a Chrome Custom Tab check, the UI driver waiting for the top bar after a theme switch, and one crash described below), then passed. Checked afterwards: 16 files attached; the APK (421,377 bytes) matches its .sha256 file; the WASM core, web zip and agent zip match checksums-other.sha256; the APK is signed with the same key as v0.4.0 (certificate SHA-256 2e6dbc48...cc27); latest release = v0.5.0, so the website's download link serves it; upgrade from v0.4.0 passed on both emulators in the release build.

## Open defects

1. Android, rare: if the page sends a message to the app just as the app's screen closes, the app can crash (seen once in an emulator test as RejectedExecutionException in HostBridge; the same code is in v0.4.0). A fix is ready on branch fix-after-v0.5.0 for the next release; not in v0.5.0.
