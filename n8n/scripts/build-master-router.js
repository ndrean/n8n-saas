#!/usr/bin/env node
'use strict';
const fs = require('fs');
const { createBuilder, src } = require('./lib/workflow-builder');

const { node, conn, write, uid } = createBuilder();

const CLASSIFICATION_PREAMBLE = JSON.stringify(
  fs.readFileSync('/prompts/master-classification.md', 'utf8').trim()
);

// ── Credentials ────────────────────────────────────────────────────────────
const PG_ROUTER = { postgres: { id: 'JAwz8BcESuFCZEfv', name: 'n8n router' } };
const TELEGRAM  = { telegramApi: { id: 'EH5l7joevsd9xcwW', name: 'Telegram account' } };

// ── Shared Execute Workflow input schema ────────────────────────────────────
const MODULE_INPUT_SCHEMA = [
  'mode', 'tenant_schema', 'chat_id', 'log_id', 'processed_text',
  'proposed_params', 'pending_log_id', 'callback_query_id',
  'workflow', 'action', 'params', 'channel',
].map(name => ({ id: name, displayName: name, type: 'string', required: false,
  defaultMatch: false, display: true, canBeUsedToMatch: true }));

// ── Shared SQL for token UPDATE + parameter pass-through ───────────────────
// Returns all fields needed by downstream nodes so nothing has to cross-reference
// Code: Parse Classification after this point.
function tokenUpdateQuery(additive = false) {
  const tokenSet = additive
    ? `prompt_tokens     = COALESCE(prompt_tokens, 0) + COALESCE($3::integer, 0),
      completion_tokens = COALESCE(completion_tokens, 0) + COALESCE($4::integer, 0),
      total_tokens      = COALESCE(total_tokens, 0) + COALESCE($5::integer, 0)`
    : `prompt_tokens     = $3,
      completion_tokens = $4,
      total_tokens      = $5`;
  return `WITH upd AS (
  UPDATE {{ $json.tenant_schema }}.execution_logs
  SET router_model      = $2,
      ${tokenSet}
  WHERE id = $1::uuid
  RETURNING id
)
SELECT
  upd.id       AS log_id,
  $6::text     AS workflow_id,
  $7::text     AS workflow,
  $8::text     AS action,
  $9::jsonb    AS params,
  $10::text    AS tenant_schema,
  $11::bigint  AS chat_id,
  $12::text    AS processed_text
FROM upd`;
}

const TOKEN_UPDATE_PARAMS = '={{ [$json.log_id, $json.model_used, $json.prompt_tokens, $json.completion_tokens, $json.total_tokens, $json.workflow_id, $json.workflow, $json.action, JSON.stringify($json.params || {}), $json.tenant_schema, $json.chat_id, $json.processed_text] }}';

// ── Telegram Trigger ────────────────────────────────────────────────────────
node('Telegram Trigger', 'n8n-nodes-base.telegramTrigger', 1.3, {
  updates: ['message', 'callback_query'],
  additionalFields: { download: true },
}, [-144, 1600], { webhookId: 'a1b2c3d4-e5f6-4789-abcd-ef0123456789' }, TELEGRAM);

node('IF: Is Callback Query?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: "={{ $json.callback_query ? 'callback' : 'message' }}",
      rightValue: 'callback', operator: { type: 'string', operation: 'notEquals' } }],
    combinator: 'and',
  }, options: {},
}, [160, 1600]);

// ── New message path ───────────────────────────────────────────────────────
node('SQL: Lookup Tenant', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "SELECT t.schema_name FROM global_registry.tenants t JOIN global_registry.user_mappings m ON t.tenant_id = m.tenant_id WHERE m.user_identifier = $1 AND t.is_active = TRUE LIMIT 1",
  options: { queryReplacement: "={{ [ $('Telegram Trigger').item.json.message.chat.id.toString() ] }}" },
}, [416, 1584], {}, PG_ROUTER);

node('IF: Tenant Found?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: '={{ $json.schema_name }}', rightValue: '',
      operator: { type: 'string', operation: 'empty', singleValue: true } }],
    combinator: 'and',
  }, options: {},
}, [608, 1584]);

node('Access Denied Message', 'n8n-nodes-base.telegram', 1.2, {
  chatId: "={{ $('Telegram Trigger').first().json.message.chat.id }}",
  text: '⚠️ Access Denied. Your account is not linked to any active business schema in our global registry. Please contact your system administrator.',
  additionalFields: {},
}, [1072, 1312], { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 }, TELEGRAM);

node('Is Input Audio?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: "={{ $('Telegram Trigger').first().json.message.voice ? 'audio' : 'text' }}",
      rightValue: 'audio', operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [896, 1600]);

