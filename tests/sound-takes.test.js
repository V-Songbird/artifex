'use strict';

// New takes of a recording. The recordings are built here from known sounds at
// known times, so what the tool finds is judged against how they were made.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { rng } = require('../core/rand.js');
const native = require('../tools/lib/native-read.js');
const { wav } = require('../tools/lib/native-write.js');
const { SR, events, learn, imitate, makeTakes, readRecording, cells, main } = require('../tools/sound.js');

const TOOL = path.join(__dirname, '..', 'tools', 'sound.js');
const R = rng(5);
const noise = (name, i) => 2 * R(name, 'n', i) - 1;

/** `seconds` of quiet room noise with `strikes` [at, level, pitch, fall] in it. */
function recording(seconds, strikes, hiss = 0.001) {
  const x = Float64Array.from({ length: Math.round(seconds * SR) }, (_, i) => hiss * noise('room', i));
  strikes.forEach(([at, level, hz, fall], j) => {
    for (let i = 0, k = Math.round(at * SR); k < x.length; i++, k++) {
      const t = i / SR;
      x[k] += level * Math.exp(-t / fall) * (0.5 * noise(`strike ${j}`, i) + 0.5 * Math.sin(2 * Math.PI * hz * t));
    }
  });
  return x;
}

const STRIKES = [[0.2, 0.6, 180, 0.05], [0.71, 0.3, 420, 0.03], [1.3, 0.8, 90, 0.09], [1.93, 0.15, 900, 0.04]];
const steps = recording(2.6, STRIKES);

/** The mean difference in dB between two sounds over the cells either one fills, for as long as both last. */
function apart(a, b) {
  const x = cells(a, 2048, 1024), y = cells(b, 2048, 1024), top = [...x, ...y].reduce((m, row) => Math.max(m, ...row), -Infinity);
  let sum = 0, n = 0;
  for (let t = 0; t < Math.min(x.length, y.length); t++) x[t].forEach((v, k) => {
    if (Math.max(v, y[t][k]) > top - 45) { sum += Math.abs(Math.max(v, top - 60) - Math.max(y[t][k], top - 60)); n++; }
  });
  return sum / n;
}

/** Likeness of two waveforms from 0 to 1, the best over shifts of up to 10 ms. */
function likeness(a, b) {
  const end = Math.min(a.length, b.length) - 480;
  let top = 0, aa = 0;
  for (let i = 480; i < end; i += 5) aa += a[i] ** 2;
  for (let d = -480; d <= 480; d++) {
    let ab = 0, bb = 0;
    for (let i = 480; i < end; i += 5) { ab += a[i] * b[i + d]; bb += b[i + d] ** 2; }
    top = Math.max(top, Math.abs(ab) / Math.sqrt(aa * bb));
  }
  return top;
}

/** The frequency of a tone, from its first upward crossing of zero to its last in the middle of `x`. */
function hertz(x) {
  const ups = [];
  for (let i = Math.round(x.length * 0.3); i < Math.round(x.length * 0.7); i++) if (x[i] < 0 && x[i + 1] >= 0) ups.push(i);
  return ((ups.length - 1) * SR) / (ups.at(-1) - ups[0]);
}

/** Where two signals first differ, or -1; one that goes on longer differs where the other ends. */
const first = (a, b) => { const i = a.findIndex((v, k) => v !== b[k]); return i < 0 && b.length > a.length ? a.length : i; };
/** Every part after the opening starts one sound of the take, in order, and no other sound starts in it. */
function startsAsSaid({ sig, parts }, within, what = '') {
  const heard = events(sig[0]).map((e) => e.at / SR), said = parts.slice(1).map((p) => p.at);
  assert.ok(heard.length === said.length && said.every((at, i) => Math.abs(at - heard[i]) < within), `${what}parts said to start at ${said.join(', ')} s; sounds start at ${heard.join(', ')}`);
}
const inFolder = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artifex-takes-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const run = (dir, ...args) => spawnSync(process.execPath, [TOOL, ...args], { cwd: dir, encoding: 'utf8', timeout: 60000 });

test('every struck sound is found where it starts, and none in steady noise', () => {
  const found = events(steps).map((e) => e.at / SR);
  assert.equal(found.length, STRIKES.length, `found ${found.join(', ')}`);
  STRIKES.forEach(([at], i) => assert.ok(at - found[i] >= 0 && at - found[i] < 0.012, `the start at ${at} s was found at ${found[i]}`));
  const steady = Float64Array.from({ length: SR * 2 }, (_, i) => 0.3 * noise('steady', i));
  assert.deepEqual(events(steady).filter((e) => e.at > 0.05 * SR), []);
});

