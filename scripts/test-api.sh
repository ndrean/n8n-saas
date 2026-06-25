#!/usr/bin/env bash
# Smoke tests against the HTTP gateway.
# Usage:
#   ./scripts/test-api.sh                  # run all tests
#   ./scripts/test-api.sh --verbose        # show full response on failure
#   ./scripts/test-api.sh --filter "help"  # run only tests matching "help"
set -euo pipefail

API="http://localhost:5678/webhook/crm-api"
USER_ID="7363939976"
VERBOSE=false
FILTER=""
PASS=0
FAIL=0
SKIP=0

for arg in "$@"; do
  case "$arg" in
    --verbose) VERBOSE=true ;;
    --filter)  shift; FILTER="$1" ;;
    --filter=*) FILTER="${arg#--filter=}" ;;
  esac
done

call() {
  curl -s -X POST "$API" \
    -H 'Content-Type: application/json' \
    -d "{\"user_id\":\"$USER_ID\",\"text\":\"$1\"}" 2>/dev/null
}

assert() {
  local name="$1" text="$2" field="$3" op="$4" expected="$5"

  if [[ -n "$FILTER" && "$name" != *"$FILTER"* ]]; then
    SKIP=$((SKIP + 1))
    return
  fi

  local resp
  resp=$(call "$text")
  local actual
  actual=$(echo "$resp" | python3 -c "import json,sys; print(json.load(sys.stdin).get('$field',''))" 2>/dev/null || echo "__ERROR__")

  local ok=false
  case "$op" in
    eq)       [[ "$actual" == "$expected" ]] && ok=true ;;
    contains) [[ "$actual" == *"$expected"* ]] && ok=true ;;
    neq)      [[ "$actual" != "$expected" ]] && ok=true ;;
  esac

  if $ok; then
    echo "  ✓ $name"
    PASS=$((PASS + 1))
  else
    echo "  ✗ $name"
    echo "    expected $field $op \"$expected\""
    echo "    got      \"$actual\""
    if $VERBOSE; then
      echo "    response: $resp"
    fi
    FAIL=$((FAIL + 1))
  fi
}

echo "=== Contacts ==="

assert "contacts: search by name" \
  "cherche Aline Grondin" \
  "action" "neq" "none"

assert "contacts: count all" \
  "combien de contacts" \
  "output" "contains" "contact(s)"

assert "contacts: count with filter" \
  "combien de contacts avec le prénom Jen" \
  "output" "contains" "contact(s)"

assert "contacts: update blocked on HTTP" \
  "met à jour le téléphone de Dupont à 0699887766" \
  "routing_path" "eq" "api_blocked"

assert "contacts: delete blocked on HTTP" \
  "supprime le contact Jean Dupont" \
  "routing_path" "eq" "api_blocked"

echo ""
echo "=== Todos ==="

assert "todos: create" \
  "ajoute la tâche tester le système pour demain" \
  "action" "eq" "create"

assert "todos: list all" \
  "lister mes tâches" \
  "action" "eq" "list"

assert "todos: list with date filter" \
  "mes tâches pour demain" \
  "action" "eq" "list"

assert "todos: list due this week" \
  "quelles sont mes tâches à échéance cette semaine" \
  "action" "eq" "list"

assert "todos: update blocked on HTTP" \
  "modifier la date de la tâche tester le système" \
  "routing_path" "eq" "api_blocked"

assert "todos: complete" \
  "marque comme fait la tâche tester le système" \
  "action" "eq" "complete"

echo ""
echo "=== Help ==="

assert "help: aide" \
  "aide" \
  "action" "eq" "help"

assert "help: que peux-tu faire" \
  "que peux-tu faire ?" \
  "action" "eq" "help"

assert "help: capability question" \
  "puis-je ajouter un email à un contact ?" \
  "action" "eq" "help"

echo ""
echo "=== Routing ==="

assert "routing: none for gibberish" \
  "blablabla test 123" \
  "action" "eq" "none"

assert "routing: data export" \
  "exporte mes contacts" \
  "action" "neq" "none"

echo ""
echo "=== Auth ==="

# Bad user_id → should return 403 or error
BAD_RESP=$(curl -s -X POST "$API" \
  -H 'Content-Type: application/json' \
  -d '{"user_id":"0000000000","text":"aide"}' 2>/dev/null)
