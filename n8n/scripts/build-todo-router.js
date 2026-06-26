#!/usr/bin/env node
'use strict';
const { createBuilder, src } = require('./lib/workflow-builder');

const { node, conn, switchCond, switchCondNum, write, uid } = createBuilder();

const WORKFLOW_ID = 't0d0R0ut3rCRM7q1';

// ── Credentials ────────────────────────────────────────────────────────────
const PG_ROUTER = { postgres: { id: 'JAwz8BcESuFCZEfv', name: 'n8n router' } };

// ── Trigger ────────────────────────────────────────────────────────────────
node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, {
  workflowInputs: { values: [
    { name: 'mode' }, { name: 'tenant_schema' }, { name: 'chat_id' },
    { name: 'log_id' }, { name: 'processed_text' }, { name: 'proposed_params' },
    { name: 'pending_log_id' }, { name: 'callback_query_id' },
    { name: 'workflow' }, { name: 'action' }, { name: 'params' }, { name: 'channel' },
  ]},
}, [400, 400]);

node('IF: Mode Is Resume Pending?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ $json.mode }}', rightValue: 'resume_pending',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  },
  options: {},
}, [620, 400]);

// ── Resume pending (confirmed update) ─────────────────────────────────────
node('Code: Prepare Execution from Pending', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const trigger = $input.first().json;
  let p = trigger.proposed_params;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = {}; } }
  p = p || {};
  return [{ json: {
    tenant_schema:     trigger.tenant_schema,
    todo_id:           p.todo_id,
    new_subject:       p.new_subject || '',
    new_due_date:      p.new_due_date || '',
    action:            p.action,
    pending_log_id:    trigger.pending_log_id,
    chat_id:           trigger.chat_id,
    callback_query_id: trigger.callback_query_id,
  } }];
}) }, [820, 100]);

node('SQL: Execute Update', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $json.tenant_schema }}.todos\nSET subject  = COALESCE(NULLIF(TRIM($2), ''), subject),\n    due_date = COALESCE(NULLIF(TRIM($3), '')::date, due_date)\nWHERE id = $1::integer\nRETURNING id, subject, due_date;",
  options: { queryReplacement: "={{ [ $json.todo_id, $json.new_subject || '', $json.new_due_date || '' ] }}" },
}, [1040, 0], {}, PG_ROUTER);

node('Code: Update Success Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  const parts = [`"${row.subject}" (ID ${row.id})`];
  if (row.due_date) parts.push(`échéance : ${row.due_date}`);
  return [{ json: { output: `Tâche modifiée : ${parts.join(', ')}.` } }];
}) }, [1260, 0]);

node('SQL: Finalize Pending (Confirmed)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $('Code: Prepare Execution from Pending').first().json.tenant_schema }}.execution_logs\nSET status = 'confirmed', summary = $2\nWHERE id = $1::uuid\nRETURNING id, $2 AS output, $3::bigint AS chat_id, NULLIF($4,'')::bigint AS callback_query_id;",
  options: { queryReplacement: "={{ [ $('Code: Prepare Execution from Pending').first().json.pending_log_id, $json.output, $('Code: Prepare Execution from Pending').first().json.chat_id, $('Code: Prepare Execution from Pending').first().json.callback_query_id ] }}" },
}, [1480, 0], {}, PG_ROUTER);

node('Code: Build Confirmed Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: {
    output: j.output, action: 'update', routing_path: 'deterministic',
    log_id: j.id, chat_id: j.chat_id, skip_finalize: false,
    callback_query_id: j.callback_query_id,
  } }];
}) }, [1700, 0]);

// ── Unpack params from master router ──────────────────────────────────────
node('Code: Parse Classification Input', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  let params = input.params;
  if (typeof params === 'string') {
    try { params = JSON.parse(params); } catch(e) { params = {}; }
  }
  params = params || {};

  const rawId = params.explicit_id;
  const explicit_id = (rawId !== null && rawId !== undefined && rawId !== '' && !isNaN(parseInt(rawId, 10)))
    ? parseInt(rawId, 10) : null;

  return [{ json: {
    action:         input.action        || 'none',
    subject:        params.subject      || '',
    due_date:       params.due_date     || '',
    explicit_id,
    filter_status:  params.filter_status || '',
    new_subject:    params.new_subject   || '',
    new_due_date:   params.new_due_date  || '',
    tenant_schema:  input.tenant_schema,
    chat_id:        input.chat_id,
    log_id:         input.log_id || null,
    processed_text: input.processed_text,
  } }];
}) }, [820, 500]);

