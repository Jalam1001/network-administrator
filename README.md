# Network Administrator

An app for administering local networks you are responsible for. Version v0.4.0 is built WASM-first: one Rust core compiled to WebAssembly makes every decision, one web app is the user interface, and small hosts supply what a browser cannot (network sockets and network details).

The same web app and the same WASM file run in three places:

1. The Android app (APK). A thin Kotlin host shows the web app in the system WebView and opens the sockets the core asks for.
2. A web browser or installed PWA, from GitHub Pages. A browser cannot open raw network sockets, so on its own it shows the app but cannot scan.
3. The same web app connected to the local agent, a small Node program on a computer (Windows, Linux, WSL2, macOS). The agent opens the sockets on that computer, so the browser can scan its networks.

Product website: https://jalam1001.github.io/network-administrator/
Web app: https://jalam1001.github.io/network-administrator/app/
Android APK: https://github.com/Jalam1001/network-administrator/releases/download/v0.4.0/network-administrator-v0.4.0.apk
All releases: https://github.com/Jalam1001/network-administrator/releases

Project plan: MASTER_PRD.md. Where things stand: PROJECT_STATUS.md.

## What v0.4.0 does

The dashboard shows the status (where the app runs, the WASM core version, this device's networks) and the nine modules. Network Discovery is the one working module. The other eight are marked Planned with the release they are planned for; Network Topology is next, in v0.5.0.

Network Discovery keeps everything v0.3.0 did:

1. Lists this device's networks (interface, IPv4 address, subnet, gateway, connection type, DNS servers) and follows changes. You pick the network to scan from a drop-down.
2. Finds active devices with ICMP echo, TCP connect and mDNS, and shows for each one the IP address, hostname (reverse DNS, mDNS, NetBIOS) with its source, MAC address where one can be read, manufacturer (Unknown in this version), response time, reachability and which probe answered. Nothing is guessed: a value no method returned is shown as Unknown.
3. Start Scan, Stop Scan and Refresh, with progress, elapsed time and a running count. The app stays usable during a scan, and the scan keeps running when you leave the screen.
4. A range field checked as you type: CIDR, a range or one address; private, link-local and loopback addresses only, at most 1024 per scan.
5. A scan starts only after ticking "I administer this network or have permission to scan it".
6. The last result for each network is saved on the device and shown again later. The v0.3.0 saved result is carried over when the APK is upgraded. Nothing is sent anywhere.

How each value is obtained and every known limitation: docs/DISCOVERY.md. Architecture: docs/ARCHITECTURE.md. Building: docs/BUILD.md. Physical-device test steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.4.0.md.

## Android app

Android 13 or later is the supported target; it installs on Android 8.0 and later. It needs a current Android System WebView (updated through Google Play). It asks for three normal permissions granted at install without a prompt: INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE. No location permission, no runtime prompts, no root.

Download network-administrator-v0.4.0.apk on the phone or tablet and open it. It installs over v0.1.0, v0.2.0 and v0.3.0 (same application id io.github.jalam1001.netadmin and signing key). With adb:

```
adb install -r network-administrator-v0.4.0.apk
```

## Web app and PWA

Open https://jalam1001.github.io/network-administrator/app/ in a current browser. It can be installed as an app from the browser menu and then opens offline. In a plain browser it shows the dashboard and the modules but cannot scan.

## Local agent (scanning from a computer)

Needs Node 18 or newer. Download network-administrator-agent-v0.4.0.zip from the release, unzip it, and in a terminal in that folder run:

```
node netadmin-agent.mjs serve
```

It listens on 127.0.0.1 port 47123, on this computer only. Open the web app, open Network Discovery and tap Connect to the local agent. The agent also works on its own:

```
node netadmin-agent.mjs scan 192.168.1.0/24
```

## Building

Rust (the version in core/rust-toolchain.toml, with the wasm32-unknown-unknown target), Node 18+, and for the APK JDK 17 and the Android SDK with platform 35:

```
sh scripts/build-web.sh
```

```
cd android && ./gradlew testReleaseUnitTest assembleRelease
```

Full instructions and the tests: docs/BUILD.md.

## Layout

```
network-administrator/
  VERSION              the version number; every part checks against it
  core/                Rust WASM core: ranges, packets, discovery engine, results (and Topology code for v0.5.0)
  web/                 the shared web app: dashboard, modules, Discovery screen, PWA files
  android/             thin Android host: WebView, sockets, network details
  backend/             local agent for computers (Node)
  site/                product website (GitHub Pages root; the web app is served at /app/)
  tests/               range vectors, engine tests (Node), browser tests
  scripts/             build, version check, emulator and upgrade checks
  docs/                architecture, discovery methods, build, acceptance test, verification
  .github/workflows/   build, test, Pages and release
```

## Continuous integration and release

.github/workflows/build.yml runs on GitHub-hosted runners. On every push it checks the version, runs the core tests, builds the WASM core and the web app, runs the engine tests and the browser tests (headless Chromium, with a real scan through the local agent), builds the APK and checks that it carries the same WASM file as the web app, and runs the instrumented tests on Android 13 and 15 emulators, including an upgrade from the published v0.3.0 APK with a saved result. A push to main deploys the website and the web app to GitHub Pages and checks the live site. A tag vX.Y.Z attaches the APK, the WASM core, the web app zip, the agent zip and the test reports to that release.

## Signing

The APK is signed with android/keystore/public-dev.jks, a key whose passwords are in android/app/build.gradle. It is deliberately public so that builds upgrade over each other and anyone can reproduce one. It provides no authenticity guarantee. Before distribution beyond testing, a private release key should be kept in GitHub Actions secrets.

## Roadmap

From MASTER_PRD.md, one phase per release: v0.4.0 WASM architecture and Discovery (this release), v0.5.0 Network Topology, v0.6.0 Device Inventory, v0.7.0 Diagnostics, v0.8.0 Remote Administration, v0.9.0 Service Monitoring, v0.10.0 Resource Monitoring, v0.11.0 VPN Management, v0.12.0 Settings, v1.0.0.

## License

MIT. See LICENSE.
