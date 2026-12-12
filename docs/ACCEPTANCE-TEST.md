# v0.2.0 acceptance test on a real network

These steps check Network Discovery on a network you administer, such as your home Wi-Fi. Scan only networks you are authorized to administer. Each step says what you should see. Write down anything that differs.

Before you start, have the router's admin page open, or another way to list the devices connected to it (most routers show a "connected devices" or "DHCP clients" page). That list is the reference to compare the scan against.

## 1. Install the APK

On the phone, open the v0.2.0 release page:

https://github.com/Jalam1001/network-administrator/releases/tag/v0.2.0

Download network-administrator-v0.2.0.apk and open it. It installs over v0.1.0. Android should not ask for any permission at install or when the app opens.

Optional, from a computer with adb (one command at a time):

```
adb install -r network-administrator-v0.2.0.apk
```

```
adb shell dumpsys package io.github.jalam1001.netadmin | grep -A4 "requested permissions"
```

Expected: INTERNET, ACCESS_NETWORK_STATE and CHANGE_WIFI_MULTICAST_STATE, and nothing else.

## 2. Check that v0.1 still works

Open the app. The dashboard shows System status with "WASM core: Self-test 9/9 passed" and "Network modules: 1 of 9 implemented". Network Discovery has the badge Available; the other eight say Placeholder and their pages still say Not implemented. Open View WASM self-test details: 9 of 9 checks pass.

## 3. Network details

Connect the phone to your Wi-Fi (turn off any VPN). Open Network Discovery.

Expected: "Native discovery available". Under This device's network: Interface (usually wlan0), the phone's IPv4 address, the subnet (for example 192.168.1.0/24), the default gateway (the router's address), Connection Wi-Fi, and DNS servers. Compare the address and gateway with Settings, Wi-Fi, your network, on the phone. A note says Android does not give apps the device's own MAC address.

## 4. Range checks

The range field is prefilled with your subnet. Type each of these and read the line under the field; Start Scan should be disabled for the bad ones:

8.8.8.0/24: "Only private ... addresses can be scanned."
10.0.0.0/16: "Too many addresses. One scan covers at most 1024 addresses."
192.168.1.50-192.168.1.10: "The end of the range comes before the start."
192.168.1.10-20: "11 addresses: 192.168.1.10 to 192.168.1.20" (with your own prefix)

Put your own subnet back.

## 5. Full scan

Leave the authorization box unticked: Start Scan is disabled. Tick it. Tap Start Scan.

Expected while it runs: the progress bar fills, "N / 254 probed" counts up, Elapsed time and Devices found update. On a /24 the scan should finish in roughly 10 to 40 seconds.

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

Close the app completely (swipe it away) and open it again, then open Network Discovery.

Expected: "Saved results from <date and time>: N devices in <range>" with the list from the last scan. Clear saved results removes it.

## 9. Web dashboard in a browser

Open https://jalam1001.github.io/network-administrator/ on a computer.

Expected: the dashboard shows version v0.2.0. Network Discovery says "Scanning is not possible from a web page", lists what is available in the browser and what is not, and offers Connect to local agent. The range field still checks ranges. No devices are shown unless you scanned earlier in this browser.

## 10. Optional: local agent on a computer

On a computer on the same network, with Node 18 or newer, download netadmin-agent-v0.2.0.zip from the release, unzip it, and run (one command at a time):

```
node netadmin-agent-v0.2.0/backend/netadmin-agent.mjs info
```

Expected: your interface, address, subnet, gateway and a default range.

```
node netadmin-agent-v0.2.0/backend/netadmin-agent.mjs scan
```

Expected: a scan of the default range printed in the terminal. On a computer, MAC addresses should be filled in for most devices on the same subnet (from the ARP table), so compare them with the router's list.

```
node netadmin-agent-v0.2.0/backend/netadmin-agent.mjs serve
```

Then in Chrome, Edge or Firefox on the same computer, open the dashboard, go to Network Discovery and choose Connect to local agent. Allow local network access if the browser asks. Expected: "Connected to local agent 0.2.0", the computer's network details, and scans that behave as in steps 5 to 8. Stop the agent with Ctrl+C.

## What to send back

For each step: passed or failed, and for failures what you saw. For step 5: how many devices the router lists, how many the scan found, and the IP of any device the scan listed that the router does not know. The phone model and Android version.
