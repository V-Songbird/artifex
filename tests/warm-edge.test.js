'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { warmEdge, warmState, idleFor, watchIdle, main } = require('../tools/warm-edge.js');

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
  await assert.rejects(main([]), /^Error: edge: name a command\nusage: node tools\/warm-edge\.js start \[--idle-ms N\] \| status \| stop$/);
  await assert.rejects(main(['launch']), /^Error: edge: unknown command launch\n/);
  await assert.rejects(main(['start', '--idle', '5']), /^Error: edge: unknown command start --idle 5\n/);
  await assert.rejects(main(['status', '--idle-ms', '5000']), /^Error: edge: unknown command status --idle-ms 5000\n/);
  for (const value of ['999', '1.5', 'soon']) {
    await assert.rejects(main(['start', '--idle-ms', value]), { message: 'edge: --idle-ms takes a whole number of milliseconds from 1000 to 2147483647 (default 600000), got ' + value + '\nusage: node tools/warm-edge.js start [--idle-ms N] | status | stop' });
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
    // A live process holds the tab: idle 0 however old the last call, and stop removes the state file.
    fs.writeFileSync(file, JSON.stringify(state));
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
