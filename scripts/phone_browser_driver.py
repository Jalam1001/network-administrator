#!/usr/bin/env python3
"""The web app in Chrome on the phone, scanning through the app's own server.

On a running emulator with the release APK installed and the server off:
open the web app in Chrome, tap the page's Start the server button (an
intent:// link to the app), and check that the server starts, the page finds
it by itself, scans, and goes back to view-only when the server stops. With
--not-installed: the app is removed first, and Start must fall back to the
APK download. Records Chrome's version and any permission
prompt Chrome shows. Reuses the element finding of ui_driver.py.

Usage: phone_browser_driver.py OUT_DIR [URL] [--not-installed]
"""
import os, re, subprocess, sys, time

sys.argv = [sys.argv[0], sys.argv[1], "--screenshots"] + sys.argv[2:]
import ui_driver as u  # noqa: E402  (reads OUT_DIR and --screenshots from sys.argv)

PKG = u.PKG
CHROME = "com.android.chrome"
URL = next((a for a in sys.argv[3:] if a.startswith("http")), "https://jalam1001.github.io/network-administrator/app/#/m/discovery")
NOT_INSTALLED = "--not-installed" in sys.argv
log = u.log


def chrome_version():
    out = u.adb("shell", "dumpsys", "package", CHROME, check=False)
    m = re.search(r"versionName=(\S+)", out)
    return m.group(1) if m else None


def permission_prompt(root):
    """Chrome's site permission prompt, if one is up (Local Network Access in newer Chrome)."""
    for n in root.iter("node"):
        if n.get("package") == CHROME and n.get("text", "") in ("Allow", "Allow this time", "Allow while visiting the site"):
            ctx = " ".join(x.get("text", "") for x in root.iter("node") if x.get("package") == CHROME and x.get("text"))
            if re.search(r"device|network|apps and services", ctx, re.I):
                return n, ctx
    return None, None


