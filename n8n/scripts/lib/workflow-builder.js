const crypto = require('crypto');
const fs = require('fs');

// Extract a function's body as a string for use as n8n jsCode.
// The function is never called — it's just a syntax-highlighted container
// for the code string. n8n globals ($input, $json, $()) are not available
// in Node.js scope, but that's fine: they're never evaluated here.
function src(fn) {
  const s = fn.toString();
  return s.slice(s.indexOf('{') + 1, s.lastIndexOf('}')).trim();
}

// Read a prompt template from disk and inject it as a const into jsCode.
// The template uses {{USER_MESSAGE}} as the runtime placeholder; the returned
// jsCode replaces it with the value of `inputField` at n8n execution time.
function injectPrompt(promptPath, inputField, handlerFn) {
  const template = fs.readFileSync(promptPath, 'utf8').trim();
  return [
    `const PROMPT_TEMPLATE = ${JSON.stringify(template)};`,
    `const prompt = PROMPT_TEMPLATE.replace('{{USER_MESSAGE}}', ${inputField});`,
    src(handlerFn),
  ].join('\n');
}

function createBuilder() {
  const nodes = [];
  const connections = {};

  function uid() { return crypto.randomUUID(); }

  function node(name, type, ver, params, pos, extra = {}, credentials = null) {
    const n = { parameters: params, type, typeVersion: ver, position: pos, id: uid(), name, ...extra };
    if (credentials) n.credentials = credentials;
    nodes.push(n);
    return name;
  }

  function conn(src, dst, si = 0, di = 0) {
    if (!connections[src]) connections[src] = { main: [] };
    while (connections[src].main.length <= si) connections[src].main.push([]);
    connections[src].main[si].push({ node: dst, type: 'main', index: di });
  }

  function connAi(src, dst) {
    if (!connections[src]) connections[src] = {};
    if (!connections[src].ai_languageModel) connections[src].ai_languageModel = [[]];
    connections[src].ai_languageModel[0].push({ node: dst, type: 'ai_languageModel', index: 0 });
  }

  function switchCond(leftValue, rightValue) {
    return {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid(), leftValue, rightValue, operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and'
      }
    };
  }

  function switchCondNum(leftValue, rightValue) {
    return {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: uid(), leftValue, rightValue, operator: { type: 'number', operation: 'equals' } }],
        combinator: 'and'
      }
    };
  }

  function write(id, name, outPath, extraSettings = {}) {
    const wf = { id, name, nodes, connections, active: false, settings: { executionOrder: 'v1', ...extraSettings }, pinData: {} };
    fs.writeFileSync(outPath, JSON.stringify(wf, null, 2));
    console.log(`wrote ${outPath}  (${nodes.length} nodes)`);
  }

  return { node, conn, connAi, switchCond, switchCondNum, write, uid };
}

module.exports = { createBuilder, src, injectPrompt };
