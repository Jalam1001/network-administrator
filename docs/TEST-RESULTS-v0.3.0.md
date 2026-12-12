# v0.3.0 test results

Automated results from GitHub Actions run 48931018957 on main (commit 7ef15f4, 12 December 2026). The release build for the v0.3.0 tag runs the same jobs again and attaches its own reports, APK size and SHA-256 to the release.

Nothing below was run on a physical Android device. Steps for that are in docs/ACCEPTANCE-TEST.md.

## Build and APK checks

Release APK network-administrator-v0.3.0.apk, 1,113,351 bytes in this run. Package io.github.jalam1001.netadmin, versionCode 300, versionName 0.3.0, minSdk 26, targetSdk 35. Signed with the same public development key as v0.1.0 and v0.2.0 (apksigner verify passed).

Permissions in the built manifest: INTERNET, ACCESS_NETWORK_STATE, CHANGE_WIFI_MULTICAST_STATE, and io.github.jalam1001.netadmin.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION, which AndroidX adds automatically; it is a signature permission private to the app and is never shown to the user.

No WebView, JavaScript bridge or WASM: the source check found no android.webkit, JavascriptInterface or WebAssembly code; the APK contains no .wasm, .js or .html files; its dex code has no android.webkit or JavascriptInterface references.

## JVM unit tests: 23 of 23 passed

DiscoveryEngineTest (9): scan of a loopback range with a fake TCP host, mDNS responder and NetBIOS responder finds hosts, names and a MAC address; bad ranges and a second concurrent scan are refused; Stop ends a slow scan in under one second and keeps this device and the gateway marked; Refresh marks silent hosts Not responding, including one that was never there; progress is published while running; the neighbor table outcome is recorded; unknown values stay empty; snapshot JSON.
IpRangeTest (2): the shared range vectors in tests/range-vectors.txt, and the suggested range.
RangeCheckTest (3) and MutableDeviceTest (2): range messages, refresh merge keeping names and MAC addresses, name de-duplication, MAC notes.
WireFormatTest (7): DNS and mDNS query and response bytes, malformed packets, NetBIOS request and response, JSON escaping.

## Emulator tests

Two emulators, Pixel 6 profile, Google APIs x86_64 images: Android 13 (API 33) and Android 15 (API 35). The emulator's network is 10.0.2.0/24 with the gateway at 10.0.2.2.

Instrumented tests: 10 of 10 passed on both.

DiscoveryDeviceTest (3): network details read from ConnectivityManager (wlan0, 10.0.2.16/24, gateway 10.0.2.2, Wi-Fi, DNS 10.0.2.3); a scan of 10.0.2.0/24 found 4 devices (10.0.2.2, 10.0.2.3, 10.0.2.15, and this device 10.0.2.16, named Android.local by mDNS); Stop ended a scan quickly. The neighbor table was refused, as documented (/proc/net/arp EACCES, netlink bind denied).
ResultStoreTest (1): save, load and clear in SQLite.
DashboardNavigationTest (3): status card and all nine modules shown; every module opens and returns, alternating the Dashboard link and system Back; the header returns to the dashboard.
DiscoveryScreenTest (3): network details and range checks (public range refused, custom range described, Start disabled until the authorization box is ticked); a full scan with navigation to the dashboard, a placeholder module and back while it runs, then results saved, device list, the methods list, Refresh, recreating the activity with results kept, and Clear; Stop.

Responsiveness while scanning (time for each step of navigation during a scan, limit 3,000 ms): API 33: 537, 166 and 422 ms. API 35: 543, 202 and 427 ms. Stop took 387 ms (API 33) and 349 ms (API 35), limit 5,000 ms.

Release APK checks: passed on both.

Upgrade: the published v0.2.0 APK (versionCode 200) was installed, then this APK was installed over it with adb install -r; the installed version became 0.3.0 (versionCode 300) without uninstalling.
Real UI run through adb and uiautomator: launch (TotalTime 1,762 ms on API 33, 1,114 ms on API 35), dashboard, a placeholder module, system Back, Network Discovery, the authorization box, Start Scan. The scan finished in 19.0 s (API 33) and 18.0 s (API 35) with "Scan complete: 4 devices. Results saved on this device." Device cards were shown, the app was still running at the end, and the crash log had no entry for the app.
Screenshots on the product website were taken in this run on API 35.

## Not tested automatically

A physical phone or tablet, a real home or office network with many devices, Ethernet, Windows hosts that answer NetBIOS (only the code path is unit tested), Private DNS and VPN notes on a real device, tablet and large-screen layouts on a real device. See docs/ACCEPTANCE-TEST.md.
