#!/usr/bin/env python3
# v0.3.0 UI driver, kept to create a real v0.3.0 saved result before the upgrade test.
"""Drive the installed release APK with adb and uiautomator, the way a person
would: open Network Discovery, tick the authorization box, start a scan and
wait for it to finish. Saves screenshots for the product website.

The app exposes its Compose test tags as view ids (testTagsAsResourceId), so
elements are found by the same tags the instrumented tests use.

Usage: ui_driver.py OUT_DIR [--screenshots]
Exit status 0 only if every step worked. Each step is logged to stdout.
"""
import os, re, subprocess, sys, time
import xml.etree.ElementTree as ET

PKG = "io.github.jalam1001.netadmin"
OUT = sys.argv[1]
SHOTS = "--screenshots" in sys.argv
os.makedirs(OUT, exist_ok=True)


def adb(*args, check=True, binary=False):
    r = subprocess.run(["adb", *args], capture_output=True, timeout=120)
    if check and r.returncode != 0:
        raise RuntimeError(f"adb {' '.join(args)} failed: {r.stderr.decode(errors='replace')}")
    return r.stdout if binary else r.stdout.decode(errors="replace")


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def dump():
    """Current UI tree, retrying while the screen is busy redrawing."""
    for _ in range(10):
        out = adb("shell", "uiautomator", "dump", "/sdcard/ui.xml", check=False)
        if "dumped to" in out:
            xml = adb("exec-out", "cat", "/sdcard/ui.xml")
            try:
                return ET.fromstring(xml[xml.index("<"):])
            except (ValueError, ET.ParseError):
                pass
        time.sleep(1)
    raise RuntimeError("uiautomator dump kept failing")


def text_of(node):
    return " ".join(t for t in (n.get("text", "") for n in node.iter()) if t)


def find(root, rid=None, text=None):
    for n in root.iter("node"):
        if rid is not None and n.get("resource-id", "") != rid:
            continue
        if text is not None and text not in text_of(n):
            continue
        return n
    return None


def center(node):
    x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds")))
    return (x1 + x2) // 2, (y1 + y2) // 2, y1, y2


def screen_height():
    m = re.search(r"(\d+)x(\d+)", adb("shell", "wm", "size"))
    return int(m.group(2))


H = None


def describe(root):
    pkgs = sorted({n.get("package", "") for n in root.iter("node")})
    texts = [t for t in (n.get("text", "") for n in root.iter("node")) if t][:25]
    return f"packages on screen {pkgs}; texts {texts}"


def dismiss_system_dialog(root):
    """Emulators on CI runners sometimes show "System UI isn't responding" and
    similar dialogs from other apps. Tap Wait so the app underneath is reachable."""
    for n in root.iter("node"):
        if n.get("resource-id", "") in ("android:id/aerr_wait", "android:id/aerr_close") or \
                (n.get("package") == "android" and n.get("text") in ("Wait", "OK")):
            x, y, _, _ = center(n)
            log("dismissing a system dialog: " + describe(root))
            adb("shell", "input", "tap", str(x), str(y))
            time.sleep(1)
            return True
    return False


def wait_for(rid=None, text=None, timeout=20):
    end = time.time() + timeout
    root = None
    while time.time() < end:
        root = dump()
        n = find(root, rid, text)
        if n is not None:
            return n
        dismiss_system_dialog(root)
        time.sleep(1)
    raise RuntimeError(f"timed out waiting for id={rid!r} text={text!r}; " + (describe(root) if root is not None else ""))


def scroll_to(rid=None, text=None, tries=8):
    """Swipe up until the element is fully on screen, then return it."""
    for _ in range(tries):
        n = find(dump(), rid, text)
        if n is not None:
            _, _, y1, y2 = center(n)
            if y1 > H * 0.12 and y2 < H * 0.9:
                return n
            if y2 <= H * 0.12:
                adb("shell", "input", "swipe", "540", str(int(H * 0.35)), "540", str(int(H * 0.7)), "300")
                time.sleep(0.8)
                continue
        adb("shell", "input", "swipe", "540", str(int(H * 0.7)), "540", str(int(H * 0.4)), "300")
        time.sleep(0.8)
    raise RuntimeError(f"could not scroll to id={rid!r} text={text!r}")


def tap(rid=None, text=None):
    n = scroll_to(rid, text)
    x, y, _, _ = center(n)
    adb("shell", "input", "tap", str(x), str(y))
    log(f"tapped {rid or text}")
    time.sleep(0.8)


