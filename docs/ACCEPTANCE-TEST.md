# v0.4.0 acceptance test on physical devices

The automated tests run on Android emulators and in headless Chromium on CI. These steps cover what only real devices on a real network can show. Scan only networks you administer. Write down anything that differs from what a step says.

Devices from MASTER_PRD.md: Samsung Galaxy S26, OnePlus 8 Pro, Samsung Galaxy Tab A9 (Android); a Windows 10 PC, WSL2 on it, and a Kali Linux machine (web app with the local agent).

Have the router's list of connected devices open (its admin page, "connected devices" or "DHCP clients"). That list is the reference for every scan.

## Android (S26, OnePlus 8 Pro, Tab A9)

### A1. Upgrade from v0.3.0

Leave v0.3.0 installed, with a saved scan in it. Open https://jalam1001.github.io/network-administrator/ on the device and tap Download the Android app, then open network-administrator-v0.4.0.apk.

Expected: Android offers Update (not Install) and asks for no permission. After it opens, About (menu in the top right) shows Version 0.4.0 and Core self-test "8 of 8 passed".

### A2. Saved result carried over

Open Network Discovery.

Expected: the v0.3.0 devices are listed under "Saved results from <date and time>: N devices in <range> ... carried over from v0.3.0."

### A3. Dashboard and menu

Go back to the dashboard. Expected: Status shows Ready, "Running in: Android app (WASM core 0.4.0)" and the Wi-Fi network with its address. Nine module cards follow: Network Discovery says Works, the other eight say "Planned for" their release (Network Topology v0.5.0).

Open the menu (top left). Open two Planned modules from it: each page says "Planned for vX" and lists its planned scope. Return with the back arrow and with the system Back gesture. Rotate the device; on the Tab A9 the module list also shows at the side in landscape. Switch the theme in the top-right menu between Light, Dark and System. Text should stay easy to read in each.

### A4. Network details and range checks

Turn off any VPN. In Network Discovery, the Network drop-down shows the Wi-Fi network (for example "Wi-Fi · wlan0 · 192.168.1.0/24") and the range is prefilled. Compare the address and gateway with the phone's Wi-Fi settings.

Type each of these and read the line under the field; Start Scan stays disabled for the bad ones:

8.8.8.0/24: "Only private ... addresses can be scanned."
10.0.0.0/16: "Too many addresses. One scan covers at most 1024 addresses (a /22)."
192.168.1.50-192.168.1.10: "The end of the range comes before the start."
192.168.1.10-20: "11 addresses: 192.168.1.10 to 192.168.1.20" (with your own prefix)

Put your own subnet back.

### A5. Full scan

Start Scan is disabled until "I administer this network or have permission to scan it" is ticked. Tick it and tap Start Scan.

Expected while it runs: progress, "N / 254 probed", elapsed time and devices found update. Go to the dashboard and to a Planned module and back: every screen responds at once and the scan is still running.

Expected at the end: "Scan complete: N devices. Results saved on this device." The router is tagged Default gateway and this device This device. Every listed device must be on the router's list; a listed device the router does not know is a failure (note its address). Some phones and laptops with firewalls may be missing; note how many. Hostnames show their source. MAC address is Unknown for most devices on Android 10 and later (see docs/DISCOVERY.md). Manufacturer is Unknown.

New in v0.4.0, please check: reverse DNS now asks the router directly. If Private DNS is on in the phone's settings, note whether hostnames with source Reverse DNS appear (in v0.3.0 they usually did not).

Open "How these results were obtained": it lists the probe methods, name lookups and the neighbor table outcome.

### A6. Stop and Refresh

Set the range to a /22 that contains your subnet, Start Scan, and after a few seconds Stop Scan. Expected: within about a second "Scan stopped: N devices."

Put your subnet back and scan again. Then switch off one listed device and tap Refresh. Expected: the same devices, and the switched-off one shows Not responding.

### A7. Saved result after closing

Close the app from recent apps, open it, open Network Discovery. Expected: the last result with its "Saved results from" line. Clear saved results removes it.

### A8. The web app in the phone's browser, with its Start the server button

Open https://jalam1001.github.io/network-administrator/app/ in Chrome on the phone (or tap the link in the Claude app, which opens it in a Chrome tab). The header shows v0.4.0 and a build number. Open Network Discovery.

If the app is not installed: tap Download the server. The page asks first ("Download the Network Administrator app?"); tap Download. Open the downloaded file; Android asks whether to install it (and, the first time, whether Chrome may install apps). Install it, then go back to the page.

Tap Start the server. Expected: the app's server starts (on Android 13 and later it asks once to show notifications; choose Allow, though the server runs either way), the notification "Network Administrator Server" with Stop appears, and you come back to the page. Within a few seconds the Network drop-down shows the phone's Wi-Fi network, without pressing anything else. If Chrome asks whether the page may reach apps or services on this device, choose Allow and note the exact wording. Run a scan (steps A4 and A5): it should find the same devices as the app.

