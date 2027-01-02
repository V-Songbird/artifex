'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {
  parseArgs, defaultConcurrency, repoFiles, edges, affected, acquire,
  readTimings, writeTimings, orderTests, formatTimings,
} = require('../tools/run-tests');
const { scan } = require('../tools/js-comments');

const FILES = {
  'core/a.js': "const b = require('./b');",
  'core/b.js': '',
  'core/c.js': '',
  'tools/cli.js': "require('../core/c.js');",
  'tests/fixtures/thing.cjs': "require('art/core/b');",
  'docs/guide.md': 'see core/c.js',
  'tests/a.test.js': "require('../core/a');",
  'tests/cli.test.js': "spawn(process.execPath, [path.join(ROOT, 'tools', 'cli.js')]);",
  'tests/fixture.test.js': "load('tests/fixtures/thing.cjs');",
  'tests/doc.test.js': "read('docs/guide.md');",
};
const TESTS = Object.keys(FILES).filter((f) => f.endsWith('.test.js'));
const DEPS = edges(Object.keys(FILES), (f) => FILES[f]);

test('run-tests lists the files Git knows, and every file of a copy that has no Git', (t) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'art-files-'));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  fs.mkdirSync(path.join(copy, 'tests', 'fixtures'), { recursive: true });
  for (const f of ['README.md', 'tests/a.test.js', 'tests/fixtures/b.cjs']) fs.writeFileSync(path.join(copy, f), '');
  assert.deepEqual(repoFiles(copy).sort(), ['README.md', 'tests/a.test.js', 'tests/fixtures/b.cjs']);
  const here = repoFiles();
  assert.ok(here.includes('tests/run-tests.test.js') && here.includes('core/piece.js'));
  assert.equal(here.some((f) => f.startsWith('.git/')), false);
});

test('run-tests selects tests that require a changed file, directly or through another', () => {
  assert.deepEqual(affected(TESTS, DEPS, ['core/a.js']), ['tests/a.test.js']);
  assert.deepEqual(affected(TESTS, DEPS, ['core/b.js']), ['tests/a.test.js', 'tests/fixture.test.js']);
});

test('run-tests follows a named tool or fixture to what it requires', () => {
  assert.deepEqual(affected(TESTS, DEPS, ['core/c.js']), ['tests/cli.test.js']);
  assert.deepEqual(affected(TESTS, DEPS, ['tests/fixtures/thing.cjs']), ['tests/fixture.test.js']);
});

test('run-tests reaches a Markdown file by name but goes no further', () => {
  assert.deepEqual(affected(TESTS, DEPS, ['docs/guide.md']), ['tests/doc.test.js']);
  assert.equal(DEPS.get('docs/guide.md').size, 0);
});

test('run-tests selects a changed test itself and nothing for an unrelated file', () => {
  assert.deepEqual(affected(TESTS, DEPS, ['tests/doc.test.js']), ['tests/doc.test.js']);
  assert.deepEqual(affected(TESTS, DEPS, ['README.md']), []);
});

test('run-tests selects the skill-samples test for a skill doc or a core module it reads by directory', () => {
  const tests = ['tests/skill-samples.test.js', 'tests/doc.test.js'];
  const deps = new Map(tests.map((t) => [t, new Set()]));
  for (const f of ['skills/art/SKILL.md', 'skills/art/reference/films.md', 'core/num.js']) {
    assert.deepEqual(affected(tests, deps, [f]), ['tests/skill-samples.test.js'], f);
  }
  assert.deepEqual(affected(tests, deps, ['skills/art/styles/catalog.md', 'docs/guide.md']), []);
});

test('run-tests follows the skill names art/styles/ and <library root>/ in a require, in code and in a doc sample', () => {
  const sample = ['```js', "require('art/styles/lib/ink');", "require('<library root>/tools/sheet');", "require('./not-a-library-file');", '```'].join('\n');
  const files = {
    'skills/art/SKILL.md': sample,
    'skills/art/styles/lib/ink.js': '',
    'skills/art/styles/other.js': '',
    'tools/sheet.js': '',
    'tools/seeds.js': '',
    'core/num.js': '',
    'tests/skill-samples.test.js': "fs.readdirSync(path.join(SKILL, 'reference'));",
    'tests/styled.test.js': "require('art/styles/lib/ink');require('<library root>/core/num');",
  };
  const names = Object.keys(files);
  const deps = edges(names, (f) => files[f]);
  assert.deepEqual([...deps.get('skills/art/SKILL.md')].sort(), ['skills/art/styles/lib/ink.js', 'tools/sheet.js']);
  assert.deepEqual([...deps.get('tests/styled.test.js')].sort(), ['core/num.js', 'skills/art/styles/lib/ink.js']);
  const tests = names.filter((f) => f.endsWith('.test.js'));
  // The samples test lists the skill docs by directory, so only what the docs require reaches it.
  assert.deepEqual(affected(tests, deps, ['skills/art/styles/lib/ink.js']), ['tests/skill-samples.test.js', 'tests/styled.test.js']);
  assert.deepEqual(affected(tests, deps, ['tools/sheet.js']), ['tests/skill-samples.test.js']);
  assert.deepEqual(affected(tests, deps, ['skills/art/styles/other.js', 'tools/seeds.js']), []);
});