def main():
    u.H = u.screen_height()
    adb = u.adb
    adb("shell", "svc", "power", "stayon", "true", check=False)
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP", check=False)
    adb("shell", "wm", "dismiss-keyguard", check=False)
    v = chrome_version()
    if not v:
        log("Chrome is not installed on this emulator image")
        log("RESULT: NOT TESTED")
        return 2
    log(f"Chrome {v}")
    # Skip Chrome's first-run screens on this test emulator (no account, no terms accepted).
    log(subprocess.run(["sh", "scripts/chrome-prep.sh"], capture_output=True, text=True).stdout.strip())
    if URL.startswith("http://localhost:8080"):
        adb("reverse", "tcp:8080", "tcp:8080", check=False)  # restarting adbd as root drops it
    adb("shell", "pm", "grant", PKG, "android.permission.POST_NOTIFICATIONS", check=False)

    import urllib.request

    def server_up():
        try:
            with urllib.request.urlopen("http://127.0.0.1:47123/api/health", timeout=2) as r:
                return b"netadmin-agent" in r.read()
        except OSError:
            return False

    from urllib.parse import urlparse
    page_key = urlparse(URL).netloc
    cdp_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tests", "js", "cdp-page.mjs")
    cdp_note = []

    def cdp(*args):
        """The page through Chrome's DevTools socket, for when Chrome hides it from the accessibility tree."""
        adb("forward", "tcp:9333", "localabstract:chrome_devtools_remote", check=False)
        r = subprocess.run(["node", cdp_script, "9333", page_key, *args], capture_output=True, text=True, timeout=30)
        if r.returncode != 0:
            return None
        if not cdp_note:
            cdp_note.append(1)
            log("Chrome left the page out of the accessibility tree; reading it through Chrome's DevTools socket from here on")
        return r.stdout

    def page_has(text, absent=None):
        root = u.dump()
        if u.find(root, text=text) is not None:
            return absent is None or u.find(root, text=absent) is None
        t = cdp("text")
        return t is not None and text in t and (absent is None or absent not in t)

    def decline_promos(root):
        promo = next((x for x in root.iter("node") if x.get("package") == CHROME and x.get("text", "") in ("No thanks", "No, thanks", "Not now")), None)
        if promo is None:
            return False
        x, y, _, _ = u.center(promo)
        adb("shell", "input", "tap", str(x), str(y))
        log(f"declined a Chrome promotion screen ({promo.get('text')})")
        time.sleep(1)
        return True

    def tap_start_on_page():
        end = time.time() + 40
        while time.time() < end:
            root = u.dump()
            if decline_promos(root):
                continue
            if u.find(root, text="Welcome to Chrome") is not None:
                return "first-run"
            if u.dismiss_system_dialog(root):
                continue
            n = u.find(root, text="Start the server")
            if n is not None and n.get("bounds") != "[0,0][0,0]":
                try:
                    u.tap(text="Start the server")
                    return "tapped"
                except RuntimeError as e:
                    log(f"Start the server moved before the tap (a Chrome screen came up?); looking again: {str(e)[:120]}")
                    continue
            if time.time() > end - 20 and cdp("text") and "Start the server" in (cdp("text") or ""):
                log((cdp("click", "Start the server") or "").strip() + " (through DevTools, as a tap)")
                return "tapped"
            time.sleep(1)
        return "not found"

    adb("forward", "tcp:47123", "tcp:47123", check=False)

    if NOT_INSTALLED:
        adb("uninstall", PKG, check=False)
        adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", URL, CHROME)
        log(f"app uninstalled; opened {URL} in Chrome")
        st = tap_start_on_page()
        log(f"Start the server: {st}")
        if st != "tapped":
            raise RuntimeError(f"could not tap Start the server ({st})")
        end = time.time() + 30
        seen = None
        while time.time() < end and not seen:
            root = u.dump()
            for x in root.iter("node"):
                t = x.get("text", "") + " " + x.get("content-desc", "")
                if x.get("package") == CHROME and re.search(r"network-administrator-v[\d.]+-test\.apk|raw\.githubusercontent|apk-drop", t):
                    seen = t.strip()
                    break
            time.sleep(1)
        log(f"with the app not installed, Start went to the APK download: {bool(seen)} ({(seen or 'nothing seen')[:160]})")
        u.shot("08-phone-browser-not-installed.png")
        if not seen:
            raise RuntimeError("Start did not fall back to the APK download")
        log("RESULT: PASS")
        return 0

    adb("shell", "am", "force-stop", PKG)  # server off: the page's own Start button must start it
    adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", URL, CHROME)
    log(f"opened {URL} in Chrome with the server off")
    st = tap_start_on_page()
    if st == "first-run":
        u.shot("phone-browser-chrome-first-run.png")
        log("Chrome's first-run screen is showing (it asks to accept Google's terms). This test does not accept terms, so the page could not be opened in Chrome here.")
        log("RESULT: NOT TESTED")
        return 2
    if st != "tapped":
        raise RuntimeError("the page shows no Start the server button; " + u.describe(u.dump()))
    t0 = time.time()
    up = False
    while time.time() - t0 < 20 and not up:
        root = u.dump()
        # Chrome may ask before it opens another app from a page.
        for x in root.iter("node"):
            if x.get("package") == CHROME and x.get("text", "") in ("Open", "Continue") and \
                    re.search(r"Network Administrator|open .* app|leave", " ".join(y.get("text", "") for y in root.iter("node")), re.I):
                cx, cy, _, _ = u.center(x)
                adb("shell", "input", "tap", str(cx), str(cy))
                log(f"Chrome asked before opening the app; tapped {x.get('text')}")
                break
        up = server_up()
        time.sleep(0.5)
    log(f"tapped Start the server on the page: server running {up} after {time.time() - t0:.1f} s")
    notes = adb("shell", "dumpsys", "notification", "--noredact", check=False)
    log("server notification shown: " + str("Network Administrator Server" in notes))
    if not up:
        raise RuntimeError("the page's Start button did not start the server")
    time.sleep(1)
    front = {n.get("package") for n in u.dump().iter("node")}
    if CHROME not in front:
        # The app stayed in front: go back to the page (opening the address
        # again would start a fresh tab, which Chrome 124 leaves unreadable here).
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        log(f"app in front after Start ({sorted(front)}); pressed Back to return to the page")

    t1 = time.time()
    prompt_seen = None
    connected = False
    while time.time() - t1 < 60:
        root = u.dump()
        n, ctx = permission_prompt(root)
        if n is not None:
            prompt_seen = ctx
            log(f"Chrome permission prompt: {ctx[:200]}")
            x, y, _, _ = u.center(n)
            adb("shell", "input", "tap", str(x), str(y))
            log("tapped Allow on this test emulator")
            time.sleep(1)
            continue
        if u.find(root, text="Connect to the server") is not None and u.find(root, text="asks your permission") is not None:
            log("page asks for a tap before Chrome's permission prompt; tapping Connect to the server")
            u.tap(text="Connect to the server")
            continue
        promo = next((x for x in root.iter("node") if x.get("package") == CHROME and x.get("text", "") in ("No thanks", "No, thanks", "Not now")), None)
        if promo is not None:
            # Chrome's own promotion screens (such as "Chrome notifications make things easier"): decline.
            x, y, _, _ = u.center(promo)
            adb("shell", "input", "tap", str(x), str(y))
            log(f"declined a Chrome promotion screen ({promo.get('text')})")
            time.sleep(1)
            continue
        if u.find(root, text="Welcome to Chrome") is not None:
            u.shot("phone-browser-chrome-first-run.png")
            log("Chrome's first-run screen is showing (it asks to accept Google's terms). This test does not accept terms, so the page could not be opened in Chrome here.")
            log("RESULT: NOT TESTED")
            return 2
        if u.find(root, text="wlan0") is not None and u.find(root, text="Looking for the server") is None:
            connected = True
            break
        if time.time() - t1 > 8 and page_has("wlan0", absent="Looking for the server"):
            connected = True
            break
        u.dismiss_system_dialog(root)
        time.sleep(1)
    log(f"page connected to the app's server by itself: {connected} after {time.time() - t1:.1f} s; permission prompt: {prompt_seen or 'none shown'}")
    u.shot("06-phone-browser-connected.png")
    if not connected:
        raise RuntimeError("the page in Chrome did not connect to the server; " + u.describe(u.dump()))

    def tap_retry(text):
        # Chrome redraws the page as the server's networks arrive; one more pass from the top if an element moved.
        if cdp_note:
            log(cdp("click", text).strip() + " (through DevTools)")
            time.sleep(0.8)
            return
        try:
            u.tap(text=text)
        except RuntimeError:
            if cdp("text") is not None:
                log(cdp("click", text).strip() + " (through DevTools)")
                time.sleep(0.8)
                return
            raise

    tap_retry("I administer this network")
    tap_retry("Start Scan")
    t2 = time.time()
    msg = ""
    while time.time() - t2 < 180:
        n = u.find(u.dump(), text="Scan complete")
        if n is not None:
            msg = u.text_of(n)
            break
        if cdp_note:
            t = cdp("text") or ""
            m = re.search(r"Scan complete[^\n]*", t)
            if m:
                msg = m.group(0)
                break
        time.sleep(2)
    else:
        raise RuntimeError("scan in Chrome did not finish within 180 s")
    log(f"scan in Chrome finished after {time.time() - t2:.1f} s: {msg}")
    if not cdp_note:
        u.scroll_to(text="Devices (", tries=12)
        adb("shell", "input", "swipe", "540", str(int(u.H * 0.6)), "540", str(int(u.H * 0.35)), "400")
        time.sleep(1)
    u.shot("07-phone-browser-results.png")

    adb("shell", "am", "force-stop", PKG)
    log("server stopped (app force-stopped)")
    t3 = time.time()
    back = False
    while time.time() - t3 < 20:
        if page_has("The local server stopped"):
            back = True
            break
        time.sleep(1)
    log(f"page went back to view-only: {back} after {time.time() - t3:.1f} s")
    if not back:
        raise RuntimeError("page did not notice that the server stopped")
    log("RESULT: PASS")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001
        log(f"RESULT: FAIL: {e}")
        u.shot("phone-browser-failure.png")
        sys.exit(1)
