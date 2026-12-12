# Network Administrator

A native Android app for administering local networks you are responsible for. It is written in Kotlin with Jetpack Compose and uses Android's own networking APIs. There is no WebView, no JavaScript and no WebAssembly in the app.

Version v0.3.0 keeps the dashboard with its nine module categories and one working module, Network Discovery. The other eight modules are placeholders and are labelled as such in the app.

Product website: https://jalam1001.github.io/network-administrator/
Download (Android APK): https://github.com/Jalam1001/network-administrator/releases/download/v0.3.0/network-administrator-v0.3.0.apk
All releases: https://github.com/Jalam1001/network-administrator/releases

The website is documentation and downloads only. The Android APK is the only functional application.

## What v0.3.0 does

Network Discovery, unchanged in behaviour from v0.2.0:

1. Shows this device's interface, IPv4 address, subnet, default gateway, connection type and DNS servers, and updates them when the network changes.
2. Finds active devices with ICMP echo, TCP connect and mDNS, and for each one shows IP address, hostname (reverse DNS, mDNS, NetBIOS), MAC address (NetBIOS), manufacturer, response time, reachability and which probe answered. Anything no method returned is shown as Unknown. Nothing is guessed.
3. Start Scan, Stop Scan and Refresh, with a progress bar, elapsed time and a running count of devices found. The rest of the app stays usable during a scan.
4. A range field prefilled with your subnet and checked as you type: CIDR (192.168.1.0/24), a range (192.168.1.10-192.168.1.50 or 192.168.1.10-50) or one address. Private, link-local and loopback addresses only, at most 1024 per scan.
5. A scan starts only after ticking "I administer this network or have permission to scan it".
6. The most recent result is saved on the device in SQLite and shown when the screen is opened again. Nothing is sent anywhere.

What changed from v0.2.0: the web dashboard, the WebView wrapper and its JavaScript bridge, the Rust WASM core and the desktop agent were removed. The dashboard and the discovery screen were rebuilt in Jetpack Compose, the discovery engine was ported to Kotlin coroutines, and the protocol code (DNS, mDNS, NetBIOS, address ranges) was kept as it was. GitHub Pages now hosts a product information page instead of the web app.

How each field is obtained and every known limitation: docs/DISCOVERY.md. Architecture: docs/ARCHITECTURE.md. Build instructions: docs/BUILD.md. Steps for testing on a real network: docs/ACCEPTANCE-TEST.md. Test results: docs/TEST-RESULTS-v0.3.0.md.

Not implemented: topology, inventory, diagnostics, remote administration, service and resource monitoring, VPN management and settings.

## Requirements

Android 13 (API 33) or later is the supported target. The app also installs on Android 8.0 (API 26) and later. It asks for three normal permissions that Android grants at install without a prompt: INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE (for mDNS). No location permission, no runtime prompts, no root.

## Installing the APK

Download network-administrator-v0.3.0.apk from the v0.3.0 release on the phone or tablet, open it, and allow installs from that app when Android asks. It installs over v0.1.0 and v0.2.0 because all three have the same application id (io.github.jalam1001.netadmin) and signing key. The SHA-256 of the file is published beside it.

With adb:

```
adb install -r network-administrator-v0.3.0.apk
```

## Building

Short version, with JDK 17 and an Android SDK with platform 35:

```
cd android
./gradlew testReleaseUnitTest assembleRelease
```

The APK is written to android/app/build/outputs/apk/release/app-release.apk. Full instructions, including the emulator tests: docs/BUILD.md.

## Layout

```
network-administrator/
  VERSION                 the version number; the Android build reads it
  android/                Gradle project for the app (Kotlin, Jetpack Compose)
  site/                   product information website for GitHub Pages
  scripts/                version check and emulator test scripts used by CI
  tests/                  shared address range test vectors
  docs/                   architecture, build, discovery methods, acceptance test, test results
  .github/workflows/      build, test, Pages deployment and release
```

## Continuous integration and release

One workflow, .github/workflows/build.yml, runs on GitHub-hosted runners.

On every push and pull request it checks the version, checks that the source and the built APK contain no WebView, JavaScript bridge or WASM, runs the JVM unit tests, builds and verifies the signed release APK, and runs the instrumented tests on Android 13 (API 33) and Android 15 (API 35) emulators. On each emulator it then installs the published v0.2.0 APK, upgrades it to the new release APK, and drives the real UI through a full scan, taking screenshots on API 35.

On a push to main it deploys site/, with the screenshots from that run, to GitHub Pages. On a tag vX.Y.Z it attaches the APK, its SHA-256 file and the test reports to the GitHub Release for that tag, creating it if needed. The tag must match VERSION.

## Signing

The APK is signed with android/keystore/public-dev.jks, a key whose passwords are in android/app/build.gradle. It is deliberately public so that anyone can reproduce an installable build and so builds upgrade over each other. It provides no authenticity guarantee: anyone can sign an APK with it. Before distribution beyond testing, a private release key should be held in GitHub Actions secrets and the public key retired. Switching keys means users uninstall the old build once.

## Roadmap

This is a proposed order, not a commitment. Each module will be built in its own release on instruction.

0.1.0 Foundation: dashboard, placeholder modules, APK, CI.
0.2.0 Network Discovery.
0.3.0 Native Android app (this release). No new modules.
Possible next modules: Network Diagnostics, Device Inventory, then Network Topology built on discovery and inventory data. Then Service and Resource Monitoring, Remote Administration (SSH) with credentials in the Android keystore, and VPN Management. Settings will grow alongside each module.

## License

MIT. See LICENSE.
