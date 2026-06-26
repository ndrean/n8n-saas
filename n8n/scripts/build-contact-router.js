#!/usr/bin/env node
'use strict';
const { createBuilder, src } = require('./lib/workflow-builder');

const { node, conn, switchCond, switchCondNum, write, uid } = createBuilder();

const WORKFLOW_ID = 'cNtRoutrNL2SQL01';

// ── Credentials ────────────────────────────────────────────────────────────
const PG_ROUTER = { postgres: { id: 'JAwz8BcESuFCZEfv', name: 'n8n router' } };
const TELEGRAM  = { telegramApi: { id: 'EH5l7joevsd9xcwW', name: 'Telegram account' } };

// ── Trigger ────────────────────────────────────────────────────────────────
node('Execute Workflow Trigger', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, {
  workflowInputs: { values: [
    { name: 'mode' }, { name: 'tenant_schema' }, { name: 'chat_id' },
    { name: 'log_id' }, { name: 'processed_text' }, { name: 'proposed_params' },
    { name: 'pending_log_id' }, { name: 'callback_query_id' },
    { name: 'workflow' }, { name: 'action' }, { name: 'params' }, { name: 'channel' },
  ]},
}, [-200, 400]);

node('IF: Mode Is Resume Pending?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: '={{ $json.mode }}', rightValue: 'resume_pending',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [20, 400]);

// ── Resume pending path ────────────────────────────────────────────────────
node('Code: Prepare Execution from Pending', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const trigger = $input.first().json;
  let p = trigger.proposed_params;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch (e) { p = {}; }
  }
  p = p || {};
  return [{ json: {
    tenant_schema:    trigger.tenant_schema,
    matches: [{ id: p.contact_id, first_name: p.current?.first_name, last_name: p.current?.last_name, phone: p.current?.phone }],
    new_first_name:   p.new_first_name || '',
    new_last_name:    p.new_last_name  || '',
    new_phone:        p.new_phone      || '',
    new_email:        p.new_email      || '',
    new_company:      p.new_company    || '',
    action:           p.action,
    pending_log_id:   trigger.pending_log_id,
    chat_id:          trigger.chat_id,
    callback_query_id: trigger.callback_query_id,
  } }];
}) }, [240, 200]);

node('Switch: Pending Action Type', 'n8n-nodes-base.switch', 3.2, {
  rules: { values: [
    { ...switchCond('={{ $json.action }}', 'update'), renameOutput: true, outputKey: 'Update' },
    { ...switchCond('={{ $json.action }}', 'delete'), renameOutput: true, outputKey: 'Delete' },
  ]},
  options: { fallbackOutput: 'none' },
}, [460, 200]);

node('SQL: Execute Update', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $json.tenant_schema }}.contacts\nSET first_name   = COALESCE(NULLIF(TRIM($2), ''), first_name),\n    last_name    = COALESCE(NULLIF(TRIM($3), ''), last_name),\n    phone        = COALESCE(NULLIF(TRIM($4), ''), phone),\n    email        = COALESCE(NULLIF(TRIM($5), ''), email),\n    company_name = COALESCE(NULLIF(TRIM($6), ''), company_name)\nWHERE id = $1::integer\nRETURNING id, first_name, last_name, phone, email, company_name;",
  options: { queryReplacement: "={{ [ $json.matches[0].id, $json.new_first_name || '', $json.new_last_name || '', $json.new_phone || '', $json.new_email || '', $json.new_company || '' ] }}" },
}, [680, 100], {}, PG_ROUTER);

node('Code: Update Success Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  const parts = [`${row.first_name} ${row.last_name} (ID ${row.id})`];
  if (row.phone)        parts.push(`tél ${row.phone}`);
  if (row.email)        parts.push(`email ${row.email}`);
  if (row.company_name) parts.push(row.company_name);
  return [{ json: { output: `Le contact a été modifié : ${parts.join(', ')}.` } }];
}) }, [900, 100]);

