'use strict';

// Particles by time: where they leave, when, what moves them, what comes from
// them, their ribbons, and the loop.
//
// Each of these is wrong without looking broken: a frame that depends on the
// one before it, a ring that launches inwards, a trail that jumps at a seam.
// Expected numbers come from geometry and physics, not from the module's own
// formulas, and a check that could pass on an empty case has a control beside it.

const test = require('node:test');
const assert = require('node:assert');

const { particles } = require('../core/particles.js');
const { rng } = require('../core/rand.js');
const { ease, keys, flow, tween } = require('../core/time.js');
const { mixOklch } = require('../core/colour.js');

const make = (spec, seed = 7) => particles(rng(seed), spec);
const near = (a, b, why, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${why}: ${a} is not ${b}`);
const nearAll = (a, b, why, eps) => {
  assert.equal(a.length, b.length, `${why}: ${a.length} values, expected ${b.length}`);
  b.forEach((v, i) => near(a[i], v, `${why}, entry ${i}`, eps));
};
const turnTo = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const heading = (p) => Math.atan2(p.vy, p.vx);
const hypot = (p) => Math.hypot(p.vx, p.vy);
const burst = (count = 1, at = 0) => [{ at, count }];
const RIGHT = { type: 'cone' };

/** Where two lists first differ, or null. */
function firstDifference(a, b) {
  if (a.length !== b.length) return `${a.length} entries against ${b.length}`;
  const i = a.findIndex((v, k) => JSON.stringify(v) !== JSON.stringify(b[k]));
  return i < 0 ? null : `entry ${i}`;
}

// Every feature at once.
const FULL = {
  name: 'all', length: 2, position: (t) => [60 * Math.cos(t), 40 * Math.sin(2 * t)],
  shape: { type: 'polygon', points: [[-9, -4], [12, -6], [5, 11]] },
  rate: 11, bursts: [{ at: 0.4, count: 4 }, { at: 1.1, count: 2 }], distance: 25,
  life: [0.4, 1.3], speed: [20, 90], size: [1, 4], sizeOverLife: ease.out, alphaOverLife: (u) => 1 - u,
  colourOverLife: (u) => mixOklch('#ff8800', '#002266', u), gravity: [5, 60],
  limitSpeedOverLife: { speed: (u) => 80 - 40 * u, drag: 6 }, noise: { amplitude: 7, frequency: 3 },
  curl: { scale: 50, strength: 30 }, orbit: (u) => 2 - u,
  ribbon: { seconds: 0.5, width: 3, widthOverLength: (q) => 1 - q, samples: 8 },
  subs: [
    { on: 'birth', inherit: 0.3, emitter: { rate: 14, life: 0.5, speed: 10, ribbon: { seconds: 0.2 } } },
    { on: 'death', inherit: 0.5, emitter: { bursts: burst(3), life: [0.2, 0.6], speed: [5, 30], curl: { scale: 20, strength: 10 } } },
  ],
};

test('particles are the same in any frame order and from a fresh source', () => {
  const times = Array.from({ length: 73 }, (_, f) => f / 24);
  const read = (source, t) => [source.at(t), source.ribbons(t)];
  const source = make(FULL);
  const forward = times.map((t) => read(source, t));
  assert.ok(Math.max(...forward.map(([a]) => a.length)) > 30 && Math.max(...forward.map(([, r]) => r.length)) > 20, 'the case is not empty');
  const orders = {
    backward: times.map((_, i) => times.length - 1 - i),
    shuffled: times.map((_, i) => (i * 29) % times.length),
  };
  for (const [why, order] of Object.entries(orders)) {
    const again = [];
    for (const i of order) again[i] = read(source, times[i]);
    assert.equal(firstDifference(again, forward), null, `read ${why}`);
  }
  assert.equal(firstDifference(times.map((t) => read(make(FULL), t)), forward), null, 'a new source for every frame');
  assert.equal(Object.isFrozen(source), true);

  // A caller's change to one result reaches no later one.
  const [list, trails] = read(source, 1.5);
  list[0].x = 1e6;
  list.length = 1;
  trails[0].points[0][0] = 1e6;
  trails[0].outline.length = 0;
  assert.equal(firstDifference(read(source, 1.5), forward[36]), null, 'after a result was changed');
  assert.notEqual(firstDifference(make(FULL, 8).at(1.5), forward[36][0]), null, 'another seed');
  assert.deepEqual(source.at(-0.01), [], 'nothing before 0');

  // Oldest first, so the newest is drawn on top.
  const ages = forward[36][0].map((p) => p.age);
  assert.equal(ages.findIndex((age, i) => i > 0 && age > ages[i - 1]), -1, 'oldest first');

  // More births, another burst or another sub re-draw no earlier particle.
  const ring = { length: 2, shape: { type: 'ring', radius: 10 }, life: [5, 9], size: [1, 4], bursts: burst(3) };
  const draws = (spec) => new Map(make(spec).at(1.95).map((p) => [p.id, `${p.life} ${p.x} ${p.y} ${p.size}`]));
  const lost = (before, after) => [...before].filter(([id, drawn]) => after.get(id) !== drawn).length;
  const slow = draws({ ...ring, rate: 10 });
  assert.equal(slow.size, 23);
  assert.equal(new Set(slow.values()).size, 23, 'each draws its own');
  assert.equal(lost(slow, draws({ ...ring, rate: 17 })), 0, 'a higher rate');
  // These particles never move, so a draw keyed by id holds even if ids
  // swapped births; the first birth must also stay the same particle.
  const firstBorn = (rate) => [...draws({ ...ring, bursts: undefined, rate })][0];
  assert.deepEqual(firstBorn(17), firstBorn(10), 'a higher rate keeps the first birth');
  assert.equal(lost(slow, draws({ ...ring, rate: 10, bursts: [...ring.bursts, { at: 1, count: 5 }] })), 0, 'another burst');
  assert.equal(lost(slow, draws({ ...ring, rate: 10, subs: [{ on: 'birth', emitter: { bursts: burst(2), life: 9 } }] })), 0, 'a sub');
  const first = { on: 'birth', emitter: { bursts: burst(2), life: [5, 9] } };
  const one = draws({ ...ring, subs: [first] });
  assert.equal(one.size, 9);
  assert.equal(lost(one, draws({ ...ring, subs: [first, first] })), 0, 'a second sub');
});

test('particles and ribbons keep one drawing order from frame to frame', () => {
  // Parents and children ten a second each, so many are born at one moment by
  // different routes. The position tells when each one's parent was born.
  const base = { length: 3, rate: 10, life: 1, position: (t) => [t, 0], ribbon: { seconds: 0.5 } };
  const child = { rate: 10, life: 0.6, speed: 40, ribbon: { seconds: 0.3 } };
  const cases = {
    'birth children': { ...base, subs: [{ on: 'birth', emitter: child }] },
    'death children': { ...base, life: 0.7, subs: [{ on: 'death', emitter: { ...child, length: 0.6 } }] },
    'a loop': { ...base, loop: true, life: 1.4, subs: [{ on: 'birth', emitter: { ...child, life: 4 } }, { on: 'death', emitter: { ...child, length: 1.3 } }] },
  };
  for (const [why, spec] of Object.entries(cases)) {
    for (const call of ['at', 'ribbons']) {
      const source = make(spec);
      const frame = (f) => source[call](f / 24);
      // An id repeats every cycle, so the moment of birth is part of the name.
      const names = (list, f) => list.map((p) => `${p.emitter} ${p.id} ${Math.round((f / 24 - p.age) * 1e6)}`);
      let tied = 0;
      let before = names(frame(24), 24);
      for (let f = 25; f < 24 + 72; f++) {
        const list = frame(f);
        const now = names(list, f);
        tied += list.filter((p, i) => i > 0 && Math.abs(list[i - 1].age - p.age) < 1e-9).length;
        const [here, there] = [new Set(now), new Set(before)];
        const stayed = before.filter((name) => here.has(name));
        assert.equal(firstDifference(now.filter((name) => there.has(name)), stayed), null, `${why}, ${call}: order into frame ${f}`);
        assert.equal(list.findIndex((p, i) => i > 0 && p.age > list[i - 1].age + 1e-6), -1, `${why}, ${call}: oldest first in frame ${f}`);
        before = now;
      }
      assert.ok(tied > 200, `${why}, ${call}: only ${tied} are born with the one before them`);
    }
  }

  // A particle goes over an older parent's child born with it, however the two
  // births were added up and on both sides of a loop's seam. A child stays
  // where its parent was born, so its place tells its own parent from others.
  for (const loop of [false, true]) {
    const source = make({ loop, length: loop ? 1 : 3, rate: 10, life: 1.95, position: (b) => [b, 0], subs: [{ on: 'birth', emitter: { rate: 10, life: 2 } }] });
    for (const t of [0.43, 2.97]) {
      const tenths = source.at(t).map((p, i) => ({ i, top: p.emitter === 'particles', born: Math.round((t - p.age) * 10), x: Math.round(p.x * 10) }));
      const pairs = tenths.filter((p) => p.top).flatMap((p) => tenths.filter((q) => !q.top && q.born === p.born && q.x !== p.x).map((q) => [p, q]));
      assert.ok(pairs.length >= (loop || t > 1 ? 100 : 10), `${pairs.length} pairs at ${t}, loop ${loop}`);
      assert.equal(pairs.filter(([p, q]) => p.i < q.i).length, 0, `under an older parent's child at ${t}, loop ${loop}`);
    }
  }
});

/** The particle that leaves `shape` at `s` of the way round: [x, y, heading]. */
function leaves(shape, s, speed = 1) {
  const [p] = make({ shape, sweep: { mode: 'loop', period: 1 }, bursts: burst(1, s), life: 1, speed }).at(s);
  return [p.x, p.y, heading(p)];
}

test('each shape places particles on its perimeter or mouth and launches them outward', () => {
  const up = -Math.PI / 2;
  const down = Math.PI / 2;
  const left = Math.PI;
  const cases = [
    [undefined, [[0.25, 0, 0, down], [0.5, 0, 0, left]]],
    [{ type: 'point' }, [[0.25, 0, 0, down]]],
    // The opening is the whole angle, the radius half the mouth.
    [{ type: 'cone', angle: 1, radius: 5 }, [[0, 0, -5, -0.5], [0.5, 0, 0, 0], [0.75, 0, 2.5, 0.25]]],
    [{ type: 'cone', direction: down, angle: 1, radius: 5 }, [[0, 5, 0, down - 0.5], [0.75, -2.5, 0, down + 0.25]]],
    [{ type: 'ring', radius: 10 }, [[0, 10, 0, 0], [0.25, 0, 10, down], [0.5, -10, 0, left]]],
    // 60 round, from the top left corner, clockwise.
    [{ type: 'rect', w: 20, h: 10 }, [[10 / 60, 0, -5, up], [25 / 60, 10, 0, 0], [40 / 60, 0, 5, down], [55 / 60, -10, 0, left]]],
    [{ type: 'polygon', points: [[0, 0], [1, 0], [1, 1], [0, 1]] }, [[0.125, 0.5, 0, up]]],
    // Sides 30, 50 and 40: an eighth of 120 is half of the first side.
    [{ type: 'polygon', points: [[0, 0], [30, 0], [0, 40]] }, [[0.125, 15, 0, up], [55 / 120, 15, 20, Math.atan2(3, 4)], [0.75, 0, 30, left]]],
    // The other way round, with a point repeated.
    [{ type: 'polygon', points: [[0, 0], [0, 40], [0, 40], [30, 0]] }, [[10 / 120, 0, 10, left], [65 / 120, 15, 20, Math.atan2(3, 4)], [105 / 120, 15, 0, up]]],
  ];
  for (const [shape, places] of cases) {
    for (const [s, x, y, angle] of places) {
      const got = leaves(shape, s);
      const why = `${JSON.stringify(shape)} at ${s}`;
      nearAll(got.slice(0, 2), [x, y], why);
      near(turnTo(got[2], angle), 0, `${why}, heading`);
    }
  }
  near(turnTo(leaves({ type: 'ring', radius: 10 }, 0.25, -3)[2], up), 0, 'a negative speed launches the other way');

  // Random places lie on the edge, never inside, and a long side takes more.
  const spread = make({ shape: { type: 'rect', w: 20, h: 10 }, bursts: burst(600), life: 1 }).at(0);
  const off = spread.findIndex((p) => Math.abs(Math.max(Math.abs(p.x) / 10, Math.abs(p.y) / 5) - 1) > 1e-9);
  assert.equal(off, -1, `particle ${off} is off the edge`);
  const flat = spread.filter((p) => Math.abs(Math.abs(p.y) - 5) < 1e-9).length;
  assert.ok(flat > 340 && flat < 460, `${flat} of 600 on the two sides that are two thirds of the edge`);
  const mouth = make({ shape: { type: 'cone', radius: 4, angle: 0.5 }, bursts: burst(200), life: 1, speed: 1 }).at(0);
  assert.equal(mouth.filter((p) => Math.abs(p.y) > 4 || p.x !== 0 || Math.abs(heading(p)) > 0.25).length, 0);
  assert.ok(Math.max(...mouth.map((p) => p.y)) > 3 && Math.min(...mouth.map((p) => p.y)) < -3, 'across the whole mouth');
});

