#!/usr/bin/env sh
# Runs the instrumented discovery test on a running emulator or device and
# saves what the test logged (tag NetAdminTest) to build/emulator-test-log.txt.
# Used by CI; also works locally with a device attached (adb devices).
set -u
cd "$(dirname "$0")/.."
mkdir -p build
adb logcat -c || true
(cd android && ./gradlew --no-daemon connectedDebugAndroidTest)
status=$?
{
  echo "Device: $(adb shell getprop ro.product.model | tr -d '\r') Android $(adb shell getprop ro.build.version.release | tr -d '\r') (API $(adb shell getprop ro.build.version.sdk | tr -d '\r'))"
  echo "Gradle connectedDebugAndroidTest exit status: $status"
  echo
  adb logcat -d -s NetAdminTest:I TestRunner:I
} > build/emulator-test-log.txt 2>&1
cat build/emulator-test-log.txt
exit $status
