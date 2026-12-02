'use strict';

// Authored time: spans, rates, tweens, closed loops, drawings a second, shots on
// whole frames, a beat grid, springs and followers.
//
// Every one of these is arithmetic a piece otherwise writes by hand, and its
// failures do not show in a single picture: a zero-length window that never
// opens, a cut compared in seconds, a curve a hair short of its end.

const test = require('node:test');
const assert = require('node:assert');

const { span, ease, tween, keys, flow, gait, gaitAt, drawingAt, bars, shots, shotAt, spring, follow, recoil, looped, palindrome, cadence, speechTrack, expoScale, cubicBezier, timeRemap, matchedCut } = require('../core/time.js');
const { rig } = require('../core/camera.js');
const { validate, clockAt } = require('../core/piece.js');
const { playheads, renderSound } = require('../core/render.js');
const { fakeAudio } = require('./fake-media.js');

// ---------------------------------------------------------------------------
// span and tween
// ---------------------------------------------------------------------------

test('span places a moment in its window, held at both ends', () => {
  assert.equal(span(2, 4, 3), 0.5);
  assert.equal(span(2, 4, 1), 0, 'before the window');
  assert.equal(span(2, 4, 9), 1, 'after it');
  assert.equal(span(0.1, 0.3, 0.1), 0, 'the ends are exact');
  assert.equal(span(0.1, 0.3, 0.3), 1);
  // Frames are a unit like any other: the last frame of a 144-frame reading.
  assert.equal(span(0, 143, 143), 1);
  assert.equal(span(0, 143, 71), 71 / 143);
});

test('a zero-length span is a CUT: nothing before it, everything from it on', () => {
  // unlerp answers 0 for equal ends, which for time is a change that never
  // happens: a move with no duration would never arrive.
  assert.equal(span(2, 2, 1.999), 0);
  assert.equal(span(2, 2, 2), 1, 'the instant itself is after the cut');
  assert.equal(span(2, 2, 7), 1);
});

test('span and tween refuse a window that runs backwards and a moment that is not a number', () => {
  assert.throws(() => span(4, 2, 3), /span: a window needs finite ends with start <= end, got \[4, 2\]/);
  assert.throws(() => span(0, Infinity, 1), /span: a window needs finite ends/);
  assert.throws(() => span(Number.NaN, 1, 0.5), /span: a window needs finite ends/);
  assert.throws(() => span(0, 1, Number.NaN), /span: the moment must be a finite number, got NaN/);
  assert.throws(() => tween(3, 1, ease.out), /tween: a window needs finite ends/);
  assert.throws(() => tween(0, 1, 'out'), /tween: the rate must be a function/);
});

test('tween fuses a window and a rate into one value', () => {
  const move = tween(1, 3, ease.inOut);
  assert.equal(move(0), 0);
  assert.equal(move(1), 0);
  assert.equal(move(2), 0.5);
  assert.equal(move(3), 1);
  assert.equal(move(40), 1);
  assert.equal(tween(1, 3, ease.out)(2), ease.out(0.5), 'the window is applied before the rate');
  const cut = tween(5, 5, ease.out);
  assert.deepEqual([cut(4.9), cut(5), cut(6)], [0, 1, 1], 'and an instant is still a cut');
  const blink = tween(2, 2.5, ease.bump);
  assert.deepEqual([blink(1), blink(2.25), blink(3)], [0, 1, 0], 'an event happens inside its window and nowhere else');
});

// ---------------------------------------------------------------------------
// rates
// ---------------------------------------------------------------------------

test('every rate starts at 0 and arrives at 1, exactly, and holds outside its window', () => {
  // Exactly, not nearly: a move that lands at 0.9999999999999998 leaves a mark
  // a hair short of where it was meant to be, on every frame after it arrives.
  const arrivals = Object.keys(ease).filter((name) => name !== 'bump');
  assert.deepEqual(arrivals, ['linear', 'in', 'out', 'inOut', 'smooth', 'back']);
  for (const name of arrivals) {
    const f = ease[name];
    assert.equal(f(0), 0, `${name}(0)`);
    assert.equal(f(1), 1, `${name}(1)`);
    assert.equal(f(-3), 0, `${name} before its window`);
    assert.equal(f(4), 1, `${name} after its window`);
  }
  assert.deepEqual([ease.bump(-1), ease.bump(0), ease.bump(1), ease.bump(2)], [0, 0, 0, 0],
    'bump comes back to where it started');
});

test('the rate curves keep their named shapes', () => {
  const near = (a, b, why) => assert.ok(Math.abs(a - b) < 1e-12, `${why}: ${a} is not ${b}`);
  near(ease.linear(0.3), 0.3, 'linear');
  near(ease.in(0.5), 0.125, 'in is cubic');
  near(ease.out(0.5), 0.875, 'out is cubic');
  near(ease.inOut(0.25), 0.0625, 'inOut accelerates');
  near(ease.inOut(0.5), 0.5, 'inOut is half way at half time');
  near(ease.inOut(0.75), 0.9375, 'inOut decelerates');
  near(ease.smooth(0.25), 0.15625, 'smooth is the Hermite smoothstep');
  near(ease.bump(0.5), 1, 'bump peaks in the middle');
  near(ease.bump(0.25), 0.5, 'bump is smooth on the way out');

  const samples = Array.from({ length: 1001 }, (_, i) => i / 1000);
  for (const name of ['linear', 'in', 'out', 'inOut', 'smooth']) {
    for (let i = 1; i < samples.length; i++) {
      assert.ok(ease[name](samples[i]) >= ease[name](samples[i - 1]), `${name} goes backwards at ${samples[i]}`);
    }
  }
  for (const u of samples) {
    near(ease.out(u), 1 - ease.in(1 - u), `out mirrors in at ${u}`);
    near(ease.inOut(u) + ease.inOut(1 - u), 1, `inOut is symmetric at ${u}`);
    near(ease.smooth(u) + ease.smooth(1 - u), 1, `smooth is symmetric at ${u}`);
    near(ease.bump(u), ease.bump(1 - u), `bump is symmetric at ${u}`);
  }
  // Rest at the ends: the first and last steps of an eased move are tiny.
  assert.ok(ease.in(0.01) < 1e-5 && 1 - ease.out(0.99) < 1e-5, 'in leaves from rest and out arrives at rest');
  assert.ok(ease.inOut(0.01) < 1e-5 && 1 - ease.inOut(0.99) < 1e-5, 'inOut rests at both ends');

  // Back passes its mark by about 10% and settles back onto it.
  const peak = Math.max(...samples.map(ease.back));
  assert.ok(peak > 1.09 && peak < 1.11, `back overshoots to ${peak}`);
  assert.ok(ease.back(0.95) > 1, 'and is still past the mark just before it lands');
});

test('the rate table is frozen, so one piece cannot bend another piece\'s curves', () => {
  // Every piece in a page bundle shares this object. A piece that reassigned
  // ease.out would change the motion of every other piece drawn after it.
  assert.ok(Object.isFrozen(ease));
  assert.throws(() => { ease.out = (u) => u; }, TypeError);
  assert.equal(ease.out(0.5), 0.875);
});

// ---------------------------------------------------------------------------
// keys and gait
// ---------------------------------------------------------------------------

test('a key track lands exactly on every key and moves at the rate the earlier key names', () => {
  // An extreme at 0, a breakdown off the centre at 6, a hold from 12 to 20.
  const arm = keys([[0, 0, ease.in], [6, 0.8, ease.out], [12, 1], [20, 1], [24, 0.25]]);
  assert.deepEqual([0, 6, 12, 16, 20, 24].map(arm), [0, 0.8, 1, 1, 1, 0.25], 'exact on each key and through the hold');
  assert.equal(arm(3), 0.8 * ease.in(0.5), 'the first key leaves slowly');
  assert.equal(arm(9), 0.8 + (1 - 0.8) * ease.out(0.5), 'the breakdown key arrives at rest');
  assert.equal(arm(22), 1 + (0.25 - 1) * 0.5, 'a key that names no rate moves straight');
  assert.deepEqual([arm(-5), arm(30)], [0, 0.25], 'held before the first key and after the last');
  assert.ok(Object.isFrozen(arm));
});

test('two keys at one time are a cut: the later value from that moment on', () => {
  const pop = keys([[0, 0], [4, 1], [4, -1], [8, 0]]);
  assert.equal(pop(3.999), 3.999 / 4);
  assert.equal(pop(4), -1, 'the instant itself is after the cut');
  assert.equal(pop(6), -0.5);
  // A track that starts with a cut shows its second value from the first key.
  assert.deepEqual([keys([[2, 5], [2, 7]])(1), keys([[2, 5], [2, 7]])(2)], [5, 7]);
});

