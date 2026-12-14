'use strict';

const test = require('node:test');
const { describe } = test;
const assert = require('node:assert');

const { sumInto, voice, room, hertz, ambience, ducking } = require('../core/sound.js');
const { rng } = require('../core/rand.js');
const { fakeAudio } = require('./fake-media.js');
const { RATE, arrivals, graph, built, hear, tone, dB, plucked, fundamental, rmsAt } = require('./sound-helpers.js');

const layered = { pitch: 220, partials: [[1, 1], [2.76, 0.5], [5.4, 0.25]], detune: 7, attack: 0.01, hold: 0.2, decay: 1.2,
  strike: { level: 0.4, length: 0.02, colour: 4000 }, tail: { level: 0.1, length: 1 }, level: 0.5, pan: -0.3 };

describe('sound: core primitives', { concurrency: true }, () => {
test('sumInto reaches one input with every voice once, through unity gains that each take at most two', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 7, 8, 9, 46, 143]) {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, 48000, 48000);
    const voices = Array.from({ length: n }, () => ctx.createOscillator());
    const into = ctx.destination;
    sumInto(ctx, voices, into);

    const tree = record.nodes.slice(n);
    assert.equal(tree.length, Math.max(0, n - 2), `${n} voices: one gain for each voice past the second`);
    assert.ok(tree.every((g) => g.kind === 'gain' && g.gain.value === 1 && g.gain.events.length === 0),
      `${n} voices: the tree scales what it adds`);

    const arrive = new Map();
    for (const node of record.nodes) for (const t of node.to) arrive.set(t, (arrive.get(t) || 0) + 1);
    for (const [t, k] of arrive) assert.ok(k <= 2, `${n} voices: a ${t.kind} takes ${k} inputs`);
    assert.equal(arrive.get(into) || 0, Math.min(n, 2), `${n} voices: the sum takes two inputs, or every voice when fewer`);

    // One path from each voice, as short as a balanced tree makes it.
    const deepest = Math.max(1, Math.ceil(Math.log2(n)));
    voices.forEach((v, i) => {
      let at = v, steps = 0;
      while (at !== into) {
        assert.equal(at.to.length, 1, `${n} voices: voice ${i} does not reach the sum along one path`);
        at = at.to[0];
        steps++;
      }
      assert.ok(steps <= deepest, `${n} voices: voice ${i} is ${steps} steps from the sum, past ${deepest}`);
    });
  }
});

test('hertz turns a MIDI note into its frequency, A4 at 440 unless told otherwise', () => {
  assert.strictEqual(hertz(69), 440);
  assert.strictEqual(hertz(81), 880, 'an octave up doubles');
  assert.strictEqual(hertz(57), 220, 'an octave down halves');
  assert.ok(Math.abs(hertz(60) - 261.6256) < 1e-3, 'middle C');
  assert.strictEqual(hertz(69.5), 440 * 2 ** (1 / 24), 'a fractional note is cents');
  assert.strictEqual(hertz(69, 442), 442, 'another A4');
  assert.throws(() => hertz(NaN), /hertz: note must be a finite MIDI note number, got NaN/);
  assert.throws(() => hertz('60'), /hertz: note must be a finite MIDI note number, got 60/);
  assert.throws(() => hertz(69, 0), /hertz: a4 must be a frequency in hertz above 0, got 0/);
});

test('voice builds a transient, a body of detuned partials and a tail, every input taking at most two', () => {
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  const out = voice(ctx, rng(1), 'a', 0.5, layered);
  assert.equal(out.kind, 'stereoPanner');
  assert.equal(out.pan.value, -0.3);
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);

  const oscs = record.nodes.filter((n) => n.kind === 'oscillator');
  assert.deepEqual(oscs.map((o) => [o.frequency.value, o.detune.value]),
    [[220, -3.5], [220, 3.5], [220 * 2.76, -3.5], [220 * 2.76, 3.5], [220 * 5.4, -3.5], [220 * 5.4, 3.5]]);
  const noises = record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.equal(noises.length, 2, 'a strike and a tail');
  for (const s of [...oscs, ...noises]) assert.equal(s.at, 0.5, `a ${s.kind} starts at ${s.at}, not with the voice`);

  // Every node reaches the panner along one path.
  for (const n of record.nodes) {
    if (n === out) continue;
    let at = n;
    while (at !== out) { assert.equal(at.to.length, 1, `a ${at.kind} leads nowhere or twice`); at = at.to[0]; }
  }
});

test('voice partials fall to -60 dB, higher ones sooner, then fade out over 80 ms and stop', () => {
  for (const damp of [0, 0.5, 1]) {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 4, RATE);
    voice(ctx, rng(1), 'a', 0.5, { ...layered, detune: 0, damp });
    const envs = record.nodes.filter((n) => n.kind === 'gain' && n.gain.events.length);
    const ends = envs.map((g) => {
      const ev = g.gain.events;
      const [kind, value, time] = ev[ev.length - 1];
      assert.equal(kind, 'linearRampToValueAtTime');
      assert.equal(value, 0, 'a partial ends at silence');
      const [k2, quiet, when] = ev[ev.length - 2];
      assert.equal(k2, 'exponentialRampToValueAtTime');
      assert.ok(quiet <= ev[1][1] * 1e-3 + 1e-9, 'the decay reaches -60 dB before the fade');
      assert.ok(Math.abs(time - when - 0.08) < 1e-9, 'the fade lasts 80 ms');
      return time;
    });
    const stops = record.nodes.filter((n) => n.kind === 'oscillator').map((o) => o.end);
    assert.deepEqual(stops, ends, 'each oscillator stops when its partial has faded');
    if (damp === 0) assert.ok(ends.every((e) => Math.abs(e - ends[0]) < 1e-9), 'damp 0 ends every partial together');
    else assert.ok(ends[0] > ends[1] && ends[1] > ends[2], `damp ${damp}: higher partials must end sooner`);
  }
});

test('scoreCurves reads the envelopes voice schedules, frame by frame, with no audio rendered', () => {
  const { scoreCurves } = require('../core/sound.js');
  const { bars } = require('../core/time.js');
  const hz = 24, frames = 96, grid = bars({ bpm: 120 });
  const spec = { pitch: 220, partials: [[1, 1], [2, 0.5], [3.1, 0.2]], attack: 0.004, hold: 0.03, decay: 0.6, damp: 1, level: 0.4, vary: 0.5, distance: 0.2 };
  const notes = [0.5, 1.25, 2].map((at, i) => ({ part: 'a', name: `n${i}`, at, spec: { ...spec, velocity: 0.6 + i * 0.2 } }));
  const curves = scoreCurves(rng(9), notes, { hz, frames, grid });

  // The envelope Web Audio plays from one partial's scheduled events.
  const gainAt = ([, [, peak, up], [, , top], [, quiet, gone], [, , end]], at, t) => (t <= at ? 0
    : t < up ? peak * (t - at) / (up - at) : t <= top ? peak
      : t < gone ? peak * (quiet / peak) ** ((t - top) / (gone - top))
        : t < end ? quiet * (end - t) / (end - gone) : 0);
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  const R = rng(9);
  const scheduled = notes.flatMap((n) => {
    const before = record.nodes.length;
    voice(ctx, R, n.name, n.at, n.spec);
    return record.nodes.slice(before).filter((g) => g.kind === 'gain' && g.gain.events.length === 5).map((g) => ({ at: n.at, ev: g.gain.events }));
  });
  assert.equal(scheduled.length, 9, 'three partials for each of three notes');
  for (let f = 0; f < frames; f++) {
    // A frame's loudest moment, found the slow way across the frame.
    let most = 0;
    for (let k = 0; k <= 400; k++) {
      const t = (f + k / 400) / hz;
      most = Math.max(most, Math.sqrt(scheduled.reduce((sum, p) => sum + gainAt(p.ev, p.at, t) ** 2, 0)));
    }
    assert.ok(Math.abs(curves.energy.a[f] - most) <= 0.02 * Math.max(most, 0.01), `frame ${f}: curve ${curves.energy.a[f]}, scheduled ${most}`);
  }

  assert.deepEqual(curves.onsets.map((o) => o.frame), [12, 30, 48]);
  for (const o of curves.onsets) assert.ok(curves.energy.a[o.frame] > curves.energy.a[o.frame - 1], `the curve rises on frame ${o.frame}`);
  assert.equal(curves.beats.length, 8);
  assert.deepEqual(curves.beats[5], { bar: 1, beat: 1, seconds: 2.5, frame: 60 });
  assert.deepEqual(scoreCurves(rng(9), notes, { hz, frames }).beats, [], 'no grid, no beats');
  assert.throws(() => scoreCurves(rng(9), [{ part: 'a', name: 'x', at: -1, spec }], { hz, frames }), /scoreCurves note 0: at must be/);
  assert.throws(() => scoreCurves(rng(9), [{ name: 'x', at: 0, spec }], { hz, frames }), /scoreCurves note 0: part must be a name/);
  assert.throws(() => scoreCurves(rng(9), notes, { hz: 0, frames }), /scoreCurves: hz must be/);
});

