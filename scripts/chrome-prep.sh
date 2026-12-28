#!/usr/bin/env sh
# Prepare Chrome on a test emulator (never a real phone): skip its first-run
# screens with command-line flags, which Chrome reads from /data/local/ on a
# debuggable image (as root) and from /data/local/tmp/ for the debug app.
# No terms are accepted. Restarting adbd as root drops adb reverse/forward,
# so set those up after this.
adb root >/dev/null 2>&1; sleep 2; adb wait-for-device
flags="_ --disable-fre --no-default-browser-check --no-first-run --disable-signin-promo --force-renderer-accessibility --disable-features=AutoDisableAccessibility,AccessibilityPerformanceFiltering"
for f in /data/local/chrome-command-line /data/local/tmp/chrome-command-line; do
  adb shell "echo '$flags' > $f; chmod 644 $f"
done
adb shell am set-debug-app --persistent com.android.chrome
adb shell am force-stop com.android.chrome
adb shell pm clear com.android.chrome >/dev/null
echo "Chrome $(adb shell dumpsys package com.android.chrome | grep -m1 versionName | tr -d ' \r'); flags: $(adb shell cat /data/local/tmp/chrome-command-line | tr -d '\r')"