test('a sound that climbs out of quiet is found at its foot', () => {
  const x = recording(2, [], 0.004);
  // 28 dB in 200 ms: no moment of it is sudden.
  for (let i = 0; i < SR; i++) x[SR * 0.6 + i] += 0.004 * 10 ** ((28 * Math.min(1, i / SR / 0.2)) / 20) * noise('climb', i);
  const found = events(x).filter((e) => e.at > 0.05 * SR);
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'swell');
  assert.ok(Math.abs(found[0].at / SR - 0.6) < 0.06, `found at ${found[0].at / SR}`);
});

test('takes differ from each other, repeat with their seed, and stay when more are asked for', () => {
  for (const way of ['changed', 'imitated']) {
    const one = makeTakes([steps], { takes: 1, way }).takes[0], three = makeTakes([steps], { takes: 3, way }).takes, other = makeTakes([steps], { takes: 1, way, seed: 2 }).takes[0];
    assert.equal(first(one.sig[0], three[0].sig[0]), -1, `${way}: take 1 of 3 is take 1 of 1`);
    for (const [a, b, what] of [[three[0], three[1], 'takes 1 and 2'], [three[1], three[2], 'takes 2 and 3'], [one, other, 'seeds 1 and 2']]) {
      const far = apart(a.sig[0], b.sig[0]);
      assert.ok(far > 2, `${way}: ${what} are ${far} dB apart`);
      assert.notDeepEqual(a.parts, b.parts, `${way}: ${what}`);
    }
  }
});

test('each part keeps its place in the take and says what changed', () => {
  const { events: starts, takes: [take] } = makeTakes([steps], { takes: 1, way: 'changed' });
  assert.equal(starts.length, 4);
  assert.deepEqual(take.parts.map((p) => p.kind), ['opening', 'hit', 'hit', 'hit', 'hit']);
  assert.deepEqual(take.parts.map((p) => p.part).sort(), [1, 2, 3, 4, 5], 'each part is used once');
  // What the reply says is where the sounds are: the take is searched again.
  startsAsSaid(take, 0.02);
  for (const p of take.parts) assert.ok(Math.abs(p.semitones) <= 2 && Math.abs(p.low) <= 3 && Math.abs(p.high) <= 3 && p.level >= -3 && p.level <= 1, JSON.stringify(p));
});

test('steps that sound alike trade places, and a step never trades with its scuff', () => {
  const walk = recording(3.2, Array.from({ length: 10 }, (_, i) => [0.1 + 0.3 * i, i % 2 ? 0.3 : 0.6, 200, 0.03]));
  const { events: starts, takes } = makeTakes([walk], { takes: 4, way: 'changed' });
  assert.equal(starts.length, 10);
  let traded = 0;
  for (const { take, parts } of takes) parts.slice(1).forEach(({ part }, slot) => {
    assert.equal(part % 2, slot % 2, `take ${take} plays part ${part} in place ${slot + 2}`);
    traded += part !== slot + 2;
  });
  assert.ok(traded > 10, `${traded} of 40 places hold another step`);
});

test('an imitated take follows the recording and copies none of its waveform', () => {
  const made = imitate(learn(steps), rng(3)), near = apart(steps, made), far = apart(steps, recording(2.6, [[0.45, 0.6, 180, 0.05], [1.0, 0.8, 90, 0.4]]));
  assert.equal(made.length, steps.length);
  assert.ok(near < 7 && far > near + 3, `${near} dB from its recording; another sound is ${far} dB from it`);
  // Low strikes ring alike whatever noise fills them, so the waveforms are compared by their differences from sample to sample.
  const steep = (x) => x.map((v, i) => (i ? v - x[i - 1] : 0)), own = steep(steps), other = steep(made), alike = likeness(own, other);
  assert.ok(alike < 0.2, `likeness ${alike}`);
  // Nor is a piece of it copied: chance alone makes no 100 ms more alike than 0.37, and 50 ms copied make 0.6 or more.
  for (let i = 0; i + 4800 <= own.length; i += 2400) {
    const here = likeness(own.subarray(i, i + 4800), other.subarray(i, i + 4800));
    assert.ok(here < 0.5, `likeness ${here} in the 100 ms from ${i / SR} s`);
  }
  // One burst of noise: a take's attack is held against the recording's, played at the take's own speed.
  const burst = Float64Array.from({ length: 0.4 * SR }, (_, i) => 0.6 * Math.exp(-i / SR / 0.08) * noise('burst', i));
  const [changed, imitated] = makeTakes([burst], { takes: 1 }).takes.map(({ sig: [x], parts: [part] }) => {
    const rate = 2 ** (part.semitones / 12), at = (p) => burst[Math.floor(p)] + (burst[Math.floor(p) + 1] - burst[Math.floor(p)]) * (p % 1);
    return likeness(Float64Array.from({ length: 2880 }, (_, i) => at(i * rate)), x.slice(0, 2880));
  });
  assert.ok(changed > 0.7, `the changed take is known as a copy: likeness ${changed}`);
  assert.ok(imitated < 0.4, `the imitated take is not a copy: likeness ${imitated}`);
});

