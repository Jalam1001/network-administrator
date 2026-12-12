# Network Discovery: methods and platform limits (v0.2.0)

This document says how every value on the Network Discovery screen is obtained, what each platform allows, and what is known not to work. Where something is uncertain, it says so.

## Rules the module follows

It does not need root on any platform, and it does not use paid services, cloud servers or any third-party network service. Every probe goes from the scanning device straight to the address being probed.

It does not invent data. A field that no method returned is shown as Unknown. A device is listed only if it answered a probe, answered mDNS, or (on desktop) appeared in the operating system's neighbor table during the scan.

It scans only private (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), link-local (169.254.0.0/16) and loopback (127.0.0.0/8) addresses, at most 1024 addresses per scan, inside one of those blocks. The range field is prefilled with the device's own subnet (the whole subnet if it is a /22 or smaller, otherwise the /24 that contains the device). A scan starts only after the user ticks "I administer this network or have permission to scan it". The same rules are enforced in the WASM core (browser check), the Android engine and the local agent, and tested against one shared file, tests/range-vectors.txt.

Only the most recent result is saved, on the device itself (localStorage). Clear saved results removes it.

## Where a scan can run

Android app: yes, natively, with the engine in android/app/src/main/java/io/github/jalam1001/netadmin/discovery/.

Desktop browser with the local agent: yes. The agent (backend/netadmin-agent.mjs) runs on the same computer and listens on 127.0.0.1:47123 only.

Plain browser tab (GitHub Pages without the agent): no. A web page cannot send ICMP, open TCP connections to arbitrary hosts and ports, send or receive mDNS or NetBIOS, read the ARP table, or read the computer's interfaces, subnet or gateway. The page says this, offers the agent, still checks ranges with the WASM core and still shows saved results. It never shows simulated results.

## This device's network

Android: ConnectivityManager's active network. Interface name and IPv4 address with prefix length come from LinkProperties, the default gateway from its default IPv4 route, DNS servers from LinkProperties, and the connection type (Wi-Fi, Ethernet, cellular, VPN) from NetworkCapabilities. Notes are shown when the active network is cellular, a VPN, or uses non-private addresses, and when Private DNS is on.

Local agent: os.networkInterfaces() for the address and prefix. The gateway comes from /proc/net/route or `ip route` on Linux, `route -n get default` on macOS and `route print` on Windows.

Known limits: Android does not give apps the device's own Wi-Fi MAC address (since Android 6), so it is shown as Unknown. When a VPN is active, Android reports the VPN as the active network, so the suggested range is the VPN's; disconnect the VPN to scan the Wi-Fi.

## How devices are found

Each address in the range is probed with up to 64 probes at a time. The gateway and the device itself are probed first.

1. ICMP echo. On Android this is InetAddress.isReachable with a 500 ms timeout, which uses Android's unprivileged ICMP ping socket when available and otherwise tries a TCP connection to port 7. On desktop the agent runs the system ping command (600 ms timeout). Response time comes from this step when it succeeds.
2. TCP connect to ports 80, 443, 22, 445, 62078 and 8080, 250 ms each on Android, 300 ms on desktop. A completed connection or an immediate refusal (TCP reset) both prove that a host is there, and the time to that answer is the response time. Nothing is sent over a connection that opens; it is closed at once.
3. mDNS (multicast DNS, port 5353). A DNS-SD service enumeration query is sent to 224.0.0.251 and answers are collected for 2.5 seconds. Responders inside the scanned range are added even if they ignored steps 1 and 2 (reachability "Seen via mDNS only"). On Android the app holds a Wi-Fi multicast lock during the scan (CHANGE_WIFI_MULTICAST_STATE permission).

Reachability shows Reachable (answered ICMP or TCP), Seen via mDNS only, or, after Refresh, Not responding for a listed device that no longer answers. "Detected by" says which probe answered.

Expect phones, tablets and laptops with firewalls to be missed sometimes. Many such devices ignore ping and have no open or refusing ports; some answer only mDNS, and some answer nothing. No unprivileged method finds them reliably. If 90 percent or more of a range answers, the scan adds a warning, because something between the device and the network (a VPN, a firewall or a captive portal) may be answering for every address.

