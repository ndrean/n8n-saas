#!/usr/bin/env node
'use strict';
/**
 * Contract check: every param field name declared in
 * module_registry.params_schema must appear as a quoted string literal
 * in the corresponding workflow builder file.
 *
 * Catches the class of bug where the LLM is told to extract "search_phone"
 * (from the registry) but the workflow code checks for a different name.
 *
 * Usage:  node n8n/scripts/check-contracts.js
 * Exit:   0 = all OK, 1 = mismatch found (deploy should be blocked)
 */
const { spawnSync } = require('child_process');
const fs   = require('fs');
const path = require('path');

const ROOT       = path.resolve(__dirname, '../..');
const SCRIPTS    = __dirname;

// Map registry workflow_name → builder filename
const BUILDER_MAP = {
  contacts: 'build-contact-router.js',
  todos:    'build-todo-router.js',
  data:     'build-data-router.js',
};

// Fields that appear in builder code for structural reasons, not as CRM params
const STRUCTURAL = new Set([
  'tenant_schema', 'chat_id', 'log_id', 'processed_text', 'action', 'mode',
  'proposed_params', 'pending_log_id', 'callback_query_id', 'workflow',
  'skip_finalize', 'output', 'routing_path', 'subject', 'status',
]);

function queryRegistry() {
  const sql = [
    'SELECT',
    '  m.workflow_name,',
    "  json_agg(f->>'name' ORDER BY f->>'name')",
    "  FILTER (WHERE f->>'name' IS NOT NULL AND f->>'name' != '')",
    '  AS fields',
    'FROM global_registry.module_registry m,',
    'LATERAL jsonb_array_elements(',
    "  COALESCE(m.params_schema->'required','[]'::jsonb) ||",
    "  COALESCE(m.params_schema->'optional','[]'::jsonb)",
    ') AS f',
    'WHERE m.active = true',
    'GROUP BY m.workflow_name',
    'ORDER BY m.workflow_name;',
  ].join(' ');

  const r = spawnSync('docker', [
    'compose', 'exec', '-T', 'postgres',
    'psql', '-U', 'postgres_admin', '-d', 'app_workspace',
    '-t', '-A', '-c', sql,
  ], { cwd: ROOT, encoding: 'utf8' });

  if (r.status !== 0) {
    throw new Error('Registry query failed:\n' + (r.stderr || r.stdout));
  }

  const result = {};
  for (const line of r.stdout.split('\n')) {
    const pipe = line.indexOf('|');
    if (pipe < 0) continue;
    const workflow = line.slice(0, pipe).trim();
    const raw      = line.slice(pipe + 1).trim();
    if (!raw || raw === 'null') continue;
    try {
      const fields = JSON.parse(raw).filter(f => f && !STRUCTURAL.has(f));
      if (fields.length > 0) result[workflow] = fields;
    } catch (_) { /* skip malformed rows */ }
  }
  return result;
}

function checkBuilder(workflow, fields) {
  const builder = BUILDER_MAP[workflow];
  if (!builder) return { skipped: true, reason: `no builder mapped for "${workflow}"` };

  const src = fs.readFileSync(path.join(SCRIPTS, builder), 'utf8');
  // Match the field name as a whole identifier (covers params.X, j.X, $json.X, 'X', "X", X:)
  const missing = fields.filter(f => !new RegExp('\\b' + f + '\\b').test(src));
  return { skipped: false, missing };
}

// ── Run ────────────────────────────────────────────────────────────────────
let allOk = true;

console.log('=== Contract check: registry params vs builder field names ===');

let registry;
try {
  registry = queryRegistry();
} catch (e) {
  console.error('Could not query registry:', e.message);
  process.exit(1);
}

if (Object.keys(registry).length === 0) {
  console.log('  No param fields found in registry (empty or all structural). Nothing to check.');
  process.exit(0);
}

for (const [workflow, fields] of Object.entries(registry)) {
  const { skipped, reason, missing } = checkBuilder(workflow, fields);
  if (skipped) {
    console.log(`  [SKIP] ${workflow}: ${reason}`);
    continue;
  }
  if (missing.length === 0) {
    console.log(`  [OK]   ${workflow}: ${fields.join(', ')}`);
  } else {
    console.error(`  [FAIL] ${workflow}: in registry but missing from builder: ${missing.join(', ')}`);
    console.error(`         → update build-${workflow.replace('s','')}*-router.js or fix the registry schema`);
    allOk = false;
  }
}

if (!allOk) {
  console.error('\nContract check FAILED — aborting deploy.');
  process.exit(1);
}
console.log('\nAll contracts OK.');
