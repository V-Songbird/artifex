'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { score, compare } = require('../tools/ax.js');

const AX = path.join(__dirname, '..', 'tools', 'ax.js');
const FIXTURE = path.join(__dirname, 'fixtures', 'ax');
const run = (...args) => spawnSync(process.execPath, [AX, ...args], { encoding: 'utf8', input: '' });

const call = (id, name, input) => ({ type: 'assistant', timestamp: '2026-12-10T00:00:00.000Z', message: { model: 'm', id: 'msg_' + id, content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 1, output_tokens: 2 } } });
const result = (id, content, isError) => ({ type: 'user', timestamp: '2026-12-10T00:00:01.500Z', message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });

test('the trimmed real run scores to its expected record', () => {
  const r = run(path.join(FIXTURE, 'run.jsonl'), '--root', '/lib');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), JSON.parse(fs.readFileSync(path.join(FIXTURE, 'expected.json'), 'utf8')));
  assert.equal(r.stdout.trim().split('\n').length, 1);
});

test('briefs.json holds the two trial briefs with their control numbers', () => {
  const { briefs } = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'briefs.json'), 'utf8'));
  assert.deepEqual(briefs.map((b) => [b.name, b.control]), [
    ['plotter-svg', { toolCalls: 18, firstOutputAtCall: { selfReported: 8, scored: 8 } }],
    ['bounce-film', { toolCalls: 25, firstOutputAtCall: { selfReported: 18, scored: 21 } }],
  ]);
  for (const b of briefs) assert.match(b.brief, /^You are a frontier coding agent/);
});

test('a tool command that exits non-zero is a refusal with its own first line', () => {
  const record = score([
    call('a', 'Bash', { command: 'node "/lib/tools/still-cli.js" ./p.cjs --out ./p.svg' }),
    result('a', 'Exit code 1\npiece: invalid module p.cjs: params: unknown key\nusage: ...', true),
    call('b', 'Bash', { command: 'npm --prefix "/lib" run still -- ./p.cjs > o.txt 2>&1; echo "EXIT=$?"; cat o.txt' }),
    result('b', 'EXIT=1\nnpm notice run still\nstill: --out takes .png or .svg, got p.gif'),
    call('c', 'Bash', { command: 'node "/lib/tools/still-cli.js" ./p.cjs' }),
    result('c', 'PreToolUse:Bash hook error: timeout over 2 minutes', true),
    call('d', 'Bash', { command: 'ls' }),
    result('d', 'Exit code 2\nls: no such file', true),
  ], '/lib');
  assert.deepEqual(record.refusals, [
    { call: 1, exit: 1, line: 'piece: invalid module p.cjs: params: unknown key' },
    { call: 2, exit: 1, line: 'still: --out takes .png or .svg, got p.gif' },
  ]);
  assert.equal(record.callsToFirstOutput, null);
});

test('a background render counts at the call that first shows its output line', () => {
  const record = score([
    call('a', 'Bash', { command: 'node /lib/tools/film-cli.js ./p.cjs --out ./p.mp4 > film.log 2>&1' }),
    result('a', 'Command running in background with ID: b1.'),
    call('b', 'Read', { file_path: '/work/film.log' }),
    result('b', '1\tfilm: /work/p.mp4: 360 frames, 1280 × 720'),
    call('c', 'Read', { file_path: '/work/p.png' }),
    result('c', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }]),
    call('d', 'Read', { file_path: '/lib/docs/apis/piece-api.md' }),
    result('d', 'abcd'),
    call('e', 'Grep', { path: '/lib/core/field.js', pattern: 'walk' }),
    result('e', 'ab'),
    call('f', 'SubagentHandback', { message: 'done' }),
    result('f', 'ok'),
  ], '/lib');
  assert.equal(record.toolCalls, 5);
  assert.equal(record.callsToFirstOutput, 2);
  assert.equal(record.imageReads, 1);
  assert.deepEqual(record.reads, { files: { '/work/film.log': 44, 'docs/apis/piece-api.md': 4, 'core/field.js': 2 }, core: 2, docs: 4, total: 50 });
  assert.equal(record.wallMs, 1500);
  assert.deepEqual(record.tokens, { input: 6, cacheCreation: 0, cacheRead: 0, output: 12 });
});

test('a page or sheet line is an output; a library file quoting one is not', async (t) => {
  for (const [line, expected] of [['/work/p.html  12.3 kB  9 modules, no dependencies', 2], ['/work/sheet.png  800 x 600 px', 2]]) {
    await t.test(line, () => {
      const record = score([
        call('a', 'Read', { file_path: '/lib/docs/knowledge/command-line-tools.md' }),
        result('a', '12\tstill: out/p.svg: p seed 1.\n13\t' + line),
        call('b', 'Bash', { command: 'node /lib/tools/build-page.js --player ./p.cjs' }),
        result('b', line),
      ], '/lib');
      assert.equal(record.callsToFirstOutput, expected);
    });
  }
});

test('a Grep on a folder or with no path still counts as a lookup', () => {
  const record = score([
    call('a', 'Grep', { path: '/lib/core', pattern: 'walk' }),
    result('a', 'abc'),
    call('b', 'Grep', { path: '/lib/docs', pattern: 'walk' }),
    result('b', 'ab'),
    call('c', 'Grep', { pattern: 'walk' }),
    result('c', 'a'),
  ], '/lib');
  assert.deepEqual(record.reads, { files: { core: 3, docs: 2, '.': 1 }, core: 3, docs: 2, total: 6 });
});

test('--compare prints only the fields that differ', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ax-'));
  const a = { toolCalls: 18, callsToFirstOutput: 8, refusals: [], reads: { core: 10, docs: 0 }, model: 'm' };
  const b = { toolCalls: 12, callsToFirstOutput: 8, refusals: [{ call: 2 }], reads: { core: 0, docs: 0 }, model: 'm' };
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify(a));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify(b));
  const r = run('--compare', path.join(dir, 'a.json'), path.join(dir, 'b.json'));
  fs.rmSync(dir, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  const expected = { toolCalls: { a: 18, b: 12, delta: -6 }, refusals: { a: 0, b: 1, delta: 1 }, 'reads.core': { a: 10, b: 0, delta: -10 } };
  assert.deepEqual(JSON.parse(r.stdout), expected);
  assert.deepEqual(compare(a, b), expected);
});

test('--help prints the usage line and exits 0', () => {
  for (const flag of ['--help', '-h']) {
    const r = run(flag);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^usage: node tools\/ax\.js /);
  }
});

test('ax refuses bad arguments with its name, the cause and the usage line', async (t) => {
  const cases = [
    [[], /^ax: name the transcript \.jsonl to score\nusage: /],
    [['--fast', 'x.jsonl'], /^ax: unknown option --fast\nusage: /],
    [['x.jsonl', '--root'], /^ax: --root needs the library root\nusage: /],
    [['a.jsonl', 'b.jsonl'], /^ax: name one transcript, got a\.jsonl and b\.jsonl\nusage: /],
    [['--compare', 'a.json'], /^ax: --compare takes two records, got 1\nusage: /],
    [['no-such.jsonl'], /^ax: cannot read transcript no-such\.jsonl\nusage: /],
  ];
  for (const [args, message] of cases) {
    await t.test(args.join(' ') || '(no arguments)', () => {
      const r = run(...args);
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, message);
    });
  }
});