node('GET Audio path', 'n8n-nodes-base.httpRequest', 4.4, {
  url: '={{ "https://api.telegram.org/bot" + $env.TELEGRAM_BOT_TOKEN + "/getFile" }}',
  sendQuery: true,
  queryParameters: { parameters: [{ name: 'file_id', value: "={{ $('Telegram Trigger').first().json.message.voice.file_id }}" }] },
  options: {},
}, [1232, 1488]);

node('Download File', 'n8n-nodes-base.httpRequest', 4.4, {
  url: '={{ "https://api.telegram.org/file/bot" + $env.TELEGRAM_BOT_TOKEN + "/" + $json.result.file_path }}',
  options: { response: { response: { responseFormat: 'file' } } },
}, [1408, 1488]);

node('Whisper Transcribe', 'n8n-nodes-base.httpRequest', 4.4, {
  method: 'POST',
  url: 'http://whisper_api:8000/v1/audio/transcriptions',
  sendBody: true,
  contentType: 'multipart-form-data',
  bodyParameters: { parameters: [{ parameterType: 'formBinaryData', name: 'file', inputDataFieldName: 'data' }] },
  options: {},
}, [1600, 1488]);

node('Normalize Input', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const triggerItem = $('Telegram Trigger').first().json;
  const message = triggerItem.message || {};
  const fromUser = message.from || {};
  const username = fromUser.username || '';
  const firstName = fromUser.first_name || '';
  const lastName = fromUser.last_name || '';
  const senderName = username ? `@${username}` : [firstName, lastName].filter(Boolean).join(' ') || 'Unknown User';
  let rawText = '';
  const currentInput = $input.first().json;
  if (currentInput.text) rawText = currentInput.text;
  else if (message.text) rawText = message.text;
  const chatId = message.chat?.id || null;
  if (chatId) $execution.customData.set('chat_id', String(chatId));
  return { json: {
    tenant_schema: $('SQL: Lookup Tenant').first().json.schema_name,
    triggered_by: senderName,
    chat_id: chatId,
    channel: message.voice ? 'voice' : 'text',
    processed_text: rawText,
    meta: { user_id: fromUser.id || null, first_name: firstName, last_name: lastName, language_code: fromUser.language_code || 'en' },
  } };
}) }, [1968, 1600]);

node('SQL: Log & Load Registry', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: 'WITH log AS (INSERT INTO {{ $json.tenant_schema }}.execution_logs (triggered_by, channel, raw_input) VALUES ($1, $2, $3) RETURNING id) SELECT log.id, $2::text AS channel, $4::text AS tenant_schema, $5::bigint AS chat_id, $3::text AS processed_text, (SELECT json_agg(r ORDER BY r.workflow_name, r.action) FROM (SELECT workflow_name, action, workflow_id, params_schema, prompt_hint FROM global_registry.module_registry WHERE active = true) r) AS registry FROM log',
  options: { queryReplacement: '={{ [$json.triggered_by, $json.channel, $json.processed_text, $json.tenant_schema, $json.chat_id] }}' },
}, [2192, 1600], {}, PG_ROUTER);

node('Code: Build Classification Prompt', 'n8n-nodes-base.code', 2, { jsCode:
  `const PREAMBLE = ${CLASSIFICATION_PREAMBLE};\n` + src(function () {
  const ctx     = $input.first().json;
  const rows    = ctx.registry || [];

  $execution.customData.set('log_id', ctx.id || '');
  $execution.customData.set('tenant_schema', ctx.tenant_schema || '');

  const byWorkflow = {};
  for (const r of rows) {
    if (!byWorkflow[r.workflow_name]) byWorkflow[r.workflow_name] = [];
    byWorkflow[r.workflow_name].push(r);
  }

  let caps = '';
  for (const [wf, actions] of Object.entries(byWorkflow)) {
    caps += '\nModule "' + wf + '":\n';
    for (const a of actions) {
      const schema = (typeof a.params_schema === 'string' ? JSON.parse(a.params_schema) : a.params_schema) || {};
      const fmtParam = f => typeof f === 'string' ? f : (f.name + (f.hint ? ' (' + f.hint + ')' : ''));
      const req = (schema.required || []).map(fmtParam).join(', ');
      const opt = (schema.optional || []).map(fmtParam).join(', ');
      caps += '  action "' + a.action + '"';
      if (req) caps += ' — required: ' + req;
      if (opt) caps += ' — optional: ' + opt;
      if (a.prompt_hint) caps += '\n  (' + a.prompt_hint + ')';
      caps += '\n';
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const systemPrompt = PREAMBLE.replace('{{TODAY}}', today).replace('{{CAPS}}', caps);

  const validWorkflows = [...new Set(rows.map(r => r.workflow_name)), 'help', 'none'];

  return [{ json: {
    system_prompt:    systemPrompt,
    user_message:     ctx.processed_text || '',
    valid_workflows:  validWorkflows,
    tenant_schema:    ctx.tenant_schema,
    chat_id:          ctx.chat_id,
    log_id:           ctx.id,
    processed_text:   ctx.processed_text,
  } }];
}) }, [2680, 1600]);

// ── Mistral small ──────────────────────────────────────────────────────────
node('HTTP: Classify (Mistral)', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST',
  url: '={{ $env.MISTRAL_HOST }}/v1/chat/completions',
  sendHeaders: true,
  headerParameters: { parameters: [
    { name: 'Authorization', value: '={{ "Bearer " + $env.MISTRAL_API_KEY }}' },
    { name: 'Content-Type',  value: 'application/json' },
  ]},
  sendBody: true,
  specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ model: $env.MISTRAL_MODEL, messages: [{ role: "system", content: $json.system_prompt }, { role: "user", content: $json.user_message }], response_format: { type: "json_object" }, temperature: 0 }) }}',
  options: {},
}, [2920, 1600], { continueOnFail: true });

