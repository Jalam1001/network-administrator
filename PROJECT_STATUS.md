# Project status: Network Administrator

Governing document: MASTER_PRD.md (saved 28 December 2026). This file is updated at every milestone.

Last updated: 28 December 2026, 13:30 UTC, initial audit.

## Current status

Phase 1 (WASM architecture restoration, target v0.4.0) is in progress on branch v0.4.0. Nothing from Phase 1 is released yet. The released app is still v0.3.0.

Exact next task: get approval for the Phase 1 screens (dashboard, module menu, Network Discovery), then build the shared web UI, the Android build and CI, and test.

## Audit of the existing project (28 December 2026)

Repository: main is at 11194d1 (v0.3.0 test results). Branches: main, v0.4.0 (this work). Release tags: v0.1.0, v0.2.0, v0.3.0, all published 12 December 2026 from main. CI: one workflow (.github/workflows/build.yml), last run on main and on the v0.3.0 tag passed.

v0.1.0: foundation. Rust core compiled to WASM (checksum and CRC-32 self-test), web dashboard with nine module cards, WebView APK.
v0.2.0: Network Discovery in the web dashboard. Rust WASM core for range checks only; the scan engine was Java in the APK and a separate Node engine in the local agent (two copies of the same logic).
v0.3.0: rewritten as a native Kotlin/Compose app. WASM core, web app, WebView and agent removed. The website became a product information page only. Tested in CI: 23 JVM tests, 10 instrumented tests on Android 13 and 15 emulators, upgrade over v0.2.0, a real UI scan. Not tested on a physical device.

Live website: https://jalam1001.github.io/network-administrator/ serves the v0.3.0 product page, which is documentation and downloads only. There is no working web app or PWA at present.

Application id io.github.jalam1001.netadmin, public development signing key android/keystore/public-dev.jks, versionCode 300. Both are kept, so v0.4.0 can install over v0.3.0.

Known limits carried from v0.3.0 (docs/DISCOVERY.md): Android apps cannot read the neighbor table or their own MAC address, so most MAC addresses are Unknown; Manufacturer is always Unknown because no openly licensed vendor (OUI) list is bundled.

## Gap analysis against MASTER_PRD.md

Status words: Completed and verified, Implemented but not verified, Partially implemented, Not implemented, Blocked.

### Phase 1, WASM architecture restoration (v0.4.0)

| Requirement | Status | Evidence or gap |
|---|---|---|
| Recover WASM and web components from earlier releases | Implemented but not verified | core/, web/, backend/ restored from v0.2.0 (2a530d3). Not yet run in CI. |
| Discovery logic moved into the shared WASM core | Implemented but not verified | core/src/engine.rs and wire.rs: probe plan, DNS, mDNS and NetBIOS packets, neighbor table parsing, results, refresh merge. 40 Rust tests pass locally. |
| One core for APK and web, no duplicated logic | Implemented but not verified | The Java engine and the Node engine are removed; hosts only run the core's actions. |
| Local agent for browsers | Implemented but not verified | backend/: host adapter and server. 8 end-to-end tests on loopback pass locally (ported from v0.3.0's engine tests). |
| Minimal Android host | Implemented but not verified | android/: WebView, message bridge limited to the app's own origin, probes, limits, save dialog, reading v0.3.0's saved result. Not yet built. |
| Shared web UI and PWA | Not implemented | Waiting for approval of the screen mock-ups. |
| Preserve methods, permissions, range checks, saved results, device fields | Partially implemented | Engine parity tested in Rust and Node. Permissions unchanged in the manifest. The UI and saved results are not built yet. |
| APK upgrade from v0.3.0 | Not implemented | Planned as a CI emulator test, as in v0.3.0. |
| Emulator tests and physical-device procedure | Not implemented | CI must be rewritten for the new layout. |
| Metrics (APK size, WASM size, share of logic in WASM, timings, memory) | Partially implemented | WASM 230,470 bytes (local build, includes Topology code). The rest needs CI. |
| MASTER_PRD.md and PROJECT_STATUS.md | Implemented | These two files. |

### Phase 2, Network Topology (v0.5.0)

Partially implemented, ahead of its turn. core/src/topo.rs builds groups per network and subnet, this device, the gateway and devices, verified and inferred relationships (no physical links), layout, SVG, standalone HTML and JSON snapshot files with import checks; 8 Rust tests. Ten mock-up pictures were drawn on 28 December. Not implemented: the Topology screen, topology comparison, VPN peers beyond what a scan finds. This code is kept for Phase 2 and is not shown in v0.4.0.

### Phases 3 to 10

Not implemented. Modules 3 to 9 are placeholder pages with their planned scope, as in v0.3.0.

## Human approval status

v0.4.0 PRD (28 December 12:25 UTC): superseded by the master PRD (13:14 UTC).
Menu map: approved 28 December 12:56 UTC ("Draw them"). It covered Discovery and Topology.
Mock-ups: ten pictures sent 13:15 UTC, no answer yet. Under the master PRD only the dashboard, menu and Discovery pictures belong to Phase 1.
Phase 1 release: not yet.

## Architectural decisions

WASM ABI: one generic call, an operation name and a JSON argument in, JSON out (na_call). No generated bindings, no Rust dependencies.
The core plans every network step and interprets every answer. Hosts only execute actions of three kinds (reach, udp, neighbors) and enforce limits: private, link-local and loopback targets only, UDP only to DNS on the network's own DNS servers, NetBIOS and mDNS.
Reverse DNS: v0.3.0 used Android's resolver. The core now builds PTR queries and sends them to the network's DNS servers over UDP 53, so the logic is shared. To be documented in DISCOVERY.md.
Android UI: the shared web UI in a WebView, as the v0.4.0 PRD asks, replacing Compose.

## Test results

Local, 28 December 2026: cargo test 40 of 40 passed; node --test tests/js 8 of 8 passed. No CI run, emulator run or physical-device run yet for v0.4.0.

## Outstanding issues

CI workflow still describes v0.3.0 and must be rewritten. Android host not yet compiled. github.io and Actions artifact downloads are blocked from the development environment, so the live site is checked from CI or a browser.