test('run-tests reads a Markdown require only from a fenced js sample, not from prose or a comment', () => {
  const doc = [
    "Prose: require('art/core/prose') is not a dependency.",
    '```js',
    "// require('art/core/commented');",
    "require('art/core/sample');",
    '```',
    '```text',
    "require('art/core/other-fence');",
    '```',
    '- A list item:',
    '',
    '  ```js',
    "  require('art/core/indented');",
    '  ```',
  ].join('\n');
  const files = { 'docs/guide.md': doc, 'core/prose.js': '', 'core/commented.js': '', 'core/sample.js': '', 'core/other-fence.js': '', 'core/indented.js': '' };
  const deps = edges(Object.keys(files), (f) => files[f]);
  assert.deepEqual([...deps.get('docs/guide.md')].sort(), ['core/indented.js', 'core/sample.js']);
});

test('run-tests reads a sample whose fence has a space before the language, as the skill-samples test runs it', () => {
  const doc = ['``` js', "require('art/core/spaced');", '```', '```cjs', "require('art/core/cjs-only');", '```'].join('\n');
  const files = { 'docs/guide.md': doc, 'core/spaced.js': '', 'core/cjs-only.js': '' };
  const deps = edges(Object.keys(files), (f) => files[f]);
  assert.deepEqual([...deps.get('docs/guide.md')], ['core/spaced.js']);
});

test('run-tests: an edit to the runner alone does not select the skill-samples test, an edit to the shared parser does', () => {
  const read = (f) => { try { return fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); } catch { return ''; } };
  const names = ['tools/run-tests.js', 'tools/markdown-samples.js', 'tests/skill-samples.test.js', 'tests/run-tests.test.js'];
  const deps = edges(names, read);
  const tests = names.filter((f) => f.endsWith('.test.js'));
  assert.deepEqual(affected(tests, deps, ['tools/run-tests.js']), ['tests/run-tests.test.js']);
  assert.deepEqual(affected(tests, deps, ['tools/markdown-samples.js']), tests);
});

test('run-tests keeps a require that follows a /* inside a line comment or a string', () => {
  const files = {
    'tools/a.js': ["// reads reference/*.md and tests/*.test.js", "require('./one');", "const glob = 'skills/*.md'; /* block */ require('./two');", "const t = `x/*y`; require('./three');", "require('./four'); // http://x/* not a start", "/* require('./gone'); */"].join('\n'),
    'tools/one.js': '', 'tools/two.js': '', 'tools/three.js': '', 'tools/four.js': '', 'tools/gone.js': '',
  };
  const deps = edges(Object.keys(files), (f) => files[f]);
  assert.deepEqual([...deps.get('tools/a.js')].sort(), ['tools/four.js', 'tools/one.js', 'tools/three.js', 'tools/two.js']);
});

test('run-tests keeps a require after a regex literal holding //, a quote or a backtick', () => {
  const files = {
    'tools/a.js': [
      "const url = /^https?:\\/\\//; require('./one');",
      'const tick = /`/;',
      "require('./two');",
      'const q = /[\'"]/g;',
      "const s = `https://x`; require('./three'); // require('./gone')",
      "const half = total / 2; require('./four'); const r = half / 3;",
    ].join('\n'),
    'tools/one.js': '', 'tools/two.js': '', 'tools/three.js': '', 'tools/four.js': '', 'tools/gone.js': '',
  };
  const deps = edges(Object.keys(files), (f) => files[f]);
  assert.deepEqual([...deps.get('tools/a.js')].sort(), ['tools/four.js', 'tools/one.js', 'tools/three.js', 'tools/two.js']);
});

test('run-tests keeps a require after a regex holding /* that follows a control head', () => {
  const files = {
    'tools/a.js': ["if (ok) /\\/*/.test(s); require('./one');", "const q = f(a) / 2 /* half */ + g[1] / 2; require('./two');", "n++ / 2; require('./three'); // */ require('./gone')"].join('\n'),
    'tools/one.js': '', 'tools/two.js': '', 'tools/three.js': '', 'tools/gone.js': '',
  };
  assert.deepEqual([...edges(Object.keys(files), (f) => files[f]).get('tools/a.js')].sort(), ['tools/one.js', 'tools/three.js', 'tools/two.js']);
});

test('run-tests reads a slash after ++ or -- as a regex unless the operator is postfix on the same line', () => {
  const files = {
    'tools/a.js': [
      "x = 1 + ++/'/.lastIndex; require('./one'); // require('./gone')",
      "a = b",
      "++/'/.lastIndex; require('./two'); // require('./gone')",
      "const t = `${1 + ++/'/.lastIndex}`; require('./three'); // require('./gone')",
      "n++ / 2; m-- /1; require('./four'); // '",
      "x = a / ++/'/.lastIndex; require('./five'); // require('./gone')",
      "f(...++/'/.lastIndex); require('./six'); // require('./gone')",
    ].join('\n'),
    'tools/one.js': '', 'tools/two.js': '', 'tools/three.js': '', 'tools/four.js': '', 'tools/five.js': '', 'tools/six.js': '', 'tools/gone.js': '',
  };
  assert.deepEqual([...edges(Object.keys(files), (f) => files[f]).get('tools/a.js')].sort(), ['tools/five.js', 'tools/four.js', 'tools/one.js', 'tools/six.js', 'tools/three.js', 'tools/two.js']);
  assert.deepEqual(scan("f(...++/'/.lastIndex); // c").map(([kind]) => kind), ['regex', 'comment'], 'a ++ after a spread is prefix');
});

