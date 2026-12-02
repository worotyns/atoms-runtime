#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"

ARTIFACTS="$ROOT/real-use-case-test/artifacts"
mkdir -p "$ARTIFACTS"
ZIP="$ARTIFACTS/${APP}-bundle.zip"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "downloading $APP debug bundle ..."
curl -fsSL "http://127.0.0.1:8787/apps/${APP}/download" \
  -H "authorization: Bearer $TOKEN" \
  -o "$ZIP"
ls -lh "$ZIP"

unzip -q "$ZIP" -d "$TMP"

echo "bundle contents:"
find "$TMP" -maxdepth 2 -type f | sed "s#$TMP/##" | sort | head -40

echo "versions:"
jq -c '[.[] | {version,status,methods:.manifest.methods}]' "$TMP/versions.json"

echo "deployments:"
jq -c '[.[] | {version,status,hostPort}]' "$TMP/deployments.json"

echo "data files:"
DATA_FILES="$(find "$TMP/app-data" -type f -name '*.json' ! -path '*/.meta/*' | wc -l | tr -d ' ')"
echo "  $DATA_FILES json documents"
[[ "$DATA_FILES" -gt 0 ]]

echo "source check (v2):"
test -f "$TMP/versions/v2/mod.ts"
grep -nE "UNIT_PRICE_PLN|costPln|recordUsage|history|summary" "$TMP/versions/v2/mod.ts" | head -20

echo "step05 ok"
