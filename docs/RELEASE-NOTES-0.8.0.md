Network Administrator v0.8.0: Remote Administration, SSH to the computers on your local network.

This is Phase 5 of MASTER_PRD.md. The same Rust WASM core checks every host, rates every command and draws the terminal, in the Android app and in the browser.

Remote Administration:

- Saved hosts: name, address, port, user, password or key. Only private, link-local and loopback addresses; a public address or a name is refused before anything is sent. Connect (SSH) from a device's Inventory record or the Topology map.
- Host keys checked on first use: the app shows the key's SHA-256 fingerprint and waits for Trust this key. Every later connection checks the key before any password or key is sent; a changed key stops the connection and shows both fingerprints.
- Passwords and keys: on Android, encrypted with a key in the Android Keystore (AES-256-GCM), never exported, never sent to a browser. The app makes Ed25519 keys, imports keys and shows the public key to copy. The browser stores no secrets; the computer agent keeps none and uses the computer's own SSH keys or asks each time.
- Five tabs: Terminal (full xterm-style terminal with colours and full-screen programs, an extra keys row with Esc, Tab, sticky Ctrl and arrows, text size), Files (browse, upload and download up to 16 MB, rename, move, new folder, delete), System (OS, uptime, load, memory, disks, network, users), Commands (your own commands with one tap) and History.
- Confirmations: deleting or overwriting files, deleting hosts and keys, and any command that changes or deletes things (rm, mv, kill, reboot, systemctl stop, package removal, sudo, writing redirects and more) ask first and say what will happen.
- Export hosts as JSON (can be imported) and history as CSV or HTML. No export contains a password or a private key.
- In a browser, SSH runs through the computer agent or through a paired phone. The phone server does SSH only for pages paired with it over the network, and only when Allow remote administration (SSH) through this server is on in its menu. It is off by default.

Everything v0.7.0, v0.6.0, v0.5.0 and v0.4.0 did still works and is tested again: scans, Topology with snapshots and comparison, Device Inventory with its record, exports and import, Diagnostics with the DNS and internet check, the phone server for the phone's browser, and other devices pairing with the phone over https with the 6-digit code.

Files:

network-administrator-v0.8.0.apk: the Android app. Android 13 or later is the supported target (installs on 8.0+); needs a current Android System WebView. Installs over v0.7.0 (same app id and signing key) and keeps your saved scans, snapshots, inventory, diagnostics history and phone server pairing. No new permissions. No root. Connect only to computers you administer. Signed with a public development key; see README, Signing.

network-administrator-web-v0.8.0.zip: the web app, the same files served at https://jalam1001.github.io/network-administrator/app/.

network-administrator-agent-v0.8.0.zip: the local agent for Windows, Linux, WSL2 and macOS. Needs Node 18 or newer; Remote Administration also needs the computer's OpenSSH client (ssh, sftp, ssh-keyscan; included in Windows 10 and 11). Run `node netadmin-agent.mjs serve` and connect from the web app.

netadmin-core-v0.8.0.wasm: the WASM core on its own (the same file is inside the APK and the web app).

How it works: docs/REMOTE.md. Physical-device steps: docs/ACCEPTANCE-TEST.md. Verification report: docs/VERIFICATION-0.8.0.md.
