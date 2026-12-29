// Single source for the web layer's version. scripts/check-version.sh keeps
// this in step with VERSION, core/Cargo.toml and the Android build.
export const APP_NAME = "Network Administrator";
export const APP_VERSION = "0.5.0";
// Replaced by scripts/build-web.sh with the build's id (the commit), so every
// build is told apart from the copy a browser kept; "dev" only in web/.
export const APP_BUILD = "a2a79b9";
// The Android app with its Network Administrator Server: the APK that CI
// built and tested from main (apk-drop branch), so a phone browser can get it.
export const APK_URL = `https://github.com/Jalam1001/network-administrator/raw/apk-drop/network-administrator-v${APP_VERSION}-test.apk`;
export const APK_PACKAGE = "io.github.jalam1001.netadmin";
// The Android app's server for other devices on the network (https, off until the user allows it).
export const LAN_PORT = 47124;
