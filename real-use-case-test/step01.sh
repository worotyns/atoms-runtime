#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"

PROMPT="$(cat "$(dirname "$0")/prompts/billing-v1.txt")"

echo "creating $APP ..."
OUT="$(rpc create "$(jq -nc --arg name "$APP" --arg prompt "$PROMPT" \
  '{name:$name,prompt:$prompt}')")"
echo "$OUT" | jq -c '{ok,status,app:.result.app.name,version:.result.version.version,versionStatus:.result.version.status}' 

if [[ "$(echo "$OUT" | jq -r '.ok')" != "true" ]]; then
  echo "$OUT" | jq . >&2
  exit 1
fi

wait_version "$APP" 1
