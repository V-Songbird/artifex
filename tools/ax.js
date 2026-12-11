'use strict';
// Scores an agent run from the JSONL transcript a Claude Code subagent leaves,
// and compares two scores. It counts calls, reads and refusals; it judges nothing
// about what the run made.
const fs = require('fs');
const path = require('path');

const USAGE = 'usage: node tools/ax.js <transcript.jsonl> [--root <library root>] | node tools/ax.js --compare <a.json> <b.json>';
const refuse = (cause) => new Error('ax: ' + cause + '\n' + USAGE);

const norm = (p) => String(p).replace(/\\+/g, '/').replace(/\/+$/, '');
// An Artifex tool run: `tools/<file>.js`, `npm run`, or the `artifex` bin where a
// command starts (`artifex still`, `npx artifex film`, `node_modules/.bin/artifex page`).
const TOOL_COMMAND = /(?:^|[\s"'/])tools\/[\w.-]+\.js\b|\bnpm\b[^|;&]*\brun\b|(?:^|[;&|(]\s*)(?:npx\s+(?:-\S+\s+)*)?(?:[^\s;&|()]*\/)?artifex(?:\.cmd)?\s+[a-z]/m;
// An Artifex tool names what it wrote first: `still: <file>.svg: ...`, or a page
// or sheet as `<file>.html  12.3 kB`. Under --json it prints a record instead.
const OUTPUT_LINE = /^\s*(?:\d+\t)?(?:[a-z][\w -]*: \S[^\n]*\.(?:png|svg|mp4|html): |\S[^\n]*\.(?:png|svg|mp4|html) {2}\d)/im;
const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;
// A tool of an MCP server named for Artifex; still, film, page and seeds write a file.
const ARTIFEX_MCP = /^mcp__.*artifex.*__/i;
const MCP_OUTPUT = /__(?:still|film|page|seeds)$/;
// A hook or permission denial is the harness's, not the tool's.
const HARNESS = /^(?:\S+ hook (?:error|blocking)|Permission (?:to use|for this) |<tool_use_error>|The user doesn't want )/;

const text = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((b) => b.type === 'text' ? b.text : '').join('') : '';

// The JSON objects a result holds one per line: a --json record or a seeds
// --inspect readout. A Read numbers its lines.
function records(body) {
  const out = [];
  for (const line of body.split('\n')) {
    const s = line.replace(/^\s*\d+\t/, '').trim();
    if (!s.startsWith('{') || !s.endsWith('}')) continue;
    try {
      const value = JSON.parse(s);
      if (value && typeof value === 'object' && !Array.isArray(value)) out.push(value);
    } catch { /* a line that only looks like JSON */ }
  }
  return out;
}
const wroteFiles = (r) => (r.ok === true && Array.isArray(r.outputs) && r.outputs.length > 0) || (r.inspect !== null && typeof r.inspect === 'object');
const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find((l) => l) ?? '';

// A command's own `echo "exit=$?"` turns a failing tool into a result with no error.
function exitOf(result, shell) {
  const body = text(result.content);
  const marked = /^Exit code (\d+)/.exec(body);
  if (marked) return Number(marked[1]);
  const echoed = shell ? [...body.matchAll(/\bexit[ =:]\s*(\d+)\s*$/gim)].map((m) => Number(m[1])) : [];
  if (echoed.length) return Math.max(...echoed);
  return result.is_error ? null : 0;
}

function score(lines, root) {
  const base = norm(root).toLowerCase() + '/';
  const under = (p) => (norm(p).toLowerCase() + '/').startsWith(base);
  const relative = (p) => { const n = norm(p); return under(n) ? n.slice(base.length) || '.' : n; };
  const calls = [], results = new Map(), usage = new Map();
  let model = null, first = null, last = null;
  for (const row of lines) {
    if (row.timestamp) { const t = Date.parse(row.timestamp); first = first ?? t; last = t; }
    const content = row.message?.content;
    if (row.type === 'assistant') {
      model = model ?? row.message.model ?? null;
      if (row.message.usage && row.message.id) usage.set(row.message.id, row.message.usage);
      for (const c of content || []) if (c.type === 'tool_use' && c.name !== 'SubagentHandback') calls.push(c);
    } else if (row.type === 'user' && Array.isArray(content)) {
      for (const c of content) if (c.type === 'tool_result') results.set(c.tool_use_id, c);
    }
  }
  const record = { toolCalls: calls.length, callsToFirstOutput: null, refusals: [], reads: { files: {}, core: 0, docs: 0, total: 0 }, imageReads: 0, tokens: null, wallMs: first === null ? null : last - first, model };
  calls.forEach((call, i) => {
    const result = results.get(call.id);
    if (!result) return;
    const body = text(result.content);
    const command = call.input?.command;
    const toolCommand = typeof command === 'string' && TOOL_COMMAND.test(norm(command));
    const exit = exitOf(result, typeof command === 'string');
    const json = records(body);
    const refused = json.find((r) => r.ok === false);
    const said = refused && firstLine(refused.error?.message ?? refused.error);
    const mcp = ARTIFEX_MCP.test(call.name);
    if (toolCommand && (exit > 0 || refused)) {
      const own = body.replace(/^Exit code \d+\n/, '').split('\n').map((l) => l.trim())
        .filter((l) => l && !/^exit[ =:]\s*\d+$/i.test(l) && !/^(?:npm|>) /.test(l));
      record.refusals.push({ call: i + 1, exit, line: said || (own.find((l) => /^[a-z][\w -]*: /.test(l)) ?? own[0] ?? '') });
    } else if (mcp && (refused || (result.is_error && !HARNESS.test(body)))) {
      record.refusals.push({ call: i + 1, exit: null, line: said || firstLine(body) });
    }
    const file = call.input?.file_path ?? (call.name === 'Grep' ? call.input?.path ?? '.' : undefined);
    const inRoot = file !== undefined && (file === '.' || under(file));
    const wrote = OUTPUT_LINE.test(body) || json.some(wroteFiles) || (mcp && MCP_OUTPUT.test(call.name));
    if (record.callsToFirstOutput === null && !inRoot && !result.is_error && exit === 0 && !refused && wrote) record.callsToFirstOutput = i + 1;
    if ((call.name === 'Read' || call.name === 'Grep') && file && !result.is_error) {
      const key = file === '.' ? '.' : relative(file);
      if (call.name === 'Read' && IMAGE.test(key) && Array.isArray(result.content) && result.content.some((b) => b.type === 'image')) {
        if (!inRoot) record.imageReads++;
        return;
      }
      const bytes = Buffer.byteLength(body);
      record.reads.files[key] = (record.reads.files[key] || 0) + bytes;
      record.reads.total += bytes;
      if (/^core(?:$|\/[^/]+\.js$)/.test(key)) record.reads.core += bytes;
      if (/^docs(?:$|\/)/.test(key)) record.reads.docs += bytes;
    }
  });
  if (usage.size) {
    record.tokens = { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };
    for (const u of usage.values()) {
      record.tokens.input += u.input_tokens || 0;
      record.tokens.cacheCreation += u.cache_creation_input_tokens || 0;
      record.tokens.cacheRead += u.cache_read_input_tokens || 0;
      record.tokens.output += u.output_tokens || 0;
    }
  }
  return record;
}

function flatten(value, prefix = '', out = {}) {
  if (Array.isArray(value)) out[prefix] = value.length;
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) flatten(v, prefix ? prefix + '.' + k : k, out);
  else out[prefix] = value;
  return out;
}

// Each field that differs, with b minus a where both are numbers; a list compares by its length.
function compare(a, b) {
  const fa = flatten(a), fb = flatten(b), out = {};
  for (const key of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    const x = fa[key] ?? null, y = fb[key] ?? null;
    if (x === y) continue;
    out[key] = typeof x === 'number' && typeof y === 'number' ? { a: x, b: y, delta: y - x } : { a: x, b: y };
  }
  return out;
}

function readJson(file, what) {
  let source;
  try { source = fs.readFileSync(file, 'utf8'); } catch { throw refuse(`cannot read ${what} ${file}`); }
  try { return JSON.parse(source); } catch (error) { throw new Error(`ax: ${what} ${file} is not JSON: ${error.message}`); }
}

function main(args = process.argv.slice(2)) {
  if (args.includes('--help') || args.includes('-h')) return console.log(USAGE);
  if (args[0] === '--compare') {
    if (args.length !== 3) throw refuse('--compare takes two records, got ' + (args.length - 1));
    return console.log(JSON.stringify(compare(readJson(args[1], 'record'), readJson(args[2], 'record'))));
  }
  let root = path.resolve(__dirname, '..'), transcript = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--root') {
      if (args[i + 1] === undefined || args[i + 1].startsWith('-')) throw refuse('--root needs the library root');
      root = args[++i];
    } else if (args[i].startsWith('-')) throw refuse('unknown option ' + args[i]);
    else if (transcript) throw refuse('name one transcript, got ' + transcript + ' and ' + args[i]);
    else transcript = args[i];
  }
  if (!transcript) throw refuse('name the transcript .jsonl to score');
  let source;
  try { source = fs.readFileSync(transcript, 'utf8'); } catch { throw refuse('cannot read transcript ' + transcript); }
  const lines = source.split('\n').filter((l) => l.trim()).map((l, i) => {
    try { return JSON.parse(l); } catch { throw new Error(`ax: line ${i + 1} of ${transcript} is not JSON; give the .jsonl a subagent run leaves`); }
  });
  console.log(JSON.stringify(score(lines, root)));
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { score, compare, main };
