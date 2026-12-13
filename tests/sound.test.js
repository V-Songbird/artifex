'use strict';

// Summing voices two at a time. A browser may add three or more inputs in
// another order on every render, and floats added in another order round
// differently; two add up the same either way round. The tree must still add
// exactly what one input would: every voice once, through gains at unity.

const test = require('node:test');
const assert = require('node:assert');

const { sumInto } = require('../core/sound.js');
const { fakeAudio } = require('./fake-media.js');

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

// A voice and a room must hold to the same two-input rule inside, take their
// noise from the seed, and end every layer on a fade rather than a cut.

const { voice, room, hertz } = require('../core/sound.js');
const { rng } = require('../core/rand.js');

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

const RATE = 48000;
const arrivals = (record) => {
  const arrive = new Map();
  for (const node of record.nodes) for (const t of node.to) arrive.set(t, (arrive.get(t) || 0) + 1);
  return arrive;
};
const layered = { pitch: 220, partials: [[1, 1], [2.76, 0.5], [5.4, 0.25]], detune: 7, attack: 0.01, hold: 0.2, decay: 1.2,
  strike: { level: 0.4, length: 0.02, colour: 4000 }, tail: { level: 0.1, length: 1 }, level: 0.5, pan: -0.3 };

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

// The film scaffold in the skill is structure only: filled, its cue table puts
// every entry and exit on a whole frame, refuses an element with no exit and a
// sound with no cause on screen, paints each element only while it is on, and
// plays every voice through the room, still two inputs at a time.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadExternal } = require('../tools/piece-input.js');
const { solve } = require('../core/piece.js');
const { drawFrame, renderSound } = require('../core/render.js');

const SCAFFOLD = path.join(__dirname, '..', 'skills', 'artifex', 'film-scaffold.cjs');
const scaffold = (t, fill) => {
  let src = fs.readFileSync(SCAFFOLD, 'utf8');
  for (const [line, value] of Object.entries(fill)) {
    const re = new RegExp(`^const ${line} = .*;$`, 'm');
    assert.match(src, re, `the scaffold lost its ${line} slot`);
    src = src.replace(re, `const ${line} = ${value};`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-scaffold-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'film.cjs'), src);
  return loadExternal('./film.cjs', dir).piece;
};
const surface = (calls) => new Proxy({}, { get: (_o, k) => (k === 'canvas' ? undefined : (...a) => calls.push([k, ...a])) });

test('the film scaffold, empty, draws its ground and builds only its room and its closing fade', async (t) => {
  const piece = scaffold(t, {});
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const calls = [];
  drawFrame(surface(calls), piece, solved, 0.5);
  assert.deepEqual(calls.filter(([k]) => k === 'fillRect'), [['fillRect', 0, 0, 1280, 720]]);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  assert.deepEqual(record.nodes.map((n) => n.kind).sort(), ['convolver', 'gain', 'gain']);
});

test("the film scaffold refuses an ambience past the film's end and fades the film's last 80 ms", async (t) => {
  // The voice at 3.5 s still rings at the end; the fade takes it out.
  const fill = { SOUNDS: "[{ at: 1, cause: 'first', ambience: { length: 3 } }, { at: 3.5, cause: 'first', voice: { pitch: 220, decay: 2 } }]" };
  const piece = scaffold(t, fill);
  const solved = solve(piece);
  assert.equal(solved.stages.error, null, "an ambience may end on the film's last instant");
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  const out = record.nodes.find((n) => n.kind === 'gain' && n.to.some((x) => x.kind === 'destination'));
  assert.ok(out, 'one gain feeds the output');
  assert.deepEqual(out.gain.events, [['setValueAtTime', 1, 4 - 0.08], ['linearRampToValueAtTime', 0, 4]], 'the film ends on an 80 ms fade');
  assert.deepEqual(new Set(record.nodes.filter((n) => n.to.includes(out)).map((n) => n.kind)), new Set(['gain', 'convolver']), 'the dry mix and the room pass through it');
  assert.match(solve(scaffold(t, { SOUNDS: "[{ at: 1.5, cause: 'first', ambience: { length: 3 } }]" })).stages.error.message,
    /the ambience at 1.5 s lasts past the film's end at 4 s/);

  // A looping film plays on past its end, so its seam keeps its level.
  const looping = scaffold(t, fill);
  looping.time = { ...looping.time, loop: true };
  const loopSolved = solve(looping);
  assert.equal(loopSolved.stages.error, null);
  const loopAudio = fakeAudio();
  await renderSound(looping, loopSolved, { OfflineAudioContext: loopAudio.Context });
  const loopOut = loopAudio.record.nodes.find((n) => n.kind === 'gain' && n.to.some((x) => x.kind === 'destination'));
  assert.deepEqual(loopOut.gain.events, [], 'a looping film does not fade at its seam');
});

test('the film scaffold puts entries, exits and sounds on whole frames and refuses what has no exit or cause', async (t) => {
  const fill = {
    SHOTS: "[['one', 2], ['two', 2]]",
    ELEMENTS: "[{ name: 'a', enter: 0.5, exit: 1.5 }, { name: 'b', enter: 1, exit: DUR }]",
    SOUNDS: "[{ at: 0.52, cause: 'a', voice: { pitch: 330, strike: { level: 0.3 } } },"
      + " { at: 2, cause: 'two', voice: { pitch: 55, attack: 1, decay: 1, detune: 8 } },"
      + " { at: 2, cause: 'two', voice: { pitch: 82.5, attack: 1, decay: 1 } }]",
    PAINT: '{ a: (g, s, e, life) => g.fillRect(1, life.u, life.since, 0), b: (g, s, e, life) => g.fillRect(2, life.u, life.since, 0) }',
  };
  const piece = scaffold(t, fill);
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { elements, sounds } = solved.state.cues;
  assert.deepEqual(elements.map((e) => [e.name, e.enter, e.exit]), [['a', 12, 36], ['b', 24, 96]]);
  assert.deepEqual(sounds.map((c) => [c.frame, c.name]), [[12, 'a 12 1'], [48, 'two 48 1'], [48, 'two 48 2']]);

  const painted = (frame) => {
    const calls = [];
    drawFrame(surface(calls), piece, solved, frame / 95);
    return calls.filter(([k, id]) => k === 'fillRect' && id !== 0).map(([, id, u, since]) => [id, u, since]);
  };
  assert.deepEqual(painted(11), []);
  assert.deepEqual(painted(12), [[1, 0, 0]]);
  assert.deepEqual(painted(35), [[1, 1, 23 / 24], [2, 11 / 71, 11 / 24]]);
  assert.deepEqual(painted(36), [[2, 12 / 71, 0.5]], 'a has exited');

  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const starts = record.nodes.filter((n) => n.kind === 'oscillator').map((o) => o.at);
  assert.deepEqual(starts, [0.5, 2, 2, 2]);

  for (const [bad, message] of [
    [{ ELEMENTS: "[{ name: 'a', enter: 0.5 }]" }, /element a has no exit/],
    [{ ELEMENTS: "[{ enter: 0, exit: DUR }]", SOUNDS: "[{ at: 1, voice: { pitch: 330 } }]" }, /^element 0 has no name, got undefined: /],
    [{ ELEMENTS: "[{ name: '', enter: 0, exit: DUR }]", SOUNDS: "[{ at: 1, voice: { pitch: 330 } }]" }, /^element 0 has no name, got "": /],
    [{ ELEMENTS: "[{ name: 'a', enter: 0.5, exit: 9 }]" }, /element a must enter/],
    [{ SOUNDS: "[{ at: 3, cause: 'a', voice: { pitch: 330 } }]" }, /no cause on screen: a/],
  ]) {
    assert.match(solve(scaffold(t, { ...fill, ...bad })).stages.error.message, message);
  }
});

test("the film scaffold ramps a sound row's whole level along its gain keys, and leaves a row without keys as it was", async (t) => {
  const keyed = "{ at: 0, cause: 'first', voice: { pitch: 55, attack: 1, hold: 2, decay: 1 }, gain: [[0.5, 0.2], [2, 1], [3, 0.4]] }";
  const plain = "{ at: 1, cause: 'first', voice: { pitch: 220 } }";
  const piece = scaffold(t, { SOUNDS: `[${keyed}, ${plain}]` });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.sounds.map((c) => c.gain), [[[12, 0.2], [48, 1], [72, 0.4]], undefined]);

  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const [first, second] = record.nodes.filter((n) => n.kind === 'stereoPanner');
  assert.equal(first.to.length, 1, 'the keyed voice reaches the mix through its gain alone');
  const level = first.to[0];
  assert.equal(level.kind, 'gain');
  assert.equal(level.gain.value, 0.2, 'the row holds its first key before it');
  assert.deepEqual(level.gain.events, [['setValueAtTime', 0.2, 0.5], ['linearRampToValueAtTime', 1, 2], ['linearRampToValueAtTime', 0.4, 3]]);
  const send = level.to.find((n) => n.channelCount === 1);
  assert.ok(send, 'the keyed gain feeds the room send');
  assert.equal(level.to.length, 2, 'the keyed gain feeds the dry sum and the send');
  assert.ok(second.to.some((n) => n.channelCount === 1) && !second.to.some((n) => n.gain?.events.length), 'the voice without keys feeds its send straight');

  const tempo = solve(scaffold(t, { SOUNDS: `[${keyed}]`, TEMPO: '{ first: 0.5 }' }));
  assert.deepEqual(tempo.state.cues.sounds[0].gain.map(([f]) => f), [6, 24, 36], 'THE TEMPO retimes the keys');
  assert.equal(solve(scaffold(t, { SOUNDS: "[{ at: 1, cause: 'first', voice: { pitch: 220 }, gain: null }]" })).state.cues.sounds[0].gain, undefined);

  const row = (gain) => `[{ at: 1, cause: 'first', voice: { pitch: 220 }, gain: ${gain} }]`;
  for (const [gain, message] of [
    ['0.5', /^sound 0 has a gain that is not a list of \[seconds, gain\] keys, got 0\.5: /],
    ['[]', /^sound 0 has a gain that is not a list of \[seconds, gain\] keys, got \[\]: /],
    ['[[1, -1]]', /^sound 0 has gain key 0 that is not a \[seconds, gain\] pair .*, got \[1,-1\]: /],
    ['[[-1, 1]]', /^sound 0 has gain key 0 that is not a \[seconds, gain\] pair /],
    ['[[1, 1], , [2, 1]]', /^sound 0 has gain key 1 that is not a \[seconds, gain\] pair .*, got undefined: /],
    ['[[2, 1], [1, 1]]', /^sound 0 has gain keys 0 and 1 at 2 s and 1 s, which are out of order: list the keys in time order, a frame or more apart$/],
    ['[[1, 1], [1.01, 1]]', /^sound 0 has gain keys 0 and 1 at 1 s and 1\.01 s, which land on one frame: move them a frame or more apart$/],
  ]) assert.match(solve(scaffold(t, { SOUNDS: row(gain) })).stages.error?.message ?? 'no refusal', message, `gain: ${gain}`);
});

test('the film scaffold plays a pluck row on its frame, dry and through the room at SEND or its wet, and refuses a pluck it cannot play', async (t) => {
  const piece = scaffold(t, { SOUNDS: "[{ at: 1, cause: 'first', pluck: { pitch: 196, decay: 2, level: 0.3 } }, { at: 2, cause: 'first', pluck: { pitch: 98 }, wet: 0.6, gain: [[2, 1], [3, 0.5]] }]" });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const [near, keyed] = record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.deepEqual([near.at, keyed.at], [1, 2], 'each pluck starts on its frame');
  assert.deepEqual([near.buffer.numberOfChannels, near.buffer.length], [1, Math.ceil(2.08 * RATE)], 'the first rings its decay and the 80 ms fade');
  const sendOf = (n) => n.to.find((x) => x.kind === 'gain' && x.to.some((y) => y.kind === 'convolver' || y.to?.some((z) => z.kind === 'convolver')));
  assert.equal(near.to.length, 2, 'a pluck without keys feeds the dry sum and its send straight');
  assert.equal(sendOf(near).gain.value, 0.25, 'a pluck takes SEND of the room');
  const level = keyed.to[0];
  assert.deepEqual(level.gain.events, [['setValueAtTime', 1, 2], ['linearRampToValueAtTime', 0.5, 3]], 'its gain keys ramp it');
  assert.equal(sendOf(level).gain.value, 0.6, 'a pluck takes its wet when given');

  for (const [sounds, message] of [
    ["[{ at: 1, cause: 'first', pluck: 196 }]", /^sound 0 has a pluck that is not an object, got 196: give its keys, such as \{ pitch: 196 \}$/],
    ["[{ at: 1, cause: 'first', pluck: { pitch: 196 }, voice: { pitch: 220 } }]", /^the sound at 1 s \(first\) has both a pluck and a voice: keep one, or split them into two rows$/],
    ["[{ at: 1, cause: 'first', pluck: { pitch: 196 }, ambience: { length: 1 } }]", /^the sound at 1 s \(first\) has both a pluck and an ambience: keep one, or split them into two rows$/],
    ["[{ at: 1, cause: 'gate', offscreen: { side: 'left', distance: 0.5 }, pluck: { pitch: 196 } }]", /^the sound at 1 s must be a voice with an off-screen side/],
  ]) assert.match(solve(scaffold(t, { SOUNDS: sounds })).stages.error?.message ?? 'no refusal', message, sounds);
});

test('the film scaffold refuses a row name that is not a non-blank string or is repeated, and a null row or hole, by index', async (t) => {
  const sounds = "[{ at: 1, voice: { pitch: 330 } }]";
  const row = "{ name: 'b', enter: 0, exit: DUR }";
  for (const [title, elements, message] of [
    ['a name that is an object', "[{ name: {}, enter: 0, exit: DUR }]", /^element 0 has no name, got /],
    ['a name that is true', "[{ name: true, enter: 0, exit: DUR }]", /^element 0 has no name, got true: /],
    ['a blank name', "[{ name: '  ', enter: 0, exit: DUR }]", /^element 0 has no name, got "  ": /],
    ['a repeated name', `[{ name: 'a', enter: 0, exit: DUR }, ${row}, { name: 'a', enter: 0, exit: DUR }]`, /^element 2 repeats the name "a" of element 0: /],
    ['a repeated name whose shots meet', "[{ name: 'a', enter: 0, exit: DUR, shots: ['first'] }, { name: 'a', enter: 0, exit: DUR, shots: ['first'] }]", /^element 1 repeats the name "a" of element 0: /],
    ['a null row', `[${row}, null]`, /^element 1 is not an object, got null: /],
    ['a list row', `[${row}, ['door', 0, DUR]]`, /^element 1 is not an object, got \["door",0,[^\]]*\]: /],
    ['a hole', `[${row}, ,${row.replace("'b'", "'c'")}]`, /^element 1 is not an object, got undefined: /],
  ]) {
    await t.test(title, () => {
      assert.match(solve(scaffold(t, { ELEMENTS: elements, SOUNDS: sounds })).stages.error.message, message);
    });
  }
});

