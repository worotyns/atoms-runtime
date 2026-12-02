#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lib.sh"

echo "seeding another 100 events into $APP (v2, with costs) ..."
NOW="$(date -u +%s)"

for i in $(seq 0 99); do
  if (( i % 2 == 0 )); then USER="carol"; else USER="dave"; fi
  USAGE=$(( (i % 11) + 1 ))
  TS=$(( NOW - i * 600 ))
  AT="$(date -u -r "$TS" +"%Y-%m-%dT%H:%M:%SZ")"

  app_call "$APP" recordUsage "$(jq -nc --arg user "$USER" --argjson usage "$USAGE" --arg at "$AT" \
    '{user:$user,usage:$usage,at:$at}')" >/dev/null

  if (( (i + 1) % 20 == 0 )); then
    echo "  recorded $((i + 1))"
  fi
done

echo "summary with costs:"
SUMMARY="$(app_call "$APP" summary '{}')"
echo "$SUMMARY" | jq -c '{totalUsage,totalCostPln,unitPricePln,events}'
echo "$SUMMARY" | jq -e '.events == 200 and .totalCostPln > 0 and .unitPricePln == 0.0001' >/dev/null

echo "event page with cost:"
EVENTS="$(app_call "$APP" history '{"source":"events","limit":5}')"
echo "$EVENTS" | jq -c '{total,items:(.items|length),first:.items[0]}'
echo "$EVENTS" | jq -e '.total == 200 and (.items[0].costPln >= 0)' >/dev/null

echo "carol events:"
CAROL="$(app_call "$APP" history '{"source":"events","user":"carol","limit":5}')"
echo "$CAROL" | jq -c '{user,total,items:(.items|length),first:.items[0]}'
echo "$CAROL" | jq -e '.total == 50 and (.items|length) == 5' >/dev/null

echo "15m bucket with cost:"
B15="$(app_call "$APP" history '{"source":"15m","user":"carol","limit":5}')"
echo "$B15" | jq -c '{source,user,total,items:(.items|length),first:.items[0]}'
echo "$B15" | jq -e '.total > 0 and (.items[0].costPln >= 0)' >/dev/null

echo "1m bucket global:"
M1="$(app_call "$APP" history '{"source":"1m","limit":5}')"
echo "$M1" | jq -c '{source,total,items:(.items|length),first:.items[0]}'
echo "$M1" | jq -e '.total > 0' >/dev/null

echo "step04 ok"
