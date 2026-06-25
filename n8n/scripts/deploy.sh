#!/usr/bin/env bash
# Deploy one or more workflow build scripts and publish them.
# Usage:
#   ./n8n/scripts/deploy.sh                          # build+publish all three
#   ./n8n/scripts/deploy.sh build-master-router.js   # single workflow
#   ./n8n/scripts/deploy.sh build-contact-router.js build-todo-router.js
set -euo pipefail

SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPTS_DIR/../.." && pwd)"
DC="docker compose"

WORKFLOW_MAP=(
  "build-master-router.js:mAst3rIngestCRM01"
  "build-contact-router.js:cNtRoutrNL2SQL01"
  "build-todo-router.js:t0d0R0ut3rCRM7q1"
  "build-data-router.js:dAtAExP0rtCRM7q1"
  "build-admin.js:adm1nPr0vCRM7q01"
  "build-error-handler.js:eH4nd1erCRM7x2Qp"
)

# Determine which scripts to run
if [[ $# -eq 0 ]]; then
  TARGETS=("build-master-router.js" "build-contact-router.js" "build-todo-router.js" "build-data-router.js" "build-admin.js" "build-error-handler.js")
else
  TARGETS=("$@")
fi

echo "=== Checking schema contracts ==="
cd "$ROOT_DIR" && node "$SCRIPTS_DIR/check-contracts.js"

echo "=== Building workflows ==="
for script in "${TARGETS[@]}"; do
  echo "→ $script"
  $DC exec -T n8n node "/scripts/$script"
done

echo "=== Importing workflows ==="
for script in "${TARGETS[@]}"; do
  # Derive the output JSON filename from the write() call in the script
  json_file=$(grep "^write(" "$SCRIPTS_DIR/$script" | grep -o "'[^']*\.json'" | tail -1 | tr -d "'")
  if [[ -z "$json_file" ]]; then
    json_file=$(grep "^write(" "$SCRIPTS_DIR/$script" | grep -o '"[^"]*\.json"' | tail -1 | tr -d '"')
  fi
  echo "→ importing $json_file"
  $DC exec -T n8n n8n import:workflow --input="$json_file"
done

echo "=== Publishing workflows ==="
for script in "${TARGETS[@]}"; do
  for entry in "${WORKFLOW_MAP[@]}"; do
    mapscript="${entry%%:*}"
    wfid="${entry##*:}"
    if [[ "$mapscript" == "$script" ]]; then
      echo "→ publishing $wfid"
      $DC exec -T n8n n8n publish:workflow --id="$wfid"
    fi
  done
done

echo "=== Restarting n8n ==="
$DC restart n8n

echo "=== Activating workflows ==="
# import:workflow deactivates workflows during import; publish:workflow pins the
# version but the active state does not survive a restart. Explicitly re-activate
# after the restart so that trigger nodes (Telegram, Webhook) register correctly.
# Wait for n8n to be ready before activating.
until $DC exec -T n8n wget -q -O /dev/null http://localhost:5678/healthz 2>/dev/null; do
  sleep 2
done
for script in "${TARGETS[@]}"; do
  for entry in "${WORKFLOW_MAP[@]}"; do
    mapscript="${entry%%:*}"
    wfid="${entry##*:}"
    if [[ "$mapscript" == "$script" ]]; then
      echo "→ activating $wfid"
      $DC exec -T n8n n8n update:workflow --id="$wfid" --active=true 2>/dev/null || true
    fi
  done
done
echo "Done."
