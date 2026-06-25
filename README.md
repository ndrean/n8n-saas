# CRM Workflow Engine

Multi-tenant CRM automation built on n8n, Postgres, and Mistral AI.
Telegram and HTTP API entry points, workflow-as-code build system, tenant-isolated data.

## Architecture

```
                 ┌─────────────┐     ┌─────────────┐
                 │  Telegram    │     │  HTTP POST   │
                 │  Bot Input   │     │ /webhook/    │
                 │  (text/voice)│     │  crm-api     │
                 └──────┬───────┘     └──────┬───────┘
                        │                    │
                        └────────┬───────────┘
                                 ▼
                   ┌─────────────────────────┐
                   │  Master: Ingest & Route  │ classify intent,
                   │  (mAst3rIngestCRM01)     │ resolve tenant,
                   │  Mistral Small → Large   │ dynamic dispatch
                   └────────────┬────────────┘
                    ┌───────────┼───────────┐
                    ▼           ▼           ▼
              ┌──────────┐ ┌────────┐ ┌──────────┐
              │ contacts  │ │ todos  │ │  data    │
              │ (nl2sql)  │ │        │ │ (export) │
              └──────────┘ └────────┘ └──────────┘
                    │           │           │
                    └───────────┼───────────┘
                                ▼
                   ┌─────────────────────────┐
                   │  Sub: Finalize & Reply   │
                   │  + Error Handler         │
                   └─────────────────────────┘
```

### Workflows (6 active)

| ID | Name | Role |
|----|------|------|
| `mAst3rIngestCRM01` | Master: Ingest & Route | Entry point: Telegram + HTTP webhook, classification, dispatch |
| `cNtRoutrNL2SQL01` | contact-router-nl2sql | Contacts module: CRUD + NL2SQL search/count |
| `t0d0R0ut3rCRM7q1` | todo-router | Todos module: create, search, count, delete |
| `dAtAExP0rtCRM7q1` | data-router | Data export module |
| `f1nAndRep1yCRM7q` | Sub: Finalize & Reply | Shared subworkflow: log result + send Telegram reply |
| `eH4nd1erCRM7x2Qp` | Error Handler | Error workflow: notify user on failure |

### Model stack

| Layer | Model | Purpose |
|-------|-------|---------|
| Classification (primary) | Mistral Small (`mistral-small-latest`) | Intent extraction, action routing |
| Classification (fallback) | Mistral Large (`open-mistral-nemo`) | Escalation when Small returns null |
| NL2SQL generation | Codestral (`codestral-latest`) | SQL generation for search/count |
| Audio transcription | Whisper (`small`, local CPU) | Voice message → text |
| Local LLM (optional) | Ollama `qwen2.5:7b` | Used by contact-router for extraction prompt |

## Project structure

```
.
├── docker-compose.yml              # postgres, n8n, whisper-asr
├── .env                            # credentials, model config
├── init-scripts/
│   ├── init.sql                    # global_registry, roles, provisioning functions
│   ├── contacts.sql                # contacts table + provisioning function
│   ├── todos.sql                   # todos table + provisioning function
│   ├── invoices.sql                # invoices table (provisioning function, no workflow yet)
│   ├── mig_add_module.sql          # migration: module column in execution_logs
│   └── mig_add_routing_path.sql    # migration: routing_path column in execution_logs
├── n8n/
│   ├── prompts/                    # prompt templates injected at build time
│   │   ├── master-classification.md
│   │   ├── todo-extraction.md
│   │   └── todo-sql-generation.md
│   ├── scripts/
│   │   ├── lib/workflow-builder.js # builder DSL: node(), conn(), write(), uid(), src()
│   │   ├── build-master-router.js  # → master-router.json
│   │   ├── build-contact-router.js # → contact-router-nl2sql.json
│   │   ├── build-todo-router.js    # → todo-router.json
│   │   ├── build-data-router.js    # → data-router.json
│   │   ├── check-contracts.js      # registry↔builder field validation
│   │   └── deploy.sh               # build → import → publish → restart → activate
│   └── workflows/                  # generated JSON (do not edit by hand)
│       ├── master-router.json
│       ├── contact-router-nl2sql.json
│       ├── todo-router.json
│       ├── data-router.json
│       ├── error-handler.json
│       └── finalize-and-reply.json
└── scripts/
    └── refresh-tunnel.sh           # localtunnel + Telegram webhook re-registration
```