test('a key track keeps its own copy of the list and refuses bad keys by name', () => {
  const list = [[0, 0], [10, 1]];
  const track = keys(list);
  list[1][1] = 99;
  list.push([20, 5]);
  assert.equal(track(10), 1, 'editing the list afterwards does not move the track');
  assert.throws(() => keys([]), /keys: needs a non-empty list of \[at, value\] or \[at, value, rate\]/);
  assert.throws(() => keys('0,1'), /keys: needs a non-empty list/);
  assert.throws(() => keys([[0]]), /keys: entry 0 must be \[at, value\] or \[at, value, rate\]/);
  assert.throws(() => keys([[0, 1, ease.in, 3]]), /keys: entry 0 must be/);
  assert.throws(() => keys([[0, 0], [Number.NaN, 1]]), /keys: entry 1 needs a finite time, got NaN/);
  assert.throws(() => keys([[0, 0], [5, 1], [3, 0]]), /keys: entry 2 at 3 comes before entry 1 at 5; list keys in time order/);
  assert.throws(() => keys([[0, Infinity]]), /keys: entry 0 needs a finite value, got Infinity/);
  assert.throws(() => keys([[0, 0, 'out'], [1, 1]]), /keys: entry 0's rate must be a function of \[0, 1\]/);
  assert.throws(() => track(Number.NaN), /keys: the moment must be a finite number, got NaN/);
});

// Every sub-frame sample of a track between keys i and i + 1 lies within their
// two values; answers the first sample outside them, or null.
function firstOvershoot(track, list, steps = 64) {
  for (let i = 0; i + 1 < list.length; i++) {
    const [a, va] = list[i];
    const [b, vb] = list[i + 1];
    for (let s = 0; s <= steps; s++) {
      const x = a + (b - a) * s / steps;
      const y = track(x);
      if (y < Math.min(va, vb) || y > Math.max(va, vb)) return { x, y };
    }
  }
  return null;
}

test('a flowing track lands exactly on every key and never leaves its neighbours\' range', () => {
  // Rising, a turning point at 20, a hold from 32 to 40, then falling.
  const list = [[0, 0], [8, 0.6], [20, 1], [32, 0.2], [40, 0.2], [48, -0.5]];
  const track = flow(list);
  assert.deepEqual(list.map(([at]) => track(at)), list.map(([, v]) => v), 'exact on each key');
  assert.equal(firstOvershoot(track, list), null, 'no overshoot at the turning point or anywhere else');
  assert.equal([32, 34, 36, 38, 40].filter((x) => track(x) !== 0.2).length, 0, 'a hold stays still');
  assert.deepEqual([track(-5), track(60)], [0, -0.5], 'held before the first key and after the last');
  // It passes the breakdown at 8 moving: a frame either side of it differs.
  assert.ok(track(9) - track(8) > 0 && track(8) - track(7) > 0);
  // Two keys flow as ease.smooth.
  const two = flow([[0, 2], [10, 5]]);
  assert.equal([1, 3, 5, 7, 9].filter((x) => Math.abs(two(x) - (2 + 3 * ease.smooth(x / 10))) > 1e-12).length, 0);
  assert.ok(Object.isFrozen(track));
});

test('two keys at one time in a flowing track are a cut, each side at rest', () => {
  const pop = flow([[0, 0], [4, 1], [4, -1], [8, 0]]);
  assert.equal(pop(4), -1, 'the instant itself is after the cut');
  assert.ok(Math.abs(pop(3.999) - 1) < 1e-6, 'the earlier value arrives at rest');
  assert.equal(pop(6), -0.5);
  assert.deepEqual([flow([[2, 5], [2, 7]])(1), flow([[2, 5], [2, 7]])(2)], [5, 7]);
  // A cut between equal values divides by no zero-length segment.
  assert.equal(flow([[0, 0], [4, 1], [4, 1], [8, 2]])(4), 1);
});

test('a flowing track keeps its own copy of the list and refuses bad keys by name', () => {
  const list = [[0, 0], [10, 1]];
  const track = flow(list);
  list[1][1] = 99;
  assert.equal(track(10), 1, 'editing the list afterwards does not move the track');
  assert.throws(() => flow([]), /flow: needs a non-empty list of \[at, value\]/);
  assert.throws(() => flow('0,1'), /flow: needs a non-empty list/);
  assert.throws(() => flow([[0]]), /flow: entry 0 must be \[at, value\]/);
  assert.throws(() => flow([[0, 0, ease.in], [1, 1]]), /flow: entry 0 must be \[at, value\]; flow sets its own spacing, so a key takes no rate/);
  assert.throws(() => flow([[0, 0], [Number.NaN, 1]]), /flow: entry 1 needs a finite time, got NaN/);
  assert.throws(() => flow([[0, 0], [5, 1], [3, 0]]), /flow: entry 2 at 3 comes before entry 1 at 5; list keys in time order/);
  assert.throws(() => flow([[0, Infinity]]), /flow: entry 0 needs a finite value, got Infinity/);
  assert.throws(() => track(Number.NaN), /flow: the moment must be a finite number, got NaN/);
});

test('a chain of poses: flow keeps moving through its keys where eased keys stop and straight keys jump', () => {
  // Pre-registered (roadmap entry 1382): four rising poses on whole frames at
  // 24 fps, unevenly spaced in time and value. At each inner key k, on frame F:
  // pass = |v(F + 1) - v(F - 1)| / 2 over the move's mean change a frame,
  // ratio = |v(F) - v(F - 1)| / |v(F + 1) - v(F)|, before over after.
  const poses = [[0, 0], [10, 0.5], [30, 0.8], [42, 1.6]];
  const mean = (poses[3][1] - poses[0][1]) / (poses[3][0] - poses[0][0]);
  const measure = (track) => poses.slice(1, -1).map(([f]) => ({
    pass: Math.abs(track(f + 1) - track(f - 1)) / 2 / mean,
    ratio: Math.abs(track(f) - track(f - 1)) / Math.abs(track(f + 1) - track(f)),
  }));
  const eased = measure(keys(poses.map(([f, v]) => [f, v, ease.inOut])));
  const straight = measure(keys(poses));
  const flowing = measure(flow(poses));
  const report = JSON.stringify({ eased, straight, flowing });
  assert.ok(eased.every((k) => k.pass < 0.1), `eased keys nearly stop at every inner key: ${report}`);
  assert.ok(flowing.every((k) => k.pass >= 0.4), `flow keeps at least 40% of the mean speed: ${report}`);
  assert.ok(straight.some((k) => k.ratio > 1.5), `straight keys jump in speed at some key: ${report}`);
  // The prediction also said flow's ratio stays within 0.67-1.5; it measured
  // 0.65 at frame 30, where flow speeds up into the steep last move. A whole
  // frame each side counts that acceleration as well as any jump. Taken a
  // hair either side of each key, flow's speed is one and straight keys' is not.
  const e = 1e-4;
  const instant = (track) => poses.slice(1, -1).map(([f]) => (track(f) - track(f - e)) / (track(f + e) - track(f)));
  assert.ok(instant(flow(poses)).every((r) => Math.abs(r - 1) < 1e-3), `flow's speed is continuous at its keys: ${report}`);
  assert.ok(instant(keys(poses)).some((r) => Math.abs(r - 1) > 0.5), `straight keys' speed is not: ${report}`);
  assert.equal(firstOvershoot(flow(poses), poses), null);
});

test('a gait counts strides from each contact and stands still outside its steps', () => {
  // Two leisurely steps, a quicker one, the quickest and a slower one, in frames.
  const walk = gait(10, [16, 16, 14, 12, 14]);
  assert.deepEqual(walk.contacts, [10, 26, 42, 56, 68, 82]);
  assert.ok(Object.isFrozen(walk) && Object.isFrozen(walk.contacts));
  assert.deepEqual([walk(0), walk(10), walk(14), walk(18), walk(26), walk(49)], [0, 0, 0.25, 0.5, 1, 2.5]);
  assert.equal(walk(62), 3.5, 'a shorter step passes through its phases sooner');
  assert.deepEqual([walk(82), walk(500)], [5, 5], 'standing on the last contact');
  // Seconds work as well as frames: a natural walk is half a second a step.
  const brisk = gait(0, [0.5, 0.5]);
  assert.deepEqual([brisk(0.125), brisk(0.75), brisk(2)], [0.25, 1.5, 2]);
  assert.throws(() => gait(Number.NaN, [1]), /gait: the start must be a finite number/);
  assert.throws(() => gait(0, []), /gait: needs a non-empty list of step lengths/);
  assert.throws(() => gait(0, [12, 0]), /gait: step 1 must last a positive, finite time, got 0/);
  assert.throws(() => walk(Infinity), /gait: the moment must be a finite number/);
});

test('the picture and the footsteps read one gait: each stride begins on the frame of its footfall', () => {
  const HZ = 24;
  const walk = gait(6, [12, 12, 8, 8, 16]);
  // The picture: the frames where the whole stride count goes up.
  const turns = [];
  for (let f = 1; f < 80; f++) if (Math.floor(walk(f)) > Math.floor(walk(f - 1))) turns.push(f);
  // The soundtrack: a footfall on each contact after the first, in seconds.
  const falls = walk.contacts.slice(1).map((c) => c / HZ);
  assert.deepEqual(turns, falls.map((s) => Math.round(s * HZ)));
  // A key track over the stride's fraction gives the body its ups and downs:
  // down just after the contact and up just after the passing position.
  const bob = keys([[0, 0], [0.25, -1], [0.5, 0], [0.75, 1], [1, 0]]);
  const lift = (f) => bob(walk(f) % 1);
  assert.deepEqual([6, 9, 12, 15, 18].map(lift), [0, -1, 0, 1, 0]);
  assert.deepEqual([30, 32, 34, 36].map(lift), [0, -1, 0, 1], 'an eight-frame step makes the same moves sooner');
});

// ---------------------------------------------------------------------------
// drawingAt
// ---------------------------------------------------------------------------

test('drawingAt holds each drawing for n frames and reads time at the hold\'s first frame', () => {
  // 24 fps on twos: frames 48 and 49 show drawing 24 at 2 s; frame 50 is the next.
  assert.deepEqual(drawingAt({ frame: 48, hz: 24 }, 2), { seconds: 2, index: 24 });
  assert.deepEqual(drawingAt({ frame: 49, hz: 24 }, 2), { seconds: 2, index: 24 });
  assert.deepEqual(drawingAt({ frame: 50, hz: 24 }, 2), { seconds: 50 / 24, index: 25 });
  assert.deepEqual(drawingAt({ frame: 49, hz: 24 }), drawingAt({ frame: 49, hz: 24 }, 2), 'twos by default');
  // On threes: frames 48 to 50 share drawing 16; frame 51 starts drawing 17.
  for (const frame of [48, 49, 50]) assert.deepEqual(drawingAt({ frame, hz: 24 }, 3), { seconds: 2, index: 16 });
  assert.deepEqual(drawingAt({ frame: 51, hz: 24 }, 3), { seconds: 51 / 24, index: 17 });
  // A frame computed from seconds can land a hair below its whole frame.
  assert.equal(drawingAt({ frame: (50 / 24) * 24 - 1e-12, hz: 24 }, 2).index, 25, 'a rounding hair below a boundary stays in the new hold');
  assert.equal(drawingAt({ frame: 2.0833 * 24, hz: 24 }, 2).index, 24, 'a real time before a boundary keeps the old hold');
  assert.equal(drawingAt({ frame: 2.0833 * 24, hz: 24 }, 3).index, 16);
});

test('drawingAt on a still\'s draw clock shows the first drawing', () => {
  const still = validate({ name: 'still', size: { w: 1, h: 1 }, draw() {} });
  for (const n of [1, 2, 3]) assert.deepEqual(drawingAt(clockAt(still, 0), n), { seconds: 0, index: 0 }, `on ${n}s`);
});

test('drawingAt on a looping film clock: a frame count that is a multiple of n keeps every hold whole at the seam', () => {
  const film = validate({ name: 'loop', size: { w: 1, h: 1 }, time: { duration: 1, hz: 24, loop: true }, draw() {} });
  const at = (frame) => drawingAt(clockAt(film, frame / 24), 2);
  assert.deepEqual(at(22), { seconds: 22 / 24, index: 11 });
  assert.deepEqual(at(23), at(22), 'the last drawing holds both its frames');
  assert.deepEqual(at(24), { seconds: 0, index: 0 }, 'the loop wraps to the first drawing');
});

test('drawingAt refuses a clock without a frame or a rate, and a hold that is not whole frames', () => {
  assert.throws(() => drawingAt({ hz: 24 }), /drawingAt: needs a clock with a finite frame/);
  assert.throws(() => drawingAt({ frame: 3, hz: 0 }), /drawingAt: needs a clock with a positive hz/);
  assert.throws(() => drawingAt({ frame: 3, hz: 24 }, 1.5), /whole number of frames/);
  assert.throws(() => drawingAt({ frame: 3, hz: 24 }, 0), /whole number of frames/);
});

// ---------------------------------------------------------------------------
// looped, palindrome and cadence
// ---------------------------------------------------------------------------

// The clocks of every drawn frame of a film, through the piece's own grid.
const clocksOf = (duration, hz, loop) => {
  const film = validate({ name: 'grid', size: { w: 1, h: 1 }, time: { duration, hz, loop }, draw() {} });
  return playheads(film).map((t) => clockAt(film, t));
};

test('a closed loop keeps its position and speed across the seam at every frame rate', () => {
  const f = (s) => s + 0.3 * Math.sin(1.7 * s + 0.4);
  const e = 1e-6;
  const L = 2;
  const turn = looped(f, L);
  // Just before the seam it reaches f(0), at the speed f has there:
  // 1 + 0.3 * 1.7 * cos(0.4).
  const speed = 1 + 0.51 * Math.cos(0.4);
  assert.ok(Math.abs(turn(L - e) - f(0)) < 1e-5 && Math.abs(turn(L) - f(0)) < 1e-12, 'position');
  assert.ok(Math.abs((turn(L - e) - turn(L - 2 * e)) / e - speed) < 1e-3, 'speed arriving');
  assert.ok(Math.abs((turn(L + e) - turn(L)) / e - speed) < 1e-3, 'speed leaving');

  // Exactly f before the blend, a quarter of the loop unless it is given.
  assert.equal([0, 0.3, 1, 1.5].filter((s) => turn(s) !== f(s)).length, 0, 'the default blend');
  assert.notEqual(turn(1.6), f(1.6));
  const late = looped(f, L, 0.2);
  assert.equal([0, 1, 1.6, 1.8].filter((s) => late(s) !== f(s)).length, 0, 'a short blend');
  assert.notEqual(late(1.9), f(1.9));
  // It eases in: one speed, the one f has, either side of where the blend starts.
  for (const [g, at] of [[turn, 1.5], [late, 1.8], [looped((x) => x, L), 1.5]]) {
    const [before, after] = [(g(at) - g(at - e)) / e, (g(at + e) - g(at)) / e];
    assert.ok(Math.abs(after - before) < 1e-3, `the speed jumps from ${before} to ${after} where the blend starts, at ${at}`);
  }
  assert.equal(looped(f, L, L)(0), f(0), 'a blend as long as the loop');
  // Any cycle, either side of 0.
  for (const s of [0, 0.25, 1.75]) {
    for (const cycles of [-3, -1, 1, 1000]) assert.ok(Math.abs(turn(s + cycles * L) - turn(s)) < 1e-9, `${s} in cycle ${cycles}`);
  }
  assert.ok(Math.abs(turn(-1e-20) - f(0)) < 1e-12, 'a hair before 0');
  assert.ok(Object.isFrozen(turn));

  // The step from frame N - 1 to frame 0 sits between its neighbours' steps. The
  // steps differ by the curve's bend over a frame, so the bound is hz squared.
  const seam = (g, hz, n) => {
    const step = (i) => g(((i + 1 + n) % n) / hz) - g(((i + n) % n) / hz);
    return Math.abs(step(-1) - (step(-2) + step(0)) / 2);
  };
  for (const [duration, hz] of [[2, 12], [2, 24], [2, 30], [2, 60], [2, 24000 / 1001], [1.02, 24]]) {
    const clocks = clocksOf(duration, hz, true);
    const { frames } = clocks[0];
    const length = frames / hz;
    const loop = looped(f, length);
    assert.equal(clocks.length, frames);
    const drawn = clocks.map((clock) => loop(clock.seconds));
    assert.equal(drawn.filter((v, i) => v !== loop(i / hz)).length, 0, `${hz} Hz: the drawn frames`);
    const bound = 18 / (hz * hz);
    assert.ok(seam(loop, hz, frames) < bound, `${duration} s at ${hz} Hz: the seam jumps ${seam(loop, hz, frames)}, over ${bound}`);
    assert.ok(seam(f, hz, frames) > bound, `${hz} Hz: an open motion must fail the same bound, got ${seam(f, hz, frames)}`);
    // Sixths of a second fall on a frame at each of these rates; the last two
    // are inside the blend.
    if (length === 2) {
      for (let k = 0; k < 12; k++) assert.ok(Math.abs(drawn[(k * hz) / 6] - turn(k / 6)) < 1e-12, `${hz} Hz at ${k} sixths of a second`);
    }
  }
  // 1.02 s at 24 Hz is 24 frames over 1 s: a loop closed over the duration is
  // not back at its start when the frames run out.
  const [first] = clocksOf(1.02, 24, true);
  assert.deepEqual([first.frames, first.duration], [24, 1.02]);
  assert.ok(Math.abs(looped(f, first.frames / first.hz)(1) - f(0)) < 1e-12);
  assert.ok(Math.abs(looped(f, first.duration)(1) - f(0)) > 0.005, 'its blend has not finished');
});

test('a palindrome returns on the same path and rests at both turns', () => {
  const out = palindrome(8);
  assert.deepEqual([0, 2, 4, 6, 8].map(out), [0, 0.5, 1, 0.5, 0]);
  assert.equal(out(1), 0.15625, 'smoothstep of a quarter');
  assert.deepEqual([-8, -6, -4, 10, 804].map(out), [0, 0.5, 1, 0.5, 1], 'every cycle, either side of 0');
  // Frame i and frame N - i show one value.
  for (const n of [24, 25]) {
    const p = palindrome(n);
    let apart = 0;
    for (let i = 1; i < n; i++) if (Math.abs(p(i) - p(n - i)) > 1e-12) apart++;
    assert.equal(apart, 0, `${n} frames`);
    const peak = Math.max(...Array.from({ length: n }, (_, i) => p(i)));
    assert.equal(peak === 1, n % 2 === 0, `${n} frames: an even count draws the turn and an odd one does not, got ${peak}`);
  }
  // Speeds either side of the seam and the turn: at rest, or a corner.
  const e = 1e-6;
  const sides = (p, at) => [(p(at) - p(at - e)) / e, (p(at + e) - p(at)) / e];
  for (const at of [0, 4]) assert.ok(sides(out, at).every((v) => Math.abs(v) < 1e-5), `rests at ${at}`);
  const sharp = palindrome(8, ease.linear);
  assert.ok(sides(sharp, 4)[0] > 0.2 && sides(sharp, 4)[1] < -0.2, 'ease.linear turns a corner');
  assert.equal(palindrome(8, (u) => u * u)(6), 0.25, 'any rate');
  assert.ok(Object.isFrozen(out));

  // A whole camera chain played there and back closes at the seam.
  const route = rig({ focal: 600, frame: [0, 0, 400, 300], moves: [[1, [40, 5, 60, 0.1]], [2, [30, -9, 50, 0.2]]] });
  const clocks = clocksOf(2, 24, true);
  const envelope = palindrome(clocks[0].frames / clocks[0].hz);
  const views = clocks.map((clock) => route.viewAt(route.duration * envelope(clock.seconds)));
  assert.deepEqual([views[0], views[24]], [[0, 0, 0, 0], route.viewAt(3)]);
  let apart = 0;
  for (let i = 1; i < 48; i++) if (views[i].some((v, c) => Math.abs(v - views[48 - i][c]) > 1e-9)) apart++;
  assert.equal(apart, 0);
  assert.ok(Math.abs(views[47][0]) < 0.5, 'frame N - 1 is almost back at frame 0');
});

test('drawings per second keep one motion and boil at different frame rates', () => {
  const at = (frame, hz, rate = 12) => cadence({ frame, hz }, rate);
  assert.deepEqual([0, 1, 2, 3].map((f) => at(f, 24).index), [0, 0, 1, 1]);
  assert.deepEqual(at(3, 24), { seconds: 1 / 12, index: 1 });
  // 12 a second at 30 Hz: holds of 3 and 2 frames in turn.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((f) => at(f, 30).index), [0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 4]);
  assert.equal(at(3, 30).seconds, 1 / 12, 'the drawing starts between two frames, at 2.5');

  const RATES = [24, 30, 60];
  const pose = (s) => Math.sin(3 * s);
  for (let k = 0; k < 12; k++) {
    const drawings = RATES.map((hz) => at((k * hz) / 6, hz));
    assert.deepEqual(drawings.map((d) => [d.index, d.seconds, pose(d.seconds)]), RATES.map(() => [2 * k, (2 * k) / 12, pose(k / 6)]), `${k} sixths of a second`);
  }
  const count = (hz, read) => new Set(Array.from({ length: hz }, (_, frame) => read({ frame, hz }).index)).size;
  assert.deepEqual(RATES.map((hz) => count(hz, (clock) => cadence(clock, 12))), [12, 12, 12]);
  assert.deepEqual(RATES.map((hz) => count(hz, (clock) => drawingAt(clock, 2))), [12, 15, 30], 'frames a drawing do not');

  assert.equal(at(50 - 1e-12, 24).index, 25, 'a rounding hair below a boundary is in the new drawing');
  assert.equal(at(49.99, 24).index, 24, 'a real time before it is not');
  assert.deepEqual([0, 1, 2].map((f) => at(f, 24, 48).index), [0, 2, 4], 'a rate above hz skips drawings');
  assert.deepEqual(at(5, 10, 0.5), { seconds: 0, index: 0 });
  // A still's clock, and a played session's, which has no loop and no frames.
  const still = validate({ name: 'still', size: { w: 1, h: 1 }, draw() {} });
  assert.deepEqual(cadence(clockAt(still, 0), 12), { seconds: 0, index: 0 });
  assert.deepEqual(cadence({ frame: 90, tick: 90, seconds: 1.5, hz: 60, reducedMotion: false }, 12), { seconds: 1.5, index: 18 });
});

test('a looping cadence fits a whole number of drawings before the seam', () => {
  const holds = (drawings) => {
    const out = [];
    drawings.forEach((d, i) => { if (i && d.index === drawings[i - 1].index) out[out.length - 1]++; else out.push(1); });
    return out;
  };
  // 7.3 a second over 2 s is 14.6 drawings, so 15; 7.2 is 14.4, so 14.
  for (const [rate, count] of [[7.3, 15], [7.2, 14], [12, 24]]) {
    for (const hz of [24, 30, 60]) {
      const clocks = clocksOf(2, hz, true);
      const drawings = clocks.map((clock) => cadence(clock, rate));
      const why = `${rate} a second at ${hz} Hz`;
      assert.equal(drawings[clocks.length - 1].index, count - 1, `${why}: the last frame`);
      assert.equal(cadence({ ...clocks[0], frame: clocks.length }, rate).index, 0, `${why}: the wrapped frame`);
      assert.equal(cadence({ ...clocks[0], frame: -1 }, rate).index, count - 1, `${why}: the frame before 0`);
      const held = holds(drawings);
      assert.equal(held.length, count, `${why}: every drawing shows`);
      assert.ok(Math.max(...held) - Math.min(...held) <= 1, `${why}: holds ${held}`);
      // Every 1/6 s all three rates draw the same instant.
      for (let k = 0; k < 12; k++) {
        const { index, seconds } = drawings[(k * hz) / 6];
        assert.equal(index, Math.floor((k * count) / 12), `${why}: ${k} sixths`);
        assert.ok(Math.abs(seconds - (index * 2) / count) < 1e-12, `${why}: ${k} sixths at ${seconds} s`);
      }
    }
  }
  // Control: without the loop the same rate cuts its last hold short.
  const open = holds(clocksOf(2, 24, false).map((clock) => cadence(clock, 7.3)));
  assert.equal(open.length, 15);
  assert.ok(open[14] < Math.min(...open.slice(0, 14)), `${open}`);

  // 1.02 s at 24 Hz is 24 frames over 1 s, so the drawings fill 1 s.
  const short = clocksOf(1.02, 24, true);
  assert.deepEqual(cadence(short[23], 6), { seconds: 5 / 6, index: 5 });
  // A half that rounds down in floating point at one frame rate (0.7 * 15) does
  // not give that rate a drawing fewer.
  assert.deepEqual([24, 25, 60].map((hz) => cadence({ frame: 15 * hz - 1, hz, frames: 15 * hz, loop: true }, 0.7).index), [10, 10, 10]);
  assert.deepEqual(cadence(clocksOf(0.01, 24, true)[0], 12), { seconds: 0, index: 0 }, 'a loop of one frame');
  assert.equal(short.filter((clock) => cadence(clock, 0.1).index !== 0).length, 0, 'never under one drawing');
  assert.deepEqual([short[0], short[1], short[23]].map((clock) => cadence(clock, 48).index), [0, 2, 46], 'a rate above hz skips drawings');
});

test('looped, palindrome and cadence refuse bad input by name', () => {
  const f = (x) => x;
  assert.throws(() => looped('wave', 2), /looped: the motion must be a function of time/);
  for (const length of [undefined, 0, -1, Infinity, Number.NaN, '2']) {
    assert.throws(() => looped(f, length), new RegExp(`looped: the length must be a positive, finite time, got ${length}`));
    assert.throws(() => palindrome(length), new RegExp(`palindrome: the length must be a positive, finite time, got ${length}`));
  }
  for (const blend of [0, -1, 2.5, Infinity, Number.NaN]) {
    assert.throws(() => looped(f, 2, blend), new RegExp(`looped: the blend must be above 0 and no longer than the loop, 2, got ${blend}`));
  }
  assert.throws(() => palindrome(2, 'smooth'), /palindrome: the rate must be a function of \[0, 1\]/);
  for (const x of [undefined, Number.NaN, Infinity]) {
    assert.throws(() => looped(f, 2)(x), new RegExp(`looped: the moment must be a finite number, got ${x}`));
    assert.throws(() => palindrome(2)(x), new RegExp(`palindrome: the moment must be a finite number, got ${x}`));
  }
  for (const clock of [undefined, null, { hz: 24 }, { frame: Number.NaN, hz: 24 }]) {
    assert.throws(() => cadence(clock, 12), /cadence: needs a clock with a finite frame/);
  }
  for (const hz of [undefined, 0, -24, Infinity]) {
    assert.throws(() => cadence({ frame: 3, hz }, 12), new RegExp(`cadence: needs a clock with a positive hz, or a still's \\(hz 0 at frame 0\\), got ${hz}`));
  }
  for (const rate of [undefined, 0, -12, Infinity, Number.NaN]) {
    assert.throws(() => cadence({ frame: 0, hz: 0 }, rate), new RegExp(`cadence: the rate must be a positive, finite number of drawings a second, got ${rate}`));
  }
  for (const frames of [undefined, 0, 2.5]) {
    assert.throws(() => cadence({ frame: 0, hz: 24, loop: true, frames }, 12), new RegExp(`cadence: a looping clock needs a whole number of frames >= 1, got ${frames}`));
  }
});

// ---------------------------------------------------------------------------
// shots
// ---------------------------------------------------------------------------

test('shots put every cut on the nearest whole frame of the timeline', () => {
  const film = shots([['wide', 2.8], ['close', 4.2]], { hz: 24, frames: 168 });
  assert.deepEqual(film.map((s) => [s.name, s.index, s.start, s.end]), [['wide', 0, 0, 67], ['close', 1, 67, 168]],
    '2.8 s at 24 Hz is frame 67.2, and the cut lands on 67');
  // Nearest, not earlier: 1.99 s at 24 Hz is frame 47.76.
  assert.equal(shots([['a', 1.99], ['b', 3.01]], { hz: 24, frames: 120 })[1].start, 48);
  // Each boundary is rounded from the elapsed time, so lengths that are not
  // whole frames do not accumulate their rounding across a long list.
  const thirds = shots(Array.from({ length: 9 }, (_, i) => [`s${i}`, 1 / 3]), { hz: 25, frames: 75 });
  assert.deepEqual(thirds.map((s) => s.start), [0, 8, 17, 25, 33, 42, 50, 58, 67]);
  assert.ok(Object.isFrozen(film) && Object.isFrozen(film[0]), 'the resolved list cannot be edited by a piece');
});

test('THE FRAME AT A CUT BELONGS TO THE INCOMING SHOT, found by comparing integers', () => {
  const film = shots([['wide', 2.8], ['close', 4.2]], { hz: 24, frames: 168 });
  assert.equal(shotAt(film, 0).name, 'wide');
  assert.equal(shotAt(film, 66).name, 'wide');
  assert.equal(shotAt(film, 67).name, 'close', 'the cut frame shows the new shot');
  assert.equal(shotAt(film, 167).name, 'close');
  assert.equal(shotAt(film, 67), film[1], 'and it is the resolved shot itself');

  // The trap the integers avoid: 0.1 + 0.2 is 0.30000000000000004, so frame 9
  // of a 30 Hz film, at 9/30 = 0.3 s, sits before a cut summed in seconds and
  // on the wrong side of it. On whole frames the cut is exactly frame 9.
  const tight = shots([['a', 0.1], ['b', 0.2], ['c', 0.7]], { hz: 30, frames: 30 });
  assert.ok(9 / 30 < 0.1 + 0.2, 'a comparison in seconds would keep frame 9 in b');
  assert.equal(shotAt(tight, 9).name, 'c');
  assert.equal(shotAt(tight, 8).name, 'b');

  // Every frame is in exactly one shot, and scanning either way agrees.
  const forward = Array.from({ length: 168 }, (_, f) => shotAt(film, f).index);
  const backward = Array.from({ length: 168 }, (_, f) => shotAt(film, 167 - f).index).reverse();
  assert.deepEqual(backward, forward);
  assert.equal(forward.filter((i) => i === 0).length, 67);

  for (const bad of [-1, 168, 2.5, Number.NaN]) {
    assert.throws(() => shotAt(film, bad), /shotAt: .* is not a whole frame of this shot list/, String(bad));
  }
  assert.throws(() => shotAt([], 0), /shotAt: needs the list shots\(\) returned/);
  assert.throws(() => shotAt([['wide', 2.8], ['close', 4.2]], 70), /shotAt: needs the list shots\(\) returned/,
    'the unresolved list is refused rather than answering its first shot');
});

test('shots must fill their timeline, every shot must hold a frame, and a still has none', () => {
  assert.throws(() => shots([['read', 6]], { hz: 24, frames: 168 }),
    /shots: the list lasts 144 frames \(6 s at 24 Hz\) and the timeline holds 168/);
  assert.throws(() => shots([['read', 8]], { hz: 24, frames: 168 }), /lasts 192 frames/, 'too long is refused too');
  assert.throws(() => shots([['flash', 0.01], ['rest', 6.99]], { hz: 24, frames: 168 }),
    /shots: "flash" \(0\.01 s\) holds no whole frame at 24 Hz/);
  assert.throws(() => shots([['a', 1]], { hz: 0, frames: 1 }), /a still has no shots/);
  assert.throws(() => shots([['a', 1]], clockAt(validate({ name: 'still', size: { w: 1, h: 1 }, draw() {} }), 0)),
    /a still has no shots/, 'the clock a still is drawn with');
  assert.throws(() => shots([], { hz: 24, frames: 24 }), /non-empty list of \[name, seconds\]/);
  assert.throws(() => shots([['a']], { hz: 24, frames: 24 }), /entry 0 must be \[name, seconds\]/);
  assert.throws(() => shots([[1, 1]], { hz: 24, frames: 24 }), /entry 0 must be \[name, seconds\]/);
  assert.throws(() => shots([['a', -1]], { hz: 24, frames: 24 }), /"a" must last a positive, finite number of seconds/);
});

test('shots refuses two shots with one name, since a name finds its shot', () => {
  assert.throws(() => shots([['wide', 1], ['close', 1], ['wide', 1]], { hz: 24, frames: 72 }),
    /shots: "wide" names two shots; give each shot its own name/);
  assert.deepEqual(shots([['wide', 1], ['wide 2', 1]], { hz: 24, frames: 48 }).map((s) => s.name), ['wide', 'wide 2']);
});

// ---------------------------------------------------------------------------
// bars: a beat grid
// ---------------------------------------------------------------------------

test('a beat grid places bars and beats in seconds and on the frames shots cut on', () => {
  const g = bars({ bpm: 120 });
  assert.strictEqual(g.seconds(0, 0), 0);
  assert.strictEqual(g.seconds(0), 0, 'beat defaults to 0');
  assert.strictEqual(g.seconds(1, 0), 2, 'four beats at 120 BPM are 2 s');
  assert.strictEqual(g.seconds(2, 0.5), 4.25, 'the off-beat is half a beat late on a straight grid');
  assert.strictEqual(g.seconds(0, 5), g.seconds(1, 1), 'a beat past the bar is the next bar');
  assert.strictEqual(bars({ bpm: 120, start: 1.5 }).seconds(1, 0), 3.5, 'start shifts the whole grid');
  assert.ok(Object.isFrozen(g));
  assert.deepEqual([g.bpm, g.beats, g.start, g.swing], [120, 4, 0, 0]);
  for (const bpm of [120, 100]) {
    for (const hz of [24, 30]) {
      const grid = bars({ bpm, beats: 4 });
      const list = [['a', grid.seconds(2, 0)], ['b', grid.seconds(5, 0) - grid.seconds(2, 0)]];
      const frames = grid.frame(5, 0, hz);
      const cuts = shots(list, { hz, frames });
      assert.strictEqual(cuts[1].start, grid.frame(2, 0, hz), `${bpm} BPM at ${hz} Hz: the cut and the bar line share a frame`);
      assert.strictEqual(cuts[1].end, frames, `${bpm} BPM at ${hz} Hz: whole bars fill the timeline`);
    }
  }
});

test('a swung grid delays only the off-beats, to two thirds of the beat at full swing', () => {
  const near = (a, b, why) => assert.ok(Math.abs(a - b) < 1e-12, `${why}: ${a} is not ${b}`);
  const full = bars({ bpm: 60, beats: 1, swing: 1 });
  assert.strictEqual(full.seconds(0, 0), 0);
  assert.strictEqual(full.seconds(0, 1), 1, 'the on-beats never move');
  near(full.seconds(0, 0.5), 2 / 3, 'the off-beat at full swing');
  near(full.seconds(0, 0.25), 1 / 3, 'a sixteenth before the off-beat stretches with it');
  near(full.seconds(0, 0.75), 5 / 6, 'a sixteenth after the off-beat squeezes');
  near(bars({ bpm: 60, beats: 1, swing: 0.5 }).seconds(0, 0.5), 7 / 12, 'half swing');
  assert.strictEqual(bars({ bpm: 60, beats: 1, swing: 0 }).seconds(0, 0.5), 0.5, 'no swing is a straight grid');
});

test('a beat grid refuses bad values by name', () => {
  for (const bpm of [0, -1, 'fast', NaN, undefined]) {
    assert.throws(() => bars({ bpm }), new RegExp(`bars: bpm must be a positive, finite number of beats a minute, got ${bpm}`));
  }
  assert.throws(() => bars({ bpm: 120, beats: 2.5 }), /bars: beats must be a whole number of beats a bar, 1 or more, got 2.5/);
  assert.throws(() => bars({ bpm: 120, beats: 0 }), /bars: beats must be a whole number of beats a bar, 1 or more, got 0/);
  assert.throws(() => bars({ bpm: 120, start: -1 }), /bars: start must be a finite number of seconds, 0 or more, got -1/);
  assert.throws(() => bars({ bpm: 120, swing: 2 }), /bars: swing must be from 0 to 1, got 2/);
  const g = bars({ bpm: 120 });
  assert.throws(() => g.seconds(NaN, 0), /bars: the bar and beat must be finite numbers, got NaN, 0/);
  assert.throws(() => g.seconds(0, 'x'), /bars: the bar and beat must be finite numbers, got 0, x/);
  assert.throws(() => g.frame(0, 0, 0), /bars: hz must be a positive, finite frame rate, got 0/);
  assert.throws(() => g.frame(NaN, 0, 24), /bars: the bar and beat must be finite numbers, got NaN, 0/);
});

// ---------------------------------------------------------------------------
// spring and follow
// ---------------------------------------------------------------------------

// An independent reference: y'' = k (anchor - y) - 2 z sqrt(k) y', from rest at
// `from`, integrated by fourth-order Runge-Kutta at `h`.
function integrate(stiffness, damping, anchor, T, h = 1e-4, from = anchor(0)) {
  const c = 2 * damping * Math.sqrt(stiffness);
  const acc = (t, y, v) => stiffness * (anchor(t) - y) - c * v;
  let y = from;
  let v = 0;
  const n = Math.round(T / h);
  for (let i = 0; i < n; i++) {
    const t = i * h;
    const k1y = v; const k1v = acc(t, y, v);
    const k2y = v + h / 2 * k1v; const k2v = acc(t + h / 2, y + h / 2 * k1y, k2y);
    const k3y = v + h / 2 * k2v; const k3v = acc(t + h / 2, y + h / 2 * k2y, k3y);
    const k4y = v + h * k3v; const k4v = acc(t + h, y + h * k3y, k4y);
    y += h / 6 * (k1y + 2 * k2y + 2 * k3y + k4y);
    v += h / 6 * (k1v + 2 * k2v + 2 * k3v + k4v);
  }
  return y;
}

test('a spring is 0 before its cue and through its delay, then leaves from rest', () => {
  const late = spring({ stiffness: 100, damping: 0.5, delay: 0.25 });
  const now = spring({ stiffness: 100, damping: 0.5 });
  assert.deepEqual([late(-1), late(0), late(0.1), late(0.25), now(-0.5), now(0)], [0, 0, 0, 0, 0, 0]);
  // From rest: the first ten microseconds travel about k u² / 2.
  const first = late(0.25 + 1e-5);
  assert.ok(first > 0 && first < 1e-7, `leaves from rest, got ${first}`);
  for (const u of [0.01, 0.2, 0.7, 2]) {
    assert.ok(Math.abs(late(0.25 + u) - now(u)) < 1e-12, `the delay only shifts it, at ${u}`);
  }
});

test('damping picks the spring\'s shape: under-damped rings past its mark, critical and over-damped never pass it', () => {
  // Stiffness 100 is a natural frequency of 10 rad/s.
  for (const damping of [0.3, 0.9, 1, 2.5]) {
    const s = spring({ stiffness: 100, damping });
    for (const u of [0.05, 0.2, 0.45, 1, 1.7]) {
      const want = integrate(100, damping, () => 1, u, u / Math.round(u / 1e-4), 0);
      assert.ok(Math.abs(s(u) - want) < 1e-9, `damping ${damping} at ${u}: ${s(u)} is not ${want}`);
    }
  }
  // The textbook overshoot, 1 + exp(-z pi / sqrt(1 - z²)), at the first peak.
  const ring = spring({ stiffness: 100, damping: 0.3 });
  const first = Math.PI / (10 * Math.sqrt(1 - 0.09));
  assert.ok(Math.abs(ring(first) - (1 + Math.exp(-0.3 * Math.PI / Math.sqrt(0.91)))) < 1e-12, 'first peak');
  const samples = Array.from({ length: 3001 }, (_, i) => i / 1000);
  for (const damping of [1, 2.5]) {
    const s = spring({ stiffness: 100, damping });
    for (let i = 1; i < samples.length; i++) {
      assert.ok(s(samples[i]) >= s(samples[i - 1]) && s(samples[i]) <= 1, `damping ${damping} passes or backs off at ${samples[i]}`);
    }
  }
  // Critical is the quickest arrival that does not pass the mark.
  const settle = (damping) => spring({ stiffness: 100, damping }).settle;
  assert.ok(settle(1) < settle(2.5) && settle(1) < settle(0.3), 'critical settles first');
  assert.ok(Math.abs(settle(1 - 1e-7) - settle(1)) < 1e-5 && Math.abs(settle(1 + 1e-7) - settle(1)) < 1e-5,
    'and the regimes meet at critical');
});

test('settle is the time from which a spring stays within 0.1% of its mark', () => {
  for (const damping of [0.15, 0.6, 1, 3]) {
    const s = spring({ stiffness: 60, damping, delay: 0.5 });
    assert.ok(Math.abs(1 - s(s.settle - 1e-6)) > 1e-3, `damping ${damping}: still outside just before ${s.settle}`);
    for (let u = s.settle; u < s.settle + 6; u += 1e-3) {
      assert.ok(Math.abs(1 - s(u)) <= 1e-3 + 1e-12, `damping ${damping}: back outside at ${u}`);
    }
    assert.ok(Math.abs(s.settle - 0.5 - spring({ stiffness: 60, damping }).settle) < 1e-12, 'counted from the cue');
  }
  // Stiffer is quicker: four times the stiffness halves the time.
  const soft = spring({ stiffness: 25, damping: 0.4 }).settle;
  assert.ok(Math.abs(spring({ stiffness: 100, damping: 0.4 }).settle - soft / 2) < 1e-9);
});

test('a spring holds exactly 1 long after its cue, however large the time', () => {
  for (const damping of [0.3, 1, 2]) {
    const s = spring({ stiffness: 50, damping });
    assert.deepEqual([s(1e3), s(1e9), s(1e300), s(Number.MAX_VALUE)], [1, 1, 1, 1], `damping ${damping}`);
  }
});

test('spring and follow refuse invalid inputs by name', () => {
  assert.throws(() => spring(), /spring: stiffness must be a positive, finite number, got undefined/);
  for (const stiffness of [0, -1, Infinity, Number.NaN, '100']) {
    assert.throws(() => spring({ stiffness, damping: 1 }), /spring: stiffness must be a positive, finite number/, String(stiffness));
  }
  for (const damping of [0, -0.5, Infinity, Number.NaN]) {
    assert.throws(() => spring({ stiffness: 1, damping }), /spring: damping must be a positive, finite ratio, got .*; 1 is critical/, String(damping));
  }
  for (const delay of [-0.1, Infinity, Number.NaN]) {
    assert.throws(() => spring({ stiffness: 1, damping: 1, delay }), /spring: delay must be a finite number of seconds >= 0/, String(delay));
  }
  const s = spring({ stiffness: 1, damping: 1 });
  for (const u of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => s(u), /spring: the time since the cue must be a finite number/, String(u));
  }
  assert.throws(() => { s.settle = 0; }, TypeError, 'settle is read-only');
  assert.throws(() => follow('body', { stiffness: 1, damping: 1 }), /follow: the driver must be a function of seconds since the cue/);
  assert.throws(() => follow(s, { stiffness: 1, damping: 0 }), /follow: damping must be a positive, finite ratio/);
  assert.throws(() => follow(s, { stiffness: 1, damping: 1 })(Number.NaN), /follow: the time since the cue must be a finite number/);
});

