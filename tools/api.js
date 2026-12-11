#!/usr/bin/env node
'use strict';

// What a core export takes, read from core/*.js itself, so there is no second
// copy to keep: its file and line, the comment directly above it, its parameter
// line with the defaults as written, and an options destructure among the first
// lines of its body. An export with no comment above it also gets each line of
// docs/apis/*.md that names it in code. A function that returns an object of
// functions declared in its body, as a factory does, also gets each of those.
//
//   node tools/api.js <module>            one line per export, in export order,
//                                         each method it returns indented below
//   node tools/api.js <module> <export>   that export, then its methods
//   node tools/api.js <module> <method>   a method an export returns

const fs = require('node:fs');
const path = require('node:path');
const { blank } = require('./js-comments.js');
const { closest, hint } = require('./piece-input.js');

const ROOT = path.resolve(__dirname, '..');
const CORE = path.join(ROOT, 'core');
const DOCS = path.join(ROOT, 'docs', 'apis');
const MODULES = fs.readdirSync(CORE).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
const USAGE = 'usage: node tools/api.js <module> [export]';
const MAX_POINTERS = 10;
const BODY_LINES = 5;
const refuse = (cause) => Object.assign(new Error('api: ' + cause + '\n' + USAGE), { refusal: true });
const flat = (text) => text.replace(/\s+/g, ' ').trim();

const sources = new Map();
function source(file) {
  if (!sources.has(file)) {
    const text = fs.readFileSync(path.join(CORE, file), 'utf8');
    sources.set(file, { text, code: blank(text), lines: text.split('\n').map((line) => line.replace(/\r$/, '')) });
  }
  return sources.get(file);
}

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
 * Where core/`file` declares `name`, following one `const { name } = require('./x.js')`
 * to x.js: { file, line, comment, signature, destructure, body }, or { file, signature }
 * when no top-level declaration of that name is found.
 */