test('the film scaffold lets two rows of one name pass when no frame shows both, and each lookup finds the one on screen', (t) => {
  // A layer change: a ends its row in front of b on frame 48 and enters a
  // second row of its name behind b on that same frame.
  const piece = scaffold(t, {
    ELEMENTS: "[{ name: 'a', enter: 2, exit: DUR, depth: 2 }, { name: 'b', enter: 0, exit: DUR }, { name: 'a', enter: 0, exit: 2, depth: 0 }]",
    PAINT: "{ a: (g, s, e) => g.fillRect('a', e.depth, 0, 0), b: (g) => g.fillRect('b', 0, 0, 0) }",
    CAMERA: '[{ at: 0, x: 900, y: 360 }]',
    SOUNDS: "[{ at: 1, cause: 'a', voice: { pitch: 330 } }, { at: 3, cause: 'a', voice: { pitch: 330 } }]",
    CONTACTS: "[{ at: 1, cause: 'a', x: 640, y: 360 }, { at: 3, cause: 'a', x: 640, y: 360 }]",
    BEATS: "[{ at: 1, intensity: 0.2, element: 'a', changes: 'shown', knows: 'same' }, { at: 3, intensity: 0.5, element: 'a', changes: 'passes behind', knows: 'same' }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.contacts.map((c) => c.x), [640, 640 - 2 * 260], 'each contact moves at the depth of the row on screen then');
  const painted = (frame) => {
    const calls = [];
    drawFrame(surface(calls), piece, solved, frame / 95);
    return calls.filter(([k, id]) => k === 'fillRect' && id !== 0).map(([, id, depth]) => (id === 'a' ? [id, depth] : [id]));
  };
  assert.deepEqual(painted(24), [['b'], ['a', 0]], 'a is painted in front of b');
  for (const frame of [48, 72]) assert.deepEqual(painted(frame), [['a', 2], ['b']], `a is painted once, behind b, on frame ${frame}`);

  // Spans that meet while no shot shows both rows.
  assert.equal(solve(scaffold(t, { SHOTS: "[['one', 2], ['two', 2]]", ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR, shots: ['one'] }, { name: 'a', enter: 2, exit: DUR }]" })).stages.error, null);
  // Frames 0-49 and 48-96 share frame 48.
  assert.match(solve(scaffold(t, { ELEMENTS: "[{ name: 'a', enter: 0, exit: 2.05 }, { name: 'a', enter: 2, exit: DUR }]" })).stages.error.message,
    /^element 1 repeats the name "a" of element 0: /);
});

test('the film scaffold sizes a standing element from its foot contact below the horizon, and refuses feet on or above it', (t) => {
  const fill = { HORIZON: '300', ELEMENTS: "[{ name: 'near', enter: 0, exit: DUR, foot: 600 }, { name: 'far', enter: 0, exit: DUR, foot: 400, tall: 0.5 }, { name: 'sky', enter: 0, exit: DUR }]" };
  const solved = solve(scaffold(t, fill));
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.elements.map((e) => [e.name, e.height]), [['near', 300], ['far', 50], ['sky', undefined]]);
  for (const [bad, message] of [
    [{ ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR, foot: 300 }]" }, /element a stands with its feet at 300, on or above the horizon at 300, so it floats/],
    [{ ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR, foot: 200 }]" }, /element a stands with its feet at 200, on or above the horizon/],
    [{ HORIZON: 'null' }, /element near stands at a foot, but HORIZON is not set/],
    [{ ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR, foot: 'low' }]" }, /element a has a foot that is not a finite design y, got "low"/],
    [{ ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR, tall: 2 }]" }, /element a has a foot that is not a finite design y, got undefined/],
    [{ ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR, foot: 600, tall: 0 }]" }, /element a has a tall that is not a positive finite number, got 0/],
  ]) assert.match(solve(scaffold(t, { ...fill, ...bad })).stages.error.message, message);
});

test('the film scaffold refuses a HORIZON that is set but not a finite number whatever the rows', (t) => {
  for (const [horizon, shownAs] of [["'300'", '"300"'], ['NaN', 'NaN'], ['Infinity', 'Infinity'], ['true', 'true']]) {
    for (const elements of ['[]', "[{ name: 'sky', enter: 0, exit: DUR }]", "[{ name: 'near', enter: 0, exit: DUR, foot: 600 }]"]) {
      const error = solve(scaffold(t, { HORIZON: horizon, ELEMENTS: elements })).stages.error;
      assert.equal(error?.message, `HORIZON is not a finite design y, got ${shownAs}: give the horizon's design y as a number, such as 300, or null to leave it out`, `HORIZON = ${horizon} with ELEMENTS = ${elements}`);
    }
  }
  assert.equal(solve(scaffold(t, { HORIZON: '300', ELEMENTS: "[{ name: 'sky', enter: 0, exit: DUR }]" })).stages.error, null);
});

// The scaffold's camera track and element depth, read from the transforms a
// stand-in surface records: for every fillRect, the zoom and the design point
// that lands at the frame's centre (640, 360).
const framed = (piece, solved, frame) => {
  const calls = [];
  drawFrame(surface(calls), piece, solved, frame / 95);
  const stack = [];
  let m = { z: 1, ox: 0, oy: 0 };
  const out = [];
  for (const [k, ...a] of calls) {
    if (k === 'save') stack.push(m);
    else if (k === 'restore') m = stack.pop();
    else if (k === 'translate') m = { ...m, ox: m.ox + m.z * a[0], oy: m.oy + m.z * a[1] };
    else if (k === 'scale') { assert.equal(a[0], a[1], 'the view scales both axes alike'); m = { ...m, z: m.z * a[0] }; }
    else if (k === 'fillRect') out.push([a[0], m.z, (640 - m.ox) / m.z, (360 - m.oy) / m.z]);
  }
  return out;
};
const near = (actual, expected, what) => {
  assert.equal(actual.length, expected.length, what);
  actual.forEach((row, i) => row.forEach((v, j) => assert.ok(
    typeof v === 'string' ? v === expected[i][j] : Math.abs(v - expected[i][j]) < 1e-9, `${what}: got ${JSON.stringify(actual)}`)));
};

test('the film scaffold moves its camera rest to rest between keys, cuts on two keys at one second, and offsets each element by its depth', (t) => {
  const piece = scaffold(t, {
    ELEMENTS: "[{ name: 'sky', enter: 0, exit: DUR, depth: 0 }, { name: 'mid', enter: 0, exit: DUR }, { name: 'near', enter: 0, exit: DUR, depth: 2 }]",
    CAMERA: '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 840, y: 260, zoom: 4 },'
      + ' { at: 3, x: 1000, y: 300, zoom: 2 }, { at: 3, x: 100, y: 100, zoom: 0.5 }]',
    PAINT: "{ sky: (g) => g.fillRect('sky'), mid: (g) => g.fillRect('mid'), near: (g) => g.fillRect('near') }",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.camera.map((k) => k.frame), [24, 48, 72, 72]);
  // The ground is drawn untransformed; each element at the view's zoom, its
  // centre moved from the design box's by the view's travel times its depth.
  const at = (x, y, zoom) => [[0, 1, 640, 360],
    ...[['sky', 0], ['mid', 1], ['near', 2]].map(([name, d]) => [name, zoom, 640 + (x - 640) * d, 360 + (y - 360) * d])];
  near(framed(piece, solved, 0), at(640, 360, 1), 'before the first key the view holds on it');
  near(framed(piece, solved, 24), at(640, 360, 1), 'the first key');
  // Midway the zoom is the geometric mean; a key that pans and zooms moves x and y by the share of
  // the change in 1 / zoom, (1 - 1 / 2) / (1 - 1 / 4) = 2 / 3 of the way.
  near(framed(piece, solved, 36), at(640 + 200 * 2 / 3, 360 - 100 * 2 / 3, 2), 'midway the zoom is the geometric mean and the place 2 / 3 there');
  near(framed(piece, solved, 48), at(840, 260, 4), 'the second key, at rest');
  const landing = framed(piece, solved, 71).find(([name]) => name === 'mid');
  assert.ok(Math.abs(landing[2] - 1000) < 5 && Math.abs(landing[1] - 2) < 0.05, `the frame before the cut nears the first key at 3 s: ${landing}`);
  near(framed(piece, solved, 72), at(100, 100, 0.5), 'the cut lands on the second key at 3 s');
  near(framed(piece, solved, 95), at(100, 100, 0.5), 'after the last key the view holds on it');
});

test('the film scaffold keeps the target of a key that pans and zooms deep in frame, and moves a key that only pans or only zooms evenly', (t) => {
  const { ease, span } = require('../core/time.js');
  const views = (camera) => {
    const solved = solve(scaffold(t, { CAMERA: camera }));
    assert.equal(solved.stages.error, null, camera);
    return solved.state.cues.views;
  };
  // From the design box at scale 1 onto a target at (1100, 150) at scale 200, by zoom or by dolly
  // (the subject's plane scales by zoom * dolly): the target starts on screen, so each frame
  // between shows it, on its straight path to the centre.
  for (const deep of ['zoom', 'dolly']) {
    const target = views(`[{ at: 1, x: 640, y: 360 }, { at: 3, x: 1100, y: 150, ${deep}: 200 }]`).slice(24, 73)
      .map((v) => [640 + v.zoom * v.dolly * (1100 - v.x), 360 + v.zoom * v.dolly * (150 - v.y)]);
    assert.equal(target.filter(([x, y]) => x >= 0 && x <= 1280 && y >= 0 && y <= 720).length, 49, `by ${deep}, the target in frame on each of the 49 frames: ${target.find(([x, y]) => !(x >= 0 && x <= 1280 && y >= 0 && y <= 720))}`);
    assert.equal(target.filter(([x, y], i) => i > 0 && (Math.abs(x - 640) > Math.abs(target[i - 1][0] - 640) + 1e-9
      || Math.abs((y - 360) * 460 + (x - 640) * 210) > 1e-6)).length, 0, `by ${deep}, the target moves on one line, never away from the centre`);
    near([target[0], target[48]], [[1100, 150], [640, 360]], `by ${deep}, it starts where the first key shows it and lands at the centre`);
  }
  // A key that only pans, only zooms or only dollies moves evenly, as before; so does a pan through
  // a dolly-zoom, whose zoom * dolly holds only up to rounding (0.7 * 3 is not 2.1 * 1 in floats).
  const even = (camera, a, b) => views(camera).slice(24, 73).forEach((v, i) => {
    const u = ease.inOut(span(24, 72, 24 + i));
    near([[v.x, v.y, v.zoom, v.dolly]], [[a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.zoom * (b.zoom / a.zoom) ** u, a.dolly * (b.dolly / a.dolly) ** u]], `${camera} at frame ${24 + i}`);
  });
  even('[{ at: 1, x: 640, y: 360, zoom: 2 }, { at: 3, x: 900, y: 200, zoom: 2 }]', { x: 640, y: 360, zoom: 2, dolly: 1 }, { x: 900, y: 200, zoom: 2, dolly: 1 });
  even('[{ at: 1, x: 700, y: 300, zoom: 1 }, { at: 3, x: 700, y: 300, zoom: 200 }]', { x: 700, y: 300, zoom: 1, dolly: 1 }, { x: 700, y: 300, zoom: 200, dolly: 1 });
  even('[{ at: 1, x: 700, y: 300, dolly: 1 }, { at: 3, x: 700, y: 300, dolly: 1.5 }]', { x: 700, y: 300, zoom: 1, dolly: 1 }, { x: 700, y: 300, zoom: 1, dolly: 1.5 });
  even('[{ at: 1, x: 640, y: 360, zoom: 0.7, dolly: 3 }, { at: 3, x: 900, y: 200, zoom: 2.1, dolly: 1 }]', { x: 640, y: 360, zoom: 0.7, dolly: 3 }, { x: 900, y: 200, zoom: 2.1, dolly: 1 });
  even('[{ at: 1, x: 640, y: 360, zoom: 0.1, dolly: 3 }, { at: 3, x: 900, y: 200, zoom: 0.3, dolly: 1 }]', { x: 640, y: 360, zoom: 0.1, dolly: 3 }, { x: 900, y: 200, zoom: 0.3, dolly: 1 });
});

test('the film scaffold dollies by scaling each element by dolly to the power of its depth, so a near element grows more than a far one', (t) => {
  const piece = scaffold(t, {
    ELEMENTS: "[{ name: 'sky', enter: 0, exit: DUR, depth: 0 }, { name: 'mid', enter: 0, exit: DUR }, { name: 'near', enter: 0, exit: DUR, depth: 2 }]",
    CAMERA: '[{ at: 1, x: 640, y: 360, dolly: 1 }, { at: 3, x: 640, y: 360, dolly: 1.5 }]',
    PAINT: "{ sky: (g) => g.fillRect('sky'), mid: (g) => g.fillRect('mid'), near: (g) => g.fillRect('near') }",
    CONTACTS: "[{ at: 3, cause: 'near', x: 740, y: 400 }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const at = (scales) => [[0, 1, 640, 360], ...['sky', 'mid', 'near'].map((name, i) => [name, scales[i], 640, 360])];
  near(framed(piece, solved, 24), at([1, 1, 1]), 'before the push-in nothing grows');
  const end = framed(piece, solved, 72);
  near(end, at([1, 1.5, 2.25]), 'at the last key depth 0 holds, depth 1 grows by the dolly and depth 2 by its square');
  const [, sky, mid, nearer] = end.map((row) => row[1]);
  assert.ok(nearer > mid && mid > sky && sky === 1, `a near element grows more than a far one: ${[sky, mid, nearer]}`);
  const { views, contacts } = solved.state.cues;
  assert.equal(views[48].zoom, 1, 'the dolly leaves the zoom alone');
  near(framed(piece, solved, 48).slice(1).map(([name, scale]) => [name, scale]),
    [['sky', 1], ['mid', views[48].dolly], ['near', views[48].dolly ** 2]], 'mid-move each element is scaled by the view\'s dolly to its depth');
  assert.ok(Math.abs(views[72].dolly - 1.5) < 1e-9, 'cues.views carries the dolly');
  near([[contacts[0].x, contacts[0].y]], [[640 + 2.25 * 100, 360 + 2.25 * 40]], 'a contact lands where its cause is drawn, at its depth');

  for (const dolly of ['0', '-1', 'NaN', 'Infinity', 'null', "'big'"]) {
    const error = solve(scaffold(t, { CAMERA: `[{ at: 1, dolly: ${dolly} }]` })).stages.error;
    assert.match(error?.message ?? '', /^camera key 0 has a dolly that is not a positive finite number, got .*: give the scale of the subject's plane, such as 1\.2$/, dolly);
  }
});

test('the film scaffold keeps the view draw shows on every frame in cues.views, with cut: true on each cut of the framing and key: true on each camera key', (t) => {
  const piece = scaffold(t, {
    SHOTS: "[['one', 2], ['two', 2]]",
    ELEMENTS: "[{ name: 'sky', enter: 0, exit: DUR, depth: 0 }, { name: 'mid', enter: 0, exit: DUR }, { name: 'near', enter: 0, exit: DUR, depth: 2 }]",
    CAMERA: '[{ at: 1, x: 640, y: 360, zoom: 1 }, { at: 2, x: 840, y: 260, zoom: 4 },'
      + ' { at: 3, x: 1000, y: 300, zoom: 2 }, { at: 3, x: 100, y: 100, zoom: 0.5 }]',
    PAINT: "{ sky: (g) => g.fillRect('sky'), mid: (g) => g.fillRect('mid'), near: (g) => g.fillRect('near') }",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { views } = solved.state.cues;
  assert.equal(views.length, 96);
  for (const f of [0, 24, 36, 48, 71, 72, 95]) {
    const [, zoom, x, y] = framed(piece, solved, f).find(([name]) => name === 'mid');
    near([[views[f].x, views[f].y, views[f].zoom]], [[x, y, zoom]], `frame ${f}'s view is the one draw shows`);
  }
  near([[views[36].x, views[36].y, views[36].zoom]], [[640 + 200 * 2 / 3, 360 - 100 * 2 / 3, 2]], 'midway between keys');
  assert.equal(views[48].cut, undefined, 'the cut into two leaves the camera path alone: cues.shots holds it');
  assert.equal(views[72].cut, true, 'the camera cut');
  assert.equal(views.filter((v) => 'cut' in v).length, 1, 'no other frame cuts');
  assert.deepEqual(views.flatMap((v, f) => ('key' in v ? [[f, v.key]] : [])), [[24, true], [48, true], [72, true]], 'key: true on each camera key\'s frame and no other');

  const empty = solve(scaffold(t, {})).state.cues.views;
  assert.equal(empty.filter((v) => v.x === 640 && v.y === 360 && v.zoom === 1 && !('cut' in v) && !('key' in v)).length, 96, 'empty, the view holds on the design box');
});

test('the film scaffold refuses camera keys out of order, past the film, without a finite place or a zoom above 0, and a depth that is not finite', (t) => {
  const camera = (keys) => solve(scaffold(t, { CAMERA: keys })).stages.error;
  assert.equal(camera('[{ at: 0, x: 0, y: 0, zoom: 1 }, { at: 4, zoom: 0.1 }]'), null, 'keys from the first frame to the last are taken');
  for (const [keys, i] of [
    ['[{ at: 2 }, { at: 1 }]', 1],
    ['[{ at: 4.1 }]', 0],
    ['[{ at: -0.1 }]', 0],
    ['[{ at: 1, x: Infinity }]', 0],
    ['[{ at: 1, y: NaN }]', 0],
    ['[{ at: 1, zoom: 0 }]', 0],
    ['[{ at: 1, zoom: -2 }]', 0],
  ]) {
    const error = camera(keys);
    assert.ok(error, `${keys} is refused`);
    assert.match(error.message, new RegExp(`^camera key ${i} must come at or after the one before it, by 4 s, with a finite place and a zoom above 0$`), keys);
  }
  for (const depth of ["'far'", 'NaN', 'Infinity']) {
    assert.match(solve(scaffold(t, { ELEMENTS: `[{ name: 'a', enter: 0, exit: 1, depth: ${depth} }]` })).stages.error.message,
      /^element a has a depth that is not a finite number$/, depth);
  }
});

// The beats and the eye across cuts are planning checks: the build refuses a
// plan that breaks them, before anything is drawn.
test('the film scaffold puts each beat on its frame, finds the peak, and refuses a beat out of order, without an intensity or a changed state, or with an unknown knowledge', (t) => {
  const ELEMENTS = "[{ name: 'a', enter: 0, exit: DUR }]";
  const beats = (b, more = {}) => solve(scaffold(t, { ELEMENTS, BEATS: b, ...more })).stages.error;
  const piece = scaffold(t, {
    ELEMENTS,
    BEATS: "[{ at: 0.5, intensity: 0.2, element: 'a', changes: 'whole', knows: 'same' }, { at: 2, intensity: 1, element: 'a', changes: 'broken', knows: 'more' }, { at: 3.5, intensity: 0.4, element: 'a', changes: 'still' }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.beats.map((b) => b.frame), [12, 48, 84]);
  assert.equal(solved.state.cues.peak, 48, 'the peak is the most intense beat');
  assert.equal(solve(scaffold(t, {})).state.cues.peak, null, 'no beats, no peak');
  assert.equal(beats("[{ at: 0, intensity: 0, element: 'a', changes: 'a' }, { at: 4, intensity: 1, element: 'a', changes: 'b' }]"), null, 'beats on the first and last frames are taken');
  for (const [b, message] of [
    ["[{ at: 2, intensity: 0.5, element: 'a', changes: 'a' }, { at: 1, intensity: 0.5, element: 'a', changes: 'b' }]", /^beat 1 must come at or after the one before it, by 4 s$/],
    ["[{ at: 4.1, intensity: 0.5, changes: 'a' }]", /^beat 0 must come/],
    ["[{ at: 1, changes: 'a' }]", /^beat 0 at 1 s needs an intensity from 0 to 1$/],
    ["[{ at: 1, intensity: 1.2, changes: 'a' }]", /needs an intensity/],
    ["[{ at: 1, intensity: NaN, changes: 'a' }]", /needs an intensity/],
    ["[{ at: 1, intensity: 0.5 }]", /^beat 0 at 1 s changes no state/],
    ["[{ at: 1, intensity: 0.5, changes: '  ' }]", /changes no state/],
    ["[{ at: 1, intensity: 0.5, element: 'a', changes: 'a', knows: 'all' }]", /the viewer knows 'less', 'same' or 'more'/],
  ]) {
    const error = beats(b);
    assert.ok(error, `${b} is refused`);
    assert.match(error.message, message, b);
  }
});

test('the film scaffold answers every question a beat asks except the one left open, and refuses what rises without rising', (t) => {
  const run = (b, open = 'null', lint = 'true') => solve(scaffold(t, { ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR }]", BEATS: b, LEFT_OPEN: open, LINT: lint }));
  const beats = (b, open = 'null') => run(b, open).stages.error;
  const q = (at, extra) => `{ at: ${at}, intensity: 0.5, element: 'a', changes: 'x', ${extra} }`;
  assert.equal(beats(`[${q(1, "asks: 'who?'")}, ${q(2, "answers: 'who?'")}]`), null);
  assert.equal(beats(`[${q(1, "asks: ['who?', 'why?']")}, ${q(2, "answers: 'who?'")}]`, "'why?'"), null, 'the question left open stays open');
  assert.equal(beats(`[${q(1, 'rise: 1')}, ${q(2, '')}, ${q(3, 'rise: 4')}]`), null, 'a beat may give no rise');
  // By default (LINT = false), creative/story rules never block solve and record diagnostics quietly, while NaN rise still throws.
  const quiet = run(`[${q(1, "asks: 'who?', rise: 3")}, ${q(2, 'rise: 1')}]`, 'null', 'false');
  assert.equal(quiet.stages.error, null, 'default LINT = false does not block creative choices');
  assert.equal(quiet.state.cues.diagnostics.length, 2);
  assert.match(run(`[${q(1, 'rise: NaN')}]`, 'null', 'false').stages.error?.message ?? '', /^beat 0 at 1 s has a rise that is not a finite number, got NaN$/);
  for (const [b, open, message] of [
    [`[${q(1, "asks: 'who?'")}]`, 'null', /^no beats? answers: who\?$/],
    [`[${q(1, "asks: 'who?'")}, ${q(2, "answers: 'why?'")}]`, 'null', /^beat 1 at 2 s answers a question no earlier beat asks: why\?$/],
    [`[${q(1, "answers: 'who?'")}, ${q(2, "asks: 'who?'")}]`, 'null', /^beat 0 at 1 s answers a question no earlier beat asks: who\?$/],
    [`[${q(1, "asks: 'who?'")}]`, "'why?'", /^no beat asks the question left open: why\?$/],
    [`[${q(1, "asks: 'who?'")}, ${q(2, "answers: 'who?'")}]`, "'who?'", /^beat 1 at 2 s answers the question left open: who\?$/],
    [`[${q(1, 'rise: 3')}, ${q(2, 'rise: 3')}]`, 'null', /^beat 1 at 2 s does not raise what rises: 3 after 3$/],
    [`[${q(1, 'rise: 3')}, ${q(2, 'rise: 1')}]`, 'null', /does not raise what rises: 1 after 3/],
    [`[${q(1, 'rise: NaN')}]`, 'null', /^beat 0 at 1 s has a rise that is not a finite number, got NaN$/],
  ]) {
    const error = beats(b, open);
    assert.ok(error, `${b} with ${open} left open is refused`);
    assert.match(error.message, message, b);
  }
});

// A cue table of poses lets the thing a beat turns on vanish from a shot, or
// change off screen, with every entry and exit check passing: each beat names
// the row whose state it changes, and that row is seen in the shot playing then.
test('the film scaffold refuses a beat that names no row of the cue table, or changes one off screen, and shows a row only in the shots it lists', async (t) => {
  const SHOTS = "[['wide', 2], ['close', 1], ['last', 1]]";
  const POSES = "{ name: 'sit', enter: 0, exit: 2 }, { name: 'reach', enter: 2, exit: DUR }";
  const beat = "[{ at: 3.5, intensity: 1, element: 'thing', changes: 'moved to the other side' }]";
  const error = (fill) => solve(scaffold(t, { SHOTS, BEATS: beat, ...fill })).stages.error;
  const refused = async (name, elements, message, more = {}) => t.test(name, () => {
    const e = error({ ELEMENTS: `[${elements}]`, ...more });
    assert.ok(e, `${elements} is refused`);
    assert.match(e.message, message);
  });
  await refused('a beat on a thing the table has no row for', POSES,
    /^beat 0 at 3\.5 s names no element of the cue table whose state it changes: thing$/);
  await refused('a beat that names no element at all', POSES,
    /^beat 0 at 1 s names no element of the cue table whose state it changes: undefined$/, { BEATS: "[{ at: 1, intensity: 1, changes: 'x' }]" });
  await refused('a change after its row has exited', `${POSES}, { name: 'thing', enter: 0, exit: 3 }`,
    /^beat 0 at 3\.5 s changes thing off screen: it is not seen in last, the shot playing then$/);
  await refused('a change in a shot its row does not list', `${POSES}, { name: 'thing', enter: 0, exit: DUR, shots: ['wide', 'close'] }`,
    /changes thing off screen: it is not seen in last/);
  await refused('a row that lists a shot playing outside its entry and exit', `{ name: 'thing', enter: 0, exit: 2, shots: ['wide', 'last'] }`,
    /^element thing lists a shot that does not play between its entry and exit: last$/, { BEATS: '[]' });
  await refused('a row that lists a shot the film does not have', `{ name: 'thing', enter: 0, exit: DUR, shots: ['wide', 'middle'] }`,
    /^element thing lists a shot that does not play between its entry and exit: middle$/, { BEATS: '[]' });
  await refused('a row whose shots list is empty', `{ name: 'thing', enter: 0, exit: DUR, shots: [] }`,
    /^element thing lists no shots, so it is never drawn: name its shots, or leave the list out to show it in every shot$/, { BEATS: '[]' });
  for (const [given, got] of [["'wide'", '"wide"'], ["''", '""'], ['2', '2'], ["{ name: 'wide' }", '{"name":"wide"}'], ['null', 'null']]) {
    await refused(`a row whose shots is ${given}, not a list`, `{ name: 'thing', enter: 0, exit: DUR, shots: ${given} }`,
      new RegExp(`^element thing's shots is not a list of shot names, got ${got.replace(/[{}]/g, '\\$&')}: put its shot names in a list, such as \\['first'\\], or leave the list out to show it in every shot$`), { BEATS: '[]' });
  }
  for (const [given, got] of [["'wide'", '"wide"'], ["''", '""'], ['0', '0'], ['2', '2'], ["{ name: 'wide' }", '{"name":"wide"}'], ['null', 'null']]) {
    await refused(`a state whose shots is ${given}, not a list`, `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide'] }, { shots: ${given} }] }`,
      new RegExp(`^element thing's state 1 shots is not a list of shot names, got ${got.replace(/[{}]/g, '\\$&')}: put the state's shot names in a list, such as \\['first'\\]$`), { BEATS: '[]' });
  }
  const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [given, got] of [["'wide'", '"wide"'], ['0', '0'], ["{ shots: ['wide'] }", '{"shots":["wide"]}'], ['null', 'null']]) {
    await refused(`a row whose states is ${given}, not a list`, `{ name: 'thing', enter: 0, exit: DUR, states: ${given} }`,
      new RegExp(`^element thing's states is not a list of states, got ${literal(got)}: ${literal("put its states in a list, such as [{ shots: ['first'] }], or leave the list out")}$`), { BEATS: '[]' });
  }
  for (const [given, got] of [['null', 'null'], ["'wide'", '"wide"'], ["['wide']", '["wide"]']]) {
    await refused(`a state that is ${given}, not an object`, `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide'] }, ${given}] }`,
      new RegExp(`^element thing's state 1 is not an object, got ${literal(got)}: ${literal("write each state as an object, such as { shots: ['first'], signs: ['whole'] }")}$`), { BEATS: '[]' });
  }
  await refused('a state whose shots list is empty', `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide'] }, { shots: [] }] }`,
    /^element thing's state 1 lists no shots, so it is never shown: name the shots that show it$/, { BEATS: '[]' });
  await refused('a state with no shots key', `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide'] }, { signs: ['whole'] }] }`,
    /^element thing's state 1 has no shots, so it is never shown: name the shots that show it$/, { BEATS: '[]' });
  await refused('a hole in the states list', `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide'] }, , { shots: ['close'] }] }`,
    /^element thing's state 1 is not an object, got undefined: /, { BEATS: '[]' });
  await refused('a symbol named as a row shot', `{ name: 'thing', enter: 0, exit: DUR, shots: [Symbol('x')] }`,
    /^element thing lists a shot that does not play between its entry and exit: Symbol\(x\)$/, { BEATS: '[]' });
  await refused('a symbol named as a state shot', `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: [Symbol('x')] }] }`,
    /^element thing's state 0 names a shot the film does not have: Symbol\(x\)$/, { BEATS: '[]' });
  await refused('a hole in a row\'s shots list', `{ name: 'thing', enter: 0, exit: DUR, shots: ['wide', , 'close'] }`,
    /^element thing's shots list has a hole at 1, which names no shot: /, { BEATS: '[]' });
  await refused('a symbol as a row\'s name, with no exit', `{ name: Symbol('x'), enter: 0 }`,
    /^element Symbol\(x\) has no exit$/, { BEATS: '[]' });
  await refused('a symbol as a row\'s name, with an empty shots list', `{ name: Symbol('x'), enter: 0, exit: DUR, shots: [] }`,
    /^element Symbol\(x\) lists no shots, /, { BEATS: '[]' });
  await refused('a symbol as a state\'s row name', `{ name: Symbol('x'), enter: 0, exit: DUR, states: [{}] }`,
    /^element Symbol\(x\)'s state 0 has no shots, /, { BEATS: '[]' });
  await refused('a symbol as the shot of a focus row', `{ name: 'thing', enter: 0, exit: DUR }`,
    /^the focus for Symbol\(x\) names no shot$/, { BEATS: '[]', FOCUS: "[{ shot: Symbol('x'), in: [0, 0], out: [0, 0] }]" });
  await refused('two camera keys at one second on frame 0', `{ name: 'thing', enter: 0, exit: DUR }`,
    /^camera keys 0 and 1 land on one frame, got 0 s and 0 s on frame 0: no cut is counted on frame 0, so only one of them shows; /, { BEATS: '[]', CAMERA: '[{ at: 0, x: 100 }, { at: 0, x: 200 }]' });
  await refused('a symbol as the element a beat names', `{ name: 'thing', enter: 0, exit: DUR }`,
    /^beat 0 at 1 s names no element of the cue table whose state it changes: Symbol\(x\)$/, { BEATS: "[{ at: 1, intensity: 0.5, changes: 'x', element: Symbol('x') }]" });
  await refused('a symbol as the element a beat changes off screen', `{ name: Symbol.iterator, enter: 0, exit: 1 }`,
    /^beat 0 at 3 s changes Symbol\(Symbol\.iterator\) off screen: /, { BEATS: "[{ at: 3, intensity: 0.5, changes: 'x', element: Symbol.iterator }]" });
  await refused('a hole in a state\'s shots list', `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide', , 'close'] }] }`,
    /^element thing's state 0 shots list has a hole at 1, which names no shot: /, { BEATS: '[]' });
  const sym = `{ name: 'thing', enter: 0, exit: DUR }`;
  const voice = '{ pitch: 220 }';
  await refused('a symbol as the cause of a sound with no voice or ambience', sym,
    /^the sound at 1 s \(Symbol\(x\)\) has no sound spec: give one of /, { BEATS: '[]', SOUNDS: "[{ at: 1, cause: Symbol('x') }]" });
  await refused('a symbol as the role of a sound', sym,
    /^the sound at 1 s takes a role of 'music' or 'sting', or none, got Symbol\(r\)$/, { BEATS: '[]', SOUNDS: `[{ at: 1, cause: 'thing', voice: ${voice}, role: Symbol('r') }]` });
  await refused('a symbol as the second of a sound with no voice or ambience', sym,
    /^sound 0 has an at that is not a finite number of seconds, got Symbol\(t\): /, { BEATS: '[]', SOUNDS: "[{ at: Symbol('t'), cause: 'thing' }]" });
  await refused('NaN as the second of a sound, printed as written and not as null', sym,
    /^sound 0 has an at that is not a finite number of seconds, got NaN: /, { BEATS: '[]', SOUNDS: "[{ at: NaN, cause: 'thing' }]" });
  await refused('a symbol as the second of a sound with a bad role', sym,
    /^sound 0 has an at that is not a finite number of seconds, got Symbol\(t\): /, { BEATS: '[]', SOUNDS: `[{ at: Symbol('t'), cause: 'thing', voice: ${voice}, role: 'score' }]` });
  await refused('a symbol as the rise of a beat', sym,
    /^beat 0 at 1 s has a rise that is not a finite number, got Symbol\(r\)$/, { BEATS: "[{ at: 1, intensity: 0.5, element: 'thing', changes: 'x', rise: Symbol('r') }]" });
  await refused('a symbol as the cause of a sound declared off screen while it is on screen', `{ name: Symbol.iterator, enter: 0, exit: DUR }`,
    /^the sound at 1 s declares its cause off screen, but Symbol\(Symbol\.iterator\) is on screen then$/,
    { BEATS: '[]', SOUNDS: `[{ at: 1, cause: Symbol.iterator, voice: ${voice}, offscreen: { side: 'left', distance: 0.5 } }]` });
  await refused('a symbol as the cause of a sound that is not on screen', sym,
    /^the sound at 1 s has no cause on screen: Symbol\(x\)$/, { BEATS: '[]', SOUNDS: `[{ at: 1, cause: Symbol('x'), voice: ${voice} }]` });
  await refused('a symbol as the cause of a contact that is not on screen', sym,
    /^the contact at 1 s has no cause on screen: Symbol\(x\)$/, { BEATS: '[]', CONTACTS: "[{ at: 1, cause: Symbol('x'), x: 10, y: 10 }]" });
  await refused('a symbol as the question a beat answers that no beat asks', sym,
    /^beat 0 at 1 s answers a question no earlier beat asks: Symbol\(q\)$/, { LINT: 'true', BEATS: "[{ at: 1, intensity: 0.5, element: 'thing', changes: 'x', answers: Symbol('q') }]" });
  await refused('a symbol as the question a beat answers that is left open', sym,
    /^beat 1 at 1\.5 s answers the question left open: Symbol\(q\)$/, { LINT: 'true', BEATS: "[{ at: 1, intensity: 0.5, element: 'thing', changes: 'x', asks: Symbol.for('q') }, { at: 2, intensity: 0.5, element: 'thing', changes: 'x', answers: Symbol.for('q') }]".replace('at: 2', 'at: 1.5'), LEFT_OPEN: "Symbol.for('q')" });
  await refused('a symbol as the question left open that no beat asks', sym,
    /^no beat asks the question left open: Symbol\(q\)$/, { LINT: 'true', BEATS: '[]', LEFT_OPEN: "Symbol('q')" });
  await refused('a symbol as a question no beat answers', sym,
    /^no beat answers: Symbol\(q\)$/, { LINT: 'true', BEATS: "[{ at: 1, intensity: 0.5, element: 'thing', changes: 'x', asks: Symbol('q') }]" });
  await t.test('a symbol as the cause of music and of a sound it is not quieter than', (s) => {
    const warn = s.mock.method(console, 'warn', () => {});
    const e = error({ ELEMENTS: `[{ name: Symbol.iterator, enter: 0, exit: DUR }]`, BEATS: '[]',
      SOUNDS: `[{ at: 1, cause: Symbol.iterator, voice: { pitch: 220, level: 1 }, role: 'music' }, { at: 1, cause: Symbol.iterator, voice: { pitch: 330, level: 0.1 } }]` });
    assert.equal(e, null);
    assert.deepEqual(warn.mock.calls.map((c) => c.arguments[0]),
      ['warning: the music at 1 s (Symbol(Symbol.iterator)) is not quieter than the sound at 1 s (Symbol(Symbol.iterator)) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after']);
  });
  // The given value is printed whatever it is: a function, a BigInt, a symbol or a cyclic object.
  const cyclic = '(() => { const o = {}; o.o = o; return o; })()';
  for (const [where, given, got] of [
    ['shots', '() => 1', 'a function'], ['shots', '1n', '1n'], ['states', "Symbol('x')", 'Symbol(x)'], ['states', cyclic, 'an object that cannot be printed'],
    ['state 0 shots', '1n', '1n'],
  ]) {
    const row = where === 'state 0 shots' ? `states: [{ shots: ${given} }]` : `${where}: ${given}`;
    await refused(`a row whose ${where} is ${given}, printed without throwing`, `{ name: 'thing', enter: 0, exit: DUR, ${row} }`,
      new RegExp(`^element thing's ${where} is not a list of (shot names|states), got ${literal(got)}: `), { BEATS: '[]' });
  }
  await refused('a state that names a shot the film does not have', `{ name: 'thing', enter: 0, exit: DUR, states: [{ shots: ['wide'] }, { shots: ['close', 'lats'] }] }`,
    /^element thing's state 1 names a shot the film does not have: lats$/, { BEATS: '[]' });
  await refused('a state that names a shot playing outside its row\'s entry and exit', `{ name: 'thing', enter: 0, exit: 3, states: [{ shots: ['wide'] }, { shots: ['last'] }] }`,
    /^element thing's state 1 names a shot that does not play between its entry and exit: last$/, { BEATS: '[]' });
  await refused('a state that names a shot inside its row\'s entry and exit that the row\'s shots list leaves out', `{ name: 'thing', enter: 0, exit: DUR, shots: ['wide', 'last'], states: [{ shots: ['wide'] }, { shots: ['close'] }] }`,
    /^element thing's state 1 names a shot that the row's shots list leaves out: close$/, { BEATS: '[]' });
  await refused('a sound whose cause is not seen in the shot playing then', `{ name: 'thing', enter: 0, exit: DUR, shots: ['wide', 'last'] }`,
    /^the sound at 2\.5 s has no cause on screen: thing$/, { BEATS: '[]', SOUNDS: "[{ at: 2.5, cause: 'thing', voice: { pitch: 220 } }]" });

  await t.test('a change seen in the shot playing then, and a row painted only in its shots', () => {
    const piece = scaffold(t, {
      SHOTS,
      BEATS: beat,
      ELEMENTS: "[{ name: 'thing', enter: 0, exit: DUR, shots: ['wide', 'last'], states: [{ shots: ['wide'] }, { shots: ['last'] }] }]",
      PAINT: "{ thing: (g) => g.fillRect('thing') }",
    });
    const solved = solve(piece);
    assert.equal(solved.stages.error, null);
    const painted = (frame) => {
      const calls = [];
      drawFrame(surface(calls), piece, solved, frame / 95);
      return calls.filter(([k, id]) => k === 'fillRect' && id === 'thing').length;
    };
    assert.deepEqual([47, 48, 71, 72, 95].map(painted), [1, 0, 0, 1, 1], 'thing is painted in wide and last, not in close');
  });
});

test('the film scaffold keeps the eye within a third of the frame across a cut unless the later shot is a jolt', (t) => {
  const focus = (rows, lint = 'true') => solve(scaffold(t, { SHOTS: "[['one', 2], ['two', 1], ['three', 1]]", FOCUS: rows, LINT: lint })).stages.error;
  const row = (shot, inX, outX, extra = '') => `{ shot: '${shot}', in: [${inX}, 360], out: [${outX}, 360]${extra} }`;
  assert.equal(focus(`[${row('one', 300, 600)}, ${row('two', 1100, 900)}]`, 'false'), null, 'default LINT = false allows wide focus jumps without throwing');
  assert.match(focus("  [{ shot: 'one', in: [300, NaN], out: [0, 0] }]", 'false')?.message ?? '', /needs an in and an out/, 'NaN coordinates still fail under default LINT = false');
  assert.equal(focus(`[${row('one', 300, 600)}, ${row('two', 1026, 900)}]`), null, 'a jump of a third of the width, 426.67, less a little, is taken');
  assert.equal(focus(`[${row('one', 300, 600)}, ${row('three', 1200, 900)}]`), null, 'a cut with a shot that has no row is not checked');
  assert.equal(focus(`[${row('one', 300, 600)}, ${row('two', 1100, 900, ', jolt: true')}]`), null, 'a jolt may jump');
  assert.equal(focus(`[${row('one', 300, 600)}, { shot: 'two', out: [900, 360], carry: 'in' }, ${row('three', 800, 900)}]`), null, 'a cut a row carries in is not checked');
  assert.equal(focus(`[{ shot: 'one', in: [300, 360], carry: 'out' }, ${row('two', 1100, 900)}, ${row('three', 800, 900)}]`), null, 'a cut a row carries out is not checked');
  assert.equal(focus(`[${row('one', 300, 600)}, { shot: 'two', in: [1100, 360], carry: 'out', jolt: true }, ${row('three', 800, 900)}]`), null, 'a jolt may carry the motion out of its shot');
  for (const [rows, message] of [
    [`[${row('one', 300, 600)}, { shot: 'two', out: [200, 360], carry: 'in' }, ${row('three', 800, 900)}]`, /^the eye jumps more than a third of the frame from two to three/],
    [`[${row('one', 300, 600)}, { shot: 'two', in: [1100, 360], carry: 'out' }, ${row('three', 800, 900)}]`, /^the eye jumps more than a third of the frame from one to two/],
    [`[${row('two', 300, 600, ", carry: 'in'")}]`, /^the focus for two carries in, which drops its in, and gives one: take the in out of the row, or drop the carry$/],
    [`[${row('two', 300, 600, ", carry: 'out'")}]`, /^the focus for two carries out, which drops its out, and gives one: take the out out of the row, or drop the carry$/],
    [`[${row('one', 300, 600, ", carry: 'both'")}]`, /^the focus for one carries both: carry 'in' or 'out'$/],
    ["[{ shot: 'two', in: [300, 360], carry: 'in' }]", /^the focus for two carries in and needs its out, \[x, y\]$/],
    ["[{ shot: 'two', out: [300, 360], carry: 'out' }]", /^the focus for two carries out and needs its in, \[x, y\]$/],
    ["[{ shot: 'two', out: [600, 360], carry: 'in', jolt: true }]", /^the focus for two is a jolt and carries in: both are about the cut into two/],
    [`[${row('two', 300, 600)}, ${row('two', 300, 600)}]`, /^the focus has two rows for two: keep one$/],
    [`[${row('one', 300, 600, ", carry: 'in'")}]`, /^the focus for one carries in, but one is the first shot and has no cut into it: drop the carry$/],
    [`[${row('three', 300, 600, ", carry: 'out'")}]`, /^the focus for three carries out, but three is the last shot and has no cut out of it: drop the carry$/],
    [`[${row('one', 300, 600)}, ${row('two', 1100, 900)}]`, /^the eye jumps more than a third of the frame from one to two: move the focus, mark two as a jolt for a heavy beat, or give its row carry: 'in' where motion carries the eye across$/],
    [`[${row('two', 300, 200)}, ${row('three', 700, 900)}]`, /from two to three/],
    [`[${row('four', 300, 600)}]`, /^the focus for four names no shot$/],
    ["[{ shot: 'one', in: [300, 360] }]", /^the focus for one needs an in and an out, each \[x, y\]$/],
    ["[{ shot: 'one', in: [300, NaN], out: [0, 0] }]", /needs an in and an out/],
  ]) {
    const error = focus(rows);
    assert.ok(error, `${rows} is refused`);
    assert.match(error.message, message, rows);
  }
});

test('the film scaffold carries each shot\'s BLOCKING marks and line of attention in s.cues.blocking, and refuses a row that names no shot, repeats a shot, or gives a bad mark, line or cross', (t) => {
  const block = (rows) => solve(scaffold(t, { SHOTS: "[['first', 2], ['second', 2]]", BLOCKING: rows }));
  assert.deepEqual(block('[]').state.cues.blocking, []);
  const row = "{ shot: 'second', marks: { a: [420, 520], b: [860, 500] }, line: ['b', 'a'], cross: true }";
  assert.deepEqual(block(`[${row}]`).state.cues.blocking, [{ shot: 'second', marks: { a: [420, 520], b: [860, 500] }, line: ['b', 'a'], cross: true }]);
  const ok = "marks: { a: [1, 2], b: [3, 4] }, line: ['a', 'b']";
  for (const [rows, message] of [
    ["{ shot: 'first' }", /^the BLOCKING table is not a list of rows, got /],
    ['[null]', /^blocking row 0 is not an object, got null: /],
    [`[{ shot: 'third', ${ok} }]`, /^the blocking row 0 names no shot of the film, got "third": name one of first, second$/],
    [`[{ shot: 'first', ${ok} }, { shot: 'first', ${ok} }]`, /^the blocking has two rows for first: keep one$/],
    ["[{ shot: 'first', marks: [1, 2], line: ['a', 'b'] }]", /^the blocking for first has marks that are not named design points, got /],
    ["[{ shot: 'first', marks: { a: [1] }, line: ['a', 'b'] }]", /^the blocking for first has a mark a that is not a design point \[x, y\], got /],
    ["[{ shot: 'first', marks: { a: [1, 2] }, line: ['a', 'a'] }]", /^the blocking for first has a line that is not two different names of its marks, got /],
    [`[{ shot: 'first', marks: { a: [1, 2] }, line: ['a', 'z'] }]`, /has a line that is not two different names of its marks/],
    [`[{ shot: 'first', ${ok}, cross: 1 }]`, /^the blocking for first takes cross: true or no cross, got 1$/],
  ]) {
    const error = block(rows).stages.error;
    assert.ok(error, `${rows} is refused`);
    assert.match(error.message, message, rows);
  }
});

// Under a moving camera a FOCUS point's place in the frame is not its design
// point: the jump is measured where the eye sees it, the out point through the
// view on the last frame before the cut and the in point through the view on
// the first frame after it.
test('the film scaffold measures the eye\'s jump across a cut on screen, through the camera on the frames either side of it', (t) => {
  const focus = (outX, inX, camera) => solve(scaffold(t, {
    SHOTS: "[['one', 2], ['two', 2]]",
    FOCUS: `[{ shot: 'one', in: [640, 360], out: [${outX}, 360] }, { shot: 'two', in: [${inX}, 360], out: [640, 360] }]`,
    CAMERA: camera,
    LINT: 'true',
  })).stages.error;
  // The framing pans 460 across the cut at 2 s: design 640 shows at 640 before it and at 180 after.
  const pan = '[{ at: 2, x: 640 }, { at: 2, x: 1100 }]';
  const jump = /^the eye jumps more than a third of the frame from one to two: move the focus, mark two as a jolt for a heavy beat, or give its row carry: 'in' where motion carries the eye across$/;
  const refused = (error, what) => {
    assert.ok(error, `${what} is refused`);
    assert.match(error.message, jump, what);
  };
  refused(focus(640, 640, pan), 'one design point, 460 apart on screen across a panned cut');
  assert.equal(focus(400, 1100, pan), null, '700 apart in design, 240 on screen, where the pan follows the eye');
  refused(focus(500, 800, '[{ at: 0, zoom: 2 }]'), '300 apart in design, 600 on screen at zoom 2');
  assert.equal(focus(340, 940, '[{ at: 0, zoom: 0.5 }]'), null, '600 apart in design, 300 on screen at zoom 0.5');
});

// seeds --cuts reads the eye's points from state.cues.focus, so the scaffold's
// FOCUS rows must reach it, carried on screen through the camera.
test('the film scaffold carries its FOCUS rows in cues.focus, so cutPlan reports each cut\'s eye jump', (t) => {
  const { cutPlan, shotList } = require('../tools/contact-sheet.js');
  const plan = (fill) => {
    const piece = scaffold(t, { SHOTS: "[['one', 2], ['two', 2]]", ...fill });
    const { state } = solve(piece);
    return { state, plan: cutPlan(piece, shotList(piece, 'seeds', piece.seed, state), state) };
  };
  // The framing pans 460 across the cut: design 640 shows at 640 before it and at 180 after.
  const { state, plan: got } = plan({
    FOCUS: "[{ shot: 'one', in: [640, 360], out: [400, 360] }, { shot: 'two', in: [640, 360], out: [640, 360], jolt: true }]",
    CAMERA: '[{ at: 2, x: 640 }, { at: 2, x: 1100 }]',
  });
  assert.deepEqual(state.cues.focus, [{ shot: 'one', in: [640, 360], out: [400, 360] }, { shot: 'two', in: [640, 360], out: [640, 360], jolt: true }]);
  assert.equal(got.focus, true);
  const [cut] = got.cuts;
  assert.deepEqual([cut.out, cut.in, cut.jump, cut.jolt], [[400, 360], [180, 360], 0.17, true]);
  // A carry row keeps only its live side.
  const carried = plan({ FOCUS: "[{ shot: 'two', carry: 'in', out: [640, 360] }]" }).state.cues.focus;
  assert.deepEqual(carried, [{ shot: 'two', out: [640, 360], carry: 'in' }]);
  // A film without FOCUS keeps no focus key.
  const none = plan({});
  assert.equal('focus' in none.state.cues, false);
  assert.equal(none.plan.focus, false);
});

// Two CAMERA keys at one second inside a shot cut the framing on screen, so the
// eye jumps there too: the shot's point between its in and out at the cut,
// through the view on the frames either side of it.
test('the film scaffold measures the eye\'s jump at a camera cut inside a shot', (t) => {
  const reframe = (x, extra = '', key = '', fill = {}) => solve(scaffold(t, {
    SHOTS: "[['one', 4]]",
    FOCUS: `[{ shot: 'one', in: [440, 360], out: [840, 360]${extra} }]`,
    CAMERA: `[{ at: 2, x: 640 }, { at: 2, x: ${x}${key} }]`,
    LINT: 'true',
    ...fill,
  })).stages.error;
  // Near 2 s of 4 the point is near 640: a pan of 460 moves it 460 on screen.
  const jump = /^the eye jumps more than a third of the frame at the camera cut at 2 s in one: move the camera keys or the focus, or give camera key 1 jump: true$/;
  const error = reframe(1100);
  assert.ok(error, 'a framing cut of 460 inside one shot is refused');
  assert.match(error.message, jump);
  assert.equal(reframe(1000), null, 'a framing cut of 360 is taken');
  assert.equal(reframe(1100, '', ', jump: true'), null, 'a framing cut whose second key is marked jump may jump');
  assert.match(reframe(1100, ', jolt: true')?.message ?? '', jump, 'a jolt covers only the cut into its shot, not a framing cut inside it');
  // The skip paths: a camera cut on a shot's first frame is that shot's cut, a
  // shot with no FOCUS row is not checked, and a cut on the film's last frame
  // shows no frame after it.
  assert.equal(reframe(1100, '', '', { SHOTS: "[['zero', 2], ['one', 2]]" }), null, 'a camera cut on a shot\'s first frame');
  assert.equal(reframe(1100, '', '', { FOCUS: '[]' }), null, 'a shot with no FOCUS row');
  assert.equal(reframe(0, '', '', { CAMERA: '[{ at: 4, x: 640 }, { at: 4, x: 1100 }]' }), null, 'a camera cut on the film\'s last frame');
  for (const [camera, message] of [
    ['[{ at: 2, x: 640, jump: true }, { at: 2, x: 1100 }]', /^camera key 0 at 2 s allows a jump but cuts no framing: give jump: true only to a key on the same frame as the key before it$/],
    ['[{ at: 1, x: 640 }, { at: 2, x: 1100, jump: true }]', /^camera key 1 at 2 s allows a jump but cuts no framing:/],
    ['[{ at: 2, x: 640 }, { at: 2, x: 1100, jump: 1 }]', /^camera key 1 at 2 s cuts the framing, so jump must be true or left out, got 1: give jump: true to let the eye jump there$/],
    ['[{ at: 2, x: 640 }, { at: 2, x: 1100, jump: false }]', /^camera key 1 at 2 s cuts the framing, so jump must be true or left out, got false:/],
    ['[{ at: 1, x: 640 }, { at: 2, x: 1100, jump: false }]', /^camera key 1 at 2 s allows a jump but cuts no framing:/],
  ]) assert.match(reframe(0, '', '', { CAMERA: camera })?.message ?? '', message, camera);
  // The check is the key's frame against the key before it, so the third of three
  // keys at one second may carry the jump too.
  assert.equal(reframe(0, '', '', { CAMERA: '[{ at: 2, x: 640 }, { at: 2, x: 700, jump: true }, { at: 2, x: 1100, jump: true }]' }), null, 'the third of three keys at one second may jump');
  // The out point is reached on the shot's last frame, frame 95 of 96: a zoom
  // from 1 to 2 there moves the out point, 430 from the centre, by 430.
  const last = solve(scaffold(t, {
    SHOTS: "[['one', 4]]",
    FOCUS: "[{ shot: 'one', in: [640, 360], out: [1070, 360] }]",
    CAMERA: '[{ at: 95 / 24, zoom: 1 }, { at: 95 / 24, zoom: 2 }]',
    LINT: 'true',
  })).stages.error;
  assert.match(last?.message ?? '', /^the eye jumps more than a third of the frame at the camera cut at 3\.958\d* s in one:/, 'the out point on the shot\'s last frame');
  // A zoom from 1 to 2 about the centre moves a point by its distance from the
  // centre, so only the point at 2 s of 4, halfway from in to out, decides.
  const zoom = (from, to) => solve(scaffold(t, {
    SHOTS: "[['one', 4]]",
    FOCUS: `[{ shot: 'one', in: [${from}, 360], out: [${to}, 360] }]`,
    CAMERA: '[{ at: 2, zoom: 1 }, { at: 2, zoom: 2 }]',
    LINT: 'true',
  })).stages.error;
  assert.equal(zoom(100, 1180), null, 'the point halfway between in and out sits still under the zoom');
  assert.match(zoom(640, 1520)?.message ?? '', /^the eye jumps more than a third of the frame at the camera cut at 2 s in one:/, 'the point halfway from 640 to 1520 sits 440 from the centre, so the zoom moves it 440');
});

// Three or more CAMERA keys at one second make one cut, from the view before it
// to the last key's view, which a jump on any key after the first exempts.
test('the film scaffold makes one camera cut of several keys on one frame', async (t) => {
  const three = (camera) => solve(scaffold(t, {
    SHOTS: "[['one', 4]]",
    FOCUS: "[{ shot: 'one', in: [440, 360], out: [840, 360] }]",
    CAMERA: camera,
    LINT: 'true',
  })).stages.error;
  await t.test('a jump on the last of three keys exempts the cut', () => {
    assert.equal(three('[{ at: 2, x: 640 }, { at: 2, x: 700 }, { at: 2, x: 1100, jump: true }]'), null);
  });
  await t.test('a jump on the middle of three keys exempts the cut', () => {
    assert.equal(three('[{ at: 2, x: 640 }, { at: 2, x: 700, jump: true }, { at: 2, x: 1100 }]'), null);
  });
  await t.test('the refusal names the cut\'s last key', () => {
    assert.match(three('[{ at: 2, x: 640 }, { at: 2, x: 700 }, { at: 2, x: 1100 }]')?.message ?? '',
      /^the eye jumps more than a third of the frame at the camera cut at 2 s in one: move the camera keys or the focus, or give camera key 2 jump: true$/);
  });
});

// The eye spends the first frames after a cut finding the new shot: a beat
// there is lost, and a jolt there jumps an eye that has not landed yet.
test('the film scaffold refuses a beat or a jolt in the first 6 frames at 24 fps after a cut, scaled by the rate', async (t) => {
  const SHOTS = "[['one', 2], ['two', 1], ['three', 1]]";
  const beat = (at, hz = '24', lint = 'true') => solve(scaffold(t, {
    HZ: hz, SHOTS, LINT: lint, ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR }]", BEATS: `[{ at: ${at}, intensity: 1, element: 'a', changes: 'x' }]`,
  })).stages.error;
  await t.test('default LINT = false allows immediate post-cut beats while LINT = warn logs', (s) => {
    assert.equal(beat(2, '24', 'false'), null);
    const warn = s.mock.method(console, 'warn', () => {});
    assert.equal(beat(2, '24', "'warn'"), null);
    assert.equal(warn.mock.calls.length, 1);
    assert.match(warn.mock.calls[0].arguments[0], /^warning: beat 0 at 2 s falls 0 frames after the cut to two/);
  });
  await t.test('beats the eye can see', () => {
    for (const at of [0, 1.9, 2.25, 2.24, 3.5, 4]) assert.equal(beat(at), null, `a beat at ${at} s is taken`);
  });
  for (const [at, hz, message] of [
    [2, '24', /^beat 0 at 2 s falls 0 frames after the cut to two, before the eye has found the shot: move it 6 frames or more after the cut$/],
    [2.2, '24', /^beat 0 at 2\.2 s falls 5 frames after the cut to two/],
    [3.05, '24', /falls 1 frames after the cut to three/],
    [2.24, '60', /^beat 0 at 2\.24 s falls 14 frames after the cut to two, .*: move it 15 frames or more after the cut$/],
  ]) {
    await t.test(`a beat at ${at} s at ${hz} fps`, () => {
      const error = beat(at, hz);
      assert.ok(error, `a beat at ${at} s at ${hz} fps is refused`);
      assert.match(error.message, message);
    });
  }
  // Two CAMERA keys at one second cut the framing, and the refusal names the
  // latest cut before the beat, so its advice clears every cut it falls after.
  const framing = (fill, at) => solve(scaffold(t, {
    LINT: 'true', ELEMENTS: "[{ name: 'a', enter: 0, exit: DUR }]", BEATS: `[{ at: ${at}, intensity: 1, element: 'a', changes: 'x' }]`, ...fill,
  })).stages.error;
  const cut = "[{ at: 2, x: 640 }, { at: 2, x: 900 }]";
  await t.test('beats off a camera cut', () => {
    assert.equal(framing({ CAMERA: cut }, 2.25), null, '6 frames after the camera cut');
    assert.equal(framing({ CAMERA: cut }, 1.95), null, 'before the camera cut');
    assert.match(framing({ CAMERA: "[{ at: 0, x: 640 }, { at: 0, x: 900 }]" }, 0.05).message, /^camera keys 0 and 1 land on one frame/, 'two keys on the first frame are refused, not counted as a cut');
    assert.equal(framing({ CAMERA: "[{ at: 1, x: 640 }, { at: 2, x: 900 }]" }, 2.05), null, 'a move that lands is not a cut');
  });
  for (const [fill, at, message] of [
    [{ CAMERA: cut }, 2.05, /^beat 0 at 2\.05 s falls 1 frames after the camera cut at 2 s, before the eye has found the shot: move it 6 frames or more after the cut$/],
    [{ SHOTS: "[['one', 2], ['two', 0.125], ['three', 1.875]]" }, 2.2, /^beat 0 at 2\.2 s falls 2 frames after the cut to three,/],
    [{ SHOTS: "[['one', 2], ['two', 2]]", CAMERA: "[{ at: 2.1, x: 640 }, { at: 2.1, x: 900 }]" }, 2.2, /^beat 0 at 2\.2 s falls 3 frames after the camera cut at 2\.1 s,/],
  ]) {
    await t.test(`a beat at ${at} s after ${JSON.stringify(fill)}`, () => {
      const error = framing(fill, at);
      assert.ok(error, 'refused');
      assert.match(error.message, message);
    });
  }
  const jolt = (two) => solve(scaffold(t, {
    LINT: 'true',
    SHOTS: `[['one', 2], ['two', ${two}], ['three', ${2 - two}]]`,
    FOCUS: "[{ shot: 'one', in: [600, 360], out: [600, 360] }, { shot: 'two', in: [600, 360], out: [100, 360] }, { shot: 'three', in: [1200, 360], out: [1200, 360], jolt: true }]",
  })).stages.error;
  await t.test('a jolt after a shot the eye has found', () => {
    assert.equal(jolt(0.25), null, 'two holds 6 frames');
    assert.equal(solve(scaffold(t, {
      LINT: 'true',
      SHOTS: "[['one', 0.125], ['two', 3.875]]",
      FOCUS: "[{ shot: 'one', in: [100, 360], out: [100, 360] }, { shot: 'two', in: [1200, 360], out: [1200, 360], jolt: true }]",
    })).stages.error, null, 'the film\'s first frame is not a cut');
  });
  await t.test('a jolt 3 frames after a cut', () => {
    const error = jolt(0.125);
    assert.ok(error, 'refused');
    assert.match(error.message, /^the jolt to three comes 3 frames after the cut to two, before the eye has found that shot: hold two 6 frames or more$/);
  });
  // A camera cut of the framing is a cut too: a jolt shot that starts within
  // its settle frames jumps an eye still finding the reframed shot.
  const reframed = (at) => solve(scaffold(t, {
    LINT: 'true',
    SHOTS: "[['one', 2], ['two', 2]]", CAMERA: `[{ at: ${at}, x: 640 }, { at: ${at}, x: 900 }]`,
    FOCUS: "[{ shot: 'one', in: [600, 360], out: [600, 360] }, { shot: 'two', in: [1200, 360], out: [1200, 360], jolt: true }]",
  })).stages.error;
  await t.test('a jolt after a camera cut', () => {
    assert.equal(reframed(1.75), null, 'the camera cut comes 6 frames before the jolt');
    const error = reframed(1.875);
    assert.ok(error, 'refused');
    assert.match(error.message, /^the jolt to two comes 3 frames after the camera cut at 1\.875 s, before the eye has found that shot: start two 6 frames or more after it$/);
  });
  // The mirror: a camera cut inside the jolt shot's own settle frames reframes
  // the eye while the jolt still lands.
  await t.test('a camera cut after a jolt', () => {
    assert.equal(reframed(2.25), null, 'the camera cut comes 6 frames after the jolt');
    const error = reframed(2.125);
    assert.ok(error, 'refused');
    assert.match(error.message, /^the camera cut at 2\.125 s comes 3 frames after the jolt to two, before the eye has found that shot: move the camera cut 6 frames or more after the jolt$/);
  });
  // A jolt shot shorter than its settle frames cuts away before the jolt lands.
  const brief = (two) => solve(scaffold(t, {
    LINT: 'true',
    SHOTS: `[['one', 2], ['two', ${two}], ['three', ${2 - two}]]`,
    FOCUS: "[{ shot: 'one', in: [100, 360], out: [100, 360] }, { shot: 'two', in: [1200, 360], out: [1200, 360], jolt: true }]",
  })).stages.error;
  await t.test('a cut after a brief jolt shot', () => {
    assert.equal(brief(0.25), null, 'the jolt shot holds 6 frames');
    const error = brief(0.1);
    assert.ok(error, 'refused');
    assert.match(error.message, /^the cut to three comes 2 frames after the jolt to two, before the eye has found that shot: hold two 6 frames or more$/);
  });
});

// A figure whose parts all key on the same frames moves as one stiff piece, and
// two parts with the same keys move as twins: the build warns of both.
test('the film scaffold warns when every keys track of an element shares its frames, or two tracks carry the same keys', async (t) => {
  const warned = (tracks) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { ELEMENTS: `[{ name: 'f', enter: 0, exit: DUR, keys: ${tracks} }]` })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error, said };
  };
  await t.test('parts on their own frames, and a part that never moves', () => {
    assert.deepEqual(warned('{ a: [[0, 0], [10, 1]], b: [[4, 0], [12, 1]], c: [[0, 1]] }'), { error: null, said: [] });
  });
  await t.test('every part on the same frames', () => {
    assert.deepEqual(warned('{ a: [[0, 0], [10, 1]], b: [[0, 0.5], [10, 0.2]] }').said,
      ['warning: every keys track of f keys on frames 0, 10, so its parts move as one stiff piece: offset some of them']);
  });
  await t.test('two parts with the same keys', () => {
    const twins = ['warning: the keys tracks a and c of f carry the same keys, so they move as twins: vary one in its frames, values or the rates of its moves'];
    assert.deepEqual(warned('{ a: [[0, 0], [10, 1]], b: [[3, 0], [12, 1]], c: [[0, 0], [10, 1, ease.linear]] }').said, twins);
    // The last key's rate, and that of a key cut on its frame, shape no move, so they leave twins twins.
    assert.deepEqual(warned('{ a: [[0, 0], [10, 1]], b: [[3, 0], [12, 1]], c: [[0, 0], [10, 1, ease.out]] }').said, twins, 'a rate on the last key');
    assert.deepEqual(warned('{ a: [[0, 0], [5, 1], [5, 0], [10, 1]], b: [[3, 0], [12, 1]], c: [[0, 0], [5, 1, ease.out], [5, 0], [10, 1]] }').said
      .filter((s) => s.includes('twins')), twins, 'a rate on a key cut on its frame');
  });
  await t.test('two parts that differ only in the rate of a key that starts a hold', () => {
    // lerp(v, v, rate(u)) is v, so a rate on a key followed by its own value shapes nothing.
    assert.deepEqual(warned('{ a: [[0, 1], [10, 1], [20, 0]], b: [[3, 0], [12, 1]], c: [[0, 1, ease.out], [10, 1], [20, 0]] }').said,
      ['warning: the keys tracks a and c of f carry the same keys, so they move as twins: vary one in its frames, values or the rates of its moves']);
  });
  await t.test('two parts that differ only in the rate of a move', () => {
    assert.deepEqual(warned('{ a: [[0, 0], [10, 1]], b: [[3, 0], [12, 1]], c: [[0, 0, ease.out], [10, 1]] }'), { error: null, said: [] });
  });
  for (const [tracks, message] of [
    ["{ a: [[5, 0], [1, 1]] }", /^element f's keys track a: keys: entry 1 at 1 comes before entry 0 at 5/],
    ["{ a: 'up' }", /^element f's keys track a: keys: needs a non-empty list/],
  ]) {
    await t.test(`a track that is not keys: ${tracks}`, () => {
      const { error } = warned(tracks);
      assert.ok(error, 'refused');
      assert.match(error.message, message);
    });
  }
});

// THE TEMPO retimes keys as it retimes beats and sounds, and all three round to
// whole frames: a switch written on the beat's frame shows on the beat's frame.
// Under b: 0.7, table frame 60 (2.5 s) retimes to 56.4; unrounded, keys() would
// show the switch from frame 57, one after its beat and sound on frame 56.
test('the film scaffold rounds retimed keys to a whole frame as it rounds beats and sounds, and refuses two keys that round to one frame', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const piece = scaffold(t, {
    SHOTS: "[['a', 2], ['b', 2]]",
    TEMPO: '{ b: 0.7 }',
    ELEMENTS: "[{ name: 'lamp', enter: 0, exit: DUR, keys: { level: [[0, 0.2], [60, 0.2], [60, 1], [80, 0.9]] } }]",
    BEATS: "[{ at: 2.5, intensity: 1, element: 'lamp', changes: 'lit' }]",
    SOUNDS: "[{ at: 2.5, cause: 'lamp', voice: { pitch: 220 } }]",
    PAINT: '{ lamp: (g, s, e, life, clock) => g.fillRect(-1, keys(e.keys.level)(clock.frame), 0, 0) }',
  });
  const solved = solve(piece);
  const said = warn.mock.calls.map((c) => c.arguments[0]);
  warn.mock.restore();
  assert.equal(solved.stages.error, null);
  const { cues } = solved.state;
  assert.deepEqual(cues.elements[0].keys.level.map(([f]) => f), [0, 56, 56, 70]);
  assert.deepEqual([cues.beats[0].frame, cues.sounds[0].frame], [56, 56]);
  assert.deepEqual(said, []);
  const frames = Math.round(piece.time.duration * piece.time.hz);
  const level = (f) => {
    const calls = [];
    drawFrame(surface(calls), piece, solved, f / (frames - 1));
    return calls.filter(([k, x]) => k === 'fillRect' && x === -1).map(([, , y]) => y);
  };
  assert.deepEqual([level(55), level(56)], [[0.2], [1]], 'the switch shows on its beat frame');
  const refused = (tempo, track) => solve(scaffold(t, { SHOTS: "[['a', 2], ['b', 2]]", TEMPO: tempo, ELEMENTS: `[{ name: 'lamp', enter: 0, exit: DUR, keys: { level: ${track} } }]` })).stages.error?.message;
  assert.equal(refused('{ b: 0.3 }', '[[60, 0], [61, 1]]'),
    "element lamp's keys track level has keys 0 and 1 on frames 60 and 61, which land on one frame, 52: that cuts the track; move them a frame or more apart on the retimed film, or give both one frame to cut on purpose");
  assert.equal(refused('{}', '[[50.2, 0], [50.4, 1]]'),
    "element lamp's keys track level has keys 0 and 1 on frames 50.2 and 50.4, which land on one frame, 50: that cuts the track; move them a frame or more apart, or give both one frame to cut on purpose");
});

// A switch is two keys on one frame; the viewer should see and hear it change,
// so a cut with neither a beat on its row nor a sound its row causes is warned of.
test('the film scaffold warns when a cut in a row\'s keys has neither a beat on the row nor a sound the row causes on its frame', async (t) => {
  const warned = (fill) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { BEATS: '[]', SOUNDS: '[]', ...fill,
      ELEMENTS: fill.ELEMENTS ?? "[{ name: 'lamp', enter: 0, exit: DUR, keys: { level: [[0, 0.2], [60, 0.2], [60, 1], [90, 0.9]] } }, { name: 'other', enter: 0, exit: DUR }]" })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    assert.equal(error, null);
    return said;
  };
  const warning = ['warning: the keys track level of lamp cuts on frame 60 with neither a beat on lamp nor a sound it causes on that frame: put the switch\'s beat or sound on frame 60, or move the cut'];
  assert.deepEqual(warned({}), warning, 'no beat or sound');
  assert.deepEqual(warned({ SOUNDS: "[{ at: 2.5, cause: 'lamp', voice: { pitch: 220 } }]" }), [], 'the row\'s sound on the frame');
  assert.deepEqual(warned({ BEATS: "[{ at: 2.5, intensity: 1, element: 'lamp', changes: 'lit' }]" }), [], 'a beat on the row on the frame');
  assert.deepEqual(warned({ SOUNDS: "[{ at: 2.5, cause: 'other', voice: { pitch: 220 } }]" }), warning, 'a sound another row causes');
  assert.deepEqual(warned({ SOUNDS: "[{ at: 2.55, cause: 'lamp', voice: { pitch: 220 } }]" }), warning, 'the row\'s sound a frame late');
});

// The keys warnings read the keys as they play: rounded to whole frames, a cut
// counted only where the value before it was seen, and once for each frame.
test('the film scaffold warns of keys as they play: rounded frames, a cut whose earlier value was seen, once a frame', async (t) => {
  const run = (fill) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { BEATS: '[]', SOUNDS: '[]', ...fill })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error: error?.message ?? null, said };
  };
  const lamp = (keys, more = '') => ({ ELEMENTS: `[{ name: 'lamp', enter: 0, exit: DUR${more}, keys: ${keys} }]` });
  assert.deepEqual(run(lamp('{ a: [[10, 0], [40, 1]], b: [[10.2, 0], [40.3, 1]], c: [[3, 0], [20, 1]] }')),
    { error: null, said: ['warning: the keys tracks a and b of lamp carry the same keys, so they move as twins: vary one in its frames, values or the rates of its moves'] }, 'twins once rounded');
  assert.deepEqual(run(lamp('{ a: [[10, 0], [40, 1]], b: [[10.2, 0.5], [40.3, 0.2]] }')),
    { error: null, said: ['warning: every keys track of lamp keys on frames 10, 40, so its parts move as one stiff piece: offset some of them'] }, 'one stiff piece once rounded');
  assert.deepEqual(run(lamp('{ level: [[0, 0.2], [60, 0.2], [60, 1], [60, 0.5], [90, 0.9]] }')),
    { error: null, said: ['warning: the keys track level of lamp cuts on frame 60 with neither a beat on lamp nor a sound it causes on that frame: put the switch\'s beat or sound on frame 60, or move the cut'] }, 'three keys on one frame');
  assert.deepEqual(run(lamp('{ level: [[0.2, 0], [0.4, 1]] }')),
    { error: "element lamp's keys track level has keys 0 and 1 on frames 0.2 and 0.4, which land on one frame, 0: that cuts the track; move them a frame or more apart, or give both one frame to cut on purpose", said: [] }, 'two keys rounding to frame 0');
  // Written on one frame before the film: the first never plays.
  for (const [track, from] of [['[[-2.4, 0], [-2.2, 1], [30, 0.5]]', '-2.4 and -2.2'], ['[[-2, 0], [-2, 1], [30, 0.5]]', '-2 and -2']]) {
    assert.deepEqual(run(lamp(`{ level: ${track} }`)),
      { error: `element lamp's keys track level has keys 0 and 1 on frames ${from}, which land on one frame, -2: that frame comes before the film starts, so the first of them never plays; move them a frame or more apart`, said: [] }, `two keys on frames ${from}`);
  }
});

// A cut on the first frame a row is seen on is never seen as a switch: one rule
// on frame 0, the row's enter frame and its shot's first frame. A row returning
// in a later shot with a changed value is a shot change, so it is not warned of.
test('the film scaffold warns of a cut on the first frame a row is seen on, frame 0 included, and not on a row returning in a later shot', async (t) => {
  const run = (fill) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { BEATS: '[]', SOUNDS: '[]', ...fill })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error: error?.message ?? null, said };
  };
  const unseen = (f) => ({ error: null, said: [`warning: the keys track level of lamp cuts on frame ${f}, the first frame it is seen on, so the switch is never seen: move the cut to a frame after one it is seen on, or drop the key the cut leaves`] });
  assert.deepEqual(run({ ELEMENTS: "[{ name: 'lamp', enter: 0, exit: DUR, keys: { level: [[0, 0.2], [0, 1], [90, 0.9]] } }]" }), unseen(0), 'a cut on frame 0');
  assert.deepEqual(run({ ELEMENTS: "[{ name: 'lamp', enter: 2.5, exit: DUR, keys: { level: [[60, 0], [60, 1], [90, 0.9]] } }]" }), unseen(60), 'a cut on the row\'s enter frame');
  assert.deepEqual(run({ SHOTS: "[['a', 2], ['b', 2]]", ELEMENTS: "[{ name: 'lamp', enter: 0, exit: DUR, shots: ['b'], keys: { level: [[48, 0], [48, 1], [80, 0.9]] } }]" }),
    unseen(48), 'a cut on the first frame of the row\'s shot');
  assert.deepEqual(run({ ELEMENTS: "[{ name: 'lamp', enter: 2.5, exit: DUR, keys: { level: [[0, 0.2], [0, 1], [90, 0.9]] } }]" }),
    { error: null, said: [] }, 'a cut on frame 0 of a row not yet seen');
  assert.deepEqual(run({ DUR: '6', SHOTS: "[['a', 2], ['b', 2], ['c', 2]]", ELEMENTS: "[{ name: 'lamp', enter: 0, exit: DUR, shots: ['a', 'c'], keys: { level: [[0, 0.2], [96, 0.2], [96, 1], [130, 0.9]] } }]" }),
    { error: null, said: [] }, 'a cut on the first frame of a later shot of a row seen in an earlier one');
});

// Two rows of one name that follow each other within a shot (a layer change)
// are one thing on screen: the warnings judge the name, not the row.
test('the film scaffold judges a keys cut across a layer change by name, not by row', async (t) => {
  const run = (rows, fill = {}) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { BEATS: '[]', SOUNDS: '[]', ELEMENTS: `[${rows}]`, ...fill })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error: error?.message ?? null, said };
  };
  const cut = { error: null, said: ['warning: the keys track level of lamp cuts on frame 48 with neither a beat on lamp nor a sound it causes on that frame: put the switch\'s beat or sound on frame 48, or move the cut'] };
  const front = (level) => `{ name: 'lamp', enter: 0, exit: 2, keys: { level: [[0, 0.2], [40, ${level}]] } }`;
  await t.test('a cut on the frame the second row takes over is a seen switch', () => {
    assert.deepEqual(run(`${front(0.5)}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.5], [48, 1], [80, 0.9]] } }`), cut);
  });
  await t.test('a cut on the frame the second row takes over that shows the carried value draws no warning', () => {
    assert.deepEqual(run(`${front(0.5)}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.9], [48, 0.5], [80, 0.9]] } }`), { error: null, said: [] });
  });
  await t.test('a value that jumps between the rows on that frame is a cut', () => {
    assert.deepEqual(run(`${front(0.5)}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[60, 1], [80, 0.9]] } }`), cut);
    assert.deepEqual(run(`${front(0.5)}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[60, 1], [80, 0.9]] } }`, { SOUNDS: "[{ at: 2, cause: 'lamp', voice: { pitch: 220 } }]" }),
      { error: null, said: [] }, 'with the name\'s sound on the frame');
  });
  await t.test('a value that carries over draws no warning', () => {
    assert.deepEqual(run(`${front(0.5)}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.5], [80, 0.9]] } }`), { error: null, said: [] });
    const ramp = "keys: { level: [[0, 0], [96, 1]] }";
    assert.deepEqual(run(`{ name: 'lamp', enter: 0, exit: 2, ${ramp} }, { name: 'lamp', enter: 2, exit: DUR, ${ramp} }`), { error: null, said: [] },
      'a ramp both rows carry across the takeover');
  });
  await t.test('a hand-over value equal but for float rounding draws no warning', () => {
    const early = "{ name: 'lamp', enter: 0, exit: 2, keys: { level: [[0, 0], [72, 0.3]] } }";
    assert.deepEqual(run(`${early}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.2], [80, 0.9]] } }`), { error: null, said: [] },
      'a ramp split at the takeover with the hand-over value written');
    assert.deepEqual(run(`${early}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[24, 0.1], [96, 0.4]] } }`), { error: null, said: [] },
      'a ramp moving on across the takeover');
  });
  await t.test('an earlier row\'s cut on its exit frame is never seen, so the takeover compares the value before it', () => {
    const early = "{ name: 'lamp', enter: 0, exit: 2, keys: { level: [[0, 0.2], [48, 0.5], [48, 1]] } }";
    assert.deepEqual(run(`${early}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 1], [80, 0.9]] } }`), cut, 'the next row shows the value after the cut');
    assert.deepEqual(run(`${early}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.5], [80, 0.9]] } }`), { error: null, said: [] },
      'the next row carries the value before the cut');
  });
  await t.test('every cut is judged by the values shown before and after it', () => {
    assert.deepEqual(run("{ name: 'lamp', enter: 0, exit: 2 }, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0], [48, 1], [80, 0.9]] } }"), { error: null, said: [] },
      'the earlier row keys no level, so no value is seen to switch on the takeover');
    assert.deepEqual(run("{ name: 'lamp', enter: 0, exit: DUR, keys: { level: [[0, 0.2], [48, 0.5], [48, 0.5], [80, 0.9]] } }"), { error: null, said: [] },
      'two keys on one frame with one value cut nothing');
    assert.deepEqual(run("{ name: 'lamp', enter: 0, exit: DUR, keys: { level: [[0, 0.2], [48, 0.5], [48, 1], [48, 0.5], [80, 0.9]] } }"), { error: null, said: [] },
      'three keys on one frame that leave on the value they arrived on cut nothing');
    // A ramp of 0.3 over 72 frames, split a third of a frame's step off its line: the motion going on.
    const early = "{ name: 'lamp', enter: 0, exit: 2, keys: { level: [[0, 0], [72, 0.3]] } }";
    assert.deepEqual(run(`${early}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.2015], [80, 0.9]] } }`), { error: null, said: [] });
    assert.deepEqual(run(`${early}, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0.21], [80, 0.9]] } }`), cut, 'two frames\' worth off the line is a switch');
  });
  await t.test('a cut on a shot\'s first frame after a row of its name is a shot change', () => {
    const shots = { DUR: '6', SHOTS: "[['a', 2], ['b', 2], ['c', 2]]" };
    assert.deepEqual(run("{ name: 'lamp', enter: 0, exit: DUR, shots: ['a', 'c'], keys: { level: [[0, 0.2], [96, 0.2], [96, 1], [130, 0.9]] } }, { name: 'lamp', enter: 0, exit: DUR, shots: ['b'] }", shots),
      { error: null, said: [] }, 'the row returns after another of its name');
    assert.deepEqual(run("{ name: 'lamp', enter: 0, exit: 2 }, { name: 'lamp', enter: 2, exit: DUR, keys: { level: [[48, 0], [48, 1], [80, 0.9]] } }", shots),
      { error: null, said: [] }, 'a takeover with a cut on the shot\'s first frame');
  });
  await t.test('a row entering after its name has left the screen cuts on a frame never seen', () => {
    assert.deepEqual(run("{ name: 'lamp', enter: 0, exit: 1 }, { name: 'lamp', enter: 2.5, exit: DUR, keys: { level: [[60, 0], [60, 1], [90, 0.9]] } }"),
      { error: null, said: ['warning: the keys track level of lamp cuts on frame 60, the first frame it is seen on, so the switch is never seen: move the cut to a frame after one it is seen on, or drop the key the cut leaves'] });
  });
});

// Music sits under the caused sounds and comes forward only on a beat marked
// forward; a beat takes one sting at most. The build warns of both.
test('the film scaffold warns when music is not quieter than a caused voice it plays with, or a beat carries more than one sting', async (t) => {
  const warned = (sounds, beats = '[]') => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { ELEMENTS: "[{ name: 'door', enter: 0, exit: DUR }]", BEATS: beats, SOUNDS: sounds })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error, said };
  };
  const door = "{ at: 1, cause: 'door', voice: { pitch: 220, strike: { level: 0.5 }, level: 0.6 } }";
  const beat = (more = '') => `[{ at: 1, intensity: 0.9, element: 'door', changes: 'opens'${more} }]`;
  await t.test('music held under the door, and a music row on a beat marked forward', () => {
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.3 } }, ${door}]`), { error: null, said: [] });
    assert.deepEqual(warned(`[{ at: 1, cause: 'first', role: 'music', voice: { pitch: 110, level: 0.9 } }, ${door}]`, beat(', forward: true')), { error: null, said: [] });
  });
  await t.test('music as loud as the door', () => {
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.6 } }, ${door}]`).said,
      ['warning: the music at 0 s (first) is not quieter than the sound at 1 s (door) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after']);
  });
  await t.test('music as loud as the door, keyed down by its gain before the door', () => {
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.6 }, gain: [[0.5, 1], [0.9, 0.2], [2, 0.2]] }, ${door}]`).said, []);
  });
  await t.test('a door its gain keys silence, under quiet music', () => {
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.3 } }, { at: 1, cause: 'door', voice: { pitch: 220, level: 0.6 }, gain: [[0, 0]] }]`).said, []);
  });
  await t.test('music held loud past a beat marked forward over a later voice', () => {
    const later = "{ at: 3.5, cause: 'door', voice: { pitch: 220, level: 0.3 } }";
    assert.deepEqual(warned(`[{ at: 1, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.9 } }, ${door}, ${later}]`, beat(', forward: true')).said,
      ['warning: the music at 1 s (first) is not quieter than the sound at 3.5 s (door) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after']);
  });
  await t.test('off-screen music and an off-screen voice with no cause', () => {
    const away = (at, level, role = '') => `{ at: ${at},${role} voice: { pitch: 110, hold: 3, level: ${level} }, offscreen: { side: 'left', distance: 0 } }`;
    assert.deepEqual(warned(`[${away(0, 0.6, " role: 'music',")}, ${door}]`).said,
      ['warning: the music at 0 s (no cause) is not quieter than the sound at 1 s (door) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after']);
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.6 } }, ${away(1, 0.3)}]`).said,
      ['warning: the music at 0 s (first) is not quieter than the sound at 1 s (no cause) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after']);
  });
  await t.test('music forward on a beat not marked forward', () => {
    assert.equal(warned(`[{ at: 1, cause: 'first', role: 'music', voice: { pitch: 110, level: 0.9 } }, ${door}]`, beat()).said.length, 1);
  });
  await t.test('music that has died away before the door', () => {
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, decay: 0.5, level: 0.9 } }, ${door}]`).said, []);
  });
  await t.test('music judged as loud as it still is when the voice starts', () => {
    // A 2 s decay is 30 dB down at 1 s: 0.019, above -60 dB, far under the door
    // but over a voice at 0.01.
    const music = "{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, decay: 2, level: 0.6 } }";
    assert.deepEqual(warned(`[${music}, ${door}]`).said, []);
    assert.deepEqual(warned(`[${music}, { at: 1, cause: 'door', voice: { pitch: 220, level: 0.01 } }]`).said,
      ['warning: the music at 0 s (first) is not quieter than the sound at 1 s (door) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after']);
  });
  await t.test('a caused voice started at velocity 0, which is silent', () => {
    assert.deepEqual(warned(`[{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.3 } }, { at: 1, cause: 'door', voice: { pitch: 220, velocity: 0 } }]`).said, []);
  });
  await t.test("an ambience bed read by its stereo power, as a voice's level is, at the top of its wander", () => {
    // Its own noise at RMS 0.21 on each side has the power of a centred sine of
    // peak 0.42, louder than a voice at 0.4; at 0.19, of 0.38. At the default
    // drift of 0.5 each side wanders up to 10 ** 0.15 louder: 0.15 reaches 0.424
    // and 0.14 0.396.
    const bed = (level, drift) => `[{ at: 0, cause: 'first', role: 'music', ambience: { length: 3, level: ${level}${drift} } }, { at: 1, cause: 'door', voice: { pitch: 220, level: 0.4 } }]`;
    assert.equal(warned(bed(0.21, ', drift: 0')).said.length, 1);
    assert.deepEqual(warned(bed(0.19, ', drift: 0')).said, []);
    assert.equal(warned(bed(0.15, '')).said.length, 1);
    assert.deepEqual(warned(bed(0.14, '')).said, []);
  });
  await t.test('an ambience read through the fade at each end, at the level it still has', () => {
    // A bed of peak 0.2 is 17 dB down, 0.029, a quarter of the way through its
    // 1 s fades, under a voice at 0.1, and at full level between them.
    const bed = (at, voice = 0.1, fade = '') => `[{ at: 0, cause: 'first', role: 'music', ambience: { length: 3, level: 0.1, drift: 0${fade} } }, { at: ${at}, cause: 'door', voice: { pitch: 220, level: ${voice} } }]`;
    assert.deepEqual(warned(bed(0.25)).said, []);
    assert.deepEqual(warned(bed(2.75)).said, []);
    assert.equal(warned(bed(1)).said.length, 1);
    // Over a 0.1 s fade the bed is at its full 0.2 by 0.25 s, over a voice at 0.1.
    assert.equal(warned(bed(0.25, 0.1, ', fade: 0.1')).said.length, 1);
    // The raised cosine's 0.029 sits under a voice at 0.04, where a linear
    // ramp's 0.05 would not.
    assert.deepEqual(warned(bed(0.25, 0.04)).said, []);
  });
  await t.test('an ambience rising over a voice still held, judged on each frame of its attack and hold', () => {
    // A voice at 0.15 held 2 s from 0.125 s is under the bed once it passes 0.15
    // at 0.67 s; held 0.25 s it ends at 0.375 s, where the bed is 0.062.
    const held = (hold) => `[{ at: 0, cause: 'first', role: 'music', ambience: { length: 3, level: 0.1, drift: 0 } }, { at: 0.125, cause: 'door', voice: { pitch: 220, level: 0.15, hold: ${hold} } }]`;
    assert.equal(warned(held(2)).said.length, 1);
    assert.deepEqual(warned(held(0.25)).said, []);
  });
  await t.test("a music voice's tail falls from the voice's start, not after its attack", () => {
    // A 1.5 s tail at 0.5 is 0.2 at 0.2 s and 0.0008 at 1.4 s, around a voice at 0.05.
    const music = "{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, attack: 1, decay: 0.01, partials: [[1, 0.0001]], tail: { level: 0.5, length: 1.5 } } }";
    const voice = (at) => `[${music}, { at: ${at}, cause: 'door', voice: { pitch: 220, level: 0.05 } }]`;
    assert.equal(warned(voice(0.25)).said.length, 1);
    assert.deepEqual(warned(voice(1.375)).said, []);
  });
  await t.test("an ambience's grains heard at their documented peak, under grains.level, against a voice", () => {
    // grains.level 0.05 against a voice at 0.03: a 200 ms grain peaks near its
    // level; a 3 ms one 16 dB under it; and a 20 ms one at 60 Hz, whose quarter
    // cycle outlasts the envelope's peak, 9 dB under it.
    const grains = (length, more = '') => `[{ at: 0, cause: 'first', role: 'music', ambience: { length: 3, level: 0, ${more}grains: { rate: 50, length: ${length}, level: 0.05 } } }, { at: 1, cause: 'door', voice: { pitch: 220, level: 0.03 } }]`;
    assert.equal(warned(grains(0.2)).said.length, 1);
    assert.deepEqual(warned(grains(0.003)).said, []);
    assert.equal(warned(grains(0.02)).said.length, 1);
    assert.deepEqual(warned(grains(0.02, 'colour: 60, band: 0.1, drift: 0, ')).said, []);
  });
  await t.test("an ambience's loudest grain found across its band and at a negative crest", () => {
    // 20 ms grains at 0.05: from 125 to 500 Hz, the 250 Hz crest meets the
    // envelope's peak at 1 ms, 0.035, though the top pitch reaches 0.030; at
    // 500 Hz alone the crest at 1.5 ms is negative, 0.030, its positive ones 0.023.
    const grains = (more, voice) => `[{ at: 0, cause: 'first', role: 'music', ambience: { length: 3, level: 0, drift: 0, ${more}, grains: { rate: 50, level: 0.05, spread: 0 } } }, { at: 1, cause: 'door', voice: { pitch: 220, level: ${voice} } }]`;
    assert.equal(warned(grains('colour: 250, band: 2', 0.032)).said.length, 1);
    assert.equal(warned(grains('colour: 500, band: 0.01', 0.026)).said.length, 1);
    assert.deepEqual(warned(grains('colour: 500, band: 0.01', 0.031)).said, []);
  });
  await t.test('noise grains heard by their power, which their rise and fall alone shape at any pitch', () => {
    // At 0.05, a 1 ms grain peaks at 0.0027 as noise, 19 dB over the 0.0003 a
    // sine from 0 reaches at 80 Hz; a 20 ms one at 60 Hz at 0.035, where the
    // sine reaches 0.018.
    const grains = (colour, length, noise, voice) => `[{ at: 0, cause: 'first', role: 'music', ambience: { length: 3, level: 0, drift: 0, band: 0.01, colour: ${colour}, grains: { rate: 50, length: ${length}, level: 0.05, spread: 0${noise} } } }, { at: 1, cause: 'door', voice: { pitch: 220, level: ${voice} } }]`;
    assert.equal(warned(grains(80, 0.001, ', noise: true', 0.002)).said.length, 1);
    assert.deepEqual(warned(grains(80, 0.001, '', 0.002)).said, []);
    assert.deepEqual(warned(grains(80, 0.001, ', noise: true', 0.003)).said, []);
    assert.equal(warned(grains(60, 0.02, ', noise: true', 0.03)).said.length, 1);
    assert.deepEqual(warned(grains(60, 0.02, ', noise: false', 0.03)).said, []);
  });
  await t.test('two stings on one beat', () => {
    const sting = (at) => `{ at: ${at}, cause: 'first', role: 'sting', voice: { pitch: 880, decay: 0.3, level: 0.2 } }`;
    assert.deepEqual(warned(`[${door}, ${sting(1)}]`, beat()).said, []);
    assert.deepEqual(warned(`[${door}, ${sting(1)}, ${sting(1.125)}]`, beat()).said, ['warning: beat 0 at 1 s carries 2 stings, at 1 s, 1.125 s: keep one']);
  });
  await t.test('a sting louder than the hit it answers, and one under it', () => {
    const sting = (level) => `{ at: 1, cause: 'first', role: 'sting', voice: { pitch: 880, decay: 0.3, level: ${level} } }`;
    assert.deepEqual(warned(`[${door}, ${sting(0.9)}]`, beat()).said,
      ['warning: the sting at 1 s (first) is not quieter than the sound at 1 s (door) it plays with: lower the sting, or bring it forward only on a beat marked forward and drop it back after']);
    assert.deepEqual(warned(`[${door}, ${sting(0.2)}]`, beat()).said, []);
  });
  await t.test('a loud sting that starts after the hit\'s attack and hold', () => {
    const sting = (at) => `{ at: ${at}, cause: 'first', role: 'sting', voice: { pitch: 880, decay: 0.3, level: 0.7 } }`;
    assert.deepEqual(warned(`[${door}, ${sting(1.2)}]`).said, []);
    assert.deepEqual(warned(`[${door}, ${sting(1.5)}]`).said, []);
  });
  await t.test('a role that is not music or sting', () => {
    const { error } = warned("[{ at: 1, cause: 'first', role: 'score', voice: { pitch: 110 } }]");
    assert.ok(error, 'refused');
    assert.match(error.message, /^the sound at 1 s takes a role of 'music' or 'sting', or none, got score$/);
  });
  await t.test('a role of null, which is none', () => {
    assert.deepEqual(warned("[{ at: 1, cause: 'first', role: null, voice: { pitch: 110 } }]"), { error: null, said: [] });
  });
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

