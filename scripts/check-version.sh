#!/usr/bin/env sh
# Fail if the version is not consistent: VERSION is the single source (the
# Android build reads it), the product site shows it, and a release tag must match.
set -eu
cd "$(dirname "$0")/.."
v=$(tr -d ' \n' < VERSION)
status=0
echo "$v" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "VERSION '$v' is not MAJOR.MINOR.PATCH"; status=1; }
grep -q "v$v" site/index.html || { echo "site/index.html does not mention v$v"; status=1; }
grep -q "v$v" README.md || { echo "README.md does not mention v$v"; status=1; }
if [ -n "${GITHUB_REF_NAME:-}" ] && [ "${GITHUB_REF_TYPE:-}" = "tag" ]; then
  [ "$GITHUB_REF_NAME" = "v$v" ] || { echo "tag $GITHUB_REF_NAME does not match v$v"; status=1; }
fi
[ $status -eq 0 ] && echo "version $v consistent"
exit $status