node('IF: Mistral OK?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.choices }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [3160, 1480]);

// Ollama — infra fallback only; no usage field → tokens stay null
node('HTTP: Classify (Ollama)', 'n8n-nodes-base.httpRequest', 4.4, {
  method: 'POST',
  url: 'http://ollama:11434/v1/chat/completions',
  sendHeaders: true,
  headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
  sendBody: true,
  specifyBody: 'json',
  jsonBody: "={{ JSON.stringify({ model: 'qwen2.5:7b', messages: [{ role: 'system', content: $('Code: Build Classification Prompt').first().json.system_prompt }, { role: 'user', content: $('Code: Build Classification Prompt').first().json.user_message }], response_format: { type: 'json_object' }, temperature: 0 }) }}",
  options: {},
}, [3160, 1720]);

// ── Parse small-model output (Mistral or Ollama) ───────────────────────────
node('Code: Parse Classification', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const http     = $input.first().json;
  const ctx      = $('Code: Build Classification Prompt').first().json;
  const registry = $('SQL: Log & Load Registry').first().json.registry || [];
  const validWf  = ctx.valid_workflows || [];

  let parsed;
  try {
    parsed = JSON.parse(http.choices[0].message.content);
  } catch (e) {
    parsed = { workflow: 'none', action: 'none', params: {} };
  }

  let workflow = (parsed.workflow || 'none').toLowerCase();
  const action   = (parsed.action   || 'none').toLowerCase();
  const params   = parsed.params || {};

  if (!validWf.includes(workflow)) workflow = 'none';

  const reg = registry.find(r => r.workflow_name === workflow && r.action === action);

  // usage is absent on Ollama responses — null signals "local model, no billing"
  const usage = http.usage || null;

  return [{ json: {
    workflow, action, params,
    workflow_id:       reg ? reg.workflow_id : null,
    model_used:        http.model || null,
    prompt_tokens:     usage ? (usage.prompt_tokens     ?? null) : null,
    completion_tokens: usage ? (usage.completion_tokens ?? null) : null,
    total_tokens:      usage ? (usage.total_tokens      ?? null) : null,
    tenant_schema:     ctx.tenant_schema,
    chat_id:           ctx.chat_id,
    log_id:            ctx.log_id,
    processed_text:    ctx.processed_text,
  } }];
}) }, [3400, 1480]);

// Persist router_model + token counts; pass all fields through via RETURNING
node('SQL: Update Log Tokens', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: tokenUpdateQuery(false),
  options: { queryReplacement: TOKEN_UPDATE_PARAMS },
}, [3640, 1480], {}, PG_ROUTER);

node('IF: Workflow Found?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.workflow_id }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [3880, 1480]);

// ── Mistral large fallback ─────────────────────────────────────────────────
node('HTTP: Classify (Mistral Large)', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST',
  url: '={{ $env.MISTRAL_HOST }}/v1/chat/completions',
  sendHeaders: true,
  headerParameters: { parameters: [
    { name: 'Authorization', value: '={{ "Bearer " + $env.MISTRAL_API_KEY }}' },
    { name: 'Content-Type',  value: 'application/json' },
  ]},
  sendBody: true,
  specifyBody: 'json',
  jsonBody: "={{ JSON.stringify({ model: $env.MISTRAL_MODEL_LARGE, messages: [{ role: 'system', content: $('Code: Build Classification Prompt').first().json.system_prompt }, { role: 'user', content: $('Code: Build Classification Prompt').first().json.user_message }], response_format: { type: 'json_object' }, temperature: 0 }) }}",
  options: {},
}, [4120, 1680]);