/** The share of a sound's energy within its strongest narrow peak from moment to moment: near 1 for a clean tone. */
function purity(x) {
  let clear = 0, all = 0;
  for (const row of cells(x, 1024, 480)) { const e = row.map((v) => 10 ** (v / 10)), k = e.indexOf(Math.max(...e)); clear += e[k] + (e[k - 1] || 0) + (e[k + 1] || 0); all += e.reduce((s, v) => s + v, 0); }
  return clear / all;
}

/** Two seconds with a whoop every 200 ms, each climbing two octaves from 200 Hz in 120 ms. */
function whoops() {
  const x = recording(2, []);
  for (let j = 0; j < 9; j++) whoop(x, 0.1 + 0.2 * j);
  return x;
}
function whoop(x, start) {
  for (let i = 0, turn = 0; i < 0.12 * SR; i++) { const u = i / (0.12 * SR); turn += (2 * Math.PI * 200 * 4 ** u) / SR; x[Math.round(start * SR) + i] += 0.3 * Math.sin(Math.PI * u) * Math.sin(turn); }
}

test('quick whoops are imitated as tones, and noise is not turned into tones', () => {
  const x = whoops();
  const shape = learn(x), made = imitate(shape, rng(3));
  assert.equal(shape.tracks.filter((p) => p.length >= 20).length, 9, 'each whoop is one tone of 100 ms or more');
  assert.ok(purity(made) > purity(x) - 0.02, `the imitation is ${purity(made)} pure; its recording is ${purity(x)}`);
  const steady = Float64Array.from({ length: SR * 2 }, (_, i) => 0.3 * noise('steady', i));
  assert.equal(learn(steady).tracks.length, 0);
  // Noise gathered around 300 Hz, as in a rumble, looks most like a tone.
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const rumble = new Float64Array(SR * 2), turn = (2 * Math.PI * 300) / SR, r = Math.exp(-turn / 2);
    for (let i = 2; i < rumble.length; i++) rumble[i] = 0.01 * noise(key, i) + 2 * r * Math.cos(turn) * rumble[i - 1] - r * r * rumble[i - 2];
    assert.equal(learn(rumble).tracks.length, 0, `noise ${key} holds no tone`);
  }
});

test('a held tone that ends in a glide is one tone, and a whoop ends where the noise beside it starts', () => {
  for (const [low, high] of [[600, 1800], [400, 1600]]) {
    const x = recording(1, []);
    for (let i = 0, turn = 0; i < 0.62 * SR; i++) { const t = i / SR; turn += (2 * Math.PI * (t < 0.5 ? low : low * (high / low) ** ((t - 0.5) / 0.12))) / SR; x[Math.round(0.1 * SR) + i] += 0.3 * Math.min(1, i / 500, (0.62 * SR - i) / 500) * Math.sin(turn); }
    const [line, ...others] = learn(x).tracks.filter((p) => p.some((q) => q[2] > 0.05));
    assert.equal(others.length, 0, `the tone at ${low} Hz is sung by ${others.length + 1} voices`);
    assert.ok(line[0][0] < 0.12 * SR && line.at(-1)[0] > 0.7 * SR, `the tone lasts from 0.1 to 0.72 s; its line from ${line[0][0] / SR} to ${line.at(-1)[0] / SR}`);
    assert.ok(line.at(-1)[1] > 0.8 * high, `it ends at ${line.at(-1)[1]} Hz, not ${high}`);
  }
  // Of 120 such noises, these are where a line ran on furthest.
  for (const key of ['bed 10', 'bed 42', 'bed 90', 'bed 98']) {
    const x = Float64Array.from({ length: Math.round(1.12 * SR) }, (_, i) => (i / SR > 0.5 && i / SR < 0.62 ? 0.005 : 0.1) * noise(key, i));
    whoop(x, 0.5);
    const lines = learn(x).tracks, from = Math.min(...lines.map((p) => p[0][0])) / SR, to = Math.max(...lines.map((p) => p.at(-1)[0])) / SR;
    assert.ok(lines.some((p) => p[0][0] < 0.56 * SR && p.at(-1)[0] > 0.56 * SR), `beside noise ${key} no tone holds the middle of the whoop`);
    assert.ok(from > 0.474 && to < 0.646, `beside noise ${key} the whoop from 0.5 to 0.62 s became a tone from ${from} to ${to}`);
  }
});

