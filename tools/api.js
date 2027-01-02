#!/usr/bin/env node
'use strict';

// What a library export takes, read from its source itself, so there is no
// second copy to keep: its file and line, the comment directly above it, its
// parameter line with the defaults as written, an options destructure in its
// body, and the keys its body reads from its options. An export with no
// comment above it also gets each line of docs/apis/*.md that names it in
// code, and the lines that define it there. A function that returns an object
// of functions declared in its body, as a factory does, also gets each of
// those. The modules are core/*.js and the shared ones of skills/art/styles/:
// styles/paint, styles/render and styles/kit.
//
//   node tools/api.js                     the modules
//   node tools/api.js <module>            one line per export, in export order,
//                                         each method it returns indented below
//   node tools/api.js <module> <export>   that export, then its methods; also <module>.<export>
//   node tools/api.js <module> <method>   a method an export returns
//   node tools/api.js <export>            that export, from the module that exports it
//
// Any number of these in one call, each printed in turn; --json prints them
// all as one record.

const fs = require('node:fs');
const path = require('node:path');
const { blank } = require('./js-comments.js');
const { closest, hint } = require('./piece-input.js');
const { success, failure } = require('./record.js');

const ROOT = path.resolve(__dirname, '..');
const DOCS = path.join(ROOT, 'docs', 'apis');
const SHARED = ['paint', 'render', 'kit'].map((name) => ['styles/' + name, 'skills/art/styles/' + name + '.js']);
const MODULES = new Map([
  ...fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js')).map((f) => [f.slice(0, -3), 'core/' + f]),
  ...SHARED.filter(([, file]) => fs.existsSync(path.join(ROOT, file))),
]);
const USAGE = 'usage: art api [<module> [<export>] | <module>.<export> | <export>]... [--json]';
const MAX_POINTERS = 10;
const BODY_LINES = 5;
const DEFINITION_LINES = 12;
const DEFINITION_CHARS = 2000;
const refuse = (cause) => new Error('api: ' + cause + '\n' + USAGE);
const flat = (text) => text.replace(/\s+/g, ' ').trim();

const sources = new Map();
function source(file) {
  if (!sources.has(file)) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    sources.set(file, { text, code: blank(text), lines: text.split('\n').map((line) => line.replace(/\r$/, '')) });
  }
  return sources.get(file);
}

/** The module a word names (`field`, `core/field.js`, `kit`, `art/styles/kit.js`), or null; `render` is core/render.js, the other is `styles/render`. */
function moduleOf(word) {
  const stem = word.replace(/\\/g, '/').replace(/^(?:(?:(?:skills\/)?art(?:ifex)?|@oscinium\/art)\/)?(?:core\/)?/, '').replace(/\.js$/, '');
  if (MODULES.has(stem)) return stem;
  return MODULES.has('styles/' + stem) ? 'styles/' + stem : null;
}

const exportsOf = (mod) => Object.keys(require(path.join(ROOT, MODULES.get(mod))));

/** The index of the bracket that closes the one at `open` in blanked code, or -1. */
function closing(code, open) {
  for (let i = open, depth = 0; i < code.length; i++) {
    if ('({['.includes(code[i])) depth++;
    else if (')}]'.includes(code[i]) && --depth === 0) return i;
  }
  return -1;
}

/** Blanked code split at the commas outside its brackets. */
function commaParts(code) {
  const parts = [];
  for (let i = 0, depth = 0, start = 0; i <= code.length; i++) {
    if (i === code.length || (code[i] === ',' && depth === 0)) { parts.push(code.slice(start, i)); start = i + 1; }
    else if ('({['.includes(code[i])) depth++;
    else if (')}]'.includes(code[i])) depth--;
  }
  return parts;
}

/** The parameter names of a parameter list, as blanked code; destructured parameters have none. */
function paramNames(params) {
  return commaParts(params).map((part) => (/^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(part) || [])[1]).filter(Boolean);
}

/** The keys an object destructure names, from the blanked code between its braces. */
function destructured(inner) {
  return commaParts(inner).map((part) => (/^\s*([A-Za-z_$][\w$]*)/.exec(part) || [])[1]).filter(Boolean);
}