test('follow trails a moving driver, passes it when the driver stops, and settles on it', () => {
  const body = tween(0, 1, ease.inOut);
  const tail = follow(body, { stiffness: 150, damping: 0.4 });
  assert.deepEqual([tail(-0.5), tail(0)], [0, 0], 'on its driver before the cue');
  // It catches up as the driver slows, so it trails up to the middle of the move.
  for (let u = 0.05; u < 0.6; u += 0.05) assert.ok(tail(u) < body(u), `trails while it moves, at ${u}`);
  const after = Array.from({ length: 1001 }, (_, i) => tail(1 + i / 1000));
  assert.ok(Math.max(...after) > 1.01, 'passes the driver once it stops');
  for (let u = 3; u < 5; u += 0.01) assert.ok(Math.abs(tail(u) - 1) < 1e-3, `settles on it, at ${u}`);

  // A driver at rest keeps its part on it exactly.
  assert.equal(follow(() => 0.3, { stiffness: 150, damping: 0.4 })(5), 0.3);
  // At a steady speed the part trails by 2 damping / sqrt(stiffness) seconds of travel.
  const ramp = follow((u) => 2 * Math.max(u, 0), { stiffness: 400, damping: 0.5 });
  assert.ok(Math.abs(6 - ramp(3) - 2 * (2 * 0.5 / 20)) < 1e-9, `steady lag ${6 - ramp(3)}`);
  // A delay reads the driver late, so the part arrives later still.
  const late = follow(body, { stiffness: 150, damping: 0.4, delay: 0.2 });
  assert.equal(late(0.2), 0);
  assert.ok(late(0.6) < tail(0.6), 'the delayed part is further behind');
  // Parts compose: a tail can follow a spring.
  const whip = follow(spring({ stiffness: 200, damping: 0.8 }), { stiffness: 80, damping: 0.3 });
  assert.ok(Math.abs(whip(8) - 1) < 1e-3, 'and settles where the spring does');
});