node('Switch: Route by Action', 'n8n-nodes-base.switch', 3.2, {
  rules: { values: [
    { ...switchCond('={{ $json.action }}', 'create'),   renameOutput: true, outputKey: 'Create'   },
    { ...switchCond('={{ $json.action }}', 'complete'), renameOutput: true, outputKey: 'Complete' },
    { ...switchCond('={{ $json.action }}', 'list'),     renameOutput: true, outputKey: 'List'     },
    { ...switchCond('={{ $json.action }}', 'delete'),   renameOutput: true, outputKey: 'Delete'   },
    { ...switchCond('={{ $json.action }}', 'update'),   renameOutput: true, outputKey: 'Update'   },
    { ...switchCond('={{ $json.action }}', 'none'),     renameOutput: true, outputKey: 'None'     },
  ]},
  options: { fallbackOutput: 'none' },
}, [1040, 500]);

// ── CREATE ─────────────────────────────────────────────────────────────────
node('SQL: Create Todo', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: 'INSERT INTO {{ $json.tenant_schema }}.todos (subject, due_date, created_by)\nVALUES ($1, NULLIF($2, \'\')::date, $3::bigint)\nRETURNING id, subject, due_date',
  options: { queryReplacement: '={{ [$json.subject, $json.due_date, $json.chat_id] }}' },
}, [1260, 200], {}, PG_ROUTER);

node('Code: Build Create Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  const prev = $('Code: Parse Classification Input').first().json;
  const due = row.due_date ? ` pour le ${row.due_date}` : '';
  return [{ json: {
    output: `Tâche créée : "${row.subject}"${due}.`,
    action: 'create', routing_path: 'deterministic',
    log_id: prev.log_id || null, chat_id: prev.chat_id, skip_finalize: false,
  } }];
}) }, [1480, 200]);

// ── COMPLETE ───────────────────────────────────────────────────────────────
node('Code: Build Complete SQL', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  let sql, params;
  if (input.explicit_id) {
    sql = `UPDATE ${input.tenant_schema}.todos SET done=true WHERE id=$1::integer AND created_by=$2::bigint AND done=false RETURNING id, subject`;
    params = [input.explicit_id, input.chat_id];
  } else {
    sql = `UPDATE ${input.tenant_schema}.todos SET done=true WHERE LOWER(subject) LIKE LOWER('%'||$1||'%') AND created_by=$2::bigint AND done=false RETURNING id, subject`;
    params = [input.subject || '', input.chat_id];
  }
  return [{ json: { sql, params, tenant_schema: input.tenant_schema, chat_id: input.chat_id, log_id: input.log_id || null } }];
}) }, [1260, 380]);

node('SQL: Complete Todo', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: '={{ $json.sql }}',
  options: { queryReplacement: '={{ $json.params }}' },
}, [1480, 380], { alwaysOutputData: true }, PG_ROUTER);

node('Code: Build Complete Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const rows = $input.all().map(i => i.json).filter(r => r.id);
  const prev = $('Code: Build Complete SQL').first().json;
  const output = rows.length === 0
    ? 'Aucune tâche en attente trouvée avec ces critères.'
    : rows.map(r => `✓ "${r.subject}"`).join('\n');
  return [{ json: { output, action: 'complete', routing_path: 'deterministic', log_id: prev.log_id, chat_id: prev.chat_id, skip_finalize: false } }];
}) }, [1700, 380]);

// ── LIST (NL2SQL) ─────────────────────────────────────────────────────────
node('Code: Build List SQL Prompt', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  const today = new Date().toISOString().slice(0, 10);
  const schema = `${input.tenant_schema}.todos`;

  const prompt =
    `Tu es un générateur SQL PostgreSQL. Génère UNIQUEMENT une requête SELECT valide, sans markdown ni explication.\n\n` +
    `Table : ${schema}\n` +
    `Colonnes :\n` +
    `  id INTEGER PRIMARY KEY\n` +
    `  subject VARCHAR(255) NOT NULL — titre de la tâche\n` +
    `  due_date DATE — date d'échéance (peut être NULL)\n` +
    `  done BOOLEAN DEFAULT FALSE — true = terminée\n` +
    `  start_date DATE DEFAULT CURRENT_DATE\n` +
    `  created_at TIMESTAMP WITH TIME ZONE\n` +
    `  created_by BIGINT — identifiant de l'utilisateur propriétaire\n\n` +
    `CONTRAINTES OBLIGATOIRES :\n` +
    `- TOUJOURS inclure : WHERE created_by = ${input.chat_id}\n` +
    `- Date du jour : ${today}\n` +
    `- Si aucun filtre de statut n'est mentionné, filtrer par done = false (tâches en cours)\n` +
    `- ORDER BY due_date ASC NULLS LAST\n` +
    `- LIMIT 50\n` +
    `- Si la demande ne peut pas être exprimée en SELECT, réponds exactement : NONE\n\n` +
    `Message utilisateur : "${input.processed_text}"`;

  return [{ json: {
    prompt, tenant_schema: input.tenant_schema, chat_id: input.chat_id,
    log_id: input.log_id || null,
  } }];
}) }, [1260, 560]);