test('a sweep goes round or comes back with the birth time', () => {
  const at = (mode, period, b, rest = {}) => {
    const list = make({ shape: { type: 'ring', radius: 1 }, sweep: { mode, period }, bursts: burst(1, b), life: 0.5, ...rest }).at(b);
    assert.equal(list.length, 1);
    return turnTo(Math.atan2(list[0].y, list[0].x), 0) / (2 * Math.PI);
  };
  const is = (got, turns, why) => near(turnTo(got * 2 * Math.PI, turns * 2 * Math.PI), 0, why, 1e-7);
  for (const [b, round, back] of [[0.5, 0.125, 0.25], [1, 0.25, 0.5], [2, 0.5, 1], [3, 0.75, 0.5], [3.5, 0.875, 0.25], [5, 0.25, 0.5]]) {
    is(at('loop', 4, b), round, `round, born at ${b}`);
    is(at('pingpong', 4, b), back, `there and back, born at ${b}`);
  }
  // Births at uneven times stand where their time says, not their index.
  const uneven = make({ shape: { type: 'ring', radius: 1 }, sweep: { mode: 'loop', period: 8 }, bursts: [0, 1, 6].map((b) => ({ at: b, count: 1 })), life: 9 });
  nearAll(uneven.at(6).map((p) => p.x), [1, Math.SQRT1_2, 0], 'uneven births');

  // 3 into 10 is fitted to three whole turns in a loop, so the seam closes, and kept otherwise.
  const loop = { loop: true, length: 10 };
  is(at('loop', 3, 5, loop), 0.5, 'one and a half turns at half of a loop');
  is(at('loop', 3, 5), 5 / 3, 'without a loop the period is kept');
  is(at('pingpong', 3, 5, loop), 1, 'fitted there and back');
  is(at('loop', 60, 2.5, loop), 0.25, 'a period past the loop makes one turn');

  const places = (sweep) => new Set(make({ shape: { type: 'ring', radius: 1 }, sweep, bursts: burst(5, 1), life: 1 }).at(1).map((p) => p.x)).size;
  assert.equal(places({ mode: 'loop', period: 3 }), 1, 'a swept burst leaves from one place');
  assert.equal(places('random'), 5, 'a random one spreads');
});

test('rate, bursts and distance emit the stated counts at the stated moments', () => {
  const count = (spec, t) => make({ life: 5, ...spec }).at(t).length;
  const ten = { rate: 10, length: 1 };
  for (const [t, n] of [[-1e-9, 0], [0, 1], [0.1 - 1e-9, 1], [0.1, 2], [0.95, 10], [1, 10], [3, 10]]) assert.equal(count(ten, t), n, `rate 10 at ${t}`);
  assert.equal(count({ rate: 4, length: 1.1 }, 2), 5, 'a birth at 0, 0.25, ... up to 1.0');
  assert.equal(count({ rate: 0.1, length: 1 }, 2), 1, 'the one at 0');
  assert.deepEqual([0.5 - 1e-9, 0.5].map((t) => count({ bursts: burst(3), life: 0.5 }, t)), [3, 0], 'a particle is gone at its life');
  // Born after 0.5 and still under 2 s old.
  assert.equal(count({ ...ten, life: 2 }, 2.55), 4, 'they go on ageing after the emission ends');

  // 2.6 a second becomes 3 a loop, a third of a second apart across the seam too.
  const fitted = make({ rate: 2.6, length: 1, loop: true, life: 0.3 });
  nearAll([0.05, 0.4, 0.7].map((t) => fitted.at(t)[0].age), [0.05, 0.4 - 1 / 3, 0.7 - 2 / 3], 'a fitted rate');
  nearAll(make({ rate: 2.6, length: 1, loop: true, life: 0.99 }).at(0.99).map((p) => p.age), [0.99 - 1 / 3, 0.99 - 2 / 3].sort((a, b) => b - a), 'three a second, the first just gone');
  assert.equal(make({ rate: 0.2, length: 1, loop: true, life: 0.5 }).at(0.2).length, 1, 'at least one a loop');

  const two = make({ bursts: [{ at: 1, count: 3 }, { at: 1, count: 2 }, { at: 4, count: 1 }], life: 2 });
  assert.deepEqual([0.999, 1, 2.999, 3, 4].map((t) => two.at(t).length), [0, 5, 5, 0, 1]);
  assert.equal(new Set(two.at(1).map((p) => p.id)).size, 5, 'two bursts at one moment draw apart');

  // x = 10 t^2 passes 10, 20, 30 and 40 at 1, sqrt 2, sqrt 3 and 2. The last is the end itself.
  const gaining = { position: (t) => [10 * t * t, 0], length: 2, life: 9 };
  const spaced = make({ ...gaining, distance: 10 }).at(2);
  nearAll(spaced.map((p) => 2 - p.age), [1, Math.SQRT2, Math.sqrt(3), 2], 'distance births', 2e-5);
  nearAll(spaced.map((p) => p.x), [10, 20, 30, 40], 'evenly spaced', 1e-3);
  assert.equal(spaced[3].age, 0, 'a birth at the very end is kept');
  const timed = make({ ...gaining, rate: 2 }).at(2).map((p) => p.x);
  nearAll(timed, [0, 2.5, 10, 22.5], 'control: births by time bunch where the source is slow');
  assert.equal(count({ distance: 1, length: 3, position: [4, 4] }, 3), 0, 'a source that stays gives none');
  assert.equal(count({ distance: 1, length: 3, loop: true, position: [4, 4] }, 3), 0, 'nor in a loop');

  // Round a circle of 62.8, a gap of 6 becomes 10 births, 36 degrees apart, the seam's gap too.
  const round = make({ loop: true, length: 4, distance: 6, life: 4, position: (t) => [10 * Math.cos(t * Math.PI / 2), 10 * Math.sin(t * Math.PI / 2)] });
  for (const t of [0, 0.1, 3.9]) {
    const angles = round.at(t).map((p) => (Math.atan2(p.y, p.x) / (2 * Math.PI) + 1.001) % 1).sort((a, b) => a - b);
    nearAll(angles, Array.from({ length: 10 }, (_, k) => k / 10 + 0.001), `round the circle at ${t}`, 1e-6);
  }
  assert.equal(round.at(0).filter((p) => p.age < 1e-9).length, 1, 'the birth at the seam appears there, once');
  assert.equal(round.at(0.1).filter((p) => Math.abs(p.age - 0.1) < 1e-9).length, 1, 'and goes on');
});

test('size, alpha and colour follow each particle\'s own age', () => {
  const read = (spec, t) => {
    const [p] = make({ bursts: burst(1, 1), life: 2, ...spec }).at(t);
    return [p.size, p.alpha, p.colour];
  };
  assert.deepEqual(read({}, 2), [1, 1, '#000000']);
  // Born at 1 with 2 s to live: at 1.5 a quarter of its life has gone.
  const colourOverLife = (u) => mixOklch('#ff0000', '#0000ff', u);
  const eased = read({ size: 8, sizeOverLife: (u) => 1 - ease.in(u), alphaOverLife: tween(0, 0.5, ease.linear), colourOverLife }, 1.5);
  assert.deepEqual(eased, [8 * (1 - 1 / 64), 0.5, mixOklch('#ff0000', '#0000ff', 0.25)]);
  const keyed = read({ size: 10, sizeOverLife: keys([[0, 0], [0.5, 1], [1, 0]]), alphaOverLife: flow([[0, 1], [1, 0]]), colourOverLife: '#123456' }, 2.5);
  nearAll(keyed.slice(0, 2), [5, 1 - (0.75 ** 2) * (3 - 1.5)], 'keys and flow');
  assert.equal(keyed[2], '#123456');

  const many = make({ bursts: burst(80), life: [2, 3], size: [4, 6], speed: [10, 20] });
  const early = many.at(0.1);
  const late = new Map(many.at(1.9).map((p) => [p.id, p]));
  assert.equal(early.filter((p) => p.life < 2 || p.life > 3 || p.size < 4 || p.size > 6 || hypot(p) < 10 - 1e-9 || hypot(p) > 20 + 1e-9).length, 0, 'each in its range');
  assert.equal(early.filter((p) => late.get(p.id).life !== p.life || late.get(p.id).size !== p.size || hypot(late.get(p.id)) !== hypot(p)).length, 0, 'a draw never changes');
  for (const key of ['life', 'size']) {
    const values = early.map((p) => p[key]);
    assert.ok(Math.max(...values) - Math.min(...values) > 0.8, `${key} spreads over its range`);
  }
});