node('SQL: Execute Delete', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "DELETE FROM {{ $json.tenant_schema }}.contacts\nWHERE id = $1::integer\nRETURNING id, first_name, last_name, phone;",
  options: { queryReplacement: "={{ [ $json.matches[0].id ] }}" },
}, [680, 300], {}, PG_ROUTER);

node('Code: Delete Success Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  return [{ json: { output: `Le contact ${row.first_name} ${row.last_name} (ID ${row.id}) a été supprimé.` } }];
}) }, [900, 300]);

node('SQL: Finalize Pending (Confirmed)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $('Code: Prepare Execution from Pending').first().json.tenant_schema }}.execution_logs\nSET status = 'confirmed', summary = $2\nWHERE id = $1::uuid\nRETURNING id, $2 AS output, $3::bigint AS chat_id, NULLIF($4,'')::bigint AS callback_query_id;",
  options: { queryReplacement: "={{ [ $('Code: Prepare Execution from Pending').first().json.pending_log_id, $json.output, $('Code: Prepare Execution from Pending').first().json.chat_id, $('Code: Prepare Execution from Pending').first().json.callback_query_id ] }}" },
}, [1120, 200], {}, PG_ROUTER);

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

  let new_contacts = Array.isArray(params.new_contacts) ? params.new_contacts : [];
  if (typeof params.new_contacts === 'string') {
    try { new_contacts = JSON.parse(params.new_contacts); } catch(e) { new_contacts = []; }
  }
  if (new_contacts.length === 0 && input.action === 'create' && (params.new_first_name || params.new_last_name || params.new_phone)) {
    new_contacts = [{ first_name: params.new_first_name || '', last_name: params.new_last_name || '', phone: params.new_phone || '' }];
  }
  new_contacts = new_contacts
    .filter(c => c && typeof c === 'object')
    .map(c => ({ first_name: c.first_name || '', last_name: c.last_name || '', phone: c.phone || '' }))
    .filter(c => c.first_name || c.last_name || c.phone);

  return [{ json: {
    action:         input.action         || 'none',
    search_name:    params.search_name    || '',
    search_phone:   params.search_phone   || '',
    search_company: params.search_company || '',
    explicit_id,
    new_first_name: params.new_first_name || '',
    new_last_name:  params.new_last_name  || '',
    new_phone:      params.new_phone      || '',
    new_email:      params.new_email      || '',
    new_company:    params.new_company    || '',
    new_contacts,
    tenant_schema:  input.tenant_schema,
    chat_id:        input.chat_id,
    log_id:         input.log_id || null,
    processed_text: input.processed_text,
  } }];
}) }, [240, 500]);

// ── Route by Action ────────────────────────────────────────────────────────
node('Switch: Route by Action', 'n8n-nodes-base.switch', 3.2, {
  rules: { values: [
    {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [
          { id: uid(), leftValue: '={{ $json.action }}', rightValue: 'update', operator: { type: 'string', operation: 'equals' } },
          { id: uid(), leftValue: '={{ $json.action }}', rightValue: 'delete', operator: { type: 'string', operation: 'equals' } },
        ],
        combinator: 'or',
      },
      renameOutput: true, outputKey: 'UpdateDelete',
    },
    { ...switchCond('={{ $json.action }}', 'create'), renameOutput: true, outputKey: 'Create'  },
    { ...switchCond('={{ $json.action }}', 'search'), renameOutput: true, outputKey: 'Search'  },
    { ...switchCond('={{ $json.action }}', 'count'),  renameOutput: true, outputKey: 'Count'   },
    { ...switchCond('={{ $json.action }}', 'none'),   renameOutput: true, outputKey: 'None'    },
  ]},
  options: { fallbackOutput: 'none' },
}, [460, 500]);

