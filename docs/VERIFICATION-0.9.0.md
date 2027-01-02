# Verification report, v0.9.0 (Phase 6 of MASTER_PRD.md, Service Monitoring)

Draft: filled in from the CI runs on branch v0.9-services and main. Nothing below is marked PASS until a run shows it. Emulator results are from Android emulators, not physical devices. No check reached any real device on his network: every service checked in CI is a throwaway server on the CI runner or the emulator's own loopback.

Approvals: the v0.9.0 plan (1 January 2027 14:49 UTC, relayed; local addresses only, his "Just local is good enough" 18:48 UTC; no packet capture, his "I already got pcap droid working, so maybe we skip this" 18:46 UTC); menu map approved 2 January 2027 03:22 UTC ("Draw them"); 24 mock-ups approved 11:05 UTC ("Build it").

## Environment

CI runner: GitHub-hosted ubuntu-24.04. Rust (core/rust-toolchain.toml), wasm32-unknown-unknown. Node 22. Headless Chromium from Playwright. JDK 17, Android SDK 35. Emulators: Android 13 (API 33) and Android 15 (API 35), x86_64, Pixel 6 profile.

Run in the development container before pushing (not CI): core 91 of 91 (9 new svc tests), clippy clean, WASM build 566,766 bytes, JavaScript 41 passed, 6 skipped (no sshd there), 0 failed, including the 6 new services tests.

## Service Monitoring (new in v0.9.0)

PENDING CI

## Earlier features, tested again (version integrity)

PENDING CI

## APK and core

PENDING CI

## Physical devices

PENDING his phone test