def shot(name):
    if not SHOTS:
        return
    png = adb("exec-out", "screencap", "-p", binary=True)
    path = os.path.join(OUT, name)
    with open(path, "wb") as f:
        f.write(png)
    log(f"screenshot {name} ({len(png)} bytes)")


def scroll_top():
    for _ in range(4):
        adb("shell", "input", "swipe", "540", str(int(H * 0.3)), "540", str(int(H * 0.85)), "200")
    time.sleep(0.8)


def main():
    global H
    H = screen_height()
    # Keep the screen on and unlocked: the emulator may have dimmed and locked it
    # while the instrumented tests ran.
    adb("shell", "svc", "power", "stayon", "true", check=False)
    adb("shell", "settings", "put", "system", "screen_off_timeout", "1800000", check=False)
    adb("shell", "input", "keyevent", "KEYCODE_WAKEUP", check=False)
    adb("shell", "wm", "dismiss-keyguard", check=False)
    time.sleep(1)
    adb("shell", "am", "force-stop", PKG)
    adb("shell", "pm", "clear", PKG)  # start without saved results
    for attempt in (1, 2):
        t = adb("shell", "am", "start", "-W", "-n", f"{PKG}/.MainActivity")
        log("launch: " + " ".join(l.strip() for l in t.splitlines() if "TotalTime" in l or "Status" in l))
        try:
            wait_for(rid="status-card", timeout=30)
            break
        except RuntimeError as e:
            if attempt == 2:
                raise
            log(f"dashboard not found after launch, launching again: {e}")
            adb("shell", "input", "keyevent", "KEYCODE_HOME")
            time.sleep(2)
    ver = find(dump(), rid="app-version")
    log("dashboard shown, header version: " + (text_of(ver) if ver is not None else "missing"))
    shot("01-dashboard.png")

    tap(rid="module-topology")
    wait_for(text="Not implemented.")
    log("placeholder module page shown")
    shot("04-placeholder.png")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(rid="status-card")
    log("system Back returned to the dashboard")

    tap(rid="module-discovery")
    wait_for(text="Default gateway")
    scroll_top()
    shot("02-discovery.png")
    log("network card: " + text_of(find(dump(), text="Default gateway"))[:300])

    tap(rid="auth-checkbox")
    tap(rid="start-scan")
    t0 = time.time()
    wait_for(rid="stop-scan", timeout=10)
    log("scan started")
    end = t0 + 180
    while time.time() < end:
        n = find(dump(), rid="scan-message")
        if n is not None and ("complete" in text_of(n) or "failed" in text_of(n)):
            break
        time.sleep(2)
    else:
        raise RuntimeError("scan did not finish within 180 s")
    msg = text_of(find(dump(), rid="scan-message"))
    log(f"scan finished after {time.time() - t0:.1f} s: {msg}")
    if "complete" not in msg:
        raise RuntimeError("scan did not complete: " + msg)
    # Bring the device list into view: the "Devices" heading near the top of the screen.
    scroll_top()
    head = scroll_to(rid="clear-saved", tries=12)
    _, _, y1, _ = center(head)
    if y1 > H * 0.25:
        adb("shell", "input", "swipe", "540", str(y1), "540", str(int(H * 0.18)), "600")
        time.sleep(1.2)
    root = dump()
    devices = [n.get("resource-id")[7:] for n in root.iter("node") if n.get("resource-id", "").startswith("device-")]
    log("device cards on screen: " + ", ".join(devices))
    if not devices:
        raise RuntimeError("no device card visible after the scan")
    shot("03-results.png")

    if SHOTS:
        adb("shell", "cmd", "uimode", "night", "yes", check=False)
        time.sleep(2)
        shot("05-results-dark.png")
        adb("shell", "cmd", "uimode", "night", "no", check=False)

    pid = adb("shell", "pidof", PKG, check=False).strip()
    if not pid:
        raise RuntimeError("app process is not running at the end")
    log(f"app still running (pid {pid})")
    log("RESULT: PASS")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001
        log(f"RESULT: FAIL: {e}")
        try:
            png = adb("exec-out", "screencap", "-p", binary=True)
            open(os.path.join(OUT, "failure.png"), "wb").write(png)
        except Exception:  # noqa: BLE001
            pass
        sys.exit(1)