## Getting started

```sh
# 1. Start services
docker compose up -d

# 2. Provision a tenant
curl -X POST "http://localhost:5678/webhook-test/admin-provision-portal" \
  -H "Content-Type: application/json" \
  -d '{
    "telegram_chat_id": "7363939976",
    "tenant_id": "acme_corp",
    "company_name": "Acme Corporation",
    "ai_mode": "Strict"
  }'

# 3. Deploy all workflows
./n8n/scripts/deploy.sh

# 4. Start the HTTPS tunnel (needed for Telegram webhook)
./scripts/refresh-tunnel.sh
```

## Build & deploy

### Deploy all workflows

```sh
./n8n/scripts/deploy.sh
```

### Deploy a single workflow

```sh
./n8n/scripts/deploy.sh build-master-router.js
./n8n/scripts/deploy.sh build-contact-router.js
./n8n/scripts/deploy.sh build-todo-router.js
./n8n/scripts/deploy.sh build-data-router.js
```

### What deploy.sh does

1. **Contract check** — `check-contracts.js` queries `global_registry.module_registry.params_schema` for declared field names, verifies each appears in the builder file. Blocks deploy on mismatch.
2. **Build** — runs builder scripts inside n8n container → generates JSON in `/workflows/`
3. **Import** — `n8n import:workflow` upserts into n8n's internal DB (deactivates the workflow)
4. **Publish** — `n8n publish:workflow` pins the version
5. **Restart** — `docker compose restart n8n`
6. **Activate** — waits for `/healthz`, then `n8n update:workflow --active=true` to re-register triggers

### Manual build (without deploy.sh)

```sh
# Build
docker compose exec -T n8n node /scripts/build-todo-router.js

# Import
docker compose exec -T n8n n8n import:workflow --input=/workflows/todo-router.json

# Publish + activate
docker compose exec -T n8n n8n publish:workflow --id=t0d0R0ut3rCRM7q1
docker compose restart n8n
# wait for healthz, then:
docker compose exec -T n8n n8n update:workflow --id=t0d0R0ut3rCRM7q1 --active=true
```

## Create tenant / user

```sh
docker compose exec -T postgres psql -U postgres_admin -d app_workspace -c "
  SELECT global_registry.provision_new_tenant('new_corp', 'New Corporation');
  INSERT INTO global_registry.user_mappings (tenant_id, user_identifier, platform)
  VALUES ('new_corp', '1234567890', 'telegram');
"
```

## Adding a new workflow module

### 1. Create the database table

Create `init-scripts/<module>.sql` with a provisioning function, following the pattern in `contacts.sql` or `todos.sql`:

```sql
CREATE OR REPLACE FUNCTION global_registry.provision_<module>_table(schema_name TEXT)
RETURNS void AS $$ ...
```

Apply to existing tenants:

```sh
docker compose exec -T postgres psql -U postgres_admin -d app_workspace < ./init-scripts/<module>.sql
docker compose exec -T postgres psql -U postgres_admin -d app_workspace -c "
  SELECT global_registry.provision_<module>_table(schema_name)
  FROM global_registry.tenants;
"
```

### 2. Register actions in module_registry

```sql
INSERT INTO global_registry.module_registry
  (workflow_name, workflow_id, action, description, params_schema)
VALUES
  ('<module>', '<WORKFLOW_ID>', 'search', 'Search <module>',
   '[{"name":"search_field","hint":"value to search for"}]'),
  ('<module>', '<WORKFLOW_ID>', 'create', 'Create a <module> entry',
   '[{"name":"field_name","hint":"the value to set"}]');
```