node('Code: Parse Large Classification', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const http     = $input.first().json;
  const ctx      = $('Code: Build Classification Prompt').first().json;
  const registry = $('SQL: Log & Load Registry').first().json.registry || [];
  const validWf  = ctx.valid_workflows || [];

  let parsed;
  try {
    parsed = JSON.parse(http.choices[0].message.content);
  } catch (e) {
    parsed = { workflow: 'none', action: 'none', params: {} };
  }

  let workflow = (parsed.workflow || 'none').toLowerCase();
  const action   = (parsed.action   || 'none').toLowerCase();
  const params   = parsed.params || {};

  if (!validWf.includes(workflow)) workflow = 'none';

  const reg = registry.find(r => r.workflow_name === workflow && r.action === action);

  const usage = http.usage || null;

  return [{ json: {
    workflow, action, params,
    workflow_id:       reg ? reg.workflow_id : null,
    model_used:        http.model || null,
    prompt_tokens:     usage ? (usage.prompt_tokens     ?? null) : null,
    completion_tokens: usage ? (usage.completion_tokens ?? null) : null,
    total_tokens:      usage ? (usage.total_tokens      ?? null) : null,
    tenant_schema:     ctx.tenant_schema,
    chat_id:           ctx.chat_id,
    log_id:            ctx.log_id,
    processed_text:    ctx.processed_text,
  } }];
}) }, [4360, 1680]);

// Additive update — large model tokens accumulate on top of small model tokens
node('SQL: Update Log Tokens (Large)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: tokenUpdateQuery(true),
  options: { queryReplacement: TOKEN_UPDATE_PARAMS },
}, [4600, 1680], {}, PG_ROUTER);

node('IF: Large Found?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.workflow_id }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [4840, 1680]);

// ── Dynamic dispatch ───────────────────────────────────────────────────────
node('Execute Workflow: Dynamic Module', 'n8n-nodes-base.executeWorkflow', 1.2, {
  source: 'database',
  workflowId: { __rl: true, value: '={{ $json.workflow_id }}', mode: 'id' },
  workflowInputs: {
    mappingMode: 'defineBelow',
    value: {
      mode:            'new_message',
      workflow:        '={{ $json.workflow }}',
      action:          '={{ $json.action }}',
      params:          '={{ JSON.stringify($json.params) }}',
      tenant_schema:   "={{ $('SQL: Log & Load Registry').first().json.tenant_schema }}",
      chat_id:         "={{ $('SQL: Log & Load Registry').first().json.chat_id }}",
      log_id:          "={{ $('SQL: Log & Load Registry').first().json.id }}",
      processed_text:  "={{ $('SQL: Log & Load Registry').first().json.processed_text }}",
      proposed_params: '', pending_log_id: '', callback_query_id: '',
      channel:         "={{ $('SQL: Log & Load Registry').first().json.channel }}",
    },
    matchingColumns: [], schema: MODULE_INPUT_SCHEMA,
    attemptToConvertTypes: true, convertFieldsToString: true,
  },
  options: {},
}, [5080, 1480]);

node('Code: Build None Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: {
    output: "Je n'ai pas compris votre demande. Essayez par exemple : « cherche Marie », « ajoute une tâche », « combien de contacts ? ».\n\nTapez « aide » pour voir ce que je sais faire.",
    action: 'none', routing_path: 'deterministic',
    log_id: j.log_id, chat_id: j.chat_id, skip_finalize: false,
  } }];
}) }, [5080, 1720]);

// ── Help ──────────────────────────────────────────────────────────────────
node('IF: Is Help?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ $json.workflow }}', rightValue: 'help',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [3640, 1320]);

node('Code: Build Help Prompt', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j        = $input.first().json;
  const registry = $('SQL: Log & Load Registry').first().json.registry || [];

  const byWorkflow = {};
  for (const r of registry) {
    if (!byWorkflow[r.workflow_name]) byWorkflow[r.workflow_name] = [];
    byWorkflow[r.workflow_name].push(r);
  }

  const moduleLabels = { contacts: 'Contacts', todos: 'Tâches', data: 'Export de données' };
  const actionLabels = {
    search: 'Rechercher', count: 'Compter', create: 'Créer', update: 'Modifier',
    delete: 'Supprimer', list: 'Lister', complete: 'Marquer comme fait', dump: 'Exporter',
  };

  let caps = '';
  for (const [wf, actions] of Object.entries(byWorkflow)) {
    const label = moduleLabels[wf] || wf;
    caps += '\n' + label + ' :\n';
    for (const a of actions) {
      const fmtParam = f => typeof f === 'string' ? f : (f.name + (f.hint ? ' (' + f.hint + ')' : ''));
      const schema = (typeof a.params_schema === 'string' ? JSON.parse(a.params_schema) : a.params_schema) || {};
      const fields = [...(schema.required || []), ...(schema.optional || [])].map(fmtParam).join(', ');
      caps += '  - ' + (actionLabels[a.action] || a.action);
      if (fields) caps += ' [paramètres : ' + fields + ']';
      caps += '\n';
    }
  }

  const channel = $('SQL: Log & Load Registry').first().json.channel || 'text';
  const isApi = channel === 'api';

  const formatRule = isApi
    ? "FORMATAGE : markdown autorisé (titres ##, gras, listes, etc.)."
    : "FORMATAGE : texte brut uniquement. Pas de markdown (pas de #, *, **, ```, etc.). " +
      "Utilise des tirets (-) pour les listes et des guillemets « » pour les exemples de commandes.";

  const systemPrompt =
    "Tu es l'assistant d'un CRM francophone. Réponds à la question de l'utilisateur en te basant " +
    "UNIQUEMENT sur les capacités listées ci-dessous. Ne mentionne AUCUNE fonctionnalité absente de cette liste. " +
    "Réponds en français, de façon concise et utile. Si la question porte sur une action précise, " +
    "donne un exemple de formulation que l'utilisateur peut envoyer directement.\n\n" +
    formatRule + "\n\n" +
    "Capacités du système :" + caps;

  return [{ json: {
    help_system_prompt: systemPrompt,
    user_message: j.processed_text || '',
    log_id: j.log_id, chat_id: j.chat_id,
  } }];
}) }, [3880, 1200]);