// ── UpdateDelete path ──────────────────────────────────────────────────────
node('SQL: Find Contact (Det)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "SELECT id, first_name, last_name, phone, email, company_name\nFROM {{ $json.tenant_schema }}.contacts\nWHERE\n  ($3::int IS NOT NULL AND id = $3::int)\n  OR (\n    $3::int IS NULL\n    AND (\n      (NULLIF(TRIM($1),'') IS NOT NULL AND (\n        LOWER(CONCAT_WS(' ', first_name, last_name)) LIKE LOWER('%' || TRIM($1) || '%')\n        OR LOWER(CONCAT_WS(' ', last_name, first_name)) LIKE LOWER('%' || TRIM($1) || '%')\n      ))\n      OR (NULLIF(TRIM($2),'') IS NOT NULL AND RIGHT(REGEXP_REPLACE(COALESCE(phone,''),'[^0-9]','','g'),9) = RIGHT(REGEXP_REPLACE($2,'[^0-9]','','g'),9))\n    )\n  )\nORDER BY id;",
  options: { queryReplacement: "={{ [ $json.search_name || '', $json.search_phone || '', $json.explicit_id ] }}" },
}, [680, 380], { alwaysOutputData: true }, PG_ROUTER);

node('Code: Route by Match Count', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const intent = $('Code: Parse Classification Input').first().json;
  const matches = $input.all().map(i => i.json).filter(j => j.id !== undefined);
  return [{ json: {
    matchCount:     matches.length,
    matches,
    action:         intent.action,
    new_first_name: intent.new_first_name,
    new_last_name:  intent.new_last_name,
    new_phone:      intent.new_phone,
    new_email:      intent.new_email,
    new_company:    intent.new_company,
    tenant_schema:  intent.tenant_schema,
    chat_id:        intent.chat_id,
    search_name:    intent.search_name,
    search_phone:   intent.search_phone,
    explicit_id:    intent.explicit_id,
  } }];
}) }, [900, 380]);

node('Switch: Match Count', 'n8n-nodes-base.switch', 3.2, {
  rules: { values: [
    { ...switchCondNum('={{ $json.matchCount }}', 0), renameOutput: true, outputKey: 'Zero' },
    { ...switchCondNum('={{ $json.matchCount }}', 1), renameOutput: true, outputKey: 'One'  },
  ]},
  options: { fallbackOutput: 'extra' },
}, [1120, 380]);

node('Code: Not Found Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const intent = $('Code: Parse Classification Input').first().json;
  const criteria = intent.explicit_id ? `ID ${intent.explicit_id}` : (intent.search_name || intent.search_phone || 'ce critère');
  return [{ json: { output: `Aucun contact ne correspond à "${criteria}". Vérifiez le nom, le numéro ou l'ID.`, routing_path: 'deterministic' } }];
}) }, [1340, 260]);

node('Code: Many Matches Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const lines = j.matches.map(c => `- ${c.first_name} ${c.last_name} (ID ${c.id}, tél ${c.phone})`).join('\n');
  const verb = j.action === 'delete' ? 'supprimer' : 'modifier';
  return [{ json: { output: `Plusieurs contacts correspondent :\n${lines}\n\nPrécisez l'ID du contact à ${verb} (ex: "ID <numéro>").`, routing_path: 'deterministic' } }];
}) }, [1340, 500]);

node('IF: Action is Update?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: '={{ $json.action }}', rightValue: 'update',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1340, 380]);

node('IF: Has Update Fields?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
    conditions: [{ id: uid(), leftValue: '={{ Boolean($json.new_first_name || $json.new_last_name || $json.new_phone || $json.new_email || $json.new_company) }}',
      rightValue: true, operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [1560, 320]);

node('Code: No Fields To Update Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const c = j.matches[0];
  return [{ json: { output: `Le contact ${c.first_name} ${c.last_name} (ID ${c.id}) a été trouvé, mais aucune modification n'a été précisée. Que souhaitez-vous changer (prénom, nom, téléphone, email, société) ?`, routing_path: 'deterministic' } }];
}) }, [1780, 420]);