node('HTTP: Generate List SQL', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST',
  url: '={{ $env.MISTRAL_HOST }}/v1/chat/completions',
  sendHeaders: true,
  headerParameters: { parameters: [
    { name: 'Authorization', value: '={{ "Bearer " + $env.MISTRAL_API_KEY }}' },
    { name: 'Content-Type',  value: 'application/json' },
  ]},
  sendBody: true,
  specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ model: $env.MISTRAL_MODEL_SQL, messages: [{ role: "user", content: $json.prompt }], temperature: 0 }) }}',
  options: {},
}, [1480, 560]);

node('Code: Validate List SQL', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const ctx = $('Code: Build List SQL Prompt').first().json;
  const http = $input.first().json;

  let raw;
  try { raw = http.choices[0].message.content.trim(); } catch (e) { raw = 'NONE'; }

  let sql = raw.replace(/^```(?:sql)?\n?/i, '').replace(/\n?```$/i, '').trim();
  if (sql.endsWith(';')) sql = sql.slice(0, -1).trim();

  const blocked = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|CREATE|COPY|CALL|EXECUTE|MERGE)\b/i;
  const valid = sql !== 'NONE' && /^\s*SELECT\b/i.test(sql) && !blocked.test(sql)
    && !/(--|\/\*)/.test(sql) && sql.indexOf(';') === -1;

  const chatIdStr = String(ctx.chat_id);
  const hasOwnerFilter = sql.includes(chatIdStr);

  return [{ json: {
    sql: valid && hasOwnerFilter ? sql : null,
    valid: valid && hasOwnerFilter,
    tenant_schema: ctx.tenant_schema, chat_id: ctx.chat_id, log_id: ctx.log_id,
  } }];
}) }, [1700, 560]);

node('IF: List SQL Valid?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ $json.valid }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1920, 560]);

node('Code: List SQL Rejected', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const ctx = $input.first().json;
  return [{ json: {
    output: "Je n'ai pas pu répondre à cette demande de façon sûre.",
    action: 'list', routing_path: 'nl2sql_blocked',
    log_id: ctx.log_id, chat_id: ctx.chat_id, skip_finalize: false,
  } }];
}) }, [2140, 660]);

node('SQL: Execute List Query', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: '={{ $json.sql }}',
  options: {},
}, [2140, 480], { alwaysOutputData: true }, PG_ROUTER);

node('SQL: Log Generated SQL', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $('Code: Build List SQL Prompt').first().json.tenant_schema }}.execution_logs SET generated_sql = $2 WHERE id = $1::uuid",
  options: { queryReplacement: "={{ [$('Code: Build List SQL Prompt').first().json.log_id, $('Code: Validate List SQL').first().json.sql || ''] }}" },
}, [2140, 400], { continueOnFail: true }, PG_ROUTER);

node('Code: Build List Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const rows = $input.all().map(i => i.json).filter(r => r.id !== undefined);
  const ctx = $('Code: Validate List SQL').first().json;
  let output;
  if (rows.length === 0) {
    output = 'Aucune tâche trouvée.';
  } else {
    const lines = rows.map(r => {
      const due = r.due_date ? ` — échéance : ${r.due_date}` : '';
      const done = r.done ? ' ✓' : '';
      return `• [${r.id}] ${r.subject}${due}${done}`;
    });
    output = `${rows.length} tâche(s) :\n${lines.join('\n')}`;
  }
  return [{ json: { output, action: 'list', routing_path: 'nl2sql',
    log_id: ctx.log_id, chat_id: ctx.chat_id, skip_finalize: false } }];
}) }, [2360, 480]);