function lookup(file, name) {
  const { text, code } = source(file);
  const id = escape(name);
  const found = declares(id, '', 'm').exec(code) || declares(id, '[ \\t]*', 'm').exec(code);
  if (!found) {
    const from = new RegExp(`^[ \\t]*const[ \\t]*\\{[^}]*\\b${id}\\b[^}]*\\}[ \\t]*=[ \\t]*require\\(`, 'm').exec(code);
    const target = from && /^\s*['"]\.\/([\w.-]+\.js)['"]/.exec(text.slice(from.index + from[0].length));
    if (target && target[1] !== file && fs.existsSync(path.join(CORE, target[1]))) return lookup(target[1], name);
    return { file, signature: `${name}: ${typeof require(path.join(CORE, file))[name]}, with no top-level declaration of that name` };
  }
  return declaration(file, name, found);
}

/** What the declaration of `name` that `found` matched in core/`file` takes, as lookup() returns it. */
function declaration(file, name, found) {
  const { text, code, lines } = source(file);
  const line = text.slice(0, found.index).split('\n').length;
  const after = found.index + found[0].length;
  let open = -1, signature, async = found[1] ? 'async ' : '';
  if (found[0].trimEnd().endsWith('(')) open = after - 1;
  else if (/^\s*class/.test(found[0])) {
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
  let destructure = null, body = null;
  if (open >= 0) {
    const close = closing(code, open);
    signature = (signature || async + name) + '(' + flat(text.slice(open + 1, close)) + ')';
    const names = paramNames(code.slice(open + 1, close));
    const first = text.slice(0, close).split('\n').length;
    for (const body of lines.slice(first, first + BODY_LINES)) {
      const m = /^\s*(?:const|let)\s*\{.*\}\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(body);
      if (m && names.includes(m[1])) { destructure = body.trim(); break; }
    }
    const brace = /^\s*(?:=>\s*)?\{/.exec(code.slice(close + 1));
    if (brace && !/^\s*class/.test(found[0])) body = [close + brace[0].length, closing(code, close + brace[0].length)];
  }
  return { file, line, comment: comment(lines, line - 1), signature, destructure, body };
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

/** A declaration's place, doc comment, parameter line and options destructure, as lines. */
function block(found) {
  const out = [found.line ? `core/${found.file}:${found.line}` : `core/${found.file}`, ...(found.comment || []), found.signature];
  if (found.destructure) out.push('  ' + found.destructure);
  return out;
}

/** Each line of docs/apis/*.md that names `name` in code, as file:line. */
function pointers(name) {
  if (!fs.existsSync(DOCS)) return [];
  const named = new RegExp('`' + name.replace(/\$/g, '\\$') + '[`(]');
  const found = [];
  for (const doc of fs.readdirSync(DOCS).filter((f) => f.endsWith('.md')).sort()) {
    fs.readFileSync(path.join(DOCS, doc), 'utf8').split('\n').forEach((text, i) => { if (named.test(text)) found.push(`docs/apis/${doc}:${i + 1}`); });
  }
  return found;
}

/** The first sentence of a comment, without its markers, at most 120 characters. */
function summary(lines) {
  const text = flat(lines.map((line) => line.replace(/^\s*(?:\/\*\*?|\*\/|\*|\/\/)\s?/, '').replace(/\*\/\s*$/, '')).join(' '));
  const sentence = (/^.*?[.!?](?=\s+[A-Z]|\s*$)/.exec(text) || [text])[0];
  return sentence.length > 120 ? sentence.slice(0, 119) + '…' : sentence;
}

function describe(file, name) {
  const found = lookup(file, name), own = methods(found.file, found);
  const out = block(found);
  if (!found.comment) {
    const at = pointers(name);
    if (at.length) out.push('no doc comment; docs/apis names it at:', ...at.slice(0, MAX_POINTERS));
    if (at.length > MAX_POINTERS) out.push(`... and ${at.length - MAX_POINTERS} more`);
  }
  if (own) {
    out.push(`${name} returns ${own.returns}; its methods:`);
    for (const method of own.methods) out.push('', ...block(method));
  }
  return out.join('\n') + '\n';
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) return USAGE + '\n';
  if (args.length > 2) throw refuse(`takes a module and an export, got ${args.length} arguments`);
  const [given, name] = args;
  if (!given) throw refuse('needs a core module, got nothing; the modules are ' + MODULES.join(', '));
  const stem = given.replace(/^core[\\/]/, '').replace(/\.js$/, '');
  if (!MODULES.includes(stem)) {
    const near = closest(stem, MODULES);
    throw refuse(`core/ has no module ${given}; ` + (near ? 'the closest is ' + near : 'the modules are ' + MODULES.join(', ')));
  }
  const file = stem + '.js', names = Object.keys(require(path.join(CORE, file)));
  if (name === undefined) {
    const line = (found, signature) => signature + (found.comment ? '  ' + summary(found.comment) : '');
    return names.flatMap((n) => {
      const found = lookup(file, n);
      return [line(found, found.signature), ...(methods(found.file, found)?.methods || []).map((method) => line(method, '  ' + method.signature.replace(/^(async )?/, '$1.')))];
    }).join('\n') + '\n';
  }
  if (!names.includes(name)) {
    const keys = [], out = [];
    for (const n of names) {
      const found = lookup(file, n), own = methods(found.file, found)?.methods || [], method = own.find((m) => m.key === name);
      if (method) out.push(...(out.length ? [''] : []), ...block(method), `${name} is a method of the object ${n} returns`);
      keys.push(...own.map((m) => m.key));
    }
    if (out.length) return out.join('\n') + '\n';
    const owners = MODULES.filter((m) => m !== stem && Object.hasOwn(require(path.join(CORE, m + '.js')), name)).map((m) => `core/${m}.js`);
    const near = closest(name, [...names, ...keys]);
    throw refuse(`core/${file} has no export ${name}; ` + (owners.length ? `${owners.join(', ')} ${owners.length > 1 ? 'export' : 'exports'} ${name}`
      : near ? 'the closest is ' + near : `${hint('api', stem)} lists them`));
  }
  return describe(file, name);
}

if (require.main === module) {
  try { process.stdout.write(main(process.argv.slice(2))); }
  catch (error) {
    if (!error.refusal) throw error;
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}

module.exports = { lookup, main, USAGE };