node('HTTP: Help (Mistral)', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST',
  url: '={{ $env.MISTRAL_HOST }}/v1/chat/completions',
  sendHeaders: true,
  headerParameters: { parameters: [
    { name: 'Authorization', value: '={{ "Bearer " + $env.MISTRAL_API_KEY }}' },
    { name: 'Content-Type',  value: 'application/json' },
  ]},
  sendBody: true,
  specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ model: $env.MISTRAL_MODEL, messages: [{ role: "system", content: $json.help_system_prompt }, { role: "user", content: $json.user_message }], temperature: 0.3 }) }}',
  options: {},
}, [4120, 1200]);

node('Code: Parse Help Response', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const http = $input.first().json;
  const ctx  = $('Code: Build Help Prompt').first().json;

  let text;
  try {
    text = http.choices[0].message.content.trim();
  } catch (e) {
    text = "Je n'ai pas pu générer l'aide. Tapez « aide » pour réessayer.";
  }

  return [{ json: {
    output: text, action: 'help', routing_path: 'help',
    log_id: ctx.log_id, chat_id: ctx.chat_id, skip_finalize: false,
  } }];
}) }, [4360, 1200]);

// ── Reply path ─────────────────────────────────────────────────────────────
// ── HTTP webhook path ──────────────────────────────────────────────────────
// Shares everything from SQL: Log & Load Registry onwards with the Telegram path.
// Port 5678 stays bound to 127.0.0.1 (see docker-compose.yml). For production,
// put nginx in front and allow only /webhook/* through.
node('Webhook Trigger', 'n8n-nodes-base.webhook', 1, {
  httpMethod: 'POST',
  path: 'crm-api',
  responseMode: 'responseNode',
  options: {},
}, [-144, 1100], { webhookId: 'c3d4e5f6-a7b8-4901-cdef-012345678901' });

node('Code: Validate Request (HTTP)', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const req    = $input.first().json;
  const body   = req.body   || {};
  const userId = String(body.user_id || '').trim();
  const text   = String(body.text   || '').trim();
  if (!userId) throw new Error('Missing required field: user_id');
  if (!text)   throw new Error('Missing required field: text');
  const apiKey = $env.HTTP_API_KEY || '';
  if (apiKey) {
    const provided = String((req.headers || {})['x-api-key'] || '');
    if (provided !== apiKey) throw new Error('Unauthorized: missing or invalid X-API-Key header');
  }
  return [{ json: { user_id: userId, text } }];
}) }, [160, 1100]);

node('SQL: Lookup Tenant (HTTP)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  // COALESCE guarantees exactly one row: schema_name='' when user not mapped
  query: "SELECT COALESCE((SELECT t.schema_name FROM global_registry.tenants t JOIN global_registry.user_mappings m ON t.tenant_id = m.tenant_id WHERE m.user_identifier = $1 AND t.is_active = TRUE LIMIT 1), '') AS schema_name",
  options: { queryReplacement: '={{ [ $json.user_id ] }}' },
}, [416, 1100], {}, PG_ROUTER);

node('IF: Tenant Found? (HTTP)', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.schema_name }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [608, 1100]);

node('Respond: No Tenant', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: '={{ JSON.stringify({ error: "No active tenant linked to this user_id." }) }}',
  options: { responseCode: 403 },
}, [800, 940]);

node('Code: Normalize HTTP Input', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const validated = $('Code: Validate Request (HTTP)').first().json;
  const tenant    = $input.first().json;
  const numericId = parseInt(validated.user_id, 10);
  return [{ json: {
    tenant_schema:  tenant.schema_name,
    triggered_by:   'api:' + validated.user_id,
    chat_id:        isNaN(numericId) ? 0 : numericId,
    channel:        'api',
    processed_text: validated.text,
  } }];
}) }, [1968, 1100]);

