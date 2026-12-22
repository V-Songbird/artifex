'use strict';

// Every host loads SKILL.md, and each has limits. Antigravity reads only the
// first 24,000 bytes of the body, so anything past that is never seen; the
// Agent Skills format caps the frontmatter fields. Reference files under
// skills/artifex/ hold concise pure-tool API and CLI contracts only, capped at
// RUNTIME_TOTAL_BYTES across SKILL.md and reference/*.md combined.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BODY_BYTES = 24000;
const RUNTIME_TOTAL_BYTES = 60000;
const RUNTIME_HEADROOM_BYTES = 54000;
const DESCRIPTION_CHARS = 1024;
const COMPATIBILITY_CHARS = 500;

/** UTF-8 byte length after normalizing CRLF line endings to LF. */
const utf8LfBytes = (text) => Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf8');

/** The frontmatter's top-level `key: value` pairs and the body after it. */
function parse(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
  }
  return { fields, body: text.slice(m[0].length) };
}

/** What breaks a host's limit in one SKILL.md, given the folder that holds it. */
function problems(folder, text) {
  const skill = parse(text);
  if (!skill) return ['no frontmatter'];
  const { fields, body } = skill;
  const out = [];
  if (fields.name !== folder) out.push(`name "${fields.name}" is not its folder "${folder}"`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(fields.name || '') || fields.name.length > 64) out.push('name is not 1 to 64 lower-case letters, digits and single hyphens');
  const description = fields.description || '';
  if (!description) out.push('no description');
  if (description.length > DESCRIPTION_CHARS) out.push(`description is ${description.length} characters, over ${DESCRIPTION_CHARS}`);
  const compatibility = fields.compatibility || '';
  if (compatibility.length > COMPATIBILITY_CHARS) out.push(`compatibility is ${compatibility.length} characters, over ${COMPATIBILITY_CHARS}`);
  const bytes = utf8LfBytes(body);
  if (bytes >= BODY_BYTES) out.push(`body is ${bytes} bytes, not under ${BODY_BYTES}`);
  return out;
}

