#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"

PROMPT="$(cat "$(dirname "$0")/prompts/billing-v2.txt")"

echo "queuing $APP v2 ..."
OUT="$(rpc iterate "$(jq -nc --arg app "$APP" --arg prompt "$PROMPT" \
  '{app:$app,prompt:$prompt}')")"
echo "$OUT" | jq -c '{ok,status,version:.result.version.version,versionStatus:.result.version.status}'

if [[ "$(echo "$OUT" | jq -r '.ok')" != "true" ]]; then
  echo "$OUT" | jq . >&2
  exit 1
fi

wait_version "$APP" 2
