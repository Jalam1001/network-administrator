#!/usr/bin/env sh
# Build the Rust core to WebAssembly. Requires: rustup target add wasm32-unknown-unknown
set -eu
cd "$(dirname "$0")/.."
cargo build --manifest-path core/Cargo.toml --release --target wasm32-unknown-unknown --locked
mkdir -p build
cp core/target/wasm32-unknown-unknown/release/netadmin_core.wasm build/netadmin_core.wasm
echo "built build/netadmin_core.wasm ($(wc -c < build/netadmin_core.wasm) bytes)"
