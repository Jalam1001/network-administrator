#!/usr/bin/env sh
# Runs the instrumented tests (the host on the device network stack, and the
# shared web app with its WASM core in the WebView, including a scan)
# on a running emulator or device, and saves what they logged to build/emulator/instrumented-log.txt.
# Used by CI; also works locally with one device attached (adb devices).
set -u
cd "$(dirname "$0")/.."
mkdir -p build/emulator
adb logcat -c || true
rm_arg=""
[ -n "${REMOTE_FIXTURE:-}" ] && rm_arg="-Pandroid.testInstrumentationRunnerArguments.remote=$REMOTE_FIXTURE"
(cd android && ./gradlew --no-daemon connectedDebugAndroidTest $rm_arg)
status=$?
# Pictures RemoteSshTest took of the terminal and the System tab (v0.8.0),
# and MonitorDeviceTest of Service Monitoring (v0.9.0).
for f in 13-remote-terminal.png 14-remote-system.png 15-services-running.png 16-services-detail.png; do adb pull "/data/local/tmp/$f" "build/emulator/$f" >/dev/null 2>&1 || true; done
ls -l build/emulator/13-remote-terminal.png build/emulator/14-remote-system.png build/emulator/15-services-running.png build/emulator/16-services-detail.png 2>&1
{
  echo "Device: $(adb shell getprop ro.product.model | tr -d '\r') Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
  echo "Gradle connectedDebugAndroidTest exit status: $status"
  echo
  python3 - <<'PY'
import glob, xml.etree.ElementTree as ET
total = fails = 0
for f in sorted(glob.glob("android/app/build/outputs/androidTest-results/connected/**/*.xml", recursive=True)):
    for c in ET.parse(f).getroot().iter("testcase"):
        bad = c.find("failure") is not None or c.find("error") is not None
        total += 1; fails += bad
        print(("FAIL" if bad else "PASS") + "  " + c.get("classname").split(".")[-1] + "." + c.get("name"))
print(f"\n{total - fails}/{total} instrumented tests passed")
PY
  echo
  adb logcat -d -s NetAdminTest:I TestRunner:I NetAdmin:I chromium:I AndroidRuntime:E
} > build/emulator/instrumented-log.txt 2>&1
cat build/emulator/instrumented-log.txt
exit $status