test('voice noise comes from the seed and the name, and fades to nothing', () => {
  const noise = (seed, name) => {
    const { Context, record } = fakeAudio();
    voice(new Context(2, RATE * 4, RATE), rng(seed), name, 0, layered);
    return record.nodes.filter((n) => n.kind === 'bufferSource').map((s) => s.buffer.getChannelData(0));
  };
  const [strike, tail] = noise(1, 'a');
  assert.deepEqual(noise(1, 'a'), [strike, tail], 'one seed and name make one noise');
  assert.notDeepEqual(noise(2, 'a')[0], strike, 'another seed makes another noise');
  assert.notDeepEqual(noise(1, 'b')[0], strike, 'another voice makes another noise');
  assert.equal(strike.length, Math.ceil((0.02 + 0.08) * RATE));
  assert.equal(tail.length, Math.ceil((1 + 0.08) * RATE));
  for (const data of [strike, tail]) {
    const peak = Math.max(...data.map(Math.abs));
    assert.ok(peak > 0.01, 'the layer sounds');
    assert.ok(Math.abs(data[data.length - 1]) < peak * 1e-4, 'the layer fades to nothing, not a cut');
    assert.equal(data[0], 0, 'the layer rises from silence');
  }
});

test('voice leaves out a transient or a tail at level 0, and refuses bad values by name', () => {
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  voice(ctx, rng(1), 'plain', 0, { pitch: 440 });
  assert.equal(record.nodes.filter((n) => n.kind === 'bufferSource').length, 0);
  assert.equal(record.nodes.filter((n) => n.kind === 'oscillator').length, 1);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 0 }), /voice x: pitch must be/);
  assert.throws(() => voice(ctx, rng(1), 'x', -1, { pitch: 440 }), /voice x: at must be/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, partials: [] }), /voice x: partials/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, pan: 2 }), /voice x: pan/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, tail: { level: 1, colour: 30000 } }), /voice x: tail.colour/);
});

test('a strike alone over a silent body needs no pitch, and a sounding body still does', () => {
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  voice(ctx, rng(1), 'tap', 0, { partials: [[1, 0]], strike: { level: 1, colour: 2000 }, vibrato: { depth: 20 } });
  assert.equal(record.nodes.filter((n) => n.kind === 'bufferSource').length, 1);
  assert.equal(record.nodes.filter((n) => n.kind === 'oscillator').length, 0);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { partials: [[1, 0], [2, 0.5]], strike: { level: 1 } }),
    /^RangeError: voice x: pitch must be a frequency in hertz above 0, got undefined$/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { strike: { level: 1 } }), /voice x: pitch must be/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { partials: [[1, 0]], pitch: -1 }),
    /^RangeError: voice x: pitch must be a frequency in hertz above 0, got -1$/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { partials: [[1, 0]], tail: { level: 1 } }), /voice x: tail.colour must be .*, got undefined/);
});

test('voice refuses a partial that is not a [ratio, level] pair, naming the partial and the value', () => {
  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, partials: [[1, 1], 0.5] }),
    /^RangeError: voice x: partial 1 must be a \[ratio, level\] pair, got 0\.5$/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, partials: [[1, 1], [2, 'loud']] }), /^RangeError: voice x: partial 1 level must be .*, got loud$/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { partials: [[0, 0]] }), /^RangeError: voice x: partial 0 ratio must be above 0, got 0$/);
});

test('a partial at level 0 builds no oscillator, envelope or automation, even with a pitch', () => {
  const graph = (spec) => {
    const { Context, record } = fakeAudio();
    voice(new Context(2, RATE * 4, RATE), rng(1), 'v', 0, spec);
    return record.nodes.map((n) => n.kind);
  };
  const strike = { level: 1, colour: 2000 };
  assert.deepEqual(graph({ pitch: 440, partials: [[1, 0.5], [2, 0], [3, 0.2]], detune: 5, vibrato: { depth: 10 } }),
    graph({ pitch: 440, partials: [[1, 0.5], [3, 0.2]], detune: 5, vibrato: { depth: 10 } }));
  assert.deepEqual(graph({ pitch: 440, partials: [[1, 0]], strike, vibrato: { depth: 10 } }), graph({ partials: [[1, 0]], strike }));
});

test('a voice at level 0 or velocity 0 builds no oscillator, envelope or vibrato', () => {
  const graph = (spec) => {
    const { Context, record } = fakeAudio();
    voice(new Context(2, RATE * 4, RATE), rng(1), 'v', 0, spec);
    return record.nodes.map((n) => n.kind);
  };
  const sounding = { pitch: 440, partials: [[1, 0.5], [3, 0.2]], detune: 5, vibrato: { depth: 10 }, strike: { level: 1, colour: 2000 } };
  const silent = graph({ partials: [[1, 0]] });
  assert.deepEqual(graph({ ...sounding, level: 0 }), silent);
  assert.deepEqual(graph({ ...sounding, velocity: 0 }), silent);
});

test('a silent voice needs no pitch, and a sounding one still refuses without it', () => {
  const graph = (spec) => {
    const { Context, record } = fakeAudio();
    voice(new Context(2, RATE * 4, RATE), rng(1), 'v', 0, spec);
    return record.nodes.map((n) => n.kind);
  };
  const silent = graph({ partials: [[1, 0]] });
  assert.deepEqual(graph({ level: 0, partials: [[1, 0.5]] }), silent);
  assert.deepEqual(graph({ velocity: 0, partials: [[1, 0.5]], vibrato: { depth: 10 }, tail: { level: 1 } }), silent);
  assert.throws(() => graph({ level: 0.5, partials: [[1, 0.5]] }),
    /^RangeError: voice v: pitch must be a frequency in hertz above 0, got undefined$/);
  assert.throws(() => graph({ level: 0, pitch: -1 }), /^RangeError: voice v: pitch must be a frequency in hertz above 0, got -1$/);
  assert.throws(() => graph({ velocity: 0, pitch: -1, partials: [[1, 0.5]] }), /^RangeError: voice v: pitch must be a frequency in hertz above 0, got -1$/);
});

test('room is a seeded convolver that falls to -60 dB and darkens as it falls', () => {
  const impulse = (seed, opts) => {
    const { Context } = fakeAudio();
    const conv = room(new Context(2, RATE * 4, RATE), rng(seed), 'hall', opts);
    assert.equal(conv.kind, 'convolver');
    return conv.buffer;
  };
  const b = impulse(1, { size: 1.5, predelay: 0.02 });
  assert.equal(b.numberOfChannels, 2);
  assert.equal(b.length, Math.round(0.02 * RATE) + Math.ceil(1.5 * RATE));
  const [left, right] = [b.getChannelData(0), b.getChannelData(1)];
  assert.ok(left.subarray(0, Math.round(0.02 * RATE)).every((v) => v === 0), 'nothing before the predelay');
  // Past the early reflections the two sides are independent noise, so they barely correlate.
  let lr = 0, ll = 0, rr = 0;
  for (let i = Math.round(0.09 * RATE); i < left.length; i++) { lr += left[i] * right[i]; ll += left[i] ** 2; rr += right[i] ** 2; }
  assert.ok(Math.abs(lr / Math.sqrt(ll * rr)) < 0.2, 'the two sides are independent');
  assert.deepEqual(impulse(1, { size: 1.5, predelay: 0.02 }).getChannelData(0), left, 'one seed makes one room');
  assert.notDeepEqual(impulse(2, { size: 1.5, predelay: 0.02 }).getChannelData(0), left, 'another seed makes another room');

  const tenth = Math.floor(left.length / 10);
  const power = (a, from) => a.subarray(from, from + tenth).reduce((s, v) => s + v * v, 0) / tenth;
  const crossings = (a, from) => { let k = 0; for (let i = from + 1; i < from + tenth; i++) if ((a[i] < 0) !== (a[i - 1] < 0)) k++; return k; };
  const first = Math.round(0.02 * RATE) + Math.round(0.07 * RATE);
  const last = left.length - tenth;
  assert.ok(10 * Math.log10(power(left, last) / power(left, first)) < -40, 'the room falls away');
  assert.ok(crossings(left, last) < crossings(left, first) / 2, 'the room darkens as it falls');

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  assert.throws(() => room(ctx, rng(1), 'r', { size: 0 }), /room r: size/);
  assert.throws(() => room(ctx, rng(1), 'r', { bright: 500, dark: 900 }), /room r: dark/);
  assert.throws(() => room(ctx, rng(1), 'r', { early: 1.5 }), /room r: early/);
});

test('voice velocity softens and darkens a sound, and vary makes each voice its own', () => {
  const build = (name, extra) => {
    const { Context, record } = fakeAudio();
    voice(new Context(2, RATE * 4, RATE), rng(1), name, 0, { ...layered, detune: 0, ...extra });
    const peaks = record.nodes.filter((n) => n.kind === 'gain' && n.gain.events.length).map((g) => g.gain.events[1][1]);
    const [strike] = record.nodes.filter((n) => n.kind === 'bufferSource');
    const band = strike.to[0];
    const oscs = record.nodes.filter((n) => n.kind === 'oscillator');
    return { peaks, strike: Math.max(...strike.buffer.getChannelData(0).map(Math.abs)), colour: band.frequency.value,
      detune: oscs.map((o) => o.detune.value), ends: oscs.map((o) => o.end) };
  };
  const hard = build('a', {});
  const soft = build('a', { velocity: 0.5 });
  soft.peaks.forEach((p, i) => assert.ok(p < hard.peaks[i] * 0.5 + 1e-12, `partial ${i} is not softer`));
  assert.ok(soft.peaks[2] / soft.peaks[0] < hard.peaks[2] / hard.peaks[0], 'a softer start is darker');
  assert.ok(Math.abs(soft.strike / hard.strike - 0.25) < 1e-6, 'the transient falls with velocity squared');
  assert.equal(soft.colour, 4000 * 0.75);

  assert.deepEqual(build('a', { vary: 0.8 }), build('a', { vary: 0.8 }), 'one name varies one way');
  const [x, y] = [build('a', { vary: 0.8 }), build('b', { vary: 0.8 })];
  assert.notDeepEqual(x.detune, y.detune, 'two names vary apart');
  for (const v of [x, y]) {
    assert.ok(v.detune.every((c) => Math.abs(c) <= 0.8 * 12 + 1e-9), 'pitch varies by at most vary x 12 cents');
    v.peaks.forEach((p, i) => { const r = p / hard.peaks[i]; assert.ok(r > 10 ** (-0.25 * 0.8) - 1e-9 && r < 10 ** (0.25 * 0.8) + 1e-9, `partial ${i} varies too far`); });
  }
  const { Context } = fakeAudio();
  assert.throws(() => voice(new Context(2, RATE, RATE), rng(1), 'x', 0, { pitch: 440, velocity: 1.5 }), /voice x: velocity/);
  assert.throws(() => voice(new Context(2, RATE, RATE), rng(1), 'x', 0, { pitch: 440, vary: -0.1 }), /voice x: vary/);
});