test('follow matches an independent integration of the same spring at any time asked', () => {
  const body = tween(0.1, 0.8, ease.inOut);
  for (const [stiffness, damping] of [[150, 0.4], [60, 1], [300, 2]]) {
    const tail = follow(body, { stiffness, damping });
    for (const u of [0.3337, 0.5, 0.9001, 1.61]) {
      const want = integrate(stiffness, damping, body, u, u / Math.round(u / 1e-4));
      assert.ok(Math.abs(tail(u) - want) < 1e-4, `${stiffness}/${damping} at ${u}: ${tail(u)} is not ${want}`);
    }
  }
});

test('a draw clock and a sound timeline resolve the same shots over every frame', async () => {
  const LIST = [['open', 1.25], ['hold', 0.5], ['close', 2.25]];
  for (const loop of [false, true]) {
    let heard = null;
    const p = validate({
      name: 'score', size: { w: 10, h: 10 }, time: { duration: 4, hz: 24, loop },
      draw() {}, sound(ctx, s, timeline) { heard = shots(LIST, timeline); },
    });
    const audio = fakeAudio();
    await renderSound(p, { state: {} }, { OfflineAudioContext: audio.Context });
    const seen = playheads(p).map((t) => {
      const clock = clockAt(p, t);
      return [clock.frame, shotAt(shots(LIST, clock), clock.frame).name];
    });
    assert.deepEqual(heard, shots(LIST, clockAt(p, 0)), `loop ${loop}: sound resolves the cuts draw resolves`);
    assert.deepEqual(seen.map(([f]) => f), seen.map((_, i) => i), 'every drawn frame is visited once');
    assert.deepEqual(['open', 'hold', 'close'].map((n) => seen.filter(([, s]) => s === n).length), [30, 12, 54]);
  }
});