Tap Stop on the notification. Expected: within a few seconds the page says the local server stopped and goes back to view-only. Tap Start the server again: it reconnects. The app's own Network Administrator Server icon starts it too.

Optional: install the page as an app from Chrome's menu (Add to Home screen or Install app) and repeat from the installed app.

### A10. Another device on the network (phone server over https)

On the phone with the app: open the app, tap the three dots (More options). Under Phone server, tap Start the server, then turn on Allow other devices on this network (it is off by default). Expected: the menu shows an address such as https://192.168.1.37:47124 (the phone's Wi-Fi address), a 6-digit pairing code and a certificate fingerprint; the notification shows the same address and code.

On another device on the same Wi-Fi (computer, tablet or second phone): open the address in its browser. Expected: a warning that the connection is not private (the certificate was made on the phone, so the browser does not know it). Choose Advanced, then Proceed. The web app opens from the phone, with the phone's address already filled in under Use a phone on your network. Enter the pairing code and tap Connect to the phone. Expected: the phone's networks appear; run a scan (steps A4 and A5).

Then open https://jalam1001.github.io/network-administrator/app/ on that device, Network Discovery: enter the address and the same code, tap Connect to the phone. If the browser asks whether the page may reach devices on your local network, choose Allow and note the wording. Expected: connected. Close and reopen the page: it connects by itself.

Run a full scan from the other device while the phone with the app lies with its screen off. Expected: the scan finishes and the page stays connected; the pairing code on the phone stays the same.

On the phone, turn off Allow other devices. Expected: the other device's page goes back to view-only within a few seconds.

### A9. Note for the report

Device model, Android version, Android System WebView version (Settings, Apps, Android System WebView), how many devices the router lists and how many the scan found, and the time the full scan took.

## Network Topology, v0.5.0 (one phone is enough)

### T1. Upgrade from v0.4.0

Install network-administrator-v0.5.0.apk over v0.4.0. Expected: it installs as an update, the header says v0.5.0, Network Discovery still shows your last scan, and the phone server pairing still works.

### T2. The map

Open 2 Network Topology. Expected: this device, the router and the devices from your last scan, in one box per network. Tap a device: its details slide up, with each connection marked Verified or Inferred. Try +, −, Fit, and pinch.

### T3. Snapshot and compare

Snapshot, Save snapshot. Later, scan again in Discovery, come back, tap Compare. Expected: New, Gone, Changed and Same counts that match what changed on your network; Show changes on the map marks them.

### T4. Export

Export, Export as HTML. Expected: Android asks where to save; the file opens in a browser and shows the map and a device table.

## Device Inventory, v0.6.0 (one phone is enough)

### I1. Upgrade from v0.5.0

Install network-administrator-v0.6.0.apk over v0.5.0. Expected: it installs as an update, the header says v0.6.0, Network Discovery and Topology still show your last scan, and 3 Device Inventory lists the devices of that scan, none marked New.

### I2. A new scan

Scan in Discovery. Expected: the message says how many new devices were added to Device Inventory (if any). In Inventory, a device that was there before shows Online; one that is gone shows Offline; a device you just connected shows New and the banner counts it.

### I3. Your label and notes

Tap a device, Edit, give it a label and a note, Save. Expected: the list shows your label; Search finds it by the note; it is still there after closing and opening the app, and after another scan.

### I4. Export and Show in Topology

Export, Export as CSV. Expected: Android asks where to save; the file opens in a spreadsheet with one row per device. In a device's record, Show in Topology opens the map with that device picked.

## Network Diagnostics, v0.7.0 (one phone; D4 needs a second device)

### D1. Upgrade and Quick check

Install network-administrator-v0.7.0.apk over v0.6.0. Expected: it installs as an update, the header says v0.7.0, Discovery, Topology and Inventory still show your devices, and 4 Network Diagnostics says Works. In Diagnostics, tick the permission box and Run Quick check. Expected: the box "Also check DNS and the internet" is ticked and the note under it names your DNS servers; this device's address, the gateway answered, the DNS server answered (marked on the internet if it is), and Internet: Works, with the time of the connection to example.com on port 443. Untick the box and run it again: only the local network is checked.

### D2. Ping and Stop

In a device's Inventory record, tap Diagnose. Expected: Diagnostics opens with Ping and that device picked. Run Ping. Expected: about one probe a second, then the share answered, the times and one bar per probe. Run Ping with 50 probes and tap Stop. Expected: it stops at once and the result says Stopped.

### D3. Port check, DNS lookup, a public address

Port check your router with the Web preset. Expected: 80 or 443 Open, the others Closed or No answer. DNS lookup a device name you know (or your router's address). Type 8.8.8.8 as the device for Ping. Expected: refused, strictly local, nothing runs.

### D4. Local speed and reports (optional)

On a second device, pair its browser with the phone's server (Discovery, Use a phone's server), open Diagnostics there and Run Local speed. Expected: a speed in Mbit/s. On the phone, Export, Report as HTML. Expected: Android asks where to save; the file opens in a browser.

## Remote Administration, v0.8.0 (one phone and one computer you administer with an SSH server, for example Kali or a Linux box)