// ── Write result back to execution_logs (pass-through via RETURNING) ────────
node('SQL: Finalize Log', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $('SQL: Log & Load Registry').first().json.tenant_schema }}.execution_logs\nSET output = $2, action = CASE WHEN $3 = 'pending' THEN action ELSE COALESCE(NULLIF($3,''), action) END, routing_path = COALESCE(NULLIF($4,''), routing_path),\n    module = COALESCE(NULLIF($5,''), module), completed_at = CASE WHEN $3 = 'pending' THEN NULL ELSE NOW() END\nWHERE id = $1::uuid\nRETURNING $2 AS output, action, routing_path, $6::text AS log_id, $7::bigint AS chat_id, $8::boolean AS skip_finalize, $9::text AS pending_id",
  options: { queryReplacement: "={{ [$json.log_id, $json.output || '', $json.action || '', $json.routing_path || '', $json.workflow || $json.action || '', $json.log_id, $json.chat_id, $json.skip_finalize || false, $json.pending_id || ''] }}" },
}, [5320, 1580], { continueOnFail: true }, PG_ROUTER);

// ── API response (for HTTP path) vs Telegram reply (for Telegram path) ────
node('IF: Is API Channel?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: "={{ $('SQL: Log & Load Registry').first().json.channel }}",
      rightValue: 'api', operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [5320, 1480]);

node('Respond to Webhook', 'n8n-nodes-base.respondToWebhook', 1.1, {
  respondWith: 'json',
  responseBody: '={{ JSON.stringify(Object.assign({ output: $json.output, action: $json.action, routing_path: $json.routing_path }, $json.pending_id ? { pending_id: $json.pending_id } : {})) }}',
  options: {},
}, [5560, 1320]);

node('IF: Skip Finalize?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: 'm1a2b3c4-0002-4aaa-9aaa-000000000002',
      leftValue: '={{ $json.skip_finalize }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [5560, 1580]);

node('Execute Workflow: Finalize & Reply', 'n8n-nodes-base.executeWorkflow', 1.2, {
  source: 'database',
  workflowId: { __rl: true, value: 'f1nAndRep1yCRM7q', mode: 'list', cachedResultName: 'Sub: Finalize & Reply' },
  workflowInputs: {
    mappingMode: 'defineBelow',
    value: {
      tenant_schema: "={{ $('SQL: Log & Load Registry').first().json.tenant_schema }}",
      log_id:        "={{ $('SQL: Log & Load Registry').first().json.id }}",
      action:        '={{ $json.action }}',
      output:        '={{ $json.output }}',
      routing_path:  '={{ $json.routing_path }}',
      chat_id:       "={{ $('SQL: Log & Load Registry').first().json.chat_id }}",
    },
    matchingColumns: [], schema: [],
    attemptToConvertTypes: true, convertFieldsToString: true,
  },
  options: {},
}, [5800, 1480]);

// ── HTTP Confirm endpoint ──────────────────────────────────────────────────
node('Webhook: Confirm', 'n8n-nodes-base.webhook', 1, {
  httpMethod: 'POST',
  path: 'crm-confirm',
  responseMode: 'lastNode',
  options: {},
}, [100, 2400], { webhookId: 'c0nf1rm-4a5b-6c7d-8e9f-012345678901' });

node('Code: Parse HTTP Confirm', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const req = $input.first().json;
  const body = req.body || {};
  const userId = String(body.user_id || '').trim();
  const pendingId = String(body.pending_id || '').trim();
  const decision = String(body.decision || '').trim();

  if (!userId || !pendingId || !decision) {
    throw new Error('Missing required fields: user_id, pending_id, decision (confirm/reject)');
  }

  return [{ json: { decision, pending_id: pendingId, chat_id: userId, channel: 'api' } }];
}) }, [320, 2400]);

// ── Telegram Callback path ────────────────────────────────────────────────
node('Code: Parse Callback', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const cb = $('Telegram Trigger').first().json.callback_query;
  const [decision, pending_id] = (cb.data || '').split(':');
  return [{ json: { decision, pending_id, chat_id: cb.from.id, callback_query_id: cb.id, channel: 'text' } }];
}) }, [384, 2048]);

node('SQL: Lookup Tenant (Callback)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "SELECT t.schema_name, $1::bigint AS chat_id, $2::text AS pending_id, $3::text AS decision, $4::text AS callback_query_id, $5::text AS channel FROM global_registry.tenants t JOIN global_registry.user_mappings m ON t.tenant_id = m.tenant_id WHERE m.user_identifier = $1 AND t.is_active = TRUE LIMIT 1",
  options: { queryReplacement: '={{ [ $json.chat_id.toString(), $json.pending_id, $json.decision, $json.callback_query_id || "", $json.channel || "text" ] }}' },
}, [576, 2048], {}, PG_ROUTER);

node('SQL: Fetch Pending Action', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "SELECT id, action, proposed_params, status, module, workflow_id, $2::text AS schema_name, $3::bigint AS chat_id, $4::text AS decision, $5::text AS callback_query_id, $6::text AS channel FROM {{ $json.schema_name }}.execution_logs WHERE id = $1::uuid LIMIT 1",
  options: { queryReplacement: '={{ [ $json.pending_id, $json.schema_name, $json.chat_id, $json.decision, $json.callback_query_id, $json.channel ] }}' },
}, [784, 2048], {}, PG_ROUTER);