The `params_schema` drives both the LLM extraction prompt (master-router reads it dynamically) and the contract check validation.

### 3. Create the builder script

Create `n8n/scripts/build-<module>-router.js`. Required structure:

```javascript
#!/usr/bin/env node
'use strict';
const { createBuilder, src } = require('./lib/workflow-builder');
const { node, conn, write, uid } = createBuilder();

const WORKFLOW_ID = '<unique_id>';
const PG_ROUTER = { postgres: { id: 'JAwz8BcESuFCZEfv', name: 'n8n router' } };

// Execute Workflow Trigger with standard inputs
node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, {
  workflowInputs: { values: [
    { name: 'mode' }, { name: 'tenant_schema' }, { name: 'chat_id' },
    { name: 'log_id' }, { name: 'processed_text' }, { name: 'proposed_params' },
    { name: 'pending_log_id' }, { name: 'callback_query_id' },
    { name: 'workflow' }, { name: 'action' }, { name: 'params' },
  ]},
}, [400, 400]);

// ... your nodes ...

// Final output node must produce: { output, action, routing_path, log_id, skip_finalize }
write('/workflows/<module>-router.json', WORKFLOW_ID, '<module>-router');
```

### 4. Wire into deploy.sh

Add to `WORKFLOW_MAP` and `TARGETS`:

```bash
WORKFLOW_MAP=(
  ...
  "build-<module>-router.js:<WORKFLOW_ID>"
)
TARGETS=("..." "build-<module>-router.js")
```

### 5. Add to check-contracts.js

Add to `BUILDER_MAP`:

```javascript
const BUILDER_MAP = {
  contacts: 'build-contact-router.js',
  todos:    'build-todo-router.js',
  data:     'build-data-router.js',
  '<module>': 'build-<module>-router.js',
};
```

### 6. Deploy and test

```sh
./n8n/scripts/deploy.sh build-<module>-router.js
```

The master-router picks up new modules automatically via the registry query — no changes needed in `build-master-router.js`.

## HTTP API

```sh
# Search (read-only queries work)
curl -s -X POST http://localhost:5678/webhook/crm-api \
  -H 'Content-Type: application/json' \
  -d '{"user_id":"7363939976","text":"cherche Marie"}' | jq .

# Count
curl -s -X POST http://localhost:5678/webhook/crm-api \
  -H 'Content-Type: application/json' \
  -d '{"user_id":"7363939976","text":"combien de contacts"}' | jq .
```

Mutations (update/delete) are blocked on the HTTP channel — they require Telegram inline-keyboard confirmation.

Optional auth: set `HTTP_API_KEY` in `.env` to a long random string, then pass `X-API-Key: <value>` header.

## Telegram

### Bot setup

Bot: `@yWorkflowTestBot` — created via @BotFather.

### HTTPS tunnel (required for webhook)

```sh
./scripts/refresh-tunnel.sh
```

Starts localtunnel, updates `.env` `WEBHOOK_URL`, re-registers the Telegram webhook with `setWebhook`. Safe to re-run when the bot stops responding.

### Manual webhook registration

```sh
curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=https://nasty-toys-swim.loca.lt/webhook/845bc70a-937e-42e5-a626-51d3efe365e0/webhook" \
  -d 'allowed_updates=["message","callback_query"]' \
  -d "secret_token=mAst3rIngestCRM01_218bae93-869c-4e18-9d22-73f4c96c8d28"
```

### Check webhook status

```sh
curl -s "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo" | jq .
```

## Dev inspection commands

### Postgres