test('run-tests reads a keyword right after a spread `...` as a keyword, so a slash after it starts a regex', () => {
  assert.deepEqual(scan("[...typeof/'/.source]; // c").map(([kind]) => kind), ['regex', 'comment']);
  assert.deepEqual(scan("a.typeof/'/.source; // c").map(([kind]) => kind), ['string'], 'after a member access it is a property name');
  assert.deepEqual(scan("a. typeof/'/; // c").map(([kind]) => kind), ['string'], 'past a space too');
  assert.deepEqual(scan("a./* c */typeof/'/; // c").map(([kind]) => kind), ['comment', 'string'], 'past a comment too');
  assert.deepEqual(scan("this.#typeof / 2; require('./a.js'); // '").map(([kind]) => kind), ['string', 'comment'], 'a private name is not a keyword');
  assert.deepEqual(scan("this.#if (a) /'/; // c").map(([kind]) => kind), ['string'], 'nor a control keyword');
  assert.deepEqual(scan("a. if (a) /'/; // c").map(([kind]) => kind), ['string'], 'nor a member control word past a space');
  assert.deepEqual(scan("a.\n if (a) /'/; // c").map(([kind]) => kind), ['string'], 'nor one past a line break');
  assert.deepEqual(scan("x = 1.\ntypeof /'/.source; // c").map(([kind]) => kind), ['regex', 'comment'], 'a dot that ends a number is not a member access');
  for (const n of ['a1', '1.5', '1.', '0x10', '1e-5', '1e+5']) assert.deepEqual(scan(`x = ${n}.in /'/; // c`).map(([kind]) => kind), ['string'], `a dot after ${n} is a member access`);
  for (const [n, what] of [['a' + '1'.repeat(70), 'a name ending in 70 digits'], ['01', 'a legacy octal 01'], ['\u{1D465}1', 'an astral name character and a digit'], ['x = \\u{61}1', 'a braced escape in a name and a digit']])assert.deepEqual(scan(`${n}.in /'/; // c`).map(([kind]) => kind), ['string'], `a dot after ${what} is a member access`);
  assert.deepEqual(scan("x = a.b, 'k'in /'/; // c").map(([kind]) => kind), ['string', 'regex', 'comment'], 'a word right after a string is read from the string, not an earlier member');
  assert.deepEqual(scan("x = a.b, `k`in /'/; // c").map(([kind]) => kind), ['template', 'regex', 'comment'], 'or a template');
});

test('run-tests follows a require with a comment or a space before its parenthesis', () => {
  const files = {
    'tools/a.js': "require/* x */('./one'); require ('./two');",
    'tools/one.js': '', 'tools/two.js': '',
  };
  assert.deepEqual([...edges(Object.keys(files), (f) => files[f]).get('tools/a.js')].sort(), ['tools/one.js', 'tools/two.js']);
});

test('run-tests follows only a require of that name, not one that ends in it', () => {
  const files = {
    'tools/a.js': "myrequire ('./one'); _require('./two'); require('./three');",
    'tools/one.js': '', 'tools/two.js': '', 'tools/three.js': '',
  };
  assert.deepEqual([...edges(Object.keys(files), (f) => files[f]).get('tools/a.js')], ['tools/three.js']);
});

test('js-comments: blank keeps every index and newline, and blanks only what is not code', () => {
  const { blank } = require('../tools/js-comments');
  assert.equal(blank("f('a b') // c\n/* d\ne */ `x ${y} z`"), "f('   ')     \n    \n     `  ${y}  `");
});

test('js-comments: one reading of comments, strings, templates and regular expressions', () => {
  const { uncomment } = require('../tools/js-comments');
  const cases = [
    ['if (ok) /[//]/.test(u); // c', 'if (ok) /[//]/.test(u); '],
    ['while (x)\n  /\\/*/.test(u); /* c */', 'while (x)\n  /\\/*/.test(u);  '],
    ['a = f(b) / 2 /* c */ / 3;', 'a = f(b) / 2   / 3;'],
    ['a = b[0] / 2 /* c */ / 3;', 'a = b[0] / 2   / 3;'],
    ['n++ / 2 /* c */ + 1;', 'n++ / 2   + 1;'],
    ['n-- / 2 /* c */ + 1;', 'n-- / 2   + 1;'],
    ['x = s.of / 2 /* c */ + 1;', 'x = s.of / 2   + 1;'],
    ['return /* c */ /a*/.test(s);', 'return   /a*/.test(s);'],
    ["s = 'a /* b' + \"c // d\"; // e", "s = 'a /* b' + \"c // d\"; "],
    ['t = `a /* ${f(`b // ${1 /* c */}`)} d */`; // e', 't = `a /* ${f(`b // ${1  }`)} d */`; '],
    ['// a /* b\nx; // */ y', '\nx; '],
    // A block comment leaves a space, so the names on either side stay apart.
    ['use(x)/* c */alpha', 'use(x) alpha'],
  ];
  for (const [src, want] of cases) assert.equal(uncomment(src), want, src);
});

test('run-tests refuses a concurrency that is not a whole number of 1 or more', () => {
  assert.equal(parseArgs(['--concurrency', '3']).concurrency, 3);
  assert.throws(() => parseArgs(['--concurrency', '0']), /--concurrency needs/);
  assert.throws(() => parseArgs(['--bogus']), /unknown option --bogus/);
});