test('the speed limit caps own speed, and drag lets an excess die away', () => {
  const one = (spec) => make({ shape: RIGHT, bursts: burst(), life: 2, speed: 100, ...spec });
  // On steps of 1/120 s, between them and at birth.
  const ages = Array.from({ length: 119 }, (_, k) => k / 60 + (k % 3) / 431);
  const over = (source, cap) => ages.filter((age) => hypot(source.at(age)[0]) > cap(age / 2) + 1e-9).length;
  const gravity = [0, 300];
  for (const [why, cap] of [['a fixed cap', () => 40], ['a falling cap', (u) => 40 * (1 - u)]]) {
    assert.equal(over(one({ gravity, limitSpeedOverLife: { speed: cap } }), cap), 0, why);
    assert.equal(over(one({ gravity }), cap), ages.length, `control: ${why} without the limit`);
  }
  const [capped] = one({ limitSpeedOverLife: { speed: 40 } }).at(0);
  nearAll([capped.vx, capped.vy], [40, 0], 'capped at birth');
  near(one({ speed: -100, limitSpeedOverLife: { speed: 40 } }).at(1)[0].x, -40, 'a negative speed is capped too', 1e-7);
  near(one({ speed: 30, limitSpeedOverLife: { speed: 40 } }).at(1)[0].x, 30, 'a slower one is left alone', 1e-7);
  const [still] = one({ gravity, limitSpeedOverLife: { speed: 0 } }).at(1);
  nearAll([still.x, still.y, still.vx, still.vy], [0, 0, 0, 0], 'a cap of 0');

  // Launched 90 over a cap of 10: the excess falls as e^(-drag age), and the
  // distance is its integral, from a drag too weak to see to one that stops it at once.
  for (const drag of [5e-324, 1e-9, 3, 240, 500, 1e6, 1e300]) {
    const soft = one({ limitSpeedOverLife: { speed: 10, drag } });
    for (const age of [0.001, 0.31, 1, 1.777]) {
      near(soft.at(age)[0].vx, 10 + 90 * Math.exp(-drag * age), `drag ${drag}, the speed at ${age}`, 1e-7);
      const fall = drag * age;
      near(soft.at(age)[0].x, 10 * age + 90 * age * (fall > 0 ? -Math.expm1(-fall) / fall : 1), `drag ${drag}, the distance at ${age}`, 1e-7);
    }
  }
  assert.ok(one({ gravity, limitSpeedOverLife: { speed: 10, drag: 3 } }).at(1.9)[0].vy > 50, 'a drag alone is not a maximum');
  // Dropped from rest with no speed allowed, or thrown down or up, v' = 300 - drag v.
  for (const drag of [1e-14, 0.5, 3, 240, 1e6]) {
    for (const from of [0, 200, -200]) {
      for (const age of [0.004, 0.31, 1.777]) {
        const p = one({ shape: { type: 'cone', direction: Math.PI / 2 }, speed: from, gravity, limitSpeedOverLife: { speed: 0, drag } }).at(age)[0];
        const why = `thrown at ${from} under drag ${drag}, at ${age}`;
        const [gone, some] = [Math.exp(-drag * age), -Math.expm1(-drag * age) / drag];
        // Thrown up, the turn at the top falls inside a step, so its one step is out by up to its gravity.
        const slack = from < 0 ? 2.5 : 1e-6;
        near(p.vy, from * gone + 300 * some, `${why}, the speed`, slack);
        // The weakest drag changes nothing to see, and this sum would lose its digits.
        near(p.y, drag > 1e-3 ? from * some + (300 * (age - some)) / drag : from * age + 150 * age * age, `${why}, the distance`, slack);
      }
    }
  }
  // A cap that falls as 80 (1 - u)^2 over 2 s: at 1.5 s, 160 (1 - 1 / 64) / 3.
  near(one({ limitSpeedOverLife: { speed: (u) => 80 * (1 - u) ** 2 } }).at(1.5)[0].x, 52.5, 'the distance under a falling cap', 1e-3);
  // So a strong drag comes to the hard cap, with gravity and a falling limit too.
  const falling = (drag) => one({ gravity, limitSpeedOverLife: { speed: (u) => 80 - 40 * u, drag } }).at(1.9)[0];
  const [hard, strong, weak] = [Infinity, 1e6, 3].map(falling);
  nearAll([strong.x, strong.y, strong.vx, strong.vy], [hard.x, hard.y, hard.vx, hard.vy], 'a strong drag', 0.01);
  assert.ok(Math.hypot(weak.x - hard.x, weak.y - hard.y) > 10, 'control: a weak one is elsewhere');

  // A limit that jumps between two steps, down or up, never throws a particle
  // back or on: between close moments it moves no more than its speed allows.
  for (const [why, cap] of [['falls', (u) => (u < 0.502 ? 1000 : 10)], ['rises', (u) => (u < 0.502 ? 10 : 1000)]]) {
    for (const drag of [Infinity, 240, 2]) {
      const source = one({ speed: 1000, limitSpeedOverLife: { speed: cap, drag } });
      const xs = Array.from({ length: 2001 }, (_, k) => source.at(0.99 + k * 1e-5)[0].x);
      const off = xs.findIndex((x, i) => i > 0 && !(x >= xs[i - 1] - 1e-9 && x <= xs[i - 1] + 0.01 + 1e-9));
      assert.equal(off, -1, `a limit that ${why}, drag ${drag}: from ${xs[off - 1]} to ${xs[off]}`);
    }
  }
});

test('a curl strength or an orbit that jumps never makes a path jump', () => {
  const jump = (u) => (u < 0.502 ? 0 : 60);
  const base = { shape: RIGHT, bursts: burst(), life: 2, speed: 100, position: [12, -7] };
  for (const [why, spec, most] of [['curl', { curl: { scale: 40, strength: jump } }, 300], ['orbit', { orbit: jump }, 60 * 110]]) {
    const source = make({ ...base, ...spec });
    const path = Array.from({ length: 2001 }, (_, k) => source.at(0.99 + k * 1e-5)[0]);
    const far = Math.max(...path.slice(1).map((p, i) => Math.hypot(p.x - path[i].x, p.y - path[i].y)));
    assert.ok(far < most * 1e-5, `${why}: ${far} between moments 1e-5 s apart`);
    const plain = make(base).at(1.01)[0];
    assert.ok(Math.hypot(path[2000].x - plain.x, path[2000].y - plain.y) > 0.05, `${why}: it acts after the jump`);
  }
});

test('noise leaves the path and returns to it with no drift', () => {
  const base = { bursts: burst(24), life: 2, speed: 50, gravity: [0, 40] };
  const noise = { amplitude: 12, frequency: 3 };
  const noisy = make({ ...base, noise });
  const plain = make(base);
  const apart = (age) => {
    const b = plain.at(age);
    return noisy.at(age).map((p, i) => [p.x - b[i].x, p.y - b[i].y, p.vx - b[i].vx, p.vy - b[i].vy].map(Math.abs));
  };
  const most = (age, from, to) => Math.max(...apart(age).flatMap((d) => d.slice(from, to)));
  const middle = Array.from({ length: 40 }, (_, k) => most(0.6 + k * 0.02, 0, 2));
  assert.ok(Math.max(...middle) > 6, `it moves particles mid-life: ${Math.max(...middle)}`);
  assert.ok(Array.from({ length: 200 }, (_, k) => most(k / 100, 0, 2)).every((d) => d <= 12), 'never past the amplitude on either axis');
  assert.equal(most(0, 0, 4), 0, 'on the path at birth, at its velocity');
  for (const age of [1e-5, 2 - 1e-5]) {
    assert.ok(most(age, 0, 2) < 1e-6, `on the path at ${age}: ${most(age, 0, 2)}`);
    assert.ok(most(age, 2, 4) < 0.02, `at the path's velocity at ${age}: ${most(age, 2, 4)}`);
  }
  // Both die in one place at one velocity, which a child of each takes.
  const subs = [{ on: 'death', inherit: 1, emitter: { bursts: burst(), life: 1 } }];
  const [a, b] = [{ ...base, noise, subs }, { ...base, subs }].map((spec) => make(spec).at(2.5));
  assert.equal(a.length, 24);
  assert.equal(firstDifference(a, b), null, 'where and how fast each one died');
});

test('each particle has its own noise on each axis, at the frequency asked for', () => {
  const still = (noise, count = 2000) => make({ bursts: burst(count), life: 4, noise: { amplitude: 20, ...noise } });
  // Pairs whose ids share their low bits, or their high ones, are like any other pair.
  const alike = (list, part) => {
    const seen = new Map();
    const out = [];
    for (const p of list) {
      if (seen.has(part(p.id))) out.push([seen.get(part(p.id)), p]);
      seen.set(part(p.id), p);
    }
    return out;
  };
  for (const frequency of [0.2, 1]) {
    const source = still({ frequency });
    for (const t of [0.7, 1.3, 2.9]) {
      const list = source.at(t);
      const why = `frequency ${frequency} at ${t}`;
      assert.equal(new Set(list.map((p) => p.id)).size, 2000);
      assert.equal(new Set(list.map((p) => `${p.x} ${p.y}`)).size, 2000, `${why}: two particles share a place`);
      // As many go one way as the other on each axis, and one axis does not follow the other.
      for (const [axis, side] of [['x', (p) => p.x], ['y', (p) => p.y], ['x times y', (p) => p.x * p.y]]) {
        const right = list.filter((p) => side(p) > 0).length;
        assert.ok(right > 800 && right < 1200, `${why}: ${right} of 2000 have a positive ${axis}`);
      }
      const apart = (pairs) => pairs.reduce((sum, [p, q]) => sum + Math.hypot(p.x - q.x, p.y - q.y), 0) / pairs.length;
      const usual = apart(list.slice(1).map((p, i) => [list[i], p]));
      for (const [bits, part] of [['low', (id) => id & 0x7fff], ['high', (id) => (id >>> 15) & 0xffff]]) {
        const close = alike(list, part);
        assert.ok(close.length > 20, `${close.length} pairs share their ${bits} id bits`);
        assert.ok(apart(close) > 0.7 * usual, `${why}, the same ${bits} bits: ${apart(close)} apart, against ${usual} for any two`);
      }
    }
  }
  // Twice the frequency is the same offset at half the age, but for the envelope.
  const offset = (frequency, age) => still({ frequency }, 20).at(age).flatMap((p) => [p.x, p.y].map((v) => v / ease.bump(age / 4)));
  nearAll(offset(2, 1.1), offset(1, 2.2), 'the frequency', 1e-7);
  assert.ok(offset(1, 1.1).some((v, i) => Math.abs(v - offset(2, 1.1)[i]) > 5), 'control: another age differs');
});

const FLOW = { curl: { scale: 40, strength: 30 }, bursts: burst(), life: 4 };
/** The curl flow at a place: what a still particle born there is carried by. */
function flowAt(x, y) {
  const [p] = make({ ...FLOW, position: [x, y] }).at(0);
  return [p.vx, p.vy];
}

test('curl carries particles without gathering them, and orbit turns the whole path', () => {
  const e = 0.01;
  const spread = (f, x, y) => [(f(x + e, y)[0] - f(x - e, y)[0]) / (2 * e), (f(x, y + e)[1] - f(x, y - e)[1]) / (2 * e)];
  const gradient = (x, y) => { const [u, v] = flowAt(x, y); return [-v, u]; };
  let slopes = 0;
  let worst = 0;
  let gathered = 0;
  for (let k = 0; k < 30; k++) {
    const [x, y] = [(k * 37.7) % 211 - 100, (k * 53.3) % 173 - 80];
    const [dx, dy] = spread(flowAt, x, y);
    const [gx, gy] = spread(gradient, x, y);
    slopes = Math.max(slopes, Math.abs(dx), Math.abs(dy));
    worst = Math.max(worst, Math.abs(dx + dy));
    gathered = Math.max(gathered, Math.abs(gx + gy));
  }
  assert.ok(slopes > 0.5, `the flow changes from place to place: ${slopes}`);
  assert.ok(worst < 1e-4 * slopes, `no place gathers or spreads: ${worst}`);
  assert.ok(gathered > 0.5 * slopes, `control: the field's slope does gather: ${gathered}`);

  // The path against a walk four times finer through the same flow, times the strength's share of 30.
  const walked = (share) => {
    let [x, y] = [12, -7];
    const h = 1 / 480;
    for (let k = 0; k < 480; k++) {
      const [a, b] = [share((k * h) / 4), share(((k + 0.5) * h) / 4)];
      const f = flowAt(x, y);
      const m = flowAt(x + (f[0] * a * h) / 2, y + (f[1] * a * h) / 2);
      [x, y] = [x + m[0] * b * h, y + m[1] * b * h];
    }
    return [x, y];
  };
  const carriedBy = (strength) => make({ ...FLOW, position: [12, -7], curl: { scale: 40, strength } }).at(1)[0];
  const carried = carriedBy(30);
  const steady = walked(() => 1);
  assert.ok(Math.hypot(steady[0] - 12, steady[1] + 7) > 5, 'the flow carries it');
  nearAll([carried.x, carried.y], steady, 'a finer walk', 1e-3);
  // A quarter of its life in, with a strength that fades, rises or turns round.
  for (const [why, share] of [['fades', (u) => 1 - 2 * u], ['rises', (u) => 4 * u], ['turns round', (u) => 1 - 8 * u]]) {
    const p = carriedBy((u) => 30 * share(u));
    nearAll([p.x, p.y], walked(share), `a strength that ${why}`, 1e-3);
    nearAll([p.vx, p.vy], flowAt(p.x, p.y).map((v) => v * share(0.25)), `its velocity as it ${why}`);
    assert.ok(Math.hypot(p.x - carried.x, p.y - carried.y) > 1, `control: a steady strength ends elsewhere than one that ${why}`);
  }
  const [held] = make({ ...FLOW, position: [12, -7], speed: 50, limitSpeedOverLife: { speed: 0 } }).at(1);
  nearAll([held.x, held.y], [carried.x, carried.y], 'the limit does not hold the flow');

  // A quarter turn a second, clockwise on a canvas: right goes to down.
  const quarter = Math.PI / 2;
  const one = (spec, t = 1) => make({ shape: RIGHT, bursts: burst(), life: 2, speed: 0, ...spec }).at(t)[0];
  const flung = one({ speed: 100, orbit: quarter });
  nearAll([flung.x, flung.y, flung.vx, flung.vy], [0, 100, -100 * quarter, 100], 'a quarter turn');
  const back = one({ speed: 100, orbit: -quarter });
  nearAll([back.x, back.y], [0, -100], 'the other way');
  const fallen = one({ gravity: [0, 20], orbit: quarter });
  nearAll([fallen.x, fallen.y], [-10, 0], 'gravity turns with the path');
  // pi u over a life of 2 turns pi age^2 / 4: a quarter turn at sqrt 2.
  const quickening = one({ speed: 100, orbit: (u) => Math.PI * u }, Math.SQRT2);
  nearAll([quickening.x, quickening.y], [0, 100 * Math.SQRT2], 'a changing rate', 1e-6);
  const moved = one({ speed: 100, orbit: quarter, position: (t) => [100 * t, 7], bursts: burst(1, 1) }, 2);
  nearAll([moved.x, moved.y], [100, 107], 'about where the source was at its birth');
  const ring = one({ shape: { type: 'ring', radius: 10 }, sweep: { mode: 'loop', period: 1 }, orbit: quarter });
  nearAll([ring.x, ring.y], [0, 10], 'about the source, not the place on the shape');
});