test('voice without bend, vibrato, sweep or distance builds the graph it did', () => {
  const plain = graph(built(layered).record);
  assert.deepEqual(graph(built({ ...layered, distance: 0 }).record), plain, 'distance 0 adds nothing');
  assert.equal(plain.filter(([kind]) => kind === 'biquadFilter').length, 2, 'only the strike and tail bands');
  assert.equal(plain.filter(([kind]) => kind === 'oscillator').length, 6, 'only the partials');
  const oscs = built(layered).record.nodes.filter((n) => n.kind === 'oscillator');
  assert.ok(oscs.every((o) => o.detune.events.length === 0), 'a still pitch schedules nothing');
});

test('voice without pan points, tail.rise, fm or highpass renders the bytes it did', () => {
  const hash = require('node:crypto').createHash('sha256');
  const spec = { ...layered, sweep: [[0, 300], [0.4, 5000]], distance: 0.3, vary: 0.5 };
  const { record } = built(spec);
  hash.update(JSON.stringify(graph(record)));
  for (const n of record.nodes) if (n.buffer) hash.update(n.buffer.getChannelData(0));
  // Computed before pan points, tail.rise, fm and highpass existed: a default voice must not change by a bit.
  // Recomputed once when the low-pass Q became -3.01 dB (Butterworth); only that Q changed.
  assert.equal(hash.digest('hex'), '9dd8857801df580aef6102a7c1a3d3c990d00ea30833119478abb4084037d465');
  assert.deepEqual(graph(built({ ...spec, fm: undefined, highpass: undefined }).record), graph(record), 'fm and highpass left out add nothing');
  assert.deepEqual(graph(built({ ...spec, fm: { index: 0, ratio: 3 } }).record), graph(record), 'fm at index 0 adds nothing');
});

test('voice pan points move it across the field, and tail.rise swells the tail before it falls', () => {
  const { record, out } = built({ ...layered, pan: [[0, -0.8], [1.5, 0.6], [3, 0.2]] });
  assert.equal(out.pan.value, -0.8, 'the voice starts at its first point');
  assert.deepEqual(out.pan.events, [['setValueAtTime', -0.8, 0.5], ['linearRampToValueAtTime', -0.8, 0.5],
    ['linearRampToValueAtTime', 0.6, 2], ['linearRampToValueAtTime', 0.2, 3.5]], 'the pan glides from point to point after the voice starts');
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  assert.deepEqual(built({ ...layered, pan: 0.4 }).out.pan.events, [], 'a single pan schedules nothing');

  const tailOf = (tail) => built({ ...layered, tail }).record.nodes.filter((n) => n.kind === 'bufferSource')[1].buffer.getChannelData(0);
  const swell = tailOf({ level: 0.1, length: 1, rise: 2 });
  assert.equal(swell.length, Math.ceil((2 + 1 + 0.08) * RATE), 'the fall follows the rise');
  const rms = (from, to) => Math.sqrt(swell.slice(from * RATE, to * RATE).reduce((s, v) => s + v * v, 0) / ((to - from) * RATE));
  assert.ok(rms(0, 0.5) < rms(1.5, 2) / 2, 'the tail swells over its rise');
  assert.ok(rms(2.8, 3) < rms(1.8, 2) / 30, 'the tail falls to -60 dB over its length after the rise');
  assert.equal(swell[0], 0, 'the swell rises from silence');
  assert.ok(Math.abs(swell[swell.length - 1]) < 1e-6, 'the swell fades to nothing');

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const [spec, message] of [
    [{ pan: [] }, /voice x: pan must be a list/],
    [{ pan: [[0, 1.5]] }, /voice x: pan value/],
    [{ pan: [[1, 0], [0.5, 0]] }, /voice x: pan time/],
    [{ tail: { level: 1, rise: 0 } }, /voice x: tail.rise/],
  ]) assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, ...spec }), message);
});

test('voice bend glides the body through its points and vibrato swings it from its delay', () => {
  const { record, out } = built({ ...layered, bend: [[0.02, -200], [0.3, 0], [1, -30]],
    vibrato: { depth: 20, rate: 6, delay: 0.4, rise: 0.5 } });
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const [lfo, ...oscs] = record.nodes.filter((n) => n.kind === 'oscillator');
  assert.equal(oscs.length, 6);
  for (const o of oscs) {
    const base = o.detune.value + 200;
    assert.deepEqual(o.detune.events, [['setValueAtTime', base - 200, 0.5], ['linearRampToValueAtTime', base - 200, 0.52],
      ['linearRampToValueAtTime', base, 0.8], ['linearRampToValueAtTime', base - 30, 1.5]], 'the pitch glides in cents from the note\'s start');
    assert.ok(Math.abs(Math.abs(base) - 3.5) < 1e-9, 'each copy keeps its detune under the bend');
  }

  assert.equal(lfo.frequency.value, 6);
  assert.equal(lfo.at, 0.9, 'the swing starts at its delay');
  assert.equal(lfo.end, Math.max(...oscs.map((o) => o.end)), 'the swing stops with the last partial');
  const [swing] = lfo.to;
  assert.equal(swing.gain.value, 0);
  assert.deepEqual(swing.gain.events, [['setValueAtTime', 0, 0.9], ['linearRampToValueAtTime', 20, 1.4]], 'the swing grows over its rise');
  assert.deepEqual(swing.to.map((p) => p.owner), oscs, 'one swing moves every partial together');
  assert.equal(out.kind, 'stereoPanner');

  const rates = ['a', 'b'].map((name) => built({ ...layered, vary: 1, vibrato: { depth: 20 } }, name).record.nodes
    .find((n) => n.kind === 'oscillator').frequency.value);
  assert.notEqual(rates[0], rates[1], 'vary gives each voice its own vibrato rate');
  for (const r of rates) assert.ok(r >= 4.5 - 1e-9 && r <= 5.5 + 1e-9, `vibrato rate ${r} varies past 10%`);
});

test('voice sweep and distance filter the whole voice, and distance takes up to 15 dB', () => {
  const peaks = (record) => record.nodes.filter((n) => n.kind === 'gain' && n.gain.events.length > 2).map((g) => g.gain.events[1][1]);
  const near = built(layered).record;
  const { record, out } = built({ ...layered, sweep: [[0, 300], [0.4, 5000], [2, 800]], distance: 1 });
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const lows = record.nodes.filter((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
  assert.equal(lows.length, 2, 'a sweep and the air');
  const [sweep, air] = lows;
  assert.deepEqual(sweep.frequency.events, [['setValueAtTime', 300, 0.5], ['exponentialRampToValueAtTime', 300, 0.5],
    ['exponentialRampToValueAtTime', 5000, 0.9], ['exponentialRampToValueAtTime', 800, 2.5]]);
  assert.deepEqual(sweep.to, [air], 'the sweep feeds the air');
  assert.deepEqual(air.to, [out], 'the air feeds the panner');
  assert.ok(Math.abs(air.frequency.value - 2000) < 1e-9, 'far air is a 2 kHz low-pass');
  // Web Audio reads a low-pass Q in dB: -3.01 dB is Butterworth, flat to the corner with no bump under it.
  for (const f of lows) assert.ok(Math.abs(f.Q.value - 20 * Math.log10(Math.SQRT1_2)) < 1e-9, `a low-pass Q of ${f.Q.value} is not Butterworth in dB`);
  // Everything the voice makes passes through the sweep.
  for (const n of record.nodes) {
    if (lows.includes(n) || n === out) continue;
    let at = n;
    while (at !== sweep) { assert.ok(at !== out, `a ${n.kind} skips the sweep`); at = at.to[0]; }
  }
  peaks(record).forEach((p, i) => assert.ok(Math.abs(p / peaks(near)[i] - 10 ** -0.75) < 1e-9, `far partial ${i} is not 15 dB down`));

  const half = built({ ...layered, distance: 0.5 }).record.nodes.filter((n) => n.type === 'lowpass');
  assert.equal(half.length, 1);
  assert.ok(Math.abs(half[0].frequency.value - 16000 / Math.sqrt(8)) < 1e-6, 'the air darkens with distance');

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const [spec, message] of [
    [{ distance: 1.5 }, /voice x: distance/],
    [{ bend: [] }, /voice x: bend must be a list/],
    [{ bend: [[0.5, 0], [0.2, 100]] }, /voice x: bend time/],
    [{ bend: [[0, 'up']] }, /voice x: bend value/],
    [{ sweep: [[0, 30000]] }, /voice x: sweep value/],
    [{ sweep: [[-1, 300]] }, /voice x: sweep time/],
    [{ vibrato: {} }, /voice x: vibrato.depth/],
    [{ vibrato: { depth: 10, rate: 0 } }, /voice x: vibrato.rate/],
    [{ vibrato: { depth: 10, rise: 0 } }, /voice x: vibrato.rise/],
  ]) assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, ...spec }), message);
});