function runtimeSkillBytes(dir) {
  let total = utf8LfBytes(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'));
  const refDir = path.join(dir, 'reference');
  if (fs.existsSync(refDir)) {
    for (const entry of fs.readdirSync(refDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        total += utf8LfBytes(fs.readFileSync(path.join(refDir, entry.name), 'utf8'));
      }
    }
  }
  return total;
}

function runtimeTotalProblems(bytes) {
  return bytes < RUNTIME_TOTAL_BYTES ? [] : [`skills/artifex Markdown is ${bytes} bytes, not under ${RUNTIME_TOTAL_BYTES}`];
}

function runtimeHeadroomProblems(bytes) {
  return bytes < RUNTIME_HEADROOM_BYTES ? [] : [`skills/artifex Markdown is ${bytes} bytes, not under ${RUNTIME_HEADROOM_BYTES} headroom target`];
}

const folders = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md')))
  .map((e) => e.name);

test('there are skills to check', () => {
  assert.ok(folders.includes('artifex'), 'skills/artifex/SKILL.md not found');
});

for (const folder of folders) {
  test(`skills/${folder}/SKILL.md fits every host's limits`, () => {
    assert.deepStrictEqual(problems(folder, fs.readFileSync(path.join(ROOT, 'skills', folder, 'SKILL.md'), 'utf8')), []);
  });
}

test('AGENTS.md cites the budget this file enforces', () => {
  const cited = /under ([\d,]+) bytes of Markdown/.exec(fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8'));
  assert.strictEqual(cited && Number(cited[1].replaceAll(',', '')), RUNTIME_HEADROOM_BYTES);
});

test('skills/artifex total Markdown stays under the 60 kB pure-tool budget', () => {
  assert.deepStrictEqual(runtimeTotalProblems(runtimeSkillBytes(path.join(ROOT, 'skills', 'artifex'))), []);
});

test('skills/artifex total Markdown keeps headroom below 54 kB', () => {
  assert.deepStrictEqual(runtimeHeadroomProblems(runtimeSkillBytes(path.join(ROOT, 'skills', 'artifex'))), []);
});

test('skills/artifex/SKILL.md keeps core invariants, zero-install CLI commands, runnable renderVector example, and capability index', () => {
  const text = fs.readFileSync(path.join(ROOT, 'skills', 'artifex', 'SKILL.md'), 'utf8');
  for (const marker of [
    '## Core invariants',
    'const r = renderVector({',
    'still-cli.js',
    '### Capability and math index',
  ]) {
    assert.ok(text.includes(marker), `skills/artifex/SKILL.md is missing ${marker}`);
  }
});

test('LF normalization gives identical byte counts for CRLF and LF line endings', (t) => {
  const front = '---\nname: a\ndescription: d\n---\n';
  const lf = front + 'a\n'.repeat(BODY_BYTES / 2 - 1);
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.deepStrictEqual(problems('a', crlf), []);
  assert.deepStrictEqual(problems('a', lf + 'xy'), [`body is ${BODY_BYTES} bytes, not under ${BODY_BYTES}`]);
  assert.deepStrictEqual(problems('a', (lf + 'xy').replace(/\n/g, '\r\n')), [`body is ${BODY_BYTES} bytes, not under ${BODY_BYTES}`]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-limits-crlf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'reference'));
  fs.writeFileSync(path.join(dir, 'SKILL.md'), 'line\r\n'.repeat(10));
  fs.writeFileSync(path.join(dir, 'reference', 'a.md'), 'ref\r\n'.repeat(5));
  assert.strictEqual(runtimeSkillBytes(dir), Buffer.byteLength('line\n'.repeat(10) + 'ref\n'.repeat(5), 'utf8'));
});

test('each limit is reported when broken', () => {
  const front = (name, extra = '') => `---\nname: ${name}\ndescription: d\n${extra}---\n`;
  assert.deepStrictEqual(problems('a', front('a') + 'x'.repeat(BODY_BYTES - 1)), []);
  assert.deepStrictEqual(problems('a', front('a') + 'x'.repeat(BODY_BYTES)), [`body is ${BODY_BYTES} bytes, not under ${BODY_BYTES}`]);
  assert.deepStrictEqual(problems('a', front('a') + 'é'.repeat(BODY_BYTES / 2)), [`body is ${BODY_BYTES} bytes, not under ${BODY_BYTES}`]);
  assert.deepStrictEqual(problems('b', front('a')), ['name "a" is not its folder "b"']);
  assert.deepStrictEqual(problems('a', `---\nname: a\ndescription: ${'d'.repeat(1025)}\n---\n`), ['description is 1025 characters, over 1024']);
  assert.deepStrictEqual(problems('a', front('a', `compatibility: ${'c'.repeat(501)}\n`)), ['compatibility is 501 characters, over 500']);
  assert.deepStrictEqual(problems('a', 'no frontmatter here'), ['no frontmatter']);
  assert.deepStrictEqual(runtimeTotalProblems(RUNTIME_TOTAL_BYTES - 1), []);
  assert.deepStrictEqual(runtimeTotalProblems(RUNTIME_TOTAL_BYTES), [`skills/artifex Markdown is ${RUNTIME_TOTAL_BYTES} bytes, not under ${RUNTIME_TOTAL_BYTES}`]);
  assert.deepStrictEqual(runtimeHeadroomProblems(RUNTIME_HEADROOM_BYTES - 1), []);
  assert.deepStrictEqual(runtimeHeadroomProblems(RUNTIME_HEADROOM_BYTES), [`skills/artifex Markdown is ${RUNTIME_HEADROOM_BYTES} bytes, not under ${RUNTIME_HEADROOM_BYTES} headroom target`]);
});