// ── DELETE ─────────────────────────────────────────────────────────────────
node('Code: Build Delete SQL', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  let sql, params;
  if (input.explicit_id) {
    sql = `DELETE FROM ${input.tenant_schema}.todos WHERE id=$1::integer AND created_by=$2::bigint RETURNING id, subject`;
    params = [input.explicit_id, input.chat_id];
  } else {
    sql = `DELETE FROM ${input.tenant_schema}.todos WHERE LOWER(subject) LIKE LOWER('%'||$1||'%') AND created_by=$2::bigint RETURNING id, subject`;
    params = [input.subject || '', input.chat_id];
  }
  return [{ json: { sql, params, tenant_schema: input.tenant_schema, chat_id: input.chat_id, log_id: input.log_id || null } }];
}) }, [1260, 740]);

node('SQL: Delete Todo', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: '={{ $json.sql }}',
  options: { queryReplacement: '={{ $json.params }}' },
}, [1480, 740], { alwaysOutputData: true }, PG_ROUTER);

node('Code: Build Delete Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const rows = $input.all().map(i => i.json).filter(r => r.id);
  const prev = $('Code: Build Delete SQL').first().json;
  const output = rows.length === 0
    ? 'Aucune tâche trouvée avec ces critères.'
    : `Tâche(s) supprimée(s) : ${rows.map(r => `"${r.subject}"`).join(', ')}.`;
  return [{ json: { output, action: 'delete', routing_path: 'deterministic', log_id: prev.log_id, chat_id: prev.chat_id, skip_finalize: false } }];
}) }, [1700, 740]);

// ── UPDATE ────────────────────────────────────────────────────────────────
node('SQL: Find Todo', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "SELECT id, subject, due_date, done\nFROM {{ $json.tenant_schema }}.todos\nWHERE created_by = $3::bigint\n  AND (\n    ($2::int IS NOT NULL AND id = $2::int)\n    OR ($2::int IS NULL AND LOWER(subject) LIKE LOWER('%' || TRIM($1) || '%'))\n  )\nORDER BY id;",
  options: { queryReplacement: "={{ [ $json.subject || '', $json.explicit_id, $json.chat_id ] }}" },
}, [1260, 1100], { alwaysOutputData: true }, PG_ROUTER);

node('Code: Route Update by Match Count', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const intent = $('Code: Parse Classification Input').first().json;
  const matches = $input.all().map(i => i.json).filter(j => j.id !== undefined);
  return [{ json: {
    matchCount:    matches.length,
    matches,
    action:        intent.action,
    new_subject:   intent.new_subject,
    new_due_date:  intent.new_due_date,
    tenant_schema: intent.tenant_schema,
    chat_id:       intent.chat_id,
    subject:       intent.subject,
    explicit_id:   intent.explicit_id,
  } }];
}) }, [1480, 1100]);

node('Switch: Update Match Count', 'n8n-nodes-base.switch', 3.2, {
  rules: { values: [
    { ...switchCondNum('={{ $json.matchCount }}', 0), renameOutput: true, outputKey: 'Zero' },
    { ...switchCondNum('={{ $json.matchCount }}', 1), renameOutput: true, outputKey: 'One'  },
  ]},
  options: { fallbackOutput: 'extra' },
}, [1700, 1100]);

node('Code: Todo Not Found Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const intent = $('Code: Parse Classification Input').first().json;
  const criteria = intent.explicit_id ? `ID ${intent.explicit_id}` : (intent.subject || 'ce critère');
  return [{ json: { output: `Aucune tâche ne correspond à "${criteria}". Vérifiez le sujet ou l'ID.`, routing_path: 'deterministic' } }];
}) }, [1920, 980]);

node('Code: Todo Many Matches Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const lines = j.matches.map(t => `- [${t.id}] "${t.subject}" ${t.due_date ? '(éch. ' + t.due_date + ')' : ''}`).join('\n');
  return [{ json: { output: `Plusieurs tâches correspondent :\n${lines}\n\nPrécisez l'ID de la tâche à modifier (ex: "modifier la tâche ID 5").`, routing_path: 'deterministic' } }];
}) }, [1920, 1220]);

node('IF: Has Update Fields (Todo)?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: '={{ Boolean($json.new_subject || $json.new_due_date) }}',
      rightValue: true, operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1920, 1100]);

node('Code: No Fields To Update (Todo)', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const t = j.matches[0];
  return [{ json: { output: `La tâche "${t.subject}" (ID ${t.id}) a été trouvée, mais aucune modification n'a été précisée. Que souhaitez-vous changer (sujet, date d'échéance) ?`, routing_path: 'deterministic' } }];
}) }, [2140, 1200]);