node('Code: Stage Update Params', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const c = j.matches[0];
  const proposed = {
    tenant_schema: j.tenant_schema, action: 'update', contact_id: c.id,
    new_first_name: j.new_first_name || '', new_last_name: j.new_last_name || '',
    new_phone:      j.new_phone      || '', new_email:     j.new_email     || '',
    new_company:    j.new_company    || '',
    current: { first_name: c.first_name, last_name: c.last_name, phone: c.phone,
               email: c.email || '', company_name: c.company_name || '' }
  };
  const lines = [];
  if (j.new_first_name) lines.push(`Prénom : ${c.first_name} → ${j.new_first_name}`);
  if (j.new_last_name)  lines.push(`Nom : ${c.last_name} → ${j.new_last_name}`);
  if (j.new_phone)      lines.push(`Téléphone : ${c.phone || '—'} → ${j.new_phone}`);
  if (j.new_email)      lines.push(`Email : ${c.email || '—'} → ${j.new_email}`);
  if (j.new_company)    lines.push(`Société : ${c.company_name || '—'} → ${j.new_company}`);
  return [{ json: { tenant_schema: j.tenant_schema, chat_id: j.chat_id, proposed_params: proposed,
    confirm_text: `Confirmez-vous la modification du contact ID ${c.id} (${c.first_name} ${c.last_name}) ?\n${lines.join('\n')}` } }];
}) }, [1780, 260]);

node('Code: Stage Delete Params', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const c = j.matches[0];
  const proposed = { tenant_schema: j.tenant_schema, action: 'delete', contact_id: c.id,
    current: { first_name: c.first_name, last_name: c.last_name, phone: c.phone } };
  return [{ json: { tenant_schema: j.tenant_schema, chat_id: j.chat_id, proposed_params: proposed,
    confirm_text: `Confirmez-vous la suppression du contact ${c.first_name} ${c.last_name} (ID ${c.id}, tél ${c.phone}) ?` } }];
}) }, [1560, 440]);

node('SQL: Stage Pending Action', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: `UPDATE {{ $json.tenant_schema }}.execution_logs\nSET status = 'pending', proposed_params = $2::jsonb, action = $3, module = 'contacts', workflow_id = '${WORKFLOW_ID}'\nWHERE id = $1::uuid\nRETURNING id, $4 AS confirm_text, $5::bigint AS chat_id;`,
  options: { queryReplacement: "={{ [ $('Execute Workflow Trigger').first().json.log_id, JSON.stringify($json.proposed_params), $json.proposed_params.action, $json.confirm_text, $json.chat_id ] }}" },
}, [2000, 340], {}, PG_ROUTER);

node('IF: Confirm Channel?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: "={{ $('Execute Workflow Trigger').first().json.channel }}", rightValue: 'api',
      operator: { type: 'string', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [2220, 340]);

node('Code: Build API Pending Response', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  return [{ json: {
    output: j.confirm_text,
    pending_id: j.id,
    action: 'pending',
    routing_path: 'pending_confirmation',
    log_id: j.id, chat_id: j.chat_id, skip_finalize: true,
  } }];
}) }, [2440, 240]);

node('Code: Build Confirmation Payload', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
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
}) }, [2440, 440]);

node('HTTP: Send Confirmation', 'n8n-nodes-base.httpRequest', 4.4, {
  method: 'POST',
  url: '=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/sendMessage',
  sendBody: true, specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ chat_id: $json.chat_id, text: $json.text, reply_markup: $json.reply_markup }) }}',
  options: {},
}, [2660, 440], { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 }, TELEGRAM);

