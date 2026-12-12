#!/usr/bin/env sh
# Fail if the version is not identical everywhere it is declared.
set -eu
cd "$(dirname "$0")/.."
v=$(tr -d ' \n' < VERSION)
cargo_v=$(sed -n 's/^version = "\(.*\)"/\1/p' core/Cargo.toml | head -n1)
web_v=$(sed -n 's/.*APP_VERSION = "\(.*\)".*/\1/p' web/js/version.js)
pkg_v=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' package.json | head -n1)
status=0
[ "$cargo_v" = "$v" ] || { echo "core/Cargo.toml has $cargo_v, VERSION has $v"; status=1; }
[ "$web_v" = "$v" ] || { echo "web/js/version.js has $web_v, VERSION has $v"; status=1; }
[ "$pkg_v" = "$v" ] || { echo "package.json has $pkg_v, VERSION has $v"; status=1; }
if [ -n "${GITHUB_REF_NAME:-}" ] && [ "${GITHUB_REF_TYPE:-}" = "tag" ]; then
  [ "$GITHUB_REF_NAME" = "v$v" ] || { echo "tag $GITHUB_REF_NAME does not match v$v"; status=1; }
fi
[ $status -eq 0 ] && echo "version $v consistent"
exit $status
