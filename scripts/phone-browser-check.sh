#!/usr/bin/env sh
# On a running emulator: install the release APK, start its Network
# Administrator Server, check it against the same local-server contract as
# the Node agent (tests/js/agent-contract.mjs, through adb forward), then use
# the published web app in Chrome on the emulator through that server.
# Then removes the app and checks that the page's Start the server button
# falls back to the APK download, and finally plays another device on the
# network against the app's https server (phone_lan_driver.py).
# Usage: phone-browser-check.sh APK OUT_DIR [URL]
set -u
apk=$1; out=$2; url=${3:-https://jalam1001.github.io/network-administrator/app/#/m/discovery}
cd "$(dirname "$0")/.."
mkdir -p "$out"
log="$out/phone-browser-check.txt"
status=0
{
  echo "Device: $(adb shell getprop ro.product.model | tr -d '\r') Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
  echo "APK: $(basename "$apk") $(wc -c < "$apk") bytes"
  adb install -r "$apk" || status=1
  echo
  echo "== Web app in Chrome through the app's server =="
  python3 scripts/phone_browser_driver.py "$out" "$url"; r=$?
  [ $r -eq 2 ] && echo "PHONE BROWSER: NOT TESTED (Chrome missing or stopped at its first-run screen; see above)"
  [ $r -eq 1 ] && status=1
  echo
  echo "== Server contract, the same checks as the Node agent =="
  adb shell pm grant io.github.jalam1001.netadmin android.permission.POST_NOTIFICATIONS 2>/dev/null
  adb shell am start -W -n io.github.jalam1001.netadmin/.ServerActivity >/dev/null
  adb forward tcp:47123 tcp:47123
  sleep 3
  node tests/js/agent-contract.mjs http://127.0.0.1:47123 android || status=1
  echo
  echo "== Start the server with the app not installed: the page falls back to the APK download =="
  python3 scripts/phone_browser_driver.py "$out" "$url" --not-installed; r=$?
  [ $r -eq 2 ] && echo "NOT INSTALLED FALLBACK: NOT TESTED"
  [ $r -eq 1 ] && status=1
  adb install -r "$apk" >/dev/null || status=1
  echo
  echo "== Another device on the network: Allow other devices, Chrome's certificate warning, pairing, a scan over https =="
  python3 scripts/phone_lan_driver.py "$out" "$url" || status=1
  echo
  if adb logcat -d -b crash | grep -q io.github.jalam1001.netadmin; then echo "CRASH FOUND:"; adb logcat -d -b crash | tail -n 60; status=1; else echo "no crash for io.github.jalam1001.netadmin in the crash log"; fi
  echo
  echo "phone browser check exit status: $status"
} > "$log" 2>&1
cat "$log"
exit $status
