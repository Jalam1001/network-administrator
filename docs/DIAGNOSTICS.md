# Network Diagnostics: what each test does (v0.7.0)

Module 4 troubleshoots the local network. Every test is planned and read by the WASM core (core/src/diag.rs, operations diag.*); the screen (web/js/diagnostics.js) sends the planned probes one at a time through the host and shows the result. The same code runs in the Android app and in the web app.

Local first. Ping, Port check and Traceroute go only to private (10.x, 172.16 to 31.x, 192.168.x), link-local (169.254.x) or loopback (127.x) addresses: the core refuses any other target before anything is sent, and the hosts (the Android app, the phone server and the local agent) refuse it again. Javed first chose strictly local for everything (29 December). On 30 December his phone's Quick check showed DNS and Internet "Not checked", because its DNS servers (9.9.9.9 and 1.1.1.1) are on the internet, and he asked for those checks ("We need to add those checks that fail since it's only local"). So two things may now leave the local network, and the screen says so before they run: the Quick check's internet checks (a box, on by default) and a DNS lookup sent to one of this device's own DNS servers that is on the internet.

## Where each test runs

Quick check, Ping, Port check, DNS lookup: the Android app, the phone server (a page paired with the phone over the network) and the local agent on a computer.

Traceroute: only the local agent on a computer (it runs the system traceroute or tracert). Android apps cannot set the hop limit of a packet without root, so the Android app says why it cannot.

Local speed: only a page paired with a phone server (Discovery, Use a phone's server). It times a download from that phone over your network. On the same device it would measure nothing, so it is off there and says why.

A plain browser with no server sends no probes; every test says so.

## The tests

Quick check: this device's address on the network, the default gateway (three probes: ICMP echo where the system allows it, otherwise a TCP connection to port 80, 443 or 53, where a refused connection also proves the gateway is there), then, with "Also check DNS and the internet" ticked: a DNS question for example.com to up to two of the DNS servers this device is set to use, wherever they are, and one TCP connection to port 443 of the address the server gave (only the connection is made; nothing is sent over it, and it is closed at once). Internet: Works (the connection was made, measured), No connection (the name was found but port 443 did not answer within 3 seconds: web traffic blocked, or the line is down) or Not known (no DNS answer). The hosts allow this one exception only: a single TCP step to port 443 of a public unicast address, marked as the internet check. With the box unticked the Quick check stays strictly local, as before: only DNS servers on local addresses are asked, and the internet line is at most Inferred.

Ping: 5 to 50 probes to one device, one a second. On Android each probe is InetAddress.isReachable (ICMP echo where it can, otherwise TCP port 7), and the time includes that; the agent uses the system ping. Result: answered and lost, fastest, average and slowest time, and jitter (the average change from one answer to the next), with one bar per probe.

Port check: up to 20 TCP ports on one device, 2 seconds each. Open (a program accepted the connection), Closed (the device refused it, so it is up but nothing listens) or No answer (a firewall, or no device at that address). Only the connection is made; nothing is sent over it. Presets: Web, Remote, Files, Printer.

DNS lookup: one question (A for a name, PTR for an address) to one of the DNS servers this device is set to use (marked "on the internet" when it is, and the screen says the question leaves the local network), or to a DNS server on your network, such as the default gateway. Any other server on the internet is refused.

Traceroute: up to 15 hops, numeric, one probe per hop, 1 second per hop, through the agent's system tool. Each hop's address and time, or No answer.

Local speed: a download of 5 to 50 MB of zeros from the paired phone server (GET /api/speed/<bytes>, at most 100 MB, behind the same pairing token as everything else), timed by the page, in Mbit/s.

## Verdicts and marks

Passed, Partly passed, Failed or Stopped. Stop ends a test at once and keeps what it had. Values are measured unless marked Inferred (worked out, such as the internet line) or Unavailable (no method gave them).

## History and reports

Every finished test is kept on the device only (key netadmin.v1.diagnostics, at most 100, newest first). Tap a result to see it again; Run again repeats it; Delete removes it. Export: HTML (a report that opens anywhere, no scripts), JSON (can be imported, on another device too, format network-administrator-diagnostics) or CSV (for a spreadsheet). Import adds the results that are not already there. Delete all results asks first.

## Links

Diagnose in a device's Inventory record and in its Topology details opens Diagnostics with Ping and that device picked.

## Limits

No background checks: that is Service Monitoring, Phase 6. No traceroute or speed test on the phone by itself. Ping times on Android include the system's choice of ICMP or TCP port 7. The internet check uses example.com (reserved for examples by IANA) and port 443; a network that blocks only that address or port shows No connection.
