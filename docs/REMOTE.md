# Remote Administration: how it works (v0.8.0)

Module 5 connects over SSH to computers on your local network that you administer. The WASM core (core/src/remote.rs, operations rm.*, and core/src/term.rs, operations term.*) checks hosts, rates commands, reads system information and folder listings, and draws the terminal screen. The screen is web/js/remote.js. The SSH connection itself is made by a host: the Android app (JSch 2.28.10 with Bouncy Castle), the phone server (the same code, for a paired page), or the local agent on a computer (the computer's own OpenSSH programs). All three answer the same requests (POST /api/remote, or the Android bridge's "remote" call).

## Which hosts

Only private (10.x, 172.16 to 31.x, 192.168.x), link-local (169.254.x) and loopback (127.x) IPv4 addresses. Names and public addresses are refused by the core before anything is sent, and again by each host. A host is saved with a name, address, port (22 by default), user and how to sign in (password or key).

## Host keys

The first time you connect, the host's key is fetched before any sign-in and shown with its type and SHA-256 fingerprint (the same form `ssh-keygen -lf` prints). Nothing more happens until you choose Trust this key. The trusted key is kept for that host's address and port. On every later connection the key is checked before any password or key is sent; if it differs, the app stops, shows the old and the new fingerprint and says that someone may be listening. You can then cancel, or, after a second confirmation, trust the new key. Show key in the host menu lets you compare the fingerprint with the host itself.

Where the trusted keys are kept: the Android app and the phone server in the app's encrypted vault; the local agent in ~/.netadmin-agent/known-hosts.json (it does not touch ~/.ssh/known_hosts). The agent passes ssh a temporary known_hosts file holding only the trusted key, with StrictHostKeyChecking=yes, so a changed key is refused by ssh itself.

## Passwords and keys

Android app and phone server: saved passwords and the app's own private keys are encrypted with AES-256-GCM under a key held in the Android Keystore (alias netadmin-remote-vault). The key cannot be read out of the Keystore, app backups are off, and nothing in the vault leaves the phone or is exported. Remember the password is a tick in the host form and the password dialog; without it the password is asked each time and kept only while the page is open. The app can make an Ed25519 key, import an OpenSSH or PEM private key (with its passphrase, which is not kept), show the public key to copy into the host's ~/.ssh/authorized_keys, and delete a key (asks first).

Browser: the web app stores no passwords and no keys. Its saved hosts, commands and history in the browser hold no secrets. A typed password is kept in memory for that open page only.

Local agent on a computer: keeps no passwords. It signs in with the computer's own SSH keys and ssh-agent, or asks for the password each time and hands it to ssh through SSH_ASKPASS, never on a command line.

## Where SSH can run

The Android app: directly.

A browser on a computer: through the local agent (Node 18 or newer, plus the computer's ssh, sftp and ssh-keyscan; Windows 10 and 11 include OpenSSH).

A browser on another device: through a paired phone. The phone server does SSH only on its network (https, port 47124) server, which needs the pairing token, and only when Allow remote administration (SSH) through this server is on in its menu. It is off by default. The 127.0.0.1 server, which any app on the phone could reach, never does SSH. Passwords and keys used this way stay in the phone's vault.

A plain browser with neither shows how to connect one.

## The five tabs

Terminal: a full terminal (xterm-compatible: colours, cursor keys, full-screen programs such as top, nano and vim, scrollback of 1000 lines). Tap the screen to type. A row of extra keys gives Esc, Tab, Ctrl (stays on for the next key), arrows and | / -. Text size buttons.

Files: starts in the home folder. Open folders, go up, upload a file (up to 16 MB), download, rename, move, new folder, delete. Delete, and rename or move over an existing name, ask first and name what will change.

System: operating system, kernel, host name, uptime, load, CPU count, memory and swap, disks with use bars, network addresses and logged-in users, from one read-only command run on the host. Values the host did not give are shown as Not available.

Commands: your own saved commands, run with one tap; the output is shown with its exit code. The core rates each command before it runs: commands that change or delete things (rm, mv, chmod, chown, kill, reboot, shutdown, systemctl start/stop/restart, package installs and removals, writing redirects, sed -i, sudo, and others) ask for confirmation and say what the command does. Read-only commands run directly.

History: each connection (when, which host, how it ended, how long) and each command run, newest first, at most 300, kept on this device. Command output is not kept. Deleting a host removes its history (asks first).

## Exports

Export hosts (JSON): names, addresses, ports, users, how to sign in, trusted key fingerprints and your saved commands; Import hosts reads it back on another device and checks every host again. Export history as CSV or HTML. No export contains a password or a private key.

## Limits

Only IPv4 addresses on the local network; no names, no jump hosts, no port forwarding. One terminal per host at a time. Uploads and downloads up to 16 MB. Agent password sign-in on Windows 10 depends on that computer's OpenSSH build honouring SSH_ASKPASS_REQUIRE; key sign-in works regardless. See docs/VERIFICATION-0.8.0.md for what was tested where.