test('voice fm grows sidebands a modulator apart at the strengths frequency modulation gives, and darkens as the partial dies', () => {
  // The k-th sideband of a sine modulated at index I has amplitude |J_k(I)|.
  const bessel = (k, x) => {
    let s = 0, term = (x / 2) ** k / Array.from({ length: k }, (_, j) => j + 1).reduce((a, v) => a * v, 1);
    for (let m = 0; m < 30; m++) { s += term; term *= -((x / 2) ** 2) / ((m + 1) * (m + 1 + k)); }
    return s;
  };
  const spec = { pitch: 1000, attack: 0.005, hold: 1, decay: 1, fm: { ratio: 0.29, index: 1.5 } };
  const { record, out } = built(spec, 'a', 0);
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const y = hear(record, out, 2.2);
  for (let k = -3; k <= 3; k++) {
    const heardDb = dB(tone(y, 1000 + 290 * k, 0.2, 0.8));
    const wantDb = dB(Math.abs(bessel(Math.abs(k), 1.5)));
    assert.ok(Math.abs(heardDb - wantDb) < (Math.abs(k) < 3 ? 1 : 2), `sideband ${k}: ${heardDb.toFixed(2)} dB, not ${wantDb.toFixed(2)}`);
  }
  assert.ok(tone(y, 1000 + 290 * 1.5, 0.2, 0.8) < 1e-3, 'nothing between the sidebands');
  // Late in the decay the swing has fallen with the partial: the carrier holds most of what is left.
  const share = (from, to) => tone(y, 1290, from, to) / tone(y, 1000, from, to);
  assert.ok(share(1.6, 1.9) < share(0.2, 0.8) / 4, 'the sidebands fall faster than the carrier');

  // The modulator follows a bend and a vibrato with its carrier, and stops when it does.
  const moved = built({ ...spec, detune: 6, bend: [[0, -100], [0.2, 0]], vibrato: { depth: 10 } }).record;
  const [lfo, a, b, mod] = moved.nodes.filter((m) => m.kind === 'oscillator');
  assert.equal(mod.frequency.value, 290);
  assert.deepEqual(mod.detune.events, [['setValueAtTime', -100, 0.5], ['linearRampToValueAtTime', -100, 0.5], ['linearRampToValueAtTime', 0, 0.7]]);
  assert.deepEqual(lfo.to[0].to.map((p) => p.owner), [a, b, mod], 'one swing moves the carrier and its modulator');
  assert.deepEqual(mod.to[0].to.map((p) => [p.owner, p === p.owner.frequency]), [[a, true], [b, true]], 'one modulator swings both copies');
  assert.equal(mod.end, a.end);
  for (const [t, k] of arrivals(moved)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
});

test('voice highpass corner follows the envelope: high through the attack and hold, back to its rest as the voice dies', () => {
  const spec = { pitch: 200, attack: 0.01, hold: 0.5, decay: 2, damp: 0 };
  const plain = built(spec, 'a', 0);
  const { record, out } = built({ ...spec, highpass: { peak: 4000 } }, 'a', 0);
  const [f] = record.nodes.filter((m) => m.type === 'highpass');
  assert.deepEqual(f.frequency.events, [['setValueAtTime', 20, 0], ['exponentialRampToValueAtTime', 4000, 0.01],
    ['setValueAtTime', 4000, 0.51], ['exponentialRampToValueAtTime', 20, 2.51]]);
  assert.deepEqual(f.to, [out], 'the high-pass feeds the panner');
  const [x, y] = [hear(plain.record, plain.out, 2.6), hear(record, out, 2.6)];
  // The corner of a Butterworth high-pass at this moment, and its gain at 200 Hz.
  const corner = (t) => 4000 * (20 / 4000) ** ((t - 0.51) / 2);
  const gain = (t) => { const r = (200 / corner(t)) ** 2; return r / Math.sqrt(1 + r * r); };
  const cut = (from, to) => dB(tone(y, 200, from, to) / tone(x, 200, from, to));
  assert.ok(cut(0.1, 0.45) < -45, `the held corner passes ${cut(0.1, 0.45).toFixed(1)} dB of the note`);
  for (const [from, to] of [[1.3, 1.6], [1.9, 2.3]]) {
    const want = dB(gain((from + to) / 2));
    assert.ok(Math.abs(cut(from, to) - want) < 1.5, `${from}-${to} s: ${cut(from, to).toFixed(2)} dB, not ${want.toFixed(2)}`);
  }
  assert.ok(cut(1.3, 1.6) < cut(1.9, 2.3) - 1, 'the lows bloom as the corner falls');

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const [extra, message] of [
    [{ fm: null }, /voice x: fm must be an object of its keys, got null/],
    [{ fm: {} }, /voice x: fm.index must be from 0 to 20, got undefined/],
    [{ fm: { index: 21 } }, /voice x: fm.index/],
    [{ fm: { index: 1, ratio: 0 } }, /voice x: fm.ratio must be above 0, at most 16, got 0/],
    [{ highpass: [] }, /voice x: highpass must be an object of its keys, got a list/],
    [{ highpass: {} }, /voice x: highpass.peak/],
    [{ highpass: { peak: 30000 } }, /voice x: highpass.peak/],
    [{ highpass: { peak: 100, rest: 200 } }, /voice x: highpass.rest must be a frequency in hertz above 0, at most highpass.peak, got 200/],
  ]) assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, ...extra }), message);
});

test('ambience is a seeded bed, its own noise each side, at its level and colour, rising from and falling to silence', () => {
  const bed = (seed, name, spec) => {
    const { Context } = fakeAudio();
    const src = ambience(new Context(2, RATE * 8, RATE), rng(seed), name, 1.5, { length: 4, fade: 0.5, ...spec });
    assert.equal(src.kind, 'bufferSource');
    assert.equal(src.at, 1.5, 'the bed starts at its time');
    return [src.buffer.getChannelData(0), src.buffer.getChannelData(1)];
  };
  const [left, right] = bed(1, 'wind', { level: 0.05 });
  assert.equal(left.length, 4 * RATE);
  assert.deepEqual(bed(1, 'wind', { level: 0.05 })[0], left, 'one seed and name make one bed');
  assert.notDeepEqual(bed(2, 'wind', { level: 0.05 })[0], left, 'another seed makes another bed');
  assert.notDeepEqual(bed(1, 'rain', { level: 0.05 })[0], left, 'another name makes another bed');

  const rms = (a, from = 0, to = a.length) => Math.sqrt(a.subarray(from, to).reduce((s, v) => s + v * v, 0) / (to - from));
  let lr = 0;
  for (let i = 0; i < left.length; i++) lr += left[i] * right[i];
  assert.ok(Math.abs(lr / left.length / (rms(left) * rms(right))) < 0.1, 'the two sides are independent');
  const [steady] = bed(1, 'wind', { level: 0.05, drift: 0 });
  const body = rms(steady, RATE, 3 * RATE);
  assert.ok(body > 0.05 * 0.9 && body < 0.05 * 1.25, `a still bed holds its level: ${body}`);
  for (const a of [left, steady]) {
    assert.equal(a[0], 0, 'the bed rises from silence');
    assert.equal(a[a.length - 1], 0, 'the bed falls to silence');
    assert.ok(rms(a, 0, RATE / 100) < rms(a, RATE, 3 * RATE) / 20, 'the bed does not start on a cut');
    assert.ok(rms(a, a.length - RATE / 100) < rms(a, RATE, 3 * RATE) / 20, 'the bed does not stop on a cut');
  }

  // Its power sits in its band: about 3 dB down at the band's edges (each measure
  // of noise is good to a dB or two), and far under it two octaves out.
  const at = (a, hz) => {
    let p = 0;
    for (let s = RATE; s + 4096 < 3 * RATE; s += 4096) {
      let re = 0, im = 0;
      for (let i = 0; i < 4096; i++) {
        const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 4096)) * a[s + i];
        re += w * Math.cos((2 * Math.PI * hz * i) / RATE);
        im += w * Math.sin((2 * Math.PI * hz * i) / RATE);
      }
      p += re * re + im * im;
    }
    return 10 * Math.log10(p);
  };
  for (const colour of [300, 3000]) {
    const [a] = bed(1, 'wind', { colour, band: 1, drift: 0 });
    const centre = at(a, colour);
    for (const m of [Math.SQRT1_2, Math.SQRT2]) assert.ok(at(a, colour * m) - centre > -6, `a ${colour} Hz bed is not an octave wide`);
    for (const m of [0.25, 4]) assert.ok(at(a, colour * m) - centre < -15, `a ${colour} Hz bed spills ${m} times its colour`);
  }

  // Drift moves its level; a still bed barely moves.
  const spread = (a) => {
    const quarters = [0, 1, 2, 3].map((q) => rms(a, RATE * (0.75 + q * 0.625), RATE * (1.375 + q * 0.625)));
    return 20 * Math.log10(Math.max(...quarters) / Math.min(...quarters));
  };
  assert.ok(spread(steady) < 1, `a still bed wanders ${spread(steady)} dB`);
  assert.ok(spread(bed(1, 'wind', { drift: 1.5, pace: 1 })[0]) > 2, 'a drifting bed wanders');

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const [spec, message] of [
    [{}, /ambience x: length/],
    [{ length: 1, fade: 0.6 }, /ambience x: length/],
    [{ length: 1, fade: 0.05 }, /ambience x: fade/],
    [{ length: 2, colour: 30000 }, /ambience x: colour/],
    [{ length: 2, band: 0 }, /ambience x: band/],
    [{ length: 2, drift: 3 }, /ambience x: drift/],
    [{ length: 2, pace: 0 }, /ambience x: pace/],
    [{ length: 2, level: -1 }, /ambience x: level/],
  ]) assert.throws(() => ambience(ctx, rng(1), 'x', 0, spec), message);
  assert.throws(() => ambience(ctx, rng(1), 'x', -1, { length: 2 }), /ambience x: at/);
});