test('the returned velocity is the slope of the path', () => {
  const worst = (spec, ages, e) => {
    const source = make({ bursts: burst(12), life: 2, speed: 80, gravity: [10, 90], ...spec });
    let out = 0;
    for (const age of ages) {
      const [before, now, after] = [source.at(age - e), source.at(age), source.at(age + e)];
      now.forEach((p, i) => {
        out = Math.max(out, Math.hypot((after[i].x - before[i].x) / (2 * e) - p.vx, (after[i].y - before[i].y) / (2 * e) - p.vy));
      });
    }
    return out;
  };
  // Formulas: only the difference itself is approximate.
  const exact = worst({ noise: { amplitude: 9, frequency: 2 }, orbit: 1.5 }, [0.2, 0.71, 1.3, 1.83], 1e-4);
  assert.ok(exact < 1e-3, `gravity, noise and a constant orbit: ${exact}`);
  // Stepped: read half way through steps, where the two differ by the order of the step.
  const middles = [0, 31, 97, 150, 222].map((k) => (k + 0.5) / 120);
  const stepped = worst({ curl: { scale: 60, strength: 40 }, limitSpeedOverLife: { speed: 60, drag: 2 }, orbit: (u) => 2 * u }, middles, 1e-4);
  assert.ok(stepped < 10 / 120, `curl, a drag and a changing orbit: ${stepped}`);
});

test('birth children follow their parent and stop with it', () => {
  const parent = { name: 'lead', bursts: burst(6), life: [0.5, 1.5], speed: 70, gravity: [0, 30], noise: { amplitude: 8, frequency: 3 }, orbit: 2 };
  const still = { rate: 20, life: 4 };
  const source = make({ ...parent, subs: [{ on: 'birth', emitter: still }] });
  const lives = source.at(0).filter((p) => p.emitter === 'lead').map((p) => p.life);
  assert.ok(Math.max(...lives) - Math.min(...lives) > 0.3, 'parents live for different times');
  const after = source.at(2);
  assert.equal(after.filter((p) => p.emitter === 'lead').length, 0, 'every parent has died');
  // One every 0.05 s from birth while that parent lives.
  const expected = lives.reduce((sum, life) => sum + Math.ceil(life * 20), 0);
  assert.equal(after.length, expected, 'each parent emits for its own life');
  assert.ok(expected < 6 * 30 - 10, 'control: some parents stop well before the longest life');
  // A child that does not move stays where its parent was at that moment.
  const astray = after.filter((p) => {
    const then = source.at(2 - p.age).filter((q) => q.emitter === 'lead');
    return !then.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 1e-6);
  });
  assert.equal(astray.length, 0, `${astray.length} children left from elsewhere`);

  // Born at 0.4 from a parent moving at (100, 20).
  for (const inherit of [undefined, 0, 0.5, 1]) {
    const k = inherit || 0;
    const list = make({ shape: RIGHT, bursts: burst(), life: 1, speed: 100, gravity: [0, 50],
      subs: [{ on: 'birth', inherit, emitter: { name: 'spark', bursts: burst(1, 0.4), life: 2 } }] }).at(1.4);
    assert.equal(list.length, 1);
    nearAll([list[0].vx, list[0].vy, list[0].x, list[0].y], [100 * k, 20 * k, 40 + 100 * k, 4 + 20 * k], `inherit ${inherit}`);
  }

  // A child's own child, at the child's death.
  const nested = make({ shape: RIGHT, bursts: burst(), life: 1, speed: 100, subs: [{ on: 'birth', emitter: {
    bursts: burst(1, 0.5), life: 0.7, shape: RIGHT, speed: 10, subs: [{ on: 'death', emitter: { bursts: burst(2), life: 1 } }] } }] });
  assert.deepEqual(nested.at(1.19).map((p) => p.emitter), ['particles/0']);
  const grand = nested.at(1.25);
  assert.deepEqual(grand.map((p) => p.emitter), ['particles/0/0', 'particles/0/0']);
  nearAll([grand[0].x, grand[0].y, grand[0].age], [57, 0, 0.05], 'the grandchild');
});

test('death children start where and when their parent dies', () => {
  // Thrown right at 100 for 0.8 s under 50: dies at (80, 16) moving at (100, 40).
  const source = make({ shape: RIGHT, bursts: burst(), life: 0.8, speed: 100, gravity: [0, 50],
    subs: [{ on: 'death', inherit: 0.5, emitter: { bursts: [{ at: 0, count: 3 }, { at: 0.5, count: 2 }], life: 1 } }] });
  const children = (t) => source.at(t).filter((p) => p.emitter !== 'particles');
  assert.deepEqual([0, 0.8 - 1e-9, 0.8, 1.29, 1.31, 1.81, 2.31].map((t) => children(t).length), [0, 0, 3, 3, 5, 2, 0]);
  assert.equal(source.at(0.8).length, 3, 'the parent is gone at that moment');
  for (const p of children(0.8)) nearAll([p.x, p.y, p.vx, p.vy, p.age], [80, 16, 50, 20, 0], 'at the death');
  const later = children(1.5);
  nearAll([later[0].x, later[0].y], [80 + 35, 16 + 14], 'the first go on');
  nearAll([later[4].x, later[4].y, later[4].age], [80 + 10, 16 + 4, 0.2], 'a later burst leaves from the same place');
});

test('a loop starts warm and crosses its seam with its position and speed', () => {
  const closed = (L) => (t) => [50 * Math.cos((2 * Math.PI * t) / L), 30 * Math.sin((4 * Math.PI * t) / L)];
  const spec = (L, loop = true) => ({
    name: 'top', length: L, loop, position: closed(L), shape: { type: 'ring', radius: 4 },
    rate: 9, distance: 30, bursts: [{ at: 0.6 * L, count: 3 }], life: [0.2 * L, 2.7 * L], speed: [10, 40], gravity: [0, 12],
    ribbon: { seconds: 0.4 * L, width: 2 },
    subs: [
      { on: 'birth', inherit: 0.5, emitter: { rate: 5, life: 0.3 * L, speed: 5 } },
      { on: 'death', inherit: 1, emitter: { bursts: burst(2, 0.1 * L), life: [0.3 * L, 2.4 * L], speed: 8 } },
    ],
  });
  const key = (p) => `${p.emitter} ${p.id}`;
  // Pairs each particle of one moment with itself `gap` later. An id repeats every cycle, so the age decides.
  const pairs = (from, to, gap) => from.map((p) => [p, to.find((q) => key(q) === key(p) && Math.abs(q.age - p.age - gap) < 1e-6)]);

  // 1.02 s at 24 Hz fills 24 frames, one second, and 25 frames at 25 Hz and 13 at 12 Hz other lengths.
  for (const [frames, hz] of [[Math.round(1.02 * 24), 24], [26, 25], [13, 12]]) {
    const L = frames / hz;
    const why = `${frames} frames at ${hz}`;
    const source = make(spec(L));
    const first = source.at(0);
    for (const name of ['top', 'top/0', 'top/1']) assert.ok(first.filter((p) => p.emitter === name && p.age > 2 / hz).length > 2, `${why}: ${name} in flight at frame 0`);
    assert.ok(first.some((p) => p.emitter === 'top' && p.age > 2 * L) && first.some((p) => p.emitter === 'top/1' && p.age > 2 * L), `${why}: some older than two loops`);

    // Just before the seam and just after it, the same particles, moved by their own velocity.
    const e = 1e-4;
    const [before, after] = [source.at(L - e), source.at(L + e)];
    let matched = 0;
    for (const [p, q] of pairs(before, after, 2 * e)) {
      if (!q) { assert.ok(p.age + 2 * e >= p.life, `${why}: a ${p.emitter} aged ${p.age} of ${p.life} is lost at the seam`); continue; }
      matched++;
      nearAll([q.x - p.x, q.y - p.y, q.vx, q.vy], [p.vx * 2 * e, p.vy * 2 * e, p.vx, p.vy], `${why}: across the seam`, 0.01);
    }
    const joined = pairs(after, before, -2 * e).filter(([p, q]) => !q && p.age > 2 * e);
    assert.equal(joined.length, 0, `${why}: ${joined.length} appear at the seam already aged`);
    assert.ok(matched > 30, `${why}: ${matched} cross it`);

    // Frame N - 1 to 0 moves particles by their mean velocity over one frame, as the frame before it does.
    for (const [f, g] of [[frames - 2, frames - 1], [frames - 1, 0]]) {
      let moved = 0;
      for (const [p, q] of pairs(source.at(f / hz), source.at(g / hz), 1 / hz)) {
        if (!q) { assert.ok(p.age + 1 / hz >= p.life - 1e-9, `${why}: lost between frames ${f} and ${g}`); continue; }
        moved++;
        nearAll([q.x - p.x, q.y - p.y], [(p.vx + q.vx) / 2 / hz, (p.vy + q.vy) / 2 / hz], `${why}: frames ${f} to ${g}`, 1e-6);
      }
      assert.ok(moved > 20, `${why}: ${moved} carried from frame ${f} to ${g}`);
    }

    // A whole cycle earlier or later is the same moment.
    const order = (list) => [...list].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.age - b.age));
    for (const t of [0.137 * L, 0.71 * L]) {
      const here = order(source.at(t));
      for (const shift of [-L, L, 5 * L]) {
        const there = order(source.at(t + shift));
        assert.equal(there.length, here.length, `${why}: ${shift} away`);
        const off = here.findIndex((p, i) => key(p) !== key(there[i]) || Math.hypot(p.x - there[i].x, p.y - there[i].y, p.vx - there[i].vx, p.vy - there[i].vy) > 1e-6);
        assert.equal(off, -1, `${why}: particle ${off}, ${shift} away`);
      }
    }

    // Ribbons cross it too: the same ones, their heads moved as their particles are.
    const [trailed, trailing] = [source.ribbons(L - e), source.ribbons(L + e)];
    let drawn = 0;
    for (const [p, q] of pairs(trailed, trailing, 2 * e)) {
      if (!q) { assert.ok(p.age + 2 * e >= p.life + 0.4 * L, `${why}: a ribbon is lost at the seam`); continue; }
      drawn++;
      assert.ok(Math.hypot(q.points[0][0] - p.points[0][0], q.points[0][1] - p.points[0][1]) < 0.05, `${why}: a ribbon's head jumps`);
    }
    assert.ok(drawn > 10, `${why}: ${drawn} ribbons cross it`);
    const started = pairs(trailing, trailed, -2 * e).filter(([p, q]) => !q && p.age > 2 * e);
    assert.equal(started.length, 0, `${why}: ${started.length} ribbons appear at the seam already drawn`);

    // Control: without loop, frame 0 holds only what is born there, and the last frame does not lead into it.
    const cold = make(spec(L, false));
    assert.equal(cold.at(0).filter((p) => p.age > 0).length, 0);
    assert.ok(pairs(cold.at((frames - 1) / hz), cold.at(0), 1 / hz).every(([, q]) => !q));
  }

  const ages = (s, t) => make(s).at(t).map((p) => p.age);
  const every = (from, step, below) => Array.from({ length: 99 }, (_, k) => from + k * step).filter((age) => age < below).reverse();
  // The current cycle counts however far into it the moment is.
  nearAll(ages({ loop: true, length: 10, rate: 2, life: 1 }, 5.1), [0.6, 0.1], 'far into a long loop');
  // Four a second with 2.6 s to live: eleven, the oldest from two cycles back.
  nearAll(ages({ loop: true, length: 1, rate: 4, life: 2.6 }, 0.1), every(0.1, 0.25, 2.6), 'a life of over two loops');
  nearAll(ages({ loop: true, length: 1, rate: 4, life: 6.3 }, 0.1), every(0.1, 0.25, 6.3), 'a life of over six');
  // Born 0.3 s after each parent's death at 0.5, so at 0.8 of every cycle.
  const orphans = { loop: true, length: 1, bursts: burst(), life: 0.5, subs: [{ on: 'death', emitter: { name: 'late', bursts: burst(1, 0.3), life: 2.5 } }] };
  for (const [t, expected] of [[0.9, [2.1, 1.1, 0.1]], [0.25, [2.45, 1.45, 0.45]]]) {
    nearAll(make(orphans).at(t).filter((p) => p.emitter === 'late').map((p) => p.age), expected, `children of parents cycles ago, at ${t}`);
  }
});

