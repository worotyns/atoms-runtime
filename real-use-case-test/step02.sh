#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"

echo "seeding 100 raw events into $APP ..."
NOW="$(date -u +%s)"

for i in $(seq 0 99); do
  if (( i % 2 == 0 )); then USER="alice"; else USER="bob"; fi
  USAGE=$(( (i % 7) + 1 ))
  TS=$(( NOW - i * 900 ))
  AT="$(date -u -r "$TS" +"%Y-%m-%dT%H:%M:%SZ")"

  app_call "$APP" recordUsage "$(jq -nc --arg user "$USER" --argjson usage "$USAGE" --arg at "$AT" \
    '{user:$user,usage:$usage,at:$at}')" >/dev/null

  if (( (i + 1) % 20 == 0 )); then
    echo "  recorded $((i + 1))"
  fi
done

echo "summary:"
SUMMARY="$(app_call "$APP" summary '{}')"
echo "$SUMMARY" | jq -c '{totalUsage,events}'
echo "$SUMMARY" | jq -e '.events == 100' >/dev/null

echo "events page (limit=10):"
EVENTS="$(app_call "$APP" history '{"source":"events","limit":10,"offset":0}')"
echo "$EVENTS" | jq -c '{source,total,limit,offset,items:(.items|length),first:.items[0]}'
echo "$EVENTS" | jq -e '.total == 100 and (.items|length) == 10 and .offset == 0' >/dev/null

echo "events page (offset=10):"
PAGE2="$(app_call "$APP" history '{"source":"events","limit":10,"offset":10}')"
echo "$PAGE2" | jq -c '{total,offset,items:(.items|length)}'
echo "$PAGE2" | jq -e '.total == 100 and .offset == 10 and (.items|length) == 10' >/dev/null

echo "alice events:"
ALICE="$(app_call "$APP" history '{"source":"events","user":"alice","limit":5}')"
echo "$ALICE" | jq -c '{user,total,items:(.items|length)}'
echo "$ALICE" | jq -e '.total == 50 and (.items|length) == 5' >/dev/null

echo "15m buckets for alice:"
B15="$(app_call "$APP" history '{"source":"15m","user":"alice","limit":5}')"
echo "$B15" | jq -c '{source,user,total,items:(.items|length),first:.items[0]}'
echo "$B15" | jq -e '.total > 0 and (.items|length) > 0' >/dev/null

echo "15m buckets global:"
G15="$(app_call "$APP" history '{"source":"15m","limit":5}')"
echo "$G15" | jq -c '{source,total,items:(.items|length),first:.items[0]}'
echo "$G15" | jq -e '.total > 0 and (.items|length) > 0' >/dev/null

echo "1d buckets:"
D1="$(app_call "$APP" history '{"source":"1d","limit":5}')"
echo "$D1" | jq -c '{source,total,items:(.items|length),first:.items[0]}'
echo "$D1" | jq -e '.total > 0 and (.items|length) > 0' >/dev/null

echo "1h buckets:"
H1="$(app_call "$APP" history '{"source":"1h","limit":5}')"
echo "$H1" | jq -c '{source,total,items:(.items|length)}'
echo "$H1" | jq -e '.total > 0' >/dev/null

echo "1w buckets:"
W1="$(app_call "$APP" history '{"source":"1w","limit":5}')"
echo "$W1" | jq -c '{source,total,items:(.items|length)}'
echo "$W1" | jq -e '.total > 0' >/dev/null

echo "1y buckets:"
Y1="$(app_call "$APP" history '{"source":"1y","limit":5}')"
echo "$Y1" | jq -c '{source,total,items:(.items|length)}'
echo "$Y1" | jq -e '.total > 0' >/dev/null

echo "step02 ok"
