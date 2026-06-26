#!/usr/bin/env bash
# Smoke tests against the HTTP gateway.
# Usage:
#   ./scripts/test-api.sh                  # run all tests
#   ./scripts/test-api.sh --verbose        # show full response on failure
#   ./scripts/test-api.sh --filter "help"  # run only tests matching "help"
set -euo pipefail

API="http://localhost:5678/webhook/crm-api"
CONFIRM_API="http://localhost:5678/webhook/crm-confirm"
ADMIN_API="http://localhost:5678/webhook"
ADMIN_AUTH="Authorization: bearer MyAuthToken"
VERBOSE=false
FILTER=""
PASS=0
FAIL=0
SKIP=0

TEST_TENANT="__test_$(date +%s)"
TEST_USER_ID="5555555555"
TEST_SCHEMA="customer___test_$(date +%s)"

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
    -d "{\"user_id\":\"$TEST_USER_ID\",\"text\":\"$1\"}" 2>/dev/null
}

confirm() {
  curl -s -X POST "$CONFIRM_API" \
    -H 'Content-Type: application/json' \
    -d "{\"user_id\":\"$TEST_USER_ID\",\"pending_id\":\"$1\",\"decision\":\"$2\"}" 2>/dev/null
}

jval() {
  python3 -c "import json,sys; d=json.loads(sys.stdin.buffer.read().decode('utf-8')); print(d.get('$1',''))" 2>/dev/null || echo "__ERROR__"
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
  actual=$(echo "$resp" | jval "$field")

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

pass() { echo "  ✓ $1"; PASS=$((PASS + 1)); }
fail() { echo "  ✗ $1"; echo "    $2"; FAIL=$((FAIL + 1)); }

# ═══════════════════════════════════════════════════════════════════════════
# Setup: provision test tenant + seed data
# ═══════════════════════════════════════════════════════════════════════════
echo "=== Setup ==="

RESP=$(curl -s -X POST "$ADMIN_API/admin-provision" \
  -H 'Content-Type: application/json' \
  -H "$ADMIN_AUTH" \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"company_name\":\"Test Corp\",\"telegram_chat_id\":\"$TEST_USER_ID\"}" 2>/dev/null)
TEST_SCHEMA=$(echo "$RESP" | jval "schema_name")
if [[ -n "$TEST_SCHEMA" && "$TEST_SCHEMA" != "__ERROR__" ]]; then
  echo "  ✓ provisioned tenant $TEST_TENANT → $TEST_SCHEMA"
else
  echo "  ✗ failed to provision test tenant"
  echo "    $RESP"
  exit 1
fi

# Seed 2 contacts + 2 todos
docker compose exec -T postgres psql -U postgres_admin -d app_workspace -q <<SQL
INSERT INTO $TEST_SCHEMA.contacts (first_name, last_name, phone, email, company_name)
VALUES ('Marie', 'Dupont', '0612345678', 'marie@test.com', 'TestCorp'),
       ('Paul',  'Martin', '0698765432', 'paul@test.com',  'TestCorp');

INSERT INTO $TEST_SCHEMA.todos (subject, due_date, created_by)
VALUES ('Appeler Marie Dupont', CURRENT_DATE + 1, $TEST_USER_ID),
       ('Envoyer le rapport',   CURRENT_DATE + 7, $TEST_USER_ID);
SQL
echo "  ✓ seeded 2 contacts + 2 todos"
echo ""

# ═══════════════════════════════════════════════════════════════════════════
# Contacts: read operations
# ═══════════════════════════════════════════════════════════════════════════
echo "=== Contacts: read ==="

assert "contacts: search by name" \
  "cherche Marie Dupont" \
  "output" "contains" "Marie"

assert "contacts: count all" \
  "combien de contacts" \
  "output" "contains" "contact(s)"

assert "contacts: count with filter" \
  "combien de contacts avec le nom Martin" \
  "output" "contains" "contact(s)"

# ═══════════════════════════════════════════════════════════════════════════
# Contacts: mutations (2-step confirm flow)
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Contacts: mutations ==="

# Update: step 1 → pending
RESP=$(call "modifie le téléphone de Marie Dupont à 0611111111")
PENDING_ID=$(echo "$RESP" | jval "pending_id")
if [[ -n "$PENDING_ID" && "$PENDING_ID" != "__ERROR__" && "$PENDING_ID" != "" ]]; then
  pass "contacts: update step 1 (pending_id=$PENDING_ID)"
else
  fail "contacts: update step 1" "expected pending_id, got: $RESP"
fi

# Update: step 2 → confirm
if [[ -n "$PENDING_ID" && "$PENDING_ID" != "__ERROR__" && "$PENDING_ID" != "" ]]; then
  RESP=$(confirm "$PENDING_ID" "confirm")
  OUTPUT=$(echo "$RESP" | jval "output")
  if [[ "$OUTPUT" == *"modifié"* || "$OUTPUT" == *"Dupont"* ]]; then
    pass "contacts: update step 2 (confirmed)"
  else
    fail "contacts: update step 2" "got: $RESP"
  fi
fi

# Delete: step 1 → pending
RESP=$(call "supprime le contact Paul Martin")
PENDING_ID=$(echo "$RESP" | jval "pending_id")
if [[ -n "$PENDING_ID" && "$PENDING_ID" != "__ERROR__" && "$PENDING_ID" != "" ]]; then
  pass "contacts: delete step 1 (pending_id=$PENDING_ID)"
else
  fail "contacts: delete step 1" "expected pending_id, got: $RESP"
fi

# Delete: step 2 → reject (don't actually delete test data)
if [[ -n "$PENDING_ID" && "$PENDING_ID" != "__ERROR__" && "$PENDING_ID" != "" ]]; then
  RESP=$(confirm "$PENDING_ID" "reject")
  OUTPUT=$(echo "$RESP" | jval "output")
  if [[ "$OUTPUT" == *"annulée"* || -n "$OUTPUT" ]]; then
    pass "contacts: delete step 2 (rejected)"
  else
    fail "contacts: delete step 2" "got: $RESP"
  fi
fi

# ═══════════════════════════════════════════════════════════════════════════
# Todos: read operations
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Todos: read ==="

assert "todos: list all" \
  "lister mes tâches" \
  "action" "eq" "list"

assert "todos: list with date filter" \
  "mes tâches pour demain" \
  "action" "eq" "list"

# ═══════════════════════════════════════════════════════════════════════════
# Todos: create + complete
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Todos: create + complete ==="

assert "todos: create" \
  "ajoute la tâche tester le système pour demain" \
  "action" "eq" "create"

assert "todos: complete" \
  "marque comme fait la tâche tester le système" \
  "action" "eq" "complete"

# ═══════════════════════════════════════════════════════════════════════════
# Todos: mutations (2-step confirm flow)
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Todos: mutations ==="

# Update: step 1 → pending
RESP=$(call "modifier la date de la tâche Appeler Marie Dupont au 30 juin 2026")
PENDING_ID=$(echo "$RESP" | jval "pending_id")
if [[ -n "$PENDING_ID" && "$PENDING_ID" != "__ERROR__" && "$PENDING_ID" != "" ]]; then
  pass "todos: update step 1 (pending_id=$PENDING_ID)"
else
  fail "todos: update step 1" "expected pending_id, got: $RESP"
fi

# Update: step 2 → confirm
if [[ -n "$PENDING_ID" && "$PENDING_ID" != "__ERROR__" && "$PENDING_ID" != "" ]]; then
  RESP=$(confirm "$PENDING_ID" "confirm")
  OUTPUT=$(echo "$RESP" | jval "output")
  if [[ "$OUTPUT" == *"modifiée"* || "$OUTPUT" == *"Appeler"* ]]; then
    pass "todos: update step 2 (confirmed)"
  else
    fail "todos: update step 2" "got: $RESP"
  fi
fi

# ═══════════════════════════════════════════════════════════════════════════
# Help
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Help ==="

assert "help: aide" \
  "aide" \
  "action" "eq" "help"

assert "help: capability question" \
  "puis-je ajouter un email à un contact ?" \
  "action" "eq" "help"

# ═══════════════════════════════════════════════════════════════════════════
# Routing
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Routing ==="

assert "routing: none for gibberish" \
  "blablabla test 123" \
  "action" "eq" "none"

assert "routing: data export" \
  "exporte mes contacts" \
  "action" "neq" "none"

# ═══════════════════════════════════════════════════════════════════════════
# Auth
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Auth ==="

BAD_RESP=$(curl -s -X POST "$API" \
  -H 'Content-Type: application/json' \
  -d '{"user_id":"0000000000","text":"aide"}' 2>/dev/null)
BAD_ERR=$(echo "$BAD_RESP" | jval "error")
if [[ -n "$BAD_ERR" && "$BAD_ERR" != "" ]]; then
  pass "auth: unknown user rejected"
else
  fail "auth: unknown user rejected" "expected error, got: $BAD_RESP"
fi

# ═══════════════════════════════════════════════════════════════════════════
# Admin
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Admin ==="

# No auth → rejected
RESP=$(curl -s -X POST "$ADMIN_API/admin-provision" \
  -H 'Content-Type: application/json' \
  -d '{"tenant_id":"x","company_name":"x","telegram_chat_id":"x"}' 2>/dev/null)
ERR=$(echo "$RESP" | jval "error")
if [[ "$ERR" == *"Authorization"* ]]; then
  pass "admin: provision without auth rejected"
else
  fail "admin: provision without auth rejected" "got: $RESP"
fi

# Deactivate test tenant
RESP=$(curl -s -X POST "$ADMIN_API/admin-tenant-toggle" \
  -H 'Content-Type: application/json' \
  -H "$ADMIN_AUTH" \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"active\":false}" 2>/dev/null)
ACTIVE=$(echo "$RESP" | jval "is_active")
if [[ "$ACTIVE" == "False" ]]; then
  pass "admin: deactivate tenant"
else
  fail "admin: deactivate tenant" "got: $RESP"
fi

# Verify locked out
RESP=$(curl -s -X POST "$API" \
  -H 'Content-Type: application/json' \
  -d "{\"user_id\":\"$TEST_USER_ID\",\"text\":\"aide\"}" 2>/dev/null)
ERR=$(echo "$RESP" | jval "error")
if [[ -n "$ERR" && "$ERR" != "" ]]; then
  pass "admin: deactivated tenant locked out"
else
  fail "admin: deactivated tenant locked out" "got: $RESP"
fi

# Reactivate
RESP=$(curl -s -X POST "$ADMIN_API/admin-tenant-toggle" \
  -H 'Content-Type: application/json' \
  -H "$ADMIN_AUTH" \
  -d "{\"tenant_id\":\"$TEST_TENANT\",\"active\":true}" 2>/dev/null)
ACTIVE=$(echo "$RESP" | jval "is_active")
if [[ "$ACTIVE" == "True" ]]; then
  pass "admin: reactivate tenant"
else
  fail "admin: reactivate tenant" "got: $RESP"
fi

# ═══════════════════════════════════════════════════════════════════════════
# Cleanup
# ═══════════════════════════════════════════════════════════════════════════
echo ""
echo "=== Cleanup ==="
docker compose exec -T postgres psql -U postgres_admin -d app_workspace -q -c "
  DELETE FROM global_registry.user_mappings WHERE user_identifier = '$TEST_USER_ID';
  DELETE FROM global_registry.tenants WHERE tenant_id = '$TEST_TENANT';
  DROP SCHEMA IF EXISTS $TEST_SCHEMA CASCADE;
" >/dev/null 2>&1
echo "  (test tenant $TEST_TENANT cleaned up)"

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  $PASS passed, $FAIL failed, $SKIP skipped"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

[[ $FAIL -eq 0 ]]