// Every whole frame rate a film may ask for here. Times are written as a film
// writes them, frames over the rate, so their sums and differences round.
const RATES = Array.from({ length: 49 }, (_, i) => 12 + i);

/** What shows on frame `f`, in drawing order: each emitter's name and its particle's age in frames. */
function showing(source, f, hz) {
  const list = source.at(f / hz);
  const out = list.findIndex((p) => !(p.age >= 0 && p.age < p.life && p.u >= 0 && p.u < 1));
  return out < 0 ? list.map((p) => `${p.emitter}${Math.round(p.age * hz)}`).join(' ') : `age ${list[out].age}, u ${list[out].u}`;
}

/** Fails with how many cases differ and the first, never with all of them. */
function allMatch(cases, why) {
  const off = cases.filter(([, got, expected]) => got !== expected);
  assert.equal(off.length, 0, `${why}: ${off.length} of ${cases.length} are off, first ${off[0]}`);
}

test('a birth, a life\'s end and a death child land on their own frames at every rate', () => {
  // Ten frames, then a child for one at the death, then its own for two, with
  // nothing before, between or after.
  const last = { name: 'last', bursts: burst() };
  const next = { name: 'next', bursts: burst() };
  const cases = [];
  for (const hz of RATES) {
    for (let b = 0; b < 72; b++) {
      const source = make({ name: 'top', bursts: burst(1, b / hz), life: 10 / hz, subs: [
        { on: 'death', emitter: { ...next, life: 1 / hz, subs: [{ on: 'death', emitter: { ...last, life: 2 / hz } }] } },
      ] });
      for (const [after, expected] of [[-1, ''], [0, 'top0'], [9, 'top9'], [10, 'next0'], [11, 'last0'], [12, 'last1'], [13, '']]) {
        cases.push([`${hz} Hz, born on ${b}, ${after} frames on`, showing(source, b + after, hz), expected]);
      }
    }
  }
  allMatch(cases, 'a chain of deaths');
  assert.deepEqual(make({ bursts: burst(1, 0.2), life: 0.5 }).at(0.7), [], 'gone at 0.2 + 0.5');

  // Born and gone between frames, each keeps the frames it had: those its own times cover.
  const between = [];
  for (const hz of RATES) {
    for (let b = 0; b < 72; b++) {
      const source = make({ name: 'p', bursts: burst(1, (b + 0.001) / hz), life: 1.998 / hz });
      [0, 1, 2].forEach((after, i) => between.push([`${hz} Hz, born just after ${b}, ${after} frames on`, source.at((b + after) / hz).length, i === 1 ? 1 : 0]));
    }
  }
  allMatch(between, 'between frames');
});

test('a birth child due at its parent\'s death is never born', () => {
  const shown = (life, at) => {
    const source = make({ bursts: burst(), life, subs: [{ on: 'birth', emitter: { name: 'child', bursts: burst(1, at), life: 1 } }] });
    return source.at(at + 0.01).filter((p) => p.emitter === 'child').length;
  };
  // At it exactly, then where 0.1 + 0.2, a hair over 0.3, is either of the two.
  assert.deepEqual([shown(0.5, 0.5), shown(0.1 + 0.2, 0.3), shown(0.3, 0.1 + 0.2)], [0, 0, 0]);
  assert.deepEqual([shown(0.5, 0.5 - 1e-6), shown(0.1 + 0.2, 0.3 - 1e-6)], [1, 1], 'control: one due just before it is');
});

test('a loop shows the same particles on each frame of every cycle at every rate', () => {
  const cases = [];
  for (const hz of RATES) {
    // 25 frames at 24 Hz is 25/24 s, and most others have no exact length either.
    for (const frames of [7, 25, 72]) {
      const loop = { name: 'p', loop: true, length: frames / hz, rate: hz };
      const one = make({ ...loop, life: 1 / hz });
      // Three alive, and a child at each death, drawn under the one born with it.
      const more = make({ ...loop, life: 3 / hz, subs: [{ on: 'death', emitter: { name: 'child', bursts: burst(), life: 1 / hz } }] });
      const spaced = make({ ...loop, rate: undefined, position: (t) => [60 * t, 0], distance: 60 / hz, life: 1 / hz });
      for (let f = -frames; f < 4 * frames; f++) {
        const why = `frame ${f} of ${frames} at ${hz} Hz`;
        cases.push([why, showing(one, f, hz), 'p0'], [why, showing(more, f, hz), 'p2 p1 child0 p0'], [why, showing(spaced, f, hz), 'p0']);
      }
    }
  }
  allMatch(cases, 'a steady loop');
});

test('distance births stay on their frames to the end of a long film and a long loop', () => {
  // A slanted route: each reading's step rounds, and the rounding adds up over the film.
  const cases = [];
  for (const [loop, seconds] of [[false, 180], [true, 300], [false, 3600]]) {
    const source = make({ name: 'p', loop, length: seconds, position: (t) => [90 * t, 10 * t], distance: Math.hypot(90, 10) / 24, life: 1 / 24 });
    for (let f = loop ? 0 : 1; f < seconds * 24; f += seconds > 300 ? 11 : 1) {
      cases.push([`frame ${f} of ${seconds} s${loop ? ' in a loop' : ''}`, showing(source, f, 24), 'p0']);
    }
  }
  allMatch(cases, 'a steady route');
});

test('a distance birth due where its source comes to rest does not wait for it to move on', () => {
  const cases = [];
  for (const [how, go] of [['at once', (t) => t], ['eased', ease.out]]) {
    for (const [vx, vy] of [[100, 0], [90, 10], [33.3, 71.7], [60, -45]]) {
      for (const from of [0, 333.3, 960]) {
        // Easing for two minutes, it is all but there many frames before it rests.
        for (const moving of [1, 2, 3, 7, 120]) {
          // It moves, rests for a second and goes the same way again.
          const path = (t) => moving * (t < moving ? go(t / moving) : t < moving + 1 ? 1 : 1 + go((t - moving - 1) / moving));
          const spec = { name: 'p', length: 2 * moving + 1, position: (t) => [from + vx * path(t), from + vy * path(t)], distance: Math.hypot(vx, vy) * moving, life: 2 / 24 };
          for (const loop of [false, true]) {
            const source = make({ ...spec, loop });
            for (const [after, expected] of [[-1, ''], [0, 'p0'], [1, 'p1'], [2, ''], [24, '']]) {
              cases.push([`${how}, [${vx}, ${vy}] from ${from} for ${moving} s${loop ? ' in a loop' : ''}, ${after} frames on`, showing(source, 24 * moving + after, 24), expected]);
            }
          }
        }
      }
    }
  }
  allMatch(cases, 'a source at rest');
});

test('a distance birth due where its source sets off slowly does not wait for the next frame', () => {
  const cases = [];
  const moves = 5;
  const closed = [0, 1, 2, 1, 0];
  for (const [how, go] of [['in', ease.in], ['inOut', ease.inOut]]) {
    for (const [vx, vy] of [[100, 0], [90, 10], [60, -45]]) {
      for (const from of [0, 333.3, 960]) {
        for (const moving of [1, 2, 3, 5, 10, 20]) {
          // Consecutive moves with no rest, straight on and out-and-back: each birth sits where the next move starts from rest.
          const straight = (t) => {
            const i = Math.min(moves - 1, Math.floor(t / moving));
            return i + go((t - i * moving) / moving);
          };
          const back = (t) => {
            const i = Math.min(closed.length - 2, Math.floor(t / moving));
            return closed[i] + (closed[i + 1] - closed[i]) * go((t - i * moving) / moving);
          };
          for (const [route, steps, path] of [['straight', moves, straight], ['closed', closed.length - 1, back]]) {
            const spec = { name: 'p', length: steps * moving, position: (t) => [from + vx * path(t), from + vy * path(t)], distance: Math.hypot(vx, vy), life: 2 / 24 };
            for (const loop of [false, true]) {
              const source = make({ ...spec, loop });
              for (let k = loop && route === 'closed' ? 0 : 1; k < steps; k++) {
                for (const [after, expected] of [[-1, ''], [0, 'p0'], [1, 'p1'], [2, '']]) {
                  cases.push([`${how} ${route}, [${vx}, ${vy}] from ${from} by ${moving} s${loop ? ' in a loop' : ''}, move ${k}, ${after} frames on`, showing(source, 24 * k * moving + after, 24), expected]);
                }
              }
            }
          }
        }
      }
    }
  }
  // Small travel far from the origin (well above 1/100,000 of the coordinates per second): coordinate rounding dominates the travel sum.
  for (const [how, go] of [['in', ease.in], ['inOut', ease.inOut]]) {
    for (const [from, vx, vy] of [[960, 0.3, -0.2], [1e4, 0.3, -0.2], [1e4, 0.5, 0.2], [1e5, 3, -2]]) {
      for (const moving of [1, 2]) {
        const path = (t) => {
          const i = Math.min(moves - 1, Math.floor(t / moving));
          return i + go((t - i * moving) / moving);
        };
        const spec = { name: 'p', length: moves * moving, position: (t) => [from + vx * path(t), from + vy * path(t)], distance: Math.hypot(vx, vy), life: 2 / 24 };
        for (const loop of [false, true]) {
          const source = make({ ...spec, loop });
          for (let k = 1; k < moves; k++) {
            for (const [after, expected] of [[-1, ''], [0, 'p0'], [1, 'p1'], [2, '']]) {
              cases.push([`${how} far, [${vx}, ${vy}] from ${from} by ${moving} s${loop ? ' in a loop' : ''}, move ${k}, ${after} frames on`, showing(source, 24 * k * moving + after, 24), expected]);
            }
          }
        }
      }
    }
  }
  // Control: steady slow routes and births due between frames keep their own frames.
  for (const speed of [1, 0.1, 0.01]) {
    const steady = make({ name: 'p', length: 60, position: (t) => [960 + speed * t, 540], distance: speed / 24, life: 1 / 24 });
    for (let f = 1; f < 60 * 24; f++) cases.push([`steady ${speed}, frame ${f}`, showing(steady, f, 24), 'p0']);
    const half = make({ name: 'p', length: 10, position: (t) => [960 + speed * t, 540], distance: (1.5 * speed) / 24, life: 1 / 24 });
    for (const [f, expected] of [[1, 0], [2, 1], [3, 1], [4, 0], [5, 1]]) {
      cases.push([`half-frame ${speed}, frame ${f}`, half.at(f / 24).length, expected]);
    }
  }
  allMatch(cases, 'setting off slowly');
});

