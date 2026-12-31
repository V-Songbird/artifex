'use strict';

// A sound learned from a recording and played inside a piece. The recordings
// are built here from known strikes at known times, so where a take is heard is
// judged against how its recording was made.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { rng } = require('../core/rand.js');
const { imitation, DSP } = require('../core/sound-shape.js');
const { wav } = require('../tools/lib/native-write.js');
const { SR, learn, imitate, pack, cells, parseArgs } = require('../tools/sound.js');
const { fakeAudio } = require('./fake-media.js');
const { same } = require('./same.js');

const TOOL = path.join(__dirname, '..', 'tools', 'sound.js');
const room = rng(5);

/** `seconds` of quiet room noise with `strikes` [at, level, pitch, fall] in it. */
function recording(seconds, strikes) {
  const x = Float64Array.from({ length: Math.round(seconds * SR) }, (_, i) => 0.0005 * (2 * room('room', 'n', i) - 1));
  strikes.forEach(([at, level, hz, fall], j) => {
    for (let i = 0, k = Math.round(at * SR); k < x.length; i++, k++) {
      const t = i / SR;
      x[k] += level * Math.exp(-t / fall) * (0.5 * (2 * room(`strike ${j}`, 'n', i) - 1) + 0.5 * Math.sin(2 * Math.PI * hz * t));
    }
  });
  return x;
}
// A soft latch, a slam and a rattle; and a walk whose every step has a soft scuff after it.
const DOOR = [[0.3, 0.08, 900, 0.03], [0.8, 0.7, 120, 0.06], [1.3, 0.3, 400, 0.04]];
const door = recording(1.8, DOOR), shape = pack([door]);
const walk = pack([recording(2.6, Array.from({ length: 8 }, (_, i) => [0.1 + 0.3 * i, i % 2 ? 0.2 : 0.6, i % 2 ? 900 : 150, 0.03]))]);

const play = (name, at, spec, seed = 1) => { const { Context } = fakeAudio(); return imitation(new Context(2, SR * 8, SR), rng(seed), name, at, spec); };
const samples = (node) => node.buffer.getChannelData(0);
const top = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** When, in seconds of the film, a take first rises over `share` of its loudest sample at or after `from`. */
function heard(node, share, from = 0) {
  const x = samples(node), line = share * top(x);
  return node.at + x.findIndex((v, i) => node.at + i / SR >= from && Math.abs(v) > line) / SR;
}
/** The mean difference in dB between two sounds over the cells either one fills. */
function apart(a, b) {
  const x = cells(Float64Array.from(a), 2048, 1024), y = cells(Float64Array.from(b), 2048, 1024), most = [...x, ...y].reduce((m, row) => Math.max(m, ...row), -Infinity);
  let sum = 0, n = 0;
  for (let t = 0; t < Math.min(x.length, y.length); t++) x[t].forEach((v, k) => { if (Math.max(v, y[t][k]) > most - 45) { sum += Math.abs(Math.max(v, most - 60) - Math.max(y[t][k], most - 60)); n++; } });
  return sum / n;
}

test('a packed shape sounds like the whole one, in less room than the recording', () => {
  const small = pack([recording(0.6, [[0, 0.7, 300, 0.1]])]), x = recording(0.6, [[0, 0.7, 300, 0.1]]).slice(-small.samples), whole = learn(x);
  assert.deepEqual(small.parts.map((p) => p.kind), ['hit']);
  // The same noise through both: the voice plays one part, so its take is the unpacked imitation, changed as the reply would say.
  const own = (entity, key, i) => rng(1)(`a ${entity}`, key, i);
  const plain = DSP.retake([imitate(whole, own)], [{ from: 0, to: x.length, kind: 'hit', twin: 0 }], own, 0, 1).sig[0], made = samples(play('a', 0, { shape: small }));
  const near = apart(plain.map((v) => v / small.peak), made), far = apart(made, samples(play('b', 0, { shape: small })));
  assert.ok(near < 0.5 && far > 4 * near, `${near} dB from the unpacked shape; another take is ${far} dB from it`);
  const bytes = JSON.stringify(shape).length;
  assert.ok(bytes < door.length, `${bytes} characters for ${door.length * 2} bytes of 16-bit sound`);
  assert.deepEqual(JSON.parse(JSON.stringify(shape)), shape, 'the shape is plain data');
});

