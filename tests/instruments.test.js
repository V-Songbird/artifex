// Acoustic voices by name (core/instruments.js): each recipe is a spec the
// sound module accepts, built from the thing's own partials and start.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { recipe, play, INSTRUMENTS } = require('../core/instruments.js');
const { rng } = require('../core/rand.js');
const { fakeAudio } = require('./fake-media.js');

const RATE = 48000;

test('every instrument plays through the sound module, at any velocity, and gives a stereo output', () => {
  assert.deepEqual([...INSTRUMENTS], [
    'celesta', 'vibraphone', 'marimba', 'strings', 'flute', 'brush', 'cajon', 'cymbal',
    'pluck', 'choir', 'bowed', 'reed',
    'piano', 'epiano', 'brass', 'bass', 'synthBass', 'pad', 'lead', 'kick', 'snare', 'hat',
  ]);
  for (const kind of INSTRUMENTS) {
    for (const velocity of [0.2, 0.8, 1]) {
      const { Context } = fakeAudio(), ctx = new Context(2, RATE * 8, RATE);
      const out = play(ctx, rng(1), `${kind} note`, 0.5, kind, { pitch: 330, length: 1.5, velocity, pan: 0.2 });
      assert.ok(out && typeof out.connect === 'function', `${kind} at velocity ${velocity} returns a node`);
      if (kind === 'pluck') assert.equal(out.kind, 'bufferSource', 'a pluck stays centred whatever its pan, as in 0.1.0');
      else assert.equal(out.kind, 'stereoPanner', `${kind} with non-zero pan returns a stereo panner`);
    }
  }
  // A pluck's graph is the same with and without pan, so a 0.1.0 recipe replays; panned: true opts into StereoPannerNode.
  const pluckGraph = (opt) => {
    const { Context, record } = fakeAudio(), ctx = new Context(2, RATE * 4, RATE);
    play(ctx, rng(1), 'pluck pan', 0.25, 'pluck', opt);
    const digest = (b) => require('node:crypto').createHash('sha256').update(Buffer.from(b.getChannelData(0).buffer)).digest('hex');
    return JSON.stringify(record.nodes.map((n) => [n.kind, n.at, n.to.length, n.pan && n.pan.value, n.buffer && digest(n.buffer)]));
  };
  assert.equal(pluckGraph({ pitch: 220, pan: 0.7 }), pluckGraph({ pitch: 220 }));
  {
    const { Context } = fakeAudio(), ctx = new Context(2, RATE * 4, RATE);
    const opted = play(ctx, rng(1), 'pluck opted', 0.25, 'pluck', { pitch: 220, pan: -0.5, panned: true });
    assert.equal(opted.kind, 'stereoPanner', 'panned: true wraps pluck in a StereoPannerNode');
    assert.equal(opted.pan.value, -0.5);
  }
  // Unpanned physical and subtractive models return their buffer source directly, and drums work without pitch.
  for (const kind of ['pluck', 'choir', 'bowed', 'reed', 'piano', 'epiano', 'brass', 'bass', 'synthBass', 'pad', 'lead']) {
    const { Context } = fakeAudio(), ctx = new Context(2, RATE * 4, RATE);
    const out = play(ctx, rng(1), `${kind} center`, 0.25, kind, { pitch: 220, length: 0.8 });
    assert.equal(out.kind, 'bufferSource', `${kind} at pan 0 returns its bufferSource`);
  }
  for (const kind of ['kick', 'snare', 'hat']) {
    const { Context } = fakeAudio(), ctx = new Context(2, RATE * 2, RATE);
    const out = play(ctx, rng(1), `${kind} drum`, 0.1, kind, { velocity: 0.85 });
    assert.equal(out.kind, 'bufferSource', `${kind} plays with its default physical pitch`);
    assert.ok(out.buffer.length > 0 && out.buffer.getChannelData(0).some((v) => Math.abs(v) > 0.1));
  }
});

