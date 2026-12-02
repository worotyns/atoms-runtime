#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/../real-use-case-test/lib.sh"

USERNAME="demo-$(date +%s)"
PASSWORD="secret1"

echo "creating $USERNAME ..."
USER_JSON="$(app_call users-service2 createUser \
  "$(jq -nc --arg username "$USERNAME" --arg password "$PASSWORD" \
    '{username:$username,password:$password,roles:["user"]}')")"
echo "$USER_JSON" | jq -c '{id,username,roles}'
USER_ID="$(echo "$USER_JSON" | jq -r .id)"

echo "logging in ..."
LOGIN="$(app_call auth-service3 login \
  "$(jq -nc --arg username "$USERNAME" --arg password "$PASSWORD" \
    '{username:$username,password:$password}')")"
echo "$LOGIN" | jq -c '{user,expiresAt}'
SESSION="$(echo "$LOGIN" | jq -r .token)"

echo "multi-session check ..."
app_call auth-service3 login \
  "$(jq -nc --arg username "$USERNAME" --arg password "$PASSWORD" \
    '{username:$username,password:$password}')" >/dev/null
app_call auth-service3 sessions "{\"userId\":\"$USER_ID\"}" | jq -c '{total}'

echo "creating a resource ..."
RESOURCE="$(app_call resources-service createResource \
  "$(jq -nc --arg token "$SESSION" --arg name "demo-resource" \
    '{token:$token,name:$name,visibility:"private"}')")"
echo "$RESOURCE" | jq -c '{id,name,ownerName,visibility}'

echo "resource list ..."
app_call resources-service listResources "{\"token\":\"$SESSION\"}" | jq -c '{user,items:[.items[].name]}'

echo "logout ..."
app_call auth-service3 logout "{\"token\":\"$SESSION\"}" | jq -c .
app_call auth-service3 validate "{\"token\":\"$SESSION\"}" | jq -c '{valid,user}'

echo "demo ok"