test('run-tests matches qualified, relative, root and sibling paths without bare-basename fan-out', () => {
  const files = {
    'core/planck.js': '',
    'core/sim.js': "require('./planck');",
    'core/image.js': '',
    'examples/cascade.js': "require('../core/sim');",
    'examples/index.js': "require('./cascade');",
    'tools/image.js': "require('../examples/index');",
    'tools/cli.js': "const cmds = [['still', 'still-cli.js']];",
    'tools/still-cli.js': '',
    'plugin.json': '{}',
    '.claude-plugin/plugin.json': '{}',
    'tests/fixtures/noise.cjs': '',
    'tests/stub.test.js': "const pkg = { main: 'index.js' }; const core = 'core/image.js'; const other = 'still-cli.js';",
    'tests/root-manifest.test.js': "read('plugin.json');",
    'tests/claude-manifest.test.js': "read('.claude-plugin/plugin.json');",
    'tests/cli-bin.test.js': "require('../tools/cli.js');",
    'tests/rel.test.js': "load('fixtures/noise.cjs');",
  };
  const names = Object.keys(files);
  const tests = names.filter((f) => f.endsWith('.test.js'));
  const deps = edges(names, (f) => files[f]);

  assert.deepEqual(affected(tests, deps, ['core/planck.js']), [], 'bare index.js and core/image.js do not fan out to examples/index.js or tools/image.js');
  assert.deepEqual(affected(tests, deps, ['tools/image.js']), [], 'qualified core/image.js does not match tools/image.js');
  assert.deepEqual(affected(tests, deps, ['core/image.js']), ['tests/stub.test.js']);
  assert.deepEqual(affected(tests, deps, ['plugin.json']), ['tests/root-manifest.test.js']);
  assert.deepEqual(affected(tests, deps, ['.claude-plugin/plugin.json']), ['tests/claude-manifest.test.js']);
  assert.deepEqual(affected(tests, deps, ['tools/still-cli.js']), ['tests/cli-bin.test.js'], 'sibling mention in tools/ matches only within tools/');
  assert.deepEqual(affected(tests, deps, ['tests/fixtures/noise.cjs']), ['tests/rel.test.js'], 'relative fixture path resolves from the test directory');

  // Verify the real repository graph no longer fans out core/planck.js to unrelated unit tests.
  const root = path.join(__dirname, '..');
  const tree = repoFiles();
  const repoTests = tree.filter((f) => /^tests\/[^/]+\.test\.js$/.test(f)).sort();
  const repoDeps = edges(tree, (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } });
  const planckTests = affected(repoTests, repoDeps, ['core/planck.js']);
  for (const unrelated of ['tests/piece.test.js', 'tests/geom.test.js', 'tests/plugin-manifests.test.js']) {
    assert.equal(planckTests.includes(unrelated), false, `${unrelated} must not be triggered by core/planck.js`);
  }
});

test('run-tests selects release comparisons for any core module', () => {
  const tests = ['tests/released.test.js'];
  assert.deepEqual(affected(tests, new Map(), ['core/new.js']), tests);
  assert.deepEqual(affected(tests, new Map(), ['tools/new.js']), []);
});

test('empty lock recovery rechecks age against the same wall clock under the guard', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-empty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'tests.lock');
  fs.writeFileSync(lock, '');
  const modified = fs.statSync(lock).mtimeMs;
  const opts = { lock, timeoutMs: 0, onExit: false };
  await assert.rejects(acquire({ ...opts, wallNow: () => modified + 5000 }), /timed out/);
  let reads = 0;
  const drop = await acquire({ ...opts, wallNow: () => { reads++; return modified + 5001; } });
  assert.equal(reads, 2);
  drop();
});

test('stale lock takeover preserves a new holder that won the race', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-takeover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'tests.lock');
  const winner = `${process.pid}\n/winner\n`;
  fs.writeFileSync(lock, '123\n/dead\n');
  const isAlive = (pid) => {
    if (pid === process.pid) return true;
    fs.writeFileSync(lock, winner);
    return false;
  };
  await assert.rejects(acquire({ lock, timeoutMs: 0, isAlive, onExit: false }), /held by \/winner/);
  assert.equal(fs.readFileSync(lock, 'utf8'), winner);

  fs.writeFileSync(lock, '123\n/dead\n');
  const drop = await acquire({ lock, timeoutMs: 0, isAlive: () => false, onExit: false });
  assert.equal(fs.readFileSync(lock, 'utf8').split('\n')[0], String(process.pid));
  drop();
  assert.equal(fs.existsSync(lock), false);
});

// Elsewhere the guard is a port, which carries no name.
test('a stale lock waits for the remover of an earlier version', { skip: !['win32', 'linux'].includes(process.platform) }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-earlier-remover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'tests.lock'), stale = '123\n/dead\n';
  fs.writeFileSync(lock, stale);
  // The name 0.7.0 gives its guard for this lock.
  const file = fs.realpathSync.native(lock), win = process.platform === 'win32';
  const name = 'artifex-tests-reclaim-' + crypto.createHash('sha256').update(win ? file.toLowerCase() : file).digest('hex').slice(0, 24);
  const earlier = net.createServer();
  await new Promise((resolve, reject) => earlier.once('error', reject).listen((win ? '\\\\.\\pipe\\' : '\0') + name, resolve));
  const take = () => acquire({ lock, timeoutMs: 0, isAlive: () => false, onExit: false });
  try {
    await assert.rejects(take(), /held by \/dead/);
    assert.equal(fs.readFileSync(lock, 'utf8'), stale);
  } finally { await new Promise((resolve) => earlier.close(resolve)); }
  (await take())();
  assert.equal(fs.existsSync(lock), false);
});

