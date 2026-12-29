#!/usr/bin/env sh
# Checks the signed release APK on a running emulator or device:
#   1. Upgrade: install the published v0.4.0 APK, run a real scan in it so it
#      saves a result, then install this APK over it with "adb install -r"
#      (same application id and signing key). The version must change, the
#      v0.4.0 result must still be shown, and Topology must draw it.
#   2. Launch and use it through the real UI (scripts/ui_driver.py): dashboard,
#      a placeholder module, Network Discovery, a full scan, Network Topology
#      and a device's details; memory and
#      startup time are logged.
#   3. No crash in the log.
# Usage: release-apk-checks.sh APK OUT_DIR [--screenshots]
set -u
apk=$1; out=$2; shots=${3:-}
cd "$(dirname "$0")/.."
mkdir -p "$out" build
pkg=io.github.jalam1001.netadmin
log="$out/release-apk-checks.txt"
status=0
{
  echo "Device: $(adb shell getprop ro.product.model | tr -d '\r') Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
  echo "WebView: $(adb shell dumpsys webviewupdate | grep -m1 'Current WebView package' | tr -s ' ')"
  echo "APK: $(basename "$apk") $(wc -c < "$apk") bytes"
  echo
  echo "== Upgrade from v0.4.0, with a result saved by v0.4.0 =="
  adb uninstall $pkg >/dev/null 2>&1 || true
  old=build/network-administrator-v0.4.0.apk
  if curl -fsSL -o "$old" https://github.com/Jalam1001/network-administrator/releases/download/v0.4.0/network-administrator-v0.4.0.apk; then
    adb install "$old" || status=1
    echo "installed before: $(adb shell dumpsys package $pkg | grep -E 'versionName|versionCode' | tr -s ' ' | tr '\n' ' ')"
    echo "-- v0.4.0 scan (its own UI driver) --"
    # The published v0.4.0 app's own scan, which only prepares the upgrade test;
    # tried twice because an emulator can stall it once.
    python3 scripts/ui_driver_v040.py "$out/v040" || { echo "v0.4.0 scan failed once, trying again"; python3 scripts/ui_driver_v040.py "$out/v040"; } || { echo "v0.4.0 scan failed"; status=1; }
    adb install -r "$apk" || { echo "UPGRADE FAILED"; status=1; }
    after=$(adb shell dumpsys package $pkg | grep -E 'versionName|versionCode' | tr -s ' ' | tr '\n' ' ')
    echo "installed after:  $after"
    echo "$after" | grep -q "versionName=$(tr -d ' \n' < VERSION)" && echo "UPGRADE: PASS" || { echo "UPGRADE: FAIL"; status=1; }
    echo "-- v0.4.0 result after the upgrade, and Topology drawing it --"
    if python3 scripts/ui_driver.py "$out/upgrade" --keep-data --carried-over; then echo "SAVED RESULT CARRIED OVER: PASS"; else echo "SAVED RESULT CARRIED OVER: FAIL"; status=1; fi
  else
    echo "could not download the v0.4.0 APK; installing fresh"; status=1
    adb install -r "$apk" || status=1
  fi
  echo
  echo "== Requested permissions =="
  adb shell dumpsys package $pkg | sed -n '/requested permissions:/,/install permissions:/p' | sed '$d'
  echo
  echo "== UI run =="
  adb logcat -c || true
  python3 scripts/ui_driver.py "$out" $shots || status=1
  echo
  echo "== Crash check =="
  if adb logcat -d -b crash | grep -q "$pkg"; then
    echo "CRASH FOUND:"; adb logcat -d -b crash | tail -n 60; status=1
  else
    echo "no crash for $pkg in the crash log"
  fi
  echo
  echo "release APK checks exit status: $status"
} > "$log" 2>&1
cat "$log"
exit $status