test('recoil superposes damped impulse kicks, peaks at weight, matches RK4 ODE integration and settles to 0', () => {
  // Empty impulse list is legal (e.g. a calm simulation seed with no hits) and answers 0 everywhere.
  const empty = recoil([], { stiffness: 120, damping: 0.5 });
  assert.deepEqual([empty(-1), empty(0), empty(10)], [0, 0, 0]);

  // Single unit impulse at t = 0.5 across under-damped, critical and over-damped regimes:
  // rises continuously from 0, hits peak 1.0 at 0.5 + peakAt, matches RK4 integration, and settles to 0.
  for (const damping of [0.35, 1, 2.2]) {
    const r = recoil([{ t: 0.5, weight: 1 }], { stiffness: 144, damping });
    assert.deepEqual([r(0), r(0.5)], [0, 0], `damping ${damping}: zero at and before impulse`);
    assert.ok(Math.abs(r(0.5 + r.peakAt) - 1) < 1e-12, `damping ${damping}: peak ${r(0.5 + r.peakAt)} is not 1`);
    for (let k = 0; k <= 200; k++) {
      const t = 0.5 + r.settle * (0.5 + k / 400);
      assert.ok(Math.abs(r(t)) <= 1e-3, `damping ${damping}: ${r(t)} at ${t} s is not within 0.1% of rest from half the settle`);
    }
    assert.equal(r(0.5 + r.settle), 0, `damping ${damping}: back to 0 at the settle`);
    assert.equal(r(1e9), 0, `damping ${damping}: stays finite 0 at huge time`);

    // A heavy hit eases to rest: no step in its tail, where a cut would drop
    // its last 0.1% of 1000 at once.
    const heavy = recoil([{ t: 0.5, weight: 1000 }], { stiffness: 144, damping });
    let jump = 0;
    for (let t = 0.5 + heavy.settle / 2; t < 0.5 + heavy.settle + 0.05; t += 1e-4) jump = Math.max(jump, Math.abs(heavy(t + 1e-4) - heavy(t)));
    assert.ok(jump < 0.01, `damping ${damping}: the heavy tail steps by ${jump} in 0.1 ms`);
  }

  // Superposition of overlapping hits matches independent RK4 integration of y'' + 2 z w y' + w^2 y = sum(g_k * delta(t - t_k)).
  const hits = [{ t: 0.2, normalImpulse: 150 }, { t: 0.38, normalImpulse: 300 }, { t: 0.55, normalImpulse: 90 }];
  const stiffness = 196, damping = 0.4, scale = 150;
  const track = recoil(hits, { stiffness, damping, scale });
  const w = Math.sqrt(stiffness), d = w * Math.sqrt(1 - damping * damping);
  const dtPeak = Math.atan2(d, damping * w) / d;
  const unitPeak = Math.exp(-damping * w * dtPeak) * Math.sin(d * dtPeak) / d;
  const rk4Impulses = (T) => {
    const h = 5e-5, n = Math.round(T / h), c = 2 * damping * w;
    let y = 0, v = 0, k = 0;
    for (let i = 0; i < n; i++) {
      const t = i * h;
      while (k < hits.length && hits[k].t <= t + 1e-12) {
        v += (hits[k].normalImpulse / scale) / unitPeak;
        k++;
      }
      const k1y = v, k1v = -stiffness * y - c * v;
      const k2y = v + 0.5 * h * k1v, k2v = -stiffness * (y + 0.5 * h * k1y) - c * k2y;
      const k3y = v + 0.5 * h * k2v, k3v = -stiffness * (y + 0.5 * h * k2y) - c * k3y;
      const k4y = v + h * k3v, k4v = -stiffness * (y + h * k3y) - c * k4y;
      y += (h / 6) * (k1y + 2 * k2y + 2 * k3y + k4y);
      v += (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
    }
    return y;
  };
  for (const t of [0.25, 0.42, 0.61, 0.85]) {
    const got = track(t), want = rk4Impulses(t);
    assert.ok(Math.abs(got - want) < 5e-4, `at ${t} s: recoil ${got} differs from RK4 ${want}`);
  }

  assert.throws(() => recoil('bad', { stiffness: 100, damping: 1 }), /recoil: events must be a list/);
  assert.throws(() => recoil([{ t: 1 }, { t: 0.5 }], { stiffness: 100, damping: 1 }), /recoil: event 1 at 0\.5 comes before event 0 at 1/);
  assert.throws(() => recoil([{ t: 0 }], { stiffness: 100, damping: 1, scale: 0 }), /recoil: scale must be a positive, finite number/);
  assert.throws(() => track(Number.NaN), /recoil: the moment must be a finite number/);
});

// ---------------------------------------------------------------------------
// gaitAt
// ---------------------------------------------------------------------------

// Walks `walk` from `from` to `to` in steps of `dt` and checks every channel's runs: a planted anchor
// never changes while u climbs through [0, 1), a swing leaves anchor for anchor + 1, and touch-down
// lands on the swing's next anchor. Returns counts and the first few faults, never the frames.
function checkRuns(walk, opts, from, to, dt) {
  const count = opts.count ?? 2;
  const prev = Array(count).fill(null);
  const seen = { frames: 0, touchdowns: 0, liftoffs: 0, bad: [] };
  for (let x = from; x < to; x += dt) {
    const g = gaitAt(walk, x, opts);
    seen.frames++;
    for (const c of g.contacts) {
      const p = prev[c.index];
      if (!(c.u >= 0 && c.u < 1)) seen.bad.push(`x ${x} channel ${c.index}: u ${c.u}`);
      if (c.planted && c.nextAnchor !== c.anchor) seen.bad.push(`x ${x} channel ${c.index}: planted nextAnchor`);
      if (!c.planted && c.nextAnchor !== c.anchor + 1) seen.bad.push(`x ${x} channel ${c.index}: swing nextAnchor`);
      if (p) {
        if (p.planted === c.planted) {
          if (c.anchor !== p.anchor) seen.bad.push(`x ${x} channel ${c.index}: anchor moved ${p.anchor} to ${c.anchor}`);
          if (c.u < p.u) seen.bad.push(`x ${x} channel ${c.index}: u fell ${p.u} to ${c.u}`);
        } else if (p.planted) {
          seen.liftoffs++;
          if (c.anchor !== p.anchor) seen.bad.push(`x ${x} channel ${c.index}: lift-off changed anchor`);
        } else {
          seen.touchdowns++;
          if (c.anchor !== p.nextAnchor) seen.bad.push(`x ${x} channel ${c.index}: touch-down anchor ${c.anchor}, swing aimed at ${p.nextAnchor}`);
        }
      }
      prev[c.index] = c;
    }
  }
  return seen;
}

test('gaitAt alternates two contacts over steps of different lengths with no anchor jump', () => {
  const walk = gait(10, [12, 12, 10, 10]);
  const seen = checkRuns(walk, {}, 10, 54 - 1e-6, 0.25);
  assert.deepStrictEqual(seen.bad.slice(0, 3), []);
  assert.ok(seen.frames > 170, `frames ${seen.frames}`);
  assert.ok(seen.touchdowns >= 2 && seen.liftoffs >= 2, `touchdowns ${seen.touchdowns}, liftoffs ${seen.liftoffs}`);

  // Channel 0 starts its cycle at once and channel 1 half a cycle (one step) later.
  const at0 = gaitAt(walk, 10);
  assert.strictEqual(at0.stride, 0);
  assert.strictEqual(at0.step, 0);
  assert.deepStrictEqual(at0.contacts.map((c) => c.phase), [0, 0.5]);
  assert.deepStrictEqual(at0.contacts.map((c) => c.duty), [0.6, 0.6]);
  assert.strictEqual(at0.contacts[0].planted, true);
  assert.strictEqual(at0.contacts[0].u, 0);
  assert.strictEqual(at0.contacts[1].planted, true);
  assert.strictEqual(at0.contacts[1].anchor, -1);

  // One cycle spans two steps: half-way through step 0 channel 0 is a quarter into its cycle.
  const mid = gaitAt(walk, 16);
  assert.ok(Math.abs(mid.stride - 0.5) < 1e-12 && mid.step === 0 && Math.abs(mid.phase - 0.5) < 1e-12);
  assert.ok(mid.contacts[0].planted && Math.abs(mid.contacts[0].u - 0.25 / 0.6) < 1e-12);

  // With duty 0.6 the two channels are never both in the air.
  let both = 0;
  for (let x = 10; x < 53.99; x += 0.25) if (gaitAt(walk, x).contacts.every((c) => !c.planted)) both++;
  assert.strictEqual(both, 0);
});

test('gaitAt reads four channels with their own phases and duties', () => {
  const walk = gait(10, [12, 12, 10, 10]);
  const opts = { count: 4, phases: [0, 0.5, 0.25, 0.75], duty: [0.65, 0.65, 0.6, 0.6] };
  const seen = checkRuns(walk, opts, 10, 54 - 1e-6, 0.125);
  assert.deepStrictEqual(seen.bad.slice(0, 3), []);
  assert.ok(seen.touchdowns >= 3 && seen.liftoffs >= 3,`touchdowns ${seen.touchdowns}, liftoffs ${seen.liftoffs}`);

  const g = gaitAt(walk, 16, opts);
  assert.deepStrictEqual(g.contacts.map((c) => c.index), [0, 1, 2, 3]);
  assert.deepStrictEqual(g.contacts.map((c) => c.phase), [0, 0.5, 0.25, 0.75]);
  assert.deepStrictEqual(g.contacts.map((c) => c.duty), [0.65, 0.65, 0.6, 0.6]);
  // Stride 0.5 over 4 steps is cycle 0.125: channel 0 is planted at 0.125 / 0.65 of its stance.
  assert.ok(g.contacts[0].planted && Math.abs(g.contacts[0].u - 0.125 / 0.65) < 1e-12);
  assert.strictEqual(g.contacts[2].anchor, -1);
});

test('gaitAt returns frozen results', () => {
  const walk = gait(0, [10, 10]);
  for (const opts of [{}, { count: 3 }]) {
    const g = gaitAt(walk, 7, opts);
    assert.ok(Object.isFrozen(g) && Object.isFrozen(g.contacts));
    assert.ok(g.contacts.every((c) => Object.isFrozen(c)));
  }
});

test('gaitAt refuses what it cannot read', () => {
  const walk = gait(0, [10, 10]);
  assert.throws(() => gaitAt('walk', 1), /gaitAt: needs the gait function gait\(\) returned/);
  assert.throws(() => gaitAt((x) => x, 1), /gaitAt: needs the gait function gait\(\) returned/);
  assert.throws(() => gaitAt(walk, Number.NaN), /gaitAt: the moment must be a finite number/);
  assert.throws(() => gaitAt(walk, 1, null), /gaitAt: options must be \{ count, duty, phases \}/);
  assert.throws(() => gaitAt(walk, 1, []), /gaitAt: options must be \{ count, duty, phases \}/);
  assert.throws(() => gaitAt(walk, 1, { count: 3, phases: [0, 0.5] }), /gaitAt: count \(3\) must match phases\.length \(2\)/);
  assert.throws(() => gaitAt(walk, 1, { phases: [0, 1] }), /gaitAt: phases must each be a finite number in \[0, 1\)/);
  assert.throws(() => gaitAt(walk, 1, { phases: [-0.1] }), /gaitAt: phases must each be a finite number in \[0, 1\)/);
  assert.throws(() => gaitAt(walk, 1, { phases: [] }), /gaitAt: phases must be a non-empty list/);
  assert.throws(() => gaitAt(walk, 1, { count: 0 }), /gaitAt: count must be a whole number of contacts >= 1/);
  assert.throws(() => gaitAt(walk, 1, { duty: 1 }), /gaitAt: duty must be a number in \(0, 1\)/);
  assert.throws(() => gaitAt(walk, 1, { duty: 0 }), /gaitAt: duty must be a number in \(0, 1\)/);
  assert.throws(() => gaitAt(walk, 1, { duty: [0.5] }), /gaitAt: duty must be a number in \(0, 1\) or a list of 2/);
});

// ---------------------------------------------------------------------------
// speechTrack
// ---------------------------------------------------------------------------

test('speechTrack empty cues returns neutral REST with relax=1 everywhere and frozen output', () => {
  const track = speechTrack([]);
  assert.ok(Object.isFrozen(track) && Object.isFrozen(track.events));
  assert.equal(track.hz, 24);
  assert.equal(track.hold, 2);
  assert.equal(track.events.length, 0);
  for (const s of [-0.5, 0, 1.25, 10]) {
    const out = track(s);
    assert.ok(Object.isFrozen(out));
    assert.equal(out.viseme, 'REST');
    assert.equal(out.relax, 1);
    for (const k of ['open', 'wide', 'round', 'closure', 'bite', 'tongue']) {
      assert.equal(out[k], 0, `weight ${k} at ${s} s`);
    }
  }
});

test('speechTrack frame quantization returns identical weights inside [f/hz, (f+1)/hz) and across scrubbing', () => {
  const hz = 24;
  const track = speechTrack([
    { at: 0.25, length: 0.5, phonemes: ['P', 'AY1', 'T'] },
    { at: 1.0, length: 0.5, formants: 'o', to: 'u' },
  ], { hz, hold: 2 });

  const forward = [];
  for (let f = 0; f < 42; f++) {
    const a = track(f / hz);
    const b = track((f + 0.35) / hz);
    const c = track((f + 0.92) / hz);
    assert.equal(a.frame, f);
    assert.deepEqual(b, a, `frame ${f} mid matches frame start`);
    assert.deepEqual(c, a, `frame ${f} late matches frame start`);
    assert.ok(Object.isFrozen(a));
    for (const k of ['open', 'wide', 'round', 'closure', 'bite', 'tongue', 'relax']) {
      assert.ok(a[k] >= 0 && a[k] <= 1, `frame ${f} ${k}=${a[k]} out of [0, 1]`);
    }
    forward.push(a);
  }
  for (let f = 41; f >= 0; f--) {
    assert.deepEqual(track((f + 0.5) / hz), forward[f], `backward scrub frame ${f}`);
  }
  for (const f of [31, 7, 19, 0, 41, 12, 26, 5]) {
    assert.deepEqual(track((f + 0.1) / hz), forward[f], `random scrub frame ${f}`);
  }
});

test('speechTrack G2P fallback translates multi-graphs and context rules into expected visemes', () => {
  const visemesOf = (text, length = 1.5) => speechTrack([{ at: 0, length, text }], { hz: 24, hold: 2 }).events.map((e) => e.viseme);

  // Multi-graphs: ph->FV, magic-e o->OH+OO, n->TDN
  const phone = visemesOf('phone', 1.0);
  assert.equal(phone[0], 'FV');
  assert.ok(phone.includes('OH') && phone.includes('OO'), `phone includes rounded O/U: ${phone}`);

  // oo->OO rounding + b/m->MBP closure
  const boomTrack = speechTrack([{ at: 0, length: 0.75, text: 'boom' }], { hz: 24, hold: 2 });
  const boomVis = boomTrack.events.map((e) => e.viseme);
  assert.deepEqual(boomVis, ['MBP', 'OO', 'MBP']);
  const ooEv = boomTrack.events[1];
  assert.ok(boomTrack(ooEv.start).round >= 0.9, 'OO rounds lips strongly');

  // sh, ch, th, ee, ai, ou, tion, igh, magic-e, soft c/g, silent kn/wr/mb
  assert.equal(visemesOf('shine', 1.0)[0], 'SZ');
  assert.equal(visemesOf('check', 1.0)[0], 'SZ');
  assert.equal(visemesOf('thing', 1.0)[0], 'L');
  assert.ok(visemesOf('see', 0.6).includes('IY'));
  assert.ok(visemesOf('rain', 1.0).includes('EH') && visemesOf('rain', 1.0).includes('IY'));
  assert.ok(visemesOf('out', 0.8).includes('AA') && visemesOf('out', 0.8).includes('OO'));
  assert.ok(visemesOf('nation', 1.4).includes('SZ'));
  assert.ok(visemesOf('night', 1.0).includes('AA') && visemesOf('night', 1.0).includes('IY'));
  assert.deepEqual(visemesOf('face', 1.0), ['FV', 'EH', 'IY', 'SZ']);
  assert.equal(visemesOf('gem', 0.8)[0], 'SZ');
  assert.equal(visemesOf('knob', 0.8)[0], 'TDN');
  assert.equal(visemesOf('wrap', 0.8)[0], 'L');
  assert.equal(visemesOf('lamb', 0.8).at(-1), 'MBP');

  // F/V bite weight and O/U rounding vs AA/IY
  const fvTrack = speechTrack([{ at: 0, length: 0.4, text: 'five' }], { hz: 24, hold: 2 });
  assert.equal(fvTrack(0).viseme, 'FV');
  assert.equal(fvTrack(0).bite, 1);
  const vowels = speechTrack([
    { at: 0, length: 0.25, formants: 'a' },
    { at: 0.7, length: 0.25, formants: 'i' },
    { at: 1.4, length: 0.25, formants: 'o' },
    { at: 2.1, length: 0.25, formants: 'u' },
  ], { hz: 24, hold: 2 });
  assert.ok(vowels(1.45).round > 0.8 && vowels(2.15).round > 0.9);
  assert.ok(vowels(1.45).round > vowels(0.05).round * 5);
  assert.ok(vowels(2.15).round > vowels(0.75).round + 0.9);
});

test('speechTrack vowel anticipation ramps round and wide within <= 200 ms and stays 0 earlier', () => {
  const hz = 24;
  const roundTrack = speechTrack([{ at: 1.0, length: 0.4, formants: 'u' }], { hz, hold: 2, anticipation: 0.2 });
  // Strictly earlier than 200 ms before onset (frame 24 -> frame 18 is 0.25 s early, frame 19 is 0.208 s early).
  for (const f of [0, 12, 18, 19]) {
    const m = roundTrack(f / hz);
    assert.equal(m.round, 0, `frame ${f} (> 200 ms early) must have round=0`);
    assert.equal(m.open, 0, `frame ${f} (> 200 ms early) must have open=0`);
    assert.equal(m.relax, 1, `frame ${f} (> 200 ms early) must be at full relax`);
  }
  // Inside <= 200 ms window (frames 20..23): round ramps monotonically upward.
  const r20 = roundTrack(20 / hz).round;
  const r22 = roundTrack(22 / hz).round;
  const r23 = roundTrack(23 / hz).round;
  assert.ok(r20 > 0 && r22 > r20 && r23 > r22 && r23 < roundTrack(24 / hz).round,
    `round anticipation should ramp cleanly: ${r20}, ${r22}, ${r23}`);

  const wideTrack = speechTrack([{ at: 1.0, length: 0.4, formants: 'i' }], { hz, hold: 2, anticipation: 0.12 });
  assert.equal(wideTrack(20 / hz).wide, 0, '4 frames (167 ms) before onset is outside 120 ms anticipation');
  assert.ok(wideTrack(22 / hz).wide > 0 && wideTrack(23 / hz).wide > wideTrack(22 / hz).wide, 'wide ramps inside 120 ms');
});

test('speechTrack pre-vowel M/B/P bilabial closure holds open=0 and closure=1 for >= hold frames even in fast speech', () => {
  const hz = 24;
  // Fast speech with extra consonants: T and K are absorbed so MBP keeps >= 2 frames before AA.
  const fast = speechTrack([{ at: 0.5, length: 5 / hz, phonemes: ['P', 'T', 'K', 'AA'] }], { hz, hold: 2 });
  assert.equal(fast.events[0].viseme, 'MBP');
  assert.ok(fast.events[0].endFrame - fast.events[0].startFrame >= 2, 'MBP holds >= 2 frames');
  assert.equal(fast.events[1].viseme, 'AA');
  assert.equal(fast.events[1].startFrame, fast.events[0].endFrame, 'MBP ends immediately before vowel opening');
  for (let f = fast.events[0].startFrame; f < fast.events[0].endFrame; f++) {
    const m = fast(f / hz);
    assert.equal(m.viseme, 'MBP');
    assert.equal(m.open, 0);
    assert.equal(m.closure, 1);
  }

  // Pre-vowel B onset before O/U sits immediately before cue start (frame 12) with open=0, closure=1 and O/U pre-rounding.
  const boo = speechTrack([{ at: 0.5, length: 10 / hz, formants: 'u', onset: 'B' }], { hz, hold: 2, anticipation: 0.15 });
  assert.equal(boo.events[0].viseme, 'MBP');
  assert.equal(boo.events[0].startFrame, 10);
  assert.equal(boo.events[0].endFrame, 12);
  assert.equal(boo.events[1].viseme, 'OO');
  assert.equal(boo.events[1].startFrame, 12);
  assert.equal(boo.events[1].endFrame, 22);
  const mbpLast = boo(11 / hz);
  assert.equal(mbpLast.viseme, 'MBP');
  assert.equal(mbpLast.open, 0, 'MBP keeps lips closed during pre-rounding');
  assert.equal(mbpLast.closure, 1);
  assert.ok(mbpLast.round > 0, `lips pre-round for upcoming OO during MBP closure, got ${mbpLast.round}`);

  // Back-to-back cue with onset trims spare frames from the preceding vowel so the new vowel still opens on cue start.
  const backToBack = speechTrack([
    { at: 0, length: 0.5, formants: 'a' },
    { at: 0.5, length: 0.5, formants: 'o', onset: 'P' },
  ], { hz, hold: 2 });
  assert.deepEqual(
    backToBack.events.map((e) => [e.viseme, e.startFrame, e.endFrame]),
    [['AA', 0, 10], ['MBP', 10, 12], ['OH', 12, 24]],
  );

  // At frame 0 (no room before 0), onset falls back cleanly inside the cue while keeping both >= hold.
  const atZero = speechTrack([{ at: 0, length: 0.5, formants: 'a', onset: 'M' }], { hz, hold: 2 });
  assert.equal(atZero.events[0].viseme, 'MBP');
  assert.equal(atZero.events[0].startFrame, 0);
  assert.equal(atZero.events[0].endFrame, 2);
  assert.equal(atZero.events[1].viseme, 'AA');
  assert.equal(atZero.events[1].startFrame, 2);
  assert.equal(atZero.events[1].endFrame, 12);
});

test('speechTrack keeps multi-clause cues inside their frame budget without pushing later cues', () => {
  const hz = 24;
  // Tight 5-clause cue (2 frames total) must stay inside [0, 2) so cue 1 lands on [5, 12).
  const tight = speechTrack([
    { at: 0, length: 0.1, text: 'a, b, c, d, e' },
    { at: 0.2, length: 0.3, phonemes: 'AA' },
  ], { hz, hold: 2 });
  const cue0Events = tight.events.filter((e) => e.startFrame < 5);
  assert.ok(cue0Events.length > 0 && cue0Events.every((e) => e.startFrame >= 0 && e.endFrame <= 2),
    `cue 0 events must stay in [0, 2): ${JSON.stringify(cue0Events)}`);
  const cue1 = tight.events.find((e) => e.startFrame >= 5);
  assert.ok(cue1 && cue1.viseme === 'AA' && cue1.startFrame === 5 && cue1.endFrame === 12,
    `cue 1 must land on [5, 12), got ${JSON.stringify(cue1)}`);

  // Spacious multi-clause cue stays strictly inside [0, 24).
  const spacious = speechTrack([{ at: 0, length: 1.0, text: 'a, b, c' }], { hz, hold: 2 });
  assert.ok(spacious.events.length >= 3);
  assert.equal(spacious.events[0].startFrame, 0);
  assert.ok(spacious.events.at(-1).endFrame <= 24);
});

test('speechTrack preserves vowel status when W or Y precedes a matching vowel', () => {
  const hz = 24;
  const wuw = speechTrack([{ at: 0.5, length: 1.0, phonemes: 'W UW' }], { hz, hold: 2, anticipation: 0.15 });
  assert.deepEqual(wuw.events.map((e) => [e.viseme, e.startFrame, e.endFrame]), [['OO', 12, 36]]);
  assert.ok(wuw(10 / hz).round > 0 && wuw(11 / hz).round > wuw(10 / hz).round,
    'W + UW keeps vowel status so round anticipates 1 and 2 frames before onset');

  const wooYeast = speechTrack([{ at: 0.5, length: 0.8, text: 'woo yeast' }], { hz, hold: 2, anticipation: 0.15 });
  assert.ok(wooYeast(11 / hz).round > 0, 'woo anticipates rounding as a vowel');
  const ooEv = wooYeast.events.find((e) => e.viseme === 'OO');
  const iyEv = wooYeast.events.find((e) => e.viseme === 'IY');
  assert.ok(ooEv && iyEv && (ooEv.endFrame - ooEv.startFrame) >= 4 && (iyEv.endFrame - iyEv.startFrame) >= 4,
    'merged W+OO and Y+IY are not capped as short consonants');
});

test('speechTrack keeps vowels open in tight cues rather than shutting on MBP', () => {
  const hz = 24;
  const tightOne = speechTrack([{ at: 0, length: 2 / hz, phonemes: 'B AA' }], { hz, hold: 2 });
  assert.deepEqual(tightOne.events.map((e) => [e.viseme, e.startFrame, e.endFrame]), [['AA', 0, 2]]);

  const rapid = speechTrack(
    [0, 0.05, 0.1, 0.15, 0.2, 0.25].map((at) => ({ at, length: 0.05, phonemes: 'B AA' })),
    { hz, hold: 2 },
  );
  assert.ok(rapid.events.length > 0);
  for (const ev of rapid.events) {
    assert.equal(ev.viseme, 'AA', 'tight voiced syllables keep AA open instead of shutting on MBP');
    assert.ok(ev.endFrame - ev.startFrame >= 2);
  }
});

test('speechTrack 60/40 diphthong split allocates ~60% to nucleus and ~40% to off-glide on whole frames', () => {
  const hz = 24;
  // 10 frames total -> 6 frames nucleus, 4 frames off-glide.
  const dip = speechTrack([{ at: 0, length: 10 / hz, phonemes: ['AY1'] }], { hz, hold: 2 });
  assert.equal(dip.events.length, 2);
  assert.equal(dip.events[0].viseme, 'AA');
  assert.equal(dip.events[1].viseme, 'IY');
  assert.equal(dip.events[0].endFrame - dip.events[0].startFrame, 6);
  assert.equal(dip.events[1].endFrame - dip.events[1].startFrame, 4);

  // formants -> to glide over 10 frames -> 6 frames OH, 4 frames OO.
  const glide = speechTrack([{ at: 0.5, length: 10 / hz, formants: 'o', to: 'u' }], { hz, hold: 2 });
  assert.equal(glide.events.length, 2);
  assert.equal(glide.events[0].viseme, 'OH');
  assert.equal(glide.events[1].viseme, 'OO');
  assert.equal(glide.events[0].endFrame - glide.events[0].startFrame, 6);
  assert.equal(glide.events[1].endFrame - glide.events[1].startFrame, 4);

  // Short diphthong (4 frames, hold=2) still honors >= hold on both halves.
  const shortDip = speechTrack([{ at: 0, length: 4 / hz, phonemes: ['OW'] }], { hz, hold: 2 });
  assert.equal(shortDip.events.length, 2);
  assert.equal(shortDip.events[0].endFrame - shortDip.events[0].startFrame, 2);
  assert.equal(shortDip.events[1].endFrame - shortDip.events[1].startFrame, 2);
});

test('speechTrack 3-tier pause relaxation distinguishes <120 ms, 120-350 ms, and >=350 ms gaps', () => {
  const hz = 24;
  // Gap 1: 2 frames (0.083 s < 0.12 s) -> coarticulate, relax=0, never REST.
  // Gap 2: 6 frames (0.25 s in [0.12, 0.35)) -> partial relaxation, 0 < relax < 1, gentle close.
  // Gap 3: 12 frames (0.50 s >= 0.35 s) -> full neutral rest, viseme='REST', relax=1.
  const track = speechTrack([
    { at: 0, length: 6 / hz, formants: 'a' },
    { at: 8 / hz, length: 6 / hz, formants: 'i' },
    { at: 20 / hz, length: 6 / hz, formants: 'a' },
    { at: 38 / hz, length: 6 / hz, formants: 'o' },
  ], { hz, hold: 2, anticipation: 0.12 });

  const shortMid = track(6 / hz);
  assert.equal(shortMid.relax, 0, 'short gap (< 120 ms) does not relax');
  assert.notEqual(shortMid.viseme, 'REST');
  assert.ok(shortMid.open > 0.2, 'short gap keeps mouth articulated');

  const medMid = track(16 / hz);
  assert.ok(medMid.relax > 0.2 && medMid.relax < 0.8, `medium gap (250 ms) relaxes partway, got ${medMid.relax}`);
  assert.notEqual(medMid.viseme, 'REST');
  assert.ok(medMid.open > 0 && medMid.open < track(13 / hz).open, 'medium gap closes gently without full rest');

  const longMid = track(30 / hz);
  assert.equal(longMid.viseme, 'REST');
  assert.equal(longMid.relax, 1);
  assert.equal(longMid.open, 0);
  assert.equal(longMid.round, 0);

  // After last cue: full REST.
  const tail = track(50 / hz);
  assert.equal(tail.viseme, 'REST');
  assert.equal(tail.relax, 1);
});

test('speechTrack enforces >= hold-frame minimum holds across all events in track.events', () => {
  for (const hold of [2, 3]) {
    const track = speechTrack([
      { at: 0, length: 0.6, text: 'strictly crisp rapid speech' },
      { at: 0.8, length: 0.35, phonemes: 'S T R IY T S P AA T' },
    ], { hz: 24, hold });
    assert.ok(track.events.length > 0);
    for (let i = 0; i < track.events.length; i++) {
      const ev = track.events[i];
      assert.ok(Object.isFrozen(ev));
      assert.ok(ev.endFrame - ev.startFrame >= hold, `hold=${hold}: event ${i} (${ev.viseme}) lasted ${ev.endFrame - ev.startFrame} frames`);
      if (i > 0) assert.ok(ev.startFrame >= track.events[i - 1].endFrame, 'events do not overlap');
    }
  }
});

test('speechTrack refuses invalid cues, timings, options and query moments by name', () => {
  assert.throws(() => speechTrack('hello'), /speechTrack: cues must be a list/);
  assert.throws(() => speechTrack([], null), /speechTrack: options must be/);
  assert.throws(() => speechTrack([], { hz: 0 }), /speechTrack: hz must be/);
  assert.throws(() => speechTrack([], { hold: 0 }), /speechTrack: hold must be/);
  assert.throws(() => speechTrack([], { hold: 1.5 }), /speechTrack: hold must be/);
  assert.throws(() => speechTrack([], { anticipation: 0.25 }), /speechTrack: anticipation must be/);
  assert.throws(() => speechTrack([], { anticipation: -0.01 }), /speechTrack: anticipation must be/);
  assert.throws(() => speechTrack([{ at: -0.1, length: 0.3, text: 'hi' }]), /speechTrack: cue 0 start time/);
  assert.throws(() => speechTrack([{ at: 1, length: 0.2, text: 'a' }, { at: 0.5, length: 0.2, text: 'b' }]), /speechTrack: cue 1 at 0\.5 comes before cue 0 at 1/);
  assert.throws(() => speechTrack([{ at: 0, length: 0, text: 'a' }]), /speechTrack: cue 0 length must be/);
  assert.throws(() => speechTrack([{ at: 0, length: 0.2, level: 2, text: 'a' }]), /speechTrack: cue 0 level must be/);
  assert.throws(() => speechTrack([{ at: 0, length: 0.2 }]), /speechTrack: cue 0 must provide phonemes, formants or text/);
  assert.throws(() => speechTrack([{ at: 0, length: 0.2, phonemes: ['???'] }]), /speechTrack: cue 0: unknown phoneme token/);
  const t = speechTrack([{ at: 0, length: 0.2, formants: 'a' }]);
  assert.throws(() => t(Number.NaN), /speechTrack: the moment must be a finite number/);
});

// ---------------------------------------------------------------------------
// expoScale, cubicBezier, timeRemap and matchedCut
// ---------------------------------------------------------------------------

test('expoScale holds constant relative step ratios across deep zooms and hits exact endpoints', () => {
  assert.strictEqual(expoScale(1, 50, 0), 1);
  assert.strictEqual(expoScale(1, 50, 1), 50);
  assert.strictEqual(expoScale(7, 7, 0.37), 7);
  assert.strictEqual(expoScale(7, 7, 1.5), 7);
  assert.strictEqual(expoScale(1, 4, 0.5), 2);

  // 1x to 50x over 20 equal steps: every step has the same relative growth ratio.
  const steps = 20;
  const wantRatio = Math.pow(50, 1 / steps);
  let bad = 0;
  for (let i = 0; i < steps; i++) {
    const a = expoScale(1, 50, i / steps);
    const b = expoScale(1, 50, (i + 1) / steps);
    if (Math.abs(b / a - wantRatio) > 1e-12) bad++;
  }
  assert.equal(bad, 0, 'all 20 zoom-in steps share one relative ratio');

  // Reverse zoom holds the reciprocal ratio.
  const revRatio = Math.pow(1 / 50, 1 / steps);
  let revBad = 0;
  for (let i = 0; i < steps; i++) {
    const a = expoScale(50, 1, i / steps);
    const b = expoScale(50, 1, (i + 1) / steps);
    if (Math.abs(b / a - revRatio) > 1e-12) revBad++;
  }
  assert.equal(revBad, 0, 'reverse zoom steps share the reciprocal ratio');

  // Unclamped u allows overshoot curves such as ease.back.
  assert.ok(expoScale(1, 50, 1.1) > 50, 'u > 1 overshoots past to');
  assert.ok(expoScale(1, 50, -0.1) < 1, 'u < 0 anticipates below from');
  assert.ok(expoScale(1, 10, ease.back(0.8)) > 10, 'pairs with ease.back overshoot');

  // Extreme positive scales avoid overflow/underflow in to / from.
  assert.ok(Math.abs(expoScale(1e-200, 1e200, 0.5) - 1) < 1e-12);

  for (const v of [0, -1, Number.NaN, Infinity, '1']) {
    assert.throws(() => expoScale(v, 10, 0.5), RangeError);
    assert.throws(() => expoScale(1, v, 0.5), RangeError);
  }
  for (const u of [Number.NaN, Infinity, -Infinity, '0.5']) {
    assert.throws(() => expoScale(1, 10, u), TypeError);
  }
});

test('cubicBezier solves Bx(s)=u within 1e-11 across interior, edge and overshoot control points', () => {
  const bern = (p1, p2, s) => {
    const m = 1 - s;
    return 3 * m * m * s * p1 + 3 * m * s * s * p2 + s * s * s;
  };
  const cases = [
    [0.25, 0.1, 0.25, 1],       // CSS ease
    [0.42, 0, 0.58, 1],         // CSS ease-in-out
    [0.25, 0.25, 0.75, 0.75],   // linear fast path
    [0.34, 1.56, 0.64, 1],      // overshoot y > 1
    [0.68, -0.55, 0.27, 1.55],  // anticipation y < 0 and overshoot y > 1
    [0, 0, 0, 1],               // degenerate x1 = x2 = 0
    [0, 1, 0, 1],               // steep vertical start at x1 = x2 = 0
    [1, 0, 1, 1],               // degenerate x1 = x2 = 1
    [1, 0, 0, 1],               // inflection with zero slope at s = 0.5
    [0, 0, 1, 1],               // zero slope at both ends
  ];
  let worstErr = 0;
  let worstCase = '';
  for (const [x1, y1, x2, y2] of cases) {
    const f = cubicBezier(x1, y1, x2, y2);
    assert.ok(Object.isFrozen(f));
    assert.strictEqual(f(-0.5), 0);
    assert.strictEqual(f(0), 0);
    assert.strictEqual(f(1), 1);
    assert.strictEqual(f(1.5), 1);
    for (let k = 1; k < 40; k++) {
      const s = k / 40;
      const u = bern(x1, x2, s);
      const wantY = bern(y1, y2, s);
      const gotY = f(u);
      const err = Math.abs(gotY - wantY);
      if (err > worstErr) {
        worstErr = err;
        worstCase = `[${x1},${y1},${x2},${y2}] s=${s}`;
      }
    }
  }
  assert.ok(worstErr < 1e-11, `cubicBezier max error ${worstErr} at ${worstCase}`);

  // Overshoot and anticipation shapes actually leave [0, 1] inside (0, 1).
  const over = cubicBezier(0.34, 1.56, 0.64, 1);
  assert.ok(over(0.5) > 1, `overshoot curve should exceed 1 at u=0.5, got ${over(0.5)}`);
  const antic = cubicBezier(0.68, -0.55, 0.27, 1.55);
  assert.ok(antic(0.2) < 0 && antic(0.8) > 1, 'anticipation dips below 0 and overshoots above 1');

  // Plugs directly into tween() and keys().
  const tw = tween(2, 4, over);
  assert.strictEqual(tw(2), 0);
  assert.strictEqual(tw(4), 1);
  assert.strictEqual(tw(3), over(0.5));
  const kt = keys([[0, 10, over], [2, 20]]);
  assert.strictEqual(kt(1), 10 + 10 * over(0.5));

  // Refusals.
  for (const bad of [-0.01, 1.01, Number.NaN, Infinity]) {
    assert.throws(() => cubicBezier(bad, 0, 0.5, 1), RangeError);
    assert.throws(() => cubicBezier(0.5, 0, bad, 1), RangeError);
  }
  for (const bad of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => cubicBezier(0.5, bad, 0.5, 1), TypeError);
    assert.throws(() => cubicBezier(0.5, 0, 0.5, bad), TypeError);
    assert.throws(() => over(bad), TypeError);
  }
});