// A note can move while it sounds: its pitch bends and swings, a filter opens
// and closes over it, and distance takes its level and its highs. Each is off
// unless given, so a voice without them builds the graph it always did.

const graph = (record) => record.nodes.map((n) => [n.kind, n.at, n.end,
  Object.entries(n).filter(([, p]) => p && p.kind === 'param').map(([k, p]) => [k, p.value, p.events]),
  n.to.map((t) => (t.kind === 'param' ? `param of ${record.nodes.indexOf(t.owner)}` : record.nodes.indexOf(t)))]);
const built = (spec, name = 'a', at = 0.5) => {
  const { Context, record } = fakeAudio();
  const out = voice(new Context(2, RATE * 4, RATE), rng(1), name, at, spec);
  return { record, out };
};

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

// The recorded graph cannot be heard, so `hear` plays the node kinds a voice
// builds as Web Audio defines them, mono, one sample at a time: an
// oscillator's frequency is (value + inputs) x 2^((detune + inputs) / 1200),
// integrated into its phase from its start; a biquad is the Audio EQ cookbook,
// reading a low- or high-pass Q in dB and a band-pass Q as a ratio; a panner
// passes its input. `tone` is the windowed amplitude at one frequency.
const hear = (record, out, seconds) => {
  const n = Math.round(seconds * RATE);
  const from = new Map();
  for (const m of record.nodes) for (const t of m.to) from.set(t, [...(from.get(t) || []), m]);
  const heard = new Map();
  const value = (p, t) => {
    let v = p.value, t0 = 0;
    for (const [kind, x, when] of p.events) {
      if (when > t) {
        if (kind === 'linearRampToValueAtTime') return v + ((x - v) * (t - t0)) / (when - t0);
        if (kind === 'exponentialRampToValueAtTime') return v * (x / v) ** ((t - t0) / (when - t0));
        return v;
      }
      [v, t0] = [x, when];
    }
    return v;
  };
  const sum = (target) => {
    const parts = (from.get(target) || []).map(play);
    return Float64Array.from({ length: n }, (_, i) => parts.reduce((s, x) => s + x[i], 0));
  };
  const param = (p) => { const extra = sum(p); return (i) => value(p, i / RATE) + extra[i]; };
  const play = (node) => {
    if (heard.has(node)) return heard.get(node);
    const y = new Float64Array(n);
    if (node.kind === 'oscillator') {
      const [f, d] = [param(node.frequency), param(node.detune)];
      let phase = 0;
      for (let i = Math.ceil(node.at * RATE); i < n && (node.end === null || i < node.end * RATE); i++) {
        y[i] = Math.sin(phase);
        phase += (2 * Math.PI * f(i) * 2 ** (d(i) / 1200)) / RATE;
      }
    } else if (node.kind === 'bufferSource') {
      const data = node.buffer.getChannelData(0);
      for (let i = Math.ceil(node.at * RATE), j = 0; i < n && j < data.length; i++, j++) y[i] = data[j];
    } else if (node.kind === 'gain') {
      const [x, g] = [sum(node), param(node.gain)];
      for (let i = 0; i < n; i++) y[i] = x[i] * g(i);
    } else if (node.kind === 'biquadFilter') {
      const [x, f, q] = [sum(node), param(node.frequency), param(node.Q)];
      let [x1, x2, y1, y2] = [0, 0, 0, 0];
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * f(i)) / RATE, c = Math.cos(w);
        const alpha = Math.sin(w) / (2 * (node.type === 'bandpass' ? q(i) : 10 ** (q(i) / 20)));
        const b = { lowpass: [(1 - c) / 2, 1 - c, (1 - c) / 2], highpass: [(1 + c) / 2, -(1 + c), (1 + c) / 2], bandpass: [alpha, 0, -alpha] }[node.type];
        y[i] = (b[0] * x[i] + b[1] * x1 + b[2] * x2 + 2 * c * y1 - (1 - alpha) * y2) / (1 + alpha);
        [x2, x1, y2, y1] = [x1, x[i], y1, y[i]];
      }
    } else if (node.kind === 'stereoPanner') y.set(sum(node));
    else throw new Error(`hear cannot play a ${node.kind}`);
    heard.set(node, y);
    return y;
  };
  return play(out);
};
const tone = (y, hz, from, to) => {
  let [re, im, weight] = [0, 0, 0];
  for (let i = Math.round(from * RATE), a = i, b = Math.round(to * RATE); i < b; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - a)) / (b - a));
    re += w * y[i] * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += w * y[i] * Math.sin((2 * Math.PI * hz * i) / RATE);
    weight += w;
  }
  return (2 * Math.hypot(re, im)) / weight;
};
const dB = (x) => 20 * Math.log10(x);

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

