# Architecture (v0.3.0)

Network Administrator is a single native Android app. Everything on screen is Jetpack Compose, the logic is Kotlin (with a few small Java classes for wire formats carried over from v0.2.0), and every network operation uses the Android and Java networking APIs directly. There is no WebView, JavaScript, HTML or WebAssembly in the app, and CI checks both the source and the built APK for them.

## Layers

```
MainActivity (ComponentActivity, edge to edge)
  └─ ui/NetAdminApp (Compose)            header, dashboard or module page, side list on wide screens
       ├─ ui/DashboardScreen             status card, nine module cards, placeholder pages
       └─ ui/DiscoveryScreen             network card, scan controls, results
            ▲ state (StateFlow)          │ actions
            │                            ▼
DiscoveryViewModel (AndroidViewModel)    range checks, authorization, saving, network change callback
  ├─ discovery/DiscoveryEngine (Kotlin coroutines)   scans and refreshes
  │    ├─ AndroidPlatform                ConnectivityManager, LinkProperties, multicast lock
  │    └─ IpRange, DnsWire, NetBios, NeighborTable, Ipv4 (Java, from v0.2.0)
  └─ data/ResultStore (SQLite)           the last scan, on the device only
```

Package io.github.jalam1001.netadmin, in android/app/src/main/java/io/github/jalam1001/netadmin/:

MainActivity.kt creates the view model and hands its state to the Compose tree. It is the only activity.

ui/ holds the Compose screens. App.kt keeps the current page in a saved state (so it survives rotation), handles system Back, and switches to a side list of modules at 840 dp and wider and to two columns of cards at 600 dp and wider. Modules.kt is the registry of the nine module categories and their planned scope, plus their icons (vector paths taken from the v0.2.0 dashboard). Theme.kt carries the v0.2.0 colours for light and dark mode and a larger base text size. Components.kt has the shared cards, badges and rows.

DiscoveryViewModel.kt owns the engine and the store for the life of the activity (it survives rotation and theme changes). It checks the range on every keystroke, enables Start only when the range is valid and the authorization box is ticked, merges Refresh results into the listed devices, saves each finished scan, and re-reads network details when Android reports a new default network.

discovery/ is the engine. It has no Android imports, so the JVM unit tests run it against loopback servers and fake network details. DiscoveryEngine.kt runs each scan in a coroutine scope on Dispatchers.Default. Probes run as child coroutines limited by a semaphore (64 at a time). The calls that block (InetAddress.isReachable, Socket.connect, UDP receive, reverse DNS) run on a private cached thread pool through a small suspend wrapper, so Stop cancels the coroutines at once and the screen never waits for a socket timeout. The engine publishes an immutable ScanSnapshot through a StateFlow every 200 ms while it runs. Model.kt has the data classes, RangeCheck.kt the user-facing range messages, MutableDevice.kt the per-device record being filled in during a scan. IpRange.java, DnsWire.java, NetBios.java, NeighborTable.java, Ipv4.java and Json.java are unchanged from v0.2.0 and keep their tests.

AndroidPlatform.kt reads the active network from ConnectivityManager: interface and IPv4 address from LinkProperties, gateway from the default IPv4 route, DNS servers, and the transport from NetworkCapabilities. It also provides the Wi-Fi multicast lock for mDNS.

data/ResultStore.kt keeps the last scan in SQLite (framework SQLiteOpenHelper, database netadmin.db, two tables: scan and device). Room was not needed for one saved result and would add an annotation processor and a dependency. The database is excluded from cloud backup and device transfer.

## What was removed in v0.3.0

The web dashboard (web/), the WebView host activity and its JavaScript bridge (MainActivity.java, DiscoveryBridge.java), the Rust core compiled to WebAssembly (core/), the WASM build and test scripts, the Node desktop agent (backend/) and the jsdom screen test. Their history stays in git; v0.1.0 and v0.2.0 releases are unchanged.

## Dependencies

AndroidX Activity Compose 1.9.3, Lifecycle (ViewModel and runtime Compose) 2.8.7, the Compose BOM 2024.12.01 (UI, Foundation, Material 3) and kotlinx-coroutines-android 1.9.0. Tests use JUnit 4, AndroidX Test and Compose UI Test. Build: Android Gradle Plugin 8.7.3, Gradle 8.14.3 (wrapper), Kotlin 2.0.21 with the Compose compiler plugin. The release build is shrunk with R8.

## Identity, versions and signing

Application id io.github.jalam1001.netadmin, the same as v0.1.0 and v0.2.0, and the same public development signing key (android/keystore/public-dev.jks), so v0.3.0 installs over them. VERSION is the only place the version is written; versionCode is major × 10000 + minor × 100 + patch (300 for 0.3.0). minSdk 26, targetSdk and compileSdk 35. Android 13 (API 33) and later is the supported target and is what CI tests on.

## Permissions

INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE. All three are normal permissions granted at install without a prompt. No root, no location, no runtime permission requests.

## Pipeline

.github/workflows/build.yml. The android job checks the version and the absence of web runtime code, runs the JVM unit tests, builds the release APK, records its size, SHA-256, manifest details and signature, and checks the APK for .wasm, .js and .html files and for android.webkit references in its dex code. The emulator job runs on API 33 and API 35: instrumented tests (engine on the emulator's real network stack, SQLite store, Compose dashboard and discovery screens), then the release APK itself: upgrade from the published v0.2.0 APK, a full scan driven through the real UI with adb and uiautomator (scripts/ui_driver.py, using the Compose test tags exposed as view ids), a crash-log check, and screenshots for the website on API 35. The pages job publishes site/ with those screenshots. The release job attaches the APK, checksum and reports to the GitHub Release for a vX.Y.Z tag.

## Website

site/ is a static product page (HTML and one stylesheet, no scripts). It documents the app and links to the APK on GitHub Releases. It does not run any part of the app.
