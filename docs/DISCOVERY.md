# Network Discovery: methods and platform limits (v0.4.0)

This document says how every value on the Network Discovery screen is obtained, what each platform allows, and what is known not to work. Where something is uncertain, it says so.

## Rules the module follows

It runs in the Android app, or in a browser connected to the local agent on a computer. It does not need root, and it does not use paid services, cloud servers or any third-party network service. Every probe goes from the scanning device straight to the address being probed.

It does not invent data. A field that no method returned is shown as Unknown. A device is listed only if it answered a probe, answered mDNS, or appeared in the neighbor table during the scan (not available on current Android, see MAC address).

It scans only private (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), link-local (169.254.0.0/16) and loopback (127.0.0.0/8) addresses, at most 1024 addresses per scan, inside one of those blocks. The range field is prefilled with the device's own subnet (the whole subnet if it is a /22 or smaller, otherwise the /24 that contains the device). A scan starts only after the user ticks "I administer this network or have permission to scan it". The rules are enforced by the WASM core (core/src/ipv4.rs), which also checks the field as you type, and tested against tests/range-vectors.txt. The Android host and the agent check every address again before they open a socket.

The most recent result for each network is saved on the device itself, in the local storage of the app's WebView (Android) or of the browser (web app). Clear saved results removes the result for the selected network. v0.3.0 kept its result in an SQLite database (netadmin.db); v0.4.0 reads it once after an upgrade, read-only, and shows it marked "carried over from v0.3.0".

## Where a scan runs

The discovery engine is in the WASM core (core/src/engine.rs). It plans every probe and lookup and builds the results. The host only carries out what it asks for: on Android the Kotlin host (android/.../host/Probes.kt) with Java sockets, on a computer the local agent (backend/lib/host.mjs) with Node sockets and the system ping command. A browser on its own cannot scan, because web pages cannot open network sockets. docs/ARCHITECTURE.md has the details.

## This device's network

Android: every network ConnectivityManager reports, the default one first, and you choose which one to scan. Interface name and IPv4 address with prefix length come from LinkProperties, the default gateway from its default IPv4 route, DNS servers from LinkProperties, and the connection type (Wi-Fi, Ethernet, cellular, VPN) from NetworkCapabilities. Notes are shown when the active network is cellular, a VPN, or uses non-private addresses, and when Private DNS is on. The screen listens for changes to the default network (ConnectivityManager.registerDefaultNetworkCallback) and re-reads the details when it changes.

Computer (local agent): every IPv4 interface Node reports (os.networkInterfaces), the default gateway from the routing table, and DNS servers from /etc/resolv.conf or the system's resolver settings.

Known limits: Android does not give apps the device's own Wi-Fi MAC address (since Android 6), so it is shown as Unknown. When a VPN is active, Android reports the VPN as the default network; pick the Wi-Fi network in the drop-down to scan it.

## How devices are found

Each address in the range is probed with up to 64 probes at a time. The gateway and the device itself are probed first.

1. ICMP echo. On Android this is InetAddress.isReachable with a 500 ms timeout, which uses Android's unprivileged ICMP ping socket when available and otherwise tries a TCP connection to port 7. The local agent uses the system ping command. Response time comes from this step when it succeeds.
2. TCP connect to ports 80, 443, 22, 445, 62078 and 8080, 250 ms each. A completed connection or an immediate refusal (TCP reset) both prove that a host is there, and the time to that answer is the response time. Nothing is sent over a connection that opens; it is closed at once.
3. mDNS (multicast DNS, port 5353). A DNS-SD service enumeration query is sent to 224.0.0.251 and answers are collected for 2.5 seconds. Responders inside the scanned range are added even if they ignored steps 1 and 2 (reachability "Seen via mDNS only"). On Android the app holds a Wi-Fi multicast lock while it listens (CHANGE_WIFI_MULTICAST_STATE permission).