test('a finished imitated take holds every whoop, climbing as it did and without a hole', () => {
  const x = whoops(), starts = events(x).map((e) => e.at / SR);
  for (const { take, sig: [y], parts } of makeTakes([x], { takes: 2, way: 'imitated' }).takes) {
    const hits = parts.filter((p) => p.kind === 'hit');
    assert.equal(hits.length, 9);
    for (const p of hits) {
      const j = p.part - 2, levels = [0.3, 0.45, 0.6, 0.75].map((u) => {
        const at = Math.round((p.at + (0.1 + 0.2 * j - starts[j] + 0.12 * u) * p.length) * SR), near = y.slice(at - 288, at + 288), ups = [];
        near.forEach((v, i) => { if (v < 0 && near[i + 1] >= 0) ups.push(i); });
        const off = Math.log2((((ups.length - 1) * SR) / (ups.at(-1) - ups[0])) / (200 * 4 ** u * 2 ** (p.semitones / 12)));
        assert.ok(Math.abs(off) < 0.35, `take ${take}, part ${p.part}: ${off} octaves off, ${Math.round(100 * u)}% into the whoop`);
        return Math.hypot(...near);
      });
      assert.ok(Math.min(...levels) > 0.25 * Math.max(...levels), `take ${take}, part ${p.part}: its level goes ${levels.map((v) => v.toFixed(2)).join(', ')}`);
    }
  }
});

test('an imitation adds no noise that its recording does not have', () => {
  // Noise in one narrow place, coming and going: what is made around it, above it or in its pauses is too much.
  const x = recording(1.5, [], 0.0005), turn = (2 * Math.PI * 500) / SR, r = Math.exp(-turn / 10);
  let bed = x.map((_, i) => noise('bed', i));
  for (let k = 0; k < 3; k++) { let a = 0, b = 0; bed = bed.map((v) => { [a, b] = [v + 2 * r * Math.cos(turn) * a - r * r * b, a]; return a; }); }
  const most = bed.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  bed.forEach((v, i) => { x[i] += ((0.5 * v) / most) * Math.max(0, Math.sin((4 * Math.PI * i) / SR)); });
  const power = (y) => y.reduce((s, v) => s + v * v, 0), shape = learn(x), from = cells(x, 2048, 1024), top = Math.max(...from.map((row) => Math.max(...row)));
  for (const seed of [3, 4]) {
    const made = imitate(shape, rng(seed)), even = Math.sqrt(power(x) / power(made)), to = cells(made.map((v) => v * even), 2048, 1024);
    // Only what is over counts: a loss in one place must not hide noise in another.
    let sum = 0, n = 0;
    from.forEach((row, t) => row.forEach((v, k) => { if (Math.max(v, to[t][k]) > top - 45) { sum += Math.max(0, Math.max(to[t][k], top - 60) - Math.max(v, top - 60)); n++; } }));
    assert.ok(sum / n < 3.4, `seed ${seed}: ${sum / n} dB over its recording`);
  }
});

test('a tone that stops does not click', () => {
  const shape = learn(new Float64Array(SR / 2)), made = imitate({ ...shape, loud: shape.loud.map(() => 1), tracks: [Array.from({ length: 40 }, (_, i) => [4800 + 240 * i, 400, 0.3])] }, rng(1));
  // Two differences in a row leave the tone itself 51 dB down and a click nearly whole.
  let bend = 0;
  for (let i = 2; i < made.length; i++) bend = Math.max(bend, Math.abs(made[i] - 2 * made[i - 1] + made[i - 2]));
  assert.ok(bend < 1.05 * 0.3 * ((2 * Math.PI * 400 * 1.004) / SR) ** 2, `it bends by ${bend}`);
});

test('a sound made longer lasts to its end', () => {
  const tone = Float64Array.from({ length: SR / 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR));
  const [y] = makeTakes([tone], { takes: 1, way: 'changed', length: 2 }).takes[0].sig, level = (a, b) => Math.hypot(...y.slice(a, b)) / Math.sqrt(b - a);
  // The last 30 ms are the fade.
  const end = y.length - 0.031 * SR, last = level(Math.round(end - 480), Math.round(end)), middle = level(y.length >> 1, (y.length >> 1) + 4800);
  assert.ok(last > 0.8 * middle, `its last 10 ms are at ${last}, its middle at ${middle}`);
});

test('pitch moves without length, and length without pitch', () => {
  const tone = Float64Array.from({ length: SR }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR));
  const make = (more) => makeTakes([tone], { takes: 1, way: 'changed', ...more }).takes[0].sig[0];
  const plain = make({}), high = make({ pitch: 12 }), long = make({ length: 2 });
  assert.ok(Math.abs(hertz(high) / hertz(plain) - 2) < 0.03, `an octave up is ${hertz(high) / hertz(plain)} times the pitch`);
  assert.ok(Math.abs(high.length / plain.length - 1) < 0.02, `and ${high.length / plain.length} times the length`);
  assert.ok(Math.abs(hertz(long) / hertz(plain) - 1) < 0.02, `twice the length is ${hertz(long) / hertz(plain)} times the pitch`);
  assert.ok(Math.abs(long.length / plain.length - 2) < 0.06, `and ${long.length / plain.length} times the length`);
});