## Hostname

Tried in this order, for each device found, with 800 ms per lookup; every name found is kept and the first one is shown, with its source:

1. Reverse DNS (PTR) through the device's normal resolver. Many home routers answer with the name the client gave over DHCP. With Android Private DNS turned on, these queries go to the Private DNS provider, which does not know local names, so this often returns nothing.
2. mDNS reverse lookup, sent as a unicast query to the device on port 5353 (Apple devices, most Linux machines, many printers and smart speakers).
3. NetBIOS name query (UDP 137), answered by Windows computers with file sharing enabled and by Samba servers.

A name equal to the IP address itself is ignored. If none answers, Hostname is Unknown.

## MAC address

Two sources, both shown with their source:

NetBIOS node status (UDP 137). Windows and Samba hosts include their MAC address in the answer. All-zero addresses are discarded.

The operating system's neighbor (ARP) table, read after probing. The local agent reads /proc/net/arp (or `ip -4 neigh show` if that gives nothing) on Linux and `arp -a` on macOS and Windows. This is the usual way to get MAC addresses and works for every device on the same subnet.

Android limits: apps targeting Android 10 (API 29) or later cannot read /proc/net/arp, and from Android 11 (API 30) the netlink request behind `ip neigh` is refused as well. The app targets API 35, so on current Android versions the neighbor table is not available and MAC addresses come only from NetBIOS. The app still tries and records the outcome in "How these results were obtained". Most devices on an Android scan will therefore show MAC address Unknown. There is no supported, non-root way around this.

MAC addresses with the locally administered bit set are marked as such. Phones and tablets use these randomized per-network addresses by default, so they identify the device on this network only.

## Manufacturer

Not filled in by v0.2.0. Manufacturer names come from the IEEE's MAC prefix (OUI) registry. The IEEE publishes the registry for download, but the pages checked for this release state no license that allows bundling and redistributing it in an application, so none is bundled, and Manufacturer is shown as Unknown with that reason. The local agent accepts a CSV file you download yourself with --oui oui.csv (first column the six hex digits of the prefix, second column the organization name) and then fills in Manufacturer for devices whose MAC address it knows. Randomized (locally administered) addresses never have a manufacturer.

## Controls

Start Scan runs one scan of the range. Stop Scan stops it within about a second: new probes stop, sockets are closed, and devices found so far are kept and saved with the note that the scan was stopped early. Refresh re-reads this device's network details and re-probes every device currently listed with the same probe methods, keeping the names and MAC addresses already found; devices that do not answer are marked Not responding. The progress bar counts addresses probed. Elapsed time and devices found update about every 0.4 seconds.

## Browser and local agent specifics

The agent accepts requests only from https://jalam1001.github.io and from http://localhost or http://127.0.0.1 pages on any port. Requests from other origins get HTTP 403. POST requests must be JSON. It answers Chrome's Private Network Access preflight. The dashboard's Content Security Policy allows connections to its own origin and to http://127.0.0.1:47123 only.

Chrome and Edge are expected to ask whether the site may access devices on the local network the first time it connects to the agent (Chrome's Local Network Access permission). Allow it. Behaviour here differs between browser versions; this was not tested on every version.

Safari blocks requests from an https page to http://127.0.0.1, so the agent cannot be used from Safari. Firefox treats 127.0.0.1 as a secure address and allows it.

The agent needs Node 18 or newer and nothing else. If no usable ping command is found (some containers), it uses TCP probes only and says so.

## Future Android versions

Android's developer documentation (Local network permission, developer.android.com/privacy-and-security/local-network-permission, read on 2026-12-11) says that from Android 17 (API 37), apps that target API 37 or higher need the ACCESS_LOCAL_NETWORK runtime permission for TCP, UDP and mDNS traffic to local network addresses, and that apps targeting API 36 or lower get local network access through the INTERNET permission. v0.2.0 targets API 35, so it is not affected and asks for no runtime permission. Raising the target to 37 in a later version will require asking for that permission. The page does not mention ICMP.