node('Code: Stage Todo Update Params', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const t = j.matches[0];
  const proposed = {
    tenant_schema: j.tenant_schema, action: 'update', todo_id: t.id,
    new_subject: j.new_subject || '', new_due_date: j.new_due_date || '',
    current: { subject: t.subject, due_date: t.due_date || '' }
  };
  const lines = [];
  if (j.new_subject)  lines.push(`Sujet : "${t.subject}" → "${j.new_subject}"`);
  if (j.new_due_date) lines.push(`Échéance : ${t.due_date || '—'} → ${j.new_due_date}`);
  return [{ json: { tenant_schema: j.tenant_schema, chat_id: j.chat_id, proposed_params: proposed,
    confirm_text: `Confirmez-vous la modification de la tâche ID ${t.id} ("${t.subject}") ?\n${lines.join('\n')}` } }];
}) }, [2140, 1020]);

node('SQL: Stage Pending Action (Todo)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: `UPDATE {{ $json.tenant_schema }}.execution_logs\nSET status = 'pending', proposed_params = $2::jsonb, action = $3, module = 'todos', workflow_id = '${WORKFLOW_ID}'\nWHERE id = $1::uuid\nRETURNING id, $4 AS confirm_text, $5::bigint AS chat_id;`,
  options: { queryReplacement: "={{ [ $('Execute Workflow Trigger').first().json.log_id, JSON.stringify($json.proposed_params), $json.proposed_params.action, $json.confirm_text, $json.chat_id ] }}" },
}, [2360, 1020], {}, PG_ROUTER);

node('IF: Confirm Channel (Todo)?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: "={{ $('Execute Workflow Trigger').first().json.channel }}", rightValue: 'api',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [2360, 1120]);

node('Code: Build API Pending Response (Todo)', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: {
    output: j.confirm_text,
    pending_id: j.id,
    action: 'pending',
    routing_path: 'pending_confirmation',
    log_id: j.id, chat_id: j.chat_id, skip_finalize: true,
  } }];
}) }, [2580, 920]);

node('Code: Build Confirmation Payload (Todo)', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: {
    chat_id: j.chat_id, text: j.confirm_text,
    reply_markup: {
      inline_keyboard: [[
        { text: '✅ Confirmer', callback_data: `confirm:${j.id}` },
        { text: '❌ Annuler',   callback_data: `reject:${j.id}`  },
      ]]
    }
  } }];
}) }, [2580, 1020]);

node('HTTP: Send Confirmation (Todo)', 'n8n-nodes-base.httpRequest', 4.2, {
  method: 'POST',
  url: '={{ "https://api.telegram.org/bot" + $env.TELEGRAM_BOT_TOKEN + "/sendMessage" }}',
  sendHeaders: true,
  headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
  sendBody: true,
  specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ chat_id: $json.chat_id, text: $json.text, reply_markup: $json.reply_markup }) }}',
  options: {},
}, [2800, 1020], { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 });

node('Code: Build Pending Result (Todo)', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const ctx = $('Code: Parse Classification Input').first().json;
  return [{ json: {
    output: '', action: 'update', routing_path: 'deterministic',
    log_id: ctx.log_id || null, chat_id: ctx.chat_id, skip_finalize: true,
  } }];
}) }, [3020, 1020]);

// ── NONE ───────────────────────────────────────────────────────────────────
node('Code: Build None Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const prev = $('Code: Parse Classification Input').first().json;
  return [{ json: {
    output: "Je n'ai aucune action de gestion de tâches associée à ce message. Pouvez-vous reformuler ?",
    action: 'none', routing_path: 'deterministic',
    log_id: prev.log_id || null, chat_id: prev.chat_id, skip_finalize: false,
  } }];
}) }, [1260, 920]);

// ── Final output ───────────────────────────────────────────────────────────
node('Code: Build Module Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  const result = {
    output:        input.output || '',
    action:        input.action || 'other',
    routing_path:  input.routing_path || 'deterministic',
    log_id:        input.log_id || null,
    chat_id:       input.chat_id || null,
    skip_finalize: input.skip_finalize || false,
  };
  if (input.pending_id) result.pending_id = input.pending_id;
  return [{ json: result }];
}) }, [2000, 560]);