test('the shortest recording takes the length and pitch asked for, without a hole in it', () => {
  const tone = Float64Array.from({ length: 0.05 * SR }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 880 * i) / SR));
  const sound = (more) => makeTakes([tone], { takes: 1, way: 'changed', ...more }).takes[0].sig[0], make = (more) => sound(more).length, plain = make({});
  for (const [more, times] of [[{ length: 0.25 }, 0.25], [{ length: 2 }, 2], [{ length: 4 }, 4], [{ pitch: 24 }, 1], [{ pitch: -24 }, 1]]) {
    assert.ok(Math.abs(make(more) / plain - times) < 0.01 * times, `${JSON.stringify(more)} is ${make(more) / plain} times the length`);
  }
  for (const [pitch, times] of [[24, 4], [-24, 0.25]]) {
    const moved = hertz(sound({ pitch })) / hertz(sound({}));
    assert.ok(Math.abs(moved / times - 1) < 0.03, `${pitch} semitones make it ${moved} times as high`);
  }
  // Struck after 25 ms, so what is left to stretch is shorter than the widest window.
  const late = tone.map((v, i) => (i < 0.025 * SR ? 0.0001 * noise('late', i) : v)), [{ sig: [twice], parts }] = makeTakes([late], { takes: 1, way: 'changed', length: 2 }).takes;
  const start = Math.round(parts.at(-1).at * SR) + 240, n = Math.floor((twice.length - start) / 12);
  assert.equal(parts.at(-1).kind, 'hit');
  const levels = [4, 5, 6, 7, 8].map((i) => Math.hypot(...twice.slice(start + i * n, start + (i + 1) * n)));
  assert.ok(Math.min(...levels) > 0.8 * Math.max(...levels), `its level goes ${levels.map((v) => v.toFixed(1)).join(', ')}`);
});

test('the starts it says are where the sounds are once the take is longer or higher', () => {
  for (const more of [{ length: 2 }, { length: 0.5 }, { pitch: 7 }, { pitch: -7, length: 1.5 }]) {
    startsAsSaid(makeTakes([steps], { takes: 1, way: 'changed', ...more }).takes[0], 0.025, `${JSON.stringify(more)}: `);
  }
});

test('echo repeats a sound at its time, and reverb leaves a stereo tail that dies', () => {
  const knock = recording(0.5, [[0.05, 0.7, 200, 0.02]], 0), make = (more) => makeTakes([knock], { takes: 1, way: 'changed', ...more }).takes[0].sig;
  const energy = (x, a, b) => { let s = 0; for (let i = Math.round(a * SR); i < Math.min(x.length, b * SR); i++) s += x[i] ** 2; return s; };
  const dry = make({}), late = make({ echo: 0.8 }), wet = make({ reverb: 1 });
  assert.equal(dry.length, 1);
  assert.ok(energy(late[0], 0.8, 1.2) > 0.05 * energy(late[0], 0, 0.4) && energy(late[0], 0.6, 0.78) < 1e-3 * energy(late[0], 0, 0.4), 'silence, then the repeat');
  assert.equal(wet.length, 2);
  assert.notEqual(first(wet[0], wet[1]), -1, 'the two sides differ');
  assert.ok(energy(wet[0], 0.6, 0.8) > 4 * energy(wet[0], 1.2, 1.4) && energy(wet[0], 1.2, 1.4) > 0, 'the tail falls');
});

test('a stereo recording keeps its sides apart when it is changed', () => {
  const sides = [steps, steps.map((v) => v * 0.25)], [changed, imitated] = makeTakes(sides, { takes: 1 }).takes;
  const ratio = changed.sig[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0) / changed.sig[1].reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(Math.abs(ratio - 4) < 0.01, `the left side is ${ratio} times the right`);
  assert.equal(imitated.sig.length, 1);
});

test('two sides that cancel out are still heard, found and imitated', () => {
  const { events: starts, takes } = makeTakes([steps, steps.map((v) => -v)], { takes: 1 }), plain = makeTakes([steps], { takes: 1 });
  assert.deepEqual(starts, plain.events);
  takes.forEach((take, i) => assert.ok(Math.abs(take.loudness - plain.takes[i].loudness) < 0.5 && take.peakDb > -30, `${take.way}: ${take.loudness} LUFS, peak ${take.peakDb} dB`));
});

