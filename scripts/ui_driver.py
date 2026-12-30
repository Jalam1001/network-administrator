#!/usr/bin/env python3
"""Drive the installed release APK with adb and uiautomator, the way a person
would: open Network Discovery, tick the authorization box, start a scan and
wait for it to finish, then open Network Topology and a device's details.
Saves screenshots for the product website.

Since v0.4.0 the screens are the shared web app in a WebView. Android's
accessibility tree exposes the page's text, so elements are found by their
visible text (and by HTML id where the WebView reports it as a view id).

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
    """Smallest node whose id is rid, or whose own text (or description) contains text."""
    best = None
    for n in root.iter("node"):
        if rid is not None and n.get("resource-id", "").split("/")[-1] == rid:
            return n
        if text is not None:
            own = n.get("text", "") + " " + n.get("content-desc", "")
            if text in own:
                return n
            if best is None and text in text_of(n) and len(list(n.iter("node"))) < 4:
                best = n
    return best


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
        if n is not None and n.get("bounds") == "[0,0][0,0]":
            n = None  # the WebView lists off-screen elements with empty bounds; they are below, keep scrolling down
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
    root = dump()
    n = find(root, rid, text)
    where = f"found at {n.get('bounds')} (screen height {H})" if n is not None else "not in the UI tree"
    nodes = [(x.get("text", "") or x.get("content-desc", ""))[:40] + " " + x.get("bounds", "") for x in root.iter("node")
             if x.get("text", "") or x.get("content-desc", "")][-60:]
    raise RuntimeError(f"could not scroll to id={rid!r} text={text!r}: {where}; nodes {nodes}")


def tap(rid=None, text=None):
    n = scroll_to(rid, text)
    x, y, _, _ = center(n)
    adb("shell", "input", "tap", str(x), str(y))
    log(f"tapped {rid or text}")
    time.sleep(0.8)


def tap_bar(text):
    """Tap a control in the fixed top bar (it never scrolls, so no scrolling first).
    After a theme switch the WebView can be slow to list the bar again: wait longer."""
    try:
        n = wait_for(text=text, timeout=30)
    except RuntimeError:
        if text != "Back to the dashboard":
            raise
        # The WebView sometimes leaves the top bar out of the accessibility tree;
        # the system Back key does the same (checked earlier in this run).
        log("top bar not listed; using the system Back key to go back to the dashboard")
        adb("shell", "input", "keyevent", "KEYCODE_BACK")
        time.sleep(1.2)
        return
    x, y, _, _ = center(n)
    adb("shell", "input", "tap", str(x), str(y))
    log(f"tapped {text} in the top bar")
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


def count_text(root, text):
    return sum(1 for n in root.iter("node") if n.get("text", "") == text)


def type_text(t):
    """adb input text: a space is %s, and the device's shell must not expand
    $, parentheses and the like, so the app gets exactly these characters."""
    t = "".join("\\" + c if c in "$()&;|<>'\"`\\*?~#!{}[]" else c for c in t)
    adb("shell", "input", "text", t.replace(" ", "%s"))
    time.sleep(0.6)


def field(placeholder, value, clear=0):
    tap(text=placeholder)
    for _ in range(clear):
        adb("shell", "input", "keyevent", "KEYCODE_DEL")
    type_text(value)


def remote_run():
    """Remote Administration (v0.8.0) in the release APK: add the runner's test
    SSH server (scripts/ssh-fixture.sh, reached from the emulator at 10.0.2.2),
    trust its key, log in with the password, and run a command in the terminal.
    Only when REMOTE_FIXTURE is set (CI); it never connects anywhere else."""
    target = os.environ.get("REMOTE_FIXTURE")
    if not target or "--carried-over" in sys.argv:
        log("Remote Administration run: skipped (no REMOTE_FIXTURE)")
        return
    host, port = target.split(":")
    tap(text="Remote Administration")
    wait_for(text="Add host", timeout=20)
    shot("11-remote-hosts.png")
    tap(text="Add host")
    wait_for(text="User name", timeout=10)
    # The WebView does not list placeholders: tap the first box (Name), then
    # move with Tab, as a keyboard user would: Name, the inventory drop-down,
    # Address, Port, User name. Taps lower down can land on the keyboard.
    def values():
        return [x.get("text", "") for x in dump().iter("node") if x.get("class", "").endswith("EditText")]
    boxes = [x for x in dump().iter("node") if x.get("class", "").endswith("EditText")]
    if not boxes:
        raise RuntimeError("no boxes in the host form")
    x, y, _, _ = center(boxes[0])
    adb("shell", "input", "tap", str(x), str(y))
    time.sleep(1)
    def key(k, n=1):
        for _ in range(n):
            adb("shell", "input", "keyevent", k)
            time.sleep(0.3)
    type_text("Fixture")
    log("after Name: " + " | ".join(values()))
    key("KEYCODE_TAB", 2)
    type_text(host)
    log("after Address: " + " | ".join(values()))
    key("KEYCODE_TAB")
    key("KEYCODE_MOVE_END")
    key("KEYCODE_DEL", 4)
    type_text(port)
    key("KEYCODE_TAB")
    type_text("netadmin-test")
    log("host form filled: " + " | ".join(x.get("text", "") for x in dump().iter("node") if x.get("class", "").endswith("EditText")))
    # No Back key here: with the keyboard already hidden it would leave the screen.
    tap(text="Save")
    wait_for(text="Connect", timeout=15)
    log("host saved")
    tap(text="Connect")
    wait_for(text="Trust and connect", timeout=30)
    log("first connection: " + text_of(find(dump(), text="SHA256:"))[:120])
    shot("12-remote-trust.png")
    tap(text="Trust and connect")
    wait_for(text="Password for", timeout=30)
    tap(text="Used for this visit only")  # the note under the box; then the box itself
    n = find(dump(), text="Password for")
    # The password box is the only empty text field in the dialog.
    root = dump()
    boxes = [x for x in root.iter("node") if x.get("class", "").endswith("EditText")]
    if boxes:
        x, y, _, _ = center(boxes[0])
        adb("shell", "input", "tap", str(x), str(y))
        time.sleep(0.6)
    type_text(os.environ.get("FIXTURE_PASSWORD", "fixture-Pass-2026"))
    adb("shell", "input", "keyevent", "KEYCODE_ENTER")  # sends the dialog's form
    wait_for(text="Disconnect", timeout=40)
    log("terminal connected")
    time.sleep(2)
    tap(text="Terminal for")  # the screen: a tap gives the terminal the keyboard
    type_text("echo emulator-$((40+2))")
    adb("shell", "input", "keyevent", "KEYCODE_ENTER")
    wait_for(text="emulator-42", timeout=30)
    log("terminal ran a command: emulator-42 shown")
    shot("13-remote-terminal.png")
    tap(text="System")
    wait_for(text="Operating system", timeout=40)
    log("System tab read from the host: " + text_of(find(dump(), text="Operating system"))[:120])
    shot("14-remote-system.png")
    tap(text="Disconnect") if find(dump(), text="Disconnect") is not None else None
    tap_bar("Back to the dashboard")
    wait_for(text="Ready")
    log("Remote Administration run: PASS")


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
    if "--keep-data" not in sys.argv:
        adb("shell", "pm", "clear", PKG)  # start without saved results
    for attempt in (1, 2):
        t = adb("shell", "am", "start", "-W", "-n", f"{PKG}/.MainActivity")
        log("launch: " + " ".join(l.strip() for l in t.splitlines() if "TotalTime" in l or "Status" in l))
        try:
            wait_for(text="Ready", timeout=40)
            break
        except RuntimeError as e:
            if attempt == 2:
                raise
            log(f"dashboard not ready after launch, launching again: {e}")
            adb("shell", "input", "keyevent", "KEYCODE_HOME")
            time.sleep(2)
    root = dump()
    log("dashboard shown: " + ("v0.8.0" if find(root, text="v0.8.0") is not None else "version text missing")
        + f", Works badges {count_text(root, 'Works')}, Planned badges on screen {sum(1 for n in root.iter('node') if n.get('text', '').startswith('Planned for v'))}")
    shot("01-dashboard.png")

    if "--carried-over" in sys.argv:
        tap(text="Network Discovery")
        n = wait_for(text="Saved results from", timeout=20)
        log("v0.7.0 saved result shown after the upgrade: " + text_of(n)[:200])
        tap_bar("Back to the dashboard")
        wait_for(text="Ready")
        tap(text="Network Topology")
        wait_for(text="not cables", timeout=20)
        wait_for(text="This device", timeout=20)
        log("Topology draws the result v0.7.0 saved")
        shot("upgrade-topology.png")
        tap_bar("Back to the dashboard")
        wait_for(text="Ready")
        tap(text="Device Inventory")
        wait_for(text="This device", timeout=20)
        log("Inventory built from the result v0.7.0 saved: " + text_of(find(dump(), text="shown of"))[:160])
        shot("upgrade-inventory.png")
        tap_bar("Back to the dashboard")
        wait_for(text="Ready")
        tap(text="Network Diagnostics")
        wait_for(text="Run a test", timeout=20)
        log("Diagnostics opens after the upgrade")
        tap_bar("Back to the dashboard")
        wait_for(text="Ready")
        tap(text="Remote Administration")
        wait_for(text="Add host", timeout=20)
        log("Remote Administration opens after the upgrade")
        log("RESULT: PASS")
        return

    tap(text="Service Monitoring")
    wait_for(text="Planned scope")
    log("placeholder module page shown")
    shot("04-placeholder.png")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    wait_for(text="Ready")
    log("system Back returned to the dashboard")
    scroll_top()  # the dashboard keeps the scroll position it had when the planned module was opened

    tap(text="Network Discovery")
    wait_for(text="Networks on this device")
    scroll_top()
    shot("02-discovery.png")
    log("network card: " + text_of(find(dump(), text="Default gateway"))[:300])

    tap(text="I administer this network")
    tap(text="Start Scan")
    t0 = time.time()
    log("scan started")
    end = t0 + 180
    msg = ""
    while time.time() < end:
        n = find(dump(), text="Scan complete")
        if n is not None:
            msg = text_of(n)
            break
        time.sleep(2)
    else:
        raise RuntimeError("scan did not finish within 180 s")
    log(f"scan finished after {time.time() - t0:.1f} s: {msg}")
    scroll_to(text="Devices (", tries=12)
    # Bring the first device card up under the list title.
    adb("shell", "input", "swipe", "540", str(int(H * 0.6)), "540", str(int(H * 0.35)), "400")
    time.sleep(1)
    root = dump()
    reach = count_text(root, "Reachable") + count_text(root, "Seen via mDNS only")
    log(f"device cards on screen: {reach}")
    if reach == 0:
        raise RuntimeError("no device card visible after the scan")
    shot("03-results.png")

    if SHOTS:
        adb("shell", "cmd", "uimode", "night", "yes", check=False)
        time.sleep(2)
        shot("05-results-dark.png")
        adb("shell", "cmd", "uimode", "night", "no", check=False)

    # Network Topology from the scan just saved: the map, then a device's details.
    scroll_top()
    tap_bar("Back to the dashboard")
    wait_for(text="Ready")
    tap(text="Network Topology")
    wait_for(text="not cables", timeout=20)
    wait_for(text="This device", timeout=20)
    log("Topology map shown")
    shot("06-topology.png")
    tap(text="This device")
    wait_for(text="Connections", timeout=10)
    log("device details shown")
    shot("07-topology-details.png")
    adb("shell", "input", "keyevent", "KEYCODE_ESCAPE")
    time.sleep(1)

    # Device Inventory: the scan just saved is in it; then a device's record.
    tap_bar("Back to the dashboard")
    wait_for(text="Ready")
    tap(text="Device Inventory")
    wait_for(text="shown of", timeout=20)
    wait_for(text="This device", timeout=20)
    log("Inventory shown: " + text_of(find(dump(), text="shown of"))[:160])
    shot("08-inventory.png")
    tap(text="This device")
    wait_for(text="History", timeout=10)
    log("device record shown")
    shot("09-inventory-details.png")

    # Network Diagnostics from that record: Ping to this device, then the result.
    tap(text="Diagnose")
    wait_for(text="Run Ping", timeout=20)
    log("Diagnostics opened from the record with Ping picked")
    run = find(dump(), text="Run Ping")
    if run is not None and run.get("enabled") == "false":
        log("permission box not ticked here yet: ticking it")
        tap(text="I administer this network")
    tap(text="Run Ping")
    time.sleep(3)
    log("after Run Ping: " + text_of(dump())[-300:])
    wait_for(text="Run again", timeout=60)
    n = find(dump(), text="lost")
    log("Ping result: " + (text_of(n)[:200] if n is not None else "(summary not found)"))
    scroll_top()
    shot("10-diagnostics.png")
    tap_bar("Back to the dashboard")
    wait_for(text="Ready")

    remote_run()

    pid = adb("shell", "pidof", PKG, check=False).strip()
    if not pid:
        raise RuntimeError("app process is not running at the end")
    mem = adb("shell", "dumpsys", "meminfo", PKG, check=False)
    m = re.search(r"TOTAL PSS:\s+(\d+)", mem) or re.search(r"TOTAL\s+(\d+)", mem)
    log(f"app still running (pid {pid}); memory TOTAL PSS {m.group(1) if m else 'unknown'} kB")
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
