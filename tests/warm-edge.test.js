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
const { warmEdge, warmState, launchEdge, idleFor, watchIdle, main, USAGE } = require('../tools/warm-edge.js');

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
  await assert.rejects(main([]), /^Error: edge: name a command\nusage: artifex edge start \[--idle-ms N\] \[--json\] \| status \[--json\] \| stop \[--json\]$/);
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
      wait: async () => {},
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
  t.mock.method(edge, 'processesOf', async () => ({ browser: process.pid, graphics: warm.graphics.pid }));
  t.mock.method(edge, 'connectCDP', async () => ({
    onEvent() {}, close() {},
    async send(method, { expression } = {}) {
      if (method === 'Page.navigate') { warm.loads++; delete page.key; return {}; }
      if (expression === edge.SAME_RASTER) warm.onDrawing?.();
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
  const close = async (closing, options) => { warm.closed.push([closing.pid, options, warm.held() ? 'tab held' : 'tab free']); if (warm.stuck) throw new Error('still running'); };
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
});

test('a warm Edge that a call closed no longer runs, whatever program has its process id now', async (t) => {
  const warm = await warmBrowser(t), RUNS = 'edge: running, process ' + process.pid, GONE = 'edge: not running';
  const after = async () => { const said = [await warm.call(async () => 'drawn')]; await main(['status'], { file: warm.file, log: (line) => said.push(line) }); return said; };
  assert.deepEqual(await after(), ['drawn', RUNS]);
  await warm.lose();
  warm.stuck = true;
  assert.deepEqual(await after(), ['cold drawn', RUNS], 'one that could not be closed still runs');
  warm.stuck = false;
  assert.deepEqual(await after(), ['cold drawn', GONE], 'closed, while Windows still holds its profile');
  const { asked } = warm;
  assert.deepEqual([await after(), warm.asked], [['cold drawn', GONE], asked], 'no later call looks for it');
  fs.rmSync(warm.profile, { recursive: true });
  assert.deepEqual(await after(), ['cold drawn', GONE], 'once its profile is gone too');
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
async function launched(t, { silent = false, spawnIn, ...options } = {}) {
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
      fs.writeFileSync(path.join(profile, 'DevToolsActivePort'), server.address().port + '\n/devtools/browser/x');
      const child = spawn(bin, ['-e', 'setInterval(() => {}, 1000)'], opts);
      t.after(() => child.kill('SIGKILL'));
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
    [{ spawnEdge: () => { throw denied; } }, 'edge: Edge launch failed: spawn EPERM', 'EPERM'],
    [{ spawnEdge: () => { const child = new EventEmitter(); setImmediate(() => child.emit('error', denied)); return child; } }, 'edge: Edge launch failed: spawn EPERM', 'EPERM'],
  ]) {
    const start = launched(t, { timeoutMs: 400, ...options });
    await assert.rejects(Promise.race([start, delay(20000, 'no answer for 20 s', { ref: false })]), (error) => { assert.deepEqual([error.message, error.code], [message, code]); return true; });
  }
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
    assert.match(parsed.usage, /^usage: artifex edge /);
  }
});