// ── Connections ────────────────────────────────────────────────────────────
conn('Execute Workflow Trigger',        'IF: Mode Is Resume Pending?');
conn('IF: Mode Is Resume Pending?',     'Code: Prepare Execution from Pending', 0); // TRUE
conn('IF: Mode Is Resume Pending?',     'Code: Parse Classification Input',     1); // FALSE

conn('Code: Prepare Execution from Pending', 'SQL: Execute Update');
conn('SQL: Execute Update',                  'Code: Update Success Message');
conn('Code: Update Success Message',         'SQL: Finalize Pending (Confirmed)');
conn('SQL: Finalize Pending (Confirmed)',    'Code: Build Confirmed Result');
conn('Code: Build Confirmed Result',         'Code: Build Module Result');

conn('Code: Parse Classification Input', 'Switch: Route by Action');
conn('Switch: Route by Action',         'SQL: Create Todo',             0); // Create
conn('Switch: Route by Action',         'Code: Build Complete SQL',     1); // Complete
conn('Switch: Route by Action',         'Code: Build List SQL Prompt',  2); // List
conn('Switch: Route by Action',         'Code: Build Delete SQL',       3); // Delete
conn('Switch: Route by Action',         'SQL: Find Todo',               4); // Update
conn('Switch: Route by Action',         'Code: Build None Message',     5); // None

conn('SQL: Create Todo',                'Code: Build Create Message');
conn('Code: Build Create Message',      'Code: Build Module Result');

conn('Code: Build Complete SQL',        'SQL: Complete Todo');
conn('SQL: Complete Todo',              'Code: Build Complete Message');
conn('Code: Build Complete Message',    'Code: Build Module Result');

conn('Code: Build List SQL Prompt',     'HTTP: Generate List SQL');
conn('HTTP: Generate List SQL',         'Code: Validate List SQL');
conn('Code: Validate List SQL',         'IF: List SQL Valid?');
conn('IF: List SQL Valid?',             'SQL: Execute List Query',      0); // TRUE
conn('IF: List SQL Valid?',             'Code: List SQL Rejected',      1); // FALSE
conn('SQL: Execute List Query',         'SQL: Log Generated SQL');
conn('SQL: Log Generated SQL',          'Code: Build List Message');
conn('Code: Build List Message',        'Code: Build Module Result');
conn('Code: List SQL Rejected',         'Code: Build Module Result');

conn('Code: Build Delete SQL',          'SQL: Delete Todo');
conn('SQL: Delete Todo',                'Code: Build Delete Message');
conn('Code: Build Delete Message',      'Code: Build Module Result');

// Update branch
conn('SQL: Find Todo',                          'Code: Route Update by Match Count');
conn('Code: Route Update by Match Count',       'Switch: Update Match Count');
conn('Switch: Update Match Count',              'Code: Todo Not Found Message',        0); // Zero
conn('Switch: Update Match Count',              'IF: Has Update Fields (Todo)?',       1); // One
conn('Switch: Update Match Count',              'Code: Todo Many Matches Message',     2); // extra (>1)
conn('Code: Todo Not Found Message',            'Code: Build Module Result');
conn('Code: Todo Many Matches Message',         'Code: Build Module Result');
conn('IF: Has Update Fields (Todo)?',           'Code: Stage Todo Update Params',      0); // TRUE
conn('IF: Has Update Fields (Todo)?',           'Code: No Fields To Update (Todo)',    1); // FALSE
conn('Code: No Fields To Update (Todo)',        'Code: Build Module Result');
conn('Code: Stage Todo Update Params',          'SQL: Stage Pending Action (Todo)');
conn('SQL: Stage Pending Action (Todo)',        'IF: Confirm Channel (Todo)?');
conn('IF: Confirm Channel (Todo)?',             'Code: Build API Pending Response (Todo)',  0); // API
conn('IF: Confirm Channel (Todo)?',             'Code: Build Confirmation Payload (Todo)',  1); // Telegram
conn('Code: Build API Pending Response (Todo)', 'Code: Build Module Result');
conn('Code: Build Confirmation Payload (Todo)', 'HTTP: Send Confirmation (Todo)');
conn('HTTP: Send Confirmation (Todo)',          'Code: Build Pending Result (Todo)');
conn('Code: Build Pending Result (Todo)',       'Code: Build Module Result');

conn('Code: Build None Message',        'Code: Build Module Result');

// ── Emit ───────────────────────────────────────────────────────────────────
write('t0d0R0ut3rCRM7q1', 'todo-router', '/workflows/todo-router.json', {
  errorWorkflow: 'eH4nd1erCRM7x2Qp',
});
