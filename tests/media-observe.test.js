'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { observe } = require('../tools/work.js');
const edge = require('../tools/lib/edge-cdp.js');
const { nullSurface } = require('../tools/lib/null-surface.js');
const { fakeCanvas, fakeAudio } = require('./fake-media.js');

function fixture(t, fields) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-observe-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'probe.cjs');
  fs.writeFileSync(file, `module.exports = { name: 'probe', size: { w: 4, h: 2 },
    draw(g,s,t,c) { g.fillStyle = '#ff0000'; g.rect(c.frame,0,1,1); g.fill(); },
    ${fields} };`);
  const render = require('../core/render.js');
  const { Context, record } = fakeAudio();
  const api = {
    examples: { probe: require(file) }, piece: require('../core/piece.js'), play: require('../core/play.js'),
    render: { ...render, renderSound: (p, s) => render.renderSound(p, s, { OfflineAudioContext: Context }) },
  };
  // A canvas keeps the current path across clearRect and save/restore.
  const document = { createElement: () => fakeCanvas({}, size => {
    const rects = [];
    const g = nullSurface(size);
    g.beginPath = () => { rects.length = 0; };
    g.rect = (...args) => rects.push(args);
    g.fill = () => rects.forEach(rect => g.fillRect(...rect));
    return g;
  }) };
  const create = t.mock.method(document, 'createElement');
  const host = t.mock.method(edge, 'withEdge', (page, options, run) => run({
    async send(command, { expression }) {
      assert.equal(command, 'Runtime.evaluate');
      const value = await Function('window', 'document', 'return ' + expression)({ __artifex: api }, document);
      return { result: { value } };
    },
    // The real host ends a page that never gets ready; without a limit the wait would never end.
  }, { errors: [], signal: AbortSignal.timeout(20000) }));
  return { file, host, record, create };
}

test('one page projects only requested frames, with separate playhead and soundtrack clocks', async t => {
  const { file, host, record, create } = fixture(t, 'time: { duration: 1, hz: 4 }, sound() {}');
  const result = await observe(file, [{ frames: [1, 4], audio: true }, { seed: 0, frames: [2] }],
    ({ rgba, audio, state }) => [rgba[0], audio && audio.getChannelData(0).length, state.seed], { timeoutMs: 3210 });
  assert.equal(host.mock.calls[0].arguments[1].timeoutMs, 3210);
  assert.equal(create.mock.callCount(), 3);
  assert.equal(host.mock.callCount(), 1);
  assert.equal(record.contexts.length, 1);
  assert.deepEqual(result[0], {
    scope: 'canvas', frames: 4, width: 4, height: 2, hz: 4, params: {}, seed: 1,
    audio: { length: 48000, sampleRate: 48000, numberOfChannels: 2 },
    samples: [{ frame: 1, t: 0, seconds: 0, value: [255, 48000, 1] },
      { frame: 4, t: 1, seconds: 0.75, value: [0, 48000, 1] }],
  });
  assert.deepEqual(result[1].samples, [{ frame: 2, t: 1 / 3, seconds: 0.25, value: [0, null, 0] }]);
});

test('play advances skipped ticks and snapshots targets, descriptions and cues', async t => {
  const { file } = fixture(t, `state: () => ({ hit: '', cues: { sounds: [] } }),
    play: {
      hz: 10,
      describe: s => s.hit,
      targets: s => s.hit ? [] : [{ name: 'a', label: 'A', x: 0, y: 0, w: 2, h: 2 }],
      step(s, events, tick) {
        for (const e of events) {
          s.hit = e.target;
          s.cues.sounds.push({ tick, name: 'hit', impact: { modes: [[660, 0.3, 1]], velocity: 0.8 } });
        }
      },
    }`);
  const job = { ticks: [0, 2], inputs: [[{ kind: 'down', x: 1, y: 1 }]] };
  const [result] = await observe(file, [job], ({ targets, description, cues }) => [targets.length, description, cues]);
  assert.equal(result.scope, 'play');
  assert.deepEqual(result.samples[0], { tick: 0, seconds: 0, value: [1, '', []] });
  const last = result.samples[1];
  assert.deepEqual([last.seconds, ...last.value.slice(0, 2), last.value[2][0].tick], [0.2, 0, 'a', 1]);
  await assert.rejects(observe(file, [{ ...job, ticks: [0] }], () => true), /input lists/);
});

test('missing pins, unavailable samples and lossy values refuse the whole batch', async t => {
  const { file, host } = fixture(t, '');
  const jobs = [{ frames: [1] }];
  await assert.rejects(observe({ folder: path.dirname(file) }, jobs, () => 1), /receipt/);
  assert.equal(host.mock.callCount(), 0);
  for (const frames of [[0], [2], [1, 1], [0.5], []]) {
    await assert.rejects(observe(file, [{ frames }], () => true), /increasing frames/);
  }
  await assert.rejects(observe(file, [{ frames: [1], audio: true }], () => 1), /soundtrack/);
  for (const project of [() => NaN, () => ({ bad: undefined }), () => [Infinity], s => s.rgba, () => new Map()]) {
    await assert.rejects(observe(file, jobs, project), /plain JSON/);
  }
});

test('invalid deadlines and nonportable callbacks fail before browser startup', async t => {
  const { file, host } = fixture(t, '');
  const jobs = [{ frames: [1] }];
  for (const source of [null, {}, { folder: 42 }, { folder: '' }]) {
    await assert.rejects(observe(source, jobs, () => 1), /observe:.*folder/);
  }
  for (const options of [null, [], { timeout: 2 }, ...[0, 0.5, 2147483648, Infinity].map(timeoutMs => ({ timeoutMs }))]) {
    await assert.rejects(observe(file, jobs, () => true, options), /timeoutMs/);
  }
  for (const callback of [({ method() {} }).method, Math.abs.bind(null), async () => 1, function* () {}]) {
    await assert.rejects(observe(file, jobs, callback), /function expression/);
  }
  const cycle = {};
  cycle.self = cycle;
  await assert.rejects(observe(file, [{ ...jobs[0], params: cycle }], () => true), /cycles/);
  assert.equal(host.mock.callCount(), 0);
  await assert.rejects(observe(file, jobs, () => { const a = []; a.push(a); return a; }), /cycles/);
});
