'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const audio = require('../tools/backends/audio.js');

// A stand-in node-web-audio-api in a temporary node_modules: an
// OfflineAudioContext with createGain only, no createOscillator and no
// createBuffer, whose render fills channel c with c + 0.25 into a buffer it
// keeps and writes over on its next render.
const STUB = `'use strict';
class AudioNode { connect(node) { return node; } }
class OfflineAudioContext {
  constructor(channels, length, sampleRate) { this.channels = channels; this.length = length; this.sampleRate = sampleRate; this.destination = new AudioNode(); }
  createGain() { const g = new AudioNode(); g.gain = { value: 1 }; return g; }
  startRendering() {
    const data = Array.from({ length: this.channels }, (_, c) => new Float32Array(this.length).fill(c + 0.25));
    OfflineAudioContext.last = data;
    return Promise.resolve({ numberOfChannels: this.channels, length: this.length, sampleRate: this.sampleRate, getChannelData: (c) => data[c] });
  }
}
module.exports = { OfflineAudioContext };
`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-backend-audio-'));
const pkgDir = path.join(dir, 'node_modules', 'node-web-audio-api');
fs.mkdirSync(pkgDir, { recursive: true });
fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'node-web-audio-api', version: '0.0.1-stub', main: 'index.js' }));
fs.writeFileSync(path.join(pkgDir, 'index.js'), STUB);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Each test that renders opens the stand-in itself, so it passes run alone with --test-name-pattern.
const stub = () => audio.open(audio.find([dir]));
const piece = (sound, time = { duration: 1, hz: 4 }) => ({ name: 'probe', size: { w: 4, h: 2 }, seed: 1, outputs: ['raster'], time, draw() {}, sound });

test('audio: with no package installed, the backend refuses with no-node-audio and the install command', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-backend-none-'));
  try {
    assert.equal(audio.find([empty]), null);
    assert.throws(() => audio.open(null), (error) => {
      assert.equal(error.code, 'no-node-audio');
      assert.match(error.message, /^audio: no Node audio package is installed, looked for node-web-audio-api; run npm install node-web-audio-api in .+; nothing was rendered$/);
      return true;
    });
  } finally { fs.rmSync(empty, { recursive: true, force: true }); }
});

test('audio: find names the package that resolves from the directories given, with its version, loading nothing', () => {
  const found = audio.find([dir]);
  assert.equal(found.name, 'node-web-audio-api');
  assert.equal(found.version, '0.0.1-stub');
  assert.equal(found.file, path.join(pkgDir, 'index.js'));
  assert.equal(require.cache[found.file], undefined, 'find only resolves');
});

test('audio: render hands the piece the package\'s own context, counts its factories and copies every channel out', async () => {
  const pkg = stub();
  let own;
  const out = await audio.render(piece((ctx) => {
    own = ctx instanceof pkg.OfflineAudioContext;
    ctx.createGain().connect(ctx.destination);
    ctx.createGain();
  }), { seed: 1 });
  assert.equal(own, true);
  assert.deepEqual(out.nodes, { createGain: 2 });
  assert.equal(out.sampleRate, 48000);
  assert.equal(out.channels, 2);
  assert.equal(out.length, 48000, 'four frames at 4 Hz, one second');
  assert.deepEqual([out.data[0][0], out.data[1][47999]], [0.25, 1.25]);
  pkg.OfflineAudioContext.last[0].fill(9);
  assert.equal(out.data[0][0], 0.25, 'the samples are a copy, not the package\'s buffer');
  assert.ok(out.ms >= 0);
});

test('audio: a factory the package lacks throws unsupported with its name, never a TypeError', async () => {
  stub();
  await assert.rejects(audio.render(piece((ctx) => { ctx.createOscillator(); }), { seed: 1 }), (error) => {
    assert.equal(error.code, 'unsupported');
    assert.equal(error.call, 'createOscillator');
    assert.equal(error.message, 'audio: the installed package cannot render createOscillator');
    return true;
  });
});

test('audio: a missing createBuffer is left for renderSound\'s own fallback, so a loop still folds its tail', async () => {
  stub();
  const out = await audio.render(piece((ctx) => { ctx.createGain(); }, { duration: 1, hz: 4, loop: true }), { seed: 1 });
  assert.equal(out.length, 48000);
  // The six-second tail of channel 0 (0.25) is laid over its first one second.
  assert.equal(out.data[0][0], 0.5);
});

test('audio: a piece with no sound renders nothing', async () => {
  stub();
  assert.equal(await audio.render({ name: 'quiet', size: { w: 4, h: 2 }, seed: 1, outputs: ['raster'], draw() {} }, { seed: 1 }), null);
});
