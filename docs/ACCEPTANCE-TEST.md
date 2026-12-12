# v0.3.0 acceptance test on a physical Android device

The automated tests run on Android emulators. These steps cover what only a real phone or tablet on a real network can show.

These steps check Network Discovery on a network you administer, such as your home Wi-Fi. Scan only networks you are authorized to administer. Each step says what you should see. Write down anything that differs.

Before you start, have the router's admin page open, or another way to list the devices connected to it (most routers show a "connected devices" or "DHCP clients" page). That list is the reference to compare the scan against.

## 1. Install the APK

Use a phone or tablet with Android 13 or later. If v0.2.0 is installed, leave it installed: this also tests the upgrade.

On the device, open https://jalam1001.github.io/network-administrator/ and tap Download the APK, or open the v0.3.0 release page:

https://github.com/Jalam1001/network-administrator/releases/tag/v0.3.0

Open network-administrator-v0.3.0.apk. Android should offer Update if v0.2.0 is installed, and Install otherwise. Android should not ask for any permission at install or when the app opens.

Optional, from a computer with adb (one command at a time):

```
adb install -r network-administrator-v0.3.0.apk
```

```
adb shell dumpsys package io.github.jalam1001.netadmin | grep -A4 "requested permissions"
```

Expected: INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE, and nothing else.

## 2. Dashboard

Open the app. The header shows Network Administrator and v0.3.0. System status shows App runtime "Native Android (Kotlin, Jetpack Compose)", Connectivity "Online (Wi-Fi)", "Network modules: 1 of 9 implemented" and "Network Discovery scanning: Available (native)". Nine module cards follow. Network Discovery has the badge Available; the other eight say Placeholder.

Open each placeholder module: its page says Not implemented and lists its planned scope. Return with the Dashboard link, with the system Back gesture, and by tapping the header. Rotate the device: the page you are on stays open. Turn on dark theme in Android's settings: the app follows it.

## 3. Network details

Connect the phone to your Wi-Fi (turn off any VPN). Open Network Discovery.

Expected: the card says "Native discovery available". Under This device's network: Interface (usually wlan0), the phone's IPv4 address, the subnet (for example 192.168.1.0/24), the default gateway (the router's address), Connection Wi-Fi, and DNS servers. Compare the address and gateway with Settings, Wi-Fi, your network, on the phone. A note says Android does not give apps the device's own MAC address.

## 4. Range checks

The range field is prefilled with your subnet. Type each of these and read the line under the field; Start Scan should be disabled for the bad ones:

8.8.8.0/24: "Only private ... addresses can be scanned."
10.0.0.0/16: "Too many addresses. One scan covers at most 1024 addresses (a /22)."
192.168.1.50-192.168.1.10: "The end of the range comes before the start."
192.168.1.10-20: "11 addresses: 192.168.1.10 to 192.168.1.20" (with your own prefix)

Put your own subnet back.

## 5. Full scan

Leave the authorization box unticked: Start Scan is disabled. Tick it. Tap Start Scan.

Expected while it runs: the progress bar fills, "N / 254 probed" counts up, Elapsed time and Devices found update. On a /24 the scan should finish in roughly 10 to 40 seconds.

While it runs, go back to the dashboard, open a placeholder module, and open Network Discovery again. Every screen should respond at once, and the scan should still be running when you return.

Expected at the end: "Scan complete: N devices. Results saved on this device." The list includes the router (tagged Default gateway) and this phone (tagged This device). Compare the list with the router's list of connected devices:

Every listed device must exist on the router's list. A listed device that the router does not know about is a failure; note its IP address.
Some devices on the router's list may be missing, typically phones and laptops with firewalls that ignore every probe. That is a known limitation, not a failure, but note how many were missed.
Response times should be plausible (a few ms to a few hundred ms).
Hostname shows a name with its source (Reverse DNS, mDNS or NetBIOS) where one answered, and otherwise Unknown. Check two or three names against the router's list.
MAC address is Unknown for most devices on Android (see docs/DISCOVERY.md). Windows PCs with file sharing on may show one with source NetBIOS; if so, compare it with the router's list.
Manufacturer is Unknown for every device in this version, with a note why.

Open "How these results were obtained" at the bottom. It lists the probe methods, mDNS response counts, and what happened when the app tried to read the neighbor table (expected on Android 10 and later: not permitted).

## 6. Stop

Change the range to cover a /22 that includes your subnet (for example 192.168.0.0/22 if your subnet is 192.168.1.0/24), tap Start Scan, and after a few seconds tap Stop Scan.

Expected: within about a second the progress shows Stopped and the message "Scan stopped: N devices." Start Scan is enabled again. Devices found before the stop are listed.

Set the range back to your subnet and run a full scan again so the saved result is a complete one.

## 7. Refresh

Turn off Wi-Fi on one listed device (or unplug it). Tap Refresh.

Expected: network details are re-read, every listed device is probed again, the list keeps the same devices with their names, and the device you switched off now shows Not responding. Switch it back on and tap Refresh again; it returns to Reachable (this can take a minute while it reconnects).

## 8. Saved results

Close the app completely (swipe it away from recent apps) and open it again, then open Network Discovery.

Expected: "Saved results from <date and time>: N devices in <range>" with the list from the last scan. Clear saved results removes it.

## 9. Website

On a computer or the phone, open https://jalam1001.github.io/network-administrator/.

Expected: a product page for v0.3.0 with screenshots, a Download the APK button that downloads network-administrator-v0.3.0.apk, links to the repository and the release notes, and the permissions and limitations. It does not scan.

## What to send back

For each step: passed or failed, and for failures what you saw. For step 5: how many devices the router lists, how many the scan found, and the IP of any device the scan listed that the router does not know. The phone model and Android version, and whether v0.2.0 was installed before step 1.
