# Verification report, v0.8.0 (Phase 5 of MASTER_PRD.md, Remote Administration)

Build: main 77e6e88, 31 December 2026, CI run 52902168301: every check below passed on that build, which made the third test APK on the apk-drop branch (network-administrator-v0.8.0-test.apk, 1,048,688 bytes, SHA-256 aebf8cb746e845ecb857adb5e5da56165d3c051d38318a92039a709aefe142c3). The first test APK was main 957f871 (run 52839866316), the second main 0bf5238 (run 52878683260); Javed's finds on them are listed below. Earlier runs on branch v0.8-remote found the defects listed under Fixed along the way. Every check below passed unless marked otherwise. Emulator results are from Android emulators, not physical devices. No test connected to any real computer: every SSH check ran against a throwaway OpenSSH server that the CI runner starts for the run (scripts/ssh-fixture.sh: port 2222, test user netadmin-test, its own host keys), reached by the emulators at 10.0.2.2.

Approvals: Javed's "Go ahead" for the v0.8.0 plan (30 December 14:09 UTC); menu map approved 14:57 UTC ("Draw them"); 24 mock-ups approved 16:02 UTC ("Build it").

## Environment

CI runner: GitHub-hosted ubuntu-24.04 with its OpenSSH client and server. Rust (core/rust-toolchain.toml), wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright. JDK 17, Android SDK 35. JSch 2.28.10 (com.github.mwiede) and Bouncy Castle bcprov-jdk18on 1.87.
Emulators: Android 13 (API 33) and Android 15 (API 35), x86_64, Pixel 6 profile.

## Remote Administration (new in v0.8.0)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Core unit tests (all modules) | all pass | 82 of 82 (13 new: host checks, local IPv4 only, names refused; risky commands; system information parsing; ls -l parsing and paths; file names; exports without secrets and import; terminal: text, wrapping, cursor moves, colours, scroll regions, alternate screen, UTF-8, keys in normal and application cursor mode, resize) | PASS |
| Agent SSH against the test server (tests/js/remote-agent.test.mjs) | all pass | 7 of 7: only local addresses; a new key is refused until trusted, then trusted; password login, exit code, wrong password, no password; this computer's own keys; a changed host key stops the connection before any login; files (list, upload, download, rename, new folder, delete); terminal (a wrong password answered as such, the size and terminal type reach the host, exit closes it) | PASS |
| Android SSH against the test server (SshRemoteTest, JVM) | all pass | 9 of 9: checks; first connection needs trust; password login and Remember (encrypted vault); system information; a changed key stops before login; files; terminal; an Ed25519 key made on the phone logs in; an imported key with a passphrase logs in | PASS |
| Browser, through the agent: hosts, trust dialog with the fingerprint, wrong password asked again, terminal runs what is typed, extra keys, Files (home folder, folders, upload, Delete asks first, deleted), System, Commands (read-only runs at once, a deleting command asks first, Cancel runs nothing), History, changed key: red warning with Do not connect first, login with the computer's own keys, the same host saved with a second login, hosts export without the password, no password in the browser's storage | as described | as described (part of 190 of 190 browser checks) | PASS |
| Browser: a public address (8.8.8.8) | refused under the field, nothing sent | as expected | PASS |
| Browser without a server | says SSH needs the app or a server, offers pairing and the agent | as expected | PASS |
| Android app through its own screen on both emulators (RemoteSshTest, the page driven in the app's WebView with the Android host's JSch and vault): 8.8.8.8 refused under the field; host saved; Connect shows the trust dialog with the ED25519 SHA-256 fingerprint; a wrong password is asked again; the right one connects; `echo emulator-$((40+2))` typed in the terminal comes back as emulator-42; System shows Ubuntu 24.04.5 LTS from /etc/os-release; no password in the page's storage; Disconnect | as described | as described on API 33 and API 35 | PASS (emulator) |
| Release APK, real UI run (adb and uiautomator): Remote Administration opens from the dashboard with Add host | as described | as described on both | PASS (emulator) |
| Phone server: SSH only on the paired network server and only with its switch on; the 127.0.0.1 server refuses | as described | covered by AgentServer routes (remote_needs_pairing, remote_off); not run end to end on an emulator | NOT TESTED end to end |
| Agent password sign-in on Windows 10 (SSH_ASKPASS) | | | NOT TESTED |

## v0.7.0, v0.6.0, v0.5.0 and v0.4.0 features, tested again (version integrity)

