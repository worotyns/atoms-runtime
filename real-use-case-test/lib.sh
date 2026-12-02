#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

RPC_URL="${RPC_URL:-http://127.0.0.1:8787/rpc}"
TOKEN="${ATOMS_RUNTIME_TOKEN:-atoms-local-dev}"
APP="${APP:-billing-api}"

rpc() {
  local method="$1"
  local args="${2:-}"
  [[ -n "$args" ]] || args='{}'
  curl -sS "$RPC_URL" \
    -H "authorization: Bearer $TOKEN" \
    -H 'content-type: application/json' \
    -d "$(jq -nc --arg method "$method" --argjson args "$args" \
      '{service:"runtime",method:$method,args:$args}')"
}

wait_version() {
  local app="$1"
  local version="$2"
  for _ in $(seq 1 300); do
    local out
    out="$(rpc version "$(jq -nc --arg app "$app" --argjson version "$version" \
      '{app:$app,version:$version}')")"
    local status
    status="$(echo "$out" | jq -r '.result.status // "unknown"')"
    local active
    active="$(echo "$out" | jq -r '.result.active // false')"
    echo "$out" | jq -c '.result | {version,status,ready,deployed,active,error}'
    if [[ "$status" == "ready" && "$active" == "true" ]]; then
      return 0
    fi
    if [[ "$status" == "failed" ]]; then
      echo "$out" | jq .
      return 1
    fi
    sleep 2
  done
  echo "timeout waiting for $app@$version" >&2
  return 1
}

app_call() {
  local app="$1"
  local method="$2"
  local args="${3:-}"
  [[ -n "$args" ]] || args='{}'
  local out
  out="$(rpc call "$(jq -nc --arg app "$app" --arg method "$method" --argjson args "$args" \
    '{app:$app,method:$method,args:$args}')")"
  if [[ "$(echo "$out" | jq -r '.ok')" != "true" ]]; then
    echo "$out" | jq . >&2
    return 1
  fi
  echo "$out" | jq -c '.result.result'
}
