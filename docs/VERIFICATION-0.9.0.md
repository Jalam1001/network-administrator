# Verification report, v0.9.0 (Phase 6 of MASTER_PRD.md, Service Monitoring)

Build: branch v0.9-services 2230cda, 2 January 2027, CI run 53302575182: every check below passed on that build. Earlier runs on the branch found the defects listed under Fixed along the way. Emulator results are from Android emulators, not physical devices. No check reached any real device on his network: every service checked in CI is a throwaway server on the CI runner or the emulator's own loopback.

Approvals: the v0.9.0 plan (1 January 2027 14:49 UTC, relayed; local addresses only, his "Just local is good enough" 18:48 UTC; no packet capture, his "I already got pcap droid working, so maybe we skip this" 18:46 UTC); menu map approved 2 January 2027 03:22 UTC ("Draw them"); 24 mock-ups approved 11:05 UTC ("Build it").

## Environment

CI runner: GitHub-hosted ubuntu-24.04. Rust (core/rust-toolchain.toml), wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright. JDK 17, Android SDK 35. Emulators: Android 13 (API 33) and Android 15 (API 35), x86_64, Pixel 6 profile.

Run in the development container before pushing (not CI): core 91 of 91 (9 new svc tests), clippy clean, WASM build 566,766 bytes, JavaScript 41 passed, 6 skipped (no sshd there), 0 failed, including the 6 new services tests.

## Service Monitoring (new in v0.9.0)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Core unit tests (all modules) | all pass | 91 of 91 (9 new: service checks, local IPv4 only, plans for the four kinds, judging answers, uptime, outages, keeping 30 days, changes, reports) | PASS |
| Node tests (engine, agent, SSH, services) | all pass | 47 of 47 (6 new: the svc action against loopback web, HTTPS, TCP, SSH-greeting and DNS servers, refusals) | PASS |
| Browser, through the agent: says checks run only while the page is open; empty list; the five kinds; typing survives the keyboard; a public address refused; Test now; first check on save; the closed port Down and first; counts 2 up, 1 down; kept in this browser only; Filter, Sort; details Up with 200 OK, uptime and graph; Check now; Settings; Edit keeps the checks; the open outage; HTML report of one service; Pause; Delete asks first; CSV report of all; Monitor from Inventory; the dashboard count; wide layout; a plain browser says it cannot check and Add service is off | as described | as described (part of 220 of 220 browser checks) | PASS |
| Android host, JVM (MonitorTest): the Kotlin judge gives the core's answer for all 21 cases in tests/fixtures/svc-judge.json; probes against loopback web, TCP, SSH-greeting and DNS servers; HTTPS with a self-signed certificate; limits; the store keeps 30 days and says when a service goes down and comes back; new services from the screen get their own ids | all pass | 6 of 6 | PASS |
| Background monitoring on both emulators (MonitorDeviceTest): started from the app, the app closed; a web server and a closed port checked at once (200, refused); alert "Closed c is down"; ongoing notification "Monitoring 2 services, 1 down"; the web server answers 503: "is down"; 200 again: "is back up"; kept in monitor.json; Pause stops checks; Stop removes the notification | as described | as described on API 33 and API 35 | PASS (emulator) |
| The app's own screen (MonitorDeviceTest): the page's core checks and plans a service, the app saves it and checks it at once (Up), Start and Stop from the screen, details show 200 OK | as described | as described on API 33 and API 35 | PASS (emulator) |
| A public address is refused by the app itself | not_local | not_local | PASS (emulator) |
| Doze (API 35): screen off, unplugged, forced into deep idle for 10 minutes, a 1-minute service | checks keep coming | 10 checks in 600 s, every gap 60 s, the device in IDLE at the end | PASS (emulator; a real phone may space checks out more) |
| Release APK, real UI run (adb and uiautomator): Service Monitoring opens with Monitoring on this phone and Add service; the form opens | as described | as described on both | PASS (emulator) |
| Browser paired with the phone server, monitoring the phone's services (POST /api/monitor) | | covered by the route and its refusals for unpaired pages; not run end to end | NOT TESTED end to end |
| Monitoring after the phone restarts | does not restart by itself (documented) | | NOT TESTED |

