'use strict';

// The artifex bin: one name that runs every command-line tool, a command index
// small enough to read in one call, and a package that carries the tools, the
// examples they name and the runtime skill.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'tools', 'cli.js');
const DEV_ONLY = ['run-tests.js', 'lint-unread.js', 'bench.js', 'bench-sim.js', 'gallery.js', 'gallery-subject.js', 'render-examples.js', 'markdown-samples.js'];
const COMMANDS = ['still', 'film', 'page', 'seeds', 'inspect', 'flashes', 'replay', 'stitch', 'image', 'measure', 'styles', 'api', 'doctor'];

/** `node <file> ...args` from the library root, to completion. */
const run = (file, ...args) => spawnSync(process.execPath, [file, ...args], { cwd: ROOT, input: '', encoding: 'utf8', timeout: 60000 });

/** The files `npm pack` would put in the package, as served paths. */
function packed() {
  // Outside npm, npm-cli.js sits beside node on Windows and under ../lib on POSIX.
  const bin = path.dirname(process.execPath);
  const npmPaths = [path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const npm = /npm-cli\.js$/.test(process.env.npm_execpath || '') ? process.env.npm_execpath : npmPaths.find((p) => fs.existsSync(p));
  assert.ok(npm, `npm-cli.js not found at ${npmPaths.join(' or ')}; set npm_execpath to its path`);
  const r = spawnSync(process.execPath, [npm, 'pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, r.stderr);
  // npm 10 prints an array of packages; npm 11 an object keyed by package name.
  const out = JSON.parse(r.stdout);
  const pack = Array.isArray(out) ? out[0] : out['artifex-engine'];
  assert.ok(pack && Array.isArray(pack.files), `npm pack --json printed no file list: ${r.stdout.slice(0, 200)}`);
  return pack.files.map((f) => f.path.replace(/\\/g, '/'));
}

test('package.json names the artifex bin and ships the tools, the examples and the runtime skill', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.bin, { artifex: 'tools/cli.js' });
  const source = fs.readFileSync(CLI, 'utf8');
  assert.ok(source.startsWith('#!/usr/bin/env node\n'), 'cli.js opens with a node shebang and LF line endings');
  assert.ok(!source.includes('\r'), 'cli.js has LF line endings');
});

test('npm pack lists tools/cli.js and skills/artifex/SKILL.md, and leaves out the development-only tools', () => {
  const files = packed();
  for (const want of ['tools/cli.js', 'skills/artifex/SKILL.md', 'skills/artifex/styles/kit.js', 'examples/index.js', 'tools/js-comments.js', 'tools/record.js', 'core/piece.js']) {
    assert.ok(files.includes(want), `npm pack leaves out ${want}`);
  }
  for (const name of DEV_ONLY) assert.ok(!files.includes('tools/' + name), `npm pack ships the development-only tools/${name}`);
  // Every module a shipped tool requires by a relative path is shipped too.
  const missing = [];
  for (const file of files.filter((f) => /^(?:tools|examples)\/.*\.js$/.test(f))) {
    // A require in code: not in a comment line, not built inside a template string.
    for (const [, rel] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/^(?!\s*(?:\*|\/\/)).*?\brequire\(\s*'(\.{1,2}\/[^'$]+)'\s*\)/gm)) {
      let target = path.posix.normalize(path.posix.join(path.posix.dirname(file), rel));
      if (!/\.(?:c?js|json)$/.test(target)) target += '.js';
      if (!files.includes(target)) missing.push(`${file} requires ${rel}`);
    }
  }
  assert.deepEqual(missing, [], 'a shipped module requires one npm pack leaves out');
});

test('artifex --help prints one line per command in at most 1,500 bytes', () => {
  const r = run(CLI, '--help');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Buffer.byteLength(r.stdout) <= 1500, `artifex --help is ${Buffer.byteLength(r.stdout)} bytes`);
  const lines = r.stdout.trimEnd().split('\n');
  assert.match(lines[0], /^usage: artifex <command> /);
  const named = lines.slice(1).map((l) => /^ {2}([a-z]+) +\S/.exec(l)).filter(Boolean).map((m) => m[1]);
  assert.deepEqual(named, COMMANDS);
  assert.equal(run(CLI, '-h').stdout, r.stdout, '-h prints the same index');
});