// ── Create path ────────────────────────────────────────────────────────────
node('Code: Expand New Contacts', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const contacts = Array.isArray(j.new_contacts) ? j.new_contacts : [];
  return contacts.map(c => ({ json: {
    tenant_schema: j.tenant_schema, chat_id: j.chat_id,
    first_name: c.first_name || '', last_name: c.last_name || '', phone: c.phone || '',
  } }));
}) }, [680, 560]);

node('SQL: Create Contact (Det)', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "WITH check_exist AS (\n  SELECT id, first_name, last_name, phone\n  FROM {{ $json.tenant_schema }}.contacts\n  WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 9) = RIGHT(REGEXP_REPLACE(COALESCE($3, ''), '[^0-9]', '', 'g'), 9)\n  LIMIT 1\n),\ninsert_new AS (\n  INSERT INTO {{ $json.tenant_schema }}.contacts (first_name, last_name, phone)\n  SELECT TRIM($1), TRIM($2), REGEXP_REPLACE(COALESCE($3, ''), '[^0-9]', '', 'g')\n  WHERE NOT EXISTS (SELECT 1 FROM check_exist)\n    AND NULLIF(REGEXP_REPLACE(COALESCE($3, ''), '[^0-9]', '', 'g'), '') IS NOT NULL\n  RETURNING id, first_name, last_name, phone\n)\nSELECT 'success' as status, id, first_name, last_name, phone FROM insert_new\nUNION ALL\nSELECT 'conflict' as status, id, first_name, last_name, phone FROM check_exist;",
  options: { queryReplacement: "={{ [ $json.first_name, $json.last_name, $json.phone ] }}" },
}, [900, 560], {}, PG_ROUTER);

node('Code: Build Create Summary Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const items = $input.all().map(i => i.json);
  let output;
  if (items.length === 0) {
    output = "Je n'ai pas pu identifier de contact à créer. Merci de préciser le prénom, le nom et le téléphone.";
  } else {
    output = items.map(it => {
      if (it.status === 'success') return `✅ ${it.first_name} ${it.last_name} (ID ${it.id}, tél ${it.phone}) ajouté.`;
      return `⚠️ ${it.first_name} ${it.last_name} existe déjà (ID ${it.id}, tél ${it.phone}).`;
    }).join('\n');
  }
  return [{ json: { output, routing_path: 'deterministic' } }];
}) }, [1120, 560]);

