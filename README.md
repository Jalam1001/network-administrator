# Network Administrator

A cross-platform network administration application. One web codebase runs as a dashboard on GitHub Pages and, unchanged, inside a thin Android app. Performance-sensitive and security-sensitive logic lives in a Rust core compiled to WebAssembly.

Version 0.2.0 adds one working module, Network Discovery. The other eight modules are still placeholders and are labelled as such in the interface.

Live dashboard: https://jalam1001.github.io/network-administrator/
Releases (Android APK): https://github.com/Jalam1001/network-administrator/releases

## Status of v0.2.0

Implemented in v0.1.0 and unchanged: the responsive dashboard shell, navigation, the system status panel, placeholder pages, the WASM core with its self-test, the Android wrapper, and the GitHub Actions pipeline.

New in v0.2.0, Network Discovery:

1. Shows this device's interface, IPv4 address, subnet, default gateway, connection type and DNS servers, where the platform reports them.
2. Finds active devices on the local network and shows, for each one, IP address, hostname, MAC address, manufacturer, response time and reachability. Anything a method did not return is shown as Unknown. Nothing is guessed.
3. Start Scan, Stop Scan and Refresh, with a progress bar, elapsed time and a running count of devices found.
4. A custom range field (CIDR such as 192.168.1.0/24, a range such as 192.168.1.10-192.168.1.50 or 192.168.1.10-50, or one address). Ranges are checked by the WASM core: private, link-local and loopback addresses only, at most 1024 addresses per scan. It is prefilled with the device's own subnet.
5. A scan only starts after ticking "I administer this network or have permission to scan it".
6. The most recent results are saved on the device (browser localStorage, or the Android app's WebView storage) and shown when the screen is opened again. Nothing is sent anywhere.

Where scanning works: in the Android app, natively. In a desktop browser, only with the optional local agent described below, because a web page cannot send ICMP, probe arbitrary hosts, use mDNS or read the ARP table. A plain browser tab says so and does not pretend to scan.

How each field is obtained, and every platform limitation found, are in docs/DISCOVERY.md. Steps for testing on a real network are in docs/ACCEPTANCE-TEST.md. Test results are in docs/TEST-RESULTS-v0.2.0.md.

Not implemented: topology, inventory, diagnostics, remote administration, service and resource monitoring, VPN management and settings.

## Architecture

```
network-administrator/
  VERSION                 single version number for every component
  core/                   Rust crate, compiled to wasm32-unknown-unknown
  web/                    static dashboard (HTML, CSS, ES modules), no framework
  scripts/                POSIX shell build scripts and the Node WASM test
  android/                Gradle project for the Android app (Java, no AndroidX in the app)
  backend/                optional local agent for desktop browsers (Node, no dependencies)
  tests/                  shared range test vectors and the discovery screen test
  docs/                   discovery methods and limits, acceptance test, test results
  .github/workflows/      CI, Pages deployment and release
```

Shared code. The dashboard in web/ is the user interface for every platform. scripts/build-web.sh assembles it with the compiled WASM into dist/. GitHub Pages serves dist/, and the Android build packages the very same dist/ as APK assets. There is no second UI codebase.

WASM core (core/). A dependency-free Rust library with a plain extern "C" interface, so no wasm-bindgen or JavaScript glue generator is needed. JavaScript writes input into a 64 KiB buffer exported by the module and calls a function with the length. It exports version, 32-bit add, CRC-32, the RFC 1071 Internet checksum and, from v0.2, scan-range parsing and validation (na_parse_range and friends). The release build is about 7.7 KB. The same range rules are implemented in the Android engine and the local agent, and all three, plus the browser path through the WASM module, are tested against one shared file, tests/range-vectors.txt.

Web layer (web/). Vanilla HTML, CSS and JavaScript modules. Hash routing (#/discovery and so on) works on static hosting without server rewrites. The layout is mobile first with large base text; tablets get a two-column grid and wide screens get a persistent side navigation. A Content Security Policy restricts the page to its own origin. No third-party scripts, fonts or trackers.

Android app (android/). A single Activity hosting a WebView. Assets are served from the reserved origin https://appassets.androidplatform.net/ by intercepting requests, which gives the page a secure origin so ES modules and WebAssembly behave exactly as on Pages, with file access disabled. Any request that is not a bundled asset is refused. Links to other sites open in the system browser. Minimum Android 8.0 (API 26), target API 35. No AndroidX or other libraries in the app; AndroidX test libraries are used only by the instrumented test.

Native discovery (android/app/src/main/java/io/github/jalam1001/netadmin/discovery/). Plain Java with no Android imports, so it is unit tested on a normal JVM. AndroidPlatform.java supplies the network details from ConnectivityManager, and DiscoveryBridge.java exposes the engine to the dashboard as window.NetAdminAndroid. The app asks for three normal permissions that Android grants at install without a prompt: INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE (for mDNS). No location permission, no runtime prompts, no root.

Local agent (backend/). netadmin-agent.mjs runs the same discovery methods on a desktop computer, using the system ping command, and serves the dashboard's requests on http://127.0.0.1:47123 only. It accepts requests from https://jalam1001.github.io and from localhost pages, and nothing else. It has no npm dependencies.

WASM self-test. js/selftest.js runs nine checks inside the module: version agreement, two add cases including overflow, the CRC-32 check value for "123456789", the RFC 1071 example, a sample IPv4 header checksum and its verification to zero, a 4 KiB CRC-32 cross-checked against an independent JavaScript implementation, and rejection of an oversized length. The same file runs in the browser, in the Android WebView and under Node in CI. Results are shown on the dashboard (System status, then View WASM self-test details) and attached to each GitHub Release.

## Building locally

Requirements: Rust via rustup (the pinned toolchain in rust-toolchain.toml installs itself, including the wasm32 target), Node 22 or newer for the test, and for Android a JDK 17 and an Android SDK with platform 35.

Build the WASM core:

```
sh scripts/build-wasm.sh
```

Run the Rust unit tests:

```
cargo test --manifest-path core/Cargo.toml
```

Assemble the dashboard into dist/:

```
sh scripts/build-web.sh
```

Run the WASM execution test, which also runs the shared range vectors through the WASM module:

```
node scripts/test-wasm.mjs dist/wasm/netadmin_core.wasm
```

Run the local agent tests (loopback addresses only):

```
node backend/test/agent-test.mjs
```

Run the Android engine's JVM unit tests:

```
cd android && ./gradlew testReleaseUnitTest
```

Run the on-device discovery test with an emulator or a phone attached (adb devices):

```
sh scripts/run-emulator-tests.sh
```

The discovery screen test needs jsdom, installed outside the repository:

```
npm install --no-save --prefix /tmp/ui jsdom@25.0.1
JSDOM_DIR=/tmp/ui node tests/ui/discovery-ui.test.mjs
```

## Using the local agent

For scanning from a desktop browser. Requires Node 18 or newer. Download netadmin-agent-v0.2.0.zip from the release (or use backend/ from a clone), then:

```
node netadmin-agent-v0.2.0/backend/netadmin-agent.mjs serve
```

Open the dashboard, go to Network Discovery and choose Connect to local agent. Chrome and Edge may ask whether the site may access devices on your local network; allow it. Safari blocks requests from an https page to http://127.0.0.1, so use another browser. The agent also works on its own from the terminal:

```
node backend/netadmin-agent.mjs info
node backend/netadmin-agent.mjs scan 192.168.1.0/24
node backend/netadmin-agent.mjs scan 192.168.1.0/24 --json
```

Options: --port N, --allow-origin URL (repeatable), --oui FILE (a CSV of MAC prefixes and vendor names you supply, used to fill in Manufacturer; none is bundled).

Serve the dashboard (any static server works; ES modules and WASM need http, not file://):

```
python3 -m http.server 8080 --directory dist
```

Build the Android APK (after build-web.sh, so dist/ exists):

```
cd android && ./gradlew assembleRelease
```

The APK is written to android/app/build/outputs/apk/release/app-release.apk. Install it with adb:

```
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

Check that every version declaration agrees with VERSION:

```
sh scripts/check-version.sh
```

## Deployment and release

One workflow, .github/workflows/build.yml, does everything on GitHub-hosted runners at no cost for public repositories.

On every push and pull request it checks version consistency, runs the Rust unit tests, builds the WASM core, assembles dist/, runs the WASM and range test, the local agent tests and the discovery screen test under Node, runs the Android JVM unit tests, builds and verifies the signed APK, and runs the instrumented discovery test on an Android 14 emulator. Build outputs and test reports are kept as workflow artifacts.

On a push to main it also deploys dist/ to GitHub Pages. Pages must be set to "GitHub Actions" as its source (Settings, Pages, Build and deployment).

On a pushed tag of the form vX.Y.Z it also creates (or fills in) a GitHub Release with the APK, the agent zip, their SHA-256 files and the test reports. The tag must match VERSION.

To cut a release: change VERSION, core/Cargo.toml, package.json and web/js/version.js together, commit, then

```
git tag v0.2.0
git push origin main v0.2.0
```

## Signing

The APK is signed with android/keystore/public-dev.jks, a key whose passwords are in android/app/build.gradle. It is deliberately public so that anyone can reproduce an installable build and so CI builds upgrade over each other. It provides no authenticity guarantee: anyone can sign an APK with it. Before distribution beyond testing, a private release key should be held in GitHub Actions secrets and the public key retired. Switching keys means users uninstall the old build once.

## Installing the APK

Download network-administrator-v0.2.0.apk from the v0.2.0 release on an Android 8.0 or newer phone or tablet, open it, and allow installs from that app when Android asks. It installs over v0.1.0 because both are signed with the same key. The SHA-256 of the file is published beside it.

## Roadmap

This is a proposed order, not a commitment. Each module will be built in its own release on instruction.

0.1.0 Foundation: architecture, dashboard, WASM core, Pages, APK, CI.
0.2.0 Network Discovery. (This release.)
Possible next modules: Network Diagnostics, Device Inventory, then Network Topology built on discovery and inventory data.
Then Service Monitoring and Resource Monitoring.
Then Remote Administration (SSH) with credentials in the platform keystore.
Then VPN Management (WireGuard profiles and keys).
Settings will grow alongside each module.

Browser limits apply to the web build: a page cannot open raw sockets, send ICMP or read ARP tables. Such features run natively in the Android app or through the optional local agent, behind the same interface, and the dashboard says so where a feature is unavailable.

## License

MIT. See LICENSE.