test('a part that trades places brings nothing of the sound that used to follow it', () => {
  // Steps on the left and right in turn: whatever sounds on the other side at a start came along by mistake.
  const side = (odd) => recording(3.2, Array.from({ length: 10 }, (_, i) => [0.1 + 0.3 * i, i % 2 === odd ? 0.6 : 0, 200, 0.012]), 0);
  const top = (x, from) => { let m = 0; for (let i = from; i < from + 0.014 * SR; i++) m = Math.max(m, Math.abs(x[i])); return m; };
  let traded = 0;
  for (const { take, sig, parts } of makeTakes([side(0), side(1)], { takes: 4, way: 'changed' }).takes) parts.slice(1).forEach(({ part, at }, slot) => {
    const own = part % 2, from = Math.round(at * SR);
    traded += part !== slot + 2;
    assert.ok(top(sig[1 - own], from) < 0.01 * top(sig[own], from), `take ${take}: part ${part} at ${at} s holds another step`);
  });
  assert.ok(traded > 10, `${traded} of 40 places hold another step`);
});

test('a hit inside a sound that goes on keeps its place', () => {
  const strikes = Array.from({ length: 10 }, (_, i) => [0.1 + 0.3 * i, 0.6, 200, 0.012]);
  for (const way of ['changed', 'imitated']) for (const [hiss, moves] of [[0.001, true], [0.08, false]]) {
    const order = makeTakes([recording(3.2, strikes, hiss)], { takes: 2, way }).takes.map((t) => t.parts.map((p) => p.part));
    assert.ok(order.every((o) => o.length > 10), 'every hit is found');
    assert.equal(order.some((o) => o.some((p, i) => p !== i + 1)), moves, `${way}: with a hiss of ${hiss} the parts come as ${order.join(' / ')}`);
  }
  // One that stands out keeps its place too when another sound goes on behind it there: a tone that climbs two octaves.
  let turn = 0;
  const climb = recording(3.2, strikes.map(([at]) => [at, 0.9, 1000, 0.012])).map((v, i) => { turn += (2 * Math.PI * 400 * 2 ** ((2 * i) / (3.2 * SR))) / SR; return v + 0.03 * Math.sin(turn); });
  for (const { way, parts } of makeTakes([climb], { takes: 3 }).takes) assert.deepEqual(parts.map((p) => p.part), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], `${way}, over a tone that climbs`);
  // And a weak hit is not judged by the louder one 65 ms after it.
  const pairs = recording(3.4, Array.from({ length: 8 }, (_, i) => [[0.1 + 0.4 * i, 0.3, 200, 0.012], [0.165 + 0.4 * i, 0.9, 200, 0.012]]).flat(), 0.05);
  for (const { way, parts } of makeTakes([pairs], { takes: 3 }).takes) {
    assert.equal(parts.length, 17);
    parts.forEach(({ part }, i) => { if (i % 2) assert.equal(part, i + 1, `${way}: a weak hit moved`); });
  }
});

test('hits trade places only with those that start and end in a hiss as loud', () => {
  // After two strikes of every four the hiss climbs 16 dB, too slowly to be a sound of its own, until the next strike.
  const loud = (slot) => Math.floor(slot / 2) % 2 === 1, around = (part) => `${loud(part - 3)} ${loud(part - 2)}`;
  const x = recording(4.1, Array.from({ length: 10 }, (_, i) => [0.1 + 0.4 * i, 0.9, 200, 0.012]), 0).map((v, i) => {
    const slot = (i / SR - 0.1) / 0.4, late = (slot - Math.floor(slot)) * 0.4;
    return v + 0.005 * 10 ** ((loud(Math.floor(slot)) ? 16 * Math.max(0, Math.min(1, (late - 0.2) / 0.16)) : 0) / 20) * noise('hiss', i);
  });
  let traded = 0;
  for (const { way, take, parts } of makeTakes([x], { takes: 4 }).takes) {
    assert.equal(parts.length, 11);
    parts.forEach(({ part }, i) => { assert.equal(around(part), around(i + 1), `${way} ${take}: part ${part} in place ${i + 1}`); traded += part !== i + 1; });
  }
  assert.ok(traded > 20, `${traded} of 80 places hold another hit`);
});

test('a hum that goes on under the strikes does not swell where two parts meet', () => {
  // Strikes of a pure tone, so any step between samples steeper than theirs is a click.
  const x = recording(3.2, []).map((v, i) => v + 0.2 * Math.sin((2 * Math.PI * 60 * i) / SR));
  for (let s = 0; s < 10; s++) for (let i = 0, k = Math.round((0.1 + 0.3 * s) * SR); k < x.length; i++, k++) x[k] += 0.3 * Math.exp(-i / SR / 0.012) * Math.sin((2 * Math.PI * 500 * i) / SR);
  const { takes } = makeTakes([x], { takes: 6 });
  // The mean of 2 ms leaves the hum and little of the strikes; one turn of it near the join is held against three later in the same part.
  const hum = (y, from, to) => { let s = 0; for (let i = from; i < to; i += 8) { let m = 0; for (let d = -48; d < 48; d++) m += y[i + d] / 96; s += m * m; } return (8 * s) / (to - from); };
  const joins = (way, from) => takes.filter((t) => t.way === way).flatMap(({ sig: [y], parts }) => parts.slice(1).map(({ at }) => { const c = Math.round(at * SR); return 10 * Math.log10(hum(y, c + from, c + from + 800) / hum(y, c + 2400, c + 4800)); }));
  const over = joins('changed', 0), mean = over.reduce((s, v) => s + Math.max(0, v), 0) / over.length;
  assert.ok(mean < 0.6, `the hum is ${mean} dB louder at the joins`);
  for (const { way, take, sig: [y] } of takes) {
    const steep = y.reduce((m, v, i) => Math.max(m, Math.abs(v - (i ? y[i - 1] : 0))), 0);
    assert.ok(steep < 0.04, `${way} ${take}: a step of ${steep} between two samples; the recording has none over 0.022`);
  }
  // Nor may a single join jump or drop out. An imitated hum wavers by itself, by up to 13 dB far from any join, so its limits are wide.
  for (const [way, least, most] of [['changed', -3, 3], ['imitated', -20, 15]]) {
    const each = joins(way, 200);
    assert.equal(each.length, 60, way);
    each.forEach((v, i) => assert.ok(v > least && v < most, `${way}: the hum is ${v} dB off at join ${i + 1}`));
  }
});

