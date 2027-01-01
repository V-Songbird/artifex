'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const diagnostics = require('node:diagnostics_channel');
const { EventEmitter, once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const edge = require('../tools/lib/edge-cdp.js');
const { warmEdge, warmState, launchEdge, holdsProfile, idleFor, watchIdle, main, USAGE } = require('../tools/warm-edge.js');

// A call the warm Edge must not take goes to withEdge with the same arguments.
test('warmEdge leaves to a cold Edge every call that could change the page, or with no warm Edge', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-'));
  try {
    const state = { pid: process.pid, port: 1, profile, version: {} };
    const work = async () => 'work';
    const cases = [[{}, null], ...['force', 'headed', 'phaseDeadline', 'file', 'spawn', 'edge'].map((key) => [{ [key]: 'x' }, state])];
    for (const [options, given] of cases) {
      const calls = [];
      const cold = async (...args) => { calls.push(args); return 'cold'; };
      assert.equal(await warmEdge('<p>', options, work, { cold, state: given }), 'cold', JSON.stringify(options));
      assert.deepEqual(calls, [['<p>', options, work]]);
    }
    // A tab another live process holds is busy: the call goes cold too.
    fs.writeFileSync(path.join(profile, 'artifex-tab.lock'), String(process.pid));
    let cold = 0;
    assert.equal(await warmEdge('<p>', {}, work, { cold: async () => { cold++; return 'cold'; }, state }), 'cold');
    assert.equal(cold, 1);
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test('warmState is null for a missing file and for an Edge that no longer runs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-'));
  try {
    assert.equal(warmState(path.join(dir, 'none.json')), null);
    const file = path.join(dir, 'state.json');
    fs.writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 7, port: 1, profile: dir }));
    assert.equal(warmState(file), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('npm run edge refuses anything but start, status or stop', async () => {
  await assert.rejects(main([]), /^Error: edge: name a command\nusage: art edge start \[--idle-ms N\] \[--json\] \| status \[--json\] \| stop \[--json\]$/);
  await assert.rejects(main(['launch']), /^Error: edge: unknown command launch\n/);
  await assert.rejects(main(['start', '--idle', '5']), /^Error: edge: unknown command start --idle 5\n/);
  await assert.rejects(main(['status', '--idle-ms', '5000']), /^Error: edge: unknown command status --idle-ms 5000\n/);
  await assert.rejects(main(['start', '--idle-ms', '--json']), /--idle-ms takes a whole number/);
  for (const value of ['999', '1.5', 'soon']) {
    await assert.rejects(main(['start', '--idle-ms', value]), { message: 'edge: --idle-ms takes a whole number of milliseconds from 1000 to 2147483647 (default 600000), got ' + value + '\n' + USAGE });
  }
});

// A replay's film is served at /file beside a page loaded for that call alone.
test('warmEdge takes a fresh call that serves a file, and leaves a reused page\'s file to a cold Edge', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-'));
  try {
    const state = { pid: process.pid, port: 1, profile, version: {} };
    const used = path.join(profile, 'artifex-last-use');
    const cold = async () => 'cold';
    await warmEdge('<p>', { file: Buffer.from('film') }, async () => 'work', { cold, state });
    assert.equal(fs.existsSync(used), false, 'a reused page\'s file never takes the tab');
    // Port 1 answers nothing, so the call ends cold, after it took and left the tab.
    await warmEdge('<p>', { file: Buffer.from('film'), fresh: true }, async () => 'work', { cold, state });
    assert.equal(fs.existsSync(used), true, 'a fresh call with a file took the tab');
    assert.equal(fs.existsSync(path.join(profile, 'artifex-tab.lock')), false, 'and left it');
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

test('a warm Edge stops itself after idleMs without a call, never while a call holds its tab', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-'));
  try {
    const file = path.join(dir, 'state.json'), used = path.join(dir, 'artifex-last-use'), lock = path.join(dir, 'artifex-tab.lock');
    const state = { pid: process.pid, port: 1, profile: dir, version: {} };
    fs.writeFileSync(file, JSON.stringify(state));
    fs.writeFileSync(used, '');
    const last = fs.statSync(used).mtimeMs;
    assert.equal(idleFor(state, last + 2500), 2500);
    // Idle 400 ms of 1000: the watcher waits a second, then closes it with the tab held.
    let clock = last + 400;
    const waits = [], closed = [];
    const close = async (s) => { closed.push([s.pid, fs.readFileSync(lock, 'utf8')]); };
    const stopped = await watchIdle(1000, { file, now: () => clock, wait: async (ms) => { waits.push(ms); clock += ms; }, close });
    assert.deepEqual([stopped, waits, closed], ['stopped', [1000], [[process.pid, String(process.pid)]]]);
    assert.equal(fs.existsSync(file), false, 'its state file is gone');
    assert.equal(fs.existsSync(lock), false, 'its tab lock is released after closing');
    // A live process holds the tab: idle 0 however old the last call, and stop removes the state file.
    fs.writeFileSync(file, JSON.stringify(state));
    fs.writeFileSync(lock, String(process.pid));
    assert.equal(idleFor(state, last + 1e9), 0);
    const busy = [];
    const gone = await watchIdle(1000, { file, now: () => last + 1e9, wait: async (ms) => { busy.push(ms); fs.rmSync(file); }, close });
    assert.deepEqual([gone, busy, closed.length], ['gone', [1000], 1]);
    // Another Edge started in its place: this watcher leaves it to its own.
    fs.rmSync(lock);
    fs.writeFileSync(file, JSON.stringify(state));
    const replaced = await watchIdle(1000, { file, now: () => last, wait: async () => fs.writeFileSync(file, JSON.stringify({ ...state, pid: process.ppid })), close });
    assert.deepEqual([replaced, closed.length], ['gone', 1]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('closeEdge spares a recycled PID, kills a hung Edge that still owns its profile, and never removes a profile held by a live browser', async () => {
  const { closeEdge } = require('../tools/warm-edge.js');
  const killed = [], removed = [];
  const state = { pid: process.pid, profile: 'mock-profile', version: { webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/gone' } };

  // 1. Unreachable CDP + non-owning recycled PID: do not kill, clean up unowned profile.
  await closeEdge(state, {
    cdp: async () => { throw new Error('ECONNREFUSED'); },
    owns: () => false,
    kill: async (pid) => { killed.push(pid); },
    remove: async (p) => { removed.push(p); },
  });
  assert.deepEqual(killed, [], 'unreachable CDP endpoint must not taskkill an unrelated recycled PID');
  assert.deepEqual(removed, ['mock-profile']);

  // 2. Mismatched browser PID on CDP port: do not kill state.pid.
  await closeEdge(state, {
    cdp: async () => ({
      async send(method) { return method === 'SystemInfo.getProcessInfo' ? { processInfo: [{ type: 'browser', id: process.pid + 99999 }] } : {}; },
      close() {},
    }),
    owns: () => false,
    kill: async (pid) => { killed.push(pid); },
    remove: async (p) => { removed.push(p); },
  });
  assert.deepEqual(killed, [], 'mismatched browser PID must not kill state.pid');

  // 3. Hung Edge (CDP unreachable, but owns(state) is true): kills hung browser, then removes profile once stopped.
  let hungAlive = true;
  await closeEdge(state, {
    cdp: async () => { throw new Error('TimeoutError'); },
    owns: () => true,
    alive: () => hungAlive,
    waitMs: 10,
    kill: async (pid) => { killed.push(pid); hungAlive = false; },
    remove: async (p) => { removed.push(p + ':after-kill'); },
  });
  assert.deepEqual(killed, [process.pid], 'hung Edge owning profile is terminated');
  assert.ok(removed.includes('mock-profile:after-kill'), 'profile is removed once hung Edge stops');

  // 4. If browser refuses to die and still holds profile, closeEdge throws and leaves profile intact.
  const keptRemoved = [];
  await assert.rejects(
    () => closeEdge(state, {
      cdp: async () => { throw new Error('TimeoutError'); },
      owns: () => true,
      alive: () => true,
      waitMs: 10,
      kill: async () => {},
      remove: async (p) => { keptRemoved.push(p); },
    }),
    /still running and holds mock-profile/,
  );
  assert.deepEqual(keptRemoved, [], 'profile must not be deleted while browser still holds it');
});

test('closeEdge ends a script\'s own browser on Windows as a command\'s is ended, by its process id only while it owns the profile', async () => {
  const { closeEdge } = require('../tools/warm-edge.js');
  const state = { pid: process.pid, profile: 'mock-profile', version: { webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/gone' } };
  const dropped = [], removed = [];
  let owned = true;
  const options = { soon: true, platform: 'win32', drop: async (profile, own) => { dropped.push([profile, own()]); }, owns: () => owned,
    cdp: async () => { throw new Error('ECONNREFUSED'); }, kill: async () => {}, remove: async (profile) => { removed.push(profile); }, waitMs: 10 };
  await closeEdge(state, options);
  owned = false;
  await closeEdge(state, options);
  assert.deepEqual([dropped, removed], [[['mock-profile', process.pid], ['mock-profile', undefined]], []]);
  // Elsewhere, and for a warm browser, the whole closing is waited for.
  await closeEdge(state, { ...options, platform: 'linux' });
  await closeEdge(state, { ...options, soon: false });
  assert.deepEqual([dropped.length, removed], [2, ['mock-profile', 'mock-profile']]);
});

test('elsewhere than on Windows a script\'s own browser that does not close is killed after a second', async (t) => {
  const { closeEdge } = require('../tools/warm-edge.js');
  const state = { pid: 7, profile: 'mock-profile', version: { webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/hung' } };
  let now = 0, killed = null;
  t.mock.method(performance, 'now', () => now);
  await closeEdge(state, {
    soon: true, platform: 'linux', owns: () => true, alive: () => { now += 100; return killed === null; },
    cdp: async () => { throw new Error('TimeoutError'); }, kill: async () => { killed = now; }, remove: async () => {},
  });
  assert.ok(killed >= 1000 && killed < 2000, 'killed after ' + killed + ' ms');
});

test('elsewhere than on Windows a browser holds its profile while its process runs on it, whatever lock a crash left', (t) => {
  const profile = '/tmp/artifex-browser-1-a', line = '/opt/msedge\0--user-data-dir=' + profile + '\0--headless=new\0';
  const holds = (text, platform = 'linux') => holdsProfile({ pid: 7, profile }, { platform, line: (pid) => { assert.equal(pid, 7); return text; } });
  let lock = 'host-7';
  t.mock.method(fs, 'readlinkSync', () => lock);
  assert.equal(holds(line), true);
  assert.equal(holds(line.replaceAll('\0', ' '), 'darwin'), true);
  assert.equal(holds(''), false, 'it has ended, and its lock is still there');
  assert.equal(holds('rm\0-rf\0' + profile + '\0'), false, 'another program has its process id now');
  assert.equal(holds(null), true, 'where no command line can be read, the lock says whose the profile is');
  lock = 'host-8';
  assert.equal(holds(null), false);
});

test('watchIdle releases its tab lock in try/finally when close throws', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json'), used = path.join(dir, 'artifex-last-use'), lock = path.join(dir, 'artifex-tab.lock');
  const state = { pid: process.pid, port: 1, profile: dir, version: {} };
  fs.writeFileSync(file, JSON.stringify(state));
  fs.writeFileSync(used, '');
  const last = fs.statSync(used).mtimeMs;
  let heldDuringClose = false;
  await assert.rejects(
    watchIdle(1000, {
      file,
      now: () => last + 2000,
      // The clock stands still here: a watcher that waited would wait for ever.
      wait: async () => { throw new Error('waited instead of closing'); },
      close: async () => {
        heldDuringClose = fs.existsSync(lock);
        throw new Error('close failed');
      },
    }),
    /close failed/,
  );
  assert.equal(heldDuringClose, true, 'lock is held during close');
  assert.equal(fs.existsSync(lock), false, 'lock is released even when close throws');
  assert.equal(fs.existsSync(file), true, 'state file stays when close fails');
});

test('warmEdge null-guards empty or non-page /json/list responses and falls back to cold Edge', async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  let body = '[]';
  let statusCode = 200;
  const server = http.createServer((_req, res) => {
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const state = { pid: process.pid, port: server.address().port, profile, version: {} };

  for (const [code, payload] of [[200, '[]'], [200, JSON.stringify([{ type: 'service_worker', webSocketDebuggerUrl: 'ws://127.0.0.1:1' }])], [500, '{}']]) {
    statusCode = code;
    body = payload;
    let coldCalls = 0;
    const out = await warmEdge('<p>', {}, async () => 'warm', {
      cold: async () => { coldCalls++; return 'cold'; },
      state,
    });
    assert.equal(out, 'cold', `${code} ${payload}`);
    assert.equal(coldCalls, 1);
    assert.equal(fs.existsSync(path.join(profile, 'artifex-tab.lock')), false, 'tab lock is released after fallback');
  }
});

// A warm browser whose graphics process is a real one, `graphics`, that a test ends; `file` names it as start does.
// Its page draws once `onDrawing` settles. With `stuck` closing it fails, and with `unlisted` it lists no graphics process.
async function warmBrowser(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-')), profile = path.join(dir, 'profile'), page = {};
  const warm = { profile, file: path.join(dir, 'state.json'), asked: 0, loads: 0, said: [], cold: [], closed: [] };
  fs.mkdirSync(profile);
  const stand = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const server = http.createServer((_req, res) => { warm.asked++; res.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:1/page' }])); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Asked of the system, as the watch asks: Windows can hold back a process's exit event for a minute.
  warm.lose = async () => { const { pid } = warm.graphics; process.kill(pid, 'SIGKILL'); for (;;) { try { process.kill(pid, 0); } catch { return; } await delay(5); } };
  warm.replace = () => { warm.graphics?.kill('SIGKILL'); warm.graphics = stand(); };
  warm.replace();
  t.after(() => { warm.graphics.kill('SIGKILL'); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  t.mock.method(console, 'error', (line) => { warm.said.push(line); });
  t.mock.method(edge, 'processesOf', async () => ({ browser: process.pid, graphics: warm.unlisted ? undefined : warm.graphics.pid }));
  t.mock.method(edge, 'connectCDP', async (_url, signal) => ({
    onEvent() {}, close() {},
    async send(method, { expression } = {}) {
      if (method === 'Page.navigate') { warm.loads++; delete page.key; return {}; }
      if (expression === edge.SAME_RASTER) await warm.onDrawing?.(signal);
      const set = /^globalThis\.__artifexWarmKey = (.*)$/.exec(expression ?? '');
      if (set) page.key = JSON.parse(set[1]);
      return { result: { value: expression === 'globalThis.__artifexWarmKey || null' ? page.key ?? null : true } };
    },
  }));
  const state = { pid: process.pid, port: server.address().port, profile, version: { webSocketDebuggerUrl: 'ws://127.0.0.1:1/browser' } };
  fs.writeFileSync(warm.file, JSON.stringify(state));
  warm.port = state.port;
  const cold = async (html, options, work) => { warm.cold.push(options); return 'cold ' + await work(); };
  warm.held = () => fs.existsSync(path.join(profile, 'artifex-tab.lock'));
  const close = async (closing, options) => { warm.closed.push([closing.pid, options, warm.held() ? 'tab held' : 'tab free']); if (warm.stuck) throw new Error('edge: could not stop its browser, process 7'); };
  warm.call = (work) => warmEdge('<p>', { command: 'still' }, work, { cold, state, close });
  return warm;
}

test('warmEdge draws on a cold Edge what a lost graphics process took with it, and closes the warm Edge that lost it', async (t) => {
  const CLOSED = [[process.pid, { soon: true }, 'tab held']];
  await t.test('a loss while the call draws', async (t) => {
    const warm = await warmBrowser(t), held = [];
    let drawn = 0;
    const work = async () => { held.push(warm.held()); if (drawn++) return 'whole'; await warm.lose(); return 'empty'; };
    assert.equal(await warm.call(work), 'cold whole');
    assert.deepEqual(warm.cold, [{ command: 'still', lost: true }], 'one more loss is the last');
    assert.deepEqual(warm.said, ['still: the browser lost its graphics process while it drew; drawing again in a new one']);
    assert.deepEqual(held, [true, false], 'the tab is free while the cold Edge draws');
    assert.deepEqual(warm.closed, CLOSED);
  });
  await t.test('a graphics process that had ended before the call', async (t) => {
    const warm = await warmBrowser(t);
    await warm.lose();
    assert.equal(await warm.call(async () => 'whole'), 'cold whole');
    assert.deepEqual([warm.cold, warm.said, warm.loads], [[{ command: 'still' }], [], 0], 'nothing was drawn, so nothing is drawn again');
    assert.deepEqual(warm.closed, CLOSED);
  });
  await t.test('a loss between two calls, with another process in its place by the second', async (t) => {
    const warm = await warmBrowser(t), calls = [];
    for (const before of [() => {}, () => {}, warm.replace]) { before(); calls.push([await warm.call(async () => 'drawn'), warm.loads, warm.closed.length]); }
    assert.deepEqual(calls, [['drawn', 1, 0], ['drawn', 1, 0], ['cold drawn', 1, 1]], 'loaded, reused, and left to a cold Edge');
    assert.deepEqual([warm.closed, warm.said], [CLOSED, []]);
  });
  await t.test('a browser that settles on a graphics process as it first draws keeps it, and stays open', async (t) => {
    const warm = await warmBrowser(t);
    let settled = false;
    const draw = () => { if (!settled) warm.replace(); settled = true; };
    warm.onDrawing = draw;
    for (const call of ['first', 'second']) assert.equal(await warm.call(async () => { draw(); return call; }), call);
    assert.deepEqual([warm.closed, warm.cold], [[], []]);
  });
  await t.test('a browser that lists no graphics process draws its first small canvas only once, and is watched when it lists one', async (t) => {
    const warm = await warmBrowser(t);
    let drawn = 0;
    warm.onDrawing = () => { drawn++; };
    warm.unlisted = true;
    for (const call of ['first', 'second']) assert.equal(await warm.call(async () => call), call);
    warm.unlisted = false;
    assert.equal(await warm.call(async () => 'third'), 'third');
    assert.deepEqual([drawn, warm.closed], [1, []]);
    warm.replace();
    assert.equal(await warm.call(async () => 'fourth'), 'cold fourth');
    assert.deepEqual(warm.closed, CLOSED);
  });
  await t.test('a browser that has not drawn its first small canvas in 10 seconds', async (t) => {
    const warm = await warmBrowser(t), realSetTimeout = globalThis.setTimeout;
    t.after(() => { globalThis.setTimeout = realSetTimeout; });
    globalThis.setTimeout = (run, ms, ...rest) => realSetTimeout(run, ms === 10000 ? 0 : ms, ...rest);
    // It answers at last only when nothing stops it, so a call that waits for it draws there.
    warm.onDrawing = (signal) => new Promise((resolve, reject) => {
      realSetTimeout(resolve, 2000).unref();
      signal.addEventListener('abort', () => reject(signal.reason));
    });
    assert.equal(await warm.call(async () => 'whole'), 'cold whole');
    assert.deepEqual([warm.cold, warm.said], [[{ command: 'still' }], ['still: the browser drew nothing for 10 s; drawing again in a new one']]);
    assert.deepEqual(warm.closed, CLOSED);
  });
});

test('a warm Edge that a call closed no longer runs, whatever program has its process id now', async (t) => {
  const warm = await warmBrowser(t), RUNS = 'edge: running, process ' + process.pid, GONE = 'edge: not running';
  const after = async () => { const said = [await warm.call(async () => 'drawn')]; await main(['status'], { file: warm.file, log: (line) => said.push(line) }); return said; };
  assert.deepEqual(await after(), ['drawn', RUNS]);
  await warm.lose();
  warm.stuck = true;
  assert.deepEqual(await after(), ['cold drawn', RUNS], 'one that could not be closed still runs');
  assert.deepEqual(warm.said, ['still: could not stop its browser, process 7'], 'and the command says so');
  warm.stuck = false;
  assert.deepEqual(await after(), ['cold drawn', GONE], 'closed, while Windows still holds its profile');
  const { asked } = warm;
  assert.deepEqual([await after(), warm.asked], [['cold drawn', GONE], asked], 'no later call looks for it');
  fs.rmSync(warm.profile, { recursive: true });
  assert.deepEqual(await after(), ['cold drawn', GONE], 'once its profile is gone too');
});

test('of two calls that meet a tab lock a stopped call left, one takes the tab, even when it does so between the other\'s look and its removal', async (t) => {
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  // The last thing a call looks at before it judges the lock: the process it names, or its age when it names none.
  for (const [left, look] of [[String(ended), 'readFileSync'], ['', 'statSync']]) {
    await t.test(left ? 'a lock that names an ended process' : 'a lock that names no process', async (t) => {
      const warm = await warmBrowser(t), lock = path.join(warm.profile, 'artifex-tab.lock'), real = fs[look];
      fs.writeFileSync(lock, left);
      fs.utimesSync(lock, 1000, 1000);
      let met = false, second;
      t.mock.method(fs, look, (file, ...rest) => {
        const seen = real.call(fs, file, ...rest);
        // A call takes the tab before it first waits, so the second holds it when this returns.
        if (!met && String(file) === lock) { met = true; second = warm.call(async () => 'second'); }
        return seen;
      });
      const first = warm.call(async () => 'first');
      assert.deepEqual([await first, await second], ['cold first', 'second']);
      assert.deepEqual(fs.readdirSync(warm.profile).filter((name) => name.includes('lock')), [], 'no lock is left');
    });
  }
});

test('a tab lock that names no process is another call\'s until it is 5 seconds old', async (t) => {
  const warm = await warmBrowser(t), lock = path.join(warm.profile, 'artifex-tab.lock');
  let now = 1000000;
  t.mock.method(Date, 'now', () => now);
  fs.writeFileSync(lock, '');
  fs.utimesSync(lock, 1000, 1000);
  now += 4999;
  assert.equal(await warm.call(async () => 'drawn'), 'cold drawn');
  assert.equal(warm.held(), true, 'the lock is left alone');
  now += 1;
  assert.equal(await warm.call(async () => 'drawn'), 'drawn');
  assert.equal(warm.held(), false);
});

test('a call ends its connections to a warm Edge it closes, and leaves those to one that stays open', async (t) => {
  const warm = await warmBrowser(t), other = net.createServer().listen(0, '127.0.0.1'), sockets = [];
  await once(other, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); other.close(); });
  const work = async () => {
    for (const port of [warm.port, other.address().port]) { const socket = net.connect(port, '127.0.0.1'); sockets.push(socket); await once(socket, 'connect'); }
    return 'drawn';
  };
  const open = () => sockets.map((socket) => !socket.destroyed), listening = () => diagnostics.hasSubscribers('net.client.socket');
  assert.equal(await warm.call(work), 'drawn');
  assert.deepEqual([open(), listening()], [[true, true], false], 'the browser stays open, and so do they');
  assert.equal(await warm.call(async () => { if (sockets.length === 2) { await work(); await warm.lose(); } return 'drawn'; }), 'cold drawn');
  assert.deepEqual([open(), listening()], [[true, true, false, true], false], 'only those of the call that closed it, and only to it');
});

// What launchEdge resolves to with a stand-in browser that opens its port; `asked` lists what that port was asked for. A `silent` one never answers.
// The process started here runs `script`, and with `opens` false opens no port. With `gone` it is a stand-in with this process's id, which ended with that code or, when null, still runs. `started` is given it and its profile.
async function launched(t, { silent = false, opens = true, spawnIn, gone, started, script = 'setInterval(() => {}, 1000)', ...options } = {}) {
  const asked = [], server = http.createServer((request, res) => { asked.push(request.url); if (!silent) res.end(JSON.stringify({ Browser: 'Edg/1', webSocketDebuggerUrl: 'ws://127.0.0.1:1/browser' })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const state = await launchEdge({
    findEdge: async () => process.execPath,
    connectCDP: async () => ({ send: async () => ({ processInfo: [{ type: 'browser', id: process.pid }] }), close() {} }),
    spawnEdge: (bin, args, opts) => {
      const profile = args.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
      spawnIn?.(opts.cwd);
      t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
      if (opens) fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), server.address().port + '\n/devtools/browser/x');
      const child = gone === undefined ? spawn(bin, ['-e', script], opts) : Object.assign(new EventEmitter(), { pid: process.pid, exitCode: gone, signalCode: null });
      if (gone === undefined) t.after(() => child.kill('SIGKILL'));
      started?.(child, profile);
      return child;
    },
    ...options,
  });
  return { state, asked };
}

test('launchEdge says, within its limit, what a browser that did not start left undone', async (t) => {
  const denied = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }), never = (url, signal) => new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); });
  for (const [options, message, code] of [
    [{ connectCDP: never }, 'edge: Edge did not give its process id within 400 ms'],
    [{ silent: true }, 'edge: Edge did not open its debugging port within 400 ms'],
    [{ opens: false, script: 'process.exit(3)', timeoutMs: 15000 }, 'edge: Edge exited before it opened its debugging port (3)'],
    [{ spawnEdge: () => { throw denied; } }, 'edge: Edge launch failed: spawn EPERM', 'EPERM'],
    [{ spawnEdge: () => { const child = new EventEmitter(); setImmediate(() => child.emit('error', denied)); return child; } }, 'edge: Edge launch failed: spawn EPERM', 'EPERM'],
  ]) {
    const start = launched(t, { timeoutMs: 400, ...options });
    await assert.rejects(Promise.race([start, delay(20000, 'no answer for 20 s', { ref: false })]), (error) => { assert.deepEqual([error.message, error.code], [message, code]); return true; });
  }
});

const nameless = async () => ({ send: async () => ({ processInfo: [] }), close() {} }), NAMELESS = 'edge: browser did not report its process id';

test('on Windows launchEdge ends the browser of a launch that failed as a command\'s is ended, one that relaunched itself too, and says what may still run', async (t) => {
  const LEFT = 'its browser gave no answer and may still run on ';
  // Its process id is the browser's only while the process started here runs. One that ended with 0 has relaunched itself, and one that ended with 1 has left nothing and is not waited for.
  for (const [gone, own, left] of [[undefined, true], [0, false], [0, false, LEFT], [1, null]]) {
    const dropped = [];
    let at;
    await assert.rejects(launched(t, {
      connectCDP: nameless, platform: 'win32', gone, started: (child, profile) => { at = profile; },
      drop: async (profile, id, options) => { dropped.push([profile, id && id() !== undefined, options]); if (left) throw new Error(left + profile); },
    }), (error) => { assert.equal(error.message, (gone ? 'edge: Edge exited before it opened its debugging port (1)' : NAMELESS) + (left ? '; ' + left + at : '')); return true; });
    assert.deepEqual(dropped, [[at, own, { limitMs: 10000 }]]);
  }
});

test('elsewhere launchEdge ends the whole group of the process whose launch failed, waits 10 seconds for it, and says when it still runs', async (t) => {
  for (const stuck of [false, true]) {
    const asked = [], removed = [];
    let child, now = 0;
    const mocks = [
      t.mock.method(process, 'kill', (pid, signal) => { asked.push([pid, signal]); if (!stuck) child.signalCode = signal; return true; }),
      t.mock.method(performance, 'now', () => (now += 500)),
    ];
    try {
      await assert.rejects(launched(t, {
        connectCDP: nameless, platform: 'linux', gone: null, started: (it) => { child = it; }, removeProfile: async (profile, options) => { removed.push(options); },
      }), { message: NAMELESS + (stuck ? '; could not stop its browser, process ' + process.pid : '') });
    } finally { for (const { mock } of mocks) mock.restore(); }
    assert.deepEqual([asked, removed], [[[-process.pid, 'SIGKILL']], stuck ? [] : [{ limitMs: 10000 }]], 'a profile still in use is left');
  }
});

test('a launch that failed ends what the process it started had started too, such as the browser behind a script', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-')), file = path.join(dir, 'pid'), browser = () => Number(fs.readFileSync(file, 'utf8'));
  const alive = () => { try { process.kill(browser(), 0); return true; } catch { return false; } };
  t.after(() => { try { process.kill(browser(), 'SIGKILL'); } catch { /* it has ended */ } fs.rmSync(dir, { recursive: true, force: true }); });
  const script = `const fs = require('node:fs'), file = ${JSON.stringify(file)};
    const { pid } = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(file + '.part', String(pid)); fs.renameSync(file + '.part', file); setInterval(() => {}, 1000);`;
  // The launch fails once that browser runs.
  const connectCDP = async (url, signal) => { while (!fs.existsSync(file)) await delay(20, undefined, { signal }); return nameless(); };
  await assert.rejects(launched(t, { script, connectCDP }), { message: NAMELESS });
  for (const until = performance.now() + 20000; alive() && performance.now() < until;) await delay(20);
  assert.equal(alive(), false);
});

test('a warm Edge takes only the calls whose environment chooses the browser it was started as', async (t) => {
  const { state, asked } = await launched(t);
  const looks = async () => { asked.length = 0; assert.equal(await warmEdge('<p>', {}, async () => 'warm', { state, cold: async () => 'cold' }), 'cold'); return asked.includes('/json/list'); };
  assert.equal(await looks(), true, 'the settings it was started with');
  for (const [name, value] of [['EDGE_PATH', 'X:/another.exe'], ['CHROME_PATH', 'X:/another.exe'], ['PUPPETEER_EXECUTABLE_PATH', 'X:/another.exe'], ['ARTIFEX_BROWSER_ARGS', '--disable-accelerated-2d-canvas']]) {
    const before = process.env[name];
    process.env[name] = value;
    try { assert.equal(await looks(), false, name); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
  }
  assert.equal(await looks(), true, 'the same settings again');
});

test('edge start leaves the folder it was run in free to rename or delete', async (t) => {
  const { state } = await launched(t, { cwd: os.homedir(), spawnIn: (cwd) => assert.equal(cwd, os.homedir()) });
  const file = path.join(state.profile, 'state.json'), ran = [], said = [];
  await main(['start'], {
    file, log: (line) => said.push(line),
    launch: async ({ cwd }) => { ran.push(['the browser', cwd]); return state; },
    run: (exe, args, { cwd }) => { ran.push([args[1], cwd]); return { unref() {} }; },
  });
  assert.match(said.join(), /^edge: running, process /);
  assert.deepEqual(ran, [['the browser', os.tmpdir()], ['watch', os.tmpdir()]]);
});

// Runs `edge start` in `count` processes at once, whose launch takes half a second and gives this process's id: what each printed, and what they launched and watched.
async function startsAtOnce(t, count, before = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-')), file = path.join(dir, 'state.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  before(file);
  const script = `const fs = require('node:fs'), path = require('node:path'), { main } = require(${JSON.stringify(path.join(__dirname, '..', 'tools', 'warm-edge.js'))});
    const [dir, pid] = process.argv.slice(1), note = (what) => fs.appendFileSync(path.join(dir, 'log'), what + '\\n');
    process.stdout.write('ready\\n');
    for (const until = Date.now() + 60000; !fs.existsSync(path.join(dir, 'go'));) if (Date.now() > until) process.exit(1);
    main(['start', '--json'], {
      file: path.join(dir, 'state.json'),
      launch: async () => {
        note('launch');
        await new Promise((resolve) => setTimeout(resolve, 500));
        const profile = path.join(dir, 'profile-' + process.pid);
        fs.mkdirSync(profile);
        return { pid: Number(pid), port: process.pid, profile, version: {} };
      },
      run: () => { note('watch'); return { unref() {} }; },
    });`;
  const commands = Array.from({ length: count }, () => {
    const child = spawn(process.execPath, ['-e', script, dir, String(process.pid)], { stdio: ['ignore', 'pipe', 'inherit'], timeout: 90000, killSignal: 'SIGKILL' }), one = { child, out: '', closed: once(child, 'close') };
    child.stdout.on('data', (text) => { one.out += text; });
    t.after(() => { child.kill('SIGKILL'); return one.closed; });
    return one;
  });
  await Promise.all(commands.map(({ child, closed }) => Promise.race([once(child.stdout, 'data'), closed.then(() => { throw new Error('a command ended before it was ready'); })])));
  fs.writeFileSync(path.join(dir, 'go'), '');
  for (const { closed } of commands) await closed;
  assert.deepEqual(fs.readdirSync(dir).filter((name) => /lock|tmp/.test(name)), [], 'no lock is left');
  return { said: commands.map(({ out }) => JSON.parse(out.split('\n')[1])), did: fs.readFileSync(path.join(dir, 'log'), 'utf8').trim().split('\n'), kept: warmState(file) };
}

test('of several edge starts at once one launches a browser and its watcher, and the others reuse it, past a lock that a stopped command left', async (t) => {
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  for (const before of [undefined, (file) => fs.writeFileSync(file + '.lock', String(ended))]) {
    const { said, did, kept } = await startsAtOnce(t, 4, before);
    assert.deepEqual(did, ['launch', 'watch']);
    assert.deepEqual(said.map((one) => one.alreadyRunning).sort(), [false, true, true, true]);
    assert.deepEqual(said.map((one) => one.port), said.map(() => kept.port), 'all of them name the browser that is kept');
  }
});

test('edge stop waits for a start under way and closes its browser, and the idle watcher closes none meanwhile', async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-browser-warm-')), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-test-')), file = path.join(dir, 'state.json');
  t.after(() => { for (const one of [profile, dir]) fs.rmSync(one, { recursive: true, force: true }); });
  const state = { pid: process.pid, port: 1, profile, version: { webSocketDebuggerUrl: 'ws://127.0.0.1:1/browser' } }, said = [], log = (line) => said.push(line);
  let launched;
  const start = main(['start'], { file, log, launch: () => new Promise((resolve) => { launched = resolve; }), run: () => ({ unref() {} }) });
  const stop = main(['stop'], { file, log });
  await delay(200);
  assert.deepEqual(said, []);
  launched(state);
  await Promise.all([start, stop]);
  assert.match(said.join('\n'), /^edge: running, process .*\nedge: stopped, profile removed$/);
  assert.deepEqual([fs.readdirSync(dir), fs.existsSync(profile)], [[], false]);
  // A command holds the state file: the watcher waits, however long the browser has been idle.
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(profile, 'artifex-last-use'), '');
  fs.writeFileSync(file, JSON.stringify(state));
  fs.writeFileSync(file + '.lock', String(process.pid));
  const did = [];
  const ended = await watchIdle(1000, { file, now: () => Date.now() + 1e9, wait: async () => { did.push('wait'); fs.rmSync(file + '.lock'); }, close: async () => { did.push('close'); } });
  assert.deepEqual([ended, did, fs.readdirSync(dir)], ['stopped', ['wait', 'close'], []]);
  // A call that ends just after the watcher found the browser idle counts: it waits again.
  fs.writeFileSync(file, JSON.stringify(state));
  let clock = Date.now() + 1e6, asked = 0;
  const now = () => { if (asked++ === 1) fs.utimesSync(path.join(profile, 'artifex-last-use'), clock / 1000, clock / 1000); return clock; };
  did.length = 0;
  await watchIdle(1000, { file, now, wait: async (ms) => { did.push('wait'); clock += ms; }, close: async () => { did.push('close'); } });
  assert.deepEqual(did, ['wait', 'close']);
});

test('launchEdge names its profile by its owner, and on a launch timeout stops its detached child and removes that profile', async (t) => {
  let spawnedPid = null;
  let capturedProfile = null;
  const childPids = [];
  t.after(() => {
    for (const pid of childPids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });
  for (const [owner, name] of [[undefined, /^artifex-browser-warm-/], [4242, /^artifex-browser-4242-/]]) {
    spawnedPid = null;
    await assert.rejects(
      launchEdge({
        owner,
        timeoutMs: 120,
        findEdge: async () => process.execPath,
        spawnEdge: (_bin, args, opts) => {
          const profArg = args.find((a) => a.startsWith('--user-data-dir='));
          capturedProfile = profArg.slice('--user-data-dir='.length);
          const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], opts);
          spawnedPid = child.pid;
          childPids.push(child.pid);
          return child;
        },
      }),
      /did not open its debugging port within 120 ms/,
    );
    assert.match(path.basename(capturedProfile), name);
    assert.ok(spawnedPid, 'a detached child was spawned');
    assert.throws(() => process.kill(spawnedPid, 0), { code: 'ESRCH' }, 'timed-out detached child must be terminated');
    assert.equal(fs.existsSync(capturedProfile), false, 'temporary profile must be removed after timeout');
  }
});

test('warm-edge CLI supports -h, --help, and --json records on success and refusal', async (t) => {
  const tool = path.join(__dirname, '..', 'tools', 'warm-edge.js');
  for (const flag of ['-h', '--help']) {
    const r = spawnSync(process.execPath, [tool, flag], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(r.status, 0, `${flag}: ${r.stderr}`);
    assert.equal(r.stdout.trim(), USAGE);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-warm-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');

  const lines = [];
  await main(['status', '--json'], { file, log: (s) => lines.push(s) });
  assert.deepEqual(JSON.parse(lines.pop()), { ok: true, tool: 'edge', command: 'status', running: false, pid: null, port: null, profile: null, idleMs: null });

  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port: '9222', profile: dir, idleMs: 60000 }));
  await main(['status', '--json'], { file, log: (s) => lines.push(s) });
  assert.deepEqual(JSON.parse(lines.pop()), { ok: true, tool: 'edge', command: 'status', running: true, pid: process.pid, port: 9222, profile: dir, idleMs: 60000 });

  const missingFile = path.join(dir, 'missing.json');
  await main(['stop', '--json'], { file: missingFile, log: (s) => lines.push(s) });
  assert.deepEqual(JSON.parse(lines.pop()), { ok: true, tool: 'edge', command: 'stop', running: false, stopped: false });

  const refused = spawnSync(process.execPath, [tool, 'bogus', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^edge: unknown command bogus --json\nusage: /);
  const rec = JSON.parse(refused.stdout);
  assert.equal(rec.ok, false);
  assert.equal(rec.error.code, 'refused');
  assert.match(rec.error.message, /unknown command bogus --json/);

  await assert.rejects(main(['start', '--idle-ms', '']), /--idle-ms takes a whole number .* got ""\n/);
  await assert.rejects(main(['start', '--idle-ms', '1000', '--idle-ms', '2000']), /^Error: edge: give --idle-ms only once\n/);

  const helpJson = [];
  await main(['--help', '--json'], { file, log: (s) => helpJson.push(s) });
  await main(['-h', '--json'], { file, log: (s) => helpJson.push(s) });
  for (const raw of helpJson) {
    const parsed = JSON.parse(raw);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.tool, 'edge');
    assert.match(parsed.usage, /^usage: art edge /);
  }
});
