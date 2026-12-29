# Device Inventory: how it decides (v0.6.0)

Module 3 keeps a lasting record of every device Network Discovery found. All of it is decided in the WASM core (core/src/inventory.rs, operations inv.*); the screen (web/js/inventory.js) only shows the record and passes on your edits. Nothing is guessed: a value no scan returned is Unknown, and every value in a device's record is marked with where it came from.

## Where the records come from

Every finished scan and every Refresh, the moment it is saved, in the Android app and in the web app. A scan that is still running is never added; a scan that was stopped early adds the devices it found but marks nobody offline. Each saved result is added once, however often it is saved again.

On the first start of v0.6.0 the inventory is built from what is already saved on the device: the latest scan of each network and every Topology snapshot, oldest first, with their own dates. Nothing built this way is marked New.

The record is kept on the device only: the browser's local storage (key netadmin.v1.inventory) or the Android app's private WebView storage. It is never uploaded.

## One record per device and network

A record belongs to one network, matched by subnet (or by the scanned range when no subnet is known). The same phone on Wi-Fi and on a VPN has two records.

A scanned device is matched to its record:

1. by MAC address, when the scan and the record both have one;
2. otherwise by IP address on the same network, unless both have MAC addresses and they differ (then it is another device).

The record says which ("Matched by: MAC address" or "IP address only"). Android apps cannot read the neighbor table, so most devices on a phone scan have no MAC address, and a device that moves to another IP address shows up as a new record. A device with a locally administered (randomized) MAC address is identified on this network only, and the record says so.

## Online, Offline, New

Online: it answered in the last scan of its network that checked it. Offline: that scan did not find it, or it did not answer a Refresh. A full scan marks offline only the records whose address is inside the scanned range; a Refresh marks only the devices it re-checked. Nothing is checked in the background (that is Service Monitoring, Phase 6).

New: not seen in any earlier scan of that network. The first scan of a network marks nothing New, because there is nothing to compare it with. Show them filters to New devices; Mark as seen clears the mark.

## Kind

Inferred from what the device answered, with the evidence in the record, in this order: this device (the platform that ran the scan), the default gateway (Router), mDNS services (printers, TVs and media players, storage, smart home devices, Apple phones and tablets, computers), TCP port 62078 (Apple phones and tablets), a NetBIOS answer or TCP port 445 or 22 (Computer). Otherwise Unknown. Your own choice in Edit replaces it and is marked Yours; "As found" goes back to the inferred kind.

## Values and their marks

Verified: reported by the operating system or seen in an answer during a scan, or recorded by the app (first seen, last seen). Inferred: worked out from other values (the kind). Unavailable: no method returned it. Yours: your label, kind or notes.

Manufacturer is always Unavailable: no openly licensed vendor (OUI) list is bundled.

## History

Each record keeps its last 40 changes with their dates: first seen, a new IP address, a new name, a MAC address found, not found in a scan, answered again, and your label and kind changes.

## Exports and import

CSV: one row per device shown, every value with its source; times in ISO 8601 with your time zone offset. A value that starts with =, +, - or @ is prefixed with ' so a spreadsheet does not run it as a formula. JSON: the records themselves (format network-administrator-inventory, version 1); it can be imported here or on another device. HTML: a table per network, no scripts.

Import matches records in the same way as a scan (MAC, else IP on the same network). It keeps your own label, notes and kind where you set them, adds the history, IP addresses and names from the file, and takes the newer status. Nothing imported is marked New.