node('IF: Can Execute?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: "={{ $json.status === 'pending' && $json.decision === 'confirm' }}",
      rightValue: true, operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [992, 2048]);

node('IF: Callback Workflow Found?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.workflow_id }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1200, 1936]);

node('Execute Workflow: Dynamic Resume', 'n8n-nodes-base.executeWorkflow', 1.2, {
  source: 'database',
  workflowId: { __rl: true, value: '={{ $json.workflow_id }}', mode: 'id' },
  workflowInputs: {
    mappingMode: 'defineBelow',
    value: {
      mode:             'resume_pending',
      workflow:         '', action: '', params: '',
      tenant_schema:    '={{ $json.schema_name }}',
      chat_id:          '={{ $json.chat_id }}',
      log_id:           '',
      processed_text:   '',
      proposed_params:  '={{ JSON.stringify($json.proposed_params) }}',
      pending_log_id:   '={{ $json.id }}',
      callback_query_id:'={{ $json.callback_query_id }}',
    },
    matchingColumns: [], schema: MODULE_INPUT_SCHEMA,
    attemptToConvertTypes: true, convertFieldsToString: true,
  },
  options: {},
}, [1440, 1888]);

node('Code: Unsupported Module Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: {
    output: 'Module non reconnu pour l\'action "' + (j.action || '') + '". Veuillez réessayer.',
    chat_id: j.chat_id, callback_query_id: j.callback_query_id,
  } }];
}) }, [1440, 2048]);

node('Code: Build Non-Execute Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  let newStatus = row.status, text;
  if (row.status !== 'pending') {
    text = 'Cette action a déjà été traitée ou a expiré.'; newStatus = 'expired';
  } else {
    text = 'Action annulée.'; newStatus = 'rejected';
  }
  return [{ json: { output: text, new_status: newStatus, pending_log_id: row.id, tenant_schema: row.schema_name, chat_id: row.chat_id, callback_query_id: row.callback_query_id } }];
}) }, [1200, 2128]);

node('SQL: Finalize Pending (Non-Execute)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "WITH upd AS (UPDATE {{ $json.tenant_schema }}.execution_logs SET status = $2, summary = $3 WHERE id = $1::uuid AND status = 'pending' RETURNING id) SELECT $4::bigint AS chat_id, $5::text AS callback_query_id, $3 AS output FROM upd",
  options: { queryReplacement: '={{ [ $json.pending_log_id, $json.new_status, $json.output, $json.chat_id, $json.callback_query_id ] }}' },
}, [1440, 2250], {}, PG_ROUTER);

node('Code: Prepare Callback Reply', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const pending = $('SQL: Fetch Pending Action').first().json;
  return [{ json: {
    chat_id:           j.chat_id           || pending.chat_id,
    output:            j.output            || '',
    action:            j.action            || pending.action || '',
    callback_query_id: j.callback_query_id || pending.callback_query_id || '',
    channel:           pending.channel     || 'text',
  } }];
}) }, [1700, 2048]);

node('IF: Callback Is API?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ $json.channel }}', rightValue: 'api',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1920, 2048]);

node('Code: Confirm API Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: { output: j.output, action: j.action } }];
}) }, [2140, 1948]);

node('HTTP: Send Callback Result', 'n8n-nodes-base.httpRequest', 4.4, {
  method: 'POST',
  url: '={{ "https://api.telegram.org/bot" + $env.TELEGRAM_BOT_TOKEN + "/sendMessage" }}',
  sendBody: true, specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ chat_id: $json.chat_id, text: $json.output }) }}',
  options: {},
}, [2140, 2148], { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });

node('HTTP: Answer Callback Query', 'n8n-nodes-base.httpRequest', 4.4, {
  method: 'POST',
  url: '={{ "https://api.telegram.org/bot" + $env.TELEGRAM_BOT_TOKEN + "/answerCallbackQuery" }}',
  sendBody: true, specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ callback_query_id: $json.callback_query_id }) }}',
  options: {},
}, [2140, 2348]);

// ── Connections ────────────────────────────────────────────────────────────
// HTTP path
conn('Webhook Trigger',                'Code: Validate Request (HTTP)');
conn('Code: Validate Request (HTTP)',   'SQL: Lookup Tenant (HTTP)');
conn('SQL: Lookup Tenant (HTTP)',       'IF: Tenant Found? (HTTP)');
conn('IF: Tenant Found? (HTTP)',        'Code: Normalize HTTP Input',  0); // TRUE = schema found → proceed
conn('IF: Tenant Found? (HTTP)',        'Respond: No Tenant',          1); // FALSE = not found → deny
conn('Code: Normalize HTTP Input',      'SQL: Log & Load Registry');