test('run-tests parses --lock-timeout-ms and bounds acquire() wait time', async (t) => {
  assert.equal(parseArgs([]).lockTimeoutMs, null);
  assert.equal(parseArgs(['--lock-timeout-ms', '0']).lockTimeoutMs, 0);
  assert.equal(parseArgs(['--lock-timeout-ms', '2500']).lockTimeoutMs, 2500);
  for (const bad of [['--lock-timeout-ms'], ['--lock-timeout-ms', '-1'], ['--lock-timeout-ms', '1.5'], ['--lock-timeout-ms', 'soon']]) {
    assert.throws(() => parseArgs(bad), /--lock-timeout-ms needs/, JSON.stringify(bad));
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-lock-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'tests.lock');
  fs.writeFileSync(lock, `${process.pid}\n/other/worktree\n`);

  // Zero timeout fails immediately without sleeping.
  const zeroWaits = [];
  await assert.rejects(
    acquire({ lock, timeoutMs: 0, wait: async (ms) => { zeroWaits.push(ms); }, onExit: false }),
    new RegExp(`timed out after 0 ms waiting for the test lock held by /other/worktree \\(pid ${process.pid}\\)`),
  );
  assert.deepEqual(zeroWaits, []);

  // Finite timeout clamps the last sleep to the remaining budget and fails once elapsed.
  let clock = 1000;
  const waits = [];
  await assert.rejects(
    acquire({ lock, timeoutMs: 250, pollMs: 100, now: () => clock, wait: async (ms) => { waits.push(ms); clock += ms; }, onExit: false }),
    /timed out after 250 ms waiting for the test lock/,
  );
  assert.deepEqual(waits, [100, 100, 50]);

  // When the holder releases before the deadline, acquire() takes the lock and returns its release hook.
  let released = false;
  const drop = await acquire({
    lock,
    timeoutMs: 500,
    pollMs: 100,
    now: () => clock,
    wait: async (ms) => { clock += ms; if (!released) { released = true; fs.rmSync(lock, { force: true }); } },
    onExit: false,
  });
  assert.equal(fs.existsSync(lock), true);
  drop();
  assert.equal(fs.existsSync(lock), false);
});

test('run-tests defaults concurrency to availableParallelism() - 2 (min 1) and validates --timings, --slowest and --fail-fast', () => {
  assert.equal(defaultConcurrency(16), 14);
  assert.equal(defaultConcurrency(4), 2);
  assert.equal(defaultConcurrency(2), 1);
  assert.equal(defaultConcurrency(1), 1);
  assert.equal(parseArgs([], { parallelism: 12 }).concurrency, 10);
  assert.equal(parseArgs([], { parallelism: 2 }).concurrency, 1);

  const defaults = parseArgs([]);
  assert.equal(defaults.timings, false);
  assert.equal(defaults.slowest, null);
  assert.equal(defaults.failFast, false);

  assert.equal(parseArgs(['--timings']).timings, true);
  assert.equal(parseArgs(['--fail-fast']).failFast, true);
  assert.equal(parseArgs(['--slowest']).slowest, 10);
  const combo = parseArgs(['--slowest', '--fail-fast', '--timings']);
  assert.deepEqual({ slowest: combo.slowest, failFast: combo.failFast, timings: combo.timings }, { slowest: 10, failFast: true, timings: true });
  assert.equal(parseArgs(['--slowest', '5']).slowest, 5);

  for (const bad of [['--slowest', '0'], ['--slowest', '-1'], ['--slowest', '1.5'], ['--slowest', 'fast'], ['--concurrency'], ['--concurrency', '1.5'], ['--concurrency', '-2']]) {
    assert.throws(() => parseArgs(bad), /needs a whole number of 1 or more/, JSON.stringify(bad));
  }
});

test('run-tests excludes test-fixture strings and negative.js patch targets from graph edges', () => {
  const files = {
    'core/a.js': '',
    'core/b.js': '',
    'core/c.js': '',
    'tools/cli.js': '',
    'tests/negative-reporter.js': '',
    'tests/negative.js': [
      "const MUTATIONS = [",
      "  { why: 'm1', file: 'core/a.js', from: \"require('./b');\", to: '' },",
      "  { why: 'm2', file: 'core/c.js', from: 'const arr = [1, 2];', to: '' },",
      '];',
      "const REPORTER = path.join(__dirname, 'negative-reporter.js');",
    ].join('\n'),
    'tests/fixture-strings.test.js': [
      "const FILES = { 'core/a.js': \"require('./b');\", 'tools/cli.js': \"path.join(ROOT, 'core', 'c.js')\" };",
      "const msg = 'failed: core/c.js should not match prose';",
      "const virtual = '/lib/core/a.js';",
      "const chosen = ok ? 'core/b.js' : 'core/c.js';",
    ].join('\n'),
    'tests/neg-runner.test.js': "require('./negative.js');",
  };
  const names = Object.keys(files);
  const tests = names.filter((f) => f.endsWith('.test.js'));
  const deps = edges(names, (f) => files[f]);

  assert.deepEqual([...deps.get('tests/negative.js')], ['tests/negative-reporter.js'], 'negative.js skips MUTATIONS patch targets but keeps real deps');
  assert.deepEqual([...deps.get('tests/fixture-strings.test.js')].sort(), ['core/b.js', 'core/c.js'], 'object-key maps, embedded code strings, prose and /lib/ paths are excluded while ternary path literals remain');
  assert.deepEqual(affected(tests, deps, ['core/a.js']), []);
  assert.deepEqual(affected(tests, deps, ['tests/negative-reporter.js']), ['tests/neg-runner.test.js']);

  // Verify on the real repository graph.
  const root = path.join(__dirname, '..');
  const tree = repoFiles();
  const repoTests = tree.filter((f) => /^tests\/[^/]+\.test\.js$/.test(f)).sort();
  const repoDeps = edges(tree, (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } });
  const negDeps = repoDeps.get('tests/negative.js');
  assert.equal(negDeps.has('tests/negative-reporter.js'), true);
  assert.equal(negDeps.has('core/piece.js'), false, 'negative.js must not depend on mutated core/piece.js');
  assert.equal(negDeps.has('tests/examples.test.js'), false, 'negative.js must not depend on mutated tests/examples.test.js');
  const fakeDeps = repoDeps.get('tests/fake-media.js');
  assert.equal(fakeDeps.has('tools/bench.js'), false, 'fake-media.js must not pull tools/bench.js');
  assert.equal(affected(repoTests, repoDeps, ['core/planck.js']).includes('tests/negative-runner.test.js'), false);
  assert.equal(affected(repoTests, repoDeps, ['core/planck.js']).includes('tests/ax.test.js'), false);
});