test('a file waiting at a temporary name is left alone', (t) => {
  const dir = inFolder(t), other = path.join(dir, 'other.txt');
  fs.writeFileSync(path.join(dir, 'steps.wav'), wav(SR, [steps]));
  fs.writeFileSync(other, 'mine');
  fs.mkdirSync(path.join(dir, 'out'));
  fs.linkSync(other, path.join(dir, 'out', 'steps-changed-1.wav.part'));
  const r = run(dir, 'steps.wav', '--takes', '1', '--way', 'changed', '--out', 'out');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(other, 'utf8'), 'mine');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'out')).sort(), ['steps-changed-1.wav', 'steps-changed-1.wav.part'], 'and none of its own is left');
});

test('takes that cannot all be saved leave the ones that were there', (t) => {
  const dir = inFolder(t), out = path.join(dir, 'out'), blocked = path.join(out, 'steps-changed-3.wav');
  fs.writeFileSync(path.join(dir, 'steps.wav'), wav(SR, [steps]));
  assert.equal(run(dir, 'steps.wav', '--takes', '1', '--way', 'changed', '--out', 'out').status, 0);
  const before = fs.readFileSync(path.join(out, 'steps-changed-1.wav'));
  // The first take replaces one, the second is new, and a folder has the name of the third.
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, 'mine.txt'), 'mine');
  const r = run(dir, 'steps.wav', '--takes', '3', '--way', 'changed', '--seed', '9', '--out', 'out');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^sound: could not replace .*steps-changed-3\.wav \(it is a folder\); no take was saved/);
  assert.deepEqual(fs.readdirSync(out).sort(), ['steps-changed-1.wav', 'steps-changed-3.wav'], 'no new take and no temporary file is left');
  assert.ok(fs.readFileSync(path.join(out, 'steps-changed-1.wav')).equals(before), 'the first take is the one that was there');
  assert.equal(fs.readFileSync(path.join(blocked, 'mine.txt'), 'utf8'), 'mine');
  fs.rmSync(blocked, { recursive: true });
  assert.equal(run(dir, 'steps.wav', '--takes', '3', '--way', 'changed', '--seed', '9', '--out', 'out').status, 0);
  assert.deepEqual(fs.readdirSync(out).sort(), ['steps-changed-1.wav', 'steps-changed-2.wav', 'steps-changed-3.wav'], 'nothing it set aside is left');
  assert.ok(!fs.readFileSync(path.join(out, 'steps-changed-1.wav')).equals(before), 'and the first take is replaced');
});

