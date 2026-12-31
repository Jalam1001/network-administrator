#!/usr/bin/env python3
"""Another device on the network, played by Chrome on the emulator.

On a running emulator with the release APK freshly installed:
  1. in the app's menu, start the server and turn on Allow other devices;
     read the address and the pairing code the app shows (and check that
     the notification shows the same);
  2. open that https address in Chrome: Chrome's certificate warning (the
     page Javed will see the first time), Advanced, Proceed;
  3. the page the phone serves itself: its address is filled in; enter the
     code, connect, scan;
  4. another page (OTHER_URL: the build on localhost, or the live github.io
     page) pairs with the same code (it stays until the app gives a new one);
  5. a second phone, played from the test machine, pairs and runs a full
     scan batch while this phone's screen is off and Android puts it in
     light idle: health must keep answering (tests/js/lan-soak.mjs);
  6. turning Allow other devices off sends that page back to view-only.

Chrome is read through its DevTools socket where it hides the page from the
accessibility tree (see tests/js/cdp-page.mjs). The certificate warning is a
Chrome page, so it is shown in a screenshot for the report.

Usage: phone_lan_driver.py OUT_DIR OTHER_URL
"""
import os, re, subprocess, sys, time
from urllib.parse import urlparse

sys.argv = [sys.argv[0], sys.argv[1], "--screenshots"] + sys.argv[2:]
import ui_driver as u  # noqa: E402

PKG = u.PKG
CHROME = "com.android.chrome"
OTHER = next((a for a in sys.argv[3:] if a.startswith("http")), "http://localhost:8080/#/m/discovery")
log = u.log
adb = u.adb
CDP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "js", "cdp-page.mjs")