| Check | Expected | Actual | Result |
|---|---|---|---|
| Every earlier browser check (Discovery with and without the agent, permission box, scan, Stop, saved result, Refresh, Clear, themes, PWA, Topology, snapshots, comparison, Inventory and its record, exports and import, Diagnostics with the DNS and internet check, phone browser Download and Start, network pairing with a stand-in phone) | all pass | all pass (part of 190 of 190) | PASS |
| Discovery engine, Topology, Inventory and Diagnostics tests on loopback | all pass | 34 of 34 (41 of 41 with the agent's SSH tests) | PASS |
| JVM unit tests of the Android host | all pass | 34 of 34 (25 earlier, 9 SSH) | PASS |
| Instrumented tests, API 33 and 35 | 9 of 9 on each (8 earlier, RemoteSshTest new) | 9 of 9 on each | PASS (emulator) |
| Upgrade: install the published v0.7.0 APK, scan in it, install v0.8.0 over it | installs as an update (versionCode 700 to 800); the v0.7.0 result shown; Topology draws it; Inventory has it; Diagnostics and Remote Administration open | UPGRADE: PASS, SAVED RESULT CARRIED OVER: PASS on both, Diagnostics and Remote Administration open after it | PASS (emulator) |
| Second phone through https with pairing | no failed health check | 25 checks, 0 failed on both (slowest 19 ms and 188 ms) | PASS (emulator) |
| Real UI run: scan, Topology, Inventory, Diagnose and Ping | shown | scan 14.1 to 14.8 s, all shown on both | PASS (emulator) |

## Fixed along the way (found by the tests)

- The agent's terminal answered before the host had signed in, so a wrong password showed only as a closed terminal. It now answers after sign-in, and the page asks for the password again.
- The agent's terminal did not tell the host its terminal type when the computer had none set (a service or CI), so programs such as tput failed. It now always says xterm-256color, the screen the page draws.
- The terminal's text size and the disk bars used style attributes, which the page's Content Security Policy refuses; they are now set through the style object.
- Through a server (the computer agent or the phone server), each key typed in the terminal was its own request, so fast typing could reach the host out of order (the browser test on main saw `echo ($(6*7))` for `echo $((6*7))`). Keys now go one request at a time, in order, and keys typed meanwhile are sent together.
- A host could not be saved twice with different logins (password and key); now it can.
- The Chrome Custom Tab instrumented test (unchanged since v0.4.0) failed on some runs on both emulators from 30 December 19:00 UTC, on unchanged code. Its new log showed why: the emulator's own "Pixel Launcher isn't responding" box covered the screen. The test now taps Wait on that box and declines Chrome's own screens.
- One browser check from v0.7.0 (Diagnostics: 8.8.8.8 refused, waits 5 s for the message) timed out once on main and passed when the job ran again; it passed on every other run.
- Once, on the Android 13 emulator, the app's process ended as the SSH test disconnected (after the terminal and System checks had passed). The log kept no stack. A throw on a background thread (the SSH reader's clean-up, a terminal event, any bridge task) would end the app, so all of them are now guarded, and the emulator log now keeps crash reports.
- Typing into the app's form with adb in the emulator run proved unreliable (WebView focus and IME), so the SSH run through the Android screen became an instrumented test that drives the page itself, with the same host code.

## APK and core

| Check | Expected | Actual | Result |
|---|---|---|---|
| Version consistent | 0.8.0 everywhere | "version 0.8.0 consistent" | PASS |
| APK app id and version | io.github.jalam1001.netadmin, versionCode 800, 0.8.0, same signing key | as expected; certificate SHA-256 2e6dbc48...cc27, as v0.7.0 | PASS |
| APK permissions | the same as v0.7.0, nothing new | unchanged (INTERNET, ACCESS_NETWORK_STATE, CHANGE_WIFI_MULTICAST_STATE, FOREGROUND_SERVICE, FOREGROUND_SERVICE_SPECIAL_USE, POST_NOTIFICATIONS, WAKE_LOCK) | PASS |
| Every web file in the APK byte for byte | identical | 23 of 23 files identical; the WASM core in the APK has the same SHA-256 as the web app's | PASS |
| Sizes | | APK 1,047,148 bytes (v0.7.0 616,063); WASM core 500,184 bytes, 179,361 gzipped (v0.7.0 419,241); Kotlin dex 752,148 bytes (v0.7.0 134,788; JSch and Bouncy Castle after shrinking) | measured |
| Memory after the UI run | | TOTAL PSS 80.0 and 62.5 MB (fresh runs, API 33 and 35), 73.5 and 62.8 MB after the upgrade run | measured (emulator) |

## Website and live web app

| Check | Expected | Actual | Result |
|---|---|---|---|
| Deploy and live check on main | the live site and web app are this build, byte for byte; the live page scans through the agent and pairs with a phone server | as expected; Chrome on an emulator scanned through the phone server from the live page | PASS |

## Physical devices