// ── Search path ────────────────────────────────────────────────────────────
node('Code: Build Search SQL', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const conditions = [], vals = [];
  if (j.explicit_id) {
    vals.push(j.explicit_id);
    conditions.push(`id = $${vals.length}::integer`);
  }
  if (j.search_name) {
    vals.push(j.search_name);
    const n = vals.length;
    conditions.push(`(LOWER(CONCAT_WS(' ', first_name, last_name)) LIKE LOWER('%'||$${n}||'%') OR LOWER(CONCAT_WS(' ', last_name, first_name)) LIKE LOWER('%'||$${n}||'%'))`);
  }
  if (j.search_phone) {
    vals.push(j.search_phone);
    conditions.push(`RIGHT(REGEXP_REPLACE(COALESCE(phone,''),'[^0-9]','','g'),9)=RIGHT(REGEXP_REPLACE($${vals.length},'[^0-9]','','g'),9)`);
  }
  if (j.search_company) {
    vals.push(j.search_company);
    conditions.push(`LOWER(COALESCE(company_name,'')) LIKE LOWER('%'||$${vals.length}||'%')`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' OR ')}` : '';
  const sql = `SELECT id, first_name, last_name, phone, company_name FROM ${j.tenant_schema}.contacts ${where} ORDER BY last_name, first_name LIMIT 50`;
  return [{ json: { sql, params: vals, tenant_schema: j.tenant_schema, chat_id: j.chat_id, log_id: j.log_id } }];
}) }, [680, 720]);

node('SQL: Search Contacts', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: '={{ $json.sql }}',
  options: { queryReplacement: '={{ $json.params }}' },
}, [900, 720], { alwaysOutputData: true }, PG_ROUTER);

node('Code: Build Search Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const rows = $input.all().map(i => i.json).filter(r => r.id);
  const prev = $('Code: Build Search SQL').first().json;
  let output;
  if (rows.length === 0) {
    output = 'Aucun contact trouvé avec ces critères.';
  } else {
    const lines = rows.map(r => {
      const parts = [`${r.first_name} ${r.last_name} (ID ${r.id}`];
      if (r.phone)        parts.push(`, tél ${r.phone}`);
      if (r.company_name) parts.push(`, ${r.company_name}`);
      return `- ${parts.join('')})`;
    });
    output = `${rows.length} contact(s) :\n${lines.join('\n')}`;
  }
  return [{ json: { output, routing_path: 'deterministic', log_id: prev.log_id, chat_id: prev.chat_id } }];
}) }, [1120, 720]);

// ── Count path ─────────────────────────────────────────────────────────────
node('Code: Build Count SQL', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const conditions = [], vals = [];
  if (j.search_name) {
    vals.push(j.search_name);
    const n = vals.length;
    conditions.push(`(LOWER(CONCAT_WS(' ', first_name, last_name)) LIKE LOWER('%'||$${n}||'%') OR LOWER(CONCAT_WS(' ', last_name, first_name)) LIKE LOWER('%'||$${n}||'%'))`);
  }
  if (j.search_phone) {
    vals.push(j.search_phone);
    conditions.push(`RIGHT(REGEXP_REPLACE(COALESCE(phone,''),'[^0-9]','','g'),9)=RIGHT(REGEXP_REPLACE($${vals.length},'[^0-9]','','g'),9)`);
  }
  if (j.search_company) {
    vals.push(j.search_company);
    conditions.push(`LOWER(COALESCE(company_name,'')) LIKE LOWER('%'||$${vals.length}||'%')`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' OR ')}` : '';
  return [{ json: {
    sql: `SELECT COUNT(*) AS total FROM ${j.tenant_schema}.contacts ${where}`,
    params: vals, tenant_schema: j.tenant_schema, chat_id: j.chat_id, log_id: j.log_id,
  } }];
}) }, [680, 880]);

node('SQL: Count Contacts', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: '={{ $json.sql }}',
  options: { queryReplacement: '={{ $json.params }}' },
}, [900, 880], {}, PG_ROUTER);

node('Code: Build Count Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const row = $input.first().json;
  const prev = $('Code: Build Count SQL').first().json;
  return [{ json: { output: `Vous avez ${row.total} contact(s).`, routing_path: 'deterministic', log_id: prev.log_id, chat_id: prev.chat_id } }];
}) }, [1120, 880]);

// ── None path ──────────────────────────────────────────────────────────────
node('Code: Build None Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  return [{ json: { output: "Je n'ai aucune action associée à ce message. Pouvez-vous reformuler ?", routing_path: 'deterministic' } }];
}) }, [680, 1040]);

// ── Final output ───────────────────────────────────────────────────────────
node('Code: Build Module Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const j = $input.first().json;
  const trigger = $('Execute Workflow Trigger').first().json;
  const skip_finalize = (typeof j.output === 'undefined');
  const result = {
    output:        j.output || '',
    action:        j.action || 'other',
    routing_path:  j.routing_path || 'deterministic',
    log_id:        j.log_id || trigger.log_id || null,
    skip_finalize,
  };
  if (j.pending_id) result.pending_id = j.pending_id;
  return [{ json: result }];
}) }, [2660, 500]);

// ── Connections ────────────────────────────────────────────────────────────
conn('Execute Workflow Trigger',        'IF: Mode Is Resume Pending?');
conn('IF: Mode Is Resume Pending?',     'Code: Prepare Execution from Pending', 0); // TRUE
conn('IF: Mode Is Resume Pending?',     'Code: Parse Classification Input',     1); // FALSE