test('a ribbon is at its particle\'s end from the frame of its death, and gone on the frame it ends', () => {
  const cases = [];
  for (const hz of RATES) {
    for (let b = 0; b < 72; b++) {
      const source = make({ shape: RIGHT, bursts: burst(1, b / hz), life: 5 / hz, speed: 60 * hz,
        colourOverLife: (u) => (u < 1 ? 'live' : 'dead'), ribbon: { seconds: 4 / hz, samples: 2 } });
      for (const [after, expected] of [[0, 'none'], [1, 'live 60'], [4, 'live 240'], [5, 'dead 300'], [8, 'dead 300'], [9, 'none']]) {
        const [r] = source.ribbons((b + after) / hz);
        const got = r ? `${r.colour} ${Math.round(r.points[0][0])}` : 'none';
        cases.push([`${hz} Hz, born on ${b}, ${after} frames on`, got, expected]);
      }
    }
  }
  allMatch(cases, 'a ribbon');
});

test('a ribbon keeps its joints and its width along its length', () => {
  const ribbon = { seconds: 1, samples: 4, width: 10, widthOverLength: (q) => 1 - q };
  const line = { shape: RIGHT, bursts: burst(), speed: 100, life: 5, ribbon };
  const source = make(line);
  const xs = (t, from = source) => from.ribbons(t)[0].points.map((p) => p[0]);
  // Joints every quarter second of age, and the two ends.
  nearAll(xs(2.1), [210, 200, 175, 150, 125, 110], 'head to tail', 1e-7);
  nearAll(xs(2.12), [212, 200, 175, 150, 125, 112], 'the joints stay as the ends move', 1e-7);
  nearAll(xs(2.25), [225, 200, 175, 150, 125], 'an end on a joint', 1e-7);
  nearAll(xs(0.3), [30, 25, 0], 'a young one starts at the birth', 1e-7);
  // Full at the head and 0 at the tail, by length: the segments are 10, 25, 25, 25 and 15 long.
  const [{ outline }] = source.ribbons(2.1);
  const off = outline.findIndex(([x, y]) => Math.abs(Math.abs(y) - 5 * (1 - (210 - x) / 100)) > 1e-6);
  assert.equal(off, -1, `outline point ${off} is off its width`);
  for (const x of [210, 200, 175, 150, 125]) assert.ok(outline.some((p) => Math.abs(p[0] - x) < 1e-6), `the outline has a point at ${x}`);

  // After death the head waits at 100 and the tail catches up.
  const dying = make({ ...line, life: 1, alphaOverLife: (u) => 1 - u / 2, colourOverLife: (u) => (u < 1 ? '#ffffff' : '#222222') });
  nearAll(xs(1.4, dying), [100, 75, 50, 40], 'the tail moves on', 1e-7);
  nearAll(xs(1.9, dying), [100, 90], 'and on', 1e-7);
  const [last] = dying.ribbons(1.9);
  assert.deepEqual([last.emitter, last.age, last.life, last.u, last.alpha, last.colour], ['particles', 1.9, 1, 1, 0.5, '#222222']);
  assert.deepEqual([dying.at(1.9).length, dying.ribbons(1.999).length, dying.ribbons(2).length], [0, 1, 0]);

  assert.deepEqual(source.ribbons(0), [], 'nothing to draw at birth');
  assert.deepEqual(make({ ...line, speed: 0 }).ribbons(1), [], 'nor for one that stays');
  assert.deepEqual(make({ ...line, ribbon: undefined }).ribbons(1), [], 'nor without a ribbon');
  const subs = [{ on: 'death', inherit: 1, emitter: { name: 'tail', bursts: burst(), life: 1, ribbon: { seconds: 0.5 } } }];
  const [own] = make({ ...line, life: 1, ribbon: undefined, subs }).ribbons(1.5);
  assert.equal(own.emitter, 'tail');
  nearAll([own.points[0][0], own.points[own.points.length - 1][0]], [150, 100], 'a child has its own ribbon', 1e-7);
  assert.equal(make({ ...line, bursts: burst(3) }).ribbons(1).length, 3, 'one for each particle');

  // A stepped path's joints are where the particle itself was, between steps and on them.
  const carried = make({ ...line, position: [13, 22], speed: 20, curl: { scale: 40, strength: 60 } });
  const was = [1.373, 1.25, 1, 0.75, 0.5, 0.373].map((age) => carried.at(age)[0]);
  assert.ok(Math.abs(was[0].y - 22) > 5, `the flow bends the path: ${was[0].y}`);
  nearAll(carried.ribbons(1.373)[0].points.flat(), was.flatMap((p) => [p.x, p.y]), 'on its own path', 1e-9);
});

test('no ribbon joint passes its miter limit', () => {
  /** How far the outline's farthest point lies from the nearest segment of the line, in half-widths. */
  const farthest = (vx, miterLimit) => {
    // Up for one second and down for one, drawn as two straight segments.
    const [{ points, outline }] = make({ shape: { type: 'cone', direction: Math.atan2(-100, vx) }, speed: Math.hypot(vx, 100), gravity: [0, 100],
      bursts: burst(), life: 5, ribbon: { seconds: 2, samples: 2, width: 6, miterLimit } }).ribbons(2);
    nearAll(points.flat(), [2 * vx, 0, vx, -50, 0, 0], 'the hairpin', 1e-7);
    const toSegment = ([x, y], [ax, ay], [bx, by]) => {
      const [dx, dy] = [bx - ax, by - ay];
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - ax - t * dx, y - ay - t * dy);
    };
    return Math.max(...outline.map((p) => Math.min(toSegment(p, points[0], points[1]), toSegment(p, points[1], points[2])))) / 3;
  };
  // Rising 50 for 25 across, the line turns by 126.9 degrees, whose full mitre
  // reaches 1 / cos(63.4 degrees) = sqrt 5 half-widths.
  assert.ok(farthest(25, 1.5) <= 1.5, `a strict limit: ${farthest(25, 1.5)}`);
  near(farthest(25, undefined), Math.sqrt(5), 'the default limit, 4, keeps that mitre', 1e-6);
  // For 5 across it is a near reversal, and a full mitre reaches sqrt 101.
  assert.ok(farthest(5, undefined) <= 4, `the default limit bevels a near reversal: ${farthest(5, undefined)}`);
  near(farthest(5, 20), Math.sqrt(101), 'control: a loose limit lets it through', 1e-6);
});

