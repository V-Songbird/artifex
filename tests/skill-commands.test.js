'use strict';

// The runtime skill tells an agent which tools to run. This test holds every
// command the skill and its references name to the artifex index (COMMANDS in
// tools/cli.js), and every --flag written beside a command to that command's
// usage as `artifex --help --json` prints it. A renamed tool or a dropped flag
// then fails here, not in an agent's first call.
//
// A command is named as `node "<library root>/tools/<file>.js"`, as a code span
// that starts with `<file>.js` followed by an argument or naming an index tool
// alone, as `artifex <command>`, or as a code span `<command> --flag`; each line
// of a shell (or untagged) fence counts as one code span, and other fences hold
// no command. A flag
// belongs to the nearest command named before it in the same sentence or table
// cell; a flag with no command before it there is not checked. Every command
// takes --help (`artifex <command> --help`). A module the skill requires or names
// alone (`<library root>/tools/piece-input.js`, `piece-input.js`) is not a command.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SKILL = path.join(ROOT, 'skills', 'artifex');
const TOOLS = path.join(ROOT, 'tools');

/** The index: each command's name, tool file and usage, plus the bin itself as `artifex`. */
function loadIndex() {
  const r = spawnSync(process.execPath, [path.join(TOOLS, 'cli.js'), '--help', '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const record = JSON.parse(r.stdout);
  const { COMMANDS } = require(path.join(TOOLS, 'cli.js'));
  const usage = new Map(record.commands.map((c) => [c.name, c.usage]));
  return [
    { name: 'artifex', file: 'cli.js', extra: [], usage: record.usage },
    ...COMMANDS.map((c) => ({ name: c.name, file: c.file, extra: c.extra, usage: usage.get(c.name) })),
  ];
}

/** A line cut into sentences and table cells, never inside a code span. */
function segments(line) {
  const out = [''];
  let code = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '`') code = !code;
    if (!code && ch === '|') { out.push(''); continue; }
    out[out.length - 1] += ch;
    if (!code && ch === '.' && /^\s+[A-Z`([]/.test(line.slice(i + 1))) out.push('');
  }
  return out;
}

const RUN = /node "<library root>\/tools\/([\w.-]+\.js)"/g;
const FLAG = /(?<![\w-])--[a-z][\w-]*/g;
const SHELL = /^(?:shell|sh|bash|console|powershell|ps1|pwsh)?$/i;
const hasFlag = (usage, flag) => flag === '--help' || new RegExp(flag + '(?![\\w-])').test(usage);

/**
 * What the Markdown `text` names that the index does not hold, as `<where>:<line>: <problem>`
 * strings, and how many commands and flags it checked.
 */
function problems(text, index, where = 'doc') {
  const out = [];
  let commands = 0, flags = 0;
  const byFile = (file) => index.find((c) => c.file === file && !c.extra.length);
  const byName = (name) => index.find((c) => c.name === name);
  let fence = null;
  text.split(/\r?\n/).forEach((line, n) => {
    const at = `${where}:${n + 1}: `;
    const opens = /^\s*(```+|~~~+)\s*(\S*)/.exec(line);
    if (fence && opens && opens[1][0] === fence.mark[0] && opens[1].length >= fence.mark.length && !opens[2]) { fence = null; return; }
    if (!fence && opens) { fence = { mark: opens[1], shell: SHELL.test(opens[2]) }; return; }
    // A shell fence's line is one command span; another fence (js, json) holds no command.
    if (fence && !fence.shell) return;
    for (const segment of fence ? [line] : segments(line)) {
      let current = null;
      for (const [, span] of fence ? [[null, segment]] : segment.matchAll(/`([^`]+)`/g)) {
        // Each command named in the span, at its offset, then the flags after it.
        const named = [];
        for (const m of span.matchAll(RUN)) named.push({ at: m.index, file: m[1] });
        const bare = /^([\w-]+\.js)(?=\s|$)/.exec(span);
        if (bare && (/\s\S/.test(span) || byFile(bare[1]))) named.push({ at: 0, file: bare[1] });
        const bin = /^artifex ([a-z][\w-]*)/.exec(span);
        if (bin) named.push({ at: 0, name: bin[1] });
        const short = /^([a-z][\w-]*) -/.exec(span);
        if (short && byName(short[1])) named.push({ at: 0, name: short[1] });
        named.sort((a, b) => a.at - b.at);
        const marks = [{ at: -1, command: current }];
        for (const m of named) {
          commands++;
          const command = m.file ? byFile(m.file) : byName(m.name);
          if (!command) out.push(at + (m.file ? `tools/${m.file} is not a command in the artifex index` : `artifex ${m.name} is not a command in the artifex index`));
          marks.push({ at: m.at, command: command ?? null });
        }
        for (const f of span.matchAll(FLAG)) {
          const owner = marks.filter((m) => m.at <= f.index).pop().command;
          if (!owner) continue;
          flags++;
          if (!hasFlag(owner.usage, f[0])) out.push(at + `${f[0]} is not in the usage of ${owner.name === 'artifex' ? 'artifex' : 'artifex ' + owner.name}`);
        }
        current = marks[marks.length - 1].command;
      }
    }
  });
  return { problems: out, commands, flags };
}

/** SKILL.md and every reference file, as [path from the repository root, text]. */
function skillFiles() {
  const ref = path.join(SKILL, 'reference');
  return [path.join(SKILL, 'SKILL.md'), ...fs.readdirSync(ref).filter((f) => f.endsWith('.md')).sort().map((f) => path.join(ref, f))]
    .map((file) => [path.relative(ROOT, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8')]);
}

const index = loadIndex();

test('every command and flag the runtime skill names is in the artifex index and that command\'s usage', () => {
  let commands = 0, flags = 0;
  const found = [];
  for (const [where, text] of skillFiles()) {
    const r = problems(text, index, where);
    found.push(...r.problems);
    commands += r.commands;
    flags += r.flags;
  }
  assert.deepEqual(found, []);
  // A pattern that stops matching would pass with nothing checked: hold the counts near today's.
  assert.ok(commands >= 40, `only ${commands} command mentions found`);
  assert.ok(flags >= 55, `only ${flags} flags checked`);
});

test('problems names an unknown tool, an unknown command and a flag of another command', () => {
  const r = (s) => problems(s, index).problems;
  assert.deepEqual(r('Run `node "<library root>/tools/nope.js" "./p.cjs"`.'), ['doc:1: tools/nope.js is not a command in the artifex index']);
  assert.deepEqual(r('Run `artifex nope ./p.cjs`.'), ['doc:1: artifex nope is not a command in the artifex index']);
  assert.deepEqual(r('`stitch.js "./a.mp4" "./b.mp4" --scale 2`'), ['doc:1: --scale is not in the usage of artifex stitch']);
  assert.deepEqual(r('`still-cli.js "./p.cjs"` (still; `--mark`)'), ['doc:1: --mark is not in the usage of artifex still']);
  assert.deepEqual(r('`inspect --plan`'), ['doc:1: --plan is not in the usage of artifex inspect']);
  // A shell fence's lines are commands, with no backticks around them.
  assert.deepEqual(r('```shell\nnode "<library root>/tools/nope.js" "./p.cjs"\nnode "<library root>/tools/stitch.js" "./a.mp4" --scale 2\n```'),
    ['doc:2: tools/nope.js is not a command in the artifex index', 'doc:3: --scale is not in the usage of artifex stitch']);
});

test('problems passes known flags and leaves flags with no command before them alone', () => {
  const r = (s) => problems(s, index);
  assert.deepEqual(r('`film-cli.js "./p.cjs" --check`; `--session` too · `stitch.js "./a.mp4" -o "./b.mp4" --joins`').problems, []);
  assert.deepEqual(r('`seeds --plan` and `still --at`; `artifex --help`').problems, []);
  assert.deepEqual(r('CLI tools refuse `--style <name>` (`ARTIFEX_BROWSER_ARGS=--no-sandbox`).'), { problems: [], commands: 0, flags: 0 });
  // A sentence or a table cell ends a command's reach.
  assert.deepEqual(r('`still-cli.js "./p.cjs"` saves a PNG. `--joins` joins films.').problems, []);
  assert.deepEqual(r('| `still-cli.js "./p.cjs"` | `--joins` |').problems, []);
  // A js fence holds code, not commands, even where a template literal looks like a span.
  assert.deepEqual(r('```js\nconst s = `stitch.js --scale`; // node "<library root>/tools/nope.js"\n```\nAfter `stitch.js "./a.mp4" -o "./b.mp4"`.').problems, []);
  // A required module and a module named in prose are not commands.
  assert.deepEqual(r('load it with `loadExternal` from `<library root>/tools/piece-input.js`; `piece-input.js` bundles; `geom.js` sits behind `mesh.js`.'), { problems: [], commands: 0, flags: 0 });
});