test('artifex --help --json prints the index as one record: name, summary and usage per command', () => {
  const r = run(CLI, '--help', '--json');
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trimEnd().split('\n');
  assert.equal(lines.length, 1, 'one line');
  const record = JSON.parse(lines[0]);
  assert.equal(record.ok, true);
  assert.equal(record.tool, 'artifex');
  assert.match(record.usage, /^usage: artifex <command> /);
  assert.deepEqual(record.commands.map((c) => c.name), COMMANDS);
  const text = run(CLI, '--help').stdout;
  for (const c of record.commands) {
    assert.deepEqual(Object.keys(c), ['name', 'summary', 'usage'], c.name);
    assert.ok(c.summary && text.includes(c.summary), `${c.name}: the text index carries the same summary`);
    // Each usage is the line the tool's own --help prints, without "usage: ".
    const own = run(CLI, c.name, '--help').stdout.split('\n').find((l) => l.startsWith('usage: ')).slice('usage: '.length);
    if (c.name === 'inspect') {
      // inspect is seeds --inspect: the --inspect form of seeds' usage, named as artifex inspect.
      assert.match(c.usage, /^artifex inspect <piece> \[--frames N \| --at s,s,\.\.\. \| .*\[--timeout-ms N\] \[--edge PATH\] \[--browser-arg ARG\]$/);
      assert.ok((' | ' + own + ' | ').includes(' | ' + c.usage.replace('artifex inspect <piece>', 'artifex seeds <piece> --inspect') + ' | '), c.usage);
    } else {
      assert.equal(c.usage, own, c.name);
    }
  }
});

test('every indexed command answers --help with exit 0 and a usage line naming artifex <command>', () => {
  for (const name of COMMANDS) {
    const r = run(CLI, name, '--help');
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const usage = r.stdout.split('\n').find((l) => l.startsWith('usage: '));
    assert.ok(usage, `${name} --help prints no usage line: ${r.stdout}`);
    // inspect is seeds --inspect, so its help is seeds' own.
    const own = name === 'inspect' ? 'seeds' : name;
    assert.ok(usage.startsWith(`usage: artifex ${own} `), `${name}: ${usage.slice(0, 120)}`);
    if (name === 'inspect') assert.ok(usage.includes(`artifex seeds <piece> --inspect`), 'seeds usage names --inspect');
  }
});

test('no message an indexed tool prints names npm run, which an installed package cannot run', () => {
  const { uncomment } = require('../tools/js-comments.js');
  const { COMMANDS: index } = require('../tools/cli.js');
  const found = [];
  for (const file of new Set(index.map((c) => c.file))) {
    uncomment(fs.readFileSync(path.join(ROOT, 'tools', file), 'utf8')).split('\n').forEach((line, i) => {
      if (/npm run/.test(line)) found.push(`tools/${file}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(found, []);
});

test('every shipped tool\'s usage line names artifex <command> or the node form, never npm run', () => {
  const tools = fs.readdirSync(path.join(ROOT, 'tools')).filter((f) => f.endsWith('.js') && !DEV_ONLY.includes(f) && f !== 'cli.js'
    && /require\.main === module/.test(fs.readFileSync(path.join(ROOT, 'tools', f), 'utf8')));
  assert.ok(tools.length >= 14, tools.join(', '));
  for (const file of tools) {
    const r = run(path.join(ROOT, 'tools', file), '--help');
    assert.equal(r.status, 0, `${file}: ${r.stderr}`);
    assert.ok(!/npm run/.test(r.stdout), `${file}: ${r.stdout.slice(0, 160)}`);
    assert.match(r.stdout, /^usage: (?:artifex [a-z]+|node tools\/[\w.-]+\.js)\b/m, file);
  }
  const pack = run(path.join(ROOT, 'tools', 'styles.js'), 'pack', '--help');
  assert.match(pack.stdout, /^usage: artifex styles pack <marks\.js> /, 'styles pack');
});

test('artifex runs the tool\'s own main: same output and exit status as the node form', () => {
  for (const [name, file, args] of [['stitch', 'stitch.js', ['a.mp4']], ['api', 'api.js', ['no-such-module']], ['styles', 'styles.js', ['list', '--json']]]) {
    const direct = run(path.join(ROOT, 'tools', file), ...args);
    const bin = run(CLI, name, ...args);
    assert.equal(bin.status, direct.status, name);
    assert.equal(bin.stdout, direct.stdout, name);
    assert.equal(bin.stderr, direct.stderr, name);
  }
});

test('artifex refuses an unknown command with the closest name, and no command at all', async (t) => {
  await t.test('unknown command', () => {
    const r = run(CLI, 'stil', 'bloom');
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^artifex: unknown command "stil"; did you mean still\? artifex --help lists the commands\nusage: artifex <command> [^\n]+\n$/);
  });
  await t.test('unknown command asked for --help', () => {
    const r = run(CLI, 'stil', '--help');
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /^artifex: unknown command "stil"; did you mean still\?/);
  });
  await t.test('unknown command under --json', () => {
    const r = run(CLI, 'flash', '--json');
    assert.equal(r.status, 1);
    const record = JSON.parse(r.stdout);
    assert.equal(record.ok, false);
    assert.equal(record.error.code, 'unknown-command');
    assert.equal(record.error.got, 'flash');
    assert.equal(record.error.hint, 'flashes');
  });
  await t.test('no command', () => {
    const r = run(CLI);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^artifex: name a command; artifex --help lists them\nusage: artifex <command> [^\n]+\n$/);
  });
  await t.test('an option before the command', () => {
    const r = run(CLI, '--json', 'still');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^artifex: name the command first, got --json; artifex --help lists them\nusage: /);
  });
});
