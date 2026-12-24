'use strict';

// tools/run.js: one session, one browser, the command-line records. The
// browser is stood in: what is checked is that every call draws through the
// one launched browser, one call at a time, and returns what its command
// prints. A real Edge session is a manual check (command-line-tools.md).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFile, spawn } = require('node:child_process');
const { open, argsOf } = require('../tools/run.js');

const ROOT = path.join(__dirname, '..');
// A browser that runs on a profile of its own, with an id that no process has.
const STATE = { pid: 2 ** 22 + 11, port: 1, profile: fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-run-')), version: {} };
test.after(() => fs.rmSync(STATE.profile, { recursive: true, force: true }));

const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A session on a stood-in browser: `log` names each launch, warm call, cold call and close. */
async function session(tools = {}, options = {}) {
  const log = [];
  const s = await open(options, {
    launch: async (browser) => { log.push(['launch', browser]); return STATE; },
    close: async (state, options) => { log.push(['close', state, options]); },
    warm: async (page, opts, work, extra) => { log.push(['warm', opts, extra.state]); return 'warm'; },
    cold: async (page, opts) => { log.push(['cold', opts]); return 'cold'; },
    tools,
  });
  return { s, log };
}

/** `node tools/<file> ...args --json` from the library root: its one stdout line, parsed. */
const command = (file, args) => new Promise((resolve) => {
  execFile(process.execPath, [path.join(ROOT, 'tools', file), ...args], { cwd: ROOT, env: { ...process.env, INIT_CWD: ROOT } }, (error, stdout) => resolve(JSON.parse(stdout.trim())));
});

test('options become the command line: camelCase flags, true bare, lists joined, false left out', () => {
  assert.deepEqual(argsOf('still', './p.cjs', { seed: 7, at: 2, timeoutMs: 900, check: true, headless: false, box: null }),
    ['./p.cjs', '--seed', '7', '--at', '2', '--timeout-ms', '900', '--check']);
  assert.deepEqual(argsOf('film', 'drift', { check: ['strip', 'replay'], reframe: ['0:720x720', '1:405x720'] }),
    ['drift', '--check=strip,replay', '--reframe', '0:720x720,1:405x720']);
  for (const key of ['edge', 'browserArgs', 'headed', 'json', 'png']) {
    assert.throws(() => argsOf('still', 'drift', { [key]: true }), new RegExp('^Error: still: ' + key + ' is the session\'s: '));
  }
  assert.throws(() => argsOf('still', 'drift', { '--seed': 1 }), /^Error: still: unknown option --seed\n/);
  assert.throws(() => argsOf('still', 'drift', { box: { w: 1, h: 2 } }), /box takes a number, a string, a list or true/);
});

test('settings by name become one flag each, and a list of them is still refused as one setting', () => {
  assert.deepEqual(argsOf('still', './p.cjs', { set: { width: 160, n: 6 }, seed: 2 }), ['./p.cjs', '--set', 'width=160', '--set', 'n=6', '--seed', '2']);
  assert.deepEqual(argsOf('film', 'drift', { set: {} }), ['drift']);
  assert.throws(() => argsOf('still', 'drift', { box: { w: 1, h: 1 } }), /still: box takes a number, a string, a list or true/);
});

test('one launch serves every call: still draws on the session\'s browser and returns the record the command prints', async (t) => {
  const dir = scratch(t);
  const real = require('../tools/still-cli.js');
  const edges = [];
  const drawStill = async (target, options, edge) => {
    edges.push(edge);
    return { bytes: Buffer.from('png'), manifest: { piece: 'specimen', seed: options.seed } };
  };
  const { s, log } = await session({ still: { main: real.main, drawStill } }, { edge: 'C:/e.exe', timeoutMs: 5000 });
  const out = path.join(dir, 'a.png');
  const first = await s.still('specimen', { seed: 4, scale: 2, out });
  const second = await s.still('specimen', { seed: 5, out });
  assert.deepEqual(log, [['launch', { edge: 'C:/e.exe', owner: process.pid }]], 'one browser launched, by open()');
  assert.equal(edges.length, 2);
  // Each call's browser is the session's warm one, with the session's deadline.
  assert.equal(await edges[0]('<p>', { timeoutMs: 5000 }, null), 'warm');
  assert.deepEqual(log.at(-1), ['warm', { timeoutMs: 5000 }, STATE]);
  // The record is the one the command line prints for the same flags, ms aside.
  const printed = [];
  t.mock.method(console, 'error', () => {});
  await real.main(['specimen', '--seed', '4', '--scale', '2', '--out', out, '--timeout-ms', '5000', '--json'], drawStill, undefined, (line) => printed.push(line));
  t.mock.restoreAll();
  const cli = JSON.parse(printed[0]);
  for (const r of [first, cli]) delete r.ms;
  assert.deepEqual(first, cli);
  assert.deepEqual([first.ok, first.tool, first.seed, first.outputs[0].bytes], [true, 'still', 4, 3]);
  assert.equal(second.seed, 5);
  await s.close();
  assert.deepEqual(log.at(-1), ['close', STATE, { soon: true }]);
});

test('calls run one at a time in the order made, and a refusal does not stop the next', async () => {
  const events = [];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const main = async (args) => {
    events.push('start ' + args[0]);
    await tick();
    if (args[0] === 'bad') throw new Error('still: no example called "bad"');
    events.push('end ' + args[0]);
    return { ok: true, tool: 'still', piece: args[0] };
  };
  const { s } = await session({ still: { main } });
  const [a, b, c] = await Promise.allSettled([s.still('one'), s.still('bad'), s.still('two')]);
  assert.deepEqual(events, ['start one', 'end one', 'start bad', 'start two', 'end two']);
  assert.deepEqual([a.value.piece, b.status, c.value.piece], ['one', 'rejected', 'two']);
  await s.close();
});

test('a refusal rejects with the record the command prints for it', async (t) => {
  const { s } = await session();
  t.after(() => s.close());
  const rejected = await s.still('specimen', { sed: 3 }).then(() => null, (error) => error);
  assert.ok(rejected instanceof Error);
  assert.match(rejected.message, /^still: unknown option --sed\n/);
  assert.deepEqual(JSON.parse(JSON.stringify(rejected)), await command('still-cli.js', ['specimen', '--sed', '3', '--json']));
  assert.deepEqual(JSON.parse(JSON.stringify(rejected)).error, { code: 'unknown-option', message: 'still: unknown option --sed', got: '--sed', hint: '--seed' });
});

test('a check that fails leaves the script\'s exit code as it was', async (t) => {
  const dir = scratch(t);
  const real = require('../tools/still-cli.js');
  const checks = { failed: ['replay does not match'], replay: { ok: false } };
  const drawStill = async () => ({ bytes: Buffer.from('png'), manifest: { piece: 'specimen', seed: 1 }, checked: { checks } });
  const { s } = await session({ still: { main: real.main, drawStill } });
  t.mock.method(console, 'error', () => {});
  const before = process.exitCode;
  const record = await s.still('specimen', { check: true, out: path.join(dir, 'c.png') });
  t.mock.restoreAll();
  assert.equal(process.exitCode, before);
  assert.equal(record.ok, false);
  assert.deepEqual(record.checks, checks);
  await s.close();
});

test('a session propagates failed check status as ok: false across still, film and frames without leaking exitCode', async (t) => {
  const dir = scratch(t);
  const realStill = require('../tools/still-cli.js');
  const realFilm = require('../tools/film-cli.js');
  const savedExit = process.exitCode;
  t.after(() => { process.exitCode = savedExit; });

  await t.test('film --check failure propagates ok: false and restores process.exitCode', async () => {
    const report = { frames: 24, width: 320, height: 180, seconds: 2, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, totalMs: 3, realtime: 1, hz: 12, shots: null };
    const checks = { failed: ['replay does not match: d'], replay: { ok: false, detail: 'd' }, flashes: { general: 0, red: 0 } };
    const exportFilm = async () => ({ browser: 'Edge/1', report, bytes: Buffer.from('a'), checked: { strip: null, checks } });
    const { s } = await session({ film: { main: realFilm.main, exportFilm } });
    t.mock.method(console, 'error', () => {});
    process.exitCode = undefined;
    const record = await s.film('readout', { check: true, out: path.join(dir, 'f.mp4') });
    t.mock.restoreAll();
    assert.equal(process.exitCode, undefined);
    assert.equal(record.ok, false);
    assert.deepEqual(record.checks.failed, ['replay does not match: d']);
    await s.close();
  });

  await t.test('frames failure setting process.exitCode propagates ok: false onto the returned record', async () => {
    const seeds = { main: async () => { process.exitCode = 1; return { names: ['drift'], cells: [{ error: 'boom' }], failures: 1 }; } };
    const { s } = await session({ seeds });
    process.exitCode = undefined;
    const record = await s.frames('drift', { count: 2 });
    assert.equal(process.exitCode, undefined);
    assert.equal(record.ok, false);
    assert.equal(record.failures, 1);
    await s.close();
  });

  await t.test('a tool returning checks.failed without setting exitCode still propagates ok: false', async () => {
    const still = { main: async () => ({ ok: true, tool: 'still', checks: { failed: ['frame 0 is empty'] } }) };
    const { s } = await session({ still });
    const record = await s.still('specimen', { check: true });
    assert.equal(record.ok, false);
    await s.close();
  });

  await t.test('a pre-existing caller process.exitCode does not taint a passing call and is preserved', async () => {
    const drawStill = async () => ({ bytes: Buffer.from('png'), manifest: { piece: 'specimen', seed: 1 } });
    const { s } = await session({ still: { main: realStill.main, drawStill } });
    t.mock.method(console, 'error', () => {});
    process.exitCode = 2;
    const record = await s.still('specimen', { out: path.join(dir, 'ok.png') });
    t.mock.restoreAll();
    assert.equal(record.ok, true);
    assert.equal(process.exitCode, 2);
    await s.close();
  });
});

test('film draws on the session\'s browser, and only --crash-gpu takes a browser of its own', async (t) => {
  const dir = scratch(t);
  const real = require('../tools/film-cli.js');
  const report = { frames: 24, width: 1920, height: 1080, seconds: 1, bytes: 1, conversion: 'encoder', convertMs: 1, drawMs: 2, encodeWaitMs: 4, soundMs: 5, totalMs: 3, realtime: 0.33, manifest: { piece: 'drift', seed: 7 } };
  const edges = [];
  const exportFilm = async (target, film, browser, crashGpu, edge) => { edges.push(edge); return { browser: 'Edge/1', report, bytes: Buffer.from('a') }; };
  const { s, log } = await session({ film: { main: real.main, exportFilm } }, { browserArgs: ['--x'] });
  t.mock.method(console, 'error', () => {});
  const record = await s.film('drift', { out: path.join(dir, 'c.mp4') });
  await s.film('drift', { out: path.join(dir, 'd.mp4'), crashGpu: 100 });
  t.mock.restoreAll();
  assert.deepEqual([record.ok, record.tool, record.seed, record.outputs[0].bytes], [true, 'film', 7, 1]);
  // A film changes the page, so it loads it again on the warm browser.
  await edges[0]('<p>', { timeoutMs: 1 }, null);
  assert.deepEqual(log.at(-1), ['warm', { timeoutMs: 1, fresh: true }, STATE]);
  await edges[1]('<p>', { timeoutMs: 1 }, null);
  assert.deepEqual(log.at(-1), ['cold', { browserArgs: ['--x'], timeoutMs: 1 }]);
  assert.equal(log.filter(([kind]) => kind === 'launch').length, 1);
  await s.close();
});

test('frames is the seeds strip with --png and --json, captured on the session\'s browser', async () => {
  const calls = [];
  const seeds = { main: async (capture, argv) => { calls.push(argv); return capture('<p>', 'stem', { cells: 2 }); } };
  const captureSheet = async (html, stem, opts, edge) => edge(html, opts, null);
  const { s, log } = await session({ seeds, captureSheet }, { timeoutMs: 700 });
  assert.equal(await s.frames('drift', { at: [0, 1.5], seed: 3 }), 'warm');
  await s.frames('./p.cjs', { count: 9 });
  assert.deepEqual(calls, [
    ['drift', '--seed', '3', '--at', '0,1.5', '--png', '--json', '--timeout-ms', '700'],
    ['./p.cjs', '--frames', '9', '--png', '--json', '--timeout-ms', '700'],
  ]);
  assert.deepEqual(log.at(-1), ['warm', { cells: 2 }, STATE]);
  for (const opts of [{}, { at: [1], count: 2 }]) {
    await assert.rejects(s.frames('drift', opts), (error) => error.ok === false && /^frames: give at: \[seconds, \.\.\.\] or count: n, not both$/.test(error.error.message));
  }
  await s.close();
});

test('solve gives the solved state\'s shape at a seed and params, and a failed stage rejects by name', async (t) => {
  const dir = scratch(t);
  const piece = path.join(dir, 'grow.cjs');
  fs.writeFileSync(piece, `module.exports = {
  name: 'grow', size: { w: 10, h: 10 }, seed: 2,
  params: { n: { value: 3, min: 1, max: 9, meaning: 'how many points' }, fail: { value: 0, min: 0, max: 1, meaning: 'whether the second stage throws' } },
  state: () => ({}),
  build: [
    ['grow', (s) => { s.points = new Float32Array(s.params.n).map((_, i) => i * 2); s.items = [{ x: 1, y: 2 }]; s.label = 'g' + s.seed; }],
    ['maybe fail', (s) => { if (s.params.fail) throw new Error('asked to fail'); }],
  ],
  draw() {},
};\n`);
  const { s, log } = await session();
  const r = await s.solve(piece, { seed: 9, params: { n: 4 } });
  assert.deepEqual(r.state.points, { length: 4, kind: 'Float32Array', min: 0, max: 6 });
  assert.deepEqual(r.state.items, { length: 1, kind: 'array', of: { keys: ['x', 'y'] } });
  assert.equal(r.state.label, 'g9');
  assert.deepEqual([r.ok, r.tool, r.piece, r.seed, r.params, r.stages.of], [true, 'solve', 'grow', 9, { n: 4, fail: 0 }, 2]);
  assert.equal((await s.solve(piece)).seed, 2, 'the piece\'s own seed by default');
  const failed = await s.solve(piece, { params: { fail: 1 } }).then(() => null, (e) => e);
  assert.equal(failed.error.message, 'solve: grow failed in maybe fail, stage 2 of 2: asked to fail');
  await assert.rejects(s.solve(piece, { seed: -1 }), /^Error: solve: seed takes a whole number from 0 to 4294967295, got -1\n/);
  await assert.rejects(s.solve(piece, { at: 1 }), (e) => e.error.code === 'unknown-option');
  assert.deepEqual(log.map(([kind]) => kind), ['launch'], 'solve draws nothing');
  await s.close();
});

test('close waits for the calls made, closes the browser once, and later calls are refused', async () => {
  let release, calls = 0;
  // The first call waits for release(); any later one would draw at once.
  const main = () => (calls++ ? Promise.resolve({ ok: true, late: true }) : new Promise((resolve) => { release = () => resolve({ ok: true }); }));
  const { s, log } = await session({ still: { main } });
  const pending = s.still('drift');
  const closing = s.close();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(log.filter(([kind]) => kind === 'close').length, 0, 'not before the pending call settles');
  release();
  assert.deepEqual(await pending, { ok: true });
  await closing;
  await s.close();
  assert.deepEqual(log.filter(([kind]) => kind === 'close'), [['close', STATE, { soon: true }]]);
  await assert.rejects(s.still('drift'), (e) => e.ok === false && e.error.message === 'run: the session is closed; open() another');
});

test('close never costs the script what it drew: what it cannot end is said, and no connection to the browser holds the script open', async (t) => {
  // The browser's port and another one: neither side of a connection ever ends it.
  const ports = await Promise.all([0, 1].map(async () => {
    const server = net.createServer({ allowHalfOpen: true }, (socket) => { t.after(() => socket.destroy()); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    return server.address().port;
  }));
  const said = [], sockets = [];
  t.mock.method(console, 'error', (line) => said.push(line));
  const s = await open({}, {
    launch: async () => ({ ...STATE, port: ports[0] }), close: async () => { throw new Error('could not stop its browser, process 7'); },
    tools: { still: { main: async () => {
      for (const port of ports) { const socket = net.connect(port, '127.0.0.1'); sockets.push(socket); await once(socket, 'connect'); }
      return { ok: true };
    } } },
  });
  assert.deepEqual(await s.still('drift'), { ok: true });
  await s.close();
  assert.deepEqual(said, ['run: could not stop its browser, process 7']);
  assert.deepEqual(sockets.map((socket) => socket.destroyed), [true, false], 'only the ones to the browser are ended');
  sockets[1].destroy();
});

/** Hold `profile` as a browser holds its own: Windows lets no one else write its lockfile, and elsewhere its process names it. Resolves to its process id and what lets the profile go. */
async function hold(t, profile) {
  if (process.platform === 'win32') {
    const lock = path.join(profile, 'lockfile');
    fs.writeFileSync(lock, '');
    fs.chmodSync(lock, 0o444);
    return { pid: STATE.pid, letGo: () => fs.chmodSync(lock, 0o666) };
  }
  const browser = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', '--user-data-dir=' + profile], { stdio: 'ignore' });
  t.after(() => browser.kill('SIGKILL'));
  await once(browser, 'spawn');
  return { pid: browser.pid, letGo: async () => { browser.kill('SIGKILL'); await once(browser, 'exit'); } };
}

/** A script's session in a stand-in for its browser: `end` is what runs when the script ends, and `ended` lists the processes it would then have ended. */
async function ending(t, options) {
  const profile = scratch(t), before = process.listeners('exit'), ended = [], { kill } = process, { pid, letGo } = await hold(t, profile);
  const s = await open({}, { launch: async () => ({ ...STATE, pid, profile }), close: async () => {}, ...options });
  const [end] = process.listeners('exit').filter((listener) => !before.includes(listener));
  // Signal 0 only asks whether a process runs.
  t.mock.method(process, 'kill', (id, signal) => (signal === 0 ? kill(id, 0) : Boolean(ended.push(id))));
  return { s, profile, pid, letGo, end, ended };
}

test('a script that ends takes its browser with it, but not the program that has the id of one that ended by itself', async (t) => {
  const { s, pid, letGo, end, ended } = await ending(t);
  end();
  assert.deepEqual(ended, [pid], 'while it holds its profile');
  await letGo();
  end();
  assert.deepEqual(ended, [pid], 'once nothing holds it');
  await s.close();
});

test('a script that ends takes its browser with it, but not the program that has the id of a browser closed before', async (t) => {
  const closes = [], { s, profile, pid, letGo, end, ended } = await ending(t, { close: async () => { closes.push('close'); } });
  end();
  assert.deepEqual(ended, [pid]);
  fs.writeFileSync(path.join(profile, 'artifex-closed'), '');
  end();
  assert.deepEqual(ended, [pid], 'closed by a call, while Windows still holds its profile');
  await letGo();
  fs.rmSync(profile, { recursive: true });
  end();
  assert.deepEqual(ended, [pid], 'closed by a call, with no profile left');
  await s.close();
  assert.deepEqual(closes, [], 'and nothing is asked to close it again');
});

test('a replay at another seed is ok whatever it finds, unless the film was not compared to its end', async () => {
  const { parseArgs } = require('../tools/replay.js'), found = { match: false, detail: 'differs' };
  const { s } = await session({ replay: { parseArgs, replay: async () => ({ ...found }) } });
  const ok = async () => [(await s.replay('a.mp4')).ok, (await s.replay('a.mp4', { seed: 4 })).ok];
  assert.deepEqual(await ok(), [false, true]);
  found.unread = 7;
  assert.deepEqual(await ok(), [false, false]);
  await s.close();
});

test('open refuses an option it does not take, and a launch that fails rejects with its record', async () => {
  await assert.rejects(open({ headed: true }, { launch: async () => STATE }), (e) => e.error.code === 'unknown-option' && e.error.got === 'headed');
  await assert.rejects(open({ timeoutMs: 5 }, { launch: async () => STATE }), (e) => e.ok === false && /--timeout-ms|timeout/.test(e.error.message));
  await assert.rejects(open({}, { launch: async () => { throw new Error('browser: no Edge found'); } }), (e) => e.error.message === 'browser: no Edge found');
});