BAD_ERR=$(echo "$BAD_RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('error',''))" 2>/dev/null || echo "")
if [[ -n "$BAD_ERR" ]]; then
  echo "  ✓ auth: unknown user rejected"
  PASS=$((PASS + 1))
else
  echo "  ✗ auth: unknown user rejected"
  echo "    expected error field, got: $BAD_RESP"
  FAIL=$((FAIL + 1))
fi

echo ""
echo "=== Admin ==="

ADMIN_API="http://localhost:5678/webhook"
ADMIN_AUTH="Authorization: bearer MyAuthToken"
TEST_TENANT="__test_$(date +%s)"

# No auth → rejected
RESP=$(curl -s -X POST "$ADMIN_API/admin-provision" \
  -H 'Content-Type: application/json' \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"company_name\":\"Test\",\"telegram_chat_id\":\"000\"}" 2>/dev/null)
ERR=$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('error',''))" 2>/dev/null || echo "")
if [[ "$ERR" == *"Authorization"* ]]; then
  echo "  ✓ admin: provision without auth rejected"
  PASS=$((PASS + 1))
else
  echo "  ✗ admin: provision without auth rejected"
  echo "    got: $RESP"
  FAIL=$((FAIL + 1))
fi

# Provision tenant
RESP=$(curl -s -X POST "$ADMIN_API/admin-provision" \
  -H 'Content-Type: application/json' \
  -H "$ADMIN_AUTH" \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"company_name\":\"Test Corp\",\"telegram_chat_id\":\"2222222222\"}" 2>/dev/null)
OK=$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('success',False))" 2>/dev/null || echo "")
if [[ "$OK" == "True" ]]; then
  echo "  ✓ admin: provision tenant"
  PASS=$((PASS + 1))
else
  echo "  ✗ admin: provision tenant"
  echo "    got: $RESP"
  FAIL=$((FAIL + 1))
fi

# Deactivate tenant
RESP=$(curl -s -X POST "$ADMIN_API/admin-tenant-toggle" \
  -H 'Content-Type: application/json' \
  -H "$ADMIN_AUTH" \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"active\":false}" 2>/dev/null)
ACTIVE=$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('is_active',''))" 2>/dev/null || echo "")
if [[ "$ACTIVE" == "False" ]]; then
  echo "  ✓ admin: deactivate tenant"
  PASS=$((PASS + 1))
else
  echo "  ✗ admin: deactivate tenant"
  echo "    got: $RESP"
  FAIL=$((FAIL + 1))
fi

# Deactivated tenant locked out
RESP=$(curl -s -X POST "$API" \
  -H 'Content-Type: application/json' \
  -d '{"user_id":"2222222222","text":"aide"}' 2>/dev/null)
ERR=$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('error',''))" 2>/dev/null || echo "")
if [[ -n "$ERR" ]]; then
  echo "  ✓ admin: deactivated tenant locked out"
  PASS=$((PASS + 1))
else
  echo "  ✗ admin: deactivated tenant locked out"
  echo "    got: $RESP"
  FAIL=$((FAIL + 1))
fi

# Reactivate tenant
RESP=$(curl -s -X POST "$ADMIN_API/admin-tenant-toggle" \
  -H 'Content-Type: application/json' \
  -H "$ADMIN_AUTH" \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"active\":true}" 2>/dev/null)
ACTIVE=$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('is_active',''))" 2>/dev/null || echo "")
if [[ "$ACTIVE" == "True" ]]; then
  echo "  ✓ admin: reactivate tenant"
  PASS=$((PASS + 1))
else
  echo "  ✗ admin: reactivate tenant"
  echo "    got: $RESP"
  FAIL=$((FAIL + 1))
fi

# Cleanup test tenant
docker compose exec -T postgres psql -U postgres_admin -d app_workspace -q -c "
  DELETE FROM global_registry.user_mappings WHERE user_identifier = '2222222222';
  DELETE FROM global_registry.tenants WHERE tenant_id = '$TEST_TENANT';
  DROP SCHEMA IF EXISTS customer_$TEST_TENANT CASCADE;
" >/dev/null 2>&1
echo "  (test tenant cleaned up)"

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  $PASS passed, $FAIL failed, $SKIP skipped"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

[[ $FAIL -eq 0 ]]