test('the sound asked for is heard at its time, whatever comes before it', () => {
  for (const seed of [1, 2, 3]) for (const at of [1, 2.5]) {
    // The latch is a ninth of the slam, so it is looked for before the slam is.
    const latch = heard(play('door', at, { shape }, seed), 0.04), slam = heard(play('door', at, { shape, event: 1 }, seed), 0.3, at - 0.1);
    assert.ok(Math.abs(latch - at) < 0.004, `seed ${seed}: the first sound is heard ${latch - at} s from ${at}`);
    assert.ok(Math.abs(slam - at) < 0.004, `seed ${seed}: event 1 is heard ${slam - at} s from ${at}`);
    const alone = play('door', at, { shape, single: true, event: 2 }, seed);
    assert.ok(Math.abs(heard(alone, 0.3) - at) < 0.004, `seed ${seed}: event 2 alone`);
    assert.ok(alone.at > at - 0.004, 'and nothing comes before it');
  }
  // Half a second into a film there is no room for all that comes before the slam: it is cut, and the slam stays.
  const early = play('door', 0.2, { shape, event: 1 });
  assert.equal(early.at, 0);
  assert.ok(Math.abs(heard(early, 0.3) - 0.2) < 0.004, `the slam is heard at ${heard(early, 0.3)} s`);
});

test('a take repeats with its name and seed, and every other name is another take', () => {
  // One strike throughout, so what differs is the take and not the step it is made from.
  const step = { shape: walk, single: true, event: 0 }, one = samples(play('step 0', 1, step));
  same(samples(play('step 0', 3, step)), one, 'the time it plays at changes nothing in it');
  for (const [name, seed] of [['step 1', 1], ['step 0', 2]]) {
    const other = samples(play(name, 1, step, seed)), far = apart(one, other);
    assert.ok(far > 1.5, `${name} with seed ${seed} is ${far} dB from it`);
  }
});

test('single plays a strike, never the scuff beside it', () => {
  assert.deepEqual(walk.parts.filter((p) => p.kind !== 'opening').map((p) => Boolean(p.main)), Array.from({ length: 8 }, (_, i) => i % 2 === 0));
  // A scuff rings at 900 Hz and a step at 150: a step's lows hold most of it.
  const lows = (x) => { const y = Float64Array.from(x); return DSP.power(DSP.filter([y], 'low', 400)[0]) / DSP.power(y); };
  const scuff = lows(samples(play('scuff', 1, { shape: walk, single: true, event: 1 })));
  for (let i = 0; i < 12; i++) { const own = lows(samples(play('step ' + i, 1, { shape: walk, single: true }))); assert.ok(own > 2 * scuff, `step ${i} holds ${own} of its sound under 400 Hz, a scuff ${scuff}`); }
});

test('pitch, length and level apply to the whole take', () => {
  const x = Float64Array.from({ length: SR }, (_, i) => 0.5 * Math.min(1, i / 48) * Math.exp(-i / SR / 0.5) * Math.sin((2 * Math.PI * 600 * i) / SR)), tone = pack([x]);
  assert.ok(tone.tones.length, 'its tone is kept');
  const hertz = (node) => { const y = samples(node); let ups = 0; for (let i = 4800; i < 14400; i++) ups += y[i] < 0 && y[i + 1] >= 0; return ups * 5; };
  const plain = play('a', 0, { shape: tone }), high = play('a', 0, { shape: tone, pitch: 12 }), long = play('a', 0, { shape: tone, length: 2 });
  assert.ok(Math.abs(hertz(high) / hertz(plain) - 2) < 0.05, `${hertz(plain)} Hz, and ${hertz(high)} an octave up`);
  assert.ok(Math.abs(samples(long).length / samples(plain).length - 2) < 0.01, `${samples(plain).length} samples, and ${samples(long).length} at twice the length`);
  const half = samples(play('a', 0, { shape: tone, level: 0.5 }));
  assert.ok(Math.abs(top(half) / top(samples(plain)) - 0.5) < 1e-6);
  assert.ok(top(samples(plain)) > 0.4 && top(samples(plain)) < 2, `at level 1 it peaks at ${top(samples(plain))}`);
});