| Check | Expected | Actual | Result |
|---|---|---|---|
| Third test APK (build 77e6e88, 1,048,688 bytes, SHA-256 aebf8cb746e845ecb857adb5e5da56165d3c051d38318a92039a709aefe142c3) in the Android app on his Jambo phone: Add host for his Galaxy Tab at 192.168.40.64, Termux's sshd on port 8022, user u0_a401, password login (Javed, 1 January 2027, 11:52 UTC, with his screenshot) | typing works; Test connection signs in; Connect and the tabs work | Test connection showed "Connected and logged in to 192.168.40.64 as u0_a401." Then his words: "Perfect. It connects and all the options are running", "That's with the app" | PASS (hardware) |
| The same through the web app in a browser (phone server or computer agent) on real devices | | passes in CI only | NOT TESTED on hardware |
| Galaxy S26 to the OnePlus 8 Pro over SSH | | times out (30 December), while the Jambo phone reaches the OnePlus; not explained | NOT TESTED (cause open) |
| Phone server SSH from another device (R5), agent on Windows 10, WSL2 or Kali (C3), Tab A9 running the app | | | NOT TESTED |

## Found by Javed on the test APK

- 31 December 00:19 UTC, his screenshot of the menu on Network Discovery: "I can't find the place to start the server?" Start the server looked like a plain line of text, like the theme choices above it. Fixed on branch v0.8-remote for the next test APK: it is now a filled button (and Stop the server an outlined red one). Also, the open menu redrew the phone server part every 2 seconds, replacing the button, so a tap that landed during a redraw could be lost; it now redraws only when something changed. Both fixes are in the second test APK.
- 31 December 00:27 UTC, on his OnePlus 8 Pro (which runs the APK and the phone server): with the server running and Allow other devices ticked, "No port no 6 digit". The address and pairing code were in the menu, but v0.8.0's new SSH switch and its note pushed them below the bottom of the screen, and the menu could not scroll (it is fixed to the screen with no scroll). CI did not catch it because its driver read them from the page whether or not they were on the screen. Fixed in the second test APK: the menu scrolls; the address and code sit in a framed box right under Allow other devices, in large type; the server's notification starts with them; and the LAN driver now fails if either is off the screen.

- 31 December 03:20 UTC, on his Jambo phone through the OnePlus 8 Pro's phone server, and 03:23 UTC in the app on the OnePlus itself: in Add host "The keyboard comes up but goes out again", so nothing could be typed. Cause: a phone's keyboard makes the page shorter, which fires a resize; Remote Administration, Diagnostics, Inventory and Topology redrew the whole screen on every resize, which replaced the box being typed in and closed the keyboard. Present since v0.5.0 in the screens that redraw on resize; it showed now because Add host is the first screen where typing is the main step. Fixed in the third test APK: a screen redraws only when the width changes (the open terminal fits its rows to the height without losing its focus). New checks: the browser test types into every Add host box, the Diagnostics address and the Inventory search while the page is made shorter; on both emulators, with the phone server running, RemoteSshTest sends real key events into every Add host box while the WebView is made shorter.
- The header's second line wrapped to five lines on a narrow phone with large text. It is now one line, cut short with an ellipsis if needed; the dashboard's Status card says where the app runs in full.

## Open defects

None known in the app. Still unexplained: the Galaxy S26 times out over SSH to the OnePlus 8 Pro, while the Jambo phone reaches it. Limits by design: IPv4 addresses on the local network only, no names, no jump hosts or port forwarding; one terminal per host; files up to 16 MB; the agent's terminal does not follow a change of the page's size after it opens (the Android app's does).

## After the release

- 1 January 2027: the release build (tag v0.8.0, commit be68d51) passed every job, both emulators included. The same commit's run on main failed once on API 35: in the keyboard check, the first box kept the focus but the emulator dropped the first key events. The test now waits for the text and sends the keys once more if the box kept the focus; losing the focus still fails it. App code unchanged.
- Release v0.8.0 checked (published by Javed 1 January 2027, 11:55 UTC, from be68d51): latest release is v0.8.0, not a draft or pre-release; 16 files; the APK (1,048,688 bytes, SHA-256 0ce94cb1aff0db320cfeee22541c038613099067062bee7dcc88723857946469) and the WASM, web and agent files match their checksum files; APK signed with the same key (certificate SHA-256 2e6dbc486c597e224fed24713c98fbb9175247a42cb2fe652dec266f6f46cc27, read from the APK's signing block here); io.github.jalam1001.netadmin versionCode 800, versionName 0.8.0. The keyboard test now also waits until the app's window has the focus (on the API 33 emulator a system box had it once) and taps Wait on an app-not-responding box. Main 2cfe8cf: every job passed, the site deployed, and the live check found v0.8.0, the same WASM, and all 23 web app files identical to the build.