test('takes are saved while another run works on the same names, and a name held for good keeps the new takes beside it', (t) => {
  const dir = inFolder(t), out = path.join(dir, 'out'), at = (n) => path.join(out, `steps-changed-${n}.wav`), { renameSync } = fs;
  fs.writeFileSync(path.join(dir, 'steps.wav'), wav(SR, [steps]));
  t.mock.method(console, 'log', () => {});
  const make = (seed) => main(['steps.wav', '--takes', '2', '--way', 'changed', '--seed', String(seed), '--out', 'out'], dir);
  const all = () => [1, 2].map((n) => fs.readFileSync(at(n)).toString('base64'));
  const refused = (code) => { throw Object.assign(new Error(code), { code }); };
  make(1);
  const first = all();
  // Each rename is refused once, as while another process swaps the same name, and the first take is set aside by that process.
  const tried = new Set();
  const busy = t.mock.method(fs, 'renameSync', (from, to) => {
    const name = [from, to].join();
    if (!tried.has(name)) { tried.add(name); refused('EPERM'); }
    if (from === at(1)) fs.rmSync(from);
    return renameSync(from, to);
  });
  make(2);
  busy.mock.restore();
  const second = all();
  second.forEach((take, i) => assert.ok(take !== first[i], `take ${i + 1} is the new one`));
  assert.deepEqual(fs.readdirSync(out).sort(), ['steps-changed-1.wav', 'steps-changed-2.wav'], 'nothing is left beside them');

  // The second name is held for good: the earlier takes stay, and the new ones wait whole where the message says.
  const held = t.mock.method(fs, 'renameSync', (from, to) => (from === at(2) || to === at(2) ? refused('EBUSY') : renameSync(from, to)));
  let said;
  try { make(1); } catch (e) { said = e.message; }
  held.mock.restore();
  assert.match(said, /^sound: could not replace .*steps-changed-2\.wav \(EBUSY\); no take has its name yet, and the files that were there are as they were\. What was made is whole at /);
  assert.ok(all().every((take, i) => take === second[i]), 'the earlier takes are as they were');
  const parts = fs.readdirSync(out).filter((name) => name.includes('.part-')).sort();
  assert.equal(fs.readdirSync(out).length, 4, 'two earlier takes and two new ones');
  parts.forEach((name, i) => {
    assert.ok(said.includes(path.join(out, name)), name);
    assert.ok(fs.readFileSync(path.join(out, name)).toString('base64') === first[i], `${name} is whole`);
  });

  // A take another run finished there meanwhile is not taken away with this run's own.
  for (const name of parts) fs.rmSync(path.join(out, name));
  const other = t.mock.method(fs, 'renameSync', (from, to) => {
    if (from !== at(2) && to !== at(2)) return renameSync(from, to);
    fs.writeFileSync(path.join(dir, 'theirs'), 'theirs');
    renameSync(path.join(dir, 'theirs'), at(1));
    return refused('EXDEV');
  });
  assert.throws(() => make(1), /\(EXDEV\); no take was saved/);
  other.mock.restore();
  assert.equal(fs.readFileSync(at(1), 'utf8'), 'theirs');
  assert.deepEqual(fs.readdirSync(out).sort(), ['steps-changed-1.wav', 'steps-changed-2.wav']);
});

test('the command writes whole WAV files that match its record and leaves the recording alone', (t) => {
  const dir = inFolder(t), source = path.join(dir, 'steps.wav'), bytes = wav(44100, [steps, steps]);
  fs.writeFileSync(source, bytes);
  const r = run(dir, 'steps.wav', '--takes', '2', '--json');
  assert.equal(r.status, 0, r.stderr);
  const record = JSON.parse(r.stdout);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'steps-takes')).sort(), ['steps-changed-1.wav', 'steps-changed-2.wav', 'steps-imitated-1.wav', 'steps-imitated-2.wav']);
  assert.equal(record.outputs.length, 4);
  for (const o of record.outputs) {
    const file = native.wav(fs.readFileSync(o.path)), top = file.samples().reduce((m, ch) => ch.reduce((a, v) => Math.max(a, Math.abs(v)), m), 0);
    assert.equal(file.sampleRate, 48000);
    assert.equal(file.channels, o.channels);
    assert.ok(Math.abs(file.seconds - o.seconds) < 0.01);
    assert.ok(top <= 10 ** (-1 / 20) + 1e-6 && Math.abs(20 * Math.log10(top) - o.peakDb) < 0.1, `peak ${top}, said ${o.peakDb} dB`);
  }
  assert.ok(record.unchecked.some((u) => /no one has listened/.test(u)));
  assert.match(r.stderr, /not checked: /);
  assert.ok(fs.readFileSync(source).equals(bytes), 'the recording is unchanged');
});

test('a file it cannot use is refused by name and nothing is written', (t) => {
  const dir = inFolder(t), write = (name, data) => fs.writeFileSync(path.join(dir, name), data);
  write('silent.wav', wav(SR, [new Float64Array(SR)]));
  write('long.wav', wav(8000, [new Float64Array(8000 * 30 + 1).fill(0.1)]));
  write('short.wav', wav(SR, [new Float64Array(2399).fill(0.1)]));
  write('text.wav', 'not a sound');
  for (const [name, cause] of [
    ['missing.wav', /^sound: no file at .*missing\.wav; name a \.wav recording\nusage: /],
    ['silent.wav', /^sound: silent\.wav is silent/],
    ['long.wav', /^sound: long\.wav lasts 30 s; use 30 s or less/],
    ['short.wav', /^sound: short\.wav lasts 0\.05 s; use 0\.05 s or more/],
    ['text.wav', /^sound: text\.wav is not a WAV this tool reads/],
  ]) {
    const r = run(dir, name);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, cause);
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['long.wav', 'short.wav', 'silent.wav', 'text.wav']);
  assert.equal(readRecording(wav(8000, [new Float64Array(8000 * 30).fill(0.1)]), 'edge.wav')[0].length, 30 * SR, 'thirty seconds is allowed');
});
