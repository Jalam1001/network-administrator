#!/usr/bin/env sh
# Everything CI runs on one emulator, in order:
#   0. Chrome prepared for tests, and this build's web app served from the
#      runner on the emulator's localhost:8080 (adb reverse)
#   1. instrumented tests (host, web app in the WebView, the phone server,
#      and the page's Start button in a Chrome Custom Tab)
#   2. the release APK: upgrade from v0.3.0, real UI run, screenshots
#   3. the web app in Chrome, started and scanning through the app's server,
#      and the fallback to the APK download when the app is not installed
# Usage: emulator-all.sh APK OUT_DIR
set -u
apk=$1; out=$2
cd "$(dirname "$0")/.."
mkdir -p "$out"
sh scripts/chrome-prep.sh
node tests/ui/serve.mjs dist 8080 > "$out/static-serve.log" 2>&1 &
srv=$!
adb reverse tcp:8080 tcp:8080
sh scripts/run-emulator-tests.sh; a=$?
sh scripts/release-apk-checks.sh "$apk" "$out" --screenshots; b=$?
sh scripts/phone-browser-check.sh "$apk" "$out/phone-browser" "http://localhost:8080/#/m/discovery"; c=$?
kill $srv 2>/dev/null
echo "instrumented=$a release-apk=$b phone-browser=$c"
[ $a -eq 0 ] && [ $b -eq 0 ] && [ $c -eq 0 ]
