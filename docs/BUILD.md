# Building and testing (v0.3.0)

## Requirements

JDK 17. The Android SDK with platform 35 and build tools (Android Studio installs them, or the command-line tools with `sdkmanager "platforms;android-35" "build-tools;35.0.0"`). Gradle itself comes from the wrapper in android/. For the emulator tests: an emulator or a phone with USB debugging, adb on the PATH, and Python 3 for the UI driver.

Tell Gradle where the SDK is, either with ANDROID_HOME or with a file android/local.properties containing `sdk.dir=/path/to/Android/sdk`.

## Unit tests and APK

From the repository root:

```
cd android
./gradlew testReleaseUnitTest
./gradlew assembleRelease
```

The signed release APK is android/app/build/outputs/apk/release/app-release.apk. Unit test reports are in android/app/build/reports/tests/testReleaseUnitTest/.

A debug build, for development:

```
./gradlew assembleDebug
```

## Install

```
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

It installs over earlier releases because the application id and the signing key are the same.

## Instrumented tests on an emulator or device

Start an emulator (Android 13 or later) or attach a phone, check that `adb devices` lists exactly one, then from the repository root:

```
sh scripts/run-emulator-tests.sh
```

This runs connectedDebugAndroidTest: the discovery engine on the device's own network, the SQLite store, dashboard navigation through all nine modules and the discovery screen (range checks, authorization, a full scan, navigating away and back during the scan, Stop, Refresh and saved results). The log is saved to build/emulator/instrumented-log.txt. On a phone, the scan test scans the phone's own subnet; run it only on a network you administer.

## Release APK checks on an emulator

```
sh scripts/release-apk-checks.sh android/app/build/outputs/apk/release/app-release.apk build/emulator --screenshots
```

This downloads the published v0.2.0 APK, installs it, upgrades it to the given APK, starts the app and uses the real UI through adb and uiautomator: dashboard, a placeholder module, system Back, Network Discovery, the authorization box and a full scan. It checks the crash log and saves screenshots in build/emulator/. It clears the app's data first, so use an emulator, not your own phone.

## Other checks

```
sh scripts/check-version.sh
```

The JVM part of the engine can also be checked without the Android SDK: the discovery package has no Android imports. CI is the reference build.

## Releasing

1. Change VERSION, and the version shown in README.md and site/index.html, then commit to main. CI must pass on main; it also deploys the website.
2. Create the tag vX.Y.Z on that commit, either with `git tag vX.Y.Z` and `git push origin vX.Y.Z`, or from GitHub's Draft a new release page. The tag must match VERSION.
3. The tag build runs every test again and attaches network-administrator-vX.Y.Z.apk, its .sha256 file and the test reports to the release.