test('run-tests orders files heaviest-first (LPT), persists timings and formats --timings/--slowest', (t) => {
  const list = ['tests/a.test.js', 'tests/b.test.js', 'tests/c.test.js', 'tests/d.test.js'];
  // Cold start: falls back to file sizes descending, tie-breaking alphabetically.
  assert.deepEqual(
    orderTests(list, {}, { 'tests/a.test.js': 100, 'tests/b.test.js': 500, 'tests/c.test.js': 500, 'tests/d.test.js': 200 }),
    ['tests/b.test.js', 'tests/c.test.js', 'tests/d.test.js', 'tests/a.test.js'],
  );
  // Warm cache: recorded durations win, and an untimed file is estimated via median ms/byte.
  assert.deepEqual(
    orderTests(list, { 'tests/a.test.js': 400, 'tests/b.test.js': 50, 'tests/c.test.js': 200 }, {
      'tests/a.test.js': 4000, 'tests/b.test.js': 500, 'tests/c.test.js': 2000, 'tests/d.test.js': 3000,
    }),
    ['tests/a.test.js', 'tests/d.test.js', 'tests/c.test.js', 'tests/b.test.js'],
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-timings-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, 'timings.json');
  assert.deepEqual(readTimings(cache), {});
  fs.writeFileSync(cache, '{bad json');
  assert.deepEqual(readTimings(cache), {}, 'corrupt cache falls back to empty map');
  writeTimings(cache, { 'tests/a.test.js': 100 }, { 'tests/b.test.js': 250.46, 'tests/bad.test.js': -5 });
  assert.deepEqual(readTimings(cache), { 'tests/a.test.js': 100, 'tests/b.test.js': 250.5 });

  const allText = formatTimings({ 'tests/a.test.js': 120, 'tests/b.test.js': 850.2, 'tests/c.test.js': 310.4 }, { wallMs: 900 });
  assert.match(allText, /timings for 3 file\(s\) \(wall 0\.90 s, sum 1\.28 s\):/);
  const lines = allText.split('\n').slice(1);
  assert.ok(lines[0].includes('tests/b.test.js') && lines[1].includes('tests/c.test.js') && lines[2].includes('tests/a.test.js'));
  const top1 = formatTimings({ 'tests/a.test.js': 120, 'tests/b.test.js': 850.2, 'tests/c.test.js': 310.4 }, { limit: 1, wallMs: 900 });
  assert.match(top1, /slowest 1 of 3 file\(s\)/);
  assert.equal(top1.split('\n').length, 2);
});

test('run-tests runFiles records per-file durations and stops early on --fail-fast', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-runfiles-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'pass.test.js'), "const test = require('node:test'); test('ok', () => {});\n");
  fs.writeFileSync(path.join(dir, 'fail.test.js'), "const test = require('node:test'); test('boom', () => { throw new Error('expected'); });\n");
  fs.writeFileSync(path.join(dir, 'slow.test.js'), "const test = require('node:test'); test('slow', async () => { await new Promise((r) => setTimeout(r, 8000)); });\n");

  // Run outside NODE_TEST_CONTEXT so node:test run() executes files instead of skipping recursive invocation.
  const { execFileSync } = require('node:child_process');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const runnerPath = path.join(__dirname, '..', 'tools', 'run-tests.js');
  const probeFile = path.join(dir, 'probe.js');
  fs.writeFileSync(probeFile, [
    `const { runFiles } = require(${JSON.stringify(runnerPath)});`,
    `const dir = ${JSON.stringify(dir)};`,
    'const sink = { write() {} };',
    '(async () => {',
    "  const passed = await runFiles(['pass.test.js'], { concurrency: 1, root: dir, output: sink });",
    "  const fast = await runFiles(['fail.test.js', 'slow.test.js'], { concurrency: 1, failFast: true, root: dir, output: sink });",
    '  console.log(JSON.stringify({ passed, fast }));',
    '})();',
  ].join('\n'));
  const { passed, fast } = JSON.parse(execFileSync(process.execPath, [probeFile], { env, encoding: 'utf8', timeout: 15000 }));

  assert.equal(passed.ok, true);
  assert.equal(passed.aborted, false);
  assert.ok(passed.measured['pass.test.js'] > 0, 'passing file records positive duration');

  assert.equal(fast.ok, false);
  assert.equal(fast.aborted, true);
  assert.ok(fast.wallMs < 4000, `fail-fast must abort before slow.test.js finishes, took ${fast.wallMs} ms`);
  assert.equal(fast.measured['slow.test.js'], undefined, 'aborted file is not recorded in timings');
});