test('the film scaffold sends a far sound more to the room unless its wet is given', async (t) => {
  const piece = scaffold(t, {
    SOUNDS: "[{ at: 1, cause: 'first', voice: { pitch: 220 } }, { at: 1, cause: 'first', voice: { pitch: 220, distance: 1 } },"
      + " { at: 1, cause: 'first', voice: { pitch: 220, distance: 0.5 } }, { at: 1, cause: 'first', wet: 0.1, voice: { pitch: 220, distance: 1 } }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  const sends = record.nodes.filter((n) => n.kind === 'stereoPanner').map((p) => p.to[0].gain.value);
  assert.deepEqual(sends, [0.25, 1, 0.625, 0.1]);
});

test('the film scaffold lets a sound lead or trail its cause by the seconds it declares, and places a declared off-screen cause', async (t) => {
  const fill = {
    SHOTS: "[['one', 2], ['two', 2]]",
    ELEMENTS: "[{ name: 'a', enter: 1, exit: 2 }, { name: 'shore', enter: 2, exit: DUR }]",
    SOUNDS: "[{ at: 0.5, cause: 'a', lead: 0.5, voice: { pitch: 330 } },"
      + " { at: 2.5, cause: 'a', trail: 0.5, voice: { pitch: 330 } },"
      + " { at: 1, cause: 'shore', lead: 1, ambience: { length: 3, fade: 0.5 } },"
      + " { at: 3, cause: 'gate', offscreen: { side: 'left', distance: 0.6 }, voice: { pitch: 180, pan: 0.5 } },"
      + " { at: 3, cause: 'gate', offscreen: { side: 'right', distance: 0 }, voice: { pitch: 180 } }]",
  };
  const solved = solve(scaffold(t, fill));
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.sounds.map((c) => [c.frame, c.name]),
    [[12, 'a 12 1'], [60, 'a 60 1'], [24, 'shore 24 1'], [72, 'gate 72 1'], [72, 'gate 72 2']], 'each is still named by its cause and frame');
  const { Context, record } = fakeAudio();
  await renderSound(scaffold(t, fill), solved, { OfflineAudioContext: Context });
  const placed = record.nodes.filter((n) => n.kind === 'stereoPanner').map((p) => [p.pan.value, p.to[0].gain.value]);
  // Each send also makes up what the fold to one channel loses at pan 0.8.
  const fold = Math.sin((2.8 * Math.PI) / 4);
  assert.deepEqual(placed.slice(2), [[-0.8, (0.25 + 0.75 * 0.6) / fold], [0.8, 0.25 / fold]], 'the declared side and distance place the voice');

  for (const [row, message] of [
    ["{ at: 0.5, cause: 'a', lead: 0.4, voice: { pitch: 330 } }", /the sound at 0.5 s has no cause on screen: a/],
    ["{ at: 2.5, cause: 'a', trail: 0.4, voice: { pitch: 330 } }", /the sound at 2.5 s has no cause on screen: a/],
    ["{ at: 2, cause: 'a', voice: { pitch: 330 } }", /the sound at 2 s has no cause on screen: a/],
    ["{ at: 2, voice: { pitch: 330 } }", /^the sound at 2 s has no cause key: add cause: 'name' of the element on screen that makes it, or offscreen: \{ side, distance \} for one never shown$/],
    ["{ at: 2, cause: null, voice: { pitch: 330 } }", /^the sound at 2 s has no cause key: add cause: /],
    ["{ at: 0.5, cause: 'a', lead: -1, voice: { pitch: 330 } }", /the sound at 0.5 s must lead or trail by seconds/],
    ["{ at: 1.5, cause: 'a', offscreen: { side: 'left', distance: 0.5 }, voice: { pitch: 330 } }", /declares its cause off screen, but a is on screen then/],
    ["{ at: 3, cause: 'gate', offscreen: { side: 'up', distance: 0.5 }, voice: { pitch: 330 } }", /off-screen side of 'left' or 'right'/],
    ["{ at: 3, cause: 'gate', offscreen: { side: 'left', distance: 2 }, voice: { pitch: 330 } }", /a distance from 0 to 1/],
    ["{ at: 3, cause: 'gate', offscreen: { side: 'left', distance: 0.5 }, ambience: { length: 1 } }", /must be a voice with an off-screen side/],
    ["{ at: 3, cause: 'gate', offscreen: { side: 'left', distance: 0.5 }, voice: null, ambience: { length: 1 } }", /must be a voice with an off-screen side/],
    ["{ at: 3, cause: 'gate', offscreen: { side: 'left', distance: 0.5 }, voice: 'loud' }", /^sound 0 has a voice that is not an object, got "loud"/],
    ["{ at: 3, cause: 'gate', lead: 1, offscreen: { side: 'left', distance: 0.5 }, voice: { pitch: 330 } }", /and no lead or trail/],
    ["{ at: 3, cause: 'gate', offscreen: 0, voice: { pitch: 330 } }", /^sound 0 has an offscreen that is not an object, got 0: give its keys, such as \{ side: 'left', distance: 0.5 \}$/],
    ["{ at: 3, cause: 'gate', offscreen: '', voice: { pitch: 330 } }", /^sound 0 has an offscreen that is not an object, got ""/],
    ["{ at: 3, cause: 'gate', offscreen: 'left', voice: { pitch: 330 } }", /^sound 0 has an offscreen that is not an object, got "left"/],
    ["{ at: 3, cause: 'gate', offscreen: false, voice: { pitch: 330 } }", /^sound 0 has an offscreen that is not an object, got false/],
    ["{ at: 3, cause: 'gate', offscreen: [{ side: 'left', distance: 0.5 }], voice: { pitch: 330 } }", /^sound 0 has an offscreen that is not an object, got /],
  ]) assert.match(solve(scaffold(t, { ...fill, SOUNDS: `[${row}]` })).stages.error.message, message);
  // An offscreen left as null counts as left out: the row keeps its on-screen cause.
  assert.equal(solve(scaffold(t, { ...fill, SOUNDS: "[{ at: 1.5, cause: 'a', offscreen: null, voice: { pitch: 330 } }]" })).stages.error, null);
  for (const row of ['{ at: 1, x: 10, y: 10 }', '{ at: 1, cause: null, x: 10, y: 10 }']) {
    assert.match(solve(scaffold(t, { ...fill, CONTACTS: `[${row}]` })).stages.error.message,
      /^the contact at 1 s has no cause key: add cause: 'name' of the element on screen that touches$/);
  }
});

test('the film scaffold pans an off-screen voice to its side and keeps it within 2 dB of the centre when folded to mono', async (t) => {
  const piece = scaffold(t, {
    SOUNDS: "[{ at: 1, cause: 'gate', offscreen: { side: 'left', distance: 0.5 }, voice: { pitch: 180 } },"
      + " { at: 1, cause: 'gate', offscreen: { side: 'right', distance: 0.5 }, voice: { pitch: 180 } }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  // A stereo panner takes a mono voice to cos and sin of (pan + 1) pi / 4 (Web
  // Audio's equal-power law); a phone folds the two to (L + R) / 2. Installed
  // Edge 154 rendered a voice through core/sound.js to the same figures: 1.84 dB
  // under the centre at pan 0.8, and 3.01 dB at pan 1.
  const sides = (pan) => [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)];
  const fold = (pan) => (sides(pan)[0] + sides(pan)[1]) / 2;
  const mono = (pan) => 20 * Math.log10(fold(pan) / fold(0));
  const pans = record.nodes.filter((n) => n.kind === 'stereoPanner').map((p) => p.pan.value);
  assert.deepEqual(pans.map(Math.sign), [-1, 1], 'each leans to its declared side');
  for (const pan of pans) {
    const [l, r] = sides(Math.abs(pan));
    assert.ok(20 * Math.log10(r / l) >= 15, `pan ${pan} leans only ${20 * Math.log10(r / l)} dB to its side`);
    assert.ok(mono(pan) > -2, `pan ${pan} loses ${-mono(pan)} dB in mono`);
  }
  assert.ok(mono(1) < -3, 'a hard pan would lose 3 dB in mono, so the bound tells the two apart');
});

test("the film scaffold's room reaches both sides of a panned voice, as loud as a centred voice's", async (t) => {
  const piece = scaffold(t, {
    SOUNDS: "[{ at: 1, cause: 'first', voice: { pitch: 220 } }, { at: 1, cause: 'first', voice: { pitch: 220, pan: 1 } },"
      + " { at: 1, cause: 'first', voice: { pitch: 220, pan: -0.8, distance: 0.5 } }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  // What each side of the room takes of a voice, followed from its panner: the
  // equal-power law on a mono voice, a gain held to one channel folding the two
  // to (L + R) / 2, each gain's level, and a convolver fed one channel feeding
  // both sides of its impulse.
  const sides = (pan) => [Math.cos(((pan + 1) * Math.PI) / 4), Math.sin(((pan + 1) * Math.PI) / 4)];
  const reaches = (p) => {
    let at = p.to[0], ch = sides(p.pan.value);
    for (; at.kind !== 'convolver'; at = at.to[0]) {
      if (at.channelCountMode === 'explicit' && at.channelCount === 1) ch = [(ch[0] + ch[1]) / 2];
      ch = ch.map((v) => v * at.gain.value);
    }
    return ch.length === 1 ? [ch[0], ch[0]] : ch;
  };
  const dB = (v) => 20 * Math.log10(v);
  const [centre, hard, far] = record.nodes.filter((n) => n.kind === 'stereoPanner').map(reaches);
  const SEND = 0.25;
  for (const [name, [l, r], send] of [['centred', centre, SEND], ['hard right', hard, SEND], ['far left', far, SEND + 0.75 * 0.5]]) {
    for (const [side, v] of [['left', l], ['right', r]]) {
      assert.ok(Math.abs(dB(v / (send * Math.SQRT1_2))) < 0.01, `the ${name} voice reaches the room's ${side} at ${dB(v).toFixed(2)} dB, not ${dB(send * Math.SQRT1_2).toFixed(2)} dB`);
    }
  }
});

test("the film scaffold's room follows a voice along its pan points, and a centred or fixed pan keeps its send", async (t) => {
  const piece = scaffold(t, {
    SOUNDS: "[{ at: 1, cause: 'first', voice: { pitch: 220, pan: [[0, -0.8], [1.5, 0.6], [2, 1]] } },"
      + " { at: 1, cause: 'first', voice: { pitch: 220 } }, { at: 1, cause: 'first', voice: { pitch: 220, pan: 1 } }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  const undo = (pan) => 0.25 / Math.sin(((pan + 2) * Math.PI) / 4);
  const [moving, centred, hard] = record.nodes.filter((n) => n.kind === 'stereoPanner').map((p) => p.to.find((n) => n.channelCount === 1).gain);
  assert.ok(Number.isFinite(moving.value), `the moving voice's send is ${moving.value}`);
  assert.equal(moving.value, undo(-0.8));
  assert.deepEqual(moving.events, [['setValueAtTime', undo(-0.8), 1], ['linearRampToValueAtTime', undo(-0.8), 1],
    ['linearRampToValueAtTime', undo(0.6), 2.5], ['linearRampToValueAtTime', undo(1), 3]], 'the send ramps along the pan points');
  assert.deepEqual([centred.value, centred.events, hard.value, hard.events], [0.25, [], undo(1), []]);
});

test("the film scaffold judges music over a swelling tail through its tail.rise", (t) => {
  const warned = (level) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { ELEMENTS: "[{ name: 'gust', enter: 0, exit: DUR }]", SOUNDS: "[{ at: 1, cause: 'gust', voice: { pitch: 220, partials: [[1, 0]], tail: { level: 0.5, rise: 1, length: 1, colour: 800 } } },"
      + ` { at: 1.75, cause: 'first', role: 'music', voice: { pitch: 110, hold: 1, level: ${level} } }]` })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error, said };
  };
  assert.deepEqual(warned(0.6), { error: null, said: ['warning: the music at 1.75 s (first) is not quieter than the sound at 1 s (gust) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after'] },
    'music entering at the swell, before its peak, is judged against it');
  assert.equal(warned(0.45).said.length, 1, 'three quarters through its rise the swell is at three quarters of its level, not yet full');
  assert.deepEqual(warned(0.3), { error: null, said: [] });
});

test('the film scaffold judges a swelling tail from its peak under music already playing', (t) => {
  const warned = (level) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { error } = solve(scaffold(t, { ELEMENTS: "[{ name: 'gust', enter: 0, exit: DUR }]", SOUNDS: `[{ at: 0.2, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: ${level} } },`
      + " { at: 1, cause: 'gust', voice: { pitch: 220, partials: [[1, 0]], tail: { level: 0.5, rise: 1, length: 1, colour: 800 } } }]" })).stages;
    const said = warn.mock.calls.map((c) => c.arguments[0]);
    warn.mock.restore();
    return { error, said };
  };
  assert.deepEqual(warned(0.05), { error: null, said: [] }, 'a swell rising out of a quiet bed is not covered by it');
  assert.deepEqual(warned(0.45), { error: null, said: [] }, 'the swell peaks over the bed');
  assert.deepEqual(warned(0.6), { error: null, said: ['warning: the music at 0.2 s (first) is not quieter than the sound at 1 s (gust) it plays with: lower the music, or bring it forward only on a beat marked forward and drop it back after'] },
    'a swell that never rises over the bed is covered by it');
  const warn = t.mock.method(console, 'warn', () => {});
  const { error } = solve(scaffold(t, { ELEMENTS: "[{ name: 'gust', enter: 0, exit: DUR }]", SOUNDS: "[{ at: 0.2, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.6 }, gain: [[0.2, 1], [1.5, 1], [1.55, 0.1]] },"
    + " { at: 1, cause: 'gust', voice: { pitch: 220, partials: [[1, 0]], tail: { level: 0.5, rise: 1, length: 1, colour: 800 } }, gain: [[1, 0], [1.5, 0], [1.55, 1]] }]" })).stages;
  const said = warn.mock.calls.map((c) => c.arguments[0]);
  warn.mock.restore();
  assert.deepEqual({ error, said }, { error: null, said: [] }, 'a rise frame its gain keys silence is not read at the peak');
});

test('the film scaffold plays each sound in the room of its place, and in ROOM outside every place', async (t) => {
  const fill = {
    SHOTS: "[['one', 2], ['two', 2]]",
    ELEMENTS: "[{ name: 'hall', enter: 0, exit: 1.5 }, { name: 'yard', enter: 2, exit: DUR }, { name: 'a', enter: 0.5, exit: 1 },"
      + " { name: 'porch', enter: 1.25, exit: 1.5 }]",
    ROOMS: "{ hall: { size: 2.4 }, yard: { size: 0.4 }, porch: { size: 0.8 } }",
    SOUNDS: "[{ at: 0.5, cause: 'a', voice: { pitch: 330 } },"
      + " { at: 1.75, cause: 'one', voice: { pitch: 330 } },"
      + " { at: 1.5, cause: 'yard', lead: 0.5, voice: { pitch: 110 } },"
      + " { at: 3, cause: 'two', voice: { pitch: 330 } },"
      + " { at: 1, cause: 'gate', offscreen: { side: 'left', distance: 1 }, voice: { pitch: 180 } },"
      + " { at: 1.25, cause: 'one', voice: { pitch: 330 } }]",
  };
  const piece = scaffold(t, fill);
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  assert.deepEqual(solved.state.cues.sounds.map((c) => c.room), ['hall', null, 'yard', 'yard', 'hall', 'porch'],
    'a place of its own, else the latest place on screen to enter, else ROOM; a lead into a place plays in that place');
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const rooms = record.nodes.filter((n) => n.kind === 'convolver');
  const seeded = (name, opts) => room(new Context(2, RATE, RATE), rng(1), name, opts).buffer.getChannelData(0);
  assert.deepEqual(rooms.map((c) => c.buffer.getChannelData(0)),
    [seeded('room', { size: 1.6 }), seeded('room hall', { size: 2.4 }), seeded('room yard', { size: 0.4 }), seeded('room porch', { size: 0.8 })],
    "ROOM keeps its name, and each place's room is named by its place");
  const reach = (n) => (n.kind === 'convolver' ? n : reach(n.to[0]));
  assert.deepEqual(record.nodes.filter((n) => n.kind === 'stereoPanner').map((p) => rooms.indexOf(reach(p.to[0]))), [1, 0, 2, 2, 1, 3],
    "each voice's send reaches its place's room");
  assert.match(solve(scaffold(t, { ...fill, ROOMS: '{ cellar: {} }' })).stages.error.message, /the room for cellar has no element of that name/);
});

test('the film scaffold takes a sound\'s room and a contact\'s depth only from rows seen in the shot playing', (t) => {
  // Intercut places: both rows span the film, but each is seen only in its shots.
  const cues = solve(scaffold(t, {
    SHOTS: "[['one', 2], ['two', 1], ['three', 1]]",
    ELEMENTS: "[{ name: 'hall', enter: 0, exit: DUR, shots: ['one', 'three'] }, { name: 'yard', enter: 0, exit: DUR, shots: ['two'] },"
      + " { name: 'thing', enter: 0, exit: DUR, depth: 0, shots: ['one', 'three'] }, { name: 'thing', enter: 0, exit: DUR, depth: 2, shots: ['two'] }]",
    ROOMS: '{ hall: {}, yard: {} }',
    SOUNDS: "[{ at: 0.5, cause: 'thing', voice: { pitch: 330 } }, { at: 2.5, cause: 'thing', voice: { pitch: 330 } }, { at: 3.5, cause: 'thing', voice: { pitch: 330 } }]",
    CAMERA: '[{ at: 0, x: 900, y: 360 }]',
    CONTACTS: "[{ at: 0.5, cause: 'thing', x: 640, y: 360 }, { at: 2.5, cause: 'thing', x: 640, y: 360 }]",
  })).state.cues;
  assert.deepEqual(cues.sounds.map((c) => c.room), ['hall', 'yard', 'hall']);
  assert.deepEqual(cues.contacts.map((c) => c.x), [640, 640 - 2 * 260], 'the contact in two moves at the depth of the row seen there');
});

// An ambience is the sound of a place: a wide bed of seeded noise in a band
// whose colour and level wander, rising from silence and falling back to it.

const { ambience } = require('../core/sound.js');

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

test('the film scaffold plays an ambience row as a bed, out of the room unless its wet is given', async (t) => {
  const piece = scaffold(t, {
    SOUNDS: "[{ at: 0.5, cause: 'first', ambience: { length: 3, fade: 1 } }, { at: 1, cause: 'first', voice: { pitch: 220 } },"
      + " { at: 0.5, cause: 'first', wet: 0.4, ambience: { length: 3, fade: 1 } }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const [bed, wet] = record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.equal(bed.at, 0.5);
  assert.equal(bed.buffer.length, 3 * RATE);
  assert.equal(bed.to[0].gain.value, 0, 'the bed is already the place, so it stays out of the room');
  assert.equal(wet.to[0].gain.value, 0.4, 'a bed given wet takes that much room');
});

test("the film scaffold's room takes noise grains on both sides as it takes a voice, and leaves other ambiences' sends as they were", async (t) => {
  const piece = scaffold(t, {
    SOUNDS: "[{ at: 0.5, cause: 'first', wet: 0.25, ambience: { length: 3, level: 0, grains: { rate: 50, level: 0.05, noise: true } } },"
      + " { at: 0.5, cause: 'first', ambience: { length: 3, grains: { rate: 50, level: 0.05, noise: true } } },"
      + " { at: 0.5, cause: 'first', wet: 0.25, ambience: { length: 3, grains: { rate: 50, level: 0.05 } } },"
      + " { at: 0.5, cause: 'first', wet: 0.25, ambience: { length: 3, grains: { rate: 50, level: 0.05, noise: false } } }]",
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  const [noisy, dry, sine, off] = record.nodes.filter((n) => n.kind === 'bufferSource').map((b) => b.to[0]);
  // core places each grain at a seeded G from 0 to 1 at cos and sin of G pi / 2;
  // a send held to one channel folds the two to (L + R) / 2, which a convolver
  // fed one channel feeds to both sides. A centred voice reaches each side at
  // its send / sqrt 2.
  const places = Array.from({ length: 1000 }, (_, i) => ((i + 0.5) / 1000) * (Math.PI / 2));
  const reach = (theta) => ((Math.cos(theta) + Math.sin(theta)) / 2) * noisy.gain.value;
  const dB = (v) => 20 * Math.log10(v / (0.25 * Math.SQRT1_2));
  assert.deepEqual([noisy.channelCount, noisy.channelCountMode], [1, 'explicit'], 'the noise grains fold to one channel');
  const mean = Math.sqrt(places.reduce((a, th) => a + reach(th) ** 2, 0) / places.length);
  assert.ok(Math.abs(dB(mean)) < 0.01, `a grain reaches each side of the room at ${dB(mean).toFixed(3)} dB of a centred voice, on average`);
  assert.ok(Math.abs(dB(reach(Math.PI / 4)) - 0.87) < 0.01 && Math.abs(dB(reach(0)) + 2.14) < 0.01,
    `a centred grain reaches it at ${dB(reach(Math.PI / 4)).toFixed(2)} dB, a hard-panned one at ${dB(reach(0)).toFixed(2)} dB`);
  assert.equal(dry.gain.value, 0, 'noise grains given no wet stay out of the room');
  for (const send of [sine, off]) {
    assert.deepEqual([send.gain.value, send.channelCount === 1], [0.25, false], 'sine grains keep their stereo send at their wet');
  }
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

test('a sound given no spec object, or a scaffold row with no sound, is refused by name', async (t) => {
  const { Context } = fakeAudio();
  const ctx = new Context(2, RATE, RATE);
  for (const bad of [null, 3, 'loud', [1]]) {
    assert.throws(() => voice(ctx, rng(1), 'x', 0, bad), /^RangeError: voice x: spec must be an object/);
    assert.throws(() => ambience(ctx, rng(1), 'x', 0, bad), /^RangeError: ambience x: spec must be an object/);
    assert.throws(() => room(ctx, rng(1), 'r', bad), /^RangeError: room r: opts must be an object/);
  }
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 440, tail: Symbol('breath') }), /^RangeError: voice x: tail must be an object of its keys, got Symbol\(breath\)$/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: Symbol('a') }), /^RangeError: voice x: pitch must be .*, got Symbol\(a\)$/);
  for (const row of ["{ at: 1, cause: 'first' }", "{ at: 1, cause: 'first', voice: null }"]) {
    assert.match(solve(scaffold(t, { SOUNDS: `[${row}]` })).stages.error.message, /the sound at 1 s \(first\) has no sound spec: give one of /);
  }
  // A row with no cause says so, never "undefined".
  assert.match(solve(scaffold(t, { SOUNDS: '[{ at: 1 }]' })).stages.error.message, /^the sound at 1 s \(no cause\) has no sound spec: give one of /);
  // A row with two sound keys is refused, on screen and off.
  for (const row of ["{ at: 1, cause: 'first', voice: { pitch: 220 }, ambience: { length: 1 } }",
    "{ at: 1, cause: 'first', offscreen: { side: 'left', distance: 0.5 }, voice: { pitch: 220 }, ambience: { length: 1 } }"]) {
    assert.match(solve(scaffold(t, { SOUNDS: `[${row}]` })).stages.error.message,
      /^the sound at 1 s \(first\) has both a voice and an ambience: keep one, or split them into two rows$/);
  }
});

test('the film scaffold plays all core/sound.js and core/instruments.js synthesisers and reverb with uniform ducking, panning and stem splitting', async (t) => {
  const { soundStems } = require('../tools/contact-sheet.js');
  const piece = scaffold(t, {
    ELEMENTS: "[{ name: 'cave', enter: 0, exit: DUR }]",
    ROOM: "{ kind: 'reverb', size: 1.6, z: 0.25 }",
    ROOMS: "{ cave: { reverb: { size: 2.2, z: 0.4, dark: 700 } } }",
    SOUNDS: '['
      + "{ at: 0, cause: 'first', role: 'music', instrument: { kind: 'strings', pitch: 110, length: 3.5, level: 0.15 } },"
      + "{ at: 0.2, cause: 'cave', formant: { pitch: 220, formants: 'o', hold: 0.2, level: 0.4 }, pan: -0.5 },"
      + "{ at: 0.5, cause: 'cave', bowed: { pitch: 293.66, hold: 0.2, level: 0.4 }, pan: [[0, -0.3], [0.2, 0.3]] },"
      + "{ at: 0.8, cause: 'cave', reed: { pitch: 329.63, hold: 0.2, level: 0.4 } },"
      + "{ at: 1.1, cause: 'cave', impact: { pitch: 180, material: 'wood', level: 0.5 } },"
      + "{ at: 1.4, cause: 'cave', shaker: { length: 0.25, rate: 120, level: 0.3 } },"
      + "{ at: 1.7, cause: 'cave', friction: { length: 0.25, speed: 0.4, level: 0.3 } },"
      + "{ at: 2.0, cause: 'cave', bubble: { radius: 3, level: 0.35 } },"
      + "{ at: 2.3, cause: 'cave', wind: { length: 0.3, speed: [[0, 0.2], [0.15, 1.2], [0.3, 0.2]], level: 0.35 } },"
      + "{ at: 2.7, cause: 'cave', chip: { length: 0.15, wave: 'pulse', pitch: 523.25, level: 0.3 } },"
      + "{ at: 3.0, cause: 'cave', instrument: { kind: 'marimba', pitch: 392, length: 0.5, level: 0.4, pan: 0.4 } },"
      + "{ at: 3.3, cause: 'cave', foley: [{ dt: 0, pan: -0.2, impact: { pitch: 150, level: 0.45 } }, { dt: 0.1, pan: 0.2, friction: { length: 0.2, speed: 0.5, level: 0.25 } }] }"
      + ']',
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  assert.equal(solved.state.cues.ducks.length, 11, 'every non-ambience caused engine feeds DUCK');
  const stems = soundStems(solved.state.cues.sounds);
  assert.ok(stems && stems.events.length === 11, 'soundStems classifies all unlocked scaffold engines');
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const convolvers = record.nodes.filter((n) => n.kind === 'convolver');
  assert.equal(convolvers.length, 2, 'ROOM and cave ROOMS both build reverb convolvers');
  assert.ok(convolvers.every((c) => c.normalize === false), 'reverb convolvers keep normalize = false');

  for (const [bad, message] of [
    ["[{ at: 1, cause: 'first', impact: 120 }]", /^sound 0 has an impact that is not an object/],
    ["[{ at: 1, cause: 'first', foley: [] }]", /^sound 0 has a foley that is not a non-empty list/],
    ["[{ at: 1, cause: 'first', foley: [{}] }]", /^sound 0's foley cue 0 must hold impact or friction \(or drum, texture or bubble\)$/],
    ["[{ at: 1, cause: 'first', instrument: { kind: 'kazoo', pitch: 220 } }]", /^sound 0's instrument: recipe: kind must be one of/],
    ["[{ at: 1, cause: 'first', impact: { pitch: 180 }, bowed: { pitch: 220 } }]", /^the sound at 1 s \(first\) has both a bowed and an impact: keep one/],
    ["[{ at: 1, cause: 'first', impact: { pitch: 180 }, pan: 2 }]", /^sound 0 has a pan that is not in -1\.\.1/],
  ]) assert.match(solve(scaffold(t, { SOUNDS: bad })).stages.error?.message ?? 'no refusal', message, bad);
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

// A second that is not a number reaches the retime in every timed table: each
// refuses it by its row before the tempo reads it, and a refusal prints a NaN
// or Infinity nested in a list or object as written.
test('the film scaffold refuses an at that is not a finite number in every timed table, and prints a nested NaN as written', async (t) => {
  const error = (fill) => solve(scaffold(t, { ELEMENTS: "[{ name: 'thing', enter: 0, exit: DUR }]", BEATS: '[]', ...fill })).stages.error;
  const refuse = (what, table, row) => t.test(`a Symbol as the at of ${what}`, () => {
    const e = error({ [table]: `[${row.replace('AT', "Symbol('t')")}]` });
    assert.ok(e, `${row} is refused`);
    assert.equal(e.message, `${what} has an at that is not a finite number of seconds, got Symbol(t): give the second it comes at, such as 1.5`);
  });
  await refuse('sound 0', 'SOUNDS', "{ at: AT, cause: 'thing', voice: { pitch: 220 } }");
  await refuse('contact 0', 'CONTACTS', "{ at: AT, cause: 'thing', x: 10, y: 10 }");
  await refuse('beat 0', 'BEATS', "{ at: AT, intensity: 0.5, element: 'thing', changes: 'x' }");
  await refuse('camera key 0', 'CAMERA', '{ at: AT, x: 100 }');
  await t.test('a string and Infinity as the at of a sound', () => {
    for (const [at, got] of [["'1'", '"1"'], ['Infinity', 'Infinity']]) {
      assert.equal(error({ SOUNDS: `[{ at: ${at}, cause: 'thing', voice: { pitch: 220 } }]` }).message,
        `sound 0 has an at that is not a finite number of seconds, got ${got}: give the second it comes at, such as 1.5`);
    }
  });
  await t.test('a NaN or Infinity nested in a list or object is printed as written, not as null', () => {
    assert.equal(error({ ELEMENTS: "[{ name: 'thing', enter: 0, exit: DUR, shots: { a: [NaN, -Infinity, Infinity, 1] } }]" }).message.split(': put')[0],
      "element thing's shots is not a list of shot names, got {\"a\":[NaN,-Infinity,Infinity,1]}");
  });
});

// An enter, a lead and a trail go through the tempo like an at does, and a sound
// with no at has nothing to retime: each is refused by its row, not read as text,
// coerced or left to a raw TypeError.
test('the film scaffold refuses an enter, a lead or a trail that is not a finite number, and a sound with no at, by its row', async (t) => {
  const error = (fill) => solve(scaffold(t, { ELEMENTS: "[{ name: 'thing', enter: 0, exit: DUR }]", BEATS: '[]', ...fill })).stages.error;
  const enter = (value, got) => t.test(`an enter of ${value}`, () => {
    assert.equal(error({ ELEMENTS: `[{ name: 'thing', enter: ${value}, exit: DUR }]` })?.message,
      `element thing has an enter that is not a finite number of seconds, got ${got}: give the second it comes on, such as 0`);
  });
  await enter("Symbol('t')", 'Symbol(t)');
  await enter("'0.5'", '"0.5"');
  await enter('NaN', 'NaN');
  const side = (key, value, got) => t.test(`a ${key} of ${value}`, () => {
    assert.equal(error({ SOUNDS: `[{ at: 1, cause: 'thing', ${key}: ${value}, voice: { pitch: 220 } }]` })?.message,
      `sound 0 has a ${key} that is not a finite number of seconds, got ${got}: give the seconds it ${key}s by, such as 0.5`);
  });
  await side('lead', "'1'", '"1"');
  await side('lead', 'Infinity', 'Infinity');
  await side('trail', "Symbol('t')", 'Symbol(t)');
  await side('trail', 'NaN', 'NaN');
  await t.test('a sound with no at', () => {
    assert.equal(error({ SOUNDS: "[{ cause: 'thing', voice: { pitch: 220 } }]" })?.message,
      'sound 0 has no at: give the second it comes at, such as 1.5');
  });
});

// One seconds check serves every timed value, null counts as left out, and the
// at check runs before the voice and role checks.
test('the film scaffold refuses an exit, an ambience length or fade that is not a finite number, reads null as left out, and checks the at first', async (t) => {
  const error = (fill) => solve(scaffold(t, { ELEMENTS: "[{ name: 'thing', enter: 0, exit: DUR }]", BEATS: '[]', ...fill })).stages.error;
  const exit = (value, got) => t.test(`an exit of ${value}`, () => {
    assert.equal(error({ ELEMENTS: `[{ name: 'thing', enter: 0, exit: ${value} }]` })?.message,
      `element thing has an exit that is not a finite number of seconds, got ${got}: give the second it goes off, such as 3.2`);
  });
  await exit('NaN', 'NaN');
  await exit('Infinity', 'Infinity');
  await exit("'3'", '"3"');
  const ambience = (key, value, got, fix) => t.test(`an ambience ${key} of ${value}`, () => {
    assert.equal(error({ SOUNDS: `[{ at: 1, cause: 'thing', ambience: { length: 2, ${key}: ${value} } }]` })?.message,
      `sound 0 has an ambience ${key} that is not a finite number of seconds, got ${got}: ${fix}`);
  });
  await ambience('length', 'NaN', 'NaN', 'give the seconds it lasts, such as 3');
  await ambience('fade', "Symbol('t')", 'Symbol(t)', 'give the seconds it fades by, such as 0.5');
  await t.test('an enter of null reads as left out', () => {
    assert.match(error({ ELEMENTS: "[{ name: 'thing', enter: null, exit: DUR }]" })?.message, /^element thing must enter at 0 or later/);
  });
  await t.test('an ambience fade of null reads as left out and takes its default', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', ambience: { length: 2, fade: null } }]" }), null);
  });
  await t.test('an off-screen voice with a lead and trail of null reads them as left out', () => {
    assert.equal(error({ ELEMENTS: "[{ name: 'thing', enter: 0, exit: 0.5 }]",
      SOUNDS: "[{ at: 1, cause: 'thing', voice: { pitch: 220 }, lead: null, trail: null, offscreen: { side: 'left', distance: 0.5 } }]" }), null);
  });
  await t.test('a sound with no at and no voice is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ cause: 'thing' }]" })?.message, 'sound 0 has no at: give the second it comes at, such as 1.5');
  });
  await t.test('a sound with a null at and a bad role is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ at: null, cause: 'thing', role: 'x', voice: { pitch: 220 } }]" })?.message, 'sound 0 has no at: give the second it comes at, such as 1.5');
  });
  await t.test('a sound with a Symbol at and no voice is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ at: Symbol('t'), cause: 'thing' }]" })?.message,
      'sound 0 has an at that is not a finite number of seconds, got Symbol(t): give the second it comes at, such as 1.5');
  });
});

// Every timed table refuses a row with no at by its row, and an ambience must be an object.
test('the film scaffold refuses a beat, contact or camera key with no at by its row, and an ambience that is not an object', async (t) => {
  const error = (fill) => solve(scaffold(t, { ELEMENTS: "[{ name: 'thing', enter: 0, exit: DUR }]", BEATS: '[]', ...fill })).stages.error;
  const none = (what, table, row) => t.test(`${what} with no at, and with a null at`, () => {
    for (const at of ['', 'at: null, ']) {
      assert.equal(error({ [table]: `[${row(at)}]` })?.message, `${what} 0 has no at: give the second it comes at, such as 1.5`);
    }
  });
  await none('beat', 'BEATS', (at) => `{ ${at}intensity: 0.5, element: 'thing', changes: 'x' }`);
  await none('contact', 'CONTACTS', (at) => `{ ${at}cause: 'thing', x: 10, y: 10 }`);
  await none('camera key', 'CAMERA', (at) => `{ ${at}x: 100 }`);
  for (const [what, table, good] of [['sound', 'SOUNDS', "{ at: 1, cause: 'thing', voice: { pitch: 220 } }"], ['contact', 'CONTACTS', "{ at: 1, cause: 'thing', x: 10, y: 10 }"]]) {
    await t.test(`a null, hole or list ${what} row is refused as not an object by its index`, () => {
      for (const [row, got] of [['null', 'null'], ['', 'undefined'], ["['a', 1]", '["a",1]']]) {
        assert.equal(error({ [table]: `[${good}, ${row}, ${good}]` })?.message,
          `${what} 1 is not an object, got ${got}: give each row an object such as { at: 1.5 }`);
      }
    });
  }
  for (const [table, row] of [['ELEMENTS', "{ name: 'door', enter: 0, exit: DUR }"], ['SOUNDS', "{ at: 1.5, cause: 'door', voice: { pitch: 220 } }"], ['CONTACTS', "{ at: 1.5, cause: 'door', x: 100, y: 100 }"],
    ['BEATS', "{ at: 1.5, intensity: 0.5, element: 'door', changes: 'open' }"], ['CAMERA', '{ at: 0, x: 640, y: 360, zoom: 1 }']]) {
    await t.test(`a ${table} table that is not a list is refused by its name`, () => {
      for (const [value, got] of [['{}', '{}'], ["'ab'", '"ab"'], ['0', '0']]) {
        assert.equal(error({ [table]: value })?.message, `the ${table} table is not a list of rows, got ${got}: write it as a list, such as [${row}]`);
      }
    });
  }
  await t.test('a SHOTS that is not a list is refused by its name when the film loads', () => {
    for (const [value, got] of [['{}', '{}'], ["'ab'", '"ab"'], ['0', '0']]) {
      assert.throws(() => scaffold(t, { SHOTS: value }), (e) => e.message.endsWith(`: the SHOTS table is not a list of rows, got ${got}: write it as a list, such as [['first', 4]]`));
    }
  });
  await t.test('a SHOTS row that is not a pair, or whose seconds are not a positive finite number, is refused by its index when the film loads', () => {
    for (const [row, got] of [['null', 'null'], ['', 'undefined'], ['{}', '{}'], ["['b']", '["b"]'], ["['b', 1, 2]", '["b",1,2]']]) {
      assert.throws(() => scaffold(t, { SHOTS: `[['a', 2], ${row}, ['c', 1]]` }), (e) => e.message.endsWith(`: shot 1 is not a [name, seconds] pair, got ${got}: write each row as a pair, such as ['first', 4]`));
    }
    for (const [seconds, got] of [["'4'", '"4"'], ['0', '0'], ['-2', '-2'], ['NaN', 'NaN'], ['Infinity', 'Infinity'], ['null', 'null'], ['undefined', 'undefined']]) {
      assert.throws(() => scaffold(t, { SHOTS: `[['a', 2], ['b', ${seconds}], ['c', 1]]` }), (e) => e.message.endsWith(`: shot 1 has seconds that are not a positive finite number, got ${got}: give its length in seconds, such as 4`));
    }
  });
  await t.test('an empty SHOTS is refused by its name when the film loads', () => {
    assert.throws(() => scaffold(t, { SHOTS: '[]' }), (e) => e.message.endsWith(`: the SHOTS table has no rows: add at least one shot, such as ['first', 4]`));
  });
  await t.test('a SHOTS name that is not a non-blank string is refused by its index when the film loads', () => {
    for (const [name, got] of [['5', '5'], ["''", '""'], ['null', 'null'], ['undefined', 'undefined'], ['[]', '[]']]) {
      assert.throws(() => scaffold(t, { SHOTS: `[['a', 2], [${name}, 4]]` }), (e) => e.message.endsWith(`: shot 1 has a name that is not a non-blank string, got ${got}: name it with text, such as 'first'`));
    }
  });
  await t.test('a whitespace-only SHOTS name is refused like a blank ELEMENTS name', () => {
    for (const [name, got] of [["' '", '" "'], ["'\\t\\n'", '"\\t\\n"']]) {
      assert.throws(() => scaffold(t, { SHOTS: `[['a', 2], [${name}, 4]]` }), (e) => e.message.endsWith(`: shot 1 has a name that is not a non-blank string, got ${got}: name it with text, such as 'first'`));
    }
  });
  await t.test('a SHOTS name that repeats an earlier one is refused by its index when the film loads', () => {
    assert.throws(() => scaffold(t, { SHOTS: "[['a', 2], ['b', 1], ['a', 1]]" }), (e) => e.message.endsWith(`: shot 2 repeats the name "a" of shot 0: give each shot its own name`));
  });
  for (const [what, table, good] of [['beat', 'BEATS',"{ at: 1, intensity: 0.5, element: 'thing', changes: 'x' }"], ['camera key', 'CAMERA', '{ at: 1, x: 100 }']]) {
    await t.test(`a null, hole or list ${what} row is refused as not an object by its index`, () => {
      for (const [row, got] of [['null', 'null'], ['', 'undefined'], ["['a', 1]", '["a",1]']]) {
        assert.equal(error({ [table]: `[${good}, ${row}, ${good}]` })?.message,
          `${what} 1 is not an object, got ${got}: give each row an object such as { at: 1.5 }`);
      }
    });
  }
  await t.test('a string ambience is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', ambience: 'rain' }]" })?.message,
      'sound 0 has an ambience that is not an object, got "rain": give its keys, such as { length: 3 }');
  });
  await t.test('a list ambience is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', ambience: [3] }]" })?.message,
      'sound 0 has an ambience that is not an object, got [3]: give its keys, such as { length: 3 }');
  });
  await t.test('a falsy non-object ambience is refused by its row, even beside a voice', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', voice: { pitch: 220 }, ambience: 0 }]" })?.message,
      'sound 0 has an ambience that is not an object, got 0: give its keys, such as { length: 3 }');
  });
  await t.test('a string voice is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', voice: 'bell' }]" })?.message,
      'sound 0 has a voice that is not an object, got "bell": give its keys, such as { pitch: 220 }');
  });
  await t.test('a list voice is refused by its row', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', voice: [220] }]" })?.message,
      'sound 0 has a voice that is not an object, got [220]: give its keys, such as { pitch: 220 }');
  });
  await t.test('a falsy non-object voice is refused by its row, even beside an ambience', () => {
    assert.equal(error({ SOUNDS: "[{ at: 1, cause: 'thing', voice: 0, ambience: { length: 1 } }]" })?.message,
      'sound 0 has a voice that is not an object, got 0: give its keys, such as { pitch: 220 }');
  });
});