Reachability shows Reachable (answered ICMP or TCP), Seen via mDNS only, or, after Refresh, Not responding for a listed device that no longer answers. "Detected by" says which probe answered.

Expect phones, tablets and laptops with firewalls to be missed sometimes. Many such devices ignore ping and have no open or refusing ports; some answer only mDNS, and some answer nothing. No unprivileged method finds them reliably. If 90 percent or more of a range answers, the scan adds a warning, because something between the device and the network (a VPN, a firewall or a captive portal) may be answering for every address.

## Hostname

Tried in this order, for each device found, with 800 ms per lookup; every name found is kept and the first one is shown, with its source:

1. Reverse DNS (PTR). Changed in v0.4.0: the core builds the PTR queries itself and the host sends them over UDP port 53 straight to the DNS servers the operating system reports for the network being scanned (at most two), instead of through the system resolver. Many home routers answer with the name the client gave over DHCP. Because the queries go to the network's own DNS servers, Android Private DNS should no longer get in the way; this has not yet been checked on a physical device. If the network's DNS servers are public ones, they do not know local names and this returns nothing.
2. mDNS reverse lookup, sent as a unicast query to the device on port 5353 (Apple devices, most Linux machines, many printers and smart speakers).
3. NetBIOS name query (UDP 137), answered by Windows computers with file sharing enabled and by Samba servers.

A name equal to the IP address itself is ignored. If none answers, Hostname is Unknown.

## MAC address

Two sources, both shown with their source:

NetBIOS node status (UDP 137). Windows and Samba hosts include their MAC address in the answer. All-zero addresses are discarded.

The operating system's neighbor (ARP) table, read after probing. The host tries /proc/net/arp, then `ip -4 neigh show`, then `arp -a` (Windows and macOS), and the core parses the text. On a computer, through the local agent, this is the usual way to get MAC addresses.

Android limits: apps targeting Android 10 (API 29) or later cannot read /proc/net/arp, and from Android 11 (API 30) the netlink request behind `ip neigh` is refused as well. The app targets API 35, so on current Android versions the neighbor table is not available and MAC addresses come only from NetBIOS. The app still tries and records the outcome in "How these results were obtained". Most devices on an Android scan will therefore show MAC address Unknown. There is no supported, non-root way around this.

MAC addresses with the locally administered bit set are marked as such. Phones and tablets use these randomized per-network addresses by default, so they identify the device on this network only.

## Manufacturer

Not filled in by v0.4.0. Manufacturer names come from the IEEE's MAC prefix (OUI) registry. The IEEE publishes the registry for download, but the pages checked for this release state no license that allows bundling and redistributing it in an application, so none is bundled, and Manufacturer is shown as Unknown with that reason. Randomized (locally administered) addresses never have a manufacturer.

## Controls

Start Scan runs one scan of the range. Stop Scan stops it within about a second: no new probes start, probes already in flight end within their short timeouts in the background, and devices found so far are kept and saved with the note that the scan was stopped early. Refresh re-reads this device's network details and re-probes every device currently listed with the same probe methods, keeping the names and MAC addresses already found; devices that do not answer are marked Not responding. The progress bar counts addresses probed. Elapsed time and devices found update about every 0.2 seconds. Probes run in the host (64 at a time) and the core takes their results in small batches between screen updates, so the dashboard and other screens stay usable while a scan runs, and leaving the screen does not stop it.

## Future Android versions

Android's developer documentation (Local network permission, developer.android.com/privacy-and-security/local-network-permission, read on 2026-12-11) says that from Android 17 (API 37), apps that target API 37 or higher need the ACCESS_LOCAL_NETWORK runtime permission for TCP, UDP and mDNS traffic to local network addresses, and that apps targeting API 36 or lower get local network access through the INTERNET permission. v0.4.0 targets API 35, so it is not affected and asks for no runtime permission. Raising the target to 37 in a later version will require asking for that permission. The page does not mention ICMP.