test('imitation refuses what it cannot play, naming the sound and the value', () => {
  const quiet = pack([recording(0.5, [])]);
  assert.equal(quiet.parts.length, 1);
  assert.ok(samples(play('air', 0, { shape: quiet })).length > 0.4 * SR, 'a sound with no start in it still plays whole');
  for (const [spec, says] of [
    [undefined, /imitation x: spec must be an object, got undefined/],
    [{}, /imitation x: shape must be the module that artifex sound --shape wrote.*it is not one/],
    [{ shape: { ...shape, bands: shape.bands.slice(1) } }, /its bands hold \d+ levels, not \d+/],
    [{ shape: { ...shape, loud: '\\' + shape.loud.slice(1) } }, /its loud hold a character that is no level/],
    [{ shape: { ...shape, samples: 0 } }, /its numbers are damaged/],
    [{ shape, event: 3 }, /event must be a whole number from 0 to 2.*got 3/],
    [{ shape: quiet, event: 0 }, /event must be left out/],
    [{ shape: quiet, single: true }, /single needs a struck sound/],
    [{ shape, single: 1 }, /single must be true or false, got 1/],
    [{ shape, pitch: 25 }, /pitch must be semitones from -24 to 24, got 25/],
    [{ shape, pitch: '2' }, /pitch must be semitones from -24 to 24, got "2"/],
    [{ shape, length: 0 }, /length must be a ratio from 0.25 to 4, got 0/],
    [{ shape, level: -1 }, /level must be a linear level, 0 or more, got -1/],
  ]) assert.throws(() => play('x', 0, spec), says);
  assert.throws(() => play('x', -1, { shape }), /at must be a time in seconds, 0 or later, got -1/);
});

test('artifex sound --shape writes a module a piece can play, and refuses what would change nothing in it', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sound-shape-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'door.wav'), wav(SR, [door], { bits: 24 }));
  fs.writeFileSync(path.join(dir, 'door.sound.js'), 'an earlier one');
  const run = spawnSync(process.execPath, [TOOL, 'door.wav', '--shape', '--json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, INIT_CWD: dir } });
  assert.equal(run.status, 0, run.stderr);
  const said = JSON.parse(run.stdout), written = path.join(dir, 'door.sound.js');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['door.sound.js', 'door.wav'], 'nothing else is left there');
  assert.equal(said.outputs[0].path, written);
  assert.equal(said.outputs[0].bytes, fs.statSync(written).size);
  assert.deepEqual(said.strikes, [1, 2]);
  said.events.forEach((at, i) => assert.ok(Math.abs(at - DOOR[i][0]) < 0.01, `event ${i} starts at ${at} s, not ${DOOR[i][0]}`));
  const node = play('door', 1, { shape: require(written), event: 1 });
  assert.ok(Math.abs(heard(node, 0.3, 0.9) - 1) < 0.004);
  for (const option of ['--takes', '--seed', '--pitch', '--length', '--echo', '--reverb']) assert.throws(() => parseArgs(['door.wav', '--shape', option, '1']), new RegExp(`--shape saves what every take is made from, so ${option} changes nothing`));
  assert.throws(() => parseArgs(['door.wav', '--shape', '--way', 'both']), /so --way changes nothing/);
});
