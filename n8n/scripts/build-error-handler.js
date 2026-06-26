#!/usr/bin/env node
'use strict';
const { createBuilder, src } = require('./lib/workflow-builder');

const { node, conn, write, uid } = createBuilder();

const PG_ROUTER  = { postgres: { id: 'JAwz8BcESuFCZEfv', name: 'n8n router' } };
const TELEGRAM   = { telegramApi: { id: 'EH5l7joevsd9xcwW', name: 'Telegram account' } };

// ── Trigger ────────────────────────────────────────────────────────────────
node('Error Trigger', 'n8n-nodes-base.errorTrigger', 1, {}, [100, 300]);

// ── Extract context ────────────────────────────────────────────────────────
node('Code: Extract Error Context', 'n8n-nodes-base.code', 2, { jsCode: src(function () {
  const exec = $json.execution || {};
  const customData = exec.customData || {};
  const workflow = $json.workflow || {};
  const errorObj = exec.error || {};

  const lastNode = errorObj.node?.name || '';
  const errorMsg = errorObj.message || 'unknown error';

  return [{ json: {
    chat_id:        customData.chat_id || '',
    log_id:         customData.log_id || '',
    tenant_schema:  customData.tenant_schema || '',
    workflow_name:  workflow.name || '',
    error_message:  errorMsg,
    error_node:     lastNode,
    text: 'Désolé, une erreur interne est survenue lors du traitement de votre message. Merci de réessayer dans quelques instants.',
  } }];
}) }, [320, 300]);

// ── Write error to execution_logs ──────────────────────────────────────────
node('IF: Has Log ID?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.log_id && !!$json.tenant_schema }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [540, 300]);

node('SQL: Log Error', 'n8n-nodes-base.postgres', 2.6, {
  operation: 'executeQuery',
  query: "UPDATE {{ $json.tenant_schema }}.execution_logs\nSET status = 'error', error_message = $2, error_node = $3, completed_at = NOW()\nWHERE id = $1::uuid",
  options: { queryReplacement: '={{ [$json.log_id, $json.error_message, $json.error_node] }}' },
}, [760, 200], { continueOnFail: true }, PG_ROUTER);

// ── Notify user via Telegram ───────────────────────────────────────────────
node('IF: Has Chat ID?', 'n8n-nodes-base.if', 2.3, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
    conditions: [{ id: uid(), leftValue: '={{ !!$json.chat_id }}', rightValue: true,
      operator: { type: 'boolean', operation: 'equals' } }],
    combinator: 'and',
  }, options: {},
}, [760, 400]);

node('Send Error Notice', 'n8n-nodes-base.telegram', 1.2, {
  operation: 'sendMessage',
  chatId: '={{ $json.chat_id }}',
  text: '={{ $json.text }}',
  additionalFields: {},
}, [980, 400], { retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 }, TELEGRAM);

// ── Connections ────────────────────────────────────────────────────────────
conn('Error Trigger',              'Code: Extract Error Context');
conn('Code: Extract Error Context', 'IF: Has Log ID?');
conn('IF: Has Log ID?',            'SQL: Log Error',     0); // TRUE
conn('IF: Has Log ID?',            'IF: Has Chat ID?',   1); // FALSE — skip log, still notify
conn('SQL: Log Error',             'IF: Has Chat ID?');
conn('IF: Has Chat ID?',           'Send Error Notice',  0); // TRUE

// ── Emit ───────────────────────────────────────────────────────────────────
write('eH4nd1erCRM7x2Qp', 'Error Handler: Notify User', '/workflows/error-handler.json');
