# Verification report, v0.6.0 (Phase 3 of MASTER_PRD.md, Device Inventory)

Build: branch v0.6.0, 29 December 2026, CI run 52627904532. Every check below passed in that run unless marked otherwise. The main build after the merge repeats all of them and adds the live-site checks and the test APK. Emulator results are from Android emulators, not physical devices. On 29 December 2026 (23:43 UTC) Javed tried the test APK: "Ok this wirked". See Physical devices below.

Approvals: menu map, 29 December 22:08 UTC ("Go ahead do the next 2 one after another", answering the menu map and the phase list: Inventory, then Diagnostics). Mock-ups (13 pictures taken from the real web app with made-up sample data, in the project files, v0.6.0-mockups): 22:30 UTC, "Good". Scope as for v0.5.0: strictly local area network.

## Environment

CI runner: GitHub-hosted ubuntu-24.04. Rust 1.100.1, wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright 1.49.1. JDK 17, Android SDK 35.
Emulators: Android 13 (API 33) and Android 15 (API 35), x86_64, Pixel 6 profile, with their own WebView and Chrome.

## Device Inventory (new in v0.6.0)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Core unit tests (Discovery engine, Topology, comparison, Inventory) | all pass | 58 of 58 (15 of them Inventory: first build, merge once, new/offline/moved, seeded not New, different MAC on the same IP, Refresh, stopped scan, public addresses skipped, list, details tags, edits, exports and import, value round trip, ISO times, ABI) | PASS |
| Inventory through the real WASM core (tests/js/inventory.test.mjs), with the Topology sample data | all pass | 9 of 9 | PASS |
| Browser: Open in Inventory from Discovery picks that network; every device the scans found is listed | as described | 12 devices | PASS |
| Browser: kept in the core's format in the browser's storage | as described | as described | PASS |
| Browser: addresses first found by a later scan are New; banner counts them | 4 New (127.0.0.9 to .12 after the .1 to .8 scan) | 4 New, banner says so | PASS |
| Browser: Search by IP, keyboard stays in the box | only matching rows | as expected | PASS |
| Browser: Filter menu; tick New | status, details and kind boxes; only New rows | as expected | PASS |
| Browser: Sort by IP address | ascending addresses | 127.0.0.1, .2, .3, .4 ... | PASS |
| Browser: Mark as seen | New cleared | cleared | PASS |
| Browser: a device's record | Identity, Network, Kind, Seen, History; values verified unless marked; Manufacturer Unavailable with the reason | as expected | PASS |
| Browser: Edit label, kind and notes | saved and shown | as expected | PASS |
| Browser: Show in Topology, then Open in Inventory from the map | the map with the device picked; back to its record | as expected | PASS |
| Browser: Export as CSV, JSON and HTML | files saved; CSV with header and label; HTML without scripts | about 4 KB, 14 KB and 4.4 KB, as expected | PASS |
| Browser: Forget (asks first), Import the JSON back; refuse a wrong file | removed; back with label and notes; refused with a reason | as expected | PASS |
| Browser: Refresh from Inventory | re-checks the listed devices | "Refreshed Ethernet · eth0 · ..." | PASS |
| Browser: kept after a reload; dashboard card counts known devices; dark theme; wide screen with the record beside the list; Inventory with no results in a plain browser | as described | as described | PASS |
| Instrumented test, API 33 and 35: after a scan through the screen, the gateway's record in Inventory, inferred a Router, with History and Unavailable values | as described | as expected on both | PASS (emulator) |
| Real UI run through adb and uiautomator: Device Inventory list, then a device's record | shown | shown on both ("4 devices shown of 4: 4 online, 0 offline") | PASS (emulator) |
| Upgrade: install the published v0.5.0 APK, scan in it, install v0.6.0 over it | installs as an update; the v0.5.0 result shown; Topology draws it; Inventory built from it, nothing New | UPGRADE: PASS, SAVED RESULT CARRIED OVER: PASS, "4 devices shown of 4: 4 online, 0 offline", on both | PASS (emulator) |