## Earlier features, tested again (version integrity)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Every earlier browser check (Discovery with and without the agent, scan, Stop, saved result, Refresh, themes, PWA, Topology, snapshots, comparison, Inventory and its record, exports and import, Diagnostics with the DNS and internet check, Remote Administration through the agent against the test SSH server, phone browser Download and Start, network pairing with a stand-in phone) | all pass | all pass (part of 220 of 220) | PASS |
| Discovery, Topology, Inventory, Diagnostics and the agent's SSH on loopback | all pass | part of 47 of 47 | PASS |
| JVM unit tests of the Android host | all pass | 40 of 40 (34 earlier, 6 new) | PASS |
| Instrumented tests, API 33 and 35 | 13 of 13 on each (9 earlier, 4 new) | 13 of 13 on each (the Doze test runs on API 35 only) | PASS (emulator) |
| Upgrade: install the published v0.8.0 APK, scan in it, install v0.9.0 over it | installs as an update (versionCode 800 to 900); the v0.8.0 result shown; Topology, Inventory, Diagnostics, Remote Administration and Service Monitoring open | UPGRADE: PASS, SAVED RESULT CARRIED OVER: PASS on both | PASS (emulator) |
| Second phone through https with pairing | no failed health check | 25 checks, 0 failed on both (slowest 22 ms and 43 ms) | PASS (emulator) |
| Real UI run: scan, Topology, Inventory, Diagnose, Remote Administration, Service Monitoring | shown | scan 14.0 to 14.2 s, all shown on both | PASS (emulator) |

## Fixed along the way (found by the tests)

- A new service added on the phone's screen reached the app with id null, which Android's JSON library reads as the text "null": every new service would have replaced the one before it. The app now gives each new service its own id, with a JVM test.
- On the phone, a new service waited for monitoring to start before its first check, while the screen says the first check runs now. It is now checked at once (with monitoring stopped, one check and no alert).
- On main, the Android 15 emulator once missed the "is back up" alert in the test: the app posted it 42 ms after the "is down" alert, and Android drops notification updates posted faster than a few a second. A monitored service is checked minutes apart, so the test now waits 1.5 s between the two checks.
- Two Kotlin compile errors (a qualified name hidden by a local name, a continue inside a lambda), and earlier tests that still expected Service Monitoring to be a placeholder and the core to be 0.8.0.

## APK and core

| Check | Expected | Actual | Result |
|---|---|---|---|
| Version consistent | 0.9.0 everywhere | "version 0.9.0 consistent" | PASS |
| APK app id and version | io.github.jalam1001.netadmin, versionCode 900, 0.9.0, same signing key | as expected; certificate SHA-256 2e6dbc48...cc27, as v0.8.0 | PASS |
| APK permissions | the same as v0.8.0, nothing new | unchanged (INTERNET, ACCESS_NETWORK_STATE, CHANGE_WIFI_MULTICAST_STATE, FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE, POST_NOTIFICATIONS, WAKE_LOCK) | PASS |
| Every web file in the APK byte for byte | identical | identical; the WASM core in the APK has the same SHA-256 as the web app's | PASS |
| Sizes | | APK 1,143,139 bytes (v0.8.0 1,048,688); WASM core 566,803 bytes, 196,311 gzipped (v0.8.0 500,184); Kotlin dex 777,812 bytes | measured |
| Memory after the UI run | | TOTAL PSS 78.0 and 61.4 MB (fresh runs, API 33 and 35), 68.3 and 62.9 MB after the upgrade run | measured (emulator) |

## Website and live web app

To be filled in from the run on main.

## Physical devices

| Check | Expected | Actual | Result |
|---|---|---|---|
| Test APK on his phone: install over v0.8.0, add his tablet's Termux SSH (192.168.40.64, port 8022) as an SSH service, Start monitoring | Up, the ongoing notification | | PENDING his test |