test('bad input is refused by its option name', async (t) => {
  const good = { bursts: burst(), life: 1 };
  const refuses = (title, run, kind, message) => t.test(title, () => {
    assert.throws(run, (error) => {
      assert.equal(error.message, `particles: ${message}`);
      assert.equal(error.name, kind);
      return true;
    });
  });
  const spec = (title, change, kind, message) => refuses(title, () => make({ ...good, ...change }), kind, message);
  const read = (title, change, kind, message, seconds = 0.5) => refuses(title, () => make({ ...good, ...change }).at(seconds), kind, message);

  await refuses('R', () => particles(7, good), 'TypeError', 'R must be the function rng(seed) returns, got 7');
  for (const [title, value, got] of [['no spec', undefined, 'undefined'], ['null', null, 'null'], ['a list', [1, 2], '[1, 2]']]) {
    await t.test(title, () => assert.throws(() => make(value), new RegExp(`^TypeError: particles: the spec must be an object with name, .*distance, got ${got.replace(/[[\]]/g, '\\$&')}$`)));
  }
  await t.test('an unknown key', () => assert.throws(() => make({ ...good, spin: 1 }), /^TypeError: particles: spin must be one of the spec's options, name, length, .*, got an unknown one$/));
  for (const key of ['loop', 'position', 'distance']) {
    await t.test(`a sub-emitter's ${key}`, () => assert.throws(
      () => make({ ...good, subs: [{ on: 'birth', emitter: { ...good, [key]: 1 } }] }),
      new RegExp(`^TypeError: particles: subs\\[0\\]\\.emitter\\.${key} must be one of subs\\[0\\]\\.emitter's options, name, .*, got an unknown one$`),
    ));
  }
  const unknown = (title, change, at, known) => spec(`an unknown ${title} key`, change, 'TypeError', `${at}.odd must be one of ${at}'s options, ${known}, got an unknown one`);
  await unknown('shape', { shape: { type: 'ring', radius: 1, odd: 1 } }, 'shape', 'type, radius');
  await unknown('sweep', { sweep: { mode: 'loop', period: 1, odd: 1 } }, 'sweep', 'mode, period');
  await unknown('burst', { bursts: [{ at: 0, count: 1 }, { at: 0, count: 1, odd: 1 }] }, 'bursts[1]', 'at, count');
  await unknown('limit', { limitSpeedOverLife: { speed: 1, odd: 1 } }, 'limitSpeedOverLife', 'speed, drag');
  await unknown('noise', { noise: { odd: 1 } }, 'noise', 'amplitude, frequency');
  await unknown('curl', { curl: { odd: 1 } }, 'curl', 'scale, strength');
  await unknown('sub', { subs: [{ odd: 1 }] }, 'subs[0]', 'on, inherit, emitter');
  await unknown('ribbon', { ribbon: { odd: 1 } }, 'ribbon', 'seconds, width, widthOverLength, miterLimit, samples');

  await spec('nothing emitted', { bursts: undefined }, 'TypeError', 'the spec must be given at least one of rate, bursts and distance, got none');
  await spec('nothing emitted by a sub', { subs: [{ on: 'death', emitter: { life: 1 } }] }, 'TypeError', 'subs[0].emitter must be given at least one of rate and bursts, got none');
  await spec('no life', { life: undefined }, 'TypeError', 'life must be a number of seconds above 0 and at most 600, or [low, high], got undefined');
  await spec('a life of 0', { life: [0, 1] }, 'RangeError', 'life[0] must be a number of seconds above 0 and at most 600, got 0');
  await spec('a long life', { life: 601 }, 'RangeError', 'life must be a number of seconds above 0 and at most 600, or [low, high], got 601');
  await spec('a reversed range', { size: [2, 1] }, 'RangeError', 'size must be [low, high] with low no greater than high, got [2, 1]');
  await spec('a range of three', { speed: [1, 2, 3] }, 'TypeError', 'speed must be a number or [low, high], got [1, 2, 3]');
  await spec('a negative size', { size: -1 }, 'RangeError', 'size must be a number of 0 or more, or [low, high], got -1');
  await spec('a speed that is not a number', { speed: Number.NaN }, 'RangeError', 'speed must be a finite number, or [low, high], got NaN');
  const seconds = 'a number of seconds above 0 and at most 3600';
  await spec('a rate with no length', { rate: 5 }, 'TypeError', `length must be ${seconds}, got undefined`);
  await spec('a distance with no length', { distance: 5 }, 'TypeError', `length must be ${seconds}, got undefined`);
  await spec('a loop with no length', { loop: true }, 'TypeError', `length must be ${seconds}, got undefined`);
  await spec('a length of 0', { length: 0 }, 'RangeError', `length must be ${seconds}, got 0`);
  await spec('a death sub\'s rate with no length', { subs: [{ on: 'death', emitter: { rate: 1, life: 1 } }] }, 'TypeError', `subs[0].emitter.length must be ${seconds}, got undefined`);
  await spec('a name', { name: 5 }, 'TypeError', 'name must be a string, got 5');
  await spec('a loop', { loop: 'yes' }, 'TypeError', 'loop must be true or false, got "yes"');
  await spec('a rate', { rate: 0, length: 1 }, 'RangeError', 'rate must be a number above 0, got 0');
  await spec('a sub\'s rate', { subs: [{ on: 'birth', emitter: { rate: -1, life: 1 } }] }, 'RangeError', 'subs[0].emitter.rate must be a number above 0, got -1');
  await spec('a distance', { distance: '5', length: 1 }, 'TypeError', 'distance must be a number above 0, got "5"');
  await spec('a distance that never ends', { distance: 1, length: 1, position: (b) => [b > 0 ? 1e200 : 0, 0] }, 'RangeError', 'position must travel a finite distance, got 1e+200');
  await spec('no bursts in the list', { bursts: [] }, 'RangeError', 'bursts must be a list of one or more { at, count }, got []');
  await spec('a burst time', { bursts: burst(1, -1) }, 'RangeError', 'bursts[0].at must be a number of 0 or more, got -1');
  await spec('a burst time past its loop', { loop: true, length: 2, bursts: burst(1, 2) }, 'RangeError', "bursts[0].at must be a number from 0 to below the loop's length, 2, got 2");
  await spec('a burst count', { bursts: burst(1.5) }, 'RangeError', 'bursts[0].count must be a whole number of 1 or more, got 1.5');

  const types = "one of 'point', 'cone', 'ring', 'rect', 'polygon'";
  await spec('a shape', { shape: { type: 'star' } }, 'RangeError', `shape.type must be ${types}, got "star"`);
  await spec('a shape with no type', { shape: {} }, 'TypeError', `shape.type must be ${types}, got undefined`);
  await spec('a shape that is not one', { shape: 'ring' }, 'TypeError', 'shape must be an object with type, direction, angle, radius, w, h, points, got "ring"');
  await spec('an inherited shape name', { shape: { type: 'toString' } }, 'RangeError', `shape.type must be ${types}, got "toString"`);
  await spec('a cone\'s angle', { shape: { type: 'cone', angle: 7 } }, 'RangeError', 'shape.angle must be a number of radians from 0 to 2 * Math.PI, got 7');
  await spec('a cone\'s direction', { shape: { type: 'cone', direction: Infinity } }, 'RangeError', 'shape.direction must be a finite number, got Infinity');
  await spec('a cone\'s radius', { shape: { type: 'cone', radius: -2 } }, 'RangeError', 'shape.radius must be a number of 0 or more, got -2');
  await spec('a ring\'s radius', { shape: { type: 'ring' } }, 'TypeError', 'shape.radius must be a number above 0, got undefined');
  await spec('a rect\'s side', { shape: { type: 'rect', w: 5, h: 0 } }, 'RangeError', 'shape.h must be a number above 0, got 0');
  await spec('two points', { shape: { type: 'polygon', points: [[0, 0], [1, 1]] } }, 'RangeError', 'shape.points must be a list of 3 or more [x, y] points, got [an array of 2, an array of 2]');
  await spec('a point', { shape: { type: 'polygon', points: [[0, 0], [1, 1], [2, Number.NaN]] } }, 'TypeError', 'shape.points[2] must be [x, y], two finite numbers, got [2, NaN]');
  await spec('a flat polygon', { shape: { type: 'polygon', points: [[0, 0], [0.1, 0.3], [0.2, 0.6]] } }, 'RangeError', 'shape.points must be a ring with an inside, got one with no area');
  await spec('a sweep', { sweep: 'loop' }, 'RangeError', "sweep must be 'random' or { mode, period }, got \"loop\"");
  await spec('a sweep that is not one', { sweep: 4 }, 'TypeError', "sweep must be 'random' or { mode, period }, got 4");
  await spec('a sweep\'s mode', { sweep: { mode: 'spin', period: 1 } }, 'RangeError', "sweep.mode must be one of 'loop', 'pingpong', got \"spin\"");
  await spec('a sweep\'s period', { sweep: { mode: 'loop' } }, 'TypeError', 'sweep.period must be a number above 0, got undefined');

  await spec('gravity', { gravity: 9.8 }, 'TypeError', 'gravity must be [x, y], two finite numbers, got 9.8');
  await spec('a position', { position: [1, , ] }, 'TypeError', 'position must be [x, y], two finite numbers, got [1, undefined]');
  await spec('an alpha', { alphaOverLife: 2 }, 'RangeError', 'alphaOverLife must be a number from 0 to 1, or a function of u, got 2');
  await spec('a colour', { colourOverLife: 5 }, 'TypeError', 'colourOverLife must be a colour: a non-empty string, or a function of u, got 5');
  await spec('an empty colour', { colourOverLife: '' }, 'RangeError', 'colourOverLife must be a colour: a non-empty string, got ""');
  await spec('a limit', { limitSpeedOverLife: 40 }, 'TypeError', 'limitSpeedOverLife must be an object with speed, drag, got 40');
  await spec('a limit with no speed', { limitSpeedOverLife: { drag: 1 } }, 'TypeError', 'limitSpeedOverLife.speed must be a number of 0 or more, or a function of u, got undefined');
  await spec('a drag', { limitSpeedOverLife: { speed: 1, drag: 0 } }, 'RangeError', 'limitSpeedOverLife.drag must be a number above 0, or Infinity, got 0');
  await spec('a noise', { noise: { amplitude: -1, frequency: 1 } }, 'RangeError', 'noise.amplitude must be a number of 0 or more, got -1');
  await spec('a noise\'s frequency', { noise: { amplitude: 1 } }, 'TypeError', 'noise.frequency must be a number above 0, got undefined');
  await spec('a curl\'s scale', { curl: { scale: 0, strength: 1 } }, 'RangeError', 'curl.scale must be a number above 0, got 0');
  await spec('a curl\'s strength', { curl: { scale: 1 } }, 'TypeError', 'curl.strength must be a finite number, or a function of u, got undefined');
  await spec('an orbit', { orbit: 'fast' }, 'TypeError', 'orbit must be a finite number, or a function of u, got "fast"');
  await spec('subs', { subs: {} }, 'TypeError', 'subs must be a list of { on, inherit, emitter }, got [object Object]');
  await spec('a sub\'s moment', { subs: [{ on: 'end', emitter: good }] }, 'RangeError', "subs[0].on must be one of 'birth', 'death', got \"end\"");
  await spec('an inherit', { subs: [{ on: 'birth', inherit: Infinity, emitter: good }] }, 'RangeError', 'subs[0].inherit must be a finite number, got Infinity');
  await t.test('a sub with no emitter', () => assert.throws(() => make({ ...good, subs: [{ on: 'birth' }] }), /^TypeError: particles: subs\[0\]\.emitter must be an object with name, .*, got undefined$/));
  await spec('a ribbon with no seconds', { ribbon: {} }, 'TypeError', 'ribbon.seconds must be a number of seconds above 0 and at most 600, got undefined');
  await spec('a ribbon\'s width', { ribbon: { seconds: 1, width: -1 } }, 'RangeError', 'ribbon.width must be a number of 0 or more, got -1');
  await spec('a ribbon\'s widthOverLength', { ribbon: { seconds: 1, widthOverLength: null } }, 'TypeError', 'ribbon.widthOverLength must be a number of 0 or more, or a function of u, got null');
  await spec('a miter limit', { ribbon: { seconds: 1, miterLimit: 0.5 } }, 'RangeError', 'ribbon.miterLimit must be a number of 1 or more, got 0.5');
  await spec('a ribbon\'s samples', { ribbon: { seconds: 1, samples: 1 } }, 'RangeError', 'ribbon.samples must be a whole number from 2 to 1024, got 1');

  // A spec may nest four deep and no more, and one that holds itself stops there.
  const nest = (n) => ({ ...good, ...(n ? { subs: [{ on: 'birth', emitter: nest(n - 1) }] } : {}) });
  await t.test('four deep is allowed', () => assert.equal(make(nest(4)).at(0).length, 5));
  const deep = `${'subs[0].emitter.'.repeat(4)}subs must be at most 4 emitters deep, got a deeper one`;
  await refuses('five deep', () => make(nest(5)), 'RangeError', deep);
  const self = { ...good };
  self.subs = [{ on: 'birth', emitter: self }];
  await refuses('a spec that holds itself', () => make(self), 'RangeError', deep);

  // Refused from the count alone: an array this long could not be made.
  const births = (n) => `rate, bursts and distance must make at most 1000000 births, counting sub-emitters and every cycle a loop reads, got ${n}`;
  await spec('too many births', { bursts: burst(1e15) }, 'RangeError', births(1e15));
  await spec('too many children', { bursts: burst(2000), subs: [{ on: 'birth', emitter: { ...good, bursts: burst(1000) } }] }, 'RangeError', births(2002000));
  await spec('too many cycles', { loop: true, length: 0.001, bursts: burst(10), life: 600 }, 'RangeError', births(6000010));
  // A ribbon trails while the death children wait, so the reach is the longer
  // of the two, not their sum: 1 + 81 s is 83 cycles of 12,000 births.
  const waits = (at) => ({ loop: true, length: 1, rate: 6000, ribbon: { seconds: 80 }, subs: [{ on: 'death', emitter: { bursts: burst(1, at), life: 1 } }] });
  await t.test('as many cycles as the longer of a ribbon and its children', () => assert.doesNotThrow(() => make({ ...good, bursts: undefined, ...waits(80) })));
  await spec('one cycle more', { bursts: undefined, ...waits(81) }, 'RangeError', births(1008000));
  await spec('a ribbon longer than its children', { bursts: undefined, ...waits(0), ribbon: { seconds: 82 } }, 'RangeError', births(1008000));
  await spec('a rate past every number', { rate: 1e308, length: 3600 }, 'RangeError', births(Infinity));

  // What a function returns is checked where it is read.
  await read('an alpha read late', { alphaOverLife: () => 1.2 }, 'RangeError', 'alphaOverLife must be a number from 0 to 1, got 1.2 at 0.5');
  await read('a size read late', { sizeOverLife: () => '1' }, 'TypeError', 'sizeOverLife must be a number of 0 or more, got "1" at 0.5');
  await read('a colour read late', { colourOverLife: () => null }, 'TypeError', 'colourOverLife must be a colour: a non-empty string, got null at 0.5');
  await read('a limit read late', { limitSpeedOverLife: { speed: () => -1 } }, 'RangeError', 'limitSpeedOverLife.speed must be a number of 0 or more, got -1 at 0');
  await read('a curl read late', { curl: { scale: 1, strength: () => Number.NaN } }, 'RangeError', 'curl.strength must be a finite number, got NaN at 0');
  await read('an orbit read late', { orbit: () => undefined }, 'TypeError', 'orbit must be a finite number, got undefined at 0');
  await read('a position read late', { position: () => [0, '1'], bursts: burst(1, 0.25) }, 'TypeError', 'position must be [x, y], two finite numbers, got [0, "1"] at 0.25');
  const trail = { shape: RIGHT, speed: 1, ribbon: { seconds: 1, widthOverLength: (q) => (q < 1 ? 1 : -1) } };
  await refuses('a width read late', () => make({ ...good, ...trail }).ribbons(0.5), 'RangeError', 'ribbon.widthOverLength must be a number of 0 or more, got -1 at 1');

  // A number past every other is named, never returned as NaN.
  await read('a path past every number', { shape: RIGHT, speed: 1e308 }, 'RangeError', 'the paths of "particles" must stay within 1e+100, got one past it 0.5 s after its birth; use smaller numbers');
  await read('a size past every number', { size: 1e308, sizeOverLife: 100 }, 'RangeError', 'the size of "particles" times its sizeOverLife must be finite, got Infinity at 0.5');
  await read('a curl too far out', { position: [2e9, 0], curl: { scale: 1, strength: 1 } }, 'RangeError', 'curl must act within 1000000000 of its cells from [0, 0], got a particle at [2000000000, 0]');

  for (const [title, value, got] of [
    ['a symbol', Symbol('x'), 'Symbol(x)'], ['a BigInt', 5n, '5n'], ['a function', () => 1, 'a function'],
    ['an object with no text', Object.create(null), 'a value of type object'], ['a symbol in a list', [Symbol('x')], '[Symbol(x)]'],
  ]) await spec(`${title} in a refusal`, { gravity: value }, 'TypeError', `gravity must be [x, y], two finite numbers, got ${got}`);
  const ring = [1];
  ring.push(ring, 3);
  await spec('a list that holds itself', { gravity: ring }, 'TypeError', 'gravity must be [x, y], two finite numbers, got [1, an array of 3, 3]');

  for (const name of ['at', 'ribbons']) {
    for (const value of [undefined, Number.NaN, Infinity, '1']) {
      await refuses(`${name}(${JSON.stringify(value)} ${value})`, () => make(good)[name](value), 'TypeError', `${name}'s time must be a finite number of seconds, got ${typeof value === 'string' ? `"${value}"` : value}`);
    }
    const must = 'a safe integer or a non-empty string';
    for (const [title, value, got] of [
      ['NaN', Number.NaN, 'NaN'], ['Infinity', Infinity, 'Infinity'], ['-Infinity', -Infinity, '-Infinity'],
      ['a fraction', 1.5, '1.5'], ['an unsafe integer', 2 ** 53, String(2 ** 53)], ['an empty string', '', '""'],
    ]) {
      await refuses(`${name} key ${title}`, () => make(good)[name](0.5, value), 'RangeError', `${name}'s key must be ${must}, got ${got}`);
    }
    for (const [title, value, got] of [
      ['null', null, 'null'], ['a boolean', true, 'true'], ['an object', {}, '[object Object]'],
      ['a list', [1], '[1]'], ['a symbol', Symbol('k'), 'Symbol(k)'], ['a BigInt', 5n, '5n'], ['a function', () => 1, 'a function'],
    ]) {
      await refuses(`${name} key ${title}`, () => make(good)[name](0.5, value), 'TypeError', `${name}'s key must be ${must}, got ${got}`);
    }
  }

  await t.test('a spec is copied', () => {
    const points = [[0, 0], [8, 0], [0, 8]];
    const mine = { ...good, gravity: [0, 5], position: [1, 2], bursts: burst(4), shape: { type: 'polygon', points }, speed: [1, 2] };
    const source = make(mine);
    const before = source.at(0.5);
    points[0][0] = 99;
    mine.gravity[1] = 99;
    mine.position[0] = 99;
    mine.bursts[0].count = 1;
    mine.speed[0] = 99;
    assert.equal(firstDifference(source.at(0.5), before), null);
  });
});

test('an instance key gives each runtime event its own seeded particles and ribbons', () => {
  const source = make(FULL);
  const plainAt = source.at(1.2);
  const plainRibbons = source.ribbons(1.2);

  // Two distinct keys yield distinct particle and ribbon sets on one compiled emitter.
  const keys = [0, 1, 2, -1, 2 ** 32, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1, '0', '1', 'event-a', 'event-b'];
  const atByKey = new Map(keys.map((k) => [k, source.at(1.2, k)]));
  const ribByKey = new Map(keys.map((k) => [k, source.ribbons(1.2, k)]));
  assert.ok(plainAt.length > 20 && plainRibbons.length > 10, 'the case is not empty');
  assert.notEqual(firstDifference(atByKey.get(0), plainAt), null, 'key 0 differs from omitted key');
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const [a, b] = [keys[i], keys[j]];
      assert.notEqual(firstDifference(atByKey.get(a), atByKey.get(b)), null, `at differs for keys ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
      assert.notEqual(firstDifference(ribByKey.get(a), ribByKey.get(b)), null, `ribbons differ for keys ${JSON.stringify(a)} and ${JSON.stringify(b)}`);
    }
  }
  // Two runtime events 10 ticks apart at 60 Hz share no particle ids when keyed.
  const burstSpec = { bursts: burst(24), shape: { type: 'ring', radius: 6 }, life: [0.4, 1], speed: [30, 90], size: [1, 4] };
  const emitter = make(burstSpec);
  const ev1 = emitter.at(25 / 60, 1);
  const ev2 = emitter.at(15 / 60, 2);
  const ev2Ids = new Set(ev2.map((p) => p.id));
  assert.equal(ev1.filter((p) => ev2Ids.has(p.id)).length, 0, 'two keyed events share no particle ids');

  // Same key is bit-for-bit identical in reverse order, interleaved, and from a fresh emitter.
  const fresh = make(FULL);
  for (const k of [...keys].reverse()) {
    assert.equal(firstDifference(source.at(1.2, k), atByKey.get(k)), null, `reverse at for key ${JSON.stringify(k)}`);
    assert.equal(firstDifference(source.ribbons(1.2, k), ribByKey.get(k)), null, `reverse ribbons for key ${JSON.stringify(k)}`);
    assert.equal(firstDifference(fresh.at(1.2, k), atByKey.get(k)), null, `fresh emitter at for key ${JSON.stringify(k)}`);
    assert.equal(firstDifference(fresh.ribbons(1.2, k), ribByKey.get(k)), null, `fresh emitter ribbons for key ${JSON.stringify(k)}`);
  }
  assert.equal(firstDifference(source.at(1.2, -0), atByKey.get(0)), null, '-0 matches 0');

  // Omitting key (or passing undefined) stays bit-for-bit identical before and after keyed calls,
  // and matches the pinned unkeyed output from before instance keys were added.
  assert.equal(firstDifference(source.at(1.2), plainAt), null, 'unkeyed at unchanged after keyed calls');
  assert.equal(firstDifference(source.ribbons(1.2), plainRibbons), null, 'unkeyed ribbons unchanged after keyed calls');
  assert.equal(firstDifference(source.at(1.2, undefined), plainAt), null, 'undefined matches omitted at');
  assert.equal(firstDifference(source.ribbons(1.2, undefined), plainRibbons), null, 'undefined matches omitted ribbons');
  const pinned = make({
    bursts: burst(2), shape: { type: 'ring', radius: 10 }, life: [0.6, 1.4], speed: [20, 60], size: [2, 5],
    gravity: [0, 30], noise: { amplitude: 4, frequency: 2 }, curl: { scale: 40, strength: 25 }, ribbon: { seconds: 0.4, samples: 4 },
  });
  assert.deepEqual(
    pinned.at(0.5).map(({ id, x, y, vx, vy, life, size }) => ({ id, x, y, vx, vy, life, size })),
    [
      { id: 89942416, x: 39.00992924018388, y: -16.61223182113691, vx: 64.02443790314001, vy: -21.15517674879772, life: 1.1963816352188585, size: 4.801578264916316 },
      { id: -1491276342, x: 37.14092335687298, y: -13.300064748835727, vx: 74.57812191800578, vy: -27.006079101094745, life: 0.8349953634664415, size: 3.9925768966786563 },
    ],
    'unkeyed at matches pinned baseline bit-for-bit',
  );
  assert.deepEqual(
    pinned.ribbons(0.5).map(({ id, points }) => ({ id, head: points[0], tail: points[points.length - 1] })),
    [
      { id: 89942416, head: [39.00992924018388, -16.61223182113691], tail: [15.092063583158659, -4.474443913224059] },
      { id: -1491276342, head: [37.14092335687298, -13.300064748835727], tail: [15.75694821104296, -3.26041719832786] },
    ],
    'unkeyed ribbons match pinned baseline bit-for-bit',
  );

  // Curl-only emitters also diverge by key and keep ribbons on their particle's path.
  const curling = (strength) => make({ bursts: burst(), life: 2, curl: { scale: 40, strength }, ribbon: { seconds: 0.5, samples: 4 } });
  const curled = curling(() => 30);
  const cPlain = curled.at(1);
  const c1 = curled.at(1, 1);
  const c2 = curled.at(1, 2);
  assert.ok(Math.hypot(c1[0].x - c2[0].x, c1[0].y - c2[0].y) > 0.5, 'curl paths diverge across keys');
  assert.ok(Math.hypot(c1[0].x - cPlain[0].x, c1[0].y - cPlain[0].y) > 0.5, 'keyed curl diverges from unkeyed');
  const r1 = curled.ribbons(1, 1)[0];
  nearAll(r1.points[0], [c1[0].x, c1[0].y], 'keyed curl ribbon head matches keyed particle', 1e-9);
  // A read made in the middle of another leaves the outer one's curl as it was, even when it throws. Each
  // case has an emitter of its own: a second read of a key starts from the steps the first one kept.
  for (const [what, key, fails] of [['unkeyed', undefined, false], ['keyed', 99, false], ['failing keyed', 99, true]]) {
    let ran = null;
    const outer = curling(() => {
      if (ran === null) {
        ran = 'reading';
        try { outer.at(0.5, key); ran = 'read'; } catch { ran = 'threw'; }
      } else if (ran === 'reading' && fails) throw new Error('boom');
      return 30;
    });
    assert.equal(firstDifference(outer.at(1, 1), c1), null, `a reentrant ${what} read leaves the outer keyed curl intact`);
    assert.equal(ran, fails ? 'threw' : 'read', `the ${what} read ran inside the outer one`);
  }

  // Looping emitters honour the instance key across cycles.
  const looped = make({ loop: true, length: 1, rate: 6, life: 1.5, speed: [10, 40], shape: { type: 'ring', radius: 5 } });
  const l1 = looped.at(0.25, 'a');
  const l2 = looped.at(0.25, 'b');
  assert.notEqual(firstDifference(l1, l2), null, 'looped emitter diverges across keys');
  assert.equal(firstDifference(looped.at(1.25, 'a'), l1), null, 'looped keyed emitter repeats each cycle');

  // Monotonic forward checkpointing matches fresh backward/random evaluation bit-for-bit.
  const spec = {
    length: 2, rate: 24, life: [0.6, 1.8], speed: [30, 90], gravity: [12, 85],
    limitSpeedOverLife: { speed: 110, drag: 1.4 }, curl: { scale: 45, strength: 35 },
    ribbon: { seconds: 0.35, samples: 5 },
  };
  const fwd = make(spec), rev = make(spec);
  const times = [0.1, 0.25, 0.5, 0.85, 1.2, 1.6];
  const fwdAt = times.map((t) => fwd.at(t));
  const revAt = [...times].reverse().map((t) => rev.at(t)).reverse();
  for (let i = 0; i < times.length; i++) {
    assert.equal(firstDifference(fwdAt[i], revAt[i]), null, `checkpointed at(${times[i]}) matches fresh walk`);
  }
  const fwdRib = times.map((t) => fwd.ribbons(t));
  const revRib = [...times].reverse().map((t) => rev.ribbons(t)).reverse();
  for (let i = 0; i < times.length; i++) {
    assert.equal(firstDifference(fwdRib[i], revRib[i]), null, `checkpointed ribbons(${times[i]}) matches fresh walk`);
  }
});
