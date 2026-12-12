# Network Administrator

A cross-platform network administration application. One web codebase runs as a dashboard on GitHub Pages and, unchanged, inside a thin Android app. Performance-sensitive and security-sensitive logic lives in a Rust core compiled to WebAssembly.

Version 0.1.0 is a foundation release. It establishes the architecture, the dashboard layout, the build infrastructure and the release pipeline. It contains no network functionality. All nine modules are placeholders and are labelled as such in the interface.

Live dashboard: https://jalam1001.github.io/network-administrator/
Releases (Android APK): https://github.com/Jalam1001/network-administrator/releases

## Status of v0.1.0

Implemented: the responsive dashboard shell, navigation, a system status panel, placeholder pages for every module, the WASM core with an in-app self-test, the Android wrapper, and a GitHub Actions pipeline that tests, deploys and releases.

Not implemented, by design: network discovery, topology, inventory, diagnostics, remote administration, service and resource monitoring, VPN management and settings. Each module page says "Not implemented" and performs no network operation. The Android app requests no permissions, not even INTERNET.

## Architecture

```
network-administrator/
  VERSION                 single version number for every component
  core/                   Rust crate, compiled to wasm32-unknown-unknown
  web/                    static dashboard (HTML, CSS, ES modules), no framework
  scripts/                POSIX shell build scripts and the Node WASM test
  android/                Gradle project for the Android wrapper (Java, no AndroidX)
  .github/workflows/      CI, Pages deployment and release
```

Shared code. The dashboard in web/ is the user interface for every platform. scripts/build-web.sh assembles it with the compiled WASM into dist/. GitHub Pages serves dist/, and the Android build packages the very same dist/ as APK assets. There is no second UI codebase.

WASM core (core/). A dependency-free Rust library with a plain extern "C" interface, so no wasm-bindgen or JavaScript glue generator is needed. JavaScript writes input into a 64 KiB buffer exported by the module and calls a function with the length. v0.1 exports only small, verifiable functions used to prove the toolchain: version, 32-bit add, CRC-32 and the RFC 1071 Internet checksum. The release build is about 0.5 KB. Later modules will put parsing, address arithmetic, checksums and key handling here so the same tested code runs in the browser and on Android.

Web layer (web/). Vanilla HTML, CSS and JavaScript modules. Hash routing (#/discovery and so on) works on static hosting without server rewrites. The layout is mobile first with large base text; tablets get a two-column grid and wide screens get a persistent side navigation. A Content Security Policy restricts the page to its own origin. No third-party scripts, fonts or trackers.

Android wrapper (android/). A single Activity hosting a WebView. Assets are served from the reserved origin https://appassets.androidplatform.net/ by intercepting requests, which gives the page a secure origin so ES modules and WebAssembly behave exactly as on Pages, with file access disabled. Any request that is not a bundled asset is refused. Links to other sites open in the system browser. Minimum Android 8.0 (API 26), target API 35. No AndroidX or other libraries.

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

Run the WASM execution test against the built module:

```
node scripts/test-wasm.mjs dist/wasm/netadmin_core.wasm
```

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

On every push and pull request it checks version consistency, runs the Rust unit tests, builds the WASM core, assembles dist/, runs the WASM execution test under Node, and builds and verifies the signed APK. Build outputs are kept as workflow artifacts.

On a push to main it also deploys dist/ to GitHub Pages. Pages must be set to "GitHub Actions" as its source (Settings, Pages, Build and deployment).

On a pushed tag of the form vX.Y.Z it also creates a GitHub Release with the APK, its SHA-256 file and the WASM test report. The tag must match VERSION.

To cut a release: change VERSION, core/Cargo.toml, package.json and web/js/version.js together, commit, then

```
git tag v0.1.0
git push origin main v0.1.0
```

## Signing

The APK is signed with android/keystore/public-dev.jks, a key whose passwords are in android/app/build.gradle. It is deliberately public so that anyone can reproduce an installable build and so CI builds upgrade over each other. It provides no authenticity guarantee: anyone can sign an APK with it. Before distribution beyond testing, a private release key should be held in GitHub Actions secrets and the public key retired. Switching keys means users uninstall the old build once.

## Installing the APK

Download network-administrator-v0.1.0.apk from the v0.1.0 release on an Android 8.0 or newer phone or tablet, open it, and allow installs from that app when Android asks. The SHA-256 of the file is published beside it.

## Roadmap

This is a proposed order, not a commitment. Each module will be built in its own release on instruction.

0.1.0 Foundation: architecture, dashboard, WASM core, Pages, APK, CI. (This release.)
Next, Network Diagnostics: DNS lookup, HTTP(S) reachability and latency, subnet calculator in the WASM core. Needs the INTERNET permission on Android.
Then Device Inventory: local device database, import and export.
Then Network Discovery: interfaces, host discovery and service detection where each platform allows it, with explicit consent per scan.
Then Network Topology, built on discovery and inventory data.
Then Service Monitoring and Resource Monitoring.
Then Remote Administration (SSH) with credentials in the platform keystore.
Then VPN Management (WireGuard profiles and keys).
Settings will grow alongside each module.

Browser limits apply to the web build: a page cannot open raw sockets, send ICMP or read ARP tables. Those features will be Android-only, through native code behind the same interface, and the dashboard will say so where a feature is unavailable.

## License

MIT. See LICENSE.