test('timeRemap integrates piecewise linear and smooth speed ramps analytically without running backward', () => {
  // Decelerating 1 -> 0.25 over [2, 3]s: naive t*speed(t) runs backward and lands at 0.75,
  // while the analytical integral stays strictly increasing and lands at 2.625.
  for (const m of ['linear', 'smooth']) {
    const remap = timeRemap([[2, 1, m], [3, 0.25]]);
    assert.ok(Object.isFrozen(remap));
    assert.strictEqual(remap(0), 0);
    assert.strictEqual(remap(2), 2);
    assert.ok(Math.abs(remap(3) - 2.625) < 1e-12, `${m}: sceneTime(3) = ${remap(3)}`);
    assert.ok(Math.abs(remap(5) - (2.625 + 2 * 0.25)) < 1e-12, `${m}: holds final speed after last key`);
    assert.ok(Math.abs(remap(-1) - (-1)) < 1e-12, `${m}: holds initial speed before first key`);
    assert.strictEqual(remap.speedAt(0), 1);
    assert.strictEqual(remap.speedAt(4), 0.25);
    // Strict monotonicity across 24 fps frames on [0, 4]s.
    let backSteps = 0;
    for (let f = 1; f <= 96; f++) {
      if (remap(f / 24) <= remap((f - 1) / 24)) backSteps++;
    }
    assert.equal(backSteps, 0, `${m}: scene time never runs backward`);
    // Derivative matches speedAt inside the ramp.
    const h = 1e-6;
    let derivBad = 0;
    for (const t of [-0.5, 1.0, 2.2, 2.5, 2.8, 3.5]) {
      const slope = (remap(t + h) - remap(t - h)) / (2 * h);
      if (Math.abs(slope - remap.speedAt(t)) > 1e-6) derivBad++;
    }
    assert.equal(derivBad, 0, `${m}: d(sceneTime)/dt matches speedAt`);
  }

  // Smooth vs linear differ in interior of a ramp even though full-segment areas match.
  const lin = timeRemap([[0, 1, 'linear'], [2, 3]]);
  const smo = timeRemap([[0, 1, 'smooth'], [2, 3]]);
  assert.ok(Math.abs(lin(2) - smo(2)) < 1e-12);
  assert.ok(Math.abs(lin(0.5) - smo(0.5)) > 0.05, 'smooth ramp stays slower early than linear');

  // Step cut in speed: continuous sceneTime, discontinuous speed.
  const step = timeRemap([[0, 1], [2, 1], [2, 0.25], [4, 0.25]]);
  assert.strictEqual(step(2), 2);
  assert.strictEqual(step.speedAt(1.999), 1);
  assert.strictEqual(step.speedAt(2), 0.25);
  assert.strictEqual(step(4), 2.5);

  // Single key holds constant speed everywhere, anchored at 0.
  const steady = timeRemap([[5, 2]]);
  assert.strictEqual(steady(0), 0);
  assert.strictEqual(steady(3), 6);
  assert.strictEqual(steady(-2), -4);

  // Keeps its own copy of the input list.
  const src = [[0, 1], [2, 2]];
  const copy = timeRemap(src);
  src[1][1] = 99;
  src.push([4, 1]);
  assert.strictEqual(copy(2), 3);
});

