#!/usr/bin/env bash
# Starts (or re-checks) the localtunnel for n8n, then updates .env and the
# Telegram webhook to match whatever subdomain localtunnel actually got.
#
# Usage: ./scripts/refresh-tunnel.sh
#
# Safe to re-run: if a tunnel is already running and reachable, it just
# re-syncs .env + the Telegram webhook to its current URL.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT_DIR/.env"
LOG_FILE="/tmp/localtunnel.log"
PID_FILE="/tmp/localtunnel.pid"
WEBHOOK_PATH="/webhook/845bc70a-937e-42e5-a626-51d3efe365e0/webhook"
SECRET_TOKEN="mAst3rIngestCRM01_218bae93-869c-4e18-9d22-73f4c96c8d28"
SUBDOMAIN="nasty-toys-swim"

TELEGRAM_BOT_TOKEN="$(grep '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" | cut -d= -f2-)"

# Start localtunnel if it's not already running.
if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "localtunnel already running (pid $(cat "$PID_FILE"))"
else
  echo "Starting localtunnel..."
  : > "$LOG_FILE"
  nohup npx localtunnel --port 5678 --subdomain "$SUBDOMAIN" >> "$LOG_FILE" 2>&1 &
  echo $! > "$PID_FILE"
fi

# Wait for the "your url is: https://...loca.lt" line to appear.
TUNNEL_URL=""
for i in $(seq 1 30); do
  TUNNEL_URL="$(grep -o 'https://[a-zA-Z0-9-]*\.loca\.lt' "$LOG_FILE" | tail -1 || true)"
  [ -n "$TUNNEL_URL" ] && break
  sleep 1
done

if [ -z "$TUNNEL_URL" ]; then
  echo "ERROR: could not determine tunnel URL from $LOG_FILE" >&2
  tail -20 "$LOG_FILE" >&2
  exit 1
fi

echo "Tunnel URL: $TUNNEL_URL"

# Update .env
if grep -q '^WEBHOOK_URL=' "$ENV_FILE"; then
  sed -i '' "s#^WEBHOOK_URL=.*#WEBHOOK_URL=$TUNNEL_URL#" "$ENV_FILE"
else
  echo "WEBHOOK_URL=$TUNNEL_URL" >> "$ENV_FILE"
fi
echo "Updated $ENV_FILE"

# Re-register the Telegram webhook with the new URL (secret token unchanged).
RESP="$(curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=${TUNNEL_URL}${WEBHOOK_PATH}" \
  -d 'allowed_updates=["message","callback_query"]' \
  -d "secret_token=${SECRET_TOKEN}" \
  -d "drop_pending_updates=true")"
echo "setWebhook: $RESP"

# Verify
curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo"
echo