// A plucked string rendered offline: one period of seeded noise through a loop
// that averages as it goes. Its pitch is the loop's length and its fall the loss each pass.
const { pluck } = require('../core/sound.js');

const plucked = (spec, seed = 1, name = 'p', at = 0) => {
  const { Context } = fakeAudio();
  return pluck(new Context(1, RATE, RATE), rng(seed), name, at, spec);
};
// The fundamental by autocorrelation over `len` samples from `from`, between
// 0.8 and 1.25 of `guess`, refined by a parabola through the best lag and its neighbours.
const fundamental = (x, from, len, guess) => {
  const r = (lag) => { let s = 0; for (let i = from; i < from + len; i++) s += x[i] * x[i + lag]; return s; };
  let best = 0, top = -Infinity;
  for (let lag = Math.floor((RATE / guess) * 0.8); lag <= Math.ceil((RATE / guess) * 1.25); lag++) {
    const v = r(lag);
    if (v > top) [best, top] = [lag, v];
  }
  const [a, c] = [r(best - 1), r(best + 1)];
  return RATE / (best + (0.5 * (a - c)) / (a - 2 * top + c));
};
const rmsAt = (x, seconds) => {
  const from = Math.floor(seconds * RATE);
  let s = 0;
  for (let i = from; i < from + 0.05 * RATE; i++) s += x[i] * x[i];
  return Math.sqrt(s / (0.05 * RATE));
};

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

// The sound of contacts: one hit on a thing that rings, and many small things striking.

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

// Music under the caused sounds: the dip is worked out from the score, so it is
// pinned here at fixed times, with no signal to listen to.

const { ducking, duck } = require('../core/sound.js');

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

test('duck is one gain that follows the dip on the clock, and the film scaffold passes its music and stings through it, dry and in the room', async (t) => {
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  const g = duck(ctx, [{ at: 1, length: 0.5 }], { length: 4 });
  assert.equal(g.kind, 'gain');
  assert.deepEqual(g.gain.events[0], ['setValueAtTime', 1, 0]);
  assert.deepEqual(g.gain.events.slice(1).map(([m]) => m), Array(g.gain.events.length - 1).fill('linearRampToValueAtTime'));
  assert.deepEqual(g.gain.events.map(([, v, s]) => [s, v]), ducking([{ at: 1, length: 0.5 }], { length: 4 }));
  assert.equal(record.nodes.length, 1);

  const music = "{ at: 0, cause: 'first', role: 'music', voice: { pitch: 110, hold: 3, level: 0.05 } }";
  const sting = "{ at: 2, cause: 'first', role: 'sting', voice: { pitch: 880, decay: 0.4, level: 0.05 } }";
  const hit = "{ at: 1, cause: 'first', voice: { pitch: 220, attack: 0.01, hold: 0.2, level: 0.4 } }";
  const quiet = "{ at: 3, cause: 'first', voice: { pitch: 330, level: 0.02 } }";
  const built = async (fill) => {
    const piece = scaffold(t, fill);
    const solved = solve(piece);
    assert.equal(solved.stages.error, null);
    const audio = fakeAudio();
    await renderSound(piece, solved, { OfflineAudioContext: audio.Context });
    return { cues: solved.state.cues, nodes: audio.record.nodes, record: audio.record };
  };
  const ducked = await built({ SOUNDS: `[${music}, ${hit}, ${sting}, ${quiet}]` });
  assert.deepEqual(ducked.cues.ducks, [{ at: 1, length: 0.01 + 0.2, level: 0.4 }, { at: 3, length: 0.1, level: 0.02 }], JSON.stringify(ducked.cues.ducks));
  for (const [node, k] of arrivals(ducked.record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  const dipsOf = (nodes) => nodes.filter((n) => n.kind === 'gain' && n.gain.events.length > 2 && n.gain.events[1][0] === 'linearRampToValueAtTime' && n.gain.events[0][1] === 1 && n.gain.events[0][2] === 0);
  const dips = dipsOf(ducked.nodes);
  assert.equal(dips.length, 2, 'one dip over the dry music and one over its room sends');
  const want = ducking(ducked.cues.ducks, { depth: 6, threshold: 0.05, attack: 0.03, release: 0.35, length: 4 });
  for (const d of dips) assert.deepEqual(d.gain.events.map(([, v, s]) => [s, v]), want);
  const late = want.filter(([s]) => s > 1.3);
  assert.ok(Math.min(...want.map(([, g]) => g)) < 0.51 && late.every(([, g], i) => i === 0 || g >= late[i - 1][1]), 'the hit dips the music 6 dB and the quiet sound moves nothing');
  // The music and the sting reach the mix only through a dip; the caused sounds never do.
  const through = (node, seen = new Set()) => { for (const n of node.to) if (!seen.has(n)) { seen.add(n); through(n, seen); } return seen; };
  const [m, h, s2, q] = ducked.nodes.filter((n) => n.kind === 'stereoPanner');
  for (const v of [m, s2]) assert.ok(v.to.every((n) => dips.some((d) => n === d || through(n).has(d))), 'a music row has a path past the dips');
  for (const v of [h, q]) assert.ok(!dips.some((d) => through(v).has(d)), 'a caused sound passes a dip');
  // Every row still reaches the output dry and through the room, ducked or not.
  const heardBy = (run) => {
    const out = run.nodes.find((n) => n.kind === 'gain' && n.to.some((x) => x.kind === 'destination'));
    for (const v of run.nodes.filter((n) => n.kind === 'stereoPanner')) {
      assert.equal(v.to.length, 2, 'a row feeds its dry path and its send');
      const hall = v.to.filter((n) => through(n).has(run.nodes.find((x) => x.kind === 'convolver')));
      assert.equal(hall.length, 1, 'one of the two reaches the room');
      for (const n of v.to) assert.ok(through(n).has(out), 'both reach the output');
    }
  };
  heardBy(ducked);
  for (const d of dips) assert.ok(through(d).has(ducked.nodes.find((n) => n.kind === 'gain' && n.to.some((x) => x.kind === 'destination'))), 'each dip reaches the output');
  // A caused sound its gain keys silence dips nothing.
  const muted = await built({ SOUNDS: `[${music}, { at: 1, cause: 'first', voice: { pitch: 220, level: 0.4 }, gain: [[0, 0]] }]` });
  assert.deepEqual(muted.cues.ducks, []);

  // A sound that starts with music on a beat marked forward dips nothing; DUCK null leaves the music level.
  const lead = "{ at: 1, cause: 'first', role: 'music', voice: { pitch: 110, level: 0.9 } }";
  const forward = await built({ ELEMENTS: "[{ name: 'door', enter: 0, exit: DUR }]", SOUNDS: `[${lead}, ${hit}]`, BEATS: "[{ at: 1, intensity: 0.9, element: 'door', changes: 'opens', forward: true }]" });
  assert.deepEqual(forward.cues.ducks, []);
  const off = await built({ SOUNDS: `[${music}, ${hit}]`, DUCK: 'null' });
  assert.deepEqual(off.cues.ducks, []);
  for (const run of [forward, off]) { assert.equal(dipsOf(run.nodes).length, 0, 'no dip is built'); heardBy(run); }
  // An event shorter than a step still asks, and no point lands past the length.
  assert.ok(ducking([{ at: 1.005, length: 0 }], { length: 2, lead: 0 }).length > 1);
  assert.ok(ducking([{ at: 0.05 }], { length: 0.07 }).at(-1)[0] <= 0.07 + 1e-9);
  // No music: the caused sounds sum as they always did.
  const plain = await built({ SOUNDS: `[${hit}, ${quiet}]` });
  assert.equal(dipsOf(plain.nodes).length, 0);
});

// ---------------------------------------------------------------------------
// Formant vocal synthesis (PAF & FOF), bowed/reed waveguides, stick-slip &
// Minnaert bubble foley, and depth-z 8-channel Hadamard FDN + velvet reverb.
// Validated against pre-stated predictions, harmonic/pluck/shaker controls,
// planted mixes, and blind acoustic classifiers.
// ---------------------------------------------------------------------------

const { formant, bowed, reed, friction, bubble, reverb, impact } = require('../core/sound.js');
const crypto = require('node:crypto');

const hashSamples = (a) => crypto.createHash('sha256').update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)).digest('hex');

// Welch Hann-windowed band power (25 ms frames, 50% overlap, 40 Hz mainlobe) so no harmonic hides between grid bins.
const bandPower = (x, fromSec, toSec, loHz, hiHz) => {
  const i0 = Math.max(0, Math.round(fromSec * RATE));
  const i1 = Math.min(x.length, Math.round(toSec * RATE));
  const frameLen = Math.min(Math.max(32, i1 - i0), Math.round(0.025 * RATE));
  const hop = Math.max(16, frameLen >> 1);
  const stepHz = Math.max(25, RATE / frameLen);
  let total = 0, frames = 0;
  for (let start = i0; start + frameLen <= i1 || (frames === 0 && start < i1); start += hop) {
    const len = Math.min(frameLen, i1 - start);
    let binSum = 0, bins = 0;
    for (let hz = loHz; hz <= hiHz; hz += stepHz) {
      let re = 0, im = 0;
      const w = (2 * Math.PI * hz) / RATE;
      for (let k = 0; k < len; k++) {
        const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / len);
        const s = x[start + k] * win;
        re += s * Math.cos(w * k);
        im += s * Math.sin(w * k);
      }
      binSum += (re * re + im * im) / (len * len);
      bins++;
    }
    if (bins > 0) { total += binSum / bins; frames++; }
  }
  return frames > 0 ? total / frames : 0;
};

const toneAmp = (x, fromSec, toSec, hz) => {
  const i0 = Math.max(0, Math.round(fromSec * RATE));
  const i1 = Math.min(x.length, Math.round(toSec * RATE));
  const len = Math.max(1, i1 - i0);
  let re = 0, im = 0;
  const w = (2 * Math.PI * hz) / RATE;
  for (let i = i0; i < i1; i++) {
    re += x[i] * Math.cos(w * i);
    im += x[i] * Math.sin(w * i);
  }
  return (2 * Math.hypot(re, im)) / len;
};

// Blind vowel classifier reading ONLY raw mono samples in [0.15, 0.55] s:
// separates 'a' (high F1 ~730, mid F2 ~1090), 'i' (low F1 ~270, high F2 ~2290),
// and 'u' (low F1 ~300, low F2 ~870) from band-energy ratios alone.
const blindVowel = (x) => {
  const lowF1 = bandPower(x, 0.15, 0.55, 220, 420, 20);
  const highF1 = bandPower(x, 0.15, 0.55, 620, 860, 20);
  const midF2 = bandPower(x, 0.15, 0.55, 780, 1220, 25);
  const highF2 = bandPower(x, 0.15, 0.55, 1950, 2650, 35);
  if (highF1 > 1.3 * lowF1) return 'a';
  return highF2 > 0.35 * midF2 ? 'i' : 'u';
};

test('formant (PAF and FOF) anchors vowel spectral peaks across octave pitch shifts, morphs diphthongs, and passes blind planted-mix classification', () => {
  const renderFormant = (spec, seed = 1, name = 'vox', at = 0) => {
    const { Context } = fakeAudio();
    const src = formant(new Context(1, RATE * 2, RATE), rng(seed), name, at, spec);
    assert.equal(src.kind, 'bufferSource');
    assert.equal(src.at, at);
    return src.buffer.getChannelData(0);
  };

  // Control: fixed harmonic partials shift their spectral centroid 2x when pitch doubles.
  const harmonicControl = (f0) => {
    const n = Math.round(0.6 * RATE), out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (const [r, a] of [[1, 0.2], [5, 1], [9, 0.4]]) out[i] += a * Math.sin((2 * Math.PI * f0 * r * i) / RATE);
    }
    return out;
  };
  const centroid = (x) => {
    let num = 0, den = 0;
    for (let hz = 150; hz <= 3600; hz += 30) {
      const p = bandPower(x, 0.1, 0.5, hz, hz, 50);
      num += hz * p;
      den += p;
    }
    return num / den;
  };
  const ctrlShift = centroid(harmonicControl(220)) / centroid(harmonicControl(110));
  assert.ok(ctrlShift > 1.85, `harmonic control shifts centroid with pitch (${ctrlShift.toFixed(2)}x)`);

  for (const mode of ['paf', 'fof']) {
    const aLow = renderFormant({ pitch: 110, formants: 'a', mode, hold: 0.5, breath: 0, jitter: 0 });
    const aHigh = renderFormant({ pitch: 220, formants: 'a', mode, hold: 0.5, breath: 0, jitter: 0 });
    const fShift = centroid(aHigh) / centroid(aLow);
    assert.ok(fShift > 0.8 && fShift < 1.25, `${mode}: formant centroid stays anchored when pitch doubles (${fShift.toFixed(2)}x vs control ${ctrlShift.toFixed(2)}x)`);

    // Zero DC drift, finite samples, exact peak level, and 80 ms fade to silence.
    const mean = aLow.reduce((s, v) => s + v, 0) / aLow.length;
    assert.ok(Math.abs(mean) < 1e-3, `${mode}: DC mean ${mean}`);
    assert.ok(aLow.every(Number.isFinite));
    assert.equal(aLow[aLow.length - 1], 0);

    // Blind classification across planted shuffled (vowel, pitch) pairs.
    const planted = [];
    for (const v of ['a', 'i', 'u']) {
      for (const pitch of [110, 155, 220]) {
        const pcm = renderFormant({ pitch, formants: v, mode, hold: 0.55, jitter: 0.004, breath: 0.02 }, 7, `${v}-${pitch}`);
        planted.push({ truth: v, pitch, got: blindVowel(pcm) });
      }
    }
    const misses = planted.filter(({ truth, got }) => got !== truth).map((m) => `${m.truth}@${m.pitch}->${m.got}`);
    assert.deepEqual(misses, [], `${mode}: blind vowel classifier misses`);
  }

  // Planted 2-voice simultaneous choir mix: low 'u' (110 Hz) + high 'i' (247 Hz) vs solo 'u'.
  const lowU = renderFormant({ pitch: 110, formants: 'u', mode: 'paf', hold: 0.55, level: 0.5 });
  const highI = renderFormant({ pitch: 247, formants: 'i', mode: 'fof', hold: 0.55, level: 0.5 });
  const duet = Float32Array.from({ length: lowU.length }, (_, i) => lowU[i] + (highI[i] || 0));
  assert.ok(bandPower(duet, 0.15, 0.5, 2100, 2500, 25) > 8 * bandPower(lowU, 0.15, 0.5, 2100, 2500, 25),
    'planted choir duet carries the second voice F2 peak at ~2290 Hz');

  // Diphthong morph 'a' -> 'i' shifts upper formant energy over time.
  const morph = renderFormant({ pitch: 140, formants: 'a', to: 'i', mode: 'paf', attack: 0.03, hold: 0.7, breath: 0 });
  const hiRatio = (t0, t1) => bandPower(morph, t0, t1, 2050, 2550, 25) / bandPower(morph, t0, t1, 650, 1150, 25);
  assert.ok(hiRatio(0.55, 0.72) > 8 * hiRatio(0.05, 0.22), 'a -> i diphthong opens F2 and lowers F1');

  // Determinism, silent shortcut, and validation refusals.
  assert.equal(hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 3, 'v1')), hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 3, 'v1')));
  assert.notEqual(hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 3, 'v1')), hashSamples(renderFormant({ pitch: 180, formants: 'e' }, 4, 'v1')));
  assert.equal(renderFormant({ pitch: 180, velocity: 0 }).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);
  for (const [spec, msg] of [
    [null, /formant x: spec must be an object/],
    [{ pitch: 220, mode: 'lpc' }, /formant x: mode must be 'paf' or 'fof'/],
    [{ pitch: 220, formants: 'y' }, /formant x: formants must be one of a, e, i, o, u/],
    [{ pitch: 220, formants: [] }, /formant x: formants must be/],
    [{ pitch: 220, formants: [[600, 80, 1]], to: 'a' }, /formant x: to must have 1 formants/],
    [{ pitch: 220, breath: 2 }, /formant x: breath must be from 0 to 1/],
  ]) assert.throws(() => renderFormant(spec, 1, 'x'), msg);
});

test('bowed and reed waveguides sustain pitched oscillation, obey bow-position and odd-harmonic physics, and separate cleanly from pluck in blind classification', () => {
  const run = (fn, spec, seed = 2, name = 'wg') => {
    const { Context } = fakeAudio();
    return fn(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };
  const winRms = (x, t0, t1) => {
    const i0 = Math.round(t0 * RATE), i1 = Math.round(t1 * RATE);
    let s = 0;
    for (let i = i0; i < Math.min(x.length, i1); i++) s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, i1 - i0));
  };

  // Blind articulation & harmonic-parity classifier (reads raw PCM + f0 only):
  // - pluck falls > 8 dB between [0.2, 0.35] s and [0.65, 0.85] s;
  // - sustained reed suppresses even harmonics relative to odd (even/odd < 0.22);
  // - sustained bowed excites strong even + odd harmonics.
  const blindKind = (x, f0) => {
    const sustainDb = 20 * Math.log10(winRms(x, 0.65, 0.85) / Math.max(1e-9, winRms(x, 0.2, 0.35)));
    if (sustainDb < -8) return 'pluck';
    const odd = toneAmp(x, 0.3, 0.8, f0) + toneAmp(x, 0.3, 0.8, 3 * f0) + toneAmp(x, 0.3, 0.8, 5 * f0);
    const even = toneAmp(x, 0.3, 0.8, 2 * f0) + toneAmp(x, 0.3, 0.8, 4 * f0);
    return even / odd < 0.22 ? 'reed' : 'bowed';
  };

  for (const pitch of [110, 220, 440]) {
    const b = run(bowed, { pitch, attack: 0.08, hold: 0.85, decay: 0.25, body: false });
    const r = run(reed, { pitch, attack: 0.05, hold: 0.88, decay: 0.2 });
    const p = plucked({ pitch, decay: 0.9 }, 2, 'wg').buffer.getChannelData(0);

    for (const [label, x] of [['bowed', b], ['reed', r]]) {
      const cents = 1200 * Math.log2(fundamental(x, Math.round(0.35 * RATE), 4096, pitch) / pitch);
      assert.ok(Math.abs(cents) < 12, `${label} ${pitch} Hz pitch error ${cents.toFixed(2)} cents`);
      const holdDrift = Math.abs(20 * Math.log10(winRms(x, 0.65, 0.85) / winRms(x, 0.25, 0.45)));
      assert.ok(holdDrift < 2.5, `${label} ${pitch} Hz sustains flat during hold (drift ${holdDrift.toFixed(2)} dB)`);
      const tailDrop = 20 * Math.log10(winRms(x, 1.12, 1.18) / winRms(x, 0.65, 0.85));
      assert.ok(tailDrop < -25, `${label} ${pitch} Hz decays cleanly on release (${tailDrop.toFixed(1)} dB)`);
      const mean = x.reduce((s, v) => s + v, 0) / x.length;
      assert.ok(Math.abs(mean) < 1e-3, `${label} DC mean ${mean}`);
      assert.equal(x[x.length - 1], 0);
    }

    // Bore-filtered noise could pass the checks above; a blown reed is periodic and as loud as its start.
    for (const [label, x] of [['bowed', b], ['reed', r]]) {
      const lag = Math.round(RATE / pitch), i0 = Math.round(0.4 * RATE), N = Math.round(0.3 * RATE);
      let c = 0, e1 = 0, e2 = 0;
      for (let i = i0; i < i0 + N; i++) { c += x[i] * x[i + lag]; e1 += x[i] * x[i]; e2 += x[i + lag] * x[i + lag]; }
      assert.ok(c / Math.sqrt(e1 * e2) > 0.9, `${label} ${pitch} Hz repeats each period during the hold (${(c / Math.sqrt(e1 * e2)).toFixed(3)})`);
      let peak = 0;
      for (let t = 0; t < 0.9; t += 0.025) peak = Math.max(peak, winRms(x, t, t + 0.05));
      assert.ok(winRms(x, 0.3, 0.85) > peak / 2, `${label} ${pitch} Hz hold within 6 dB of its loudest moment`);
    }

    assert.equal(blindKind(b, pitch), 'bowed', `blind classifier on bowed ${pitch} Hz`);
    assert.equal(blindKind(r, pitch), 'reed', `blind classifier on reed ${pitch} Hz`);
    assert.equal(blindKind(p, pitch), 'pluck', `blind classifier on pluck ${pitch} Hz`);
  }

  // Bowed string node law: bowing at beta = 1/5 suppresses the 5th harmonic relative to beta = 0.12.
  const bNear = run(bowed, { pitch: 200, hold: 0.7, position: 0.12, body: false });
  const bFifth = run(bowed, { pitch: 200, hold: 0.7, position: 0.2, body: false });
  const h5Share = (x) => toneAmp(x, 0.25, 0.65, 1000) / toneAmp(x, 0.25, 0.65, 200);
  assert.ok(h5Share(bNear) > 2.5 * h5Share(bFifth), `beta=0.2 suppresses H5: ${h5Share(bFifth).toFixed(4)} vs ${h5Share(bNear).toFixed(4)}`);

  assert.equal(hashSamples(run(bowed, { pitch: 220 }, 5, 's')), hashSamples(run(bowed, { pitch: 220 }, 5, 's')));
  assert.equal(hashSamples(run(reed, { pitch: 220 }, 5, 's')), hashSamples(run(reed, { pitch: 220 }, 5, 's')));
  assert.throws(() => run(bowed, { pitch: 220, position: 0.8 }), /bowed wg: position must be/);
  assert.throws(() => run(bowed, { pitch: 220, body: 'wood' }), /bowed wg: body must be true or false/);
  assert.throws(() => run(reed, { pitch: 220, stiffness: 2 }), /reed wg: stiffness must be from 0 to 1/);
});

test('reed self-oscillates with no breath noise: the hold sustains within 6 dB of the note and sounds its pitch within 1%', () => {
  for (const sr of [44100, 48000]) {
    for (const pitch of [110, 220, 440, 880]) {
      for (const stiffness of [0, 0.5, 1]) {
        const { Context } = fakeAudio();
        const x = reed(new Context(1, sr * 3, sr), rng(2), 'blown', 0, { pitch, attack: 0.05, hold: 0.88, decay: 0.2, breath: 0, stiffness }).buffer.getChannelData(0);
        const rms = (t0, t1) => {
          let s = 0;
          const i0 = Math.round(t0 * sr), i1 = Math.round(t1 * sr);
          for (let i = i0; i < i1; i++) s += x[i] * x[i];
          return Math.sqrt(s / (i1 - i0));
        };
        let peak = 0;
        for (let t = 0; t < 0.9; t += 0.025) peak = Math.max(peak, rms(t, t + 0.05));
        const holdDb = 20 * Math.log10(rms(0.3, 0.85) / peak);
        const at = `${sr} Hz, ${pitch} Hz, stiffness ${stiffness}`;
        assert.ok(holdDb > -6, `${at}: hold ${holdDb.toFixed(1)} dB under the loudest moment`);
        const from = Math.round(0.4 * sr), len = 4096;
        const r = (lag) => { let s = 0; for (let i = from; i < from + len; i++) s += x[i] * x[i + lag]; return s; };
        let best = 0, top = -Infinity;
        for (let lag = Math.floor((sr / pitch) * 0.8); lag <= Math.ceil((sr / pitch) * 1.25); lag++) {
          const v = r(lag);
          if (v > top) [best, top] = [lag, v];
        }
        const [a, c] = [r(best - 1), r(best + 1)];
        const hz = sr / (best + (0.5 * (a - c)) / (a - 2 * top + c));
        assert.ok(Math.abs(hz / pitch - 1) < 0.01, `${at}: sounds ${hz.toFixed(2)} Hz`);
      }
    }
  }
});