```sh
# Interactive psql prompt
docker exec -it app-postgres psql -U postgres_admin -d app_workspace

# List tenants
docker compose exec postgres psql -U postgres_admin -d app_workspace -c \
  "SELECT tenant_id, company_name, schema_name FROM global_registry.tenants;"

# List contacts for a tenant
docker compose exec postgres psql -U postgres_admin -d app_workspace -c \
  "SELECT id, first_name, last_name, phone, email, company_name FROM customer_acme_corp.contacts;"

# List todos for a tenant
docker compose exec postgres psql -U postgres_admin -d app_workspace -c \
  "SELECT id, subject, due_date, status, contact_name FROM customer_acme_corp.todos;"

# Execution logs (recent)
docker compose exec postgres psql -U postgres_admin -d app_workspace -c \
  "SELECT id, module, action, routing_path, router_model, total_tokens, created_at
   FROM customer_acme_corp.execution_logs ORDER BY created_at DESC LIMIT 10;"

# Module registry (what master-router dispatches)
docker compose exec postgres psql -U postgres_admin -d app_workspace -c \
  "SELECT workflow_name, action, workflow_id, description FROM global_registry.module_registry ORDER BY workflow_name, action;"

# User mappings
docker compose exec postgres psql -U postgres_admin -d app_workspace -c \
  "SELECT * FROM global_registry.user_mappings;"

# Verify least-privilege role (should fail)
docker compose exec postgres psql -U n8n_router -d app_workspace -c \
  "INSERT INTO global_registry.tenants (tenant_id, company_name, schema_name) VALUES ('x','x','x');"
```

### n8n

```sh
# List active workflows
docker compose exec -T n8n n8n export:workflow --all 2>/dev/null | \
  python3 -c "import json,sys; [print(f\"{w['id']} | active={w.get('active',False)} | {w['name']}\") for w in json.load(sys.stdin)]"

# Export a single workflow
docker compose exec -T n8n n8n export:workflow --id=mAst3rIngestCRM01 --output=/tmp/debug.json

# Check n8n health
docker compose exec -T n8n wget -q -O - http://localhost:5678/healthz

# n8n logs (live)
docker compose logs -f n8n

# Per-node execution timing (replace <ID> with execution ID from n8n UI)
docker compose exec postgres psql -U postgres_admin -d app_workspace -t -A -c \
  "SELECT data FROM execution_data WHERE \"executionId\"='<ID>';" > /tmp/exec.json
```

### Ollama

```sh
# Test n8n → Ollama connectivity
docker compose exec -it n8n node -e \
  "fetch('http://host.docker.internal:11434').then(r => console.log('Status:', r.status)).catch(e => console.log('Error:', e))"

# List available models
docker compose exec -it n8n node -e \
  "fetch('http://host.docker.internal:11434/api/tags').then(r => r.json().then(j => j.models.forEach(m => console.log(m.name)))).catch(console.error)"

# Host setup (macOS, Metal GPU)
brew install --cask ollama
ollama pull qwen2.5:7b
launchctl setenv OLLAMA_HOST "0.0.0.0"
brew services start ollama
```

### Whisper

```sh
# Health check
curl -s http://localhost:8000/health | jq .

# Test transcription (from host)
curl -s http://localhost:8000/v1/audio/transcriptions \
  -F "file=@test.ogg" -F "language=fr" | jq .text
```

## Migrations

Apply a migration to all existing tenants:

```sh
docker compose exec -T postgres psql -U postgres_admin -d app_workspace < ./init-scripts/mig_<name>.sql
```

## Security notes

- **Port binding**: all services bound to `127.0.0.1` — not exposed to the internet
- **Tenant isolation**: each tenant gets its own Postgres schema; `n8n_router` role has CRUD only within tenant schemas, SELECT-only on `global_registry`
- **NL2SQL sandboxing**: `n8n_nl2sql_ro` role has SELECT-only on contacts with `statement_timeout=3s`; generated SQL is validated (SELECT-only, single-statement, table allowlist) before execution
- **HTTP API**: mutations blocked on HTTP channel; optional `X-API-Key` auth via `HTTP_API_KEY` env var
- **Production**: add nginx/traefik to proxy only `/webhook/*` paths to n8n:5678, block UI access