test('bench draws and emits a range of solved seeds', () => {
  const { measure } = require('../tools/bench.js');
  const { VectorSurface } = require('../core/surface-vector.js');
  const draw = [], emit = [], builds = [];
  measure('thing', { name: 'thing', size: { w: 100, h: 50 }, outputs: ['raster', 'vector'],
    build: [['count', (state) => { builds.push(state.seed); }]],
    draw(g, state) { (g instanceof VectorSurface ? emit : draw).push(state.seed); },
  });
  assert.deepEqual(draw.slice(0, 3), [1, 2, 3]);
  assert.deepEqual(emit, draw);
  assert.deepEqual(builds, draw);
});

test('nullSurface lives in tools/lib/null-surface.js and fake-media.js does not eagerly load bench.js or examples/index.js', () => {
  const { nullSurface } = require('../tools/lib/null-surface.js');
  const bench = require('../tools/bench.js');
  assert.equal(bench.nullSurface, nullSurface, 'tools/bench.js re-exports the extracted nullSurface');

  const { execFileSync } = require('node:child_process');
  const loaded = JSON.parse(execFileSync(process.execPath, ['-e', [
    "require('./tests/fake-media.js');",
    "const keys = Object.keys(require.cache).map((p) => p.replace(/\\\\/g, '/'));",
    "console.log(JSON.stringify({",
    "  nullSurface: keys.some((k) => k.endsWith('/tools/lib/null-surface.js')),",
    "  bench: keys.some((k) => k.endsWith('/tools/bench.js')),",
    "  examplesIndex: keys.some((k) => k.endsWith('/examples/index.js')),",
    "  buildPage: keys.some((k) => k.endsWith('/tools/build-page.js')),",
    '}));',
  ].join('\n')], { cwd: path.join(__dirname, '..'), encoding: 'utf8' }));
  assert.deepEqual(loaded, { nullSurface: false, bench: false, examplesIndex: false, buildPage: false });
});

test('tool dependency cycle, record.js hook, fakePage split, and core/film.js static edge are decoupled', () => {
  const root = path.join(__dirname, '..');
  const { execFileSync } = require('node:child_process');
  const tree = repoFiles();
  const repoDeps = edges(tree, (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } });

  // tools/record.js is a pure leaf with no edge to tools/piece-input.js; errorAt is injected via hook.
  assert.deepEqual([...repoDeps.get('tools/record.js')], []);
  const recordCheck = JSON.parse(execFileSync(process.execPath, ['-e', [
    "const rec = require('./tools/record.js');",
    "const keys = Object.keys(require.cache).map((p) => p.replace(/\\\\/g, '/'));",
    "const plain = rec.failure(new Error('plain'));",
    "rec.setErrorAt(() => ({ file: 'x.cjs', line: 9, column: 3 }));",
    "const hooked = rec.failure(new Error('boom'));",
    "const override = rec.failure(new Error('boom'), { errorAt: () => ({ file: 'y.cjs', line: 2, column: 4 }) });",
    "rec.setErrorAt(null);",
    "const cleared = rec.failure(new Error('boom'));",
    "console.log(JSON.stringify({ pieceInputLoaded: keys.some((k) => k.endsWith('/tools/piece-input.js')), plain, hooked, override, cleared }));",
  ].join('\n')], { cwd: root, encoding: 'utf8' }));
  assert.equal(recordCheck.pieceInputLoaded, false);
  assert.equal(recordCheck.plain.file, undefined);
  assert.deepEqual([recordCheck.hooked.file, recordCheck.hooked.line, recordCheck.hooked.column], ['x.cjs', 9, 3]);
  assert.deepEqual([recordCheck.override.file, recordCheck.override.line, recordCheck.override.column], ['y.cjs', 2, 4]);
  assert.equal(recordCheck.cleared.file, undefined);

  // fakePage lives in tests/fake-page.js, keeping tests/fake-media.js free of build-page.js.
  assert.equal(repoDeps.get('tests/fake-media.js').has('tools/build-page.js'), false);
  assert.equal(typeof require('./fake-media.js').fakePage, 'undefined');
  assert.equal(typeof require('./fake-page.js').fakePage, 'function');

  // replay.js, styles.js, and warm-edge.js consume tools/lib/{edge-cdp,frame-gap}.js instead of cycling through check-browser.js or contact-sheet.js.
  assert.equal(repoDeps.get('tools/replay.js').has('tools/check-browser.js'), false);
  assert.equal(repoDeps.get('tools/replay.js').has('tools/contact-sheet.js'), false);
  assert.equal(repoDeps.get('tools/styles.js').has('tools/check-browser.js'), false);
  assert.equal(repoDeps.get('tools/warm-edge.js').has('tools/check-browser.js'), false);
  assert.equal(repoDeps.get('tools/lib/frame-gap.js').size, 0);

  const edgeCdp = require('../tools/lib/edge-cdp.js');
  const checkBrowser = require('../tools/check-browser.js');
  for (const key of ['withEdge', 'evaluate', 'evaluateInPieces', 'waitFor', 'pageErrors', 'saveReport', 'timeoutArg', 'rasterArg', 'withRaster']) {
    assert.equal(checkBrowser[key], edgeCdp[key], `check-browser.js re-exports ${key} from tools/lib/edge-cdp.js`);
  }
  const frameGapMod = require('../tools/lib/frame-gap.js');
  const contactSheet = require('../tools/contact-sheet.js');
  for (const key of ['frameGap', 'frameText', 'FRAME_THRESHOLD', 'FRAME_GRID']) {
    assert.equal(contactSheet[key], frameGapMod[key], `contact-sheet.js re-exports ${key} from tools/lib/frame-gap.js`);
  }

  // core/film.js has no static examples/index.js string edge.
  const filmSrc = fs.readFileSync(path.join(root, 'core/film.js'), 'utf8');
  assert.equal(filmSrc.includes('examples/index.js'), false);
});