// Autocorrelation of `x` at half of one period of `hz`, read over 0.1 s from `from`
// seconds: near 1, the wave repeats twice a period and sounds an octave high.
const halfPeriod = (x, hz, from) => {
  const lag = RATE / hz / 2, L = Math.floor(lag), f = lag - L, a = Math.round(from * RATE);
  let xy = 0, xx = 0, yy = 0;
  for (let i = a; i < a + 0.1 * RATE; i++) {
    const v = x[i + L] * (1 - f) + x[i + L + 1] * f;
    xy += x[i] * v; xx += x[i] * x[i]; yy += v * v;
  }
  return xy / Math.sqrt(xx * yy);
};
const sung = (fn, spec, seed, name = 'held') => {
  const { Context } = fakeAudio();
  return fn(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
};

test('bowed slips once per written period at every pitch, bow setting, envelope and seed, so no note sounds its octave', () => {
  const cases = [];
  // The defaults, then attack 0.1 and decay 0.3, on many seeds: 293.7 to 587 Hz sounded an octave high on them all.
  for (const pitch of [196, 261.6, 293.7, 392, 587, 784]) {
    for (let seed = 1; seed <= 12; seed++) cases.push([{ pitch, ...(seed % 2 ? {} : { attack: 0.1, decay: 0.3 }) }, seed]);
  }
  for (const pitch of [65.4, 98, 233.1, 415.3, 1046.5]) {
    for (const extra of [{ velocity: 0.1 }, { velocity: 0.5 }, { pressure: 0.05 }, { pressure: 1 }, { attack: 0.01 }, { attack: 0.4 },
      { decay: 0.05 }, { decay: 4 }, { rosin: 0.2 }, { bend: [[0, -700], [0.15, 0]] }]) cases.push([{ pitch, ...extra }, 21]);
    for (const position of [0.05, 0.07, 0.1, 0.2, 0.27, 0.29, 0.333, 0.4, 0.44, 0.48]) cases.push([{ pitch, position, pressure: position * 2 }, 22]);
  }
  const wrong = [];
  for (const [spec, seed] of cases) {
    const x = sung(bowed, { body: false, ...spec }, seed), { pitch, attack = 0.08 } = spec;
    for (const from of [attack + 0.1, attack + 0.36]) {
      const half = halfPeriod(x, pitch, from), h = [];
      for (let k = 1; k <= 8; k++) h.push(toneAmp(x, from, from + Math.round(0.1 * pitch) / pitch, pitch * k));
      if (!(half < 0.3 && h[0] >= Math.max(...h))) wrong.push(`${JSON.stringify(spec)} seed ${seed} at ${from.toFixed(2)} s: half-period ${half.toFixed(2)}, harmonic ${h.indexOf(Math.max(...h)) + 1} strongest`);
    }
  }
  assert.equal(wrong.length, 0, `${wrong.length} of ${cases.length * 2} readings are off the written period:\n${wrong.slice(0, 8).join('\n')}`);
});

test('bowed keeps its sustained tone whatever its decay, and is brighter as the bow nears the bridge', () => {
  const ratio = (x, pitch, n) => 20 * Math.log10(toneAmp(x, 0.3, 0.5, n * pitch) / toneAmp(x, 0.3, 0.5, pitch));
  for (const [pitch, position] of [[98, 0.07], [98, 0.13], [392, 0.13]]) {
    const [short, long] = [0.3, 0.4].map((decay) => ratio(sung(bowed, { pitch, position, decay }, 3), pitch, 7));
    assert.ok(Math.abs(short - long) < 0.1, `${pitch} Hz at ${position}: harmonic 7 against 1 is ${short.toFixed(1)} dB at decay 0.3 and ${long.toFixed(1)} dB at 0.4`);
  }
  const bright = [0.05, 0.07, 0.1, 0.13].map((position) => ratio(sung(bowed, { pitch: 98, position, body: false }, 3), 98, 4));
  for (let k = 1; k < bright.length; k++) assert.ok(bright[k - 1] > bright[k] + 0.5, `harmonic 4 against 1, bridge outwards: ${bright.map((v) => v.toFixed(1)).join(', ')} dB`);
});

test('reed speaks within its attack and on its fundamental at every pitch, setting and seed', () => {
  const wrong = [];
  const check = (spec, seed) => {
    const x = sung(reed, { attack: 0.06, hold: 0.8, ...spec }, seed), { pitch, attack = 0.06 } = spec;
    const level = (from, to) => Math.sqrt(x.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((s, v) => s + v * v, 0) / Math.round((to - from) * RATE));
    const held = level(0.6, 0.8);
    let at = 0;
    while (at < 0.5 && level(at, at + 0.01) < held * 10 ** (-3 / 20)) at += 0.01;
    const third = [attack + 0.02, 0.5].map((from) => {
      const to = from + Math.round(0.12 * pitch) / pitch;
      return 20 * Math.log10(toneAmp(x, from, to, 3 * pitch) / toneAmp(x, from, to, pitch));
    });
    if (at > attack || third.some((v) => v > -6)) wrong.push(`${JSON.stringify(spec)} seed ${seed}: speaks at ${at.toFixed(2)} s, harmonic 3 at ${third.map((v) => v.toFixed(1)).join(' and ')} dB`);
  };
  for (const pitch of [110, 146.8, 220, 440]) for (let seed = 1; seed <= 20; seed++) check({ pitch }, seed);
  for (const pitch of [65.4, 123.5, 311.1, 932.3]) {
    for (const extra of [{ breath: 0 }, { breath: 0.3 }, { stiffness: 0 }, { stiffness: 1 }, { velocity: 0.1 }, { velocity: 0.5 }, { attack: 0.02 }, { attack: 0.2 }, { bend: [[0, -200], [0.1, 0]] }]) check({ pitch, ...extra }, 31);
  }
  assert.equal(wrong.length, 0, `${wrong.length} notes speak late or off their fundamental:\n${wrong.slice(0, 8).join('\n')}`);
});

test('friction stick-slip cadence tracks speed, bubble obeys Minnaert 3260/r and upward chirp, and blind detectors recover planted foley mixes', () => {
  const make = (fn, spec, seed = 3, name = 'fx') => {
    const { Context } = fakeAudio();
    return fn(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // Stick-slip: zero speed produces silence; higher speed produces proportionally denser slip peaks.
  assert.equal(make(friction, { length: 0.5, speed: 0 }).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);
  const countEnvelopePeaks = (x, t0, t1) => {
    const win = Math.round(0.002 * RATE);
    const env = [];
    for (let i = Math.round(t0 * RATE); i + win <= Math.round(t1 * RATE); i += win) {
      let p = 0;
      for (let k = 0; k < win; k++) p = Math.max(p, Math.abs(x[i + k]));
      env.push(p);
    }
    const maxP = Math.max(...env, 1e-9);
    let peaks = 0;
    for (let i = 1; i < env.length - 1; i++) {
      if (env[i] > 0.2 * maxP && env[i] > env[i - 1] && env[i] >= env[i + 1]) peaks++;
    }
    return peaks;
  };
  const slowCreak = make(friction, { length: 1.5, speed: 0.12, rough: 0.05, stiffness: 60, modes: [[1100, 0.006, 1]] });
  const fastCreak = make(friction, { length: 1.5, speed: 0.75, rough: 0.05, stiffness: 60, modes: [[1100, 0.006, 1]] });
  assert.ok(countEnvelopePeaks(fastCreak, 0.1, 1.3) > 3 * countEnvelopePeaks(slowCreak, 0.1, 1.3),
    `stick-slip rate grows with speed: ${countEnvelopePeaks(fastCreak, 0.1, 1.3)} vs ${countEnvelopePeaks(slowCreak, 0.1, 1.3)}`);
  assert.ok(bandPower(slowCreak, 0.1, 1.3, 1000, 1200, 25) > 15 * bandPower(slowCreak, 0.1, 1.3, 2400, 2800, 25),
    'stick-slip rings at its declared modal frequencies');

  // Minnaert law: f0 = 3260 / radius_mm, faster damping on smaller bubbles, upward Laplace chirp.
  const decaySpan = (x) => {
    let peak = 0;
    for (const v of x) peak = Math.max(peak, Math.abs(v));
    let last = 0;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > peak * 0.01) last = i;
    return last / RATE;
  };
  for (const rMm of [1, 2, 4]) {
    const b = make(bubble, { radius: rMm, rise: 0 });
    const expectedHz = 3260 / rMm;
    const estHz = fundamental(b, Math.round(0.001 * RATE), Math.min(512, Math.floor(b.length / 3)), expectedHz);
    assert.ok(Math.abs(estHz - expectedHz) / expectedHz < 0.03, `r=${rMm} mm: ${estHz.toFixed(1)} Hz vs Minnaert ${expectedHz} Hz`);
  }
  assert.ok(decaySpan(make(bubble, { radius: 1, rise: 0 })) < 0.4 * decaySpan(make(bubble, { radius: 4, rise: 0 })),
    'smaller bubbles damp faster than larger ones');

  const chirped = make(bubble, { radius: 3, rise: 0.3 });
  const fEarly = fundamental(chirped, Math.round(0.001 * RATE), 256, 1087);
  const fLate = fundamental(chirped, Math.round(0.018 * RATE), 256, 1300);
  assert.ok(fLate > 1.08 * fEarly, `rising bubble chirps upward: ${fEarly.toFixed(1)} -> ${fLate.toFixed(1)} Hz`);

  // Planted foley scene: friction [0.1..0.6 s], silent pause [0.65..0.95 s], planted 2 mm bubble at 1.05 s.
  const sceneFriction = make(friction, {
    length: 1.5, speed: [[0, 0.6], [0.55, 0.6], [0.56, 0], [1.5, 0]],
    modes: [[650, 0.01, 1]], level: 0.6,
  });
  const pop = make(bubble, { radius: 2, rise: 0.2, level: 0.8 });
  const foleyMix = new Float32Array(Math.round(1.5 * RATE));
  foleyMix.set(sceneFriction.subarray(0, foleyMix.length));
  const popStart = Math.round(1.05 * RATE);
  for (let i = 0; i < pop.length && popStart + i < foleyMix.length; i++) foleyMix[popStart + i] += pop[i];
  assert.ok(bandPower(foleyMix, 0.1, 0.5, 580, 720, 20) > 50 * bandPower(foleyMix, 0.7, 0.95, 580, 720, 20),
    'friction stops cleanly when speed reaches 0');
  assert.ok(bandPower(foleyMix, 1.05, 1.1, 1550, 1950, 25) > 50 * bandPower(foleyMix, 0.7, 0.95, 1550, 1950, 25),
    'blind band detector locates the planted 2 mm bubble onset in the mix');

  // Stream mode with rate curve.
  const stream = make(bubble, { length: 1.6, rate: [[0, 5], [1.6, 120]], radius: [1, 4], level: 0.5 });
  assert.equal(stream[stream.length - 1], 0);

  // A stream fills its whole length, even when its largest bubble rings longer than it.
  const energy = (x, a, b) => { let s = 0; for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s += x[i] * x[i]; return s; };
  for (const spec of [{ length: 1, rate: 50, radius: [0.8, 25] }, { length: 0.2, rate: 50 }]) {
    const x = make(bubble, spec);
    const half = spec.length / 2;
    assert.ok(energy(x, half, spec.length) > 0.05 * energy(x, 0, half), `${JSON.stringify(spec)} sounds in both halves`);
  }
  // A rate curve's bubbles fall where the curve says: none before it rises at 0.8 s, and on to the end.
  const late = make(bubble, { length: 1, rate: [[0, 0], [0.8, 0], [1, 200]], radius: [1, 3] });
  assert.equal(energy(late, 0, 0.79), 0);
  assert.ok(energy(late, 0.9, 0.98) > 0.2 * energy(late, 0.8, 0.9), 'late bubbles reach the end of the curve');

  // Slips push one way, yet the friction output carries no DC.
  for (const spec of [{ length: 1, speed: 1 }, { length: 1, speed: 1, pressure: 1, stiffness: 5000 }]) {
    const x = make(friction, spec);
    let s = 0, e = 0;
    for (const v of x) { s += v; e += v * v; }
    const share = Math.abs(s / x.length) / Math.sqrt(e / x.length);
    assert.ok(share < 0.02, `friction ${JSON.stringify(spec)} mean/rms ${share.toFixed(4)}`);
  }
  // A slip in the last samples is cut short, not inflated: the loudest sample is not at the end.
  for (const length of [1, 1.001, 1.002, 1.005]) {
    const x = make(friction, { length, speed: 1, pressure: 1, stiffness: 5000 }, 2);
    let p = 0;
    for (const v of x) p = Math.max(p, Math.abs(v));
    assert.ok(p > 0.999, `friction length ${length} peaks at its level before the closing fade, got ${p}`);
  }
  assert.throws(() => make(bubble, { length: 1 }), /bubble fx: rate is required when length is given/);
  assert.throws(() => make(bubble, { radius: 0.05 }), /bubble fx: radius must be millimetres/);
  assert.throws(() => make(friction, { length: 1, speed: 2 }), /friction fx: speed must be from 0 to 1/);
});

test('reverb combines 8-channel unitary Hadamard FDN and filtered velvet noise, and couples depth z monotonically for blind depth ranking', () => {
  const makeRev = (opts, seed = 1, name = 'hall') => {
    const { Context } = fakeAudio();
    const conv = reverb(new Context(2, RATE * 4, RATE), rng(seed), name, opts);
    assert.equal(conv.kind, 'convolver');
    assert.equal(conv.normalize, false, 'physical calibration keeps normalize off');
    return conv.buffer;
  };

  const ir = makeRev({ size: 1.6, predelay: 0.024, bright: 7500, dark: 900, z: 0 });
  const [left, right] = [ir.getChannelData(0), ir.getChannelData(1)];
  assert.ok(left.subarray(0, Math.round(0.024 * RATE)).every((v) => v === 0), 'silent before predelay at z=0');
  assert.equal(left[left.length - 1], 0);
  assert.equal(hashSamples(left), hashSamples(makeRev({ size: 1.6, predelay: 0.024, bright: 7500, dark: 900, z: 0 }).getChannelData(0)));
  assert.notEqual(hashSamples(left), hashSamples(makeRev({ size: 1.6, predelay: 0.024, bright: 7500, dark: 900, z: 0 }, 2).getChannelData(0)));

  // Stereo decorrelation & Jot RT60 decay slope (~ -15 dB per quarter of `size` in late FDN tail).
  let lr = 0, ll = 0, rr = 0;
  for (let i = Math.round(0.12 * RATE); i < left.length - Math.round(0.1 * RATE); i++) {
    lr += left[i] * right[i]; ll += left[i] * left[i]; rr += right[i] * right[i];
  }
  assert.ok(Math.abs(lr / Math.sqrt(ll * rr)) < 0.2, 'Hadamard stereo readout is decorrelated');
  const tailSlopeDb = 20 * Math.log10(rmsAt(left, 1.2) / rmsAt(left, 0.8));
  assert.ok(Math.abs(tailSlopeDb + 15) < 3, `late FDN decays ~15 dB per quarter of size, got ${tailSlopeDb.toFixed(2)} dB`);

  // Late FDN echo density is far smoother (lower kurtosis) than the sparse early velvet cluster.
  const kurtosis = (a, t0, t1) => {
    const sub = a.subarray(Math.round(t0 * RATE), Math.round(t1 * RATE));
    const m2 = sub.reduce((s, v) => s + v * v, 0) / sub.length;
    const m4 = sub.reduce((s, v) => s + v ** 4, 0) / sub.length;
    return m4 / (m2 * m2);
  };
  assert.ok(kurtosis(left, 0.5, 1.0) < kurtosis(left, 0.025, 0.075), 'FDN densifies sparse early velvet reflections into a smooth diffuse tail');

  // Convolve a short dry transient-plus-formant source with depth-staged IRs at z = [0, 0.35, 0.7, 1.0].
  const dryLen = Math.round(0.08 * RATE);
  const drySrc = new Float64Array(dryLen);
  const { Context: DryCtx } = fakeAudio();
  const dryVox = impact(new DryCtx(1, RATE, RATE), rng(9), 'clue', 0, {
    modes: [[500, 0.035, 1], [1500, 0.03, 0.9], [4500, 0.025, 0.9]], contact: 0.0002, rough: 0.2,
  }).buffer.getChannelData(0);
  for (let i = 0; i < Math.min(dryLen, dryVox.length); i++) drySrc[i] = dryVox[i];

  const convolveShort = (src, h, outLen) => {
    const out = new Float64Array(outLen);
    for (let i = 0; i < src.length; i++) {
      const s = src[i];
      if (s === 0) continue;
      const lim = Math.min(h.length, outLen - i);
      for (let m = 0; m < lim; m++) out[i + m] += s * h[m];
    }
    return out;
  };

  const depths = [0, 0.35, 0.7, 1];
  const renders = depths.map((z) => {
    const wetBuf = makeRev({ size: 1.4, predelay: 0.032, z, dry: false });
    const stagedBuf = makeRev({ size: 1.4, predelay: 0.032, z, dry: true });
    const wetL = wetBuf.getChannelData(0);
    const firstNonZero = wetL.findIndex((v) => Math.abs(v) > 0);
    const pcm = convolveShort(drySrc, stagedBuf.getChannelData(0), Math.round(0.9 * RATE));
    // Measure DRR (0..8 ms pre-reflection direct arrival vs 40..700 ms reverberant field) and direct air brightness.
    let eDir = 0, eRev = 0;
    for (let i = 0; i < Math.round(0.008 * RATE); i++) eDir += pcm[i] * pcm[i];
    for (let i = Math.round(0.04 * RATE); i < Math.round(0.7 * RATE); i++) eRev += pcm[i] * pcm[i];
    const drrDb = 10 * Math.log10(eDir / eRev);
    const airBright = bandPower(pcm, 0, 0.007, 3800, 5200) / bandPower(pcm, 0, 0.007, 400, 700);
    return { z, firstNonZero, drrDb, airBright, pcm };
  });

  for (let k = 1; k < renders.length; k++) {
    assert.ok(renders[k].firstNonZero < renders[k - 1].firstNonZero,
      `ITDG predelay shrinks monotonically with depth z (${renders[k - 1].firstNonZero} -> ${renders[k].firstNonZero})`);
    assert.ok(renders[k].drrDb < renders[k - 1].drrDb,
      `DRR falls monotonically with depth z (${renders[k - 1].drrDb.toFixed(2)} -> ${renders[k].drrDb.toFixed(2)} dB)`);
    assert.ok(renders[k].airBright < renders[k - 1].airBright,
      `direct air brightness darkens monotonically with depth z (${renders[k - 1].airBright.toFixed(4)} -> ${renders[k].airBright.toFixed(4)})`);
  }
  assert.ok(renders[0].drrDb - renders[3].drrDb > 14, `DRR spans ${(renders[0].drrDb - renders[3].drrDb).toFixed(1)} dB across z=0..1`);

  // Blind depth ranking on shuffled convolved waveforms alone.
  const shuffled = [renders[2], renders[0], renders[3], renders[1]].map(({ z, pcm }) => ({ z, pcm }));
  const blindScore = (pcm) => {
    let eEarly = 0, eLate = 0;
    for (let i = 0; i < Math.round(0.008 * RATE); i++) eEarly += pcm[i] * pcm[i];
    for (let i = 0; i < Math.round(0.7 * RATE); i++) if (i >= Math.round(0.04 * RATE)) eLate += pcm[i] * pcm[i];
    return eLate / eEarly;
  };
  const recovered = [...shuffled].sort((a, b) => blindScore(a.pcm) - blindScore(b.pcm)).map((r) => r.z);
  assert.deepEqual(recovered, [0, 0.35, 0.7, 1], 'blind listener recovers exact depth order from waveform alone');

  assert.throws(() => makeRev({ z: -0.1 }), /reverb hall: z must be depth from 0 to 1/);
  assert.throws(() => makeRev({ z: 1.2 }), /reverb hall: z must be depth from 0 to 1/);
  assert.throws(() => makeRev({ dry: 1 }), /reverb hall: dry must be true or false/);
  assert.throws(() => makeRev({ density: 50 }), /reverb hall: density must be pulses a second from 200 to 10000/);
});

test('reverb sits level with room at size 1.8 and holds its low-mids whatever bright, dark and size are', () => {
  const { Context } = fakeAudio();
  // What the browser plays: a normalizing convolver's impulse scaled as Chromium scales it.
  const played = (conv, sr = RATE) => {
    const buf = conv.buffer, chs = [0, 1].map((c) => buf.getChannelData(c));
    let p = 0;
    for (const x of chs) for (const v of x) p += v * v;
    const scale = conv.normalize ? (10 ** (-58 / 20) * (44100 / sr)) / Math.max(0.000125, Math.sqrt(p / (2 * buf.length))) : 1;
    return chs.map((x) => Float64Array.from(x, (v) => v * scale));
  };
  // Energy through a 0 dB-peak band-pass at `hz`, in dB, averaged over channels.
  const bandDb = (chs, hz, sr = RATE) => {
    const w = (2 * Math.PI * hz) / sr, alpha = Math.sin(w) / 1.4, a0 = 1 + alpha;
    const b0 = alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0;
    let e = 0;
    for (const x of chs) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (const v of x) { const y = b0 * (v - x2) - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; e += y * y; }
    }
    return 10 * Math.log10(e / chs.length);
  };
  // Heard gain over [loHz, hiHz] in dB: mean DFT magnitude |H(f)| across bins and channels.
  const dftGainDb = (chs, sr, loHz = 250, hiHz = 550, startIdx = 0) => {
    let N = 1;
    while (N < chs[0].length) N <<= 1;
    const re = new Float64Array(N), im = new Float64Array(N);
    const k0 = Math.ceil((loHz * N) / sr), k1 = Math.floor((hiHz * N) / sr);
    const bits = Math.round(Math.log2(N));
    let magSum = 0, count = 0;
    for (const x of chs) {
      re.fill(0); im.fill(0);
      for (let i = startIdx; i < x.length; i++) re[i] = x[i];
      for (let i = 0; i < N; i++) {
        let j = 0, m = i;
        for (let b = 0; b < bits; b++) { j = (j << 1) | (m & 1); m >>= 1; }
        if (j > i) { const t = re[i]; re[i] = re[j]; re[j] = t; }
      }
      for (let len = 2; len <= N; len <<= 1) {
        const half = len >> 1, ang = (-2 * Math.PI) / len, wR = Math.cos(ang), wI = Math.sin(ang);
        for (let i = 0; i < N; i += len) {
          let uR = 1, uI = 0;
          for (let j = 0; j < half; j++) {
            const a = i + j, b = a + half;
            const tR = uR * re[b] - uI * im[b], tI = uR * im[b] + uI * re[b];
            re[b] = re[a] - tR; im[b] = im[a] - tI; re[a] += tR; im[a] += tI;
            const nR = uR * wR - uI * wI; uI = uR * wI + uI * wR; uR = nR;
          }
        }
      }
      for (let k = k0; k <= k1; k++) { magSum += Math.hypot(re[k], im[k]); count++; }
    }
    return 20 * Math.log10(magSum / count);
  };
  const make = (f, opts, seed = 1, name = 'hall', sr = RATE) => played(f(new Context(2, sr, sr), rng(seed), name, opts), sr);
  const fixed = (v) => v.toFixed(2);
  const seeds = [[1, 'hall'], [2, 'room'], [7, 'a']];

  // Heard gain over 250-550 Hz across 44.1, 48 and 96 kHz: room() holds flat
  // across sample rates while reverb() rises ~3 dB from 48 to 96 kHz;
  // room grows louder with size, size 0.45 about 9 dB under size 4.
  const meanGain = (f, opts, sr, startIdx = 0) => seeds.reduce((s, [seed, name]) => s
    + dftGainDb(make(f, opts, seed, name, sr), sr, 250, 550, startIdx), 0) / seeds.length;
  const roomRef = meanGain(room, {}, RATE);
  const revRef = meanGain(reverb, {}, RATE);
  for (const sr of [44100, 96000]) {
    const roomShift = meanGain(room, {}, sr) - roomRef;
    assert.ok(Math.abs(roomShift) < 0.8, `room heard gain at ${sr} Hz moves ${fixed(roomShift)} dB from 48 kHz`);
  }
  const rev44 = meanGain(reverb, {}, 44100) - revRef;
  assert.ok(Math.abs(rev44 - 10 * Math.log10(44100 / RATE)) < 0.5,
    `reverb heard gain at 44.1 kHz moves ${fixed(rev44)} dB from 48 kHz`);
  const rev96 = meanGain(reverb, {}, 96000) - revRef;
  assert.ok(rev96 > 2.5 && rev96 < 3.3, `reverb heard gain at 96 kHz rises ${fixed(rev96)} dB from 48 kHz`);
  const roomGrow = bandDb(make(room, { size: 4 }), 400) - bandDb(make(room, { size: 0.45 }), 400);
  assert.ok(roomGrow > 8 && roomGrow < 11, `room size 4 plays ${fixed(roomGrow)} dB over size 0.45`);

  // 100% wet, averaged over seeds, within 1 dB of room() at the same size, in the low-mids and the mids.
  for (const hz of [400, 1500]) {
    const gap = seeds.reduce((s, [seed, name]) => s + bandDb(make(reverb, { size: 1.8 }, seed, name), hz)
      - bandDb(make(room, { size: 1.8 }, seed, name), hz), 0) / seeds.length;
    assert.ok(Math.abs(gap) < 1, `reverb wet sits ${fixed(gap)} dB from room wet at ${hz} Hz`);
  }

  // Low-mids within 1 dB across bright, dark and size; bright and dark still take the highs.
  const spaces = { defaults: {}, dark350: { dark: 350 }, dark4500: { dark: 4500 }, warm: { size: 2, bright: 2800, dark: 350 },
    lit: { size: 2, bright: 12000, dark: 4500 }, small: { size: 0.45, predelay: 0.008 }, hall: { size: 4, predelay: 0.045 } };
  const low = Object.entries(spaces).map(([k, o]) => [k, bandDb(make(reverb, o), 400)]);
  const lows = low.map(([, v]) => v);
  assert.ok(Math.max(...lows) - Math.min(...lows) < 1, `low-mids across spaces: ${low.map(([k, v]) => `${k} ${fixed(v)}`).join(', ')}`);
  const highs = ['warm', 'lit', 'dark350', 'dark4500'].map((k) => bandDb(make(reverb, spaces[k]), 4000));
  assert.ok(highs[1] - highs[0] > 3, `bright 12000 keeps ${fixed(highs[1] - highs[0])} dB more at 4 kHz than bright 2800`);
  assert.ok(highs[3] - highs[2] > 0.5, `dark 4500 keeps ${fixed(highs[3] - highs[2])} dB more at 4 kHz than dark 350`);

  // At 48 kHz with dry: true the wet tail sits 9 to 11.5 dB under the direct arrival,
  // while its heard gain against the 0 dB direct arrival rises ~3 dB from 48 to 96 kHz.
  const staged = make(reverb, { dry: true });
  let wet = 0;
  for (const x of staged) for (let i = 1; i < x.length; i++) wet += x[i] * x[i];
  const wetDb = 10 * Math.log10(wet / 2);
  assert.ok(wetDb < -9 && wetDb > -11.5, `wet energy at 48 kHz ${fixed(wetDb)} dB against the direct arrival`);
  const stagedWetShift = meanGain(reverb, { dry: true }, 96000, 1) - meanGain(reverb, { dry: true }, RATE, 1);
  assert.ok(stagedWetShift > 2.5 && stagedWetShift < 3.3,
    `reverb dry:true wet heard gain rises ${fixed(stagedWetShift)} dB from 48 to 96 kHz against direct arrival`);

  // level scales the whole wet linearly, as a foley send does.
  const halfDb = bandDb(make(reverb, { level: 0.5 }), 400) - bandDb(make(reverb, {}), 400);
  assert.ok(Math.abs(halfDb + 6.0206) < 0.01, `level 0.5 moves the wet ${halfDb.toFixed(4)} dB`);
});

// ---------------------------------------------------------------------------
// Pre-registered predictions for modal materials & null-free Gaussian contact,
// unpitched sub weight & 4x oversampled saturation, 30-150 Hz roughness tremolo,
// Selfridge aeroacoustic wind/swings, and band-limited APU chip synthesis.
// ---------------------------------------------------------------------------

test('modes and impact hardness: material decay follows td/f, Gaussian contact eliminates raised-cosine spectral nulls and adds chatter above 0.7, and sub+drive preserve weight above 400 Hz', () => {
  const { modes, impact } = require('../core/sound.js');
  const render = (spec, seed = 1, name = 'hit') => {
    const { Context } = fakeAudio();
    return impact(new Context(1, RATE * 3, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // 1. Material decay td/f ordering (rubber < wood < glass < steel) and 1/f scaling.
  const mats = ['rubber', 'wood', 'glass', 'steel'].map((material) => modes(300, { material, count: 4 }));
  for (let i = 1; i < mats.length; i++) {
    assert.ok(mats[i][0][1] > mats[i - 1][0][1], `material RT60 increases: ${mats[i - 1][0][1]} -> ${mats[i][0][1]}`);
  }
  const wood = modes(250, { material: 'wood', shape: 'bar', count: 3 });
  assert.ok(Math.abs(wood[1][0] / wood[0][0] - 25 / 9) < 1e-6, 'Euler-Bernoulli free-bar second mode ratio 25/9');
  assert.ok(Math.abs((wood[0][1] * wood[0][0]) - (wood[1][1] * wood[1][0])) < 1e-6, 'decay * frequency is invariant (td/f)');
  const skin = modes(140, { material: 'rubber', shape: 'membrane', count: 3 });
  assert.ok(Math.abs(skin[1][0] / skin[0][0] - 3.83171 / 2.40483) < 1e-3, 'circular membrane Bessel ratio j_11 / j_01');

  // 2. Prediction vs raised-cosine control: raised-cosine contact=0.002 has a spectral zero at 1000 Hz,
  // dropping a mode there >25 dB below 750 Hz; Gaussian hardness=0.35 has zero nulls (<6 dB local step).
  const rcNull = render({ modes: [[750, 0.25, 1], [1000, 0.25, 1]], contact: 0.002, rough: 0 });
  const rcDropDb = 20 * Math.log10(toneAmp(rcNull, 0.01, 0.15, 750) / Math.max(1e-12, toneAmp(rcNull, 0.01, 0.15, 1000)));
  assert.ok(rcDropDb > 25, `raised-cosine control has a deep spectral null at 1/contact (${rcDropDb.toFixed(1)} dB)`);

  const gauss = render({ modes: [[750, 0.25, 1], [1000, 0.25, 1]], hardness: 0.35, rough: 0 });
  const gaussDropDb = Math.abs(20 * Math.log10(toneAmp(gauss, 0.01, 0.15, 750) / Math.max(1e-12, toneAmp(gauss, 0.01, 0.15, 1000))));
  assert.ok(gaussDropDb < 6, `Gaussian hardness pulse eliminates the spectral null (${gaussDropDb.toFixed(2)} dB vs ${rcDropDb.toFixed(1)} dB)`);

  // Brightness rises monotonically with hardness across [0.15, 0.5, 0.85], and hardness > 0.7 adds micro-collision chatter.
  const probeModes = [[320, 0.3, 1], [900, 0.2, 0.8], [3200, 0.12, 0.6]];
  const brightness = [0.15, 0.5, 0.85].map((hardness) => {
    const x = render({ modes: probeModes, hardness, rough: 0 });
    return toneAmp(x, 0.01, 0.1, 3200) / toneAmp(x, 0.01, 0.1, 320);
  });
  assert.ok(brightness[0] < brightness[1] && brightness[1] < brightness[2], `monotonic brightness with hardness: ${brightness}`);

  // Micro-collision chatter test: on a low 90 Hz mode, hardness=0.9 injects secondary impulses in [3..14 ms] that re-excite >2 kHz energy.
  const noChatter = render({ modes: [[90, 0.2, 1], [4200, 0.002, 0.5]], hardness: 0.69, rough: 0 });
  const withChatter = render({ modes: [[90, 0.2, 1], [4200, 0.002, 0.5]], hardness: 0.95, rough: 0 });
  assert.ok(bandPower(withChatter, 0.006, 0.015, 3600, 4800) > 4 * bandPower(noChatter, 0.006, 0.015, 3600, 4800),
    'hardness > 0.7 adds van den Doel 15 ms micro-collision chatter');

  // 3. Sub-bass thump + 4x-oversampled tanh drive: small-speaker (>= 400 Hz) survival rises >20 dB over undriven sub.
  const cleanSub = render({ pitch: 75, material: 'rubber', count: 1, hardness: 0.1, sub: 0.8, drive: 0, rough: 0 });
  const drivenSub = render({ pitch: 75, material: 'rubber', count: 1, hardness: 0.1, sub: 0.8, drive: 0.75, rough: 0 });
  const phoneShareDb = (x) => 10 * Math.log10(bandPower(x, 0.005, 0.18, 400, 3200) / bandPower(x, 0.005, 0.18, 45, 3200));
  assert.ok(phoneShareDb(drivenSub) > phoneShareDb(cleanSub) + 15,
    `oversampled drive lifts >=400 Hz small-speaker harmonics (${phoneShareDb(cleanSub).toFixed(1)} -> ${phoneShareDb(drivenSub).toFixed(1)} dB)`);

  assert.throws(() => modes(0), /modes: pitch must be/);
  assert.throws(() => modes(220, { material: 'plastic' }), /modes: material must be/);
  assert.throws(() => render({ modes: probeModes, hardness: 1.5 }), /impact hit: hardness must be from 0 to 1/);
  assert.throws(() => render({ modes: probeModes, drive: -0.1 }), /impact hit: drive must be from 0 to 1/);
});

test('voice drive and tremolo add 4x WaveShaper saturation and 30-150 Hz roughness while preserving 2-input graph discipline', () => {
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 2, RATE);
  const out = voice(ctx, rng(1), 'alarm', 0.2, {
    pitch: 220, partials: [[1, 1], [1.41, 0.6]], hold: 0.4, decay: 0.3,
    drive: 0.5, tremolo: { rate: 65, depth: 0.8, delay: 0.02, rise: 0.04 },
  });
  assert.equal(out.kind, 'stereoPanner');
  for (const [t, k] of arrivals(record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const shaper = record.nodes.find((n) => n.kind === 'waveShaper');
  assert.ok(shaper && shaper.oversample === '4x' && shaper.curve.length >= 257, '4x oversampled tanh curve');
  const lfo = record.nodes.find((n) => n.kind === 'oscillator' && n.frequency.value === 65);
  assert.ok(lfo && Math.abs(lfo.at - 0.22) < 1e-9, 'roughness tremolo LFO starts at at + delay at 65 Hz');
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 220, drive: 2 }), /voice x: drive must be from 0 to 1/);
  assert.throws(() => voice(ctx, rng(1), 'x', 0, { pitch: 220, tremolo: { rate: 250, depth: 0.5 } }), /voice x: tremolo\.rate must be/);
});

test('wind obeys Selfridge u^8 aeroacoustic wake scaling, Strouhal whistle + 2f drag harmonic, and swing speed curves', () => {
  const { wind } = require('../core/sound.js');
  const make = (spec, seed = 4, name = 'air', channels = 2) => {
    const { Context } = fakeAudio();
    const src = wind(new Context(channels, RATE * 3, RATE), rng(seed), name, 0, spec);
    return src.buffer;
  };
  const rmsRange = (x, t0, t1) => {
    const sub = x.subarray(Math.round(t0 * RATE), Math.round(t1 * RATE));
    return Math.sqrt(sub.reduce((s, v) => s + v * v, 0) / sub.length);
  };

  // Doubling air speed from 0.5 to 1.0 raises wake power by ~24 dB (u^8 intensity => 2^4 = 16x amplitude = 24.08 dB).
  const half = make({ length: 1.2, speed: 0.5, colour: 260, level: 0.8 }).getChannelData(0);
  const full = make({ length: 1.2, speed: 1.0, colour: 260, level: 0.8 }).getChannelData(0);
  const wakeRiseDb = 20 * Math.log10(rmsRange(full, 0.2, 1.0) / rmsRange(half, 0.2, 1.0));
  assert.ok(wakeRiseDb > 20 && wakeRiseDb < 28, `aeroacoustic wake scales as u^8 (~24 dB per speed doubling), got ${wakeRiseDb.toFixed(2)} dB`);

  // Strouhal whistle tracks steady air speed proportionally (gust: 0) and carries a weaker drag tone at 2f.
  const whistled = make({ length: 1.2, speed: 0.8, gust: 0, colour: 200, level: 0.05, whistle: 1000, whistleLevel: 0.7 }).getChannelData(0);
  const fLift = bandPower(whistled, 0.2, 1.0, 760, 840);
  const fDrag = bandPower(whistled, 0.2, 1.0, 1540, 1660);
  const fOff = bandPower(whistled, 0.2, 1.0, 1150, 1250);
  assert.ok(fLift > 20 * fOff, 'Strouhal lift whistle peaks at whistle * speed (800 Hz)');
  assert.ok(fDrag > 2 * fOff && fLift > 8 * fDrag, '2f drag tone sits ~20 dB below lift tone');

  // Object swing curve peaks mid-gesture and ends silent.
  const swing = make({ length: 0.5, speed: [[0, 0.1], [0.22, 1], [0.5, 0.05]], colour: 900, whistle: 1200, whistleLevel: 0.4 }).getChannelData(0);
  assert.ok(rmsRange(swing, 0.16, 0.28) > 8 * rmsRange(swing, 0.01, 0.08), 'swing whoosh peaks with speed curve');
  assert.equal(swing[swing.length - 1], 0);
  assert.equal(hashSamples(swing), hashSamples(make({ length: 0.5, speed: [[0, 0.1], [0.22, 1], [0.5, 0.05]], colour: 900, whistle: 1200, whistleLevel: 0.4 }).getChannelData(0)));
  // Over the whole speed range the soft limit keeps every sample within -1..1, louder as speed grows.
  let lastRms = 0;
  for (const speed of [1, 2, 4]) {
    for (const extra of [{}, { whistle: 400, whistleLevel: 2, gust: 0 }]) {
      const buf = make({ length: 1, speed, ...extra });
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const x = buf.getChannelData(c);
        let p = 0;
        for (const v of x) p = Math.max(p, Math.abs(v));
        assert.ok(p <= 1, `wind speed ${speed} ${JSON.stringify(extra)} peaks at ${p}`);
      }
    }
    const level = rmsRange(make({ length: 1, speed }).getChannelData(0), 0.2, 0.8);
    assert.ok(level > lastRms, `wind at speed ${speed} is louder than slower air (${level.toFixed(4)} vs ${lastRms.toFixed(4)})`);
    lastRms = level;
  }
  assert.throws(() => make({ length: 0.5, speed: -1 }), /wind air: speed must be/);
});

test('chip synthesizes band-limited pulse duties, 32-step triangle, and 15-bit long/short LFSR noise with stepped envelopes', () => {
  const { chip } = require('../core/sound.js');
  const make = (spec, seed = 5, name = 'apu') => {
    const { Context } = fakeAudio();
    return chip(new Context(1, RATE * 2, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // Naive un-bandlimited pulse at 3520 Hz folds harmonics loudly into inharmonic bins; polyBLEP suppresses foldback >20 dB.
  const naive = new Float64Array(Math.round(0.4 * RATE));
  for (let i = 0, ph = 0; i < naive.length; i++, ph = (ph + 3520 / RATE) % 1) naive[i] = ph < 0.25 ? 0.5 : -0.5;
  const blep = make({ length: 0.4, wave: 'pulse', duty: 0.25, pitch: 3520, quantize: false, stepHz: 0, steps: 0, console: 'raw' });
  // Measure non-harmonic alias floor between fundamental and 2nd harmonic (e.g. 1400..2900 Hz, clear of 3520 Hz).
  const aliasDb = 10 * Math.log10(bandPower(blep, 0.05, 0.32, 1400, 2900) / bandPower(naive, 0.05, 0.32, 1400, 2900));
  assert.ok(aliasDb < -18, `polyBLEP pulse suppresses sub-fundamental alias spurs by ${(-aliasDb).toFixed(1)} dB`);

  // 50% square wave suppresses even harmonics (H2 << H1 and H3), while 12.5% duty excites strong H2.
  const sq = make({ length: 0.4, wave: 'pulse', duty: 0.5, pitch: 440, quantize: false, stepHz: 0, steps: 0, console: 'raw' });
  const thin = make({ length: 0.4, wave: 'pulse', duty: 0.125, pitch: 440, quantize: false, stepHz: 0, steps: 0, console: 'raw' });
  assert.ok(toneAmp(sq, 0.05, 0.3, 880) < 0.05 * toneAmp(sq, 0.05, 0.3, 440), '50% pulse has near-zero 2nd harmonic');
  assert.ok(toneAmp(thin, 0.05, 0.3, 880) > 0.5 * toneAmp(thin, 0.05, 0.3, 440), '12.5% pulse has strong 2nd harmonic');

  // Triangle wave + pitch curve (coin pickup jump).
  const tri = make({ length: 0.35, wave: 'triangle', pitch: [[0, 523.25], [0.08, 523.25], [0.081, 783.99], [0.35, 783.99]], level: 0.6 });
  assert.ok(toneAmp(tri, 0.12, 0.25, 784) > 4 * toneAmp(tri, 0.12, 0.25, 523), 'chip pitch curve steps cleanly to second note');

  // 15-bit LFSR noise: short (93-step) metallic mode concentrates power onto discrete comb harmonics
  // (fundamental 11186 / 93 = 120.3 Hz at rate ~12 kHz), resolved with fine 4 Hz DFT bins, unlike 32767-step long LFSR.
  const flatness = (x) => {
    const bins = [];
    for (let hz = 300; hz <= 6000; hz += 15) bins.push(Math.max(1e-18, toneAmp(x, 0.04, 0.34, hz) ** 2));
    const geo = Math.exp(bins.reduce((s, v) => s + Math.log(v), 0) / bins.length);
    const ari = bins.reduce((s, v) => s + v, 0) / bins.length;
    return geo / ari;
  };
  const hissLong = make({ length: 0.4, wave: 'noise', mode: 'long', pitch: 12000 });
  const buzzShort = make({ length: 0.4, wave: 'noise', mode: 'short', pitch: 12000 });
  assert.ok(flatness(buzzShort) < 0.45 * flatness(hissLong),
    `short 93-step LFSR is metallic/tonal vs 32767-step long LFSR (${flatness(buzzShort).toFixed(3)} vs ${flatness(hissLong).toFixed(3)})`);

  assert.equal(hashSamples(hissLong), hashSamples(make({ length: 0.4, wave: 'noise', mode: 'long', pitch: 12000 })));
  // With default attack and 60 Hz stepping, a blip starts on its first samples, and every length sounds.
  for (const length of [0.005, 0.01, 0.016, 0.2]) {
    const x = make({ length });
    const onset = x.findIndex((v) => Math.abs(v) > 0.01);
    assert.ok(onset >= 0 && onset < Math.round(0.001 * RATE), `chip length ${length} starts within 1 ms, at sample ${onset}`);
    let p = 0;
    for (const v of x) p = Math.max(p, Math.abs(v));
    assert.ok(p > 0.5, `chip length ${length} makes sound, peak ${p}`);
  }
  assert.throws(() => make({ length: 0.3, wave: 'saw' }), /chip apu: wave must be/);
  assert.throws(() => make({ length: 0.3, wave: 'noise', mode: 'mid' }), /chip apu: mode must be/);
});

test('foley renders impact and moving-pan friction cues deterministically with at most two inputs per node', () => {
  const { foley, reverb } = require('../core/sound.js');
  const cues = [
    {
      kind: 'impact', name: 'hit-0', at: 0.12, pan: -0.45, wet: 0.25,
      impact: { pitch: 260, material: 'wood', hardness: 0.7, sub: 0.25, velocity: 0.85, level: 0.6 },
    },
    {
      kind: 'friction', name: 'slip-0', at: 0.12, pan: [[0, -0.45], [0.25, 0.35]], wet: 0.15,
      friction: { length: 0.28, speed: [[0, 0.8], [0.2, 0.2], [0.28, 0]], pressure: [[0, 0.7], [0.28, 0]], level: 0.4 },
    },
    {
      kind: 'impact', name: 'hit-1', at: 0.55, pan: 0.6, wet: 0.2,
      impact: { pitch: 420, material: 'glass', hardness: 0.85, velocity: 0.5, level: 0.5 },
    },
  ];
  const buildGraph = (seed) => {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 2, RATE);
    const R = rng(seed);
    const rev = reverb(ctx, R, 'hall', { z: 0.3, size: 1.4 });
    const out = foley(ctx, R, cues, { room: rev, into: ctx.destination });
    return { record, out };
  };
  const a = buildGraph(7), b = buildGraph(7);
  for (const [t, k] of arrivals(a.record)) assert.ok(k <= 2, `a ${t.kind} takes ${k} inputs`);
  const sourcesA = a.record.nodes.filter((n) => n.kind === 'bufferSource');
  const sourcesB = b.record.nodes.filter((n) => n.kind === 'bufferSource');
  assert.ok(sourcesA.length >= 3, 'impact, friction and reverb impulse buffers created');
  sourcesA.forEach((s, i) => {
    assert.ok(Buffer.from(s.buffer.getChannelData(0).buffer).equals(Buffer.from(sourcesB[i].buffer.getChannelData(0).buffer)),
      `buffer ${i} is deterministic across runs`);
  });
  const panners = a.record.nodes.filter((n) => n.kind === 'stereoPanner');
  assert.equal(panners.length, 3);
  assert.deepEqual(panners[1].pan.events, [
    ['setValueAtTime', -0.45, 0.12],
    ['linearRampToValueAtTime', -0.45, 0.12],
    ['linearRampToValueAtTime', 0.35, 0.37],
  ], 'sliding friction cue ramps stereo pan across its span');
  assert.equal(a.out.duck.length, 3, 'returns ducking descriptors for music sidechain');

  // Empty cue list connects cleanly without throwing.
  const { Context } = fakeAudio();
  const ctx0 = new Context(2, RATE, RATE);
  const empty = foley(ctx0, rng(1), [], { into: ctx0.destination });
  assert.deepEqual(empty.duck, []);
  assert.throws(() => foley(ctx0, rng(1), [{ name: 'bad', at: 0 }], {}), /foley: cue 0 must hold impact or friction/);
});

test('formantVisemes maps all five VOWELS and custom F1/F2 formant triples with O/U rounding > AA/IY', () => {
  const { formantVisemes } = require('../core/sound.js');
  const named = formantVisemes([
    { at: 0, length: 0.25, formants: 'a' },
    { at: 0.7, length: 0.25, formants: 'e' },
    { at: 1.4, length: 0.25, formants: 'i' },
    { at: 2.1, length: 0.25, formants: 'o' },
    { at: 2.8, length: 0.25, formants: 'u' },
  ], { hz: 24, hold: 2 });
  assert.deepEqual(named.events.map((e) => e.viseme), ['AA', 'EH', 'IY', 'OH', 'OO']);
  assert.ok(named(2.15).round > named(0.05).round && named(2.85).round > named(1.45).round,
    'O and U vowels carry stronger lip rounding than AA and IY');

  // Custom F1/F2 formant triples (shifted speaker register) classify to nearest (log F1, log F2) vowel.
  const custom = formantVisemes([
    { at: 0, length: 0.25, formants: [[780, 90, 1], [1150, 100, 0.5], [2500, 130, 0.2]] },
    { at: 0.7, length: 0.25, formants: [[520, 75, 1], [1880, 100, 0.45]] },
    { at: 1.4, length: 0.25, formants: [[310, 60, 1], [2350, 100, 0.38]] },
    { at: 2.1, length: 0.25, formants: [[580, 80, 1], [860, 90, 0.48]] },
    { at: 2.8, length: 0.25, formants: [[320, 70, 1], [850, 85, 0.35]] },
  ], { hz: 24, hold: 2 });
  assert.deepEqual(custom.events.map((e) => e.viseme), ['AA', 'EH', 'IY', 'OH', 'OO']);
  assert.ok(custom(2.85).round >= 0.95 && custom(2.15).round >= 0.8);
});

test('formantVisemes syncs attack+hold timing, to glides and onset closures with formant() cues', () => {
  const { formant, formantVisemes } = require('../core/sound.js');
  const hz = 24;
  // Shared vocal cue table: mix of flat formant cue and { at, spec } style.
  const cues = [
    { at: 0.5, onset: 'P', pitch: 180, formants: 'a', to: 'i', attack: 0.05, hold: 0.45, decay: 0.2 },
    { at: 1.5, onset: 'M', spec: { pitch: 190, formants: 'o', attack: 0.04, hold: 0.36, decay: 0.2 } },
  ];
  const track = formantVisemes(cues, { hz, hold: 2 });
  // Cue 0: onset P sits at [10, 12) immediately before frame 12; vocal glide fills [12, 24) (12 frames -> 7 AA + 5 IY).
  assert.equal(track.events[0].viseme, 'MBP');
  assert.equal(track.events[0].startFrame, 10);
  assert.equal(track.events[0].endFrame, 12);
  assert.equal(track.events[1].viseme, 'AA');
  assert.equal(track.events[1].startFrame, 12);
  assert.equal(track.events[1].endFrame - track.events[1].startFrame, 7);
  assert.equal(track.events[2].viseme, 'IY');
  assert.equal(track.events[2].endFrame - track.events[2].startFrame, 5);
  assert.equal(track.events[2].endFrame, 24);

  // Cue 1: { at, spec } with attack + hold = 0.40 s = 10 frames [36..46); onset M sits immediately before at [34, 36).
  assert.equal(track.events[3].viseme, 'MBP');
  assert.equal(track.events[3].startFrame, 34);
  assert.equal(track.events[3].endFrame, 36);
  assert.equal(track.events[4].viseme, 'OH');
  assert.equal(track.events[4].startFrame, 36);
  assert.equal(track.events[4].endFrame, 46);
  assert.equal(track(34 / hz).open, 0);
  assert.equal(track(34 / hz).closure, 1);
  assert.ok(track(35 / hz).round > 0, 'lips pre-round for OH during M closure');

  // Custom formants + onset M at 0.6 s (frame 14): MBP[12,14) then OO[14,26) so mouth opens on frame 14 with audio.
  const moo = formantVisemes([{ at: 0.6, formants: [[300, 60, 1], [870, 80, 0.3]], onset: 'M' }], { hz, hold: 2 });
  assert.deepEqual(moo.events.map((e) => [e.viseme, e.startFrame, e.endFrame]), [['MBP', 12, 14], ['OO', 14, 26]]);

  // Rendering audio with the exact same cue objects leaves formant() output identical to a plain spec.
  const renderOne = (spec) => {
    const { Context } = fakeAudio();
    return formant(new Context(1, RATE * 2, RATE), rng(3), 'vox', 0.5, spec).buffer.getChannelData(0);
  };
  const fromCue = renderOne(cues[0]);
  const plain = renderOne({ pitch: 180, formants: 'a', to: 'i', attack: 0.05, hold: 0.45, decay: 0.2 });
  assert.equal(hashSamples(fromCue), hashSamples(plain), 'formant() audio is unchanged by shared viseme cue fields');
});

test('formantVisemes accepts empty cues and refuses malformed cues or unknown formant specs by name', () => {
  const { formantVisemes } = require('../core/sound.js');
  const empty = formantVisemes([]);
  assert.equal(empty(0.5).viseme, 'REST');
  assert.equal(empty(0.5).relax, 1);

  assert.throws(() => formantVisemes('bad'), /formantVisemes: cues must be a list/);
  assert.throws(() => formantVisemes([], null), /formantVisemes: opts must be/);
  assert.throws(() => formantVisemes([null]), /formantVisemes: cue 0/);
  assert.throws(() => formantVisemes([{ at: -1, formants: 'a' }]), /formantVisemes: cue 0: at must be/);
  assert.throws(() => formantVisemes([{ at: 1, formants: 'a' }, { at: 0.5, formants: 'e' }]), /formantVisemes: cue 1 at 0\.5 comes before cue 0 at 1/);
  assert.throws(() => formantVisemes([{ at: 0, formants: 'z' }]), /formantVisemes: cue 0: formants must be one of a, e, i, o, u/);
  assert.throws(() => formantVisemes([{ at: 0, formants: [] }]), /formantVisemes: cue 0: formants must be one of/);
  assert.throws(() => formantVisemes([{ at: 0, formants: [[10, 80, 1]] }]), /formantVisemes: cue 0: formants 0 frequency/);
  assert.throws(() => formantVisemes([{ at: 0, formants: [[22000, 80, 1]] }]), /formantVisemes: cue 0: formants 0 frequency/);
  assert.throws(() => formantVisemes([{ at: 0, spec: { formants: 'a', to: 'x' } }]), /formantVisemes: cue 0: to must be one of/);
  assert.throws(() => formantVisemes([{ at: 0, formants: 'a', onset: '' }]), /formantVisemes: cue 0: onset must be/);
  assert.throws(() => formantVisemes([{ at: 0, formants: 'a', length: 0 }]), /formantVisemes: cue 0: length must be/);
});

test('virtualBass synthesizes 2f, 3f and 4f missing-fundamental harmonics within input peak headroom', () => {
  const { virtualBass } = require('../core/sound.js');
  const n = Math.round(0.6 * RATE);
  const sub = new Float32Array(n);
  for (let i = 0; i < n; i++) sub[i] = 0.7 * Math.sin((2 * Math.PI * 60 * i) / RATE);
  const beforeHash = hashSamples(sub);

  const enhanced = virtualBass(sub, RATE, { cutoff: 110, strength: 0.6 });
  assert.ok(enhanced instanceof Float32Array && enhanced.length === n && enhanced !== sub);
  assert.equal(hashSamples(sub), beforeHash, 'virtualBass never mutates the input buffer');

  // 2f (120 Hz), 3f (180 Hz) and 4f (240 Hz) harmonics emerge strongly over the pure 60 Hz control.
  const dryH2 = toneAmp(sub, 0.15, 0.55, 120);
  const dryH3 = toneAmp(sub, 0.15, 0.55, 180);
  const dryH4 = toneAmp(sub, 0.15, 0.55, 240);
  const wetH2 = toneAmp(enhanced, 0.15, 0.55, 120);
  const wetH3 = toneAmp(enhanced, 0.15, 0.55, 180);
  const wetH4 = toneAmp(enhanced, 0.15, 0.55, 240);
  assert.ok(wetH2 > Math.max(0.05, 50 * dryH2), `2f (120 Hz) lift: ${wetH2.toFixed(4)} vs dry ${dryH2.toFixed(6)}`);
  assert.ok(wetH3 > Math.max(0.05, 50 * dryH3), `3f (180 Hz) lift: ${wetH3.toFixed(4)} vs dry ${dryH3.toFixed(6)}`);
  assert.ok(wetH4 > Math.max(0.02, 20 * dryH4), `4f (240 Hz) lift: ${wetH4.toFixed(4)} vs dry ${dryH4.toFixed(6)}`);

  // Monotonic harmonic lift with strength, and peak headroom <= input peak across amplitudes and strengths.
  let prevHarmPower = -1;
  for (const strength of [0, 0.25, 0.5, 1]) {
    const out = virtualBass(sub, RATE, { cutoff: 110, strength });
    const p = bandPower(out, 0.15, 0.55, 110, 270);
    assert.ok(p > prevHarmPower, `harmonic band power grows monotonically at strength ${strength}: ${p} <= ${prevHarmPower}`);
    prevHarmPower = p;
  }
  const peakOf = (a) => {
    let p = 0;
    for (let i = 0; i < a.length; i++) {
      const v = Math.abs(a[i]);
      if (v > p) p = v;
    }
    return p;
  };
  for (const amp of [0.1, 0.5, 0.85, 1, 2.5]) {
    const buf = new Float32Array(Math.round(0.3 * RATE));
    for (let i = 0; i < buf.length; i++) buf[i] = amp * Math.sin((2 * Math.PI * 60 * i) / RATE);
    const inPeak = peakOf(buf);
    for (const strength of [0.25, 0.5, 1]) {
      const outPeak = peakOf(virtualBass(buf, RATE, { strength }));
      assert.ok(outPeak <= inPeak, `amp ${amp} strength ${strength}: outPeak ${outPeak} > inPeak ${inPeak}`);
    }
  }
  // Accepts Float64Array and plain Array inputs without exceeding headroom.
  const arr = Array.from({ length: 4800 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * 60 * i) / RATE));
  assert.ok(peakOf(virtualBass(arr, RATE)) <= 0.8 + 1e-6);
  assert.ok(peakOf(virtualBass(Float64Array.from(arr), RATE)) <= 0.8 + 1e-6);

  // High-frequency signal well above cutoff (with smooth 20 ms fade-in so onset carries no sub-bass click) passes through untouched.
  const hi = new Float32Array(n);
  const fadeN = Math.round(0.02 * RATE);
  for (let i = 0; i < n; i++) {
    const env = i < fadeN ? 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeN) : 1;
    hi[i] = 0.6 * env * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  const hiOut = virtualBass(hi, RATE, { cutoff: 110, strength: 0.7 });
  let maxHiDiff = 0;
  for (let i = 0; i < n; i++) maxHiDiff = Math.max(maxHiDiff, Math.abs(hiOut[i] - hi[i]));
  assert.ok(maxHiDiff < 0.002, `high-frequency tone passes through untouched: max diff ${maxHiDiff}`);
  assert.ok(toneAmp(hiOut, 0.15, 0.55, 2000) < 1e-3, 'no spurious 2 kHz harmonic on 1 kHz input');

  // strength = 0, silent buffer and empty buffer bypasses cleanly.
  const zeroStr = virtualBass(sub, RATE, { strength: 0 });
  assert.ok(zeroStr !== sub && hashSamples(zeroStr) === beforeHash);
  assert.equal(virtualBass(new Float32Array(0), RATE).length, 0);
  assert.equal(peakOf(virtualBass(new Float32Array(512), RATE)), 0);

  // Validation refusals.
  assert.throws(() => virtualBass(null, RATE), /virtualBass: signal must be/);
  assert.throws(() => virtualBass([0, NaN], RATE), /virtualBass: signal\[1\] must be/);
  assert.throws(() => virtualBass(sub, 4000), /virtualBass: sr must be/);
  assert.throws(() => virtualBass(sub, RATE, null), /virtualBass: opts must be/);
  assert.throws(() => virtualBass(sub, RATE, { cutoff: 20 }), /virtualBass: cutoff must be/);
  assert.throws(() => virtualBass(sub, RATE, { cutoff: 500 }), /virtualBass: cutoff must be/);
  assert.throws(() => virtualBass(sub, RATE, { strength: -0.1 }), /virtualBass: strength must be/);
  assert.throws(() => virtualBass(sub, RATE, { strength: 1.5 }), /virtualBass: strength must be/);
});

test('virtualBass rejects DC, steps and infrasonic drift and limits mixed bass+mid without dry intermodulation distortion', () => {
  const { virtualBass } = require('../core/sound.js');
  const peakOf = (a) => {
    let p = 0;
    for (let i = 0; i < a.length; i++) {
      const v = Math.abs(a[i]);
      if (v > p) p = v;
    }
    return p;
  };
  const maxDiff = (a, b, from = 0) => {
    let d = 0;
    for (let i = from; i < a.length; i++) d = Math.max(d, Math.abs(b[i] - a[i]));
    return d;
  };

  // Constant DC buffer must pass through untouched at every strength (no gain explosion).
  const dc = new Float32Array(24000).fill(0.5);
  for (const strength of [0.25, 0.5, 1]) {
    const out = virtualBass(dc, RATE, { strength });
    const diff = maxDiff(dc, out);
    assert.ok(diff < 1e-6, `DC 0.5 at strength ${strength} moved by ${diff}`);
  }

  // Mid-buffer step stays within headroom and settles to exact 0.5 in steady state.
  const step = new Float32Array(24000);
  step.fill(0.5, 12000);
  const stepOut = virtualBass(step, RATE, { strength: 1 });
  assert.ok(peakOf(stepOut) <= 0.5, `step peak exceeded 0.5: ${peakOf(stepOut)}`);
  assert.ok(maxDiff(step, stepOut, 16000) < 1e-4, `step steady state drifted: ${maxDiff(step, stepOut, 16000)}`);

  // Infrasonic 5 Hz drift and single-sample impulse remain bounded (gain cap prevents blow-up).
  const n = Math.round(0.6 * RATE);
  const infra = new Float32Array(n);
  for (let i = 0; i < n; i++) infra[i] = 0.5 * Math.sin((2 * Math.PI * 5 * i) / RATE);
  const infraOut = virtualBass(infra, RATE, { strength: 1 });
  assert.ok(maxDiff(infra, infraOut) < 0.02, `5 Hz infrasonic drift inflated by ${maxDiff(infra, infraOut)}`);

  const imp = new Float32Array(12000);
  imp[1000] = 0.8;
  const impOut = virtualBass(imp, RATE, { strength: 1 });
  assert.ok(peakOf(impOut) <= peakOf(imp) && maxDiff(imp, impOut) < 0.02, `impulse diff ${maxDiff(imp, impOut)}`);

  // Mixed 60 Hz bass + 1000 Hz mid: strong 2f/3f/4f lift, peak <= input peak, and near-zero THD/IMD on 1 kHz.
  const mix = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mix[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE) + 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  const inPeak = peakOf(mix);
  const mixOut = virtualBass(mix, RATE, { cutoff: 110, strength: 0.7 });
  assert.ok(peakOf(mixOut) <= inPeak, `mixed peak ${peakOf(mixOut)} > inPeak ${inPeak}`);
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 120) > 0.12, 'mixed 60 Hz bass gains strong 2f harmonic');
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 180) > 0.03, 'mixed 60 Hz bass gains 3f harmonic');
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 2000) < 1e-4, `dry 1 kHz gained 2 kHz THD: ${toneAmp(mixOut, 0.15, 0.55, 2000)}`);
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 3000) < 1e-4, `dry 1 kHz gained 3 kHz THD: ${toneAmp(mixOut, 0.15, 0.55, 3000)}`);
  assert.ok(toneAmp(mixOut, 0.15, 0.55, 940) < 5e-4 && toneAmp(mixOut, 0.15, 0.55, 1060) < 5e-4,
    `dry 1 kHz gained 60 Hz IMD sidebands: 940=${toneAmp(mixOut, 0.15, 0.55, 940)}, 1060=${toneAmp(mixOut, 0.15, 0.55, 1060)}`);
});

