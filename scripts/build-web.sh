#!/usr/bin/env sh
# Assemble the web app in dist/ from web/ plus the compiled WASM core.
# dist/ is what the Android app bundles and what GitHub Pages serves at /app/.
set -eu
cd "$(dirname "$0")/.."
[ -f build/netadmin_core.wasm ] || sh scripts/build-wasm.sh
rm -rf dist
mkdir -p dist
cp -R web/. dist/
rm -f dist/wasm/.gitkeep
mkdir -p dist/wasm
cp build/netadmin_core.wasm dist/wasm/netadmin_core.wasm
# Pages: serve files as-is, no Jekyll processing.
touch dist/.nojekyll
echo "assembled dist/ ($(find dist -type f | wc -l) files, core $(wc -c < dist/wasm/netadmin_core.wasm) bytes)"