test('run-tests closes directory-scan READS, nested path.join and asset-extension blind spots and hardens parseArgs', () => {
  const root = path.join(__dirname, '..');
  const tree = repoFiles();
  const repoTests = tree.filter((f) => /^tests\/[^/]+\.test\.js$/.test(f)).sort();
  const repoDeps = edges(tree, (f) => { try { return fs.readFileSync(path.join(root, f), 'utf8'); } catch { return ''; } });

  for (const [changed, expectedTest] of [
    ['tools/ax.js', 'tests/cli-help.test.js'],
    ['tools/work.js', 'tests/work.test.js'],
    ['tools/lib/edge-cdp.js', 'tests/cli-help.test.js'],
    ['examples/drift.js', 'tests/examples.test.js'],
    ['README.md', 'tests/skill-links.test.js'],
    ['docs/apis/piece-api.md', 'tests/api-cli.test.js'],
    ['plugin.json', 'tests/plugin-manifests.test.js'],
    ['core/planck.LICENSE', 'tests/vendored.test.js'],
    ['skills/art/styles/kit.js', 'tests/styles.test.js'],
    ['tests/fixtures/runtime-errors/throw-draw.cjs', 'tests/runtime-error-locations.test.js'],
    ['core/piece.js', 'tests/mutation-patches.test.js'],
  ]) {
    assert.ok(affected(repoTests, repoDeps, [changed]).includes(expectedTest), `${changed} should trigger ${expectedTest}`);
  }

  // Nested path.join/resolve calls and non-JS assets still form graph edges.
  const nestedFiles = {
    'core/helper.txt': 'data',
    'tools/worker.js': 'exports.x = 1;',
    'tests/nested.test.js': [
      "const path = require('node:path');",
      "const fs = require('node:fs');",
      "const data = fs.readFileSync(path.join(path.resolve(__dirname, '..'), 'core', 'helper.txt'), 'utf8');",
      "const w = path.join(path.dirname(__dirname), 'tools', 'worker.js');",
    ].join('\n'),
  };
  const nestedDeps = edges(Object.keys(nestedFiles), (f) => nestedFiles[f]);
  assert.deepEqual(affected(['tests/nested.test.js'], nestedDeps, ['core/helper.txt']), ['tests/nested.test.js']);
  assert.deepEqual(affected(['tests/nested.test.js'], nestedDeps, ['tools/worker.js']), ['tests/nested.test.js']);

  for (const bad of [
    ['--base'],
    ['--base', ''],
    ['--base', '--all'],
    ['--base', '-x'],
    ['--base', 'main', '--base', 'dev'],
    ['--concurrency', '2', '--concurrency', '4'],
    ['--lock-timeout-ms', '0', '--lock-timeout-ms', '10'],
    ['--slowest', '5', '--slowest', '10'],
  ]) {
    assert.throws(() => parseArgs(bad), /needs|give --.*only once/, JSON.stringify(bad));
  }
});

test('run-tests acquire() retries cleanly when the lock vanishes with ENOENT before readFileSync and rethrows non-ENOENT', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-lock-race-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'tests.lock');
  fs.writeFileSync(lock, `${process.pid}\n/other/worktree\n`);

  const realRead = fs.readFileSync;
  let raced = false;
  const waited = [];
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (file === lock && !raced) {
      raced = true;
      // Simulate the holder releasing the lock right between EEXIST/existsSync and readFileSync.
      fs.rmSync(lock, { force: true });
      const err = new Error(`ENOENT: no such file or directory, open '${lock}'`);
      err.code = 'ENOENT';
      throw err;
    }
    return realRead(file, ...rest);
  });

  const drop = await acquire({
    lock,
    timeoutMs: 500,
    pollMs: 100,
    wait: async (ms) => { waited.push(ms); },
    onExit: false,
  });
  assert.equal(raced, true, 'hit the TOCTOU window');
  assert.deepEqual(waited, [], 'retries immediately without sleeping pollMs');
  assert.equal(fs.existsSync(lock), true, 'acquired the lock after ENOENT');
  drop();
  assert.equal(fs.existsSync(lock), false);

  // Non-ENOENT read errors must propagate instead of looping silently.
  fs.writeFileSync(lock, `${process.pid}\n/other/worktree\n`);
  t.mock.restoreAll();
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (file === lock) {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    }
    return realRead(file, ...rest);
  });
  await assert.rejects(acquire({ lock, timeoutMs: 100, onExit: false }), { code: 'EACCES' });
  t.mock.restoreAll();

  // edges() also follows bare @oscinium/art and @oscinium/art/* import aliases.
  const files = {
    'core/rand.js': '',
    'skills/art/styles/kit.js': '',
    'tools/work.js': '',
    'tools/run.js': '',
    'tests/ext.test.js': "require('@oscinium/art'); require('@oscinium/art/run'); require('@oscinium/art/core/rand'); require('@oscinium/art/styles/kit');",
  };
  const deps = edges(Object.keys(files), (f) => files[f]);
  assert.deepEqual([...deps.get('tests/ext.test.js')].sort(), ['core/rand.js', 'skills/art/styles/kit.js', 'tools/run.js', 'tools/work.js']);
});
