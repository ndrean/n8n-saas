#!/usr/bin/env node
'use strict';
const { createBuilder, src } = require('./lib/workflow-builder');

const { node, conn, write, uid } = createBuilder();

const WORKFLOW_ID = 'dAtAExP0rtCRM7q1';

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

// Data export has no pending-confirmation flow — stub returns immediately
node('Code: Build Resume Stub', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  return [{ json: {
    output: 'Aucune action en attente de confirmation.',
    action: 'none', routing_path: 'deterministic',
    log_id: input.log_id || null, chat_id: input.chat_id, skip_finalize: false,
  } }];
}) }, [820, 200]);

node('Code: Parse Classification Input', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  return [{ json: {
    action:         input.action        || 'dump',
    tenant_schema:  input.tenant_schema,
    chat_id:        input.chat_id,
    log_id:         input.log_id || null,
    processed_text: input.processed_text,
  } }];
}) }, [820, 500]);

// ── Per-day token aggregation over the last 30 days ──────────────────────
// Satisfies RGPD Art. 15 (AI interaction history) and ISO 42001 (AI audit
// trail with model attribution). Contacts/todos are omitted here — users
// already manage that data directly through the CRM interface.
node('SQL: Fetch Tenant Data', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: `WITH daily AS (
  SELECT
    (logged_at AT TIME ZONE 'UTC')::date            AS jour,
    COUNT(*)                                          AS interactions,
    COUNT(*) FILTER (WHERE routing_path = 'deterministic') AS deterministic,
    COUNT(*) FILTER (WHERE status = 'pending')        AS en_attente,
    COUNT(*) FILTER (WHERE status = 'confirmed')      AS confirmes,
    SUM(COALESCE(prompt_tokens,     0))               AS prompt_tokens,
    SUM(COALESCE(completion_tokens, 0))               AS completion_tokens,
    SUM(COALESCE(total_tokens,      0))               AS total_tokens
  FROM {{ $json.tenant_schema }}.execution_logs
  WHERE logged_at >= NOW() - INTERVAL '30 days'
  GROUP BY 1
  ORDER BY 1 DESC
)
SELECT
  json_agg(daily ORDER BY jour DESC) AS jours,
  SUM(interactions)                   AS total_interactions,
  SUM(prompt_tokens)                  AS total_prompt,
  SUM(completion_tokens)              AS total_completion,
  SUM(total_tokens)                   AS total_tokens,
  MIN(jour)                           AS depuis,
  MAX(jour)                           AS jusqu_au
FROM daily`,
  options: {},
}, [1040, 500], {}, PG_ROUTER);

node('Code: Build Dump Message', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const prev  = $('Code: Parse Classification Input').first().json;
  const row   = $input.first().json;
  const jours = row.jours || [];

  const totalInteractions = Number(row.total_interactions || 0);
  const totalPrompt       = Number(row.total_prompt       || 0);
  const totalCompletion   = Number(row.total_completion   || 0);
  const totalTokens       = Number(row.total_tokens       || 0);

  // Mistral small pricing: $0.10/M input, $0.30/M output
  const costIn  = (totalPrompt     / 1_000_000 * 0.10).toFixed(4);
  const costOut = (totalCompletion / 1_000_000 * 0.30).toFixed(4);
  const costTot = (parseFloat(costIn) + parseFloat(costOut)).toFixed(4);

  const fmtDay = d => {
    const tokens = Number(d.total_tokens || 0);
    const det    = Number(d.deterministic || 0);
    return '• ' + d.jour +
           ' : ' + d.interactions + ' msg' +
           ' / ' + tokens + ' tokens' +
           ' / ' + det + ' déterministes';
  };

  let out = '📊 Rapport IA — 30 derniers jours\n';
  out += '(RGPD Art. 15 · ISO 42001)\n';
  out += '─'.repeat(36) + '\n\n';

  if (totalInteractions === 0) {
    out += 'Aucune activité sur la période.';
  } else {
    out += '📈 Résumé\n';
    out += '  Interactions    : ' + totalInteractions + '\n';
    out += '  Tokens entrée   : ' + totalPrompt + '\n';
    out += '  Tokens sortie   : ' + totalCompletion + '\n';
    out += '  Tokens total    : ' + totalTokens + '\n';
    out += '  Coût estimé     : ~$' + costTot + ' USD\n';
    out += '    (entrée $' + costIn + ' + sortie $' + costOut + ')\n\n';

    out += '📅 Par jour\n';
    out += jours.map(fmtDay).join('\n');
  }

  out += '\n\n─'.repeat(36) + '\n';
  out += 'Tarifs : Mistral small $0.10/M entrée, $0.30/M sortie.\n';
  out += 'NULL tokens = réponse via modèle local (Ollama, non facturé).\n';
  out += 'Pour l\'export complet (contacts, tâches, logs JSON),\n';
  out += 'contactez votre administrateur.';

  if (out.length > 3900) {
    out = out.slice(0, 3900) + '\n[... tronqué]';
  }

  return [{ json: {
    output:        out,
    action:        'dump',
    routing_path:  'deterministic',
    log_id:        prev.log_id || null,
    chat_id:       prev.chat_id,
    skip_finalize: false,
  } }];
}) }, [1260, 500]);

// ── Final output ───────────────────────────────────────────────────────────
node('Code: Build Module Result', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const input = $input.first().json;
  return [{ json: {
    output:        input.output        || '',
    action:        input.action        || 'dump',
    routing_path:  input.routing_path  || 'deterministic',
    log_id:        input.log_id        || null,
    chat_id:       input.chat_id       || null,
    skip_finalize: input.skip_finalize || false,
  } }];
}) }, [1480, 400]);

// ── Connections ────────────────────────────────────────────────────────────
conn('Execute Workflow Trigger',       'IF: Mode Is Resume Pending?');
conn('IF: Mode Is Resume Pending?',    'Code: Build Resume Stub',          0); // TRUE
conn('IF: Mode Is Resume Pending?',    'Code: Parse Classification Input', 1); // FALSE
conn('Code: Build Resume Stub',        'Code: Build Module Result');
conn('Code: Parse Classification Input', 'SQL: Fetch Tenant Data');
conn('SQL: Fetch Tenant Data',         'Code: Build Dump Message');
conn('Code: Build Dump Message',       'Code: Build Module Result');

// ── Emit ───────────────────────────────────────────────────────────────────
write(WORKFLOW_ID, 'data-router', '/workflows/data-router.json', {
  errorWorkflow: 'eH4nd1erCRM7x2Qp',
});