test('haasWidth widens mono signals with exact mono-sum preservation, bass-mono centering and side polarity flip', () => {
  const { haasWidth } = require('../core/sound.js');
  const R = rng(11);
  const n = Math.round(0.5 * RATE);
  const noise = new Float32Array(n);
  const chord = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    noise[i] = 0.5 * (2 * R('haas', 'noise', i) - 1);
    const t = i / RATE;
    chord[i] = 0.2 * (Math.sin(2 * Math.PI * 80 * t) + Math.sin(2 * Math.PI * 330 * t)
      + Math.sin(2 * Math.PI * 550 * t) + Math.sin(2 * Math.PI * 1200 * t));
  }

  const maxMonoErr = (sig, { left, right }) => {
    let err = 0;
    for (let i = 0; i < sig.length; i++) err = Math.max(err, Math.abs(0.5 * (left[i] + right[i]) - sig[i]));
    return err;
  };
  const corrLR = ({ left, right }, from = Math.round(0.05 * RATE)) => {
    let xy = 0, xx = 0, yy = 0;
    for (let i = from; i < left.length; i++) {
      xy += left[i] * right[i];
      xx += left[i] * left[i];
      yy += right[i] * right[i];
    }
    return xy / Math.sqrt(Math.max(1e-24, xx * yy));
  };

  for (const sig of [noise, chord]) {
    for (const delay of [0, 0.0073, 0.012, 0.035]) {
      const res = haasWidth(sig, RATE, { delay, width: 0.7 });
      assert.ok(res.left instanceof Float32Array && res.right instanceof Float32Array);
      const err = maxMonoErr(sig, res);
      assert.ok(err < 1e-5, `haasWidth delay=${delay}: mono-sum max error ${err}`);
    }
  }

  // Stereo decorrelation grows with width.
  const midWide = haasWidth(noise, RATE, { delay: 0.012, width: 0.5 });
  const fullWide = haasWidth(noise, RATE, { delay: 0.012, width: 1 });
  assert.ok(corrLR(midWide) < 0.7, `default width=0.5 decorrelates noise: corr=${corrLR(midWide).toFixed(3)}`);
  assert.ok(Math.abs(corrLR(fullWide)) < 0.15, `width=1 decorrelates noise strongly: corr=${corrLR(fullWide).toFixed(3)}`);

  // bassMono keeps 60 Hz centred while widening 1 kHz.
  const sideRatio = ({ left, right }) => {
    let m2 = 0, s2 = 0;
    const i0 = Math.round(0.1 * RATE);
    for (let i = i0; i < left.length; i++) {
      const m = 0.5 * (left[i] + right[i]);
      const s = 0.5 * (left[i] - right[i]);
      m2 += m * m;
      s2 += s * s;
    }
    return Math.sqrt(s2 / Math.max(1e-24, m2));
  };
  const lowTone = new Float32Array(n);
  const hiTone = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lowTone[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE);
    hiTone[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  const lowWide = haasWidth(lowTone, RATE, { width: 0.8, bassMono: 150 });
  const hiWide = haasWidth(hiTone, RATE, { width: 0.8, bassMono: 150 });
  const lowFull = haasWidth(lowTone, RATE, { width: 0.8, bassMono: 0 });
  assert.ok(sideRatio(lowWide) < 0.2, `60 Hz stays centred under bassMono=150: side/mid=${sideRatio(lowWide).toFixed(3)}`);
  assert.ok(sideRatio(hiWide) > 0.65, `1 kHz stays wide under bassMono=150: side/mid=${sideRatio(hiWide).toFixed(3)}`);
  assert.ok(sideRatio(lowFull) > 0.65, `bassMono=0 widens 60 Hz too: side/mid=${sideRatio(lowFull).toFixed(3)}`);

  // side = -1 swaps left and right identically.
  const pos = haasWidth(noise, RATE, { side: 1 });
  const neg = haasWidth(noise, RATE, { side: -1 });
  assert.equal(hashSamples(pos.left), hashSamples(neg.right));
  assert.equal(hashSamples(pos.right), hashSamples(neg.left));

  // width = 0 and empty bypass.
  const mono = haasWidth(noise, RATE, { width: 0 });
  assert.equal(hashSamples(mono.left), hashSamples(noise));
  assert.equal(hashSamples(mono.right), hashSamples(noise));
  const empty = haasWidth([], RATE);
  assert.equal(empty.left.length, 0);
  assert.equal(empty.right.length, 0);

  // Validation refusals.
  assert.throws(() => haasWidth('bad', RATE), /haasWidth: signal must be/);
  assert.throws(() => haasWidth(noise, 1000), /haasWidth: sr must be/);
  assert.throws(() => haasWidth(noise, RATE, []), /haasWidth: opts must be/);
  assert.throws(() => haasWidth(noise, RATE, { delay: -0.001 }), /haasWidth: delay must be/);
  assert.throws(() => haasWidth(noise, RATE, { delay: 0.05 }), /haasWidth: delay must be/);
  assert.throws(() => haasWidth(noise, RATE, { width: 1.5 }), /haasWidth: width must be/);
  assert.throws(() => haasWidth(noise, RATE, { bassMono: 10 }), /haasWidth: bassMono must be/);
  assert.throws(() => haasWidth(noise, RATE, { side: 0 }), /haasWidth: side must be/);
});

test('decorrelate phase-spreads stereo channels deterministically with exact mono-sum preservation and bass-mono centering', () => {
  const { decorrelate } = require('../core/sound.js');
  const R1 = rng(23);
  const R2 = rng(29);
  const n = Math.round(0.5 * RATE);
  const noise = new Float32Array(n);
  const chord = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    noise[i] = 0.5 * (2 * R1('decor', 'noise', i) - 1);
    const t = i / RATE;
    chord[i] = 0.2 * (Math.sin(2 * Math.PI * 80 * t) + Math.sin(2 * Math.PI * 440 * t)
      + Math.sin(2 * Math.PI * 880 * t) + Math.sin(2 * Math.PI * 1760 * t));
  }

  const maxMonoErr = (sig, { left, right }) => {
    let err = 0;
    for (let i = 0; i < sig.length; i++) err = Math.max(err, Math.abs(0.5 * (left[i] + right[i]) - sig[i]));
    return err;
  };
  const corrLR = ({ left, right }, from = Math.round(0.05 * RATE)) => {
    let xy = 0, xx = 0, yy = 0;
    for (let i = from; i < left.length; i++) {
      xy += left[i] * right[i];
      xx += left[i] * left[i];
      yy += right[i] * right[i];
    }
    return xy / Math.sqrt(Math.max(1e-24, xx * yy));
  };

  // Exact mono-sum preservation with zero comb-notch collapse on noise and chord.
  for (const sig of [noise, chord]) {
    for (const stages of [1, 4, 8]) {
      const out = decorrelate(sig, RATE, R1, 'bed', { stages });
      assert.ok(out.left instanceof Float32Array && out.right instanceof Float32Array);
      const err = maxMonoErr(sig, out);
      assert.ok(err < 1e-5, `decorrelate stages=${stages}: mono-sum max error ${err}`);
    }
  }
  const bed = decorrelate(noise, RATE, R1, 'bed', { width: 0.85 });
  const monoDown = new Float32Array(n);
  for (let i = 0; i < n; i++) monoDown[i] = 0.5 * (bed.left[i] + bed.right[i]);
  const dryPow = bandPower(noise, 0.1, 0.45, 300, 3000);
  const monoPow = bandPower(monoDown, 0.1, 0.45, 300, 3000);
  assert.ok(Math.abs(10 * Math.log10(monoPow / dryPow)) < 0.01, 'mono downmix suffers zero comb-notch loss');

  // Strong L/R decorrelation.
  assert.ok(Math.abs(corrLR(bed)) < 0.35, `width=0.85 achieves strong decorrelation: corr=${corrLR(bed).toFixed(3)}`);
  const full = decorrelate(noise, RATE, R1, 'bed', { width: 1 });
  assert.ok(Math.abs(corrLR(full)) < 0.12, `width=1 approaches orthogonal stereo: corr=${corrLR(full).toFixed(3)}`);

  // bassMono centering on 60 Hz vs 1 kHz.
  const sideRatio = ({ left, right }) => {
    let m2 = 0, s2 = 0;
    const i0 = Math.round(0.1 * RATE);
    for (let i = i0; i < left.length; i++) {
      const m = 0.5 * (left[i] + right[i]);
      const s = 0.5 * (left[i] - right[i]);
      m2 += m * m;
      s2 += s * s;
    }
    return Math.sqrt(s2 / Math.max(1e-24, m2));
  };
  const lowTone = new Float32Array(n);
  const hiTone = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lowTone[i] = 0.5 * Math.sin((2 * Math.PI * 60 * i) / RATE);
    hiTone[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  assert.ok(sideRatio(decorrelate(lowTone, RATE, R1, 'sub', { bassMono: 150 })) < 0.2, '60 Hz stays centred under bassMono=150');
  assert.ok(sideRatio(decorrelate(hiTone, RATE, R1, 'hi', { bassMono: 150 })) > 0.55, '1 kHz spreads wide under bassMono=150');

  // Seed/name determinism and independence.
  const a1 = decorrelate(noise, RATE, R1, 'pad');
  const a2 = decorrelate(noise, RATE, rng(23), 'pad');
  const bSeed = decorrelate(noise, RATE, R2, 'pad');
  const bName = decorrelate(noise, RATE, R1, 'other');
  assert.equal(hashSamples(a1.left), hashSamples(a2.left));
  assert.equal(hashSamples(a1.right), hashSamples(a2.right));
  assert.notEqual(hashSamples(a1.left), hashSamples(bSeed.left), 'different seed yields different phase spread');
  assert.notEqual(hashSamples(a1.left), hashSamples(bName.left), 'different name yields different phase spread');

  // width = 0 and empty bypass.
  const mono = decorrelate(noise, RATE, R1, 'pad', { width: 0 });
  assert.equal(hashSamples(mono.left), hashSamples(noise));
  assert.equal(hashSamples(mono.right), hashSamples(noise));
  const empty = decorrelate([], RATE, R1, 'pad');
  assert.equal(empty.left.length, 0);
  assert.equal(empty.right.length, 0);

  // Validation refusals.
  assert.throws(() => decorrelate(null, RATE, R1, 'pad'), /decorrelate pad: signal must be/);
  assert.throws(() => decorrelate(noise, 500000, R1, 'pad'), /decorrelate pad: sr must be/);
  assert.throws(() => decorrelate(noise, RATE, null, 'pad'), /decorrelate pad: R must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, ''), /decorrelate: name must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', null), /decorrelate pad: opts must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { stages: 0 }), /decorrelate pad: stages must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { stages: 2.5 }), /decorrelate pad: stages must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { width: -0.1 }), /decorrelate pad: width must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { bassMono: 15 }), /decorrelate pad: bassMono must be/);
  assert.throws(() => decorrelate(noise, RATE, R1, 'pad', { spread: 0.001 }), /decorrelate pad: spread must be/);
});

test('struck models stiff-string inharmonicity, felt-hammer velocity brightness, two-stage bridge sustain and stereo tremolo', () => {
  const { struck } = require('../core/sound.js');
  const run = (spec, seed = 7, name = 'felt') => {
    const { Context } = fakeAudio();
    return struck(new Context(2, RATE * 4, RATE), rng(seed), name, 0, spec).buffer;
  };

  // 1. Stiff-string partial stretch: f_6 = 6 * f0 * sqrt(1 + B * 36) shifts partial 6 upward when B = 0.006.
  const f0 = 200;
  const harmonic = run({ pitch: f0, inharmonicity: 0, strings: 1, hardness: 0.9, thump: 0, body: false, stereo: false, decay: 1.5 }).getChannelData(0);
  const stiff = run({ pitch: f0, inharmonicity: 0.006, strings: 1, hardness: 0.9, thump: 0, body: false, stereo: false, decay: 1.5 }).getChannelData(0);
  const expectedStiff6 = 6 * f0 * Math.sqrt(1 + 0.006 * 36);
  assert.ok(toneAmp(harmonic, 0.04, 0.35, 6 * f0) > 6 * toneAmp(harmonic, 0.04, 0.35, expectedStiff6),
    'B = 0 places partial 6 at exact 6 * f0');
  assert.ok(toneAmp(stiff, 0.04, 0.35, expectedStiff6) > 6 * toneAmp(stiff, 0.04, 0.35, 6 * f0),
    `B = 0.006 stretches partial 6 to ${expectedStiff6.toFixed(1)} Hz`);

  // 2. Velocity & felt hardness coupling: soft felt strike rolls off upper partials strongly vs hard forte strike.
  const feltSoft = run({ pitch: 261.63, hardness: 0.18, velocity: 0.25, thump: 0, stereo: false }).getChannelData(0);
  const hardLoud = run({ pitch: 261.63, hardness: 0.82, velocity: 0.98, thump: 0, stereo: false }).getChannelData(0);
  const hiRatio = (x) => bandPower(x, 0.01, 0.25, 1600, 5200) / Math.max(1e-18, bandPower(x, 0.01, 0.25, 220, 600));
  assert.ok(10 * Math.log10(hiRatio(hardLoud) / hiRatio(feltSoft)) > 12,
    'hard forte strike excites > 12 dB more upper-harmonic energy than soft felt');

  // 3. Two-stage bridge sustain: bridge > 0 keeps singing aftersound well past prompt decay.
  const singleStage = run({ pitch: 220, decay: 0.28, afterDecay: 2.4, bridge: 0, stereo: false }).getChannelData(0);
  const coupledBridge = run({ pitch: 220, decay: 0.28, afterDecay: 2.4, bridge: 0.32, stereo: false }).getChannelData(0);
  const winRms = (x, t0, t1) => {
    const i0 = Math.round(t0 * RATE), i1 = Math.round(t1 * RATE);
    let s = 0;
    for (let i = i0; i < Math.min(x.length, i1); i++) s += x[i] * x[i];
    return Math.sqrt(s / Math.max(1, i1 - i0));
  };
  assert.ok(winRms(coupledBridge, 0.55, 0.85) > 0.004, 'coupled bridge aftersound sustains above -48 dBFS at 0.55..0.85 s');
  assert.ok(20 * Math.log10(winRms(coupledBridge, 0.55, 0.85) / Math.max(1e-6, winRms(singleStage, 0.55, 0.85))) > 18,
    'coupled bridge sustains > 18 dB louder than single-stage decay in the aftersound tail');

  // 4. Stereo unison + opposite-phase epiano tremolo stay mono-safe on fundamental and fade cleanly to 0.
  const ep = run({ pitch: 329.63, strings: 1, tine: 0.4, bark: 0.3, tremolo: { depth: 0.6, rate: 5, stereo: true }, length: 0.7, release: 0.12 });
  const [epL, epR] = [ep.getChannelData(0), ep.getChannelData(1)];
  assert.equal(ep.numberOfChannels, 2);
  assert.equal(epL[epL.length - 1], 0);
  assert.equal(epR[epR.length - 1], 0);
  let diffPow = 0, sumPow = 0;
  for (let i = 0; i < Math.round(0.6 * RATE); i++) {
    diffPow += (epL[i] - epR[i]) ** 2;
    sumPow += (epL[i] + epR[i]) ** 2;
  }
  assert.ok(diffPow > 0.02 * sumPow && sumPow > 0, 'stereo tremolo pans across L/R without cancelling mono sum');
  assert.equal(hashSamples(epL), hashSamples(run({ pitch: 329.63, strings: 1, tine: 0.4, bark: 0.3, tremolo: { depth: 0.6, rate: 5, stereo: true }, length: 0.7, release: 0.12 }).getChannelData(0)));
  assert.throws(() => run({ pitch: 220, strings: 4 }), /struck felt: strings must be a whole number from 1 to 3/);
});

test('subtractive synthesizes polyBLEP unison waves, -1 octave sub and 2/4-pole ZDF resonant filter envelopes deterministically', () => {
  const { subtractive } = require('../core/sound.js');
  const run = (spec, seed = 11, name = 'syn') => {
    const { Context } = fakeAudio();
    return subtractive(new Context(2, RATE * 3, RATE), rng(seed), name, 0, spec).buffer;
  };

  // 1. Resonant filter envelope opens early spectrum and closes toward sustain.
  const swept = run({
    pitch: 110, wave: 'saw', stereo: false, poles: 4, cutoff: 180, q: 4.5, envAmount: 3.5,
    filterEnv: { attack: 0.005, decay: 0.18, sustain: 0.05, release: 0.12 },
    attack: 0.005, decay: 0.3, sustain: 0.9, hold: 0.4, release: 0.12, drive: 0,
  }).getChannelData(0);
  const earlyBright = bandPower(swept, 0.01, 0.08, 900, 2600) / Math.max(1e-18, bandPower(swept, 0.01, 0.08, 90, 260));
  const lateBright = bandPower(swept, 0.35, 0.55, 900, 2600) / Math.max(1e-18, bandPower(swept, 0.35, 0.55, 90, 260));
  assert.ok(10 * Math.log10(earlyBright / Math.max(1e-18, lateBright)) > 12,
    'filter ADSR envAmount sweeps upper harmonics down > 12 dB from attack to sustain');

  // 2. -1 octave sub-oscillator adds strong f0/2 fundamental weight, and high Q stays finite.
  const noSub = run({ pitch: 160, wave: 'pulse', duty: 0.4, pwm: 0.15, sub: 0, cutoff: 1400, q: 9, stereo: false, length: 0.5 }).getChannelData(0);
  const withSub = run({ pitch: 160, wave: 'pulse', duty: 0.4, pwm: 0.15, sub: 0.7, cutoff: 1400, q: 9, stereo: false, length: 0.5 }).getChannelData(0);
  assert.ok(noSub.every(Number.isFinite) && withSub.every(Number.isFinite));
  assert.ok(20 * Math.log10(toneAmp(withSub, 0.05, 0.4, 80) / Math.max(1e-12, toneAmp(noSub, 0.05, 0.4, 80))) > 18,
    'sub > 0 adds > 18 dB at pitch / 2');

  // 3. Stereo 5-voice unison spreads L/R while preserving strong mono sum, and supports triangle/sine/bandpass/highpass/formant.
  const padBuf = run({
    pitch: 220, wave: 'saw', unison: 5, detune: 16, spread: 0.75, stereo: true,
    cutoff: 1800, q: 1.5, formant: [[1100, 2.5, 5]], length: 0.6,
  });
  const [pL, pR] = [padBuf.getChannelData(0), padBuf.getChannelData(1)];
  let xy = 0, xx = 0, yy = 0, monoE = 0;
  for (let i = Math.round(0.08 * RATE); i < Math.round(0.55 * RATE); i++) {
    xy += pL[i] * pR[i]; xx += pL[i] * pL[i]; yy += pR[i] * pR[i];
    monoE += (0.5 * (pL[i] + pR[i])) ** 2;
  }
  const corr = xy / Math.sqrt(xx * yy);
  assert.ok(corr < 0.92 && monoE > 0.25 * (xx + yy), `unison stereo correlation ${corr.toFixed(3)} stays wide and mono-safe`);
  for (const [wave, filterType, poles] of [['triangle', 'bandpass', 2], ['sine', 'highpass', 4]]) {
    const b = run({ pitch: 330, wave, filterType, poles, cutoff: 600, length: 0.25 }).getChannelData(0);
    assert.ok(b.some((v) => Math.abs(v) > 0.1) && b[b.length - 1] === 0);
  }
  // Driven asymmetric pulse waves stay DC-blocked (< 0.001 FS mean) in both mono and stereo.
  for (const stereo of [false, true]) {
    const pb = run({ pitch: 110, wave: 'pulse', duty: 0.34, drive: 0.35, unison: stereo ? 3 : 1, stereo, length: 0.6 });
    for (let c = 0; c < pb.numberOfChannels; c++) {
      const ch = pb.getChannelData(c);
      const mean = ch.reduce((s, v) => s + v, 0) / ch.length;
      assert.ok(Math.abs(mean) < 0.001, `driven pulse channel ${c} (stereo=${stereo}) stays DC-free, got ${mean}`);
    }
  }
  assert.throws(() => run({ pitch: 220, wave: 'square' }), /subtractive syn: wave must be saw, pulse, triangle or sine/);
  assert.throws(() => run({ pitch: 220, poles: 3 }), /subtractive syn: poles must be 2 or 4/);
});

test('drum synthesizes multi-layer kick, snare and open/closed hat without raw digital white static', () => {
  const { drum } = require('../core/sound.js');
  const hit = (spec, seed = 5, name = 'kit') => {
    const { Context } = fakeAudio();
    return drum(new Context(1, RATE * 2, RATE), rng(seed), name, 0, spec).buffer.getChannelData(0);
  };

  // Kick: pitch sweeps downward from transient attack into sub body, and drive adds audible upper harmonics.
  const kickClean = hit({ kind: 'kick', pitch: 52, punch: 0.75, click: 0, drive: 0 });
  const kickDriven = hit({ kind: 'kick', pitch: 52, punch: 0.75, click: 0.35, drive: 0.45 });
  const zcr = (x, t0, t1) => {
    const i0 = Math.round(t0 * RATE), i1 = Math.round(t1 * RATE);
    let c = 0;
    for (let i = i0 + 1; i < i1; i++) if ((x[i - 1] >= 0) !== (x[i] >= 0)) c++;
    return c / (2 * (t1 - t0));
  };
  assert.ok(zcr(kickClean, 0.001, 0.016) > 2 * zcr(kickClean, 0.06, 0.18), 'kick membrane sweeps downward into f0');
  assert.ok(bandPower(kickDriven, 0.02, 0.18, 140, 900) > 3 * bandPower(kickClean, 0.02, 0.18, 140, 900),
    'kick drive and beater click add audible mid-bass harmonics');

  // Snare: wires add crisp mid-high rattle (1.5-7 kHz) while rolling off harsh > 14 kHz static.
  const snareDry = hit({ kind: 'snare', pitch: 185, wires: 0, snap: 0.2 });
  const snareWired = hit({ kind: 'snare', pitch: 185, wires: 0.75, snap: 0.6 });
  assert.ok(bandPower(snareWired, 0.01, 0.16, 1800, 6500) > 8 * bandPower(snareDry, 0.01, 0.16, 1800, 6500),
    'snare wires populate 1.8-6.5 kHz body');
  assert.ok(bandPower(snareWired, 0.01, 0.16, 1800, 6500) > 6 * bandPower(snareWired, 0.01, 0.16, 14500, 20000),
    'snare wires roll off above 14.5 kHz instead of dumping raw white static');

  // Hat: open: 1 rings far longer than open: 0.
  const energySpan = (x) => {
    let total = 0;
    for (const v of x) total += v * v;
    let acc = 0;
    for (let i = 0; i < x.length; i++) {
      acc += x[i] * x[i];
      if (acc >= 0.9 * total) return i / RATE;
    }
    return x.length / RATE;
  };
  const closedHat = hit({ kind: 'hat', open: 0 });
  const openHat = hit({ kind: 'hat', open: 1 });
  assert.ok(energySpan(openHat) > 3 * energySpan(closedHat),
    `open hat rings longer than closed hat (${energySpan(openHat).toFixed(3)} s vs ${energySpan(closedHat).toFixed(3)} s)`);
  assert.equal(openHat[openHat.length - 1], 0);
  assert.throws(() => hit({ kind: 'cowbell' }), /drum kit: kind must be 'kick', 'snare' or 'hat'/);
});