test('an ambience bed tinted pink falls 3 dB an octave from white and brown 6 dB, and white is the bed it always was', () => {
  const bed = (tint, rate = RATE, spec = { colour: 1600, band: 8, drift: 0 }) => {
    const { Context } = fakeAudio();
    const src = ambience(new Context(2, rate * 4, rate), rng(tint ? 1 : 3), tint ? 'air' : 'wind', 0, { length: 3, fade: 0.5, ...spec, ...(tint ? { tint } : {}) });
    return [src.buffer.getChannelData(0), src.buffer.getChannelData(1)];
  };
  // The default bed's bytes on main before tints existed, and 'white' given is that bed.
  const digest = (sides) => {
    const h = require('node:crypto').createHash('sha256');
    for (const a of sides) h.update(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
    return h.digest('hex');
  };
  const wander = { band: 3, drift: 1, pace: 2 };
  assert.equal(digest(bed(undefined, 8000, wander)), 'eae03aead1ccff9d62975154ddc19c0cba87b8e75f9ddf741248420f4f9e3cc3', 'the default bed changed');
  const { Context } = fakeAudio();
  const white = ambience(new Context(2, 8000 * 4, 8000), rng(3), 'wind', 0, { length: 3, fade: 0.5, ...wander, tint: 'white' });
  assert.equal(digest([0, 1].map((c) => white.buffer.getChannelData(c))), 'eae03aead1ccff9d62975154ddc19c0cba87b8e75f9ddf741248420f4f9e3cc3', "tint 'white' is the default bed");

  // Each tint's power over white's, in octave bands of the same seeded noise
  // through the same eight-octave band, so the band-passes cancel out.
  const power = (a, hz) => {
    let p = 0;
    for (let s = RATE / 2; s + 4096 < 2.5 * RATE; s += 4096) {
      let re = 0, im = 0;
      for (let i = 0; i < 4096; i++) {
        const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 4096)) * a[s + i];
        re += w * Math.cos((2 * Math.PI * hz * i) / RATE);
        im += w * Math.sin((2 * Math.PI * hz * i) / RATE);
      }
      p += re * re + im * im;
    }
    return p;
  };
  const octave = (a, centre) => {
    let p = 0;
    for (let k = -3; k <= 3; k++) p += power(a, centre * 2 ** (k / 14));
    return 10 * Math.log10(p);
  };
  const [plain] = bed('white');
  for (const [tint, fall, centres] of [['pink', -3, [100, 200, 400, 800, 1600, 3200, 6400, 12800]], ['brown', -6, [200, 400, 800, 1600, 3200, 6400]]]) {
    const [a] = bed(tint);
    const over = centres.map((c) => octave(a, c) - octave(plain, c));
    const steps = over.slice(1).map((v, i) => v - over[i]);
    const off = steps.filter((s) => Math.abs(s - fall) > 1.25).length;
    assert.equal(off, 0, `${tint} falls ${steps.map((s) => s.toFixed(1)).join(', ')} dB an octave, not about ${fall}`);
    const [steady] = bed(tint, RATE, { colour: 1600, band: 2, drift: 0, level: 0.05 });
    let sum = 0;
    for (let i = RATE; i < 2 * RATE; i++) sum += steady[i] * steady[i];
    const rms = Math.sqrt(sum / RATE);
    assert.ok(rms > 0.05 * 0.9 && rms < 0.05 * 1.25, `a still ${tint} bed holds its level: ${rms}`);
  }
  // A wandering tinted bed is as loud with its band an octave up or down: its
  // level in dB, less the side's own wandering gain, does not follow the colour.
  const { noise2 } = require('../core/rand.js');
  for (const tint of ['pink', 'brown']) {
    const R = rng(5);
    const { Context: C } = fakeAudio();
    const a = ambience(new C(2, RATE * 9, RATE), R, 'air', 0, { length: 8, fade: 0.5, colour: 1600, band: 2, drift: 1, pace: 1, tint }).buffer.getChannelData(0);
    const wander = (row, i) => 2 * noise2(R, i / RATE, row, 'air drift') - 1;
    const xs = [], ys = [];
    for (let s = RATE; s + 2048 <= 7 * RATE; s += 2048) {
      let p = 0, o = 0;
      for (let i = s; i < s + 2048; i++) {
        const b = i - (i % 32);
        p += (a[i] / 10 ** (0.3 * wander(1, b))) ** 2;
        if (i % 32 === 0) o += wander(0, i) / 64;
      }
      xs.push(o);
      ys.push(10 * Math.log10(p));
    }
    const mx = xs.reduce((u, v) => u + v) / xs.length, my = ys.reduce((u, v) => u + v) / ys.length;
    const slope = xs.reduce((u, x, i) => u + (x - mx) * (ys[i] - my), 0) / xs.reduce((u, x) => u + (x - mx) ** 2, 0);
    assert.ok(Math.abs(slope) < 1, `a wandering ${tint} bed moves ${slope.toFixed(2)} dB an octave of its colour, not about 0`);
  }
  assert.throws(() => ambience(new Context(2, RATE, RATE), rng(1), 'x', 0, { length: 2, tint: 'grey' }), /ambience x: tint must be 'white', 'pink' or 'brown', got grey/);
});

test('ambience grains are seeded events in the band that rise as they close, fall to -60 dB and fade out over 5 ms', () => {
  const texture = (seed, name, grains, spec = {}) => {
    const { Context } = fakeAudio();
    const src = ambience(new Context(2, RATE * 4, RATE), rng(seed), name, 0, { length: 2, fade: 0.2, level: 0, drift: 0, ...spec, grains });
    return [src.buffer.getChannelData(0), src.buffer.getChannelData(1)];
  };
  // One event: at 0.5 per second over 2 seconds.
  const one = { rate: 0.5, length: 0.05, chirp: 1, level: 0.1, spread: 0 };
  const [left, right] = texture(1, 'drip', one, { colour: 1000, band: 0.01 });
  const both = left.map((v, i) => Math.hypot(v, right[i]));
  const start = both.findIndex((v) => v > 0);
  assert.ok(start >= 0, 'the event sounds');
  const peak = Math.max(...both);
  assert.ok(peak <= 0.1 + 1e-9 && peak > 0.08, `the event peaks at its level, not ${peak}`);
  const ringN = Math.ceil(0.05 * RATE);
  const lastN = ringN + Math.ceil(0.005 * RATE);
  assert.ok(both.subarray(start + lastN).every((v) => v === 0), 'the event is over 5 ms after -60 dB');
  assert.ok(both[start + ringN] <= 0.1 * 1e-3 * 1.01, 'the event falls to -60 dB of its level over its length');
  // The last 48 of its 240 fading samples hold at most 48 / 240 of -60 dB.
  assert.ok(Math.max(...both.subarray(start + lastN - 48)) <= 0.1 * 1e-3 * (48 / 240) * 1.01, 'the event fades out rather than stops');
  // Its pitch rises an octave: count its crossings early and late in its ring.
  const crossings = (from, to) => { let k = 0; for (let i = from + 1; i < to; i++) if ((left[i] < 0) !== (left[i - 1] < 0)) k++; return k; };
  const early = crossings(start, start + ringN / 5);
  const late = crossings(start + (4 * ringN) / 5, start + ringN);
  assert.ok(Math.abs(early / (2 * 1000 * 0.01) - 1) < 0.2, `the event starts at its colour: ${early} crossings`);
  assert.ok(Math.abs(late / early - 2 ** 0.9) < 0.25, `the event rises an octave as it closes: ${early} then ${late}`);

  const rain = { rate: 200, length: 0.01, chirp: 0.5, level: 0.05, spread: 20 };
  const [a, b] = texture(1, 'rain', rain);
  assert.deepEqual(texture(1, 'rain', rain)[0], a, 'one seed and name make one texture');
  assert.notDeepEqual(texture(2, 'rain', rain)[0], a, 'another seed makes another texture');
  assert.notDeepEqual(b, a, 'events land across the two sides');
  for (const d of [a, b]) {
    assert.equal(d[0], 0, 'the texture rises from silence');
    assert.equal(d[d.length - 1], 0, 'the texture falls to silence');
  }

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const [grains, message] of [
    [{ rate: 0, level: 0.1 }, /ambience x: grains.rate/],
    [{ rate: 10, length: 0, level: 0.1 }, /ambience x: grains.length/],
    [{ rate: 10, length: 1.998, level: 0.1 }, /ambience x: grains.length/],
    [{ rate: 10, chirp: 5, level: 0.1 }, /ambience x: grains.chirp/],
    [{ rate: 10 }, /ambience x: grains.level/],
    [{ rate: 10, level: 0.1, spread: 70 }, /ambience x: grains.spread/],
  ]) assert.throws(() => ambience(ctx, rng(1), 'x', 0, { length: 2, grains }), message);
  // 0.1949999 s plus 5 ms is under 0.2 s, but 9360 plus 240 samples fill all 9600.
  assert.throws(() => ambience(ctx, rng(1), 'x', 0, { length: 0.2, fade: 0.08, grains: { rate: 10, length: 0.1949999, level: 0.1 } }), /ambience x: grains.length/);
});

