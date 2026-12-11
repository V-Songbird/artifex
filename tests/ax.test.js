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

test('an artifex bin call that refuses in JSON is a refusal, and a pure-JSON success is the first output', () => {
  const refusal = '{"ok":false,"error":{"code":"unknown-key","message":"piece: invalid module p.cjs: params: unknown key\\nsecond line"}}';
  const record = score([
    call('a', 'Bash', { command: 'artifex still ./p.cjs --json' }),
    result('a', 'Exit code 1\n' + refusal, true),
    call('b', 'Bash', { command: 'cd /work && npx artifex still ./p.cjs --json' }),
    result('b', '{"ok":true,"tool":"still","piece":"p","outputs":[{"path":"/work/p.png","bytes":10}],"ms":{"total":5}}'),
    call('c', 'Bash', { command: 'cd /work && artifex film ./p.cjs --json | head -c 400' }),
    result('c', refusal),
    call('d', 'Bash', { command: 'git -C /src/artifex status' }),
    result('d', 'Exit code 128\nfatal: not a git repository', true),
    call('e', 'Bash', { command: 'node_modules/.bin/artifex.cmd page ./p.cjs' }),
    result('e', 'Exit code 1\npage: no piece at ./p.cjs', true),
  ], '/lib');
  assert.deepEqual(record.refusals, [
    { call: 1, exit: 1, line: 'piece: invalid module p.cjs: params: unknown key' },
    { call: 3, exit: 0, line: 'piece: invalid module p.cjs: params: unknown key' },
    { call: 5, exit: 1, line: 'page: no piece at ./p.cjs' },
  ]);
  assert.equal(record.callsToFirstOutput, 2);
});

test('a JSON record with outputs or an inspect readout is an output; an empty one or a library file is not', async (t) => {
  const cases = [
    ['an inspect readout', call('x', 'Bash', { command: 'artifex seeds ./p.cjs --inspect' }), result('x', '{"cells":[],"inspect":{"png":["/work/p-inspect.png"]}}'), 2],
    ['a record read from a log', call('x', 'Read', { file_path: '/work/still.log' }), result('x', '1\tstill: drawing\n2\t{"ok":true,"tool":"still","outputs":[{"path":"/work/p.png"}]}'), 2],
    ['a record with no outputs', call('x', 'Bash', { command: 'artifex still ./p.cjs --json' }), result('x', '{"ok":true,"tool":"still","outputs":[]}'), null],
    ['a library file quoting a record', call('x', 'Read', { file_path: '/lib/docs/knowledge/command-line-tools.md' }), result('x', '9\t{"ok":true,"tool":"still","outputs":[{"path":"p.png"}]}'), null],
  ];
  for (const [name, c, r, expected] of cases) {
    await t.test(name, () => {
      const record = score([call('a', 'Read', { file_path: '/lib/skills/artifex/SKILL.md' }), result('a', 'skill'), c, r], '/lib');
      assert.equal(record.callsToFirstOutput, expected);
    });
  }
});

test('an Artifex MCP tool call that errors is a refusal, and one that makes a film is an output', () => {
  const record = score([
    call('a', 'mcp__artifex__film', { piece: './p.cjs' }),
    result('a', [{ type: 'text', text: 'film: ./p.cjs has no timeline\nusage: ...' }], true),
    call('b', 'mcp__artifex__still', { piece: './p.cjs' }),
    result('b', 'PreToolUse:mcp__artifex__still hook error: denied', true),
    call('c', 'mcp__artifex__film', { piece: './p.cjs' }),
    result('c', 'Permission for this tool use was denied. It requires approval.', true),
    call('c2', 'mcp__artifex__film', { piece: './p.cjs' }),
    result('c2', '<tool_use_error>InputValidationError: piece is required</tool_use_error>', true),
    call('c3', 'mcp__other__still', { piece: './p.cjs' }),
    result('c3', 'not ours', true),
    call('d', 'mcp__other__still', { piece: './p.cjs' }),
    result('d', 'saved'),
    call('e', 'mcp__artifex__api', { module: 'field' }),
    result('e', 'field.walk(opt)'),
    call('f', 'mcp__artifex__still', { piece: './p.cjs' }),
    result('f', '{"ok":false,"error":{"code":"refused","message":"still: --at must be a number"}}'),
    call('g', 'mcp__plugin_artifex_artifex__film', { piece: './p.cjs' }),
    result('g', [{ type: 'text', text: 'saved' }]),
  ], '/lib');
  assert.equal(record.toolCalls, 9);
  assert.deepEqual(record.refusals, [
    { call: 1, exit: null, line: 'film: ./p.cjs has no timeline' },
    { call: 8, exit: null, line: 'still: --at must be a number' },
  ]);
  assert.equal(record.callsToFirstOutput, 9);
});

test('the bin fixture run scores one refusal and its first output at call 2', () => {
  const r = run(path.join(FIXTURE, 'bin-json.jsonl'), '--root', '/lib');
  assert.equal(r.status, 0, r.stderr);
  const record = JSON.parse(r.stdout);
  assert.equal(record.toolCalls, 3);
  assert.deepEqual(record.refusals, [{ call: 1, exit: 1, line: 'piece: invalid module p.cjs: params: unknown key' }]);
  assert.equal(record.callsToFirstOutput, 2);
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