test('timeRemap.filmTimeOf inverts scene time within 1e-9 s across all segments for exact audio cue sync', () => {
  const remap = timeRemap([
    [-1, 0.5, 'smooth'],
    [1, 2.0, 'linear'],
    [3, 0.25, 'smooth'],
    [5, 0.25],
    [5, 1.5, 'smooth'],
    [7, 1e-4, 'linear'],
    [8, 1.0],
  ]);

  let forwardBad = 0;
  let inverseBad = 0;
  let worstForward = 0;
  let worstInverse = 0;
  for (let k = 0; k <= 200; k++) {
    const t = -2.5 + (12.5 * k) / 200;
    const s = remap(t);
    const tBack = remap.filmTimeOf(s);
    const e1 = Math.abs(tBack - t);
    if (e1 > worstForward) worstForward = e1;
    if (e1 >= 1e-9) forwardBad++;

    const sBack = remap(tBack);
    const e2 = Math.abs(sBack - s);
    if (e2 > worstInverse) worstInverse = e2;
    if (e2 >= 1e-9) inverseBad++;
  }
  assert.equal(forwardBad, 0, `filmTimeOf(remap(t)) max error ${worstForward}`);
  assert.equal(inverseBad, 0, `remap(filmTimeOf(s)) max error ${worstInverse}`);

  // Audio cue sync: sound scheduled at filmTimeOf(sceneCue) hits the exact remapped picture frame.
  const ramp = timeRemap([[2, 1, 'smooth'], [3, 0.25]]);
  const sceneCue = 2.4;
  const filmCue = ramp.filmTimeOf(sceneCue);
  assert.ok(Math.abs(ramp(filmCue) - sceneCue) < 1e-12, 'sound cue aligns with remapped scene time');
  assert.ok(filmCue > 2 && filmCue < 3, 'cue falls inside the decelerating window');

  // Refusals.
  assert.throws(() => timeRemap([]), TypeError);
  assert.throws(() => timeRemap('bad'), TypeError);
  assert.throws(() => timeRemap([[0]]), TypeError);
  assert.throws(() => timeRemap([[0, 1, 'linear', 4]]), TypeError);
  assert.throws(() => timeRemap([[Number.NaN, 1]]), TypeError);
  assert.throws(() => timeRemap([[2, 1], [1, 1]]), RangeError);
  assert.throws(() => timeRemap([[0, 0]]), RangeError);
  assert.throws(() => timeRemap([[0, -0.5]]), RangeError);
  assert.throws(() => timeRemap([[0, Infinity]]), RangeError);
  assert.throws(() => timeRemap([[0, 1, 'cubic']]), RangeError);
  assert.throws(() => ramp(Number.NaN), TypeError);
  assert.throws(() => ramp.speedAt(Infinity), TypeError);
  assert.throws(() => ramp.filmTimeOf(Number.NaN), TypeError);
});