test('an ambience grain peaks under its level as its 1 ms rise meets its fall, by what the API documents', () => {
  // ln(1000) ms: from this length up the envelope peaks at the rise's end, by
  // e^(-T / length); below it the fall wins first, at length / (e T).
  const T = Math.log(1000) * 0.001;
  const peakDb = (length, colour) => {
    const { Context } = fakeAudio();
    const src = ambience(new Context(2, RATE * 4, RATE), rng(1), 'drip', 0,
      { length: 2, fade: 0.2, level: 0, drift: 0, colour, band: 0.01, grains: { rate: 0.5, length, level: 0.1, spread: 0 } });
    const [l, r] = [src.buffer.getChannelData(0), src.buffer.getChannelData(1)];
    let peak = 0;
    for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.hypot(l[i], r[i]));
    return 20 * Math.log10(peak / 0.1);
  };
  const factor = (length) => 20 * Math.log10(length >= T ? Math.exp(-T / length) : length / (Math.E * T));
  for (const length of [0.001, 0.0025, 0.003, 0.005, 0.02]) {
    const [got, want] = [peakDb(length, 4000), factor(length)];
    assert.ok(got <= want + 0.05 && got >= want - 0.5, `a ${length * 1000} ms grain peaks ${got.toFixed(2)} dB from its level, not ${want.toFixed(2)}`);
  }
  // A pitch whose quarter cycle outlasts the envelope's peak peaks lower still, at any length.
  for (const [length, colour] of [[0.02, 100], [0.003, 300]]) {
    const [got, want] = [peakDb(length, colour), factor(length)];
    assert.ok(got < want - 1, `a ${colour} Hz grain of ${length * 1000} ms peaks ${got.toFixed(2)} dB from its level, not under ${want.toFixed(2)}`);
  }
});

test('noise grains are seeded band-passed noise at a sine grain\'s times, power and envelope, and sine grains render the bytes they did', () => {
  const texture = (seed, grains, spec = {}, seconds = 2) => {
    const { Context } = fakeAudio();
    const src = ambience(new Context(2, RATE * seconds, RATE), rng(seed), 'grit', 0, { length: seconds, fade: 0.2, level: 0, drift: 0, ...spec, grains });
    return [src.buffer.getChannelData(0), src.buffer.getChannelData(1)];
  };
  // Computed before noise grains existed: a sine grain must not change by a bit.
  const pinned = { rate: [[0, 50], [2, 300]], length: 0.01, chirp: 0.5, level: 0.05, spread: 20 };
  for (const grains of [pinned, { ...pinned, noise: false }]) {
    const hash = require('node:crypto').createHash('sha256');
    for (const c of texture(1, grains, { level: 0.01, drift: 0.5 })) hash.update(Buffer.from(c.buffer));
    assert.equal(hash.digest('hex'), '37233a4ac3d47833f84e9f41525375f2fb569fb2a8bb729664754391e64af01f');
  }

  const shower = { rate: 200, length: 0.05, level: 0.1, spread: 0 };
  const [left, right] = texture(1, { ...shower, noise: true }, { colour: 1000, band: 0.01 }, 4);
  assert.deepEqual(texture(1, { ...shower, noise: true }, { colour: 1000, band: 0.01 }, 4)[0], left, 'one seed and name make one texture');
  assert.notDeepEqual(texture(2, { ...shower, noise: true }, { colour: 1000, band: 0.01 }, 4)[0], left, 'another seed makes another texture');
  // One event: the same seeded time as a sine grain's, over 5 ms after its -60 dB.
  const one = { rate: 0.5, length: 0.05, level: 0.1, spread: 0 };
  const onset = (a) => a.findIndex((v) => v !== 0);
  const [dry] = texture(1, { ...one, noise: true });
  const start = onset(dry);
  assert.equal(start, onset(texture(1, one)[0]), 'a noise grain starts when the sine grain would');
  const lastN = Math.ceil(0.05 * RATE) + Math.ceil(0.005 * RATE);
  assert.ok(dry.subarray(start + lastN).every((v) => v === 0), 'the event is over 5 ms after -60 dB');
  assert.ok(Math.max(...dry.subarray(start + lastN - 48).map(Math.abs)) < 0.1 * 1e-3, 'the event fades out rather than stops');

  // The power of a sine grain at the same level, to half a dB (800 grains of noise measure it to about 0.2 dB).
  const power = ([l, r]) => l.reduce((s, v, i) => s + v * v + r[i] * r[i], 0);
  for (const colour of [300, 1000, 12000]) {
    const db = 10 * Math.log10(power(texture(1, { ...shower, noise: true }, { colour, band: 0.01 }, 4)) / power(texture(1, shower, { colour, band: 0.01 }, 4)));
    assert.ok(Math.abs(db) < 0.5, `${colour} Hz noise grains sit ${db.toFixed(2)} dB from sine grains`);
  }
  // Its band is full from its first sample: a 3 ms noise grain at 100 Hz, where a sine barely
  // rises, carries the power of a 4 kHz sine grain at the same seeded times, levels and envelopes.
  const short = { ...shower, length: 0.003 };
  const filled = 10 * Math.log10(power(texture(1, { ...short, noise: true }, { colour: 100, band: 0.01 }, 4)) / power(texture(1, short, { colour: 4000, band: 0.01 }, 4)));
  assert.ok(Math.abs(filled) < 1, `3 ms noise grains at 100 Hz sit ${filled.toFixed(2)} dB from 4 kHz sine grains`);
  // Its power fills an octave around its pitch, as a sine's does not, and stays out of the bands two octaves away.
  const at = (a, hz) => {
    let p = 0;
    for (let s = RATE; s + 4096 < 3 * RATE; s += 4096) {
      let re = 0, im = 0;
      for (let i = 0; i < 4096; i++) {
        const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 4096)) * a[s + i];
        re += w * Math.cos((2 * Math.PI * hz * i) / RATE);
        im += w * Math.sin((2 * Math.PI * hz * i) / RATE);
      }
      p += re * re + im * im;
    }
    return 10 * Math.log10(p);
  };
  const [sine] = texture(1, shower, { colour: 1000, band: 0.01 }, 4);
  assert.ok(at(left, 1300) - at(left, 1000) > -6, 'noise grains spread across their octave');
  assert.ok(at(sine, 1300) - at(sine, 1000) < -15, 'sine grains hold their pitch');
  for (const hz of [250, 4000]) assert.ok(at(left, hz) - at(left, 1000) < -12, `noise grains spill to ${hz} Hz`);
  // Its band glides with the chirp: halfway through a 2-octave chirp from 1 kHz it sits at 2 kHz,
  // so the octave around 4 kHz outweighs the one around 500 Hz, as it does not for a held band.
  const tilt = (chirp) => {
    const [a] = texture(1, { rate: 0.5, length: 0.4, chirp, level: 0.1, spread: 0, noise: true }, { colour: 1000, band: 0.01 });
    const s = onset(a) + 0.2 * RATE - 2048;
    const octave = (hz) => {
      let p = 0, k = 0;
      for (let f = hz / Math.SQRT2; f < hz * Math.SQRT2; f += RATE / 4096, k++) {
        let re = 0, im = 0;
        for (let i = 0; i < 4096; i++) {
          const w = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 4096)) * a[s + i];
          re += w * Math.cos((2 * Math.PI * f * i) / RATE);
          im += w * Math.sin((2 * Math.PI * f * i) / RATE);
        }
        p += re * re + im * im;
      }
      return 10 * Math.log10(p / k);
    };
    return octave(4000) - octave(500);
  };
  const [held, glided] = [tilt(0), tilt(2)];
  assert.ok(held < -3, `a held noise grain sits ${held.toFixed(2)} dB higher at 4 kHz than at 500 Hz`);
  assert.ok(glided > 3, `a noise grain chirping 2 octaves sits ${glided.toFixed(2)} dB higher at 4 kHz than at 500 Hz halfway`);

  const { Context } = fakeAudio();
  for (const bad of [1, 'yes', null]) {
    assert.throws(() => ambience(new Context(2, RATE, RATE), rng(1), 'x', 0, { length: 2, grains: { rate: 10, level: 0.1, noise: bad } }),
      new RegExp(`^RangeError: ambience x: grains.noise must be true or false, got ${String(bad)}$`));
  }
});

test('ambience grains follow a rate curve where one is given, and a plain rate keeps its seeded times', () => {
  // The sample after each event's start: its sine starts at 0 on silence.
  const onsets = (rate, length = 2) => {
    const { Context } = fakeAudio();
    const src = ambience(new Context(2, RATE * length, RATE), rng(1), 'rain', 0,
      { length, fade: 0.2, level: 0, drift: 0, grains: { rate, length: 0.002, level: 0.1, spread: 0 } });
    const [l, r] = [src.buffer.getChannelData(0), src.buffer.getChannelData(1)];
    const out = [];
    for (let i = 1; i < l.length; i++) if ((l[i] || r[i]) && !l[i - 1] && !r[i - 1]) out.push(i);
    return out;
  };
  assert.deepEqual(onsets(5), [31621, 35728, 36741, 51347, 54776, 56859, 59403, 76886, 80148, 94042],
    'a plain rate gives the times it gave before rates could be curves');
  const flat = onsets([[0, 5]]);
  assert.equal(flat.length, 10);
  flat.forEach((at, i) => assert.ok(Math.abs(at - onsets(5)[i]) <= 1, `a flat curve places event ${i} as the plain rate does: ${at}`));

  // Over 20 seconds, so events rarely overlap. Rising from 0 to 10 a second: a
  // quarter of its 100 events in the first half, where a plain rate puts half.
  const rising = onsets([[0, 0], [20, 10]], 20);
  const early = rising.filter((at) => at < 10 * RATE).length;
  assert.ok(rising.length >= 94 && rising.length <= 100, `the curve makes its 100 events: ${rising.length}`);
  assert.ok(early >= 12 && early <= 38, `the rising curve is sparse early: ${early} of ${rising.length}`);
  // Held at 10, then dropping to 0 at ten seconds: nothing after the drop.
  const stopped = onsets([[0, 10], [10, 10], [10, 0]], 20);
  assert.ok(stopped.length >= 94 && stopped.every((at) => at <= 10 * RATE + 1), `the rain stops at ten seconds: ${stopped.slice(-3)}`);
  assert.deepEqual(onsets([[0, 0]]), [], 'a curve at 0 makes no events');

  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const [rate, message] of [
    [[], /ambience x: grains.rate must be a list/],
    [[[0, -1]], /ambience x: grains.rate value/],
    [[[0, 3000]], /ambience x: grains.rate value/],
    [[[1, 5], [0, 5]], /ambience x: grains.rate time/],
  ]) assert.throws(() => ambience(ctx, rng(1), 'x', 0, { length: 2, grains: { rate, level: 0.1 } }), message);
});