## v0.5.0 and v0.4.0 features, tested again (version integrity)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Topology browser checks (map, zoom, pan, details, inferred routes, list, snapshots, exports, compare, marks, import, delete, refresh, dark, tablet) | all pass | all pass (part of 126 of 126) | PASS |
| Browser checks from v0.4.0: dashboard, Discovery with and without the local agent, range checks, permission box, scan, Stop, saved result, Refresh, Clear, agent stop and reconnect, themes, PWA, new build replaces the kept copy, phone browser Download and Start | all pass | all pass (part of 126 of 126) | PASS |
| Network access from another device (stand-in phone): certificate step, wrong code refused, pairing, scan, slow phone not taken for a stopped one, Forget, page served by the phone, second browser with the same code | all pass | all pass (part of 126 of 126) | PASS |
| Discovery engine and Topology tests on loopback | all pass | 27 of 27 with Inventory | PASS |
| JVM unit tests of the Android host | all pass | 24 of 24 | PASS |
| Instrumented tests, API 33 and 35 | 8 of 8 on each | 8 of 8 on each | PASS (emulator) |
| Phone server contract | 14 of 14 | 14 of 14 | PASS (emulator) |
| Second phone through https with pairing, screen off and idle (Javed's v0.4.0 hardware pass) | no failed health check | 25 checks, 0 failed on both (slowest 371 ms and 23 ms) | PASS (emulator) |
| Topology in the real UI run, and Topology drawing the result v0.5.0 saved after the upgrade | shown | shown on both | PASS (emulator) |

## Crash fix

The rare crash found in v0.5.0's release run (a message from the page arriving while the app's screen closes, RejectedExecutionException in HostBridge) is fixed: the bridge drops messages after the screen closes and sends replies off the closing executor. No crash in this run on either emulator. The exact timing is hard to reproduce on purpose, so the fix is checked by the absence of the crash, not by a test that forces it.

## APK and core

| Check | Expected | Actual | Result |
|---|---|---|---|
| Version consistent | 0.6.0 everywhere | "version 0.6.0 consistent" | PASS |
| APK app id and version | io.github.jalam1001.netadmin, versionCode 600, 0.6.0, same signing key | as expected | PASS |
| APK permissions | the same as v0.5.0, nothing new | unchanged | PASS |
| Every web file in the APK byte for byte | identical | 21 of 21 files identical | PASS |
| Sizes | | APK 561,641 bytes (v0.5.0 421,377); WASM core 381,395 bytes, 140,067 gzipped (v0.5.0 251,763; Inventory adds about 130 KB, mostly its text and file writers); Kotlin dex 133,752 bytes | measured |
| Memory after the UI run | | TOTAL PSS 54.1 MB (API 33), 80.3 MB (API 35) | measured (emulator) |
| Full scan through the screen, 10.0.2.0/24 | | 14.2 s on both | measured (emulator) |

The WASM core is stored uncompressed in the APK so WebView can stream it; the size will be looked at in Phase 10 (WASM binary optimization).

## Physical devices

| Check | Expected | Actual | Result |
|---|---|---|---|
| Test APK (build a21b029, 561,641 bytes, SHA-256 aa629ca8eeebcf67a648fb122ceb18472d14330d6f37ef8c876e55292c5f461d) on his phone (Javed, 29 December 2026, 23:43 UTC) | works | his words: "Ok this wirked" | PASS (hardware) |
| Which steps he tried, and on which phone | | he did not list them | |
| Upgrade over v0.5.0 on a phone (I1), New after a later scan (I2), label and notes (I3), Export and Show in Topology (I4) | | not mentioned in his report | NOT TESTED on a phone |
| Tab A9, and computers with the agent (Windows 10, WSL2, Kali) | | | NOT TESTED |

The release is built from main after this report was added; it differs from the tested build a21b029 only in this file and PROJECT_STATUS.md (no code, web or Android change). The build id in the header will be the release commit.

## Release

Javed published v0.6.0 on 30 December 2026, 00:51 UTC, at main 514d16c (since the tested build a21b029: this report, PROJECT_STATUS.md and the emulator UI driver script; no app change). The release build ran every check again and passed on both emulators. Checked afterwards: 16 files attached; the APK (561,641 bytes) matches its .sha256 file; the WASM core, web zip and agent zip match checksums-other.sha256; app id io.github.jalam1001.netadmin, versionCode 600; signed with the same key as v0.5.0 (certificate SHA-256 2e6dbc48...cc27); inside the APK, every file is the same as in the test APK Javed tried except the three files that carry the build id (build.json, js/version.js, sw.js); latest release = v0.6.0, and the website's download link answers.

## Open defects

None known.
