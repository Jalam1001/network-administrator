# Verification report, v0.7.0 (Phase 4 of MASTER_PRD.md, Network Diagnostics)

Build: branch v0.7.0, 30 December 2026, CI run 52661231476 (commit a6ff06b). Every check below passed in that run unless marked otherwise. The main build after the merge repeats all of them and adds the live-site checks and the test APK. Emulator results are from Android emulators, not physical devices. Physical devices: see below; not yet tried.

Approvals: build approved with Inventory on 29 December 22:08 UTC ("Go ahead do the next 2 one after another"). Menu map sent 23:34 UTC; internet check: "Strictly local" (23:44 UTC). Mock-ups (16 pictures from the real web app and core, with made-up sample answers, in the project files, v0.7.0-mockups) were sent as work went on, as he asked; no answer needed to continue.

## Environment

CI runner: GitHub-hosted ubuntu-24.04. Rust (core/rust-toolchain.toml), wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright 1.49.1. JDK 17, Android SDK 35.
Emulators: Android 13 (API 33) and Android 15 (API 35), x86_64, Pixel 6 profile, with their own WebView and Chrome.

## Network Diagnostics (new in v0.7.0)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Core unit tests (Discovery, Topology, comparison, Inventory, Diagnostics) | all pass | 67 of 67 (9 of them Diagnostics: availability per host, strictly local plans, quick check verdicts and the inferred internet line, ping statistics, ports, DNS A and PTR answers, traceroute text from Linux, macOS and Windows, a stopped ping counts only probes sent, reports and import) | PASS |
| Diagnostics through the real WASM core and the agent's host (tests/js/diagnostics.test.mjs) | all pass | 6 of 6: which tests each host can run; public targets and public DNS servers refused; ping and port check on loopback through the agent; traceroute runs or says the tool is missing, a public target refused by the host; stopped result, speed result, reports, import | PASS |
| Browser: six tests; with the agent on a computer Traceroute available, Local speed off (same computer) | as described | as described | PASS |
| Browser: Ping 127.0.0.1, 5 probes | 5 of 5, one a second, loss, latency, jitter, one bar per probe | as expected | PASS |
| Browser: a public address (8.8.8.8) | refused, strictly local, nothing run | refused, nothing added | PASS |
| Browser: Port check on the agent's own port and port 1 | 47123 Open, 1 Closed | as expected | PASS |
| Browser: DNS lookup | only local DNS servers offered; result from a local server, or a reason | as expected | PASS |
| Browser: Traceroute through the agent | runs, or says the tool is missing | as expected | PASS |
| Browser: Quick check | this device's network, gateway, DNS server, internet; the internet line never Verified | as expected | PASS |
| Browser: Stop | ends at once, result Stopped with only the probes sent | as expected | PASS |
| Browser: history, tap a row, reports as HTML, JSON and CSV, Delete, Import, wrong file refused, wide screen, Delete all asks first | as described | as described | PASS |
| Browser: Diagnose from an Inventory record and from Topology details | Ping with that device picked; link to that device | as expected | PASS |
| Browser, page paired with a phone server (stand-in): Local speed, 5 MB | available; a speed in Mbit/s | as expected | PASS |
| Phone server contract (Android app's server and the agent), with the new speed download | 16 of 16: the size asked for, a bad size refused | 16 of 16 on both emulators | PASS (emulator) |
| Instrumented test, API 33 and 35: Diagnose from the gateway's record, Ping picked with the gateway; Traceroute and Local speed off on Android; Ping 5 probes through the app; Quick check, internet line not Verified | as described | API 33: 0% lost, average 203 ms (the emulator's gateway); API 35: 0% lost, average 6.8 ms; Quick check passed on both | PASS (emulator) |
| Real UI run through adb and uiautomator: Diagnose from This device's record, Run Ping, result | result shown | "0% lost, average 0.3 ms" on both | PASS (emulator) |
| Upgrade: install the published v0.6.0 APK, scan in it, install v0.7.0 over it | installs as an update (versionCode 600 to 700); the v0.6.0 result shown; Topology draws it; Inventory has it; Diagnostics opens | UPGRADE: PASS, SAVED RESULT CARRIED OVER: PASS on both | PASS (emulator) |

## v0.6.0, v0.5.0 and v0.4.0 features, tested again (version integrity)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Inventory and Topology browser checks, and every v0.4.0 browser check (Discovery with and without the agent, permission box, scan, Stop, saved result, Refresh, Clear, agent stop and reconnect, themes, PWA, new build replaces the kept copy, phone browser Download and Start) | all pass | all pass (part of 159 of 159) | PASS |
| Network access from another device (stand-in phone): certificate step, wrong code refused, pairing, scan, slow phone, Forget, page served by the phone, second browser | all pass | all pass (part of 159 of 159) | PASS |
| Discovery engine, Topology and Inventory tests on loopback | all pass | 33 of 33 with Diagnostics | PASS |
| JVM unit tests of the Android host | all pass | 24 of 24 | PASS |
| Instrumented tests, API 33 and 35 | 8 of 8 on each | 8 of 8 on each | PASS (emulator) |
| Second phone through https with pairing, screen off and idle (Javed's v0.4.0 hardware pass) | no failed health check | 25 checks, 0 failed on both (slowest 126 ms and 24 ms) | PASS (emulator) |
| Topology and Inventory in the real UI run | shown | shown on both | PASS (emulator) |

## Fixed along the way

- With an older Android System WebView (the Android 13 emulator's), links into a screen with a device picked (Open in Inventory, Diagnose) opened the screen without picking it: the page used URLSearchParams.size, which older WebViews lack. Present since v0.6.0 for Open in Inventory. Fixed and covered by the Android 13 instrumented test.
- The website's build copied only the first seven screenshots, so the Inventory pictures on the v0.6.0 site did not load. It now copies 08, 09 and 10, and the live-site check looks for them.

## APK and core

| Check | Expected | Actual | Result |
|---|---|---|---|
| Version consistent | 0.7.0 everywhere | "version 0.7.0 consistent" | PASS |
| APK app id and version | io.github.jalam1001.netadmin, versionCode 700, 0.7.0, same signing key | as expected; certificate SHA-256 2e6dbc48...cc27, as v0.6.0 | PASS |
| APK permissions | the same as v0.6.0, nothing new | unchanged | PASS |
| Every web file in the APK byte for byte | identical | 22 of 22 files identical | PASS |
| Sizes | | APK 610,019 bytes (v0.6.0 561,641); WASM core 419,241 bytes, 152,610 gzipped (v0.6.0 381,395); Kotlin dex 134,788 bytes | measured |
| Memory after the UI run | | TOTAL PSS 62.1 MB and 68.6 MB (fresh runs), 77.2 MB after the upgrade run | measured (emulator) |
| Full scan through the screen, 10.0.2.0/24 | | 14.2 to 14.4 s | measured (emulator) |

## Physical devices

| Check | Expected | Actual | Result |
|---|---|---|---|
| Test APK on his phone, steps D1 to D4 in docs/ACCEPTANCE-TEST.md | | not yet tried | NOT TESTED |
| Traceroute and Local speed with the agent on Windows 10, WSL2 or Kali | | | NOT TESTED |

## Open defects

None known. Limits by design: no traceroute or speed test on the phone by itself; the internet line is only inferred.