test('voice and ambience refuse a group of keys that is not an object, naming the sound and the key', () => {
  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const key of ['strike', 'tail', 'vibrato']) {
    for (const bad of [null, 3, 'soft', [1]]) {
      assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, [key]: bad }), new RegExp(`^RangeError: voice x: ${key} must be an object`));
    }
  }
  for (const bad of [null, 3, [1]]) {
    assert.throws(() => ambience(ctx, rng(1), 'x', 0, { length: 2, grains: bad }), /^RangeError: ambience x: grains must be an object/);
  }
});

test('pluck rings at its pitch within a cent, low notes and high', () => {
  for (const pitch of [55, 110, 220, 440, 880, 1320, 2000, 4000]) {
    const x = plucked({ pitch, decay: 1 }).buffer.getChannelData(0);
    const cents = 1200 * Math.log2(fundamental(x, 0.1 * RATE, 4096, pitch) / pitch);
    assert.ok(Math.abs(cents) < 1, `${pitch} Hz rings ${cents.toFixed(2)} cents off`);
  }
});

test('pluck falls 15 dB each quarter of its decay late in the note, high notes as long as low', () => {
  for (const [pitch, decay] of [[110, 2], [440, 1], [880, 1], [2000, 1], [4000, 0.5]]) {
    const x = plucked({ pitch, decay }).buffer.getChannelData(0);
    const quarter = 20 * Math.log10(rmsAt(x, 0.75 * decay - 0.05) / rmsAt(x, 0.5 * decay - 0.05));
    assert.ok(Math.abs(quarter + 15) < 1.5, `${pitch} Hz over ${decay} s falls ${quarter.toFixed(2)} dB a quarter`);
  }
});

test('pluck comes from the seed and the name, starts at its time, peaks at its level and fades to nothing', () => {
  const digest = (src) => require('node:crypto').createHash('sha256').update(src.buffer.getChannelData(0)).digest('hex');
  const src = plucked({ pitch: 330, decay: 0.5, level: 0.4 }, 3, 'a', 1.25);
  const x = src.buffer.getChannelData(0);
  assert.equal(src.at, 1.25);
  assert.equal(src.buffer.numberOfChannels, 1);
  assert.equal(x.length, Math.ceil(0.58 * RATE));
  assert.equal(digest(src), digest(plucked({ pitch: 330, decay: 0.5, level: 0.4 }, 3, 'a', 1.25)));
  assert.notEqual(digest(src), digest(plucked({ pitch: 330, decay: 0.5, level: 0.4 }, 4, 'a')));
  assert.notEqual(digest(src), digest(plucked({ pitch: 330, decay: 0.5, level: 0.4 }, 3, 'b')));
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  assert.ok(Math.abs(peak - 0.4) < 1e-6, `peak ${peak}`);
  assert.equal(x[x.length - 1], 0);
  assert.ok(x.every(Number.isFinite));
});

test('pluck refuses bad values by name', () => {
  for (const [spec, message] of [
    [null, /^RangeError: pluck x: spec must be an object of its keys, got null$/],
    [{}, /^RangeError: pluck x: pitch must be a frequency in hertz from 20 to an eighth of the sample rate, got undefined$/],
    [{ pitch: 19 }, /pluck x: pitch must be/],
    [{ pitch: 6001 }, /pluck x: pitch must be/],
    [{ pitch: 220, decay: 0 }, /^RangeError: pluck x: decay must be seconds above 0, at most 30, got 0$/],
    [{ pitch: 220, decay: 31 }, /pluck x: decay must be/],
    [{ pitch: 220, level: -1 }, /^RangeError: pluck x: level must be a linear level, 0 or more, got -1$/],
  ]) assert.throws(() => plucked(spec, 1, 'x'), message);
  assert.throws(() => plucked({ pitch: 220 }, 1, 'x', -1), /^RangeError: pluck x: at must be a time in seconds, 0 or later, got -1$/);
});

test('impact rings each mode at its frequency for its own time, duller for a soft or slow hit, and shaker scatters seeded collisions by its rate and energy', () => {
  const { impact, shaker } = require('../core/sound.js');
  const made = (fn, seed, name, spec, at = 0.25) => {
    const { Context, record } = fakeAudio();
    const src = fn(new Context(2, RATE * 4, RATE), rng(seed), name, at, spec);
    assert.equal(src.kind, 'bufferSource');
    assert.equal(src.at, at);
    assert.equal(record.nodes.length, 1, 'rendered offline: one source, no graph');
    return src.buffer.getChannelData(0);
  };
  const peak = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const rms = (a, from, to) => Math.sqrt(a.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((s, v) => s + v * v, 0) / ((to - from) * RATE));
  // The strength of one frequency in a stretch, by correlation.
  const tone = (a, hz, from, to) => {
    let re = 0, im = 0;
    for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) { re += a[i] * Math.cos((2 * Math.PI * hz * i) / RATE); im += a[i] * Math.sin((2 * Math.PI * hz * i) / RATE); }
    return Math.hypot(re, im) / ((to - from) * RATE);
  };

  const bar = { modes: [[400, 0.8, 1], [1104, 0.4, 0.6], [2160, 0.2, 0.4]], level: 0.5 };
  const hit = made(impact, 1, 'a', bar);
  assert.equal(hit.length, Math.round(0.002 * RATE) + Math.ceil((0.8 + 0.08) * RATE), 'the push, the longest mode and the fade');
  assert.ok(Math.abs(peak(hit) - 0.5) < 1e-6, `it peaks at its level, got ${peak(hit)}`);
  assert.equal(hit[hit.length - 1], 0, 'it ends on silence');
  assert.deepEqual(made(impact, 1, 'a', bar), hit, 'one seed and name make one hit');
  assert.notDeepEqual(made(impact, 2, 'a', bar), hit);
  assert.ok(tone(hit, 400, 0.05, 0.15) > 10 * tone(hit, 700, 0.05, 0.15), 'it rings at a mode, not between modes');
  // Each mode dies over its own time: 400 Hz falls 60 dB in 0.8 s, so 30 dB between 0.1 and 0.5 s.
  const fell = (hz, from, to) => 20 * Math.log10(tone(hit, hz, from, from + 0.05) / tone(hit, hz, to, to + 0.05));
  assert.ok(Math.abs(fell(400, 0.1, 0.5) - 30) < 1.5, `400 Hz fell ${fell(400, 0.1, 0.5)} dB in 0.4 s`);
  // Alone, so no other mode leaks into the measure: 60 dB in 0.4 s, 30 dB in 0.2 s.
  const lone = made(impact, 1, 'a', { modes: [[1104, 0.4, 1]] });
  const loneFell = 20 * Math.log10(tone(lone, 1104, 0.05, 0.1) / tone(lone, 1104, 0.25, 0.3));
  assert.ok(Math.abs(loneFell - 30) < 1.5, `1104 Hz fell ${loneFell} dB in 0.2 s`);
  // A long contact leaves the high mode almost unrung; a soft hit is quieter and duller.
  const bright = (a) => tone(a, 2160, 0.02, 0.06) / tone(a, 400, 0.02, 0.06);
  const soft = made(impact, 1, 'a', { ...bar, contact: 0.004, rough: 0 }), hard = made(impact, 1, 'a', { ...bar, contact: 0.0005, rough: 0 });
  assert.ok(bright(hard) > 5 * bright(soft), `a short contact is brighter: ${bright(hard)} against ${bright(soft)}`);
  const gentle = made(impact, 1, 'a', { ...bar, contact: 0.0004, rough: 0, velocity: 0.3 }), full = made(impact, 1, 'a', { ...bar, contact: 0.0004, rough: 0 });
  assert.ok(Math.abs(peak(gentle) - 0.15) < 1e-6, 'velocity scales the level');
  assert.ok(bright(gentle) < bright(full), 'and a gentler hit is duller');
  assert.equal(peak(made(impact, 1, 'a', { ...bar, velocity: 0 })), 0, 'no hit, no sound');

  const rain = { length: 2, rate: 400, ring: 0.004, modes: [[5000, 0.003, 1]], level: 0.3 };
  const fall = made(shaker, 1, 'r', rain);
  assert.equal(fall.length, 2 * RATE);
  assert.ok(Math.abs(peak(fall) - 0.3) < 1e-6);
  assert.equal(fall[fall.length - 1], 0);
  assert.deepEqual(made(shaker, 1, 'r', rain), fall);
  assert.notDeepEqual(made(shaker, 2, 'r', rain), fall);
  // More collisions hold more sound; energy and rate curves shape it in time.
  const even = (spec) => { const a = made(shaker, 1, 'r', { ...rain, ...spec }); return rms(a, 0.1, 1.9) / peak(a); };
  assert.ok(even({ rate: 4000 }) > 1.5 * even({ rate: 100 }), 'a dense fall is fuller than a sparse one');
  const build = made(shaker, 1, 'r', { ...rain, energy: [[0, 0], [2, 1]] });
  assert.ok(rms(build, 1.4, 1.9) > 3 * rms(build, 0.1, 0.6), 'energy that builds is heard building');
  const thin = made(shaker, 1, 'r', { ...rain, rate: [[0, 2000], [1, 0]] });
  assert.equal(rms(thin, 1.2, 1.9), 0, 'no collisions, no sound');
  assert.ok(rms(thin, 0, 0.3) > 0);
  // Its colour is what is struck.
  const low = made(shaker, 1, 'r', { ...rain, modes: [[600, 0.01, 1]] });
  assert.ok(tone(low, 600, 0.5, 1.5) / tone(low, 5000, 0.5, 1.5) > 20 * (tone(fall, 600, 0.5, 1.5) / tone(fall, 5000, 0.5, 1.5)));

  for (const [fn, spec, message] of [
    [impact, null, /^RangeError: impact x: spec must be an object of its keys, got null$/],
    [impact, {}, /^RangeError: impact x: modes must be a list of \[hertz, seconds, level\] triples$/],
    [impact, { modes: [[30000, 1, 1]] }, /^RangeError: impact x: modes 0 frequency must be hertz under half the sample rate, got 30000$/],
    [impact, { modes: [[400, 0, 1]] }, /^RangeError: impact x: modes 0 decay must be seconds above 0, at most 30, got 0$/],
    [impact, { modes: [[400, 1, -1]] }, /^RangeError: impact x: modes 0 level must be a linear level, 0 or more, got -1$/],
    [impact, { ...bar, contact: 1 }, /^RangeError: impact x: contact must be seconds from 0\.0002 to 0\.05, got 1$/],
    [impact, { ...bar, velocity: 2 }, /^RangeError: impact x: velocity must be from 0 to 1, got 2$/],
    [impact, { ...bar, rough: -1 }, /^RangeError: impact x: rough must be from 0 to 1, got -1$/],
    [shaker, { rate: 10 }, /^RangeError: shaker x: length must be seconds from 0\.08 to 600, got undefined$/],
    [shaker, { length: 1 }, /^RangeError: shaker x: rate must be collisions a second from 0 to 20000, got undefined$/],
    [shaker, { length: 1, rate: 10, energy: 2 }, /^RangeError: shaker x: energy must be from 0 to 1, got 2$/],
    [shaker, { length: 1, rate: 10, ring: 0 }, /^RangeError: shaker x: ring must be seconds above 0, at most 2, got 0$/],
    [shaker, { length: 1, rate: [[1, 5], [0, 5]] }, /^RangeError: shaker x: rate time must be seconds, 0 or more and in order, got 0$/],
  ]) assert.throws(() => made(fn, 1, 'x', spec), message);
});