// Resume pending path
conn('Code: Prepare Execution from Pending', 'Switch: Pending Action Type');
conn('Switch: Pending Action Type',     'SQL: Execute Update',                  0);
conn('Switch: Pending Action Type',     'SQL: Execute Delete',                  1);
conn('SQL: Execute Update',             'Code: Update Success Message');
conn('Code: Update Success Message',    'SQL: Finalize Pending (Confirmed)');
conn('SQL: Execute Delete',             'Code: Delete Success Message');
conn('Code: Delete Success Message',    'SQL: Finalize Pending (Confirmed)');
conn('SQL: Finalize Pending (Confirmed)', 'Code: Build Module Result');

// New message path
conn('Code: Parse Classification Input', 'Switch: Route by Action');
conn('Switch: Route by Action',         'SQL: Find Contact (Det)',              0); // UpdateDelete
conn('Switch: Route by Action',         'Code: Expand New Contacts',            1); // Create
conn('Switch: Route by Action',         'Code: Build Search SQL',               2); // Search
conn('Switch: Route by Action',         'Code: Build Count SQL',                3); // Count
conn('Switch: Route by Action',         'Code: Build None Message',             4); // None

// UpdateDelete branch
conn('SQL: Find Contact (Det)',          'Code: Route by Match Count');
conn('Code: Route by Match Count',       'Switch: Match Count');
conn('Switch: Match Count',             'Code: Not Found Message',              0); // Zero
conn('Switch: Match Count',             'IF: Action is Update?',                1); // One
conn('Switch: Match Count',             'Code: Many Matches Message',           2); // Many
conn('Code: Not Found Message',         'Code: Build Module Result');
conn('Code: Many Matches Message',      'Code: Build Module Result');
conn('IF: Action is Update?',           'IF: Has Update Fields?',               0); // Update
conn('IF: Action is Update?',           'Code: Stage Delete Params',            1); // Delete
conn('IF: Has Update Fields?',          'Code: Stage Update Params',            0); // TRUE
conn('IF: Has Update Fields?',          'Code: No Fields To Update Message',    1); // FALSE
conn('Code: No Fields To Update Message', 'Code: Build Module Result');
conn('Code: Stage Update Params',       'SQL: Stage Pending Action');
conn('Code: Stage Delete Params',       'SQL: Stage Pending Action');
conn('SQL: Stage Pending Action',       'IF: Confirm Channel?');
conn('IF: Confirm Channel?',           'Code: Build API Pending Response',  0); // API
conn('IF: Confirm Channel?',           'Code: Build Confirmation Payload',  1); // Telegram
conn('Code: Build API Pending Response', 'Code: Build Module Result');
conn('Code: Build Confirmation Payload', 'HTTP: Send Confirmation');
conn('HTTP: Send Confirmation',         'Code: Build Module Result');

// Create branch
conn('Code: Expand New Contacts',       'SQL: Create Contact (Det)');
conn('SQL: Create Contact (Det)',        'Code: Build Create Summary Message');
conn('Code: Build Create Summary Message', 'Code: Build Module Result');

// Search branch
conn('Code: Build Search SQL',          'SQL: Search Contacts');
conn('SQL: Search Contacts',            'Code: Build Search Result');
conn('Code: Build Search Result',       'Code: Build Module Result');

// Count branch
conn('Code: Build Count SQL',           'SQL: Count Contacts');
conn('SQL: Count Contacts',             'Code: Build Count Result');
conn('Code: Build Count Result',        'Code: Build Module Result');

// None branch
conn('Code: Build None Message',        'Code: Build Module Result');

// ── Emit ───────────────────────────────────────────────────────────────────
write('cNtRoutrNL2SQL01', 'contact-router-nl2sql', '/workflows/contact-router-nl2sql.json', {
  errorWorkflow: 'eH4nd1erCRM7x2Qp',
});