// Telegram path
conn('Telegram Trigger',          'IF: Is Callback Query?');
conn('IF: Is Callback Query?',    'SQL: Lookup Tenant',   0);
conn('IF: Is Callback Query?',    'Code: Parse Callback', 1);

conn('SQL: Lookup Tenant',          'IF: Tenant Found?');
conn('IF: Tenant Found?',           'Access Denied Message',  0);
conn('IF: Tenant Found?',           'Is Input Audio?',        1);
conn('Is Input Audio?',             'GET Audio path',         0);
conn('Is Input Audio?',             'Normalize Input',        1);
conn('GET Audio path',              'Download File');
conn('Download File',               'Whisper Transcribe');
conn('Whisper Transcribe',          'Normalize Input');
conn('Normalize Input',             'SQL: Log & Load Registry');
conn('SQL: Log & Load Registry',    'Code: Build Classification Prompt');
conn('Code: Build Classification Prompt', 'HTTP: Classify (Mistral)');
conn('HTTP: Classify (Mistral)',    'IF: Mistral OK?');
conn('IF: Mistral OK?',            'Code: Parse Classification',    0); // TRUE
conn('IF: Mistral OK?',            'HTTP: Classify (Ollama)',       1); // FALSE
conn('HTTP: Classify (Ollama)',    'Code: Parse Classification');
conn('Code: Parse Classification', 'SQL: Update Log Tokens');
conn('SQL: Update Log Tokens',     'IF: Is Help?');
conn('IF: Is Help?',               'Code: Build Help Prompt',      0); // TRUE = help
conn('IF: Is Help?',               'IF: Workflow Found?',          1); // FALSE = continue
conn('Code: Build Help Prompt',    'HTTP: Help (Mistral)');
conn('HTTP: Help (Mistral)',       'Code: Parse Help Response');
conn('Code: Parse Help Response',  'SQL: Finalize Log');
conn('IF: Workflow Found?',        'Execute Workflow: Dynamic Module',  0); // found → dispatch
conn('IF: Workflow Found?',        'HTTP: Classify (Mistral Large)',    1); // escalate
conn('HTTP: Classify (Mistral Large)',   'Code: Parse Large Classification');
conn('Code: Parse Large Classification', 'SQL: Update Log Tokens (Large)');
conn('SQL: Update Log Tokens (Large)',   'IF: Large Found?');
conn('IF: Large Found?',           'Execute Workflow: Dynamic Module',  0); // found → dispatch
conn('IF: Large Found?',           'Code: Build None Message',         1); // give up
conn('Execute Workflow: Dynamic Module', 'SQL: Finalize Log');
conn('Code: Build None Message',         'SQL: Finalize Log');
conn('SQL: Finalize Log',                'IF: Is API Channel?');
conn('IF: Is API Channel?',             'Respond to Webhook',                   0); // TRUE = api
conn('IF: Is API Channel?',             'IF: Skip Finalize?',                   1); // FALSE = telegram
conn('IF: Skip Finalize?',              'Execute Workflow: Finalize & Reply',   1);

// HTTP confirm path
conn('Webhook: Confirm',               'Code: Parse HTTP Confirm');
conn('Code: Parse HTTP Confirm',       'SQL: Lookup Tenant (Callback)');

// Telegram callback path
conn('Code: Parse Callback',           'SQL: Lookup Tenant (Callback)');

// Shared callback/confirm handling
conn('SQL: Lookup Tenant (Callback)',   'SQL: Fetch Pending Action');
conn('SQL: Fetch Pending Action',       'IF: Can Execute?');
conn('IF: Can Execute?',               'IF: Callback Workflow Found?',     0);
conn('IF: Can Execute?',               'Code: Build Non-Execute Message',  1);
conn('IF: Callback Workflow Found?',   'Execute Workflow: Dynamic Resume', 0);
conn('IF: Callback Workflow Found?',   'Code: Unsupported Module Message', 1);
conn('Execute Workflow: Dynamic Resume',  'Code: Prepare Callback Reply');
conn('Code: Unsupported Module Message',  'Code: Prepare Callback Reply');
conn('Code: Build Non-Execute Message',   'SQL: Finalize Pending (Non-Execute)');
conn('SQL: Finalize Pending (Non-Execute)', 'Code: Prepare Callback Reply');
conn('Code: Prepare Callback Reply',    'IF: Callback Is API?');
conn('IF: Callback Is API?',            'Code: Confirm API Result',        0); // API → JSON response (lastNode mode)
conn('IF: Callback Is API?',            'HTTP: Send Callback Result',      1); // Telegram → send message
conn('HTTP: Send Callback Result',      'HTTP: Answer Callback Query');

// ── Emit ───────────────────────────────────────────────────────────────────
write('mAst3rIngestCRM01', 'Master: Ingest & Route', '/workflows/master-router.json', {
  errorWorkflow: 'eH4nd1erCRM7x2Qp',
});