test('ducking dips before a caused sound lands, holds through it and lets go slowly, by what its level passes the threshold', () => {
  const at = (pts, t) => {
    const k = pts.findIndex(([s]) => s > t + 1e-9);
    if (k < 0) return pts[pts.length - 1][1];
    if (k === 0) return pts[0][1];
    const [[t0, g0], [t1, g1]] = [pts[k - 1], pts[k]];
    return g0 + ((g1 - g0) * (t - t0)) / (t1 - t0);
  };
  const dB = (g) => -20 * Math.log10(g);
  const near = (got, want, what) => assert.ok(Math.abs(got - want) < 0.005, `${what}: ${got.toFixed(4)} dB, not ${want}`);
  // One event with no level asks for the whole depth: 6 dB from 0.91 s to 1.5 s.
  const one = ducking([{ at: 1, length: 0.5 }], { length: 6 });
  assert.deepEqual(one[0], [0, 1]);
  assert.ok(one.every(([t], i) => i === 0 || t > one[i - 1][0]), 'the points run in time order');
  assert.ok(one.every(([, g]) => g <= 1 && g > 0.5));
  near(dB(at(one, 0.9)), 0, 'at rest before the lead');
  near(dB(at(one, 0.94)), 6 * (1 - Math.exp(-4 / 3)), 'four points into the attack');
  near(dB(at(one, 1)), 6 * (1 - Math.exp(-10 / 3)), 'as the sound lands, three attacks in');
  near(dB(at(one, 1.5)), 6 * (1 - Math.exp(-60 / 3)), 'held to the end of the sound');
  near(dB(at(one, 1.85)), 6 * (1 - Math.exp(-60 / 3)) * Math.exp(-35 / 35), 'one release after it');
  near(dB(at(one, 5.9)), 0, 'at rest again');
  assert.equal(one[one.length - 1][1], 1, 'the music ends where it started');
  assert.ok(one.length < 400, `the resting stretches hold no points, got ${one.length} of 601`);

  // A level asks as a side chain would: half the dB it passes the threshold by, at most the depth.
  const deepest = (events, opts) => Math.max(...ducking(events, { length: 4, ...opts }).map(([, g]) => dB(g)));
  near(deepest([{ at: 1, length: 1, level: 0.1 }]), 20 * Math.log10(2) / 2, 'twice the threshold');
  near(deepest([{ at: 1, length: 1, level: 0.9 }]), 6, 'a loud hit stops at the depth');
  near(deepest([{ at: 1, length: 1, level: 0.2 }], { depth: 12, ratio: 4 }), 20 * Math.log10(4) * 0.75, 'a deeper duck at a higher ratio');
  assert.deepEqual(ducking([{ at: 1, level: 0.05 }, { at: 2, level: 0.01 }, { at: 3, level: 0 }], { length: 4 }), [[0, 1]], 'a sound at or under the threshold moves nothing');
  assert.deepEqual(ducking([], { length: 4 }), [[0, 1]]);
  // Two sounds close together hold one dip, the deeper of the two.
  const pair = ducking([{ at: 1, length: 0.3, level: 0.1 }, { at: 1.2, length: 0.3, level: 0.9 }], { length: 4 });
  near(dB(at(pair, 1.1)), 3.01, 'the first sound alone');
  near(dB(at(pair, 1.5)), 6, 'the louder one over it');
  // An event at the start, and one that runs past the end.
  assert.ok(dB(at(ducking([{ at: 0, length: 0.5 }], { length: 2 }), 0.2)) > 5.9);
  assert.equal(ducking([{ at: 1.9, length: 5 }], { length: 2 }).at(-1)[0], 2);

  for (const [events, opts, message] of [
    [null, { length: 1 }, /^RangeError: ducking: events must be a list of \{ at, length, level \}, got null$/],
    [[], {}, /^RangeError: ducking: length must be seconds above 0, got undefined$/],
    [[], { length: 1, depth: -1 }, /^RangeError: ducking: depth must be dB from 0 to 60, got -1$/],
    [[], { length: 1, threshold: 0 }, /^RangeError: ducking: threshold must be a linear level above 0, got 0$/],
    [[], { length: 1, ratio: 0.5 }, /^RangeError: ducking: ratio must be 1 or more, got 0\.5$/],
    [[], { length: 1, attack: 0 }, /^RangeError: ducking: attack must be seconds above 0, got 0$/],
    [[], { length: 1, release: 0 }, /^RangeError: ducking: release must be seconds above 0, got 0$/],
    [[], { length: 1, lead: -1 }, /^RangeError: ducking: lead must be seconds, 0 or more, got -1$/],
    [[], { length: 1, rate: 5 }, /^RangeError: ducking: rate must be points a second from 10 to 1000, got 5$/],
    [[{ at: -1 }], { length: 1 }, /^RangeError: ducking: event 0 at must be a time in seconds, 0 or later, got -1$/],
    [[{ at: 0, level: -1 }], { length: 1 }, /^RangeError: ducking: event 0 level must be a linear level, 0 or more, got -1$/],
    [[3], { length: 1 }, /^RangeError: ducking: event 0 must be an object of its keys, got 3$/],
  ]) assert.throws(() => ducking(events, opts), message);
});

test('sound bend envelopes reject extreme cents outside [-12000, 12000] instead of overflowing exponential pitch curves', () => {
  const { struck: struckVoice, bowed: bowedVoice, subtractive: subVoice } = require('../core/sound.js');
  const { Context } = fakeAudio();
  const ctx = new Context(2, 48000, 48000);
  const R = rng(7);
  assert.throws(
    () => voice(ctx, R, 'extreme-voice', 0, {
      pitch: 220,
      partials: [[1, 1]],
      strike: { level: 0.5, attack: 0.002, decay: 0.2 },
      tail: { level: 0.2, attack: 0.01, decay: 0.4 },
      bend: [[0, 2e6]],
    }),
    /RangeError: .*cents from -12000 to 12000/,
  );
  assert.throws(
    () => struckVoice(ctx, R, 'extreme-struck', 0, { pitch: 220, bend: [[0, -15000]] }),
    /RangeError: .*cents from -12000 to 12000/,
  );
  assert.throws(
    () => bowedVoice(ctx, R, 'extreme-bowed', 0, { pitch: 220, bend: [[0, 12001]] }),
    /RangeError: .*cents from -12000 to 12000/,
  );
  assert.throws(
    () => subVoice(ctx, R, 'extreme-sub', 0, { pitch: 220, bend: [[0, 50000]] }),
    /RangeError: .*cents from -12000 to 12000/,
  );
});
});