### R1. Upgrade, add a host and trust its key

Install the v0.8.0 APK over v0.7.0. Expected: Discovery, Topology, Inventory and Diagnostics show what they showed before. Open Remote Administration, Add host: a name, the computer's local address, port 22, your user, Password. Try 8.8.8.8 first. Expected: refused under the field. With the right address, Save, then Connect. Expected: a dialog with the host's key type and SHA-256 fingerprint. On the computer, `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` prints the same fingerprint. Tap Trust this key, type the password. Expected: a terminal with the computer's prompt.

### R2. Terminal

Type `ls`, Enter. Run `top`, then the extra key Ctrl and c to stop it. Use the arrow keys to bring back the last command. Expected: output and colours as on the computer; top fills the screen and stops.

### R3. Files, System, Commands

Files: open a folder, upload a small file from the phone, download it again, rename it, then delete it. Expected: delete asks first and names the file. System: the computer's name, uptime, memory and disks. Commands: run Disk use; then add the command `rm /tmp/netadmin-test` and run it. Expected: it asks first and says the command deletes files.

### R4. A changed key (optional)

On the computer, in a throwaway test only: change the SSH host key, or point the saved host at another computer's address. Connect. Expected: a red warning with both fingerprints, and nothing is sent until you choose.

### R5. From a browser through the phone (optional)

On the phone, menu, Phone server: start it, Allow other devices, and turn on Allow remote administration (SSH). On another device, pair with the phone, then open Remote Administration there. Expected: the same hosts list, and Connect works; the password is asked or comes from the phone, never from that browser. Turn the switch off: Connect says remote administration is off on the phone server.

## Service Monitoring, v0.9.0 (one phone; a computer or tablet with a service on it, for example Termux's sshd)

### S1. Upgrade and add a service

Install the v0.9.0 APK over v0.8.0. Expected: everything from v0.8.0 is still there. Open Service Monitoring, Add service. Try 8.8.8.8 first. Expected: refused under the field. Then kind SSH, the computer's local address and port (Termux: 8022), Test now. Expected: "Answered" with the server's greeting. Save, then Start monitoring (allow notifications when asked). Expected: the service shows Up and a notification says Monitoring 1 service.

### S2. In the background

Close the app (swipe it away). Stop the SSH server on the computer (Termux: pkill sshd). Expected: within the interval plus a minute, "... is down". Start it again (sshd). Expected: "... is back up". Open the app: the outage is in the service's details.

### S3. Reports, Pause, Stop (optional)

Export an HTML report and open it. Pause the service; Stop monitoring from the notification. Expected: the notification goes away.

## Web app and PWA (any device)

### W1. Web app

Open https://jalam1001.github.io/network-administrator/app/. Expected: the same dashboard. On a computer without the agent, Network Discovery says the page cannot scan by itself, gives the agent steps, and says it is looking for the server.

### W2. Install as an app

From the browser menu choose Install app (Chrome, Edge) or Add to Home Screen. Open it from the icon, turn on airplane mode, close and open it again. Expected: it opens offline.

## Computers with the local agent (Windows 10, WSL2, Kali)

You need Node 18 or newer (`node --version`). Download network-administrator-agent-v0.8.0.zip from the v0.8.0 release and unzip it.

### C0. Termux on an Android phone (optional)

In Termux: `pkg install nodejs`, unzip the agent zip, and run `node netadmin-agent.mjs info`. Expected: the phone's Wi-Fi network with its gateway and DNS servers. Do not run the agent in Termux and the server icon at the same time: both use port 47123, and the second one says the port is in use.

### C1. Agent on its own

In a terminal in the unzipped folder:

```
node netadmin-agent.mjs info
```

Expected: this computer's networks with address, gateway and DNS servers, and a default range for the main one.

```
node netadmin-agent.mjs scan
```

Expected: a scan of the default range ending with the device list. On Windows and Kali, MAC addresses should appear for most devices (from the neighbor table).

### C2. Web app with the agent

```
node netadmin-agent.mjs serve
```

Leave it running. On the same computer open the web app and Network Discovery. Expected: within a few seconds, without pressing anything, the Network drop-down lists the computer's networks. Stop the agent with Ctrl-C: the page says the server stopped; start it again: the page reconnects by itself. Run steps A4 to A7 there. Status on the dashboard says it is running with the local agent.

WSL2 note: WSL2 normally sits behind its own virtual network (172.x), so a scan from WSL2 sees that network, not your Wi-Fi, unless mirrored networking is turned on. Note which you see.

Kali note: if `ping` needs extra rights there, the agent falls back to TCP probes; "How these results were obtained" says which was used.

### C3. Remote Administration through the agent

With the agent running, open Remote Administration in the web app on that computer, add another computer on the network that runs an SSH server and Connect. Expected: the trust dialog, then a sign-in with this computer's own SSH key, or a password asked each time (the agent never saves it). Windows 10: note whether password sign-in works; key sign-in should work either way.

## What to send back

For each step: passed or failed, and for failures what you saw. One device at a time is fine.
