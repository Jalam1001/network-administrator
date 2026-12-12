# v0.2.0 test results

Automated results from the GitHub Actions run for commit 2a530d3 on 2026-12-12 (https://github.com/Jalam1001/network-administrator/actions/runs/48924055916). Every job passed. The release build attaches the reports from its own run.

## Summary

Rust core unit tests: 9 of 9 passed (cargo test), including the shared range vectors and the WASM range interface.

WASM execution test under Node: 47 of 47 passed. That is the 9 v0.1 self-test checks plus 38 range vectors run through the compiled module (7,745 bytes), the same code path the dashboard uses.

Android engine JVM unit tests: 16 of 16 passed (gradlew testReleaseUnitTest). They cover the shared range vectors, DNS, mDNS and NetBIOS packet building and parsing, JSON output, and the engine against fake TCP, mDNS and NetBIOS services on loopback addresses: hosts found, names and MAC taken from the right source, Unknown left empty, bad ranges and concurrent scans refused, Stop ending a scan quickly, Refresh marking silent hosts.

Local agent tests: 10 of 10 passed, with the same coverage for the Node engine plus the HTTP API's origin rules.

Discovery screen tests (jsdom): 7 of 7 passed. Browser-only mode shows its limits and cannot start a scan; range errors from the WASM core; with a bridge, Start needs the authorization box, a scan completes with progress, Unknown fields and saved results; saved results reappear; Stop; Refresh keeps the list; device text from the engine is escaped.

Release APK: built, signed and verified with apksigner. 57,215 bytes in that run.

## On-device test, Android 14 emulator

Device: sdk_gphone64_x86_64, Android 14 (API 34), in the emulator's virtual network. All 3 instrumented tests passed.

Network details reported by the app: interface wlan0, IPv4 10.0.2.16/24, subnet 10.0.2.0/24, gateway 10.0.2.2, connection Wi-Fi, DNS 10.0.2.3, suggested range 10.0.2.0/24, own MAC Unknown with the note that Android does not give it to apps.

Scan of 10.0.2.0/24: 254 of 254 addresses probed in 12.9 seconds, 4 devices found:

10.0.2.2, the emulator's virtual router (tagged default gateway), answered isReachable, 9 ms.
10.0.2.3, the emulator's virtual DNS server, 4 ms.
10.0.2.15, the emulator's other virtual interface, 10 ms.
10.0.2.16, the device itself, 6 ms, hostname Android.local from mDNS.

All four show MAC address and Manufacturer as Unknown. The app's own report of its methods shows the Android limit directly: "/proc/net/arp: open failed: EACCES (Permission denied)" and "ip neigh failed (exit 1: Cannot bind netlink socket: Permission denied)". mDNS: 2 responses from 1 host.

Stop: a second scan was stopped after 1.5 seconds and ended 78 ms later with phase "cancelled", 8 addresses probed and the 4 devices found so far kept.

The emulator network has no other devices, so this test proves the engine works on a real Android build but not how well it does on a home or office network. That needs the owner's test in docs/ACCEPTANCE-TEST.md.

## Live site

https://jalam1001.github.io/network-administrator/ was opened in a desktop browser and at a 500-pixel-wide phone size after the deploy: version v0.2.0, WASM self-test 9 of 9, "1 of 9 implemented", Network Discovery marked Available, the browser-limits panel shown, and the range field checked "192.168.1.10-50" as 41 addresses. Start Scan stays disabled in a plain browser tab.

## Not tested by automation

A scan on a real Wi-Fi network with real devices, on a physical phone.
The local agent connected to the live site from a real browser (Chrome's local network permission prompt, Firefox and Safari behaviour). The agent's HTTP API, origin checks and engine are covered by the agent tests.
macOS and Windows code paths of the agent (gateway and ARP commands). Only Linux was run.