def cdp(key, *args, quiet=False):
    adb("forward", "tcp:9333", "localabstract:chrome_devtools_remote", check=False)
    r = subprocess.run(["node", CDP, "9333", key, *args], capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        if not quiet:
            log(f"DevTools {args[0]}: {r.stderr.strip()[:200]}")
        return None
    return r.stdout


def tap_here(rid=None, text=None):
    """Tap an element where it is (the top bar is above the area scroll_to accepts)."""
    n = u.wait_for(rid=rid, text=text, timeout=15)
    x, y, _, _ = u.center(n)
    adb("shell", "input", "tap", str(x), str(y))
    log(f"tapped {rid or text}")
    time.sleep(0.8)


def tap_menu(rid, text):
    """An item in the app's menu: by id, or by its text where the WebView gives no id."""
    root = u.dump()
    n = u.find(root, rid=rid)
    if n is None or n.get("bounds") == "[0,0][0,0]":
        n = u.find(root, text=text)
    if n is None:
        raise RuntimeError(f"menu item {text!r} not found; " + u.describe(root))
    x, y, _, _ = u.center(n)
    adb("shell", "input", "tap", str(x), str(y))
    log(f"tapped {text}")
    time.sleep(0.8)


def app_menu():
    """Open the app's menu and return once the phone server section has been read."""
    adb("shell", "am", "start", "-W", "-n", f"{PKG}/.MainActivity")
    u.wait_for(text="Ready", timeout=40)
    for _ in range(3):
        if u.find(u.dump(), text="Allow other devices") is not None:
            return  # the menu is still open from before
        tap_here(text="More options")
        try:
            u.wait_for(text="Allow other devices", timeout=8)
            return
        except RuntimeError:
            log("the menu did not open; tapping More options again")
    raise RuntimeError("the app's menu did not open")


def server_state():
    """Address, code and fingerprint as the app's menu shows them (found by id, or by their look)."""
    root = u.dump()
    texts = [n.get("text", "") for n in root.iter("node") if n.get("text")]
    def t(rid, pattern):
        n = u.find(root, rid=rid)
        if n is not None and u.text_of(n).strip():
            return u.text_of(n).strip()
        return next((x.strip() for x in texts if re.fullmatch(pattern, x.strip())), None)
    return (t("ps-address", r"https://\d+\.\d+\.\d+\.\d+:47124"), t("ps-code", r"\d{6}"), t("ps-fingerprint", r"([0-9A-F]{2}:){31}[0-9A-F]{2}"))


def note_text():
    return adb("shell", "dumpsys", "notification", "--noredact", check=False)


def page_text(key):
    return cdp(key, "text", quiet=True) or ""


def wait_page(key, pred, timeout, what):
    end = time.time() + timeout
    while time.time() < end:
        t = page_text(key)
        if pred(t):
            return t
        time.sleep(1)
    raise RuntimeError(f"{what}: not seen within {timeout} s; page text: {page_text(key)[:300]!r}")


def main():
    u.H = u.screen_height()
    adb("shell", "svc", "power", "stayon", "true", check=False)
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP", check=False)
    adb("shell", "wm", "dismiss-keyguard", check=False)
    adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS", check=False)
    adb("shell", "am", "force-stop", PKG)

    # 1. The app's menu: start the server, allow other devices.
    app_menu()
    u.shot("lan-01-menu-off.png")
    if u.find(u.dump(), text="Start the server") is not None:
        tap_menu("ps-toggle", "Start the server")
    u.wait_for(text="Stop the server", timeout=15)
    root = u.dump()
    box = next((n for n in root.iter("node") if n.get("class") == "android.widget.CheckBox"), None)
    log("Allow other devices is off by default: " + (str(box.get("checked") == "false") if box is not None else "switch not found in the UI tree"))
    tap_menu("ps-lan", "Allow other devices")
    addr = code = fp = None
    end = time.time() + 20
    while time.time() < end and not (addr and code):
        addr, code, fp = server_state()
        time.sleep(1)
    if not addr or not code:
        raise RuntimeError("the app did not show an address and pairing code; " + u.describe(u.dump()))
    log(f"the app shows the address {addr}, pairing code {code}, certificate fingerprint {fp}")
    # They must be on the screen, not only in the page below it (Javed's OnePlus, 31 Dec:
    # "No port no 6 digit" while both were in the page, out of sight).
    root = u.dump()
    for rid, value in (("ps-address", addr), ("ps-code", code)):
        n = u.find(root, rid=rid) or u.find(root, text=value)
        if n is None:
            raise RuntimeError(f"{rid} not found in the UI tree")
        else:
            _, y, _, _ = u.center(n)
            log(f"{rid} on screen at y={y} of {u.H}: " + ("PASS" if 0 < y < u.H * 0.92 else "FAIL"))
            if not 0 < y < u.H * 0.92:
                raise RuntimeError(f"{rid} is not on the screen when the menu opens (y={y}, screen {u.H})")
    u.shot("lan-02-menu-on.png")
    n = note_text()
    log("the notification shows the same address and code: " + str(addr in n and code in n))
    host = urlparse(addr).netloc
    if not re.match(r"^\d+\.\d+\.\d+\.\d+:47124$", host):
        raise RuntimeError(f"unexpected address {addr}")

    # 2. Chrome opens the address: the certificate warning.
    log(subprocess.run(["sh", "scripts/chrome-prep.sh"], capture_output=True, text=True).stdout.strip())
    if OTHER.startswith("http://localhost:8080"):
        adb("reverse", "tcp:8080", "tcp:8080", check=False)
    adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", f"{addr}/#/m/discovery", CHROME)
    t = wait_page(host, lambda x: "private" in x.lower() or "Network Administrator" in x, 40, "Chrome's certificate warning or the page")
    if "Network Administrator" in t and "private" not in t.lower():
        log("Chrome opened the page with no warning (it already trusted the certificate)")
    else:
        log("Chrome's warning: " + " ".join(t.split())[:400])
        u.shot("lan-03-chrome-certificate-warning.png")
        cdp(host, "clickid", "details-button")
        time.sleep(1)
        u.shot("lan-04-chrome-advanced.png")
        adv = page_text(host)
        log("after Advanced: " + " ".join(adv.split())[:300])
        if cdp(host, "clickid", "proceed-link") is None:
            raise RuntimeError("Chrome's warning has no Proceed link")
        log("tapped Proceed on this test emulator")

    # 3. The page the phone serves itself.
    wait_page(host, lambda x: "Use a phone on your network" in x, 40, "the page served by the phone")
    filled = cdp(host, "text", quiet=True)
    log("the page served by the phone loaded over https")
    cdp(host, "fill", "lan-code", code)
    cdp(host, "clickid", "lan-connect")
    t0 = time.time()
    wait_page(host, lambda x: "Looking for the server" not in x and "Use a phone on your network" not in x and ("wlan0" in x or "eth0" in x), 30, "connected to the phone server")
    log(f"the page served by the phone paired and connected in {time.time() - t0:.1f} s")
    u.shot("lan-05-phone-page-connected.png")
    cdp(host, "click", "I administer this network")
    cdp(host, "click", "Start Scan")
    t0 = time.time()
    t = wait_page(host, lambda x: "Scan complete" in x, 180, "scan through the network server")
    log(f"scan through the network server finished after {time.time() - t0:.1f} s: " + re.search(r"Scan complete[^\n]*", t).group(0))
    u.shot("lan-06-phone-page-scan.png")

    # 4. Another page pairs with the same code.
    m = re.search(r"[Pp]airing code:? (\d{6})", note_text())
    new_code = m.group(1) if m else None
    log(f"the code stayed the same after a pairing: {new_code == code}")
    if new_code != code:
        raise RuntimeError(f"the pairing code changed after a pairing ({code} to {new_code})")
    okey = urlparse(OTHER).netloc
    adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", OTHER, CHROME)
    wait_page(okey, lambda x: "Network Discovery" in x, 40, f"the page at {OTHER}")
    # On this emulator the page at OTHER also sees the app's server on 127.0.0.1 (the same phone), so it
    # shows no address box; pair it the way the box's button does, from this other origin, to test that path.
    time.sleep(3)
    r = cdp(okey, "eval", f"window.__netadmin.pairLan({host!r}, {new_code!r}).then(ok => ({{ ok, lan: window.__netadmin.host.lan === true, base: window.__netadmin.host.base }}))")
    log(f"{OTHER} paired with the phone's https server using the same code (from the other origin): {r.strip() if r else r}")
    if not r or '"lan":true' not in r:
        raise RuntimeError(f"{OTHER} did not pair with the phone server")
    u.shot("lan-07-other-page-connected.png")

    # 5. A second phone scans while this phone's screen is off and Android idles it.
    adb("forward", "tcp:47125", "tcp:47124", check=False)
    adb("shell", "am", "start", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.HOME", check=False)
    adb("shell", "input", "keyevent", "KEYCODE_SLEEP", check=False)
    adb("shell", "dumpsys", "battery", "unplug", check=False)
    log("screen off, on battery: " + adb("shell", "dumpsys", "deviceidle", "force-idle", "light", check=False).strip()[:120])
    soak = subprocess.run(["node", os.path.join(os.path.dirname(CDP), "lan-soak.mjs"), "https://127.0.0.1:47125", code, "75", host.split(":")[0].rsplit(".", 1)[0] + "."],
                          capture_output=True, text=True, timeout=400)
    for line in soak.stdout.strip().splitlines():
        log("second phone: " + line)
    held = adb("shell", "dumpsys", "power", check=False)
    log("wake lock held by the server while other devices are allowed: " + str("netadmin:lan-server" in held))
    adb("shell", "dumpsys", "deviceidle", "unforce", check=False)
    adb("shell", "dumpsys", "battery", "reset", check=False)
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP", check=False)
    adb("shell", "wm", "dismiss-keyguard", check=False)
    if soak.returncode != 0:
        raise RuntimeError("the second phone lost the server while this phone's screen was off")

    # 6. Allow other devices off: that page leaves the network server.
    app_menu()
    tap_menu("ps-lan", "Allow other devices")
    time.sleep(2)
    log("Allow other devices turned off; the app shows no address: " + str(server_state()[0] is None))
    # Back to Chrome and that same tab (a tab in the background checks less often).
    adb("shell", "monkey", "-p", CHROME, "-c", "android.intent.category.LAUNCHER", "1", check=False)
    time.sleep(1)
    cdp(okey, "front")
    t0 = time.time()
    gone = False
    while time.time() - t0 < 45:
        v = cdp(okey, "eval", "window.__netadmin.host.lan === true", quiet=True)
        if v and v.strip() == "false":
            gone = True
            break
        time.sleep(1)
    log(f"the page stopped using the network server after the switch was turned off: {gone} after {time.time() - t0:.1f} s")
    if not gone:
        raise RuntimeError("the page kept using the network server after Allow other devices was turned off")
    r = cdp(okey, "eval", "fetch('https://' + " + repr(host) + " + '/api/health').then(r => r.status).catch(e => 'no answer: ' + e.message)")
    log(f"the phone's https address after the switch was turned off: {r.strip() if r else r}")
    adb("shell", "am", "force-stop", PKG)
    log("RESULT: PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001
        log(f"RESULT: FAIL: {e}")
        u.shot("lan-failure.png")
        sys.exit(1)