test('each recipe carries the partials of what it models, and changes with length and velocity alone as asked', () => {
  const ratios = (kind) => recipe(kind, { pitch: 440 }).partials.map((p) => p[0]);
  assert.deepEqual(ratios('vibraphone'), [1, 4, 10], 'a bar tuned to 1, 4 and 10');
  assert.deepEqual(ratios('marimba'), [1, 4, 9.2]);
  assert.deepEqual(ratios('strings'), [1, 2, 3, 4, 5, 6, 7, 8], 'a string holds whole multiples');
  for (const [n, level] of recipe('strings', { pitch: 220 }).partials) assert.ok(Math.abs(level - 1 / n) < 1e-12, 'each as strong as one over its number');
  assert.ok(recipe('marimba', { pitch: 440 }).decay < recipe('vibraphone', { pitch: 440 }).decay / 3, 'wood dies far sooner than metal');
  // The vibraphone's two partials beat about five times a second at any pitch.
  for (const pitch of [220, 440, 880]) {
    const cents = recipe('vibraphone', { pitch }).detune;
    assert.ok(Math.abs(pitch * (2 ** (cents / 1200) - 1) - 5.2) < 1e-9, `beats at ${pitch} Hz`);
  }
  assert.ok(recipe('strings', { pitch: 220 }).attack > 0.1 && recipe('celesta', { pitch: 880 }).attack < 0.01, 'a bow starts slowly, a hammer at once');
  assert.equal(recipe('strings', { pitch: 220, length: 3 }).hold, 2.5);
  assert.ok(recipe('flute', { pitch: 440 }).tail.level > 0, 'a flute is heard with its breath');
  assert.equal(recipe('cymbal', { length: 2 }).tail.rise, 1.4, 'a cymbal swells before it washes out');
  assert.deepEqual(recipe('pluck', { pitch: 196, length: 2, velocity: 0.5 }), { pitch: 196, decay: 3.2, level: 0.5 });
  assert.equal(recipe('choir', { pitch: 220, vowel: 'o', to: 'u' }).formants, 'o');
  assert.equal(recipe('choir', { pitch: 220, vowel: 'o', to: 'u' }).to, 'u');
  assert.ok(recipe('bowed', { pitch: 220, velocity: 0.9 }).pressure > recipe('bowed', { pitch: 220, velocity: 0.2 }).pressure, 'harder bowing presses harder');
  assert.equal(recipe('reed', { pitch: 330, stiffness: 0.7 }).stiffness, 0.7);
  const soft = recipe('celesta', { pitch: 880, velocity: 0.3, level: 0.5, pan: -0.4, vary: 0 });
  assert.deepEqual([soft.velocity, soft.level, soft.pan, soft.vary], [0.3, 0.5, -0.4, 0]);
  assert.deepEqual(recipe('cajon'), recipe('cajon'), 'the same call gives the same recipe');
});

test('bowed and reed notes keep their written period and the reed speaks early, at any velocity and seed', () => {
  const wrong = [];
  for (const kind of ['bowed', 'reed']) for (const pitch of [196, 220, 392, 587]) for (const velocity of [0.2, 0.45, 0.8, 1]) for (const seed of [1, 2, 3]) {
    const { Context } = fakeAudio();
    const x = play(new Context(2, RATE * 3, RATE), rng(seed), 'note', 0, kind, { pitch, length: 1.2, velocity }).buffer.getChannelData(0);
    const at = (s) => Math.round(s * RATE), lag = Math.round(RATE / pitch / 2);
    const sum = (from, to, f) => { let s = 0; for (let i = at(from); i < at(to); i++) s += f(i); return s; };
    const power = (from, to) => sum(from, to, (i) => x[i] * x[i]) / (at(to) - at(from));
    const note = `${kind} ${pitch} Hz, velocity ${velocity}, seed ${seed}`;
    // Near 1 the wave repeats twice a period, an octave high. The hard 392 Hz bow fell into it partway through.
    for (const from of [0.25, 0.9]) {
      const half = sum(from, from + 0.1, (i) => x[i] * x[i + lag]) / Math.sqrt(sum(from, from + 0.1, (i) => x[i] ** 2) * sum(from, from + 0.1, (i) => x[i + lag] ** 2));
      if (half > 0.3) wrong.push(`${note}: half-period ${half.toFixed(2)} at ${from} s`);
    }
    if (kind === 'reed') {
      if (power(0.05, 0.06) < power(0.7, 0.9) / 2) wrong.push(`${note}: over 3 dB down when its attack ends`);
      const tone = (n) => Math.hypot(sum(0.1, 0.2, (i) => x[i] * Math.cos((2 * Math.PI * n * pitch * i) / RATE)), sum(0.1, 0.2, (i) => x[i] * Math.sin((2 * Math.PI * n * pitch * i) / RATE)));
      if (tone(3) > tone(1) / 2) wrong.push(`${note}: harmonic 3 is ${(tone(3) / tone(1)).toFixed(2)} of harmonic 1`);
    }
  }
  assert.equal(wrong.length, 0, `${wrong.length} readings are wrong:\n${wrong.slice(0, 8).join('\n')}`);
});

test('recipe refuses a name it does not hold and a note it cannot play', () => {
  assert.throws(() => recipe('tuba', { pitch: 100 }), /recipe: kind must be one of celesta, vibraphone, marimba, strings, flute, brush, cajon, cymbal, pluck, choir, bowed, reed, piano, epiano, brass, bass, synthBass, pad, lead, kick, snare, hat, got "tuba"/);
  for (const kind of ['flute', 'choir', 'bowed', 'reed', 'piano', 'epiano', 'brass', 'bass', 'synthBass', 'pad', 'lead']) {
    assert.throws(() => recipe(kind), new RegExp(`recipe: ${kind} needs a pitch in hertz over 0, got undefined`));
  }
  assert.throws(() => recipe('kick', { pitch: -10 }), /recipe: kick needs a pitch in hertz over 0, got -10/);
  assert.throws(() => recipe('cajon', { length: 0 }), /recipe: length must be seconds over 0, got 0/);
  assert.throws(() => recipe('cajon', { velocity: 2 }), /recipe: velocity must be from 0 to 1, got 2/);
  const { Context } = fakeAudio(), ctx = new Context(2, RATE * 2, RATE);
  assert.throws(() => play(ctx, rng(1), 'bad pan', 0, 'bowed', { pitch: 220, pan: 2 }), /play: pan must be from -1 to 1, got 2/);
  assert.throws(() => play(ctx, rng(1), 'nan pan', 0, 'bowed', { pitch: 220, pan: NaN }), /play: pan must be from -1 to 1, got NaN/);
});
