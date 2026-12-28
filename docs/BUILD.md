# Building and testing (v0.4.0)

CI (.github/workflows/build.yml) is the reference build. These are the same steps by hand.

## Requirements

Rust through rustup: core/rust-toolchain.toml names the version and the wasm32-unknown-unknown target, and rustup installs both the first time cargo runs in core/. Node 18 or newer. For the APK: JDK 17 and the Android SDK with platform 35 and build tools; tell Gradle where the SDK is with ANDROID_HOME or android/local.properties (`sdk.dir=/path/to/sdk`). For the emulator checks: adb on the PATH and Python 3.

## WASM core

```
cd core && cargo test
```

```
cd core && cargo test --features topology
```

The second command also tests the Topology code written for v0.5.0, which is not in the v0.4.0 build.

```
sh scripts/build-wasm.sh
```

writes build/netadmin_core.wasm.

## Web app

```
sh scripts/build-web.sh
```

assembles dist/: the files of web/ plus the WASM core. dist/ is what the APK bundles and what GitHub Pages serves at /app/. To try it, serve dist/ on localhost (a service worker and WebAssembly need http, not file://):

```
node tests/ui/serve.mjs dist 8080
```

and open http://localhost:8080/.

## Engine and browser tests

```
node --test tests/js/*.test.mjs
```

runs the discovery engine (the same WASM core and scan driver as the app) against loopback addresses with the Node host.

The browser tests need Playwright and its Chromium in tests/ui (CI installs them there):

```
node backend/netadmin-agent.mjs serve
```

```
node tests/ui/web-ui.mjs build/web-ui
```

with dist/ served on port 8080 as above. They open the dashboard and every module, check Discovery in a plain browser, connect to the agent, run a scan of 127.0.0.1 to 127.0.0.8 through the screen, Stop, Refresh, saved results and Clear, the dark theme, the wide layout and the PWA files, and save screenshots.

## Android APK

dist/ must exist first (the build stops with a message if it does not).

```
cd android && ./gradlew testReleaseUnitTest assembleRelease
```

The signed APK is android/app/build/outputs/apk/release/app-release.apk. It installs over earlier releases (same application id and signing key):

```
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

## Emulator checks

With one emulator or device listed by `adb devices`:

```
sh scripts/run-emulator-tests.sh
```

runs the instrumented tests: the Kotlin host on the device's network stack (network details, probing the gateway, DNS over UDP, the neighbor table), the web app in the WebView (core loads, self-test, the dashboard, a scan through the screen, Stop), and the phone server (started from its icon, used over HTTP, stopped).

```
sh scripts/release-apk-checks.sh android/app/build/outputs/apk/release/app-release.apk build/emulator --screenshots
```

downloads the published v0.3.0 APK, installs it, runs a real scan in it so it saves a result, upgrades to the given APK, checks that the version changed and that the v0.3.0 result is shown, then drives the real UI through a full scan and checks the crash log. It removes the app first, so use an emulator, not your own phone.

## Phone server and the web app in Chrome

```
sh scripts/phone-browser-check.sh android/app/build/outputs/apk/release/app-release.apk build/phone-browser
```

installs the APK, taps its Network Administrator Server icon (am start), opens the published web app in Chrome on the emulator and checks that the page finds the server by itself, scans and goes back to view-only when the server stops, then runs the same server contract as the Node agent (tests/js/agent-contract.mjs) against the phone server through adb forward. A URL after the output folder opens another copy of the page, such as this build's dist/ served on the computer and reached with adb reverse (scripts/emulator-all.sh does that).

The same contract against a running Node agent:

```
node tests/js/agent-contract.mjs http://127.0.0.1:47123 node
```

## Version

```
sh scripts/check-version.sh
```

VERSION is the single source; the core, the web app, the service worker cache name, the website and README must agree with it.

## Releasing

1. Change VERSION and the places check-version.sh lists, write docs/RELEASE-NOTES-X.Y.Z.md, merge to main. CI must pass on main; it deploys the website and the web app and checks the live site.
2. Create the release on GitHub's new release page with the tag vX.Y.Z on main (tag pushes are not possible from the agent session). The tag must match VERSION.
3. The tag build runs every test again and attaches the APK and its .sha256, the WASM core, the web app zip, the local agent zip and the test reports to the release.
