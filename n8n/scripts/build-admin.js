#!/usr/bin/env node
'use strict';
const { createBuilder, src } = require('./lib/workflow-builder');

const { node, conn, write, uid } = createBuilder();

const PG_ROUTER = { postgres: { id: 'JAwz8BcESuFCZEfv', name: 'n8n router' } };

// ── Helper: auth check (reused by both endpoints) ────────────────────────
function authCheck(name, pos) {
  return node(name, 'n8n-nodes-base.code', 2, { jsCode: src(function () {
    const req = $input.first().json;
    const authHeader = (req.headers?.authorization || '').trim();
    const expectedToken = ($env.ADMIN_TOKEN || '').trim();

    if (!expectedToken) return [{ json: { error: 'ADMIN_TOKEN env var not configured on server.' } }];
    if (!authHeader) return [{ json: { error: 'Missing Authorization header.' } }];

    const token = authHeader.replace(/^bearer\s+/i, '').trim();
    if (token !== expectedToken) return [{ json: { error: 'Invalid bearer token.' } }];

    return [{ json: { ...(req.body || {}), _auth: true } }];
  }) }, pos);
}

// ═══════════════════════════════════════════════════════════════════════════
// PROVISION ENDPOINT: POST /webhook/admin-provision
// ═══════════════════════════════════════════════════════════════════════════
node('Webhook: Provision', 'n8n-nodes-base.webhook', 1, {
  httpMethod: 'POST',
  path: 'admin-provision',
  responseMode: 'responseNode',
  options: {},
}, [100, 300], { webhookId: 'adm1n-pr0v-4a5b-6c7d-8e9f01234567' });

authCheck('Code: Auth (Provision)', [320, 300]);

node('Code: Validate Provision', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const b = $input.first().json;
  if (b.error) return [{ json: b }];

  const tenant_id = String(b.tenant_id || '').trim();
  const company_name = String(b.company_name || '').trim();
  const user_identifier = String(b.telegram_chat_id || b.user_identifier || '').trim();

  if (!tenant_id) return [{ json: { error: 'Missing required field: tenant_id' } }];
  if (!company_name) return [{ json: { error: 'Missing required field: company_name' } }];
  if (!user_identifier) return [{ json: { error: 'Missing required field: telegram_chat_id or user_identifier' } }];

  return [{ json: { tenant_id, company_name, user_identifier } }];
}) }, [540, 300]);

node('IF: Provision Valid?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !$json.error }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [760, 300]);

node('Respond: Provision Error', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: '={{ JSON.stringify({ success: false, error: $json.error }) }}',
  options: { responseCode: 400 },
}, [760, 500]);

node('SQL: Provision Tenant', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: 'SELECT global_registry.provision_new_tenant($1, $2) AS schema_name',
  options: { queryReplacement: "={{ [$json.tenant_id, $json.company_name] }}" },
}, [980, 300], { continueOnFail: true }, PG_ROUTER);

node('IF: Provisioned?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.schema_name }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1200, 300]);

node('Respond: Provision Failed', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: '={{ JSON.stringify({ success: false, error: "Provisioning failed. Tenant may already exist." }) }}',
  options: { responseCode: 409 },
}, [1200, 500]);

node('SQL: Map User', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "INSERT INTO global_registry.user_mappings (tenant_id, user_identifier)\nVALUES ($1, $2)\nON CONFLICT (user_identifier) DO UPDATE SET tenant_id = $1\nRETURNING id, tenant_id, user_identifier",
  options: { queryReplacement: "={{ [$('Code: Validate Provision').first().json.tenant_id, $('Code: Validate Provision').first().json.user_identifier] }}" },
}, [1420, 300], {}, PG_ROUTER);

node('Respond: Provision OK', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: "={{ JSON.stringify({ success: true, schema_name: $('SQL: Provision Tenant').first().json.schema_name, tenant_id: $json.tenant_id, user_identifier: $json.user_identifier }) }}",
  options: {},
}, [1640, 300]);

// ═══════════════════════════════════════════════════════════════════════════
// TENANT TOGGLE ENDPOINT: POST /webhook/admin-tenant-toggle
// ═══════════════════════════════════════════════════════════════════════════
node('Webhook: Toggle', 'n8n-nodes-base.webhook', 1, {
  httpMethod: 'POST',
  path: 'admin-tenant-toggle',
  responseMode: 'responseNode',
  options: {},
}, [100, 800], { webhookId: 'adm1n-t0gl-4a5b-6c7d-8e9f01234567' });

authCheck('Code: Auth (Toggle)', [320, 800]);

node('Code: Validate Toggle', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const b = $input.first().json;
  if (b.error) return [{ json: b }];

  const tenant_id = String(b.tenant_id || '').trim();
  if (!tenant_id) return [{ json: { error: 'Missing required field: tenant_id' } }];

  const active = b.active !== undefined ? Boolean(b.active) : undefined;
  if (active === undefined) return [{ json: { error: 'Missing required field: active (true/false)' } }];

  return [{ json: { tenant_id, active } }];
}) }, [540, 800]);

node('IF: Toggle Valid?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !$json.error }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [760, 800]);

node('Respond: Toggle Error', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: '={{ JSON.stringify({ success: false, error: $json.error }) }}',
  options: { responseCode: 400 },
}, [760, 1000]);

node('SQL: Toggle Tenant', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE global_registry.tenants SET is_active = $2, updated_at = NOW() WHERE tenant_id = $1 RETURNING tenant_id, company_name, is_active",
  options: { queryReplacement: '={{ [$json.tenant_id, $json.active] }}' },
}, [980, 800], { alwaysOutputData: true }, PG_ROUTER);

node('Code: Build Toggle Response', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  if (!row.tenant_id) {
    return [{ json: { success: false, error: 'Tenant not found.' } }];
  }
  return [{ json: {
    success: true,
    tenant_id: row.tenant_id,
    company_name: row.company_name,
    is_active: row.is_active,
  } }];
}) }, [1200, 800]);

node('Respond: Toggle OK', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: '={{ JSON.stringify($json) }}',
  options: {},
}, [1420, 800]);

// ── Connections: Provision ─────────────────────────────────────────────────
conn('Webhook: Provision',        'Code: Auth (Provision)');
conn('Code: Auth (Provision)',    'Code: Validate Provision');
conn('Code: Validate Provision',  'IF: Provision Valid?');
conn('IF: Provision Valid?',      'SQL: Provision Tenant',       0);
conn('IF: Provision Valid?',      'Respond: Provision Error',    1);
conn('SQL: Provision Tenant',     'IF: Provisioned?');
conn('IF: Provisioned?',          'SQL: Map User',               0);
conn('IF: Provisioned?',          'Respond: Provision Failed',   1);
conn('SQL: Map User',             'Respond: Provision OK');

// ── Connections: Toggle ────────────────────────────────────────────────────
conn('Webhook: Toggle',           'Code: Auth (Toggle)');
conn('Code: Auth (Toggle)',       'Code: Validate Toggle');
conn('Code: Validate Toggle',    'IF: Toggle Valid?');
conn('IF: Toggle Valid?',         'SQL: Toggle Tenant',          0);
conn('IF: Toggle Valid?',         'Respond: Toggle Error',       1);
conn('SQL: Toggle Tenant',        'Code: Build Toggle Response');
conn('Code: Build Toggle Response', 'Respond: Toggle OK');

// ── Emit ───────────────────────────────────────────────────────────────────
write('adm1nPr0vCRM7q01', 'admin-provision', '/workflows/admin-provision.json', {
  errorWorkflow: 'eH4nd1erCRM7x2Qp',
});
