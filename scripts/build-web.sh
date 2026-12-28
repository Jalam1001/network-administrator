#!/usr/bin/env sh
# Assemble the web app from web/ plus the compiled WASM core, stamped with a
# build id. The output is what the APK bundles and what GitHub Pages serves
# at /app/.
# Usage: build-web.sh [OUT_DIR]   (default dist; BUILD_ID overrides the id)
set -eu
cd "$(dirname "$0")/.."
out=${1:-dist}
[ -f build/netadmin_core.wasm ] || sh scripts/build-wasm.sh
build=${BUILD_ID:-$(git rev-parse --short=7 HEAD 2>/dev/null || echo local)}
v=$(tr -d ' \n' < VERSION)
rm -rf "$out"
mkdir -p "$out"
cp -R web/. "$out"/
rm -f "$out"/wasm/.gitkeep
mkdir -p "$out"/wasm
cp build/netadmin_core.wasm "$out"/wasm/netadmin_core.wasm
# The build id, so a browser can tell that its kept copy is older (js/app.js)
# and the service worker starts a fresh cache for each build.
sed -i.bak "s/export const APP_BUILD = \"dev\";/export const APP_BUILD = \"$build\";/" "$out"/js/version.js
sed -i.bak "s/const BUILD = \"dev\";/const BUILD = \"$build\";/" "$out"/sw.js
rm -f "$out"/js/version.js.bak "$out"/sw.js.bak
grep -q "APP_BUILD = \"$build\"" "$out"/js/version.js && grep -q "BUILD = \"$build\"" "$out"/sw.js || { echo "build id not stamped"; exit 1; }
printf '{"version":"%s","build":"%s"}\n' "$v" "$build" > "$out"/build.json
# Pages: serve files as-is, no Jekyll processing.
touch "$out"/.nojekyll
echo "assembled $out/ ($(find "$out" -type f | wc -l) files, build $build, core $(wc -c < "$out"/wasm/netadmin_core.wasm) bytes)"
