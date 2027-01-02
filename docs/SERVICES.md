# Service Monitoring (v0.9.0)

Service Monitoring watches the services you add on your local network and tells you when one goes down or comes back. It scans nothing: it only checks the services you add, at the times you set.

## Local addresses only

Every service address must be a private (10.x, 172.16 to 31.x, 192.168.x), link-local (169.254.x) or loopback (127.x) IPv4 address. A public address or a name is refused by the core before anything is saved, and again by each host before anything is sent (Rules.kt checkSvc on Android, checkAction in backend/lib/host.mjs). Javed chose this on 1 January 2027 ("Just local is good enough"). There is no packet capture ("I already got pcap droid working, so maybe we skip this").

## The four kinds

The WASM core (core/src/svc.rs) plans each check and reads its answer. The host only carries out one action, svc: connect to ip:port (optionally with TLS), send the planned bytes, read up to the planned number of bytes, and report the time to connect and to the first byte. The core's judge then says up or down and why.

1. Web (HTTP or HTTPS): one GET of the path you give, with a User-Agent of NetworkAdministrator/0.9.0. Any answer below 500 counts as up, so a login page (401, 403) or a redirect is up; 500 and higher is down ("Server error: 503 Service Unavailable"). HTTPS accepts the device's own certificate without checking it, because home routers, NAS boxes and printers use self-signed ones; the check answers "is it answering", not "is it who it says". The form says this.
2. TCP port: up when the connection is accepted.
3. SSH: reads the server's greeting and is up when it starts with SSH-. It never signs in and sends nothing.
4. DNS: asks a DNS server on your network for a name (A, or AAAA). Up when it answers with an address; down on no answer, "The server does not know X" (NXDOMAIN) or a server error.

Each service has: interval 1, 5, 15, 30 or 60 minutes; timeout 2, 5 or 10 seconds; down after 1, 2 or 3 failed checks in a row; notify: down and back up, down only, or off. At most 25 services.

## History, uptime and reports

Every check is kept for 30 days: time, up or down, response time, the reason code. From it the core works out status (Up, Down, Waiting, Paused) and since when, uptime over 24 hours, 7 days and 30 days, average, fastest and slowest response, outages (start, end or "Still down", length, reason), recent checks and the response-time graph. Reports: HTML, CSV (every check) and JSON (format network-administrator-services), for 24 hours, 7 days or 30 days, for all services or one. No report contains anything but your services and their checks.

## Where the checks run

Android app: MonitorService, a foreground service (specialUse) with an ongoing notification ("Monitoring 3 services, 1 down") and Stop. It checks with the app closed. Alerts go to their own notification channel: "NAS web is down" (reason), "NAS web is back up" (down for, answered in). The first Start asks for the notification permission on Android 13 and later. Checks are timed with a timer while the service runs and with AlarmManager.setAndAllowWhileIdle as a backstop, holding a wake lock only for each round. It does not use exact alarms, so it needs no extra permission. Data: monitor.json in the app's private storage. The Kotlin host keeps its own copy of the judge (MonitorStore.judge), because the checks run while no WebView is open; it is tested against the core's own answers (tests/fixtures/svc-judge.json, written by the Rust tests), so the two agree.

Browser paired with the phone server: the page shows and changes the phone's monitoring (POST /api/monitor, only on the paired network server). The phone keeps checking when the browser closes.

Browser with the computer agent: the page checks by itself through the agent, only while the page is open (local storage netadmin.v1.services). The page says so.

## Limits

1. Doze: with the screen off and the phone still for a long time, Android spaces background work out, whatever the interval. The emulator measurement is in docs/VERIFICATION-0.9.0.md; a real phone may differ, and some makers stop background services more aggressively.
2. Monitoring does not start again by itself after the phone restarts. Open the app and tap Start.
3. The phone's browser through the phone server on the same phone (127.0.0.1) has no monitor; the page says to use the app or pair.
4. HTTPS certificates are not checked (see above).