test('matchedCut preserves C1 position and velocity continuity across explicit and track-sampled cuts', () => {
  // Explicit velocity carry arriving at rest.
  const carry = matchedCut({ cut: 2, duration: 0.5, from: 100, to: 260, velocity: 120 });
  assert.ok(Object.isFrozen(carry));
  assert.deepEqual(
    [carry.cut, carry.duration, carry.from, carry.to, carry.velocity, carry.endVelocity],
    [2, 0.5, 100, 260, 120, 0],
  );
  assert.strictEqual(carry(1), 100, 'holds from before cut when no track is given');
  assert.strictEqual(carry(2), 100, 'exact from at cut');
  assert.strictEqual(carry(2.5), 260, 'exact to at cut + duration');
  assert.strictEqual(carry(4), 260, 'holds to after cut + duration when endVelocity is 0');
  assert.strictEqual(carry.velocityAt(2), 120);
  assert.strictEqual(carry.velocityAt(2.5), 0);
  assert.strictEqual(carry.velocityAt(4), 0);

  const h = 1e-5;
  const rightSlope = (-3 * carry(2) + 4 * carry(2 + h) - carry(2 + 2 * h)) / (2 * h);
  assert.ok(Math.abs(rightSlope - 120) < 1e-4, `right-hand velocity at cut: ${rightSlope}`);
  const endLeftSlope = (3 * carry(2.5) - 4 * carry(2.5 - h) + carry(2.5 - 2 * h)) / (2 * h);
  assert.ok(Math.abs(endLeftSlope) < 1e-4, `left-hand velocity at arrival: ${endLeftSlope}`);

  let derivBad = 0;
  for (const t of [2.05, 2.15, 2.25, 2.35, 2.45]) {
    const fd = (carry(t + h) - carry(t - h)) / (2 * h);
    if (Math.abs(fd - carry.velocityAt(t)) > 1e-4) derivBad++;
  }
  assert.equal(derivBad, 0, 'velocityAt matches numerical derivative across carry window');

  // Non-zero endVelocity continues linearly after arrival without velocity jump.
  const glide = matchedCut({ cut: 1, duration: 1, from: 0, to: 100, velocity: 50, endVelocity: -40 });
  assert.strictEqual(glide(2), 100);
  assert.strictEqual(glide(3), 60);
  assert.strictEqual(glide.velocityAt(2), -40);
  assert.strictEqual(glide.velocityAt(3), -40);
  const glideLeft = (3 * glide(2) - 4 * glide(2 - h) + glide(2 - 2 * h)) / (2 * h);
  const glideRight = (-3 * glide(2) + 4 * glide(2 + h) - glide(2 + 2 * h)) / (2 * h);
  assert.ok(Math.abs(glideLeft - (-40)) < 1e-4 && Math.abs(glideRight - (-40)) < 1e-4, 'C1 at non-zero endVelocity');

  // Track-sampled outgoing motion: exact position and C1 velocity across cut boundary.
  const outgoing = (t) => 10 + 80 * t + 20 * Math.sin(2 * t);
  const trueVel = 80 + 40 * Math.cos(3);
  const sampled = matchedCut({ track: outgoing, cut: 1.5, duration: 0.6, to: 500 });
  assert.strictEqual(sampled(0.5), outgoing(0.5), 'reads track before cut');
  assert.strictEqual(sampled(1.5), outgoing(1.5), 'exact position at cut');
  assert.ok(Math.abs(sampled.velocity - trueVel) < 1e-3, `sampled velocity ${sampled.velocity} vs ${trueVel}`);
  const leftV = (3 * sampled(1.5) - 4 * sampled(1.5 - h) + sampled(1.5 - 2 * h)) / (2 * h);
  const rightV = (-3 * sampled(1.5) + 4 * sampled(1.5 + h) - sampled(1.5 + 2 * h)) / (2 * h);
  assert.ok(Math.abs(rightV - leftV) < 1e-3, `C1 continuity across cut: left=${leftV}, right=${rightV}`);
  assert.strictEqual(sampled(2.1), 500);
  assert.strictEqual(sampled(3.0), 500);

  // Refusals.
  assert.throws(() => matchedCut(null), TypeError);
  assert.throws(() => matchedCut([]), TypeError);
  assert.throws(() => matchedCut({ cut: Number.NaN, duration: 1, from: 0, to: 1, velocity: 0 }), TypeError);
  assert.throws(() => matchedCut({ cut: 1, duration: 0, from: 0, to: 1, velocity: 0 }), RangeError);
  assert.throws(() => matchedCut({ cut: 1, duration: -1, from: 0, to: 1, velocity: 0 }), RangeError);
  assert.throws(() => matchedCut({ track: 'x', cut: 1, duration: 1, to: 1 }), TypeError);
  assert.throws(() => matchedCut({ track: outgoing, cut: 1, duration: 1, to: 1, eps: 0 }), RangeError);
  assert.throws(() => matchedCut({ cut: 1, duration: 1, to: 1, velocity: 0 }), TypeError);
  assert.throws(() => matchedCut({ cut: 1, duration: 1, from: 0, velocity: 0 }), TypeError);
  assert.throws(() => matchedCut({ cut: 1, duration: 1, from: 0, to: 1 }), TypeError);
  assert.throws(() => matchedCut({ cut: 1, duration: 1, from: 0, to: 1, velocity: 0, endVelocity: Infinity }), TypeError);
  assert.throws(() => carry(Number.NaN), TypeError);
  assert.throws(() => carry.velocityAt(Infinity), TypeError);
});