test('texture renders stereo broadband rain, water, air and ember without metallic resonance spikes, and motionCurve couples kinematics cleanly', () => {
  const { texture, motionCurve, friction } = require('../core/sound.js');
  const { Context } = fakeAudio();

  // 1. motionCurve: stationary -> 0; linear -> exact speed; harmonic -> peak at midpoint; zero-phase smoothing keeps peak centred.
  const stillCurve = motionCurve(1, 0.1, () => [12, -5]);
  assert.ok(stillCurve.every(([, v]) => v === 0), 'stationary trajectory yields exact 0 everywhere');
  assert.equal(stillCurve[0][0], 0);
  assert.equal(stillCurve[stillCurve.length - 1][0], 1);

  const linearRaw = motionCurve(1, 0.25, (t) => [3 * t, 4 * t], { max: null });
  assert.ok(linearRaw.every(([, v]) => Math.abs(v - 5) < 1e-9), 'constant 2D velocity [3, 4] measures raw speed 5');
  const linearNorm = motionCurve(1, 0.25, (t) => [3 * t, 4 * t]);
  assert.ok(linearNorm.every(([, v]) => Math.abs(v - 1) < 1e-9), "max: 'peak' normalises constant speed to 1");

  const oscCurve = motionCurve(2, 0.02, (t) => Math.cos((Math.PI * t) / 2), { smooth: 0.06 });
  let peakIdx = 0;
  for (let i = 1; i < oscCurve.length; i++) if (oscCurve[i][1] > oscCurve[peakIdx][1]) peakIdx = i;
  assert.ok(Math.abs(oscCurve[peakIdx][0] - 1) <= 0.04, `zero-phase smoothed cosine speed peaks near t=1.0 s, got ${oscCurve[peakIdx][0]}`);
  assert.equal(oscCurve[peakIdx][1], 1);
  assert.ok(oscCurve[0][1] < 0.25 && oscCurve[oscCurve.length - 1][1] < 0.25);

  for (const [fn, msg] of [
    [() => motionCurve(0, 0.1, () => 0), /motionCurve: duration must be/],
    [() => motionCurve(1, 2, () => 0), /motionCurve: dt must be/],
    [() => motionCurve(1, 0.1, 'bad'), /motionCurve: sampleFn must be a function/],
    [() => motionCurve(1, 0.5, (t) => (t === 0 ? [1, 2] : [1])), /changed dimension/],
    [() => motionCurve(1, 0.5, () => NaN), /must be finite/],
  ]) assert.throws(fn, msg);

  // 2. Broadband textures: decorrelated stereo, zero narrow metallic spikes, and exact silence where intensity is 0.
  for (const kind of ['rain', 'water', 'air', 'ember']) {
    const buf = texture(new Context(2, RATE * 2, RATE), rng(13), kind, 0, { kind, length: 1.4, intensity: 0.7 }).buffer;
    assert.equal(buf.numberOfChannels, 2);
    const [L, Rch] = [buf.getChannelData(0), buf.getChannelData(1)];
    let xy = 0, xx = 0, yy = 0;
    for (let i = Math.round(0.2 * RATE); i < Math.round(1.2 * RATE); i++) {
      xy += L[i] * Rch[i]; xx += L[i] * L[i]; yy += Rch[i] * Rch[i];
    }
    const corr = Math.abs(xy / Math.sqrt(xx * yy));
    assert.ok(corr < 0.5, `${kind} stereo correlation ${corr.toFixed(3)} is decorrelated`);
    assert.equal(L[L.length - 1], 0);
  }

  // Broadband crest across 24 log-spaced probes in 500..5500 Hz on rain: no narrow shaker-like resonance spike.
  const rainL = texture(new Context(2, RATE * 2, RATE), rng(19), 'rain', 0, { kind: 'rain', length: 1.5, intensity: 0.75 }).buffer.getChannelData(0);
  const bins = Array.from({ length: 24 }, (_, k) => {
    const f = 500 * (5500 / 500) ** (k / 23);
    return bandPower(rainL, 0.2, 1.3, f * 0.94, f * 1.06, 7);
  });
  const sortedBins = [...bins].sort((a, b) => a - b);
  const medianBin = sortedBins[12];
  const maxSpikeDb = 10 * Math.log10(Math.max(...bins) / Math.max(1e-20, medianBin));
  assert.ok(maxSpikeDb < 14, `rain spectrum stays broadband without narrow metallic spikes (max/median = ${maxSpikeDb.toFixed(2)} dB)`);

  // Kinematic coupling: trajectory pausing over [0.6, 1.0] s drives both texture and friction to silence there.
  const gatedMove = motionCurve(1.4, 0.02, (t) => (t < 0.45 ? t * 100 : t < 1.05 ? 45 : 45 + (t - 1.05) * 100));
  const coupledRain = texture(new Context(2, RATE * 2, RATE), rng(3), 'coupled', 0, {
    kind: 'water', length: 1.4, intensity: gatedMove, fade: 0.02,
  }).buffer.getChannelData(0);
  const coupledFric = friction(new Context(1, RATE * 2, RATE), rng(3), 'slide', 0, {
    length: 1.4, speed: gatedMove,
  }).buffer.getChannelData(0);
  const segPow = (x, a, b) => {
    let s = 0;
    for (let i = Math.round(a * RATE); i < Math.round(b * RATE); i++) s += x[i] * x[i];
    return s;
  };
  assert.ok(segPow(coupledRain, 0.6, 0.95) < 1e-12, 'water texture drops below -120 dBFS silence while trajectory rests');
  assert.ok(segPow(coupledRain, 0.08, 0.38) > 1e-3 && segPow(coupledFric, 0.08, 0.38) > 1e-3);
  assert.throws(() => texture(new Context(2, RATE, RATE), rng(1), 'bad', 0, { kind: 'hail', length: 1 }), /texture bad: kind must be/);
});

test('the film scaffold supports struck, subtractive, drum, texture, new instruments, foley drums/textures and CUSTOM_SOUNDS', async (t) => {
  const { soundStems } = require('../tools/contact-sheet.js');
  const piece = scaffold(t, {
    ELEMENTS: "[{ name: 'stage', enter: 0, exit: DUR }]",
    CUSTOM_SOUNDS: `{
      sweep: (ctx, R, name, at, spec) => {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(spec.hz || 140, at);
        const filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.Q.setValueAtTime(5, at);
        filt.frequency.setValueAtTime(260, at);
        filt.frequency.exponentialRampToValueAtTime(1800, at + 0.25);
        const g = ctx.createGain();
        g.gain.setValueAtTime(spec.peak ?? 0.3, at);
        g.gain.linearRampToValueAtTime(0, at + (spec.length ?? 0.35));
        osc.connect(filt);
        filt.connect(g);
        osc.start(at);
        osc.stop(at + (spec.length ?? 0.35));
        return g;
      }
    }`,
    SOUNDS: '['
      + "{ at: 0, cause: 'first', role: 'music', instrument: { kind: 'pad', pitch: 110, length: 3.2, level: 0.05 } },"
      + "{ at: 0.2, cause: 'stage', struck: { pitch: 261.63, hardness: 0.35, length: 0.6, level: 0.45 } },"
      + "{ at: 0.6, cause: 'stage', subtractive: { pitch: 130.81, wave: 'saw', cutoff: 900, q: 3, length: 0.4, level: 0.4 } },"
      + "{ at: 1.0, cause: 'stage', drum: { kind: 'kick', level: 0.5 }, pan: -0.1 },"
      + "{ at: 1.3, cause: 'stage', texture: { kind: 'rain', length: 1.2, intensity: 0.4, fade: 0.6, level: 0.2 } },"
      + "{ at: 1.8, cause: 'stage', instrument: { kind: 'piano', pitch: 392, length: 0.7, level: 0.45, pan: 0.25 } },"
      + "{ at: 2.2, cause: 'stage', custom: { name: 'sweep', hz: 165, peak: 0.35, length: 0.4 }, pan: -0.3 },"
      + "{ at: 2.7, cause: 'stage', foley: [{ dt: 0, drum: { kind: 'snare', level: 0.4 } }, { dt: 0.12, texture: { kind: 'water', length: 0.25, intensity: 0.5, level: 0.3 } }] }"
      + ']',
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const stems = soundStems(solved.state.cues.sounds);
  assert.ok(stems && stems.bed.length === 1 && stems.events.length === 6);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  assert.ok(record.nodes.some((n) => n.kind === 'biquadFilter' && n.Q.events.length > 0), 'CUSTOM_SOUNDS Web Audio graph ran');
  assert.match(
    solve(scaffold(t, { SOUNDS: "[{ at: 0.5, cause: 'first', custom: { name: 'missing' } }]" })).stages.error?.message ?? '',
    /^sound 0's custom names no function in CUSTOM_SOUNDS/,
  );
});

test('bubble bounds upward chirp without runaway laser sweeps and separates submerged cavity churn from surface meniscus pops', () => {
  const { Context } = fakeAudio();
  const makeMono = (spec, seed = 5) => bubble(new Context(1, RATE * 3, RATE), rng(seed), 'liq', 0, spec).buffer.getChannelData(0);

  // Bounded chirp: even at high rise (0.5), instantaneous pitch stays near f0 * (1 + rise), never sweeping 3x-5x.
  const bHigh = makeMono({ radius: 3, rise: 0.5, depth: 0.4, pop: 0 });
  const f0 = 3260 / 3;
  const fStart = fundamental(bHigh, Math.round(0.001 * RATE), 256, f0 * 1.05);
  const fTail = fundamental(bHigh, Math.round(0.032 * RATE), 256, f0 * 1.45);
  assert.ok(fTail > 1.15 * fStart && fTail < 1.65 * f0,
    `bounded upward chirp stays physical: ${fStart.toFixed(1)} -> ${fTail.toFixed(1)} Hz (f0=${f0.toFixed(1)} Hz)`);

  // Submerged deep churn vs surface popping meniscus burst: surface pops carry significantly higher >= 2.2 kHz energy.
  const deep = makeMono({ length: 1.6, rate: 24, radius: [3, 11], depth: 0.85, pop: 0.02 }, 11);
  const surf = makeMono({ length: 1.6, rate: 24, radius: [1.8, 7], depth: 0.05, pop: 0.85 }, 11);
  const hiShare = (x) => bandPower(x, 0.1, 1.45, 2200, 7500, 60) / Math.max(1e-12, bandPower(x, 0.1, 1.45, 160, 1200, 30));
  assert.ok(hiShare(surf) > 6 * hiShare(deep),
    `surface meniscus pops carry >= 6x higher 2.2-7.5 kHz share than deep submerged bubbles (${hiShare(surf).toFixed(3)} vs ${hiShare(deep).toFixed(3)})`);
  assert.ok(bandPower(deep, 0.1, 1.45, 180, 900, 25) > 4 * bandPower(deep, 0.1, 1.45, 2400, 7000, 60),
    'deep submerged stream concentrates energy in warm 180-900 Hz water-cavity register');

  // Stereo stream mode decorrelates left and right bubble placements cleanly.
  const stBuf = bubble(new Context(2, RATE * 2, RATE), rng(9), 'stream', 0, { length: 1.2, rate: 30, stereo: true }).buffer;
  assert.equal(stBuf.numberOfChannels, 2);
  let diffSq = 0;
  const [l, r] = [stBuf.getChannelData(0), stBuf.getChannelData(1)];
  for (let i = 0; i < l.length; i++) diffSq += (l[i] - r[i]) ** 2;
  assert.ok(diffSq > 1e-2, 'stereo bubble stream distributes bubbles across left and right');
  assert.throws(() => makeMono({ radius: 3, depth: 1.4 }), /bubble liq: depth must be from 0 to 1/);
  assert.throws(() => makeMono({ radius: 3, pop: -0.1 }), /bubble liq: pop must be from 0 to 1/);
});

test('spatial and foley scale gain, air lowpass, small-emitter low-cut and room sends by camera distance and emitter mass', () => {
  const { spatial, foley } = require('../core/sound.js');
  // Pure physical evaluation: small caster (0.08 kg at 5 m) vs heavy trunk (32 kg at 0.8 m).
  const casterFar = spatial.at({ distance: 5, refDistance: 1, mass: 0.08, refMass: 4 }, 0);
  const casterNear = spatial.at({ distance: 0.6, refDistance: 1, mass: 0.08, refMass: 4 }, 0);
  const trunkNear = spatial.at({ distance: 0.8, refDistance: 1, mass: 32, refMass: 4 }, 0);
  assert.ok(20 * Math.log10(trunkNear.gain / casterFar.gain) > 22,
    `heavy close trunk sits > 22 dB above distant small caster (${(20 * Math.log10(trunkNear.gain / casterFar.gain)).toFixed(1)} dB)`);
  assert.ok(20 * Math.log10(casterNear.gain / casterFar.gain) > 10,
    `approaching small caster swells > 10 dB (${(20 * Math.log10(casterNear.gain / casterFar.gain)).toFixed(1)} dB)`);
  assert.ok(casterFar.highpassHz > 250 && trunkNear.highpassHz === 0,
    `small emitter engages low-cut highpass (${casterFar.highpassHz.toFixed(0)} Hz) while heavy emitter keeps full low end`);
  assert.ok(casterFar.lowpassHz < 0.45 * casterNear.lowpassHz && casterFar.wet > casterNear.wet,
    `distant emitter darkens through air (${casterFar.lowpassHz.toFixed(0)} vs ${casterNear.lowpassHz.toFixed(0)} Hz) and raises wet send`);

  // Sampled trajectory over Web Audio graph obeys <= 2 inputs per node.
  const { Context, record } = fakeAudio();
  const ctx = new Context(2, RATE * 4, RATE);
  const R = rng(17);
  const hall = reverb(ctx, R, 'deck', { size: 1.8, z: 0.35 });
  const sends = [];
  const rollSrc = friction(ctx, R, 'casters', 0, { length: 3, speed: 0.7, rough: 0.5, modes: [[520, 0.02, 1], [1400, 0.01, 0.5]] });
  const rollOut = spatial(ctx, rollSrc, {
    duration: 3, dt: 0.25, mass: 0.1, refMass: 4, sends,
    sample: (t) => ({ distance: 0.6 + 4.4 * Math.abs(t - 1.5) / 1.5, pan: -0.6 + 0.4 * t }),
  });
  const foleyOut = foley(ctx, R, [
    { name: 'step', at: 0.3, distance: 3.5, mass: 0.4, pan: -0.2, impact: { pitch: 240, material: 'wood', velocity: 0.6 } },
    { name: 'drop', at: 1.1, distance: 0.5, mass: 28, pan: 0.1, impact: { pitch: 130, material: 'wood', sub: 0.3, velocity: 0.9 } },
    { name: 'drip', at: 1.8, distance: 1.4, mass: 0.05, bubble: { radius: 4, rise: 0.18 } },
  ], { sends, refMass: 4 });
  sumInto(ctx, sends, hall);
  sumInto(ctx, [rollOut, foleyOut.node, hall], ctx.destination);
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);
  assert.ok(foleyOut.duck[1].level > 8 * foleyOut.duck[0].level,
    `heavy close impact ducks score >> light distant step (${foleyOut.duck[1].level.toFixed(3)} vs ${foleyOut.duck[0].level.toFixed(3)})`);
  assert.ok(record.nodes.some((n) => n.kind === 'biquadFilter' && n.type === 'highpass'), 'small-mass highpass scheduled');
  assert.ok(record.nodes.some((n) => n.kind === 'biquadFilter' && n.type === 'lowpass' && n.frequency.events.length > 4), 'distance air-absorption lowpass ramped');
  assert.throws(() => spatial(ctx, rollSrc, { distance: -1 }), /spatial: distance must be 0 or more/);
  assert.throws(() => spatial(ctx, rollSrc, { mass: 0 }), /spatial: mass must be a positive emitter mass/);
});

test('spatial sets Butterworth BiquadFilter Q in dB and subdivides distance point curves to match spatial.at', () => {
  const { spatial } = require('../core/sound.js');
  const butterworthDb = 20 * Math.log10(Math.SQRT1_2);
  const paramAt = (p, t) => {
    let v = p.value, t0 = 0;
    for (const [kind, x, when] of p.events) {
      if (when > t) {
        if (kind === 'linearRampToValueAtTime') return v + ((x - v) * (t - t0)) / (when - t0);
        if (kind === 'exponentialRampToValueAtTime') return v * (x / v) ** ((t - t0) / (when - t0));
        return v;
      }
      [v, t0] = [x, when];
    }
    return v;
  };

  // 1. Both highpass (mass < refMass) and lowpass (distance > 0) set Web Audio Q in dB (-3.0103 dB), flat to corner.
  {
    const { Context, record } = fakeAudio();
    const ctx = new Context(1, RATE * 2, RATE);
    const osc = ctx.createOscillator();
    osc.frequency.value = 2400;
    osc.start(0);
    osc.stop(1.5);
    const out = spatial(ctx, osc, { distance: 10, refDistance: 1, airHz: 18000, mass: 0.1, refMass: 4 });
    const hp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'highpass');
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    assert.ok(hp && Math.abs(hp.Q.value - butterworthDb) <= 1e-6, `hp.Q.value ${hp?.Q.value} !== ${butterworthDb}`);
    assert.ok(lp && Math.abs(lp.Q.value - butterworthDb) <= 1e-6, `lp.Q.value ${lp?.Q.value} !== ${butterworthDb}`);
    // At distance 10, lowpassHz = 18000 / (1 + 6.5) = 2400 Hz; Butterworth passes -3.01 dB of 2400 Hz (after dry gain).
    const snap = spatial.at({ distance: 10, refDistance: 1, airHz: 18000, mass: 0.1, refMass: 4 }, 0, RATE);
    const y = hear(record, out, 1.2);
    const hpFactor = 1 / Math.sqrt(1 + (snap.highpassHz / 2400) ** 4);
    const gotDb = 20 * Math.log10(tone(y, 2400, 0.2, 1.0) / (snap.gain * hpFactor));
    assert.ok(Math.abs(gotDb - butterworthDb) < 0.25, `2400 Hz corner attenuation ${gotDb.toFixed(2)} dB, expected ~${butterworthDb.toFixed(2)} dB`);
  }

  // 2. Sparse [[t, dist], ...] point curves match spatial.at(spec, t) across midpoints for gain, lowpassHz and wet.
  {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 11, RATE);
    const src = ctx.createOscillator();
    const sends = [];
    const spec = { distance: [[0, 0], [10, 20]], refDistance: 1, rolloff: 1, sends };
    const dryOut = spatial(ctx, src, spec);
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    assert.equal(dryOut.kind, 'gain');
    assert.equal(sends.length, 1);

    const mid5 = spatial.at(spec, 5, RATE);
    assert.ok(Math.abs(paramAt(dryOut.gain, 5) - mid5.gain) < 1e-9, `gain at t=5: ${paramAt(dryOut.gain, 5)} vs ${mid5.gain}`);
    assert.ok(Math.abs(paramAt(lp.frequency, 5) - mid5.lowpassHz) < 1e-6, `lowpassHz at t=5: ${paramAt(lp.frequency, 5)} vs ${mid5.lowpassHz}`);
    assert.ok(Math.abs(paramAt(sends[0].gain, 5) - mid5.wet) < 1e-9, `wet at t=5: ${paramAt(sends[0].gain, 5)} vs ${mid5.wet}`);

    for (const probeT of [0.525, 2.525, 5.025, 8.775]) {
      const want = spatial.at(spec, probeT, RATE);
      assert.ok(Math.abs(20 * Math.log10(paramAt(dryOut.gain, probeT) / want.gain)) < 0.05, `off-grid gain at t=${probeT} within 0.05 dB`);
      assert.ok(Math.abs(paramAt(lp.frequency, probeT) - want.lowpassHz) / want.lowpassHz < 0.005, `off-grid lowpassHz at t=${probeT} within 0.5%`);
      assert.ok(Math.abs(paramAt(sends[0].gain, probeT) - want.wet) < 0.005, `off-grid wet at t=${probeT} within 0.005`);
    }
  }

  // 3. Flat segments and pre/post-span regions avoid redundant subdivisions while preserving exact keyframe times and level/pan/wet curves.
  {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 12, RATE);
    const src = ctx.createOscillator();
    const sends = [];
    const spec = {
      at: 1,
      distance: [[2, 4], [5, 4], [9, 16]],
      level: [[0, 0.5], [3.33, 1], [10, 0.2]],
      pan: [[0, -0.8], [6.17, 0.4], [10, 0]],
      wet: [[0, 0.1], [7.41, 0.65]],
      dt: 0.1,
      sends,
    };
    spatial(ctx, src, spec);
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    const panner = record.nodes.find((n) => n.kind === 'stereoPanner');
    const dryGain = record.nodes.find((n) => n.kind === 'gain' && n !== sends[0]);
    const scheduledTimes = lp.frequency.events.map(([, , when]) => Number((when - 1).toFixed(6)));
    // Pre-span [0, 2] and flat [2, 5] carry only exact keyframe knots (0, 2, 3.33, 5), never 0.1 s subdivisions.
    const beforeFive = scheduledTimes.filter((t) => t <= 5);
    assert.deepEqual(beforeFive, [0, 2, 3.33, 5]);
    // Exact interior knots on [5, 10] are preserved alongside dt subdivisions on [5, 9], and nothing subdivides (9, 10].
    for (const exactKnot of [6.17, 7.41, 9, 10]) assert.ok(scheduledTimes.includes(exactKnot), `keeps exact knot ${exactKnot}`);
    assert.deepEqual(scheduledTimes.filter((t) => t > 9), [10]);
    for (const t of [1.5, 3.33, 6.17, 7.41, 9.5]) {
      const want = spatial.at(spec, t, RATE);
      assert.ok(Math.abs(paramAt(dryGain.gain, 1 + t) - want.gain) < 1e-3, `combined gain at t=${t}`);
      assert.ok(Math.abs(paramAt(panner.pan, 1 + t) - want.pan) < 1e-9, `combined pan at t=${t}`);
      assert.ok(Math.abs(paramAt(sends[0].gain, 1 + t) - want.wet) < 1e-9, `combined wet at t=${t}`);
    }
    // Function pan + point-curve distance works cleanly, and non-positive dt is refused.
    assert.doesNotThrow(() => spatial(ctx, src, { distance: [[0, 0], [2, 8]], pan: (t) => t - 1, duration: 2 }));
    assert.throws(() => spatial(ctx, src, { distance: [[0, 0], [2, 8]], dt: 0 }), /spatial: dt must be seconds above 0/);
  }
});

test('the film scaffold couples foley wet sends to sub-cue distance and keeps SEND for non-distance foley', async (t) => {
  const { spatial } = require('../core/sound.js');
  const piece = scaffold(t, {
    SOUNDS: '['
      + "{ at: 1, cause: 'first', foley: ["
      + "  { dt: 0, distance: 4, impact: { pitch: 180 } },"
      + "  { dt: 0.2, impact: { pitch: 220 } },"
      + "  { dt: 0.4, distance: 4, wet: 0.12, impact: { pitch: 260 } },"
      + "  { dt: 0.6, distance: [[0, 0], [1, 9]], friction: { length: 1, speed: 0.5 } }"
      + "] },"
      + "{ at: 2.5, cause: 'first', wet: 0.15, foley: ["
      + "  { dt: 0, distance: 4, impact: { pitch: 200 } },"
      + "  { dt: 0.1, distance: 4, wet: 0.05, impact: { pitch: 240 } }"
      + "] }"
      + ']',
  });
  const solved = solve(piece);
  assert.equal(solved.stages.error, null);
  const { Context, record } = fakeAudio();
  await renderSound(piece, solved, { OfflineAudioContext: Context });
  for (const [node, k] of arrivals(record)) assert.ok(k <= 2, `a ${node.kind} takes ${k} inputs`);

  // Walk the foley graph: each sub-cue's dry head reaches destination dry, while its wet send branches solely through the room convolver.
  const convolver = record.nodes.find((n) => n.kind === 'convolver');
  const reaches = (start, target, block = null) => {
    const seen = new Set();
    const stack = [...(start.to || [])];
    while (stack.length) {
      const cur = stack.pop();
      if (cur === block) continue;
      if (cur === target) return true;
      if (cur && cur.to && !seen.has(cur)) { seen.add(cur); stack.push(...cur.to); }
    }
    return false;
  };
  const reachesDry = (n) => reaches(n, record.contexts[0].destination, convolver);
  const sendGains = record.nodes.filter((n) => n.kind === 'gain' && reaches(n, convolver) && !reachesDry(n)
    && record.nodes.some((src) => src.to.includes(n) && reachesDry(src)));
  assert.equal(sendGains.length, 6);
  const wantFar4 = spatial.at({ distance: 4 }, 0, RATE).wet;
  const wantFar9 = spatial.at({ distance: 9 }, 0, RATE).wet;
  assert.ok(Math.abs(sendGains[0].gain.value - wantFar4) < 1e-9, `distance: 4 foley gets distance-coupled wet ${wantFar4}, got ${sendGains[0].gain.value}`);
  assert.equal(sendGains[1].gain.value, 0.25, 'non-spatial foley sub-cue keeps SEND (0.25)');
  assert.equal(sendGains[2].gain.value, 0.12, 'explicit sub.wet overrides distance-coupled wet');
  assert.ok(Math.abs(sendGains[3].gain.value - 0.08) < 1e-9, 'distance-curve foley wet starts at near 0.08');
  assert.ok(Math.abs(sendGains[3].gain.events.at(-1)[1] - wantFar9) < 1e-9, `distance-curve foley wet ramps to ${wantFar9}`);
  assert.equal(sendGains[4].gain.value, 0.15, 'row c.wet overrides distance-coupled wet when sub.wet is omitted');
  assert.equal(sendGains[5].gain.value, 0.05, 'sub.wet overrides row c.wet');
});

test('the film scaffold refuses invalid foley spatial distance, mass, pan, wet and cue shapes during solve', async (t) => {
  const cases = [
    ['empty distance list', "[{ at: 1, cause: 'first', foley: [{ distance: [], impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a distance that is not 0 or more/],
    ['negative scalar distance', "[{ at: 1, cause: 'first', foley: [{ distance: -0.5, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a distance that is not 0 or more.*got -0\.5/],
    ['NaN scalar distance', "[{ at: 1, cause: 'first', foley: [{ distance: NaN, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a distance that is not 0 or more.*got NaN/],
    ['negative point distance', "[{ at: 1, cause: 'first', foley: [{ distance: [[0, 1], [1, -2]], impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a distance that is not 0 or more/],
    ['out-of-order distance times', "[{ at: 1, cause: 'first', foley: [{ distance: [[1, 1], [0.5, 2]], impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a distance that is not 0 or more/],
    ['sparse hole in distance list', "[{ at: 1, cause: 'first', foley: [{ distance: [, [0, 1]], impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a distance that is not 0 or more/],
    ['zero mass', "[{ at: 1, cause: 'first', foley: [{ mass: 0, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a mass that is not a positive finite number, got 0/],
    ['negative mass', "[{ at: 1, cause: 'first', foley: [{ mass: -2, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a mass that is not a positive finite number, got -2/],
    ['non-finite mass', "[{ at: 1, cause: 'first', foley: [{ mass: Infinity, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a mass that is not a positive finite number, got Infinity/],
    ['invalid sub pan', "[{ at: 1, cause: 'first', foley: [{ pan: 1.5, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a pan that is not in -1\.\.1/],
    ['invalid sub wet', "[{ at: 1, cause: 'first', foley: [{ wet: 1.2, impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a wet that is not from 0 to 1, got 1\.2/],
    ['blank sub name', "[{ at: 1, cause: 'first', foley: [{ name: '  ', impact: { pitch: 180 } }] }]", /^sound 0's foley cue 0 has a name that is not a non-blank string/],
    ['non-object sub engine spec', "[{ at: 1, cause: 'first', foley: [{ impact: 180 }] }]", /^sound 0's foley cue 0 has an impact that is not an object, got 180/],
    ['sparse hole in foley list', "[{ at: 1, cause: 'first', foley: [,] }]", /^sound 0's foley cue 0 is not an object, got undefined/],
    ['invalid row wet', "[{ at: 1, cause: 'first', wet: -0.1, impact: { pitch: 180 } }]", /^sound 0 has a wet that is not from 0 to 1, got -0\.1/],
  ];
  for (const [label, bad, pattern] of cases) {
    await t.test(label, () => {
      const err = solve(scaffold(t, { SOUNDS: bad })).stages.error;
      assert.ok(err, `expected solve() refusal for ${bad}`);
      assert.match(err.message, pattern);
    });
  }
});

test('spatial preserves off-grid and step distance knots, deduplicates 1e-9 float drift, bounds foley stack use and refuses extra null sub-engines', async (t) => {
  const { spatial, foley } = require('../core/sound.js');
  const paramAt = (p, time) => {
    let v = p.value, t0 = 0;
    for (const [kind, x, when] of p.events) {
      if (when > time) {
        if (kind === 'linearRampToValueAtTime') return v + ((x - v) * (time - t0)) / (when - t0);
        if (kind === 'exponentialRampToValueAtTime') return v * (x / v) ** ((time - t0) / (when - t0));
        return v;
      }
      [v, t0] = [x, when];
    }
    return v;
  };

  // 1. Functional pan or non-distance sample(t) preserves exact off-grid and post-duration distance knots.
  await t.test('off-grid and post-duration distance knots under functional pan or sample', () => {
    const specA = { distance: [[0, 0], [0.12, 20], [1, 20]], pan: (s) => s - 0.5, duration: 1, dt: 0.05 };
    assert.equal(spatial.at(specA, 0.12, RATE).distance, 20);
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 3, RATE);
    spatial(ctx, ctx.createOscillator(), specA);
    const dryA = record.nodes.find((n) => n.kind === 'gain');
    assert.ok(Math.abs(paramAt(dryA.gain, 0.12) - spatial.at(specA, 0.12, RATE).gain) < 1e-9);

    const specB = { distance: [[0, 0], [2, 10]], pan: () => 0, duration: 1, dt: 0.05 };
    assert.equal(spatial.at(specB, 2, RATE).distance, 10);

    const specC = { distance: [[0, 0], [0.12, 20], [2, 10]], sample: (s) => ({ pan: s - 0.5 }), duration: 1, dt: 0.05 };
    assert.equal(spatial.at(specC, 0.12, RATE).distance, 20);
    assert.equal(spatial.at(specC, 2, RATE).distance, 10);
  });

  // 2. IEEE-754 float drift (6 * 0.05 = 0.30000000000000004 vs knot 0.3) never emits duplicate or <= 1e-9 s ramps, even at large at + cap 120000.
  await t.test('1e-9 float-drift deduplication and 120000-step cap', () => {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 15, RATE);
    spatial(ctx, ctx.createOscillator(), { at: 10, distance: [[0, 0], [1, 20]], pan: [[0, -1], [0.3, 1]], dt: 0.05 });
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    const whens = lp.frequency.events.map((e) => e[2]);
    for (let i = 1; i < whens.length; i++) {
      assert.ok(whens[i] - whens[i - 1] > 1e-9, `strictly increasing > 1e-9 s gap at [${i - 1}, ${i}]: ${whens[i - 1]} -> ${whens[i]}`);
    }
    assert.ok(whens.includes(10.3), 'preserves exact 10 + 0.3 knot');

    // Extreme 120000-step cap with tiny dt = 1e-4 s keeps exact final knot without duplicating it.
    const faCap = fakeAudio();
    const ctxCap = new faCap.Context(1, RATE, RATE);
    const outCap = spatial(ctxCap, ctxCap.createOscillator(), { distance: [[0, 0], [30, 15]], dt: 1e-4 });
    assert.ok(outCap.gain.events.length <= 120002 && outCap.gain.events.at(-1)[2] === 30);
    assert.ok(Math.abs(outCap.gain.events.at(-1)[1] - spatial.at({ distance: [[0, 0], [30, 15]] }, 30, RATE).gain) < 1e-12);
  });

  // 3. Step-discontinuity curves [[0, 0], [2, 0], [2, 20], [4, 20]] hold pre-step gain/lowpass/wet until t=2 and step cleanly to match spatial.at.
  await t.test('step-discontinuity point curves match spatial.at before and after the cut', () => {
    const { Context, record } = fakeAudio();
    const ctx = new Context(2, RATE * 5, RATE);
    const sends = [];
    const spec = { distance: [[0, 0], [2, 0], [2, 20], [4, 20]], pan: [[0, -0.8], [2, -0.8], [2, 0.8], [4, 0.8]], sends };
    spatial(ctx, ctx.createOscillator(), spec);
    const lp = record.nodes.find((n) => n.kind === 'biquadFilter' && n.type === 'lowpass');
    const panner = record.nodes.find((n) => n.kind === 'stereoPanner');
    const dryGain = record.nodes.find((n) => n.kind === 'gain' && n !== sends[0]);
    for (const probeT of [0, 1, 1.999, 2, 2.5, 4]) {
      const want = spatial.at(spec, probeT, RATE);
      assert.ok(Math.abs(paramAt(dryGain.gain, probeT) - want.gain) < 1e-9, `step gain at t=${probeT}: ${paramAt(dryGain.gain, probeT)} vs ${want.gain}`);
      assert.ok(Math.abs(paramAt(lp.frequency, probeT) - want.lowpassHz) < 1e-6, `step lowpassHz at t=${probeT}`);
      assert.ok(Math.abs(paramAt(panner.pan, probeT) - want.pan) < 1e-9, `step pan at t=${probeT}`);
      assert.ok(Math.abs(paramAt(sends[0].gain, probeT) - want.wet) < 1e-9, `step wet at t=${probeT}`);
    }
  });

  // 4. foley() handles > 125000 subdivided distance steps without overflowing the call stack.
  await t.test('foley avoids call-stack overflow on long multi-segment distance curves', () => {
    const { Context } = fakeAudio();
    const ctx = new Context(2, RATE, RATE);
    const res = foley(ctx, rng(1), [{ name: 'long', at: 0, distance: [[0, 0], [4000, 20], [8000, 0]], impact: { pitch: 180 } }]);
    assert.equal(res.duck.length, 1);
    assert.ok(Math.abs(res.duck[0].level - 1) < 1e-9);
  });

  // 5. Film scaffold respects explicit c.wet: 0 / sub.wet: 0 with sub.distance, and refuses extra null sub-engine keys in solve().
  await t.test('film scaffold explicit zero wet override and extra null sub-engine refusal in solve', async () => {
    const piece = scaffold(t, {
      SOUNDS: "[{ at: 1, cause: 'first', wet: 0, foley: [{ dt: 0, distance: 10, impact: { pitch: 180 } }, { dt: 0.2, distance: 10, wet: 0, impact: { pitch: 220 } }] }]",
    });
    const solved = solve(piece);
    assert.equal(solved.stages.error, null);
    const { Context, record } = fakeAudio();
    await renderSound(piece, solved, { OfflineAudioContext: Context });
    const convolver = record.nodes.find((n) => n.kind === 'convolver');
    const reaches = (start, target, block = null) => {
      const seen = new Set(), stack = [...(start.to || [])];
      while (stack.length) {
        const cur = stack.pop();
        if (cur === block) continue;
        if (cur === target) return true;
        if (cur && cur.to && !seen.has(cur)) { seen.add(cur); stack.push(...cur.to); }
      }
      return false;
    };
    const reachesDry = (n) => reaches(n, record.contexts[0].destination, convolver);
    const sendGains = record.nodes.filter((n) => n.kind === 'gain' && reaches(n, convolver) && !reachesDry(n)
      && record.nodes.some((src) => src.to.includes(n) && reachesDry(src)));
    assert.equal(sendGains.length, 2);
    assert.equal(sendGains[0].gain.value, 0, 'explicit c.wet: 0 overrides sub.distance room send');
    assert.equal(sendGains[1].gain.value, 0, 'explicit sub.wet: 0 overrides sub.distance room send');

    const errExtraNull = solve(scaffold(t, { SOUNDS: "[{ at: 1, cause: 'first', foley: [{ impact: { pitch: 180 }, drum: null }] }]" })).stages.error;
    assert.ok(errExtraNull, 'extra drum: null on foley sub-cue must fail in solve(), not late in sound()');
    assert.match(errExtraNull.message, /^sound 0's foley cue 0 must hold impact or friction \(or drum, texture or bubble\)$/);

    const errSingleNull = solve(scaffold(t, { SOUNDS: "[{ at: 1, cause: 'first', foley: [{ impact: null }] }]" })).stages.error;
    assert.ok(errSingleNull);
    assert.match(errSingleNull.message, /^sound 0's foley cue 0 has an impact that is not an object, got null$/);
  });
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