/** The comment directly above line `i` (0-based): one block comment, or a run of line comments. */
function comment(lines, i) {
  let top = i;
  if (/\*\/\s*$/.test(lines[i - 1] || '')) {
    top = i - 1;
    while (top >= 0 && !/^\s*\/\*/.test(lines[top])) top--;
    if (top < 0) return null;
  } else while (top > 0 && /^\s*\/\//.test(lines[top - 1])) top--;
  if (top === i) return null;
  const indent = /^\s*/.exec(lines[top])[0].length;
  return lines.slice(top, i).map((line) => line.slice(Math.min(indent, /^\s*/.exec(line)[0].length)));
}

const escape = (name) => name.replace(/\$/g, '\\$');
const declares = (id, indent, flags) => new RegExp(`^${indent}(async[ \\t]+)?function[ \\t]*\\*?[ \\t]*${id}[ \\t]*\\(|^${indent}(?:const|let|var)[ \\t]+${id}[ \\t]*=|^${indent}class[ \\t]+${id}\\b`, flags);

/**
 * Where `file` (core/x.js, or x.js for core) declares `name`, following one
 * `const { name } = require('./x.js')` to x.js: { file, line, comment,
 * signature, destructure, reads, body }, or { file, signature } when no
 * top-level declaration of that name is found.
 */
function lookup(file, name) {
  if (!file.includes('/')) file = 'core/' + file;
  const { text, code } = source(file);
  const id = escape(name);
  const found = declares(id, '', 'm').exec(code) || declares(id, '[ \\t]*', 'm').exec(code);
  if (!found) {
    const from = new RegExp(`^[ \\t]*const[ \\t]*\\{[^}]*\\b${id}\\b[^}]*\\}[ \\t]*=[ \\t]*require\\(`, 'm').exec(code);
    const target = from && /^\s*['"](\.\.?\/[\w./-]+\.js)['"]/.exec(text.slice(from.index + from[0].length));
    const next = target && path.posix.join(path.posix.dirname(file), target[1]);
    if (next && next !== file && !next.startsWith('..') && fs.existsSync(path.join(ROOT, next))) return lookup(next, name);
    return { file, signature: `${name}: ${typeof require(path.join(ROOT, file))[name]}, with no top-level declaration of that name` };
  }
  return declaration(file, name, found);
}

/**
 * The keys the blanked code from `start` to `end` reads from each parameter in
 * `params`, as `param.key` or by destructuring it, `length` aside, without the
 * keys of `shown`, the destructure printed as is: { param: [key, ...] }.
 */
function readsOf(code, start, end, params, shown) {
  const body = code.slice(start, end), reads = {};
  for (const param of params) {
    const id = escape(param), keys = [];
    for (const m of body.matchAll(new RegExp(`(?:const|let|var)\\s*\\{`, 'g'))) {
      const open = start + m.index + m[0].length - 1, close = closing(code, open);
      if (close > 0 && new RegExp(`^\\s*=\\s*${id}(?![\\w$])`).test(code.slice(close + 1, close + 80))) keys.push(...destructured(code.slice(open + 1, close)));
    }
    for (const m of body.matchAll(new RegExp(`(?<![\\w$.])${id}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)(?![\\w$])(?!\\s*\\()(?!\\s*=(?!=))`, 'g'))) keys.push(m[1]);
    const left = [...new Set(keys)].filter((key) => key !== 'length' && !(shown && shown.param === param && shown.keys.includes(key)));
    if (left.length) reads[param] = left;
  }
  return Object.keys(reads).length ? reads : null;
}

/** What the declaration of `name` that `found` matched in `file` takes, as lookup() returns it. */
function declaration(file, name, found) {
  const { text, code, lines } = source(file);
  const line = text.slice(0, found.index).split('\n').length;
  const after = found.index + found[0].length;
  const isClass = /^\s*class/.test(found[0]);
  let open = -1, signature, async = found[1] ? 'async ' : '';
  if (found[0].trimEnd().endsWith('(')) open = after - 1;
  else if (isClass) {
    const body = code.indexOf('{', after), ctor = /\bconstructor\s*\(/.exec(code.slice(body, closing(code, body)));
    if (ctor) open = body + ctor.index + ctor[0].length - 1;
    signature = 'new ' + name + (ctor ? '' : '()');
  } else {
    const rest = /^\s*(async\s+)?(?:function\b[^(]*)?/.exec(code.slice(after));
    const start = after + rest[0].length;
    if (rest[1]) async = 'async ';
    if (code[start] === '(' && (/\bfunction\b/.test(rest[0]) || /^\s*=>/.test(code.slice(closing(code, start) + 1)))) open = start;
    else {
      const one = /^([A-Za-z_$][\w$]*)\s*=>/.exec(code.slice(start));
      if (one) signature = `${async}${name}(${one[1]})`;
      else signature = `${name} = ${flat(text.slice(start, text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start))).slice(0, 120)}`;
    }
  }
  let destructure = null, reads = null, body = null;
  if (open >= 0) {
    const close = closing(code, open);
    signature = (signature || async + name) + '(' + flat(text.slice(open + 1, close)) + ')';
    const params = code.slice(open + 1, close), names = paramNames(params);
    const brace = /^\s*(?:=>\s*)?\{/.exec(code.slice(close + 1));
    if (brace && !isClass) body = [close + brace[0].length, closing(code, close + brace[0].length)];
    // A function's options are its parameters that default to {}, and its last one.
    const options = commaParts(params).map((part, i, all) => (/=\s*\{\s*\}\s*$/.test(part) || i === all.length - 1 ? (/^\s*([A-Za-z_$][\w$]*)/.exec(part) || [])[1] : null)).filter(Boolean);
    const first = text.slice(0, close).split('\n').length;
    const last = body ? text.slice(0, body[1]).split('\n').length : first + BODY_LINES;
    let shown = null;
    for (let i = first; i < Math.min(last, lines.length); i++) {
      const m = /^\s*(?:const|let)\s*\{.*\}\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(lines[i]);
      if (!m || !names.includes(m[1])) continue;
      destructure = lines[i].trim();
      const blanked = code.slice(text.split('\n').slice(0, i).join('\n').length + 1).split('\n')[0];
      shown = { param: m[1], keys: destructured(blanked.slice(blanked.indexOf('{') + 1, closing(blanked, blanked.indexOf('{')))) };
      break;
    }
    if (body) reads = readsOf(code, body[0], body[1], options, shown);
  }
  return { file, line, comment: comment(lines, line - 1), signature, destructure, reads, body };
}

/**
 * The functions the object that `found`'s body returns last at its own depth
 * holds, each declared in that body and named shorthand (`{ render }`) or as
 * `key: name`: { returns, methods: [{ key, ...lookup() }] }, or null.
 */
function methods(file, found) {
  if (!found.body) return null;
  const { text, code } = source(file);
  const [start, end] = found.body, ret = /return\s*\{/y;
  let at = -1;
  for (let i = start + 1, depth = 0; i < end; i++) {
    if ('({['.includes(code[i])) depth++;
    else if (')}]'.includes(code[i])) depth--;
    else if (depth === 0 && code[i] === 'r' && !/[\w$]/.test(code[i - 1]) && ((ret.lastIndex = i), ret.test(code))) at = ret.lastIndex - 1;
  }
  if (at < 0) return null;
  const close = closing(code, at), own = [];
  for (const part of commaParts(code.slice(at + 1, close))) {
    const m = /^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*)\s*)?$/.exec(part);
    if (!m) continue;
    const inner = declares(escape(m[2] || m[1]), '[ \\t]*', 'gm');
    inner.lastIndex = start;
    const hit = inner.exec(code);
    if (!hit || hit.index > end) continue;
    const decl = declaration(file, m[1], hit);
    if (/^(?:async )?[\w$]+\(/.test(decl.signature)) own.push({ key: m[1], ...decl });
  }
  return own.length ? { returns: flat(text.slice(at, close + 1)).slice(0, 120), methods: own } : null;
}

const docs = new Map();
function docLines(doc) {
  if (!docs.has(doc)) docs.set(doc, fs.readFileSync(path.join(DOCS, doc), 'utf8').split('\n').map((line) => line.replace(/\r$/, '')));
  return docs.get(doc);
}

/** Each line of docs/apis/*.md that names `name` in code: [{ doc, i, text }]. */
function pointers(name) {
  if (!fs.existsSync(DOCS)) return [];
  const named = new RegExp('`' + escape(name) + '[`(]');
  const found = [];
  for (const doc of fs.readdirSync(DOCS).filter((f) => f.endsWith('.md')).sort()) {
    docLines(doc).forEach((text, i) => { if (named.test(text)) found.push({ doc, i, text }); });
  }
  return found;
}

/**
 * The docs lines that define `name`: the first table row, heading or paragraph
 * that opens with `` `name( ``, with the rest of its paragraph; at most 12
 * lines and 2000 characters: { at, lines }, or null. A line that only mentions
 * the call, in prose about something else, defines nothing.
 */
function definition(name, hits) {
  const call = '`' + name + '(';
  const hit = hits.find((h) => h.text.replace(/^\s*(?:\|\s*|#+\s*|[-*]\s+)?/, '').startsWith(call));
  if (!hit) return null;
  const all = docLines(hit.doc), lines = [hit.text];
  if (!/^\s*\|/.test(hit.text)) {
    let i = hit.i + 1;
    if (/^#/.test(hit.text)) while (i < all.length && !all[i].trim()) i++;
    for (; i < all.length && all[i].trim() && !/^#/.test(all[i]) && lines.length < DEFINITION_LINES; i++) lines.push(all[i]);
  }
  let room = DEFINITION_CHARS;
  const kept = [];
  for (const line of lines) {
    if (room <= 0) break;
    kept.push(line.length > room ? line.slice(0, room - 1) + '…' : line);
    room -= line.length;
  }
  return { at: `docs/apis/${hit.doc}:${hit.i + 1}`, lines: kept };
}

/** The first sentence of a comment, without its markers, at most 120 characters. */
function summary(lines) {
  const text = flat(lines.map((line) => line.replace(/^\s*(?:\/\*\*?|\*\/|\*|\/\/)\s?/, '').replace(/\*\/\s*$/, '')).join(' '));
  const sentence = (/^.*?[.!?](?=\s+[A-Z]|\s*$)/.exec(text) || [text])[0];
  return sentence.length > 120 ? sentence.slice(0, 119) + '…' : sentence;
}

/** A declaration as a record's fields. */
const entry = (found) => ({
  at: found.line ? `${found.file}:${found.line}` : found.file,
  comment: found.comment || null, signature: found.signature, destructure: found.destructure || null, reads: found.reads || null,
});

/** An export of `file`, with its docs when it has no comment and the methods it returns. */
function exportRecord(file, name, modules) {
  const found = lookup(file, name), own = methods(found.file, found);
  const record = { kind: 'export', name, modules, ...entry(found) };
  if (!found.comment) {
    const hits = pointers(name);
    record.docs = { at: hits.slice(0, MAX_POINTERS).map((h) => `docs/apis/${h.doc}:${h.i + 1}`), more: Math.max(0, hits.length - MAX_POINTERS), definition: definition(name, hits) };
  }
  if (own) Object.assign(record, { returns: own.returns, methods: own.methods.map((m) => ({ name: m.key, ...entry(m) })) });
  return record;
}

/** Every method named `name` that an export of `file` returns, as records. */
function methodRecords(file, name) {
  const out = [];
  for (const n of exportsOf(moduleOf(file))) {
    const found = lookup(file, n), method = (methods(found.file, found)?.methods || []).find((m) => m.key === name);
    if (method) out.push({ kind: 'method', name, of: n, module: file, ...entry(method) });
  }
  return out;
}

/** One line per export of `mod`, with each method it returns. */
function moduleRecord(mod) {
  const file = MODULES.get(mod);
  return {
    kind: 'module', module: file,
    exports: exportsOf(mod).map((n) => {
      const found = lookup(file, n);
      const own = (methods(found.file, found)?.methods || []).map((m) => ({ name: m.key, signature: m.signature, summary: m.comment ? summary(m.comment) : null }));
      return { name: n, signature: found.signature, summary: found.comment ? summary(found.comment) : null, ...(own.length ? { methods: own } : {}) };
    }),
  };
}

/** What a word, or a module and a word, names: { records } or { cause }. */
function resolve(query) {
  const { mod, name } = query;
  if (mod === null) {
    const near = closest(query.given, [...MODULES.keys(), 'kit', 'paint']);
    return { cause: `no module ${query.given}; ` + (near ? 'the closest is ' + near : 'the modules are ' + [...MODULES.keys()].join(', ')) };
  }
  if (name === undefined) return { records: [moduleRecord(mod)] };
  if (mod) {
    const file = MODULES.get(mod), names = exportsOf(mod);
    if (names.includes(name)) return { records: [exportRecord(file, name, [file])] };
    const records = methodRecords(file, name);
    if (records.length) return { records };
    const keys = names.flatMap((n) => { const found = lookup(file, n); return (methods(found.file, found)?.methods || []).map((m) => m.key); });
    const owners = [...MODULES].filter(([m]) => m !== mod && exportsOf(m).includes(name)).map(([, f]) => f);
    const near = closest(name, [...names, ...keys]);
    return { cause: `${file} has no export ${name}; ` + (owners.length ? `${owners.join(', ')} ${owners.length > 1 ? 'export' : 'exports'} ${name}`
      : near ? 'the closest is ' + near : `${hint('api', mod)} lists them`) };
  }
  // A bare name: every module that exports it, one record per declaration.
  const owners = [...MODULES].filter(([m]) => exportsOf(m).includes(name)).map(([, f]) => f);
  if (owners.length) {
    const seen = new Map();
    for (const file of owners) {
      const found = lookup(file, name), key = found.file + ':' + found.line;
      if (!seen.has(key)) seen.set(key, { file, modules: [] });
      seen.get(key).modules.push(file);
    }
    return { records: [...seen.values()].map(({ file, modules }) => exportRecord(file, name, modules)) };
  }
  const records = [...MODULES.values()].flatMap((file) => methodRecords(file, name));
  if (records.length) return { records };
  const near = closest(name, [...MODULES.keys(), ...[...MODULES.keys()].flatMap(exportsOf)]);
  return { cause: `no module or export named ${name}; ` + (near ? 'the closest is ' + near : `${hint('api')} lists the modules`) };
}

/** The words as queries: a module, a module and the word after it, module.export, or a bare name. */
function queries(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i], mod = moduleOf(word), next = words[i + 1];
    if (mod) {
      // The word after a module is its export or method, unless it names another module or module.export.
      const own = next !== undefined && !next.includes('.') && (!moduleOf(next) || exportsOf(mod).includes(next) || methodRecords(MODULES.get(mod), next).length > 0);
      out.push(own ? { mod, name: next } : { mod });
      if (own) i++;
    } else {
      const dot = word.lastIndexOf('.');
      if (dot > 0 && dot < word.length - 1) out.push({ mod: moduleOf(word.slice(0, dot)), given: word.slice(0, dot), name: word.slice(dot + 1) });
      else out.push({ mod: undefined, name: word });
    }
  }
  return out;
}

/** A declaration's place, doc comment, parameter line, options destructure and the option keys it reads, as lines. */
function block(record) {
  const out = [record.at, ...(record.comment || []), record.signature];
  if (record.destructure) out.push('  ' + record.destructure);
  for (const [param, keys] of Object.entries(record.reads || {})) out.push('  reads ' + keys.map((key) => param + '.' + key).join(', '));
  return out;
}

function text(record, many) {
  if (record.kind === 'module') {
    const line = (item, prefix) => prefix + item.signature + (item.summary ? '  ' + item.summary : '');
    return [...(many ? [record.module] : []), ...record.exports.flatMap((e) => [line(e, ''), ...(e.methods || []).map((m) => line({ ...m, signature: m.signature.replace(/^(async )?/, '$1.') }, '  '))])];
  }
  if (record.kind === 'method') return [...block(record), `${record.name} is a method of the object ${record.of} returns`];
  const out = block(record);
  if (record.modules.length > 1) out.push('exported by ' + record.modules.join(', '));
  if (record.docs) {
    const { at, more, definition: defined } = record.docs;
    if (at.length) out.push('no doc comment; docs/apis names it at:', ...at);
    if (more) out.push(`... and ${more} more`);
    if (defined) out.push(`${defined.at} defines it:`, ...defined.lines.map((line) => '  ' + line));
  }
  if (record.methods) {
    out.push(`${record.name} returns ${record.returns}; its methods:`);
    for (const method of record.methods) out.push('', ...block(method));
  }
  return out;
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) return USAGE + '\n';
  const json = args.includes('--json');
  const option = args.find((arg) => arg.startsWith('-') && arg !== '--json');
  if (option) throw refuse('unknown option ' + option);
  const words = args.filter((arg) => arg !== '--json');
  if (!words.length) {
    const modules = [...MODULES].map(([name, file]) => ({ name, file }));
    return json ? success('api', { modules }) + '\n' : modules.map((m) => m.name.padEnd(16) + m.file).join('\n') + '\n';
  }
  const resolved = queries(words).map(resolve), causes = resolved.filter((r) => r.cause).map((r) => r.cause);
  if (causes.length) throw refuse(causes.join('\napi: '));
  const records = resolved.flatMap((r) => r.records);
  if (json) return success('api', { results: records }) + '\n';
  return records.map((record) => text(record, records.length > 1).join('\n')).join('\n\n') + '\n';
}

/**
 * Run the api command with `args`, forwarding output to `io.stdout` / `io.stderr`
 * (writable streams or functions) when supplied and returning `{ status, stdout, stderr }`.
 */
function run(args = process.argv.slice(2), io = {}) {
  let stdout = '';
  let stderr = '';
  const emit = (target, chunk) => {
    if (typeof target === 'function') target(chunk);
    else if (target && typeof target.write === 'function') target.write(chunk);
  };
  const writeOut = (chunk) => { stdout += chunk; emit(io.stdout, chunk); };
  const writeErr = (chunk) => { stderr += chunk; emit(io.stderr, chunk); };
  try {
    writeOut(main(args));
    return { status: 0, stdout, stderr };
  } catch (error) {
    const message = error && error.message !== undefined ? error.message : String(error);
    writeErr(message + '\n');
    if (args.includes('--json')) writeOut(JSON.stringify({ ok: false, error: failure(error) }) + '\n');
    return { status: 1, stdout, stderr };
  }
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr }).status;
}

module.exports = { lookup, main, run, USAGE };
