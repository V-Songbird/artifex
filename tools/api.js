#!/usr/bin/env node
'use strict';

// What a core export takes, read from core/*.js itself, so there is no second
// copy to keep: its file and line, the comment directly above it, its parameter
// line with the defaults as written, and an options destructure among the first
// lines of its body. An export with no comment above it also gets each line of
// docs/apis/*.md that names it in code.
//
//   node tools/api.js <module>            one line per export, in export order
//   node tools/api.js <module> <export>   that export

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

/** The parameter names of a parameter list, as blanked code; destructured parameters have none. */
function paramNames(params) {
  const parts = [];
  for (let i = 0, depth = 0, start = 0; i <= params.length; i++) {
    if (i === params.length || (params[i] === ',' && depth === 0)) { parts.push(params.slice(start, i)); start = i + 1; }
    else if ('({['.includes(params[i])) depth++;
    else if (')}]'.includes(params[i])) depth--;
  }
  return parts.map((part) => (/^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(part) || [])[1]).filter(Boolean);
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

/**
 * Where core/`file` declares `name`, following one `const { name } = require('./x.js')`
 * to x.js: { file, line, comment, signature, destructure }, or { file, signature }
 * when no top-level declaration of that name is found.
 */
function lookup(file, name) {
  const { text, code, lines } = source(file);
  const id = name.replace(/\$/g, '\\$');
  const declared = (indent) => new RegExp(`^${indent}(async[ \\t]+)?function[ \\t]*\\*?[ \\t]*${id}[ \\t]*\\(|^${indent}(?:const|let|var)[ \\t]+${id}[ \\t]*=|^${indent}class[ \\t]+${id}\\b`, 'm').exec(code);
  const found = declared('') || declared('[ \\t]*');
  if (!found) {
    const from = new RegExp(`^[ \\t]*const[ \\t]*\\{[^}]*\\b${id}\\b[^}]*\\}[ \\t]*=[ \\t]*require\\(`, 'm').exec(code);
    const target = from && /^\s*['"]\.\/([\w.-]+\.js)['"]/.exec(text.slice(from.index + from[0].length));
    if (target && target[1] !== file && fs.existsSync(path.join(CORE, target[1]))) return lookup(target[1], name);
    return { file, signature: `${name}: ${typeof require(path.join(CORE, file))[name]}, with no top-level declaration of that name` };
  }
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
  let destructure = null;
  if (open >= 0) {
    const close = closing(code, open);
    signature = (signature || async + name) + '(' + flat(text.slice(open + 1, close)) + ')';
    const names = paramNames(code.slice(open + 1, close));
    const first = text.slice(0, close).split('\n').length;
    for (const body of lines.slice(first, first + BODY_LINES)) {
      const m = /^\s*(?:const|let)\s*\{.*\}\s*=\s*([A-Za-z_$][\w$]*)\s*;?\s*$/.exec(body);
      if (m && names.includes(m[1])) { destructure = body.trim(); break; }
    }
  }
  return { file, line, comment: comment(lines, line - 1), signature, destructure };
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
  const found = lookup(file, name);
  const out = [found.line ? `core/${found.file}:${found.line}` : `core/${found.file}`, ...(found.comment || []), found.signature];
  if (found.destructure) out.push('  ' + found.destructure);
  if (!found.comment) {
    const at = pointers(name);
    if (at.length) out.push('no doc comment; docs/apis names it at:', ...at.slice(0, MAX_POINTERS));
    if (at.length > MAX_POINTERS) out.push(`... and ${at.length - MAX_POINTERS} more`);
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
    return names.map((n) => { const found = lookup(file, n); return found.signature + (found.comment ? '  ' + summary(found.comment) : ''); }).join('\n') + '\n';
  }
  if (!names.includes(name)) {
    const owners = MODULES.filter((m) => m !== stem && Object.hasOwn(require(path.join(CORE, m + '.js')), name)).map((m) => `core/${m}.js`);
    const near = closest(name, names);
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
